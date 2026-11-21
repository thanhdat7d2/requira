#include "WebViewBridge.h"
#include "../../app/App.h"
#include "../services/RequirementService.h"
#include "../core/Requirement.h"
#include "../core/Json.h"

#include <windows.h>
#include <commdlg.h>
#include <shellapi.h>
#include <wrl.h>
#include <webview2/WebView2.h>
#include <webview2/WebView2EnvironmentOptions.h>

#include <string>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <thread>
#include <atomic>

using namespace Microsoft::WRL;
namespace fs = std::filesystem;

static ComPtr<ICoreWebView2Controller> g_controller;
static ComPtr<ICoreWebView2> g_webview;
static RequirementService g_requirementService;
static HWND g_mainHwnd = nullptr;
static std::wstring g_configPath;
static bool g_isDirty = false;
static std::atomic<bool> g_saveInFlight{false};
static std::wstring g_pendingSavePath;

static std::wstring GetExeDirectory()
{
    wchar_t path[MAX_PATH];
    GetModuleFileNameW(nullptr, path, MAX_PATH);
    std::wstring exePath(path);
    size_t pos = exePath.find_last_of(L"\\/");
    return exePath.substr(0, pos);
}

static std::string wideToUtf8(const std::wstring &w)
{
    if (w.empty())
        return {};
    int sz = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (sz <= 0)
        return {};
    std::string out(sz, 0);
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &out[0], sz, nullptr, nullptr);
    return out;
}

static std::wstring utf8ToWide(const std::string &s)
{
    if (s.empty())
        return {};
    int sz = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (sz <= 0)
        return {};
    std::wstring out(sz, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], sz);
    return out;
}

static std::wstring loadLastOpenedFileFromConfig()
{
    if (g_configPath.empty())
        return {};
    std::ifstream ifs(fs::path(g_configPath), std::ios::binary);
    if (!ifs.is_open())
        return {};
    std::ostringstream oss;
    oss << ifs.rdbuf();
    try
    {
        Json cfg = Json::parse(oss.str());
        if (cfg.isObject())
        {
            return utf8ToWide(cfg["last_opened_file"].asString());
        }
    }
    catch (...)
    {
    }
    return {};
}

static void saveLastOpenedFileToConfig(const std::wstring &filePath)
{
    if (g_configPath.empty())
        return;
    Json cfg = Json::object();
    std::ifstream ifs(fs::path(g_configPath), std::ios::binary);
    if (ifs.is_open())
    {
        std::ostringstream oss;
        oss << ifs.rdbuf();
        try
        {
            Json existing = Json::parse(oss.str());
            if (existing.isObject())
                cfg = existing;
        }
        catch (...)
        {
        }
        ifs.close();
    }
    cfg["last_opened_file"] = wideToUtf8(filePath);
    std::ofstream ofs(fs::path(g_configPath), std::ios::binary | std::ios::trunc);
    if (ofs.is_open())
    {
        ofs << cfg.dump();
    }
}

static void updateMainWindowTitle()
{
    if (!g_mainHwnd)
        return;
    std::wstring curFile = g_requirementService.getCurrentProjectFile();
    std::wstring title = L"Requira | ";
    if (curFile.empty())
    {
        title += L"Unsaved";
    }
    else
    {
        title += fs::path(curFile).filename().wstring();
    }
    SetWindowTextW(g_mainHwnd, title.c_str());
}

static void startAsyncSaveProject(const std::wstring &targetPath)
{
    if (targetPath.empty())
        return;
    if (g_saveInFlight.exchange(true))
        return;

    g_pendingSavePath = targetPath;
    g_requirementService.setCurrentProjectFile(targetPath);
    g_requirementService.flushForSave();
    saveLastOpenedFileToConfig(targetPath);
    updateMainWindowTitle();
    g_isDirty = false;

    std::wstring workspaceDir = g_requirementService.getWorkspaceDir();
    HWND hwnd = g_mainHwnd;
    std::thread([workspaceDir, targetPath, hwnd]() {
        bool ok = PersistenceService::archiveDirectoryToZip(workspaceDir, targetPath);
        if (hwnd)
        {
            PostMessageW(hwnd, WM_APP_SAVE_DONE, ok ? 1 : 0, 0);
        }
    }).detach();
}

static std::wstring showSaveRequiraDialog(HWND owner)
{
    wchar_t fileBuf[MAX_PATH] = L"project.requira";
    OPENFILENAMEW ofn{};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = owner;
    ofn.lpstrFilter = L"Requira Archive (*.requira)\0*.requira\0All Files (*.*)\0*.*\0";
    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = MAX_PATH;
    ofn.lpstrDefExt = L"requira";
    ofn.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    if (GetSaveFileNameW(&ofn))
        return std::wstring(fileBuf);
    return {};
}

static std::wstring showOpenRequiraDialog(HWND owner)
{
    wchar_t fileBuf[MAX_PATH] = L"";
    OPENFILENAMEW ofn{};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = owner;
    ofn.lpstrFilter = L"Requira Archive (*.requira)\0*.requira\0All Files (*.*)\0*.*\0";
    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = MAX_PATH;
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    if (GetOpenFileNameW(&ofn))
        return std::wstring(fileBuf);
    return {};
}

static std::wstring showOpenMediaDialog(HWND owner, const std::string &blockType)
{
    wchar_t fileBuf[MAX_PATH] = L"";
    OPENFILENAMEW ofn{};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = owner;
    if (blockType == "image" || blockType == "icon")
        ofn.lpstrFilter = L"Images & GIFs (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp;*.ico)\0*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp;*.ico\0All Files (*.*)\0*.*\0";
    else if (blockType == "video")
        ofn.lpstrFilter = L"Video Files (*.mp4;*.webm;*.ogg;*.mov;*.mkv)\0*.mp4;*.webm;*.ogg;*.mov;*.mkv\0All Files (*.*)\0*.*\0";
    else if (blockType == "audio")
        ofn.lpstrFilter = L"Audio Files (*.mp3;*.wav;*.ogg;*.m4a;*.flac)\0*.mp3;*.wav;*.ogg;*.m4a;*.flac\0All Files (*.*)\0*.*\0";
    else
        ofn.lpstrFilter = L"All Files (*.*)\0*.*\0";

    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = MAX_PATH;
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    if (GetOpenFileNameW(&ofn))
        return std::wstring(fileBuf);
    return {};
}

bool WebViewBridge::initialize(HWND hwnd)
{
    g_mainHwnd = hwnd;

    std::wstring exeDir = GetExeDirectory();
    std::wstring workspaceDir = (fs::path(exeDir) / L".." / L"data" / L"workspace").lexically_normal().wstring();
    g_configPath = (fs::path(exeDir) / L"config.json").wstring();

    // Always start with a clean workspace (no caching of previous session's leftover files)
    std::error_code ec;
    fs::remove_all(fs::path(workspaceDir), ec);
    g_requirementService.initialize(workspaceDir);

    std::wstring startupFile;
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv)
    {
        for (int i = 1; i < argc; ++i)
        {
            std::wstring arg = argv[i];
            if (!arg.empty() && arg[0] != L'-' && fs::exists(fs::path(arg), ec))
            {
                startupFile = fs::absolute(fs::path(arg), ec).wstring();
                break;
            }
        }
        LocalFree(argv);
    }

    if (!startupFile.empty())
    {
        if (g_requirementService.loadProject(startupFile))
        {
            saveLastOpenedFileToConfig(startupFile);
        }
        else
        {
            g_requirementService.newProject("New Requira Project", "Author");
        }
    }
    else
    {
        std::wstring lastFile = loadLastOpenedFileFromConfig();
        if (!lastFile.empty() && fs::exists(fs::path(lastFile), ec))
        {
            if (!g_requirementService.loadProject(lastFile))
            {
                saveLastOpenedFileToConfig(L"");
                g_requirementService.newProject("New Requira Project", "Author");
            }
        }
        else
        {
            if (!lastFile.empty())
            {
                saveLastOpenedFileToConfig(L"");
            }
            g_requirementService.newProject("New Requira Project", "Author");
        }
    }

    updateMainWindowTitle();
    g_isDirty = false;

    auto envOptions = Make<CoreWebView2EnvironmentOptions>();
    if (envOptions)
    {
        envOptions->put_AdditionalBrowserArguments(L"--disable-direct-composition --disable-direct-composition-video-overlays");
    }

    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
        nullptr,
        nullptr,
        envOptions.Get(),
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [hwnd](HRESULT result, ICoreWebView2Environment *env) -> HRESULT
            {
                if (FAILED(result))
                    return result;

                env->CreateCoreWebView2Controller(
                    hwnd,
                    Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                        [hwnd](HRESULT result, ICoreWebView2Controller *controller) -> HRESULT
                        {
                            if (FAILED(result))
                                return result;

                            g_controller = controller;
                            g_controller->get_CoreWebView2(&g_webview);

                            ComPtr<ICoreWebView2Controller2> controller2;
                            if (SUCCEEDED(g_controller.As(&controller2)) && controller2)
                            {
                                COREWEBVIEW2_COLOR bg{255, 54, 54, 54};
                                controller2->put_DefaultBackgroundColor(bg);
                            }

                            ComPtr<ICoreWebView2Settings> settings;
                            if (SUCCEEDED(g_webview->get_Settings(&settings)) && settings)
                            {
                                settings->put_IsWebMessageEnabled(TRUE);
                                settings->put_AreDevToolsEnabled(TRUE);

                                ComPtr<ICoreWebView2Settings3> settings3;
                                if (SUCCEEDED(settings.As(&settings3)) && settings3)
                                {
                                    settings3->put_AreBrowserAcceleratorKeysEnabled(TRUE);
                                }
                            }

                            RECT bounds;
                            GetClientRect(hwnd, &bounds);
                            g_controller->put_Bounds(bounds);

                            std::wstring exeDir = GetExeDirectory();
                            std::wstring indexPath = (fs::path(exeDir) / L".." / L"frontend" / L"index.html").lexically_normal().wstring();
                            std::replace(indexPath.begin(), indexPath.end(), L'\\', L'/');
                            std::wstring url = L"file:///" + indexPath;
                            g_webview->Navigate(url.c_str());

                            EventRegistrationToken token{};
                            g_webview->add_WebMessageReceived(
                                Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                                    [](ICoreWebView2 *sender, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT
                                    {
                                        PWSTR msgJsonW = nullptr;
                                        args->get_WebMessageAsJson(&msgJsonW);
                                        if (!msgJsonW)
                                            return S_OK;

                                        std::wstring wmsg(msgJsonW);
                                        CoTaskMemFree(msgJsonW);

                                        std::string utf8Msg = wideToUtf8(wmsg);
                                        Json msg = Json::parse(utf8Msg);
                                        std::string action = msg["action"].asString();

                                        if (action != "getProjectState" && action != "getRequirements" &&
                                            action != "newProject" && action != "saveProject" &&
                                            action != "saveProjectToPath" && action != "openProject" &&
                                            action != "openProjectFromPath" && action != "focusRequirement" &&
                                            action != "pickMediaFile" && action != "pickIconFile" &&
                                            action != "openExternalFile" && action != "openExternalUrl")
                                        {
                                            g_isDirty = true;
                                        }

                                        if (action == "getProjectState" || action == "getRequirements")
                                        {
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "newProject")
                                        {
                                            g_requirementService.newProject(
                                                msg["project_name"].asString("New Requira Project"),
                                                msg["author"].asString("Author"));
                                            saveLastOpenedFileToConfig(L"");
                                            updateMainWindowTitle();
    g_isDirty = false;
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Created new project");
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "saveProject")
                                        {
                                            bool saveAs = msg["saveAs"].asBool(false);
                                            std::wstring targetPath = g_requirementService.getCurrentProjectFile();
                                            if (saveAs || targetPath.empty())
                                            {
                                                targetPath = showSaveRequiraDialog(g_mainHwnd);
                                            }
                                            if (!targetPath.empty())
                                            {
                                                startAsyncSaveProject(targetPath);
                                            }
                                        }
                                        else if (action == "saveProjectToPath")
                                        {
                                            std::wstring targetPath = utf8ToWide(msg["filePath"].asString());
                                            if (!targetPath.empty())
                                            {
                                                startAsyncSaveProject(targetPath);
                                            }
                                        }
                                        else if (action == "openProject")
                                        {
                                            std::wstring srcPath = showOpenRequiraDialog(g_mainHwnd);
                                            if (!srcPath.empty())
                                            {
                                                bool ok = g_requirementService.loadProject(srcPath);
                                                if (ok)
                                                {
                                                    saveLastOpenedFileToConfig(srcPath);
                                                    updateMainWindowTitle();
    g_isDirty = false;
                                                }
                                                std::string status = ok ? ("Loaded project from " + wideToUtf8(srcPath)) : "Failed to load .requira file";
                                                std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", status);
                                                sender->PostWebMessageAsJson(resp.c_str());
                                            }
                                        }
                                        else if (action == "openProjectFromPath")
                                        {
                                            std::wstring srcPath = utf8ToWide(msg["filePath"].asString());
                                            if (!srcPath.empty())
                                            {
                                                bool ok = g_requirementService.loadProject(srcPath);
                                                if (ok)
                                                {
                                                    saveLastOpenedFileToConfig(srcPath);
                                                    updateMainWindowTitle();
    g_isDirty = false;
                                                }
                                                std::string status = ok ? ("Loaded project from " + wideToUtf8(srcPath)) : "Failed to load .requira file";
                                                std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", status);
                                                sender->PostWebMessageAsJson(resp.c_str());
                                            }
                                        }
                                        else if (action == "updateMetadata")
                                        {
                                            g_requirementService.updateMetadata(
                                                msg["project_name"].asString(),
                                                msg["author"].asString(),
                                                msg["created_datetime"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "addProduct")
                                        {
                                            std::string newProdId = g_requirementService.addProduct(
                                                msg["product_name"].asString(),
                                                msg["product_icon"].asString(),
                                                msg["copy_from_product_id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Product added:" + newProdId);
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "updateProduct")
                                        {
                                            g_requirementService.updateProduct(
                                                msg["id"].asString(),
                                                msg["product_name"].asString(),
                                                msg["product_icon"].asString(),
                                                msg["focused_requirement_id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "deleteProduct")
                                        {
                                            g_requirementService.deleteProduct(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "reorderProducts")
                                        {
                                            std::vector<std::string> ids;
                                            const Json &arr = msg["product_ids"];
                                            if (arr.isArray())
                                            {
                                                for (const auto &item : arr.asArray())
                                                {
                                                    ids.push_back(item.asString());
                                                }
                                            }
                                            g_requirementService.reorderProducts(ids);
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "focusRequirement")
                                        {
                                            g_requirementService.setFocusedRequirement(
                                                msg["product_id"].asString(),
                                                msg["requirement_id"].asString());
                                        }
                                        else if (action == "addVersion")
                                        {
                                            std::string newVerId = g_requirementService.addVersion(
                                                msg["product_id"].asString(),
                                                msg["version_number"].asString(),
                                                msg["version_name"].asString(),
                                                msg["version_description"].asString(),
                                                msg["version_icon"].asString(),
                                                msg["release_date"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Version added:" + newVerId);
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "updateVersion")
                                        {
                                            g_requirementService.updateVersion(
                                                msg["id"].asString(),
                                                msg["version_number"].asString(),
                                                msg["version_name"].asString(),
                                                msg["version_description"].asString(),
                                                msg["version_icon"].asString(),
                                                msg["release_date"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "deleteVersion")
                                        {
                                            g_requirementService.deleteVersion(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "addRequirement")
                                        {
                                            std::string newReqId = g_requirementService.addRequirement(
                                                msg["product_id"].asString(),
                                                msg["version_id"].asString(),
                                                msg["parent_id"].asString(),
                                                msg["title"].asString(),
                                                msg["color"].asString("#3b82f6"),
                                                msg["after_req_id"].asString(""));
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Requirement added:" + newReqId);
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "cloneRequirement")
                                        {
                                            std::string newReqId = g_requirementService.addRequirementByCloning(
                                                msg["source_req_id"].asString(),
                                                msg["target_product_id"].asString(),
                                                msg["target_version_id"].asString(),
                                                msg["target_parent_id"].asString(),
                                                msg["concept_name"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Requirement added:" + newReqId);
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "updateRequirement")
                                        {
                                            Requirement r;
                                            r.id = msg["id"].asString();
                                            r.title = msg["title"].asString();
                                            r.color = msg["color"].asString();
                                            r.equivalent_link_id = msg["equivalent_link_id"].asString();
                                            if (msg["content"].isArray())
                                                r.content = msg["content"].dump();
                                            else
                                                r.content = msg["content"].asString("[]");

                                            if (msg["status"].isObject() || msg["status"].isArray())
                                                r.status = msg["status"].dump();
                                            else
                                                r.status = msg["status"].asString();

                                            g_requirementService.updateRequirementFull(r);
                                        }
                                        else if (action == "deleteRequirement")
                                        {
                                            g_requirementService.deleteRequirementTree(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "rearrangeRequirement")
                                        {
                                            g_requirementService.rearrangeRequirement(
                                                msg["id"].asString(),
                                                msg["direction"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "indentRequirement")
                                        {
                                            g_requirementService.indentRequirement(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "outdentRequirement")
                                        {
                                            g_requirementService.outdentRequirement(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "changeRequirementParent")
                                        {
                                            g_requirementService.changeRequirementParent(
                                                msg["id"].asString(),
                                                msg["new_parent_id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "pasteRequirement")
                                        {
                                            std::string newReqId = g_requirementService.pasteRequirement(
                                                msg["source_req_id"].asString(),
                                                msg["mode"].asString("copy"),
                                                msg["target_product_id"].asString(),
                                                msg["target_version_id"].asString(),
                                                msg["target_parent_id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson(L"projectState", "Requirement added:" + newReqId);
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "upsertEquivalentLink")
                                        {
                                            g_requirementService.upsertEquivalentLink(
                                                msg["id"].asString(),
                                                msg["concept_name"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "deleteEquivalentLink")
                                        {
                                            g_requirementService.deleteEquivalentLink(msg["id"].asString());
                                            std::wstring resp = g_requirementService.getProjectStateAsJson();
                                            sender->PostWebMessageAsJson(resp.c_str());
                                        }
                                        else if (action == "saveMediaBase64")
                                        {
                                            std::string versionId = msg["version_id"].asString();
                                            std::string reqId = msg["req_id"].asString();
                                            std::string filename = msg["filename"].asString("pasted.png");
                                            std::string base64Data = msg["base64_data"].asString();
                                            std::string blockType = msg["block_type"].asString("image");
                                            std::string requestId = msg["request_id"].asString();

                                            std::string relPath = g_requirementService.saveBase64Media(versionId, reqId, filename, base64Data);
                                            Json out = Json::object();
                                            out["action"] = "mediaSaved";
                                            Json pl = Json::object();
                                            pl["request_id"] = requestId;
                                            pl["relative_path"] = relPath;
                                            pl["filename"] = filename;
                                            pl["block_type"] = blockType;
                                            pl["req_id"] = reqId;
                                            out["payload"] = pl;
                                            std::wstring wout = utf8ToWide(out.dump());
                                            sender->PostWebMessageAsJson(wout.c_str());
                                        }
                                        else if (action == "pickMediaFile")
                                        {
                                            std::string versionId = msg["version_id"].asString();
                                            std::string reqId = msg["req_id"].asString();
                                            std::string blockType = msg["block_type"].asString("file");
                                            std::string requestId = msg["request_id"].asString();

                                            std::wstring picked = showOpenMediaDialog(g_mainHwnd, blockType);
                                            if (!picked.empty())
                                            {
                                                std::string relPath = g_requirementService.copyExternalMedia(versionId, reqId, picked);
                                                std::string fname = wideToUtf8(fs::path(picked).filename().wstring());
                                                Json out = Json::object();
                                                out["action"] = "mediaSaved";
                                                Json pl = Json::object();
                                                pl["request_id"] = requestId;
                                                pl["relative_path"] = relPath;
                                                pl["filename"] = fname;
                                                pl["block_type"] = blockType;
                                                pl["req_id"] = reqId;
                                                out["payload"] = pl;
                                                std::wstring wout = utf8ToWide(out.dump());
                                                sender->PostWebMessageAsJson(wout.c_str());
                                            }
                                        }
                                        else if (action == "saveIconBase64")
                                        {
                                            std::string filename = msg["filename"].asString("icon.png");
                                            std::string base64Data = msg["base64_data"].asString();
                                            std::string targetContext = msg["target_context"].asString();

                                            std::string relPath = g_requirementService.saveBase64Icon(filename, base64Data);
                                            Json out = Json::object();
                                            out["action"] = "iconSaved";
                                            Json pl = Json::object();
                                            pl["target_context"] = targetContext;
                                            pl["relative_path"] = relPath;
                                            out["payload"] = pl;
                                            std::wstring wout = utf8ToWide(out.dump());
                                            sender->PostWebMessageAsJson(wout.c_str());
                                        }
                                        else if (action == "pickIconFile")
                                        {
                                            std::string targetContext = msg["target_context"].asString();
                                            std::wstring picked = showOpenMediaDialog(g_mainHwnd, "icon");
                                            if (!picked.empty())
                                            {
                                                std::string relPath = g_requirementService.copyExternalIcon(picked);
                                                Json out = Json::object();
                                                out["action"] = "iconSaved";
                                                Json pl = Json::object();
                                                pl["target_context"] = targetContext;
                                                pl["relative_path"] = relPath;
                                                out["payload"] = pl;
                                                std::wstring wout = utf8ToWide(out.dump());
                                                sender->PostWebMessageAsJson(wout.c_str());
                                            }
                                        }
                                        else if (action == "openExternalFile")
                                        {
                                            std::string relPath = msg["relative_path"].asString();
                                            if (!relPath.empty())
                                            {
                                                fs::path fullPath = fs::path(g_requirementService.getWorkspaceDir()) / utf8ToWide(relPath);
                                                ShellExecuteW(g_mainHwnd, L"open", fullPath.wstring().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                                            }
                                        }
                                        else if (action == "openExternalUrl")
                                        {
                                            std::string url = msg["url"].asString();
                                            if (url.rfind("http://", 0) == 0 || url.rfind("https://", 0) == 0)
                                            {
                                                std::wstring urlW = utf8ToWide(url);
                                                ShellExecuteW(g_mainHwnd, L"open", urlW.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                                            }
                                        }

                                        return S_OK;
                                    })
                                    .Get(),
                                &token);

                            return S_OK;
                        })
                        .Get());

                return S_OK;
            })
            .Get());

    return SUCCEEDED(hr);
}

void WebViewBridge::resize(HWND hwnd)
{
    if (!g_controller)
        return;

    RECT bounds;
    GetClientRect(hwnd, &bounds);
    g_controller->put_Bounds(bounds);
}

void WebViewBridge::reload()
{
    if (g_webview)
    {
        g_webview->Reload();
    }
}

void WebViewBridge::onAsyncSaveComplete(bool ok)
{
    g_saveInFlight = false;
    if (!ok)
    {
        g_isDirty = true;
    }
    if (g_webview)
    {
        Json root = Json::object();
        root["action"] = "projectSaved";
        Json payload = Json::object();
        payload["ok"] = ok;
        payload["currentFilePath"] = wideToUtf8(g_pendingSavePath);
        payload["statusMessage"] = ok
            ? ("Saved project to " + wideToUtf8(g_pendingSavePath))
            : "Failed to save .requira file";
        root["payload"] = payload;
        std::wstring resp = utf8ToWide(root.dump());
        g_webview->PostWebMessageAsJson(resp.c_str());
    }
}

bool WebViewBridge::hasUnsavedChanges() const
{
    return g_isDirty;
}

bool WebViewBridge::saveBeforeClose()
{
    std::wstring targetPath = g_requirementService.getCurrentProjectFile();
    if (targetPath.empty())
    {
        targetPath = showSaveRequiraDialog(g_mainHwnd);
    }
    if (targetPath.empty())
        return false;

    if (g_requirementService.saveProject(targetPath))
    {
        saveLastOpenedFileToConfig(targetPath);
        updateMainWindowTitle();
        g_isDirty = false;
        return true;
    }
    return false;
}
