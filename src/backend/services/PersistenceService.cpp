#include "PersistenceService.h"
#include <sqlite3.h>
#include <windows.h>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <chrono>
#include <iomanip>
#include <algorithm>
#include <optional>

namespace fs = std::filesystem;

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

static std::string currentIsoDateTime()
{
    auto now = std::chrono::system_clock::now();
    auto t = std::chrono::system_clock::to_time_t(now);
    std::tm tm{};
    localtime_s(&tm, &t);
    std::ostringstream oss;
    oss << std::put_time(&tm, "%Y-%m-%d %H:%M:%S");
    return oss.str();
}

static std::string currentIsoDate()
{
    auto now = std::chrono::system_clock::now();
    auto t = std::chrono::system_clock::to_time_t(now);
    std::tm tm{};
    localtime_s(&tm, &t);
    std::ostringstream oss;
    oss << std::put_time(&tm, "%Y-%m-%d");
    return oss.str();
}

static std::vector<unsigned char> decodeBase64(const std::string &input)
{
    // Strip data URL prefix if present (e.g. "data:image/png;base64,...")
    std::string b64 = input;
    size_t comma = b64.find(',');
    if (comma != std::string::npos && b64.substr(0, 5) == "data:")
    {
        b64 = b64.substr(comma + 1);
    }

    static const int T[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
        52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
        15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
        41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
    };

    std::vector<unsigned char> out;
    out.reserve(b64.size() * 3 / 4);
    int val = 0, valb = -8;
    for (unsigned char c : b64)
    {
        if (T[c] == -1)
        {
            if (c == '=')
                break;
            continue;
        }
        val = (val << 6) + T[c];
        valb += 6;
        if (valb >= 0)
        {
            out.push_back(static_cast<unsigned char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return out;
}

static std::string sanitizeFilename(const std::string &name)
{
    std::string out;
    for (char c : name)
    {
        if (std::isalnum(static_cast<unsigned char>(c)) || c == '.' || c == '-' || c == '_')
            out.push_back(c);
        else
            out.push_back('_');
    }
    if (out.empty())
        out = "file.bin";
    return out;
}

static bool runCommandSilent(const std::wstring &cmdLine)
{
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;

    PROCESS_INFORMATION pi{};
    std::wstring mutableCmd = cmdLine;
    if (!CreateProcessW(nullptr, &mutableCmd[0], nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi))
    {
        return false;
    }
    WaitForSingleObject(pi.hProcess, 30000);
    DWORD exitCode = 1;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return exitCode == 0;
}

PersistenceService::PersistenceService() = default;

PersistenceService::~PersistenceService()
{
    close();
}

void PersistenceService::close()
{
    if (db_)
    {
        sqlite3_exec(db_, "PRAGMA wal_checkpoint(FULL);", nullptr, nullptr, nullptr);
        sqlite3_close(db_);
        db_ = nullptr;
    }
}

std::string PersistenceService::getWorkspaceDirUtf8() const
{
    std::string s = wideToUtf8(workspaceDir_);
    std::replace(s.begin(), s.end(), '\\', '/');
    return s;
}

bool PersistenceService::init(const std::wstring &workspaceDir)
{
    workspaceDir_ = workspaceDir;
    std::error_code ec;
    fs::create_directories(fs::path(workspaceDir_) / L"icons", ec);
    fs::create_directories(fs::path(workspaceDir_) / L"versions", ec);

    dbPath_ = (fs::path(workspaceDir_) / L"project.db").wstring();
    if (!openDb())
        return false;
    if (!createTables())
        return false;

    seedInitialDataIfEmpty();
    return true;
}

bool PersistenceService::openDb()
{
    close();
    int rc = sqlite3_open16(dbPath_.c_str(), &db_);
    if (rc != SQLITE_OK)
    {
        return false;
    }
    sqlite3_exec(db_, "PRAGMA foreign_keys = OFF;", nullptr, nullptr, nullptr);
    sqlite3_exec(db_, "PRAGMA journal_mode = WAL;", nullptr, nullptr, nullptr);
    sqlite3_exec(db_, "PRAGMA synchronous = NORMAL;", nullptr, nullptr, nullptr);
    return true;
}

bool PersistenceService::createTables()
{
    if (!db_)
        return false;

    const char *sql = R"SQL(
        CREATE TABLE IF NOT EXISTS metadata (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            project_name TEXT NOT NULL,
            author TEXT NOT NULL,
            created_datetime TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS equivalent_link (
            id TEXT PRIMARY KEY,
            concept_name TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS product (
            id TEXT PRIMARY KEY,
            product_name TEXT NOT NULL,
            product_icon TEXT,
            focused_requirement_id TEXT,
            sort_order INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS version (
            id TEXT PRIMARY KEY,
            product_id TEXT NOT NULL,
            version_number TEXT NOT NULL,
            version_name TEXT,
            version_description TEXT,
            version_icon TEXT,
            release_date TEXT,
            sort_order INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS requirement (
            id TEXT PRIMARY KEY,
            color TEXT,
            parent_id TEXT,
            order_index INTEGER DEFAULT 0,
            product_id TEXT,
            equivalent_link_id TEXT,
            version_id TEXT,
            title TEXT NOT NULL,
            content TEXT,
            status TEXT
        );
    )SQL";

    char *err = nullptr;
    int rc = sqlite3_exec(db_, sql, nullptr, nullptr, &err);
    if (rc != SQLITE_OK)
    {
        if (err)
            sqlite3_free(err);
        return false;
    }
    return true;
}

bool PersistenceService::resetEmptyProject(const std::string &projectName, const std::string &author)
{
    close();
    std::error_code ec;
    fs::remove_all(fs::path(workspaceDir_), ec);
    fs::create_directories(fs::path(workspaceDir_) / L"icons", ec);
    fs::create_directories(fs::path(workspaceDir_) / L"versions", ec);

    if (!openDb() || !createTables())
        return false;

    ProjectMetadata meta;
    meta.project_name = projectName.empty() ? "New Requira Project" : projectName;
    meta.author = author.empty() ? "Author" : author;
    meta.created_datetime = currentIsoDateTime();
    updateMetadata(meta);

    // Create 1 initial product with version 0.0.0
    Product p;
    p.id = "prod_1";
    p.product_name = "Main Product";
    p.product_icon = "";
    p.focused_requirement_id = "";
    insertProduct(p);

    Version v;
    v.id = "ver_1";
    v.product_id = p.id;
    v.version_number = "0.0.0";
    v.version_name = "Initial Version";
    v.version_description = "Initial baseline version";
    v.version_icon = "";
    v.release_date = currentIsoDate();
    insertVersion(v);

    return true;
}

void PersistenceService::seedInitialDataIfEmpty()
{
    auto products = getProducts();
    if (!products.empty())
        return;

    // Seed metadata
    ProjectMetadata meta;
    meta.project_name = "Requira Cloud Suite";
    meta.author = "System Architect";
    meta.created_datetime = currentIsoDateTime();
    updateMetadata(meta);

    // Seed equivalent links
    EquivalentLink eqAuth{"eq_login", "User Authentication & Login"};
    EquivalentLink eqProfile{"eq_profile", "User Profile Management"};
    EquivalentLink eqSync{"eq_sync", "Real-Time Data Synchronization"};
    upsertEquivalentLink(eqAuth);
    upsertEquivalentLink(eqProfile);
    upsertEquivalentLink(eqSync);

    // Seed Products
    Product pWeb{"prod_web", "Web Portal", "", "req_web_v2_login"};
    Product pMobile{"prod_mobile", "Mobile App", "", "req_mob_v1_login"};
    Product pDesktop{"prod_desktop", "Desktop Client", "", "req_desk_v1_login"};
    insertProduct(pWeb);
    insertProduct(pMobile);
    insertProduct(pDesktop);

    // Seed Versions
    std::string today = currentIsoDate();
    Version vWeb1{"ver_web_0", "prod_web", "0.0.0", "Alpha Baseline", "Initial web portal specification", "", today};
    Version vWeb2{"ver_web_1", "prod_web", "1.0.0", "GA Release", "Production release with MFA and OAuth", "", today};
    Version vMob1{"ver_mob_0", "prod_mobile", "0.0.0", "Mobile MVP", "iOS & Android baseline", "", today};
    Version vDesk1{"ver_desk_0", "prod_desktop", "0.0.0", "Desktop Core", "Win32 & macOS native client", "", today};
    insertVersion(vWeb1);
    insertVersion(vWeb2);
    insertVersion(vMob1);
    insertVersion(vDesk1);

    // Helper for status JSON
    auto makeStatus = [&](const std::string &current, bool draft, bool approved, bool impl, bool test, bool comp) {
        Json j = Json::object();
        j["current"] = current;
        Json ts = Json::object();
        ts["draft"] = draft ? today + " 09:00:00" : "";
        ts["approved"] = approved ? today + " 10:15:00" : "";
        ts["implementing"] = impl ? today + " 11:30:00" : "";
        ts["testing"] = test ? today + " 14:00:00" : "";
        ts["completed"] = comp ? today + " 16:45:00" : "";
        ts["obsoleted"] = "";
        j["timestamps"] = ts;
        return j.dump();
    };

    // Web v0.0.0 requirements
    {
        Requirement r1;
        r1.id = "req_web_v1_login";
        r1.color = "#3b82f6";
        r1.parent_id = "";
        r1.order = 0;
        r1.product_id = "prod_web";
        r1.version_id = "ver_web_0";
        r1.equivalent_link_id = "eq_login";
        r1.title = "Authentication & Session Security";
        r1.status = makeStatus("completed", true, true, true, true, true);
        r1.content = R"([{"id":"b1","type":"text","value":"Users must authenticate using email and password with bcrypt work factor 12.","meta":{}},{"id":"b2","type":"math","value":"T_{hash} \\ge 2^{12} \\cdot c_{bcrypt}","meta":{"caption":"Hash complexity requirement"}}])";
        insertRequirement(r1);

        Requirement r2;
        r2.id = "req_web_v1_oauth";
        r2.color = "#6366f1";
        r2.parent_id = "req_web_v1_login";
        r2.order = 0;
        r2.product_id = "prod_web";
        r2.version_id = "ver_web_0";
        r2.equivalent_link_id = "";
        r2.title = "Legacy Basic Auth Support";
        r2.status = makeStatus("approved", true, true, false, false, false);
        r2.content = R"([{"id":"b3","type":"text","value":"Temporary fallback basic auth endpoint for internal testing.","meta":{}}])";
        insertRequirement(r2);

        Requirement r3;
        r3.id = "req_web_v1_profile";
        r3.color = "#10b981";
        r3.parent_id = "";
        r3.order = 1;
        r3.product_id = "prod_web";
        r3.version_id = "ver_web_0";
        r3.equivalent_link_id = "eq_profile";
        r3.title = "User Profile & Avatar";
        r3.status = makeStatus("implementing", true, true, true, false, false);
        r3.content = R"([{"id":"b4","type":"text","value":"Allow editing display name and uploading profile avatar.","meta":{}}])";
        insertRequirement(r3);
    }

    // Web v1.0.0 requirements (demonstrating version diff: modified content, deleted Legacy Basic Auth, added OAuth2 & Sync)
    {
        Requirement r1;
        r1.id = "req_web_v2_login";
        r1.color = "#3b82f6";
        r1.parent_id = "";
        r1.order = 0;
        r1.product_id = "prod_web";
        r1.version_id = "ver_web_1";
        r1.equivalent_link_id = "eq_login";
        r1.title = "Authentication & Session Security";
        r1.status = makeStatus("completed", true, true, true, true, true);
        r1.content = R"([{"id":"b1","type":"text","value":"Users must authenticate using email/password or hardware passkeys (WebAuthn) with short-lived JWT access tokens (15m TTL) and rotating refresh tokens.","meta":{}},{"id":"b2","type":"math","value":"P_{collision} \\le 2^{-128}, \\quad TTL_{access} = 900\\text{ s}","meta":{"caption":"Token entropy and expiration"}},{"id":"b3","type":"code","value":"POST /api/v1/auth/login\nContent-Type: application/json\n\n{\n  \"email\": \"user@example.com\",\n  \"mfa_code\": \"492810\"\n}","meta":{"language":"http"}}])";
        insertRequirement(r1);

        Requirement r2;
        r2.id = "req_web_v2_mfa";
        r2.color = "#8b5cf6";
        r2.parent_id = "req_web_v2_login";
        r2.order = 0;
        r2.product_id = "prod_web";
        r2.version_id = "ver_web_1";
        r2.equivalent_link_id = "";
        r2.title = "TOTP Multi-Factor Authentication";
        r2.status = makeStatus("completed", true, true, true, true, true);
        r2.content = R"([{"id":"b4","type":"text","value":"Support RFC 6238 TOTP authenticator apps with 30-second time step and 8 backup recovery codes.","meta":{}}])";
        insertRequirement(r2);

        Requirement r3;
        r3.id = "req_web_v2_profile";
        r3.color = "#10b981";
        r3.parent_id = "";
        r3.order = 1;
        r3.product_id = "prod_web";
        r3.version_id = "ver_web_1";
        r3.equivalent_link_id = "eq_profile";
        r3.title = "User Profile & Avatar";
        r3.status = makeStatus("completed", true, true, true, true, true);
        r3.content = R"([{"id":"b5","type":"text","value":"Allow editing display name and uploading profile avatar.","meta":{}}])";
        insertRequirement(r3);

        Requirement r4;
        r4.id = "req_web_v2_sync";
        r4.color = "#f59e0b";
        r4.parent_id = "";
        r4.order = 2;
        r4.product_id = "prod_web";
        r4.version_id = "ver_web_1";
        r4.equivalent_link_id = "eq_sync";
        r4.title = "Real-Time WebSocket Sync";
        r4.status = makeStatus("testing", true, true, true, true, false);
        r4.content = R"([{"id":"b6","type":"text","value":"Synchronize requirement tree mutations across active browser tabs within 100ms.","meta":{}}])";
        insertRequirement(r4);
    }

    // Mobile v0.0.0 requirements
    {
        Requirement r1;
        r1.id = "req_mob_v1_login";
        r1.color = "#3b82f6";
        r1.parent_id = "";
        r1.order = 0;
        r1.product_id = "prod_mobile";
        r1.version_id = "ver_mob_0";
        r1.equivalent_link_id = "eq_login";
        r1.title = "Biometric & OAuth Login";
        r1.status = makeStatus("completed", true, true, true, true, true);
        r1.content = R"([{"id":"m1","type":"text","value":"Support FaceID / TouchID and Android BiometricPrompt backed by Keystore hardware-backed keys.","meta":{}}])";
        insertRequirement(r1);

        Requirement r2;
        r2.id = "req_mob_v1_profile";
        r2.color = "#10b981";
        r2.parent_id = "";
        r2.order = 1;
        r2.product_id = "prod_mobile";
        r2.version_id = "ver_mob_0";
        r2.equivalent_link_id = "eq_profile";
        r2.title = "Mobile Profile Card & Camera Upload";
        r2.status = makeStatus("implementing", true, true, true, false, false);
        r2.content = R"([{"id":"m2","type":"text","value":"Capture profile picture directly from device camera with automatic square cropping.","meta":{}}])";
        insertRequirement(r2);
    }

    // Desktop v0.0.0 requirements
    {
        Requirement r1;
        r1.id = "req_desk_v1_login";
        r1.color = "#3b82f6";
        r1.parent_id = "";
        r1.order = 0;
        r1.product_id = "prod_desktop";
        r1.version_id = "ver_desk_0";
        r1.equivalent_link_id = "eq_login";
        r1.title = "OS Keychain SSO Login";
        r1.status = makeStatus("completed", true, true, true, true, true);
        r1.content = R"([{"id":"d1","type":"text","value":"Store session credentials in Windows Credential Locker (DPAPI) and macOS Keychain.","meta":{}}])";
        insertRequirement(r1);

        Requirement r2;
        r2.id = "req_desk_v1_sync";
        r2.color = "#f59e0b";
        r2.parent_id = "";
        r2.order = 1;
        r2.product_id = "prod_desktop";
        r2.version_id = "ver_desk_0";
        r2.equivalent_link_id = "eq_sync";
        r2.title = "Offline SQLite Delta Sync";
        r2.status = makeStatus("draft", true, false, false, false, false);
        r2.content = R"([{"id":"d2","type":"text","value":"Queue local edits in SQLite while offline and reconcile CRDT deltas upon reconnection.","meta":{}}])";
        insertRequirement(r2);
    }
}

void PersistenceService::flushForArchive()
{
    ProjectMetadata meta = getMetadata();
    {
        fs::path metaPath = fs::path(workspaceDir_) / L"metadata.json";
        std::ofstream f(metaPath, std::ios::binary);
        if (f)
            f << meta.toJson().dump();
    }
    if (db_)
    {
        sqlite3_db_cacheflush(db_);
        sqlite3_exec(db_, "PRAGMA wal_checkpoint(TRUNCATE);", nullptr, nullptr, nullptr);
    }
}

bool PersistenceService::archiveDirectoryToZip(const std::wstring &workspaceDir, const std::wstring &filePath)
{
    std::error_code ec;
    std::wstring tmpPath = filePath + L".tmp";
    fs::remove(fs::path(tmpPath), ec);

    // Use store mode (zip:compression=store) so large embedded videos/media are packaged at raw I/O speed without CPU zlib overhead
    std::wstring cmd = L"tar.exe --format=zip --options zip:compression=store -cf \"" + tmpPath + L"\" -C \"" + workspaceDir + L"\" .";
    bool ok = runCommandSilent(cmd);
    if (!ok || !fs::exists(fs::path(tmpPath), ec))
    {
        fs::remove(fs::path(tmpPath), ec);
        return false;
    }

    if (!MoveFileExW(tmpPath.c_str(), filePath.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
    {
        fs::remove(fs::path(filePath), ec);
        fs::rename(fs::path(tmpPath), fs::path(filePath), ec);
        if (ec)
        {
            fs::remove(fs::path(tmpPath), ec);
            return false;
        }
    }
    return fs::exists(fs::path(filePath), ec);
}

bool PersistenceService::saveToRequiraFile(const std::wstring &filePath)
{
    flushForArchive();
    return archiveDirectoryToZip(workspaceDir_, filePath);
}

bool PersistenceService::loadFromRequiraFile(const std::wstring &filePath)
{
    std::error_code ec;
    if (!fs::exists(fs::path(filePath), ec))
        return false;

    close();

    // Prepare a temporary extraction folder first to avoid losing workspace on invalid archive
    fs::path tempExtract = fs::path(workspaceDir_).parent_path() / L"workspace_extract_tmp";
    fs::remove_all(tempExtract, ec);
    fs::create_directories(tempExtract, ec);

    std::wstring cmd = L"tar.exe -xf \"" + filePath + L"\" -C \"" + tempExtract.wstring() + L"\"";
    bool ok = runCommandSilent(cmd);
    if (!ok || !fs::exists(tempExtract / L"project.db", ec))
    {
        fs::remove_all(tempExtract, ec);
        openDb();
        return false;
    }

    // Replace workspaceDir_ with extracted content
    fs::remove_all(fs::path(workspaceDir_), ec);
    fs::rename(tempExtract, fs::path(workspaceDir_), ec);
    if (ec)
    {
        fs::create_directories(fs::path(workspaceDir_), ec);
        fs::copy(tempExtract, fs::path(workspaceDir_), fs::copy_options::recursive | fs::copy_options::overwrite_existing, ec);
        fs::remove_all(tempExtract, ec);
    }

    fs::create_directories(fs::path(workspaceDir_) / L"icons", ec);
    fs::create_directories(fs::path(workspaceDir_) / L"versions", ec);

    if (!openDb() || !createTables())
        return false;

    return true;
}

ProjectMetadata PersistenceService::getMetadata()
{
    ProjectMetadata m;
    m.created_datetime = currentIsoDateTime();
    if (!db_)
        return m;

    const char *sql = "SELECT project_name, author, created_datetime FROM metadata WHERE id = 1;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
    {
        if (sqlite3_step(stmt) == SQLITE_ROW)
        {
            const char *pn = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 0));
            const char *au = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            const char *dt = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 2));
            if (pn) m.project_name = pn;
            if (au) m.author = au;
            if (dt) m.created_datetime = dt;
        }
        sqlite3_finalize(stmt);
    }
    return m;
}

bool PersistenceService::updateMetadata(const ProjectMetadata &meta)
{
    if (!db_)
        return false;
    const char *sql = "INSERT INTO metadata (id, project_name, author, created_datetime) VALUES (1, ?, ?, ?) "
                      "ON CONFLICT(id) DO UPDATE SET project_name = excluded.project_name, author = excluded.author, created_datetime = excluded.created_datetime;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, meta.project_name.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, meta.author.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, meta.created_datetime.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);

    // Also write metadata.json on disk
    fs::path metaPath = fs::path(workspaceDir_) / L"metadata.json";
    std::ofstream f(metaPath, std::ios::binary);
    if (f)
        f << meta.toJson().dump();

    return rc == SQLITE_DONE;
}

std::vector<EquivalentLink> PersistenceService::getEquivalentLinks()
{
    std::vector<EquivalentLink> out;
    if (!db_)
        return out;
    const char *sql = "SELECT id, concept_name FROM equivalent_link ORDER BY rowid ASC;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
    {
        while (sqlite3_step(stmt) == SQLITE_ROW)
        {
            EquivalentLink l;
            const char *id = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 0));
            const char *cn = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            if (id) l.id = id;
            if (cn) l.concept_name = cn;
            out.push_back(std::move(l));
        }
        sqlite3_finalize(stmt);
    }
    return out;
}

bool PersistenceService::upsertEquivalentLink(const EquivalentLink &link)
{
    if (!db_)
        return false;
    const char *sql = "INSERT INTO equivalent_link (id, concept_name) VALUES (?, ?) "
                      "ON CONFLICT(id) DO UPDATE SET concept_name = excluded.concept_name;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, link.id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, link.concept_name.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

bool PersistenceService::deleteEquivalentLink(const std::string &id)
{
    if (!db_)
        return false;
    // Clear equivalent_link_id on requirements referencing this link
    {
        const char *sql = "UPDATE requirement SET equivalent_link_id = '' WHERE equivalent_link_id = ?;";
        sqlite3_stmt *stmt = nullptr;
        if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
        {
            sqlite3_bind_text(stmt, 1, id.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_step(stmt);
            sqlite3_finalize(stmt);
        }
    }
    const char *sql = "DELETE FROM equivalent_link WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

std::vector<Product> PersistenceService::getProducts()
{
    std::vector<Product> out;
    if (!db_)
        return out;
    const char *sql = "SELECT id, product_name, product_icon, focused_requirement_id FROM product ORDER BY sort_order ASC, rowid ASC;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
    {
        while (sqlite3_step(stmt) == SQLITE_ROW)
        {
            Product p;
            const char *id = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 0));
            const char *pn = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            const char *pi = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 2));
            const char *fr = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 3));
            if (id) p.id = id;
            if (pn) p.product_name = pn;
            if (pi) p.product_icon = pi;
            if (fr) p.focused_requirement_id = fr;
            out.push_back(std::move(p));
        }
        sqlite3_finalize(stmt);
    }
    return out;
}

bool PersistenceService::insertProduct(const Product &p)
{
    if (!db_)
        return false;
    const char *sql = "INSERT INTO product (id, product_name, product_icon, focused_requirement_id, sort_order) "
                      "VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM product));";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, p.id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, p.product_name.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, p.product_icon.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 4, p.focused_requirement_id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

bool PersistenceService::reorderProducts(const std::vector<std::string> &orderedIds)
{
    if (!db_)
        return false;
    const char *sql = "UPDATE product SET sort_order = ? WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    for (size_t i = 0; i < orderedIds.size(); ++i)
    {
        sqlite3_reset(stmt);
        sqlite3_clear_bindings(stmt);
        sqlite3_bind_int(stmt, 1, static_cast<int>(i));
        sqlite3_bind_text(stmt, 2, orderedIds[i].c_str(), -1, SQLITE_TRANSIENT);
        sqlite3_step(stmt);
    }
    sqlite3_finalize(stmt);
    return true;
}

bool PersistenceService::updateProduct(const Product &p)
{
    if (!db_)
        return false;
    const char *sql = "UPDATE product SET product_name = ?, product_icon = ?, focused_requirement_id = ? WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, p.product_name.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, p.product_icon.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, p.focused_requirement_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 4, p.id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

bool PersistenceService::deleteProduct(const std::string &id)
{
    if (!db_)
        return false;
    // Remove version folders on disk first
    auto versions = getVersionsByProduct(id);
    std::error_code ec;
    for (const auto &v : versions)
    {
        fs::remove_all(fs::path(workspaceDir_) / L"versions" / utf8ToWide(v.id), ec);
    }

    auto execDel = [&](const char *sql) {
        sqlite3_stmt *stmt = nullptr;
        if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
        {
            sqlite3_bind_text(stmt, 1, id.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_step(stmt);
            sqlite3_finalize(stmt);
        }
    };
    execDel("DELETE FROM requirement WHERE product_id = ?;");
    execDel("DELETE FROM version WHERE product_id = ?;");
    execDel("DELETE FROM product WHERE id = ?;");
    return true;
}

std::vector<Version> PersistenceService::getVersions()
{
    std::vector<Version> out;
    if (!db_)
        return out;
    const char *sql = "SELECT id, product_id, version_number, version_name, version_description, version_icon, release_date FROM version ORDER BY sort_order ASC, rowid ASC;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
    {
        while (sqlite3_step(stmt) == SQLITE_ROW)
        {
            Version v;
            const char *id = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 0));
            const char *pid = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            const char *vn = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 2));
            const char *vname = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 3));
            const char *vdesc = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 4));
            const char *vicon = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 5));
            const char *rdate = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 6));
            if (id) v.id = id;
            if (pid) v.product_id = pid;
            if (vn) v.version_number = vn;
            if (vname) v.version_name = vname;
            if (vdesc) v.version_description = vdesc;
            if (vicon) v.version_icon = vicon;
            if (rdate) v.release_date = rdate;
            out.push_back(std::move(v));
        }
        sqlite3_finalize(stmt);
    }
    return out;
}

std::vector<Version> PersistenceService::getVersionsByProduct(const std::string &productId)
{
    std::vector<Version> out;
    for (auto &v : getVersions())
    {
        if (v.product_id == productId)
            out.push_back(std::move(v));
    }
    return out;
}

bool PersistenceService::insertVersion(const Version &v)
{
    if (!db_)
        return false;
    const char *sql = "INSERT INTO version (id, product_id, version_number, version_name, version_description, version_icon, release_date) VALUES (?, ?, ?, ?, ?, ?, ?);";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, v.id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, v.product_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, v.version_number.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 4, v.version_name.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 5, v.version_description.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 6, v.version_icon.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 7, v.release_date.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);

    // Ensure disk directory exists for this version
    std::error_code ec;
    fs::create_directories(fs::path(workspaceDir_) / L"versions" / utf8ToWide(v.id) / L"requirements", ec);

    return rc == SQLITE_DONE;
}

bool PersistenceService::updateVersion(const Version &v)
{
    if (!db_)
        return false;
    const char *sql = "UPDATE version SET version_number = ?, version_name = ?, version_description = ?, version_icon = ?, release_date = ? WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, v.version_number.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, v.version_name.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, v.version_description.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 4, v.version_icon.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 5, v.release_date.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 6, v.id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

bool PersistenceService::deleteVersion(const std::string &id)
{
    if (!db_)
        return false;
    std::error_code ec;
    fs::remove_all(fs::path(workspaceDir_) / L"versions" / utf8ToWide(id), ec);

    auto execDel = [&](const char *sql) {
        sqlite3_stmt *stmt = nullptr;
        if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
        {
            sqlite3_bind_text(stmt, 1, id.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_step(stmt);
            sqlite3_finalize(stmt);
        }
    };
    execDel("DELETE FROM requirement WHERE version_id = ?;");
    execDel("DELETE FROM version WHERE id = ?;");
    return true;
}

std::vector<Requirement> PersistenceService::getAllRequirements()
{
    std::vector<Requirement> out;
    if (!db_)
        return out;
    const char *sql = "SELECT id, color, parent_id, order_index, product_id, equivalent_link_id, version_id, title, content, status "
                      "FROM requirement ORDER BY order_index ASC, rowid ASC;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK)
    {
        while (sqlite3_step(stmt) == SQLITE_ROW)
        {
            Requirement r;
            const char *id = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 0));
            const char *col = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            const char *par = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 2));
            int ord = sqlite3_column_int(stmt, 3);
            const char *pid = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 4));
            const char *eq = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 5));
            const char *vid = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 6));
            const char *t = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 7));
            const char *c = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 8));
            const char *s = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 9));

            if (id) r.id = id;
            if (col) r.color = col;
            if (par) r.parent_id = par;
            r.order = ord;
            if (pid) r.product_id = pid;
            if (eq) r.equivalent_link_id = eq;
            if (vid) r.version_id = vid;
            if (t) r.title = t;
            if (c) r.content = c;
            if (s) r.status = s;
            out.push_back(std::move(r));
        }
        sqlite3_finalize(stmt);
    }
    return out;
}

std::vector<Requirement> PersistenceService::getRequirementsByVersion(const std::string &versionId)
{
    std::vector<Requirement> out;
    for (auto &r : getAllRequirements())
    {
        if (r.version_id == versionId)
            out.push_back(std::move(r));
    }
    return out;
}

std::optional<Requirement> PersistenceService::getRequirementById(const std::string &id)
{
    for (auto &r : getAllRequirements())
    {
        if (r.id == id)
            return r;
    }
    return std::nullopt;
}

void PersistenceService::writeRequirementToDisk(const Requirement &r)
{
    if (r.version_id.empty() || r.id.empty())
        return;
    std::error_code ec;
    fs::path reqDir = fs::path(workspaceDir_) / L"versions" / utf8ToWide(r.version_id) / L"requirements" / utf8ToWide(r.id);
    fs::create_directories(reqDir / L"media", ec);

    // Write content.json on disk
    std::ofstream fc(reqDir / L"content.json", std::ios::binary);
    if (fc)
        fc << r.toJson().dump();
}

void PersistenceService::removeRequirementFromDisk(const std::string &versionId, const std::string &reqId)
{
    if (versionId.empty() || reqId.empty())
        return;
    std::error_code ec;
    fs::path reqDir = fs::path(workspaceDir_) / L"versions" / utf8ToWide(versionId) / L"requirements" / utf8ToWide(reqId);
    fs::remove_all(reqDir, ec);
}

bool PersistenceService::cloneRequirementDiskFolder(const std::string &srcVersionId, const std::string &srcReqId,
                                                    const std::string &dstVersionId, const std::string &dstReqId)
{
    std::error_code ec;
    fs::path srcDir = fs::path(workspaceDir_) / L"versions" / utf8ToWide(srcVersionId) / L"requirements" / utf8ToWide(srcReqId);
    fs::path dstDir = fs::path(workspaceDir_) / L"versions" / utf8ToWide(dstVersionId) / L"requirements" / utf8ToWide(dstReqId);
    fs::create_directories(dstDir / L"media", ec);
    if (!fs::exists(srcDir, ec))
        return true;

    fs::path srcContent = srcDir / L"content.json";
    if (fs::exists(srcContent, ec))
    {
        fs::copy_file(srcContent, dstDir / L"content.json", fs::copy_options::overwrite_existing, ec);
    }

    fs::path srcMedia = srcDir / L"media";
    if (fs::exists(srcMedia, ec) && fs::is_directory(srcMedia, ec))
    {
        for (const auto &entry : fs::directory_iterator(srcMedia, ec))
        {
            if (!entry.is_regular_file(ec))
                continue;
            fs::path dstFile = dstDir / L"media" / entry.path().filename();
            fs::remove(dstFile, ec);
            std::error_code linkEc;
            fs::create_hard_link(entry.path(), dstFile, linkEc);
            if (linkEc)
            {
                fs::copy_file(entry.path(), dstFile, fs::copy_options::overwrite_existing, ec);
            }
        }
    }
    return !ec;
}

bool PersistenceService::insertRequirement(const Requirement &r)
{
    if (!db_)
        return false;
    const char *sql = "INSERT INTO requirement (id, color, parent_id, order_index, product_id, equivalent_link_id, version_id, title, content, status) "
                      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, r.id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, r.color.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, r.parent_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_int(stmt, 4, r.order);
    sqlite3_bind_text(stmt, 5, r.product_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 6, r.equivalent_link_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 7, r.version_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 8, r.title.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 9, r.content.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 10, r.status.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);

    writeRequirementToDisk(r);
    return rc == SQLITE_DONE;
}

bool PersistenceService::updateRequirement(const Requirement &r)
{
    if (!db_)
        return false;
    const char *sql = "UPDATE requirement SET color = ?, parent_id = ?, order_index = ?, product_id = ?, equivalent_link_id = ?, version_id = ?, title = ?, content = ?, status = ? WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, r.color.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, r.parent_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_int(stmt, 3, r.order);
    sqlite3_bind_text(stmt, 4, r.product_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 5, r.equivalent_link_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 6, r.version_id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 7, r.title.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 8, r.content.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 9, r.status.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 10, r.id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);

    writeRequirementToDisk(r);
    return rc == SQLITE_DONE;
}

bool PersistenceService::deleteRequirement(const std::string &id)
{
    if (!db_)
        return false;
    auto reqOpt = getRequirementById(id);
    if (reqOpt)
    {
        removeRequirementFromDisk(reqOpt->version_id, reqOpt->id);
    }
    const char *sql = "DELETE FROM requirement WHERE id = ?;";
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK)
        return false;
    sqlite3_bind_text(stmt, 1, id.c_str(), -1, SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
}

std::string PersistenceService::saveBase64Media(const std::string &versionId, const std::string &reqId,
                                                const std::string &filename, const std::string &base64Data)
{
    std::error_code ec;
    auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
    std::string safeName = std::to_string(nowMs) + "_" + sanitizeFilename(filename);
    fs::path relPath = fs::path(L"versions") / utf8ToWide(versionId) / L"requirements" / utf8ToWide(reqId) / L"media" / utf8ToWide(safeName);
    fs::path fullPath = fs::path(workspaceDir_) / relPath;
    fs::create_directories(fullPath.parent_path(), ec);

    auto bytes = decodeBase64(base64Data);
    std::ofstream f(fullPath, std::ios::binary);
    if (!f)
        return {};
    f.write(reinterpret_cast<const char *>(bytes.data()), bytes.size());
    f.close();

    std::string relUtf8 = wideToUtf8(relPath.wstring());
    std::replace(relUtf8.begin(), relUtf8.end(), '\\', '/');
    return relUtf8;
}

std::string PersistenceService::copyExternalMedia(const std::string &versionId, const std::string &reqId,
                                                  const std::wstring &sourceFilePath)
{
    std::error_code ec;
    fs::path src(sourceFilePath);
    if (!fs::exists(src, ec))
        return {};

    auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
    std::string origName = wideToUtf8(src.filename().wstring());
    std::string safeName = std::to_string(nowMs) + "_" + sanitizeFilename(origName);
    fs::path relPath = fs::path(L"versions") / utf8ToWide(versionId) / L"requirements" / utf8ToWide(reqId) / L"media" / utf8ToWide(safeName);
    fs::path fullPath = fs::path(workspaceDir_) / relPath;
    fs::create_directories(fullPath.parent_path(), ec);
    fs::copy_file(src, fullPath, fs::copy_options::overwrite_existing, ec);
    if (ec)
        return {};

    std::string relUtf8 = wideToUtf8(relPath.wstring());
    std::replace(relUtf8.begin(), relUtf8.end(), '\\', '/');
    return relUtf8;
}

std::string PersistenceService::saveBase64Icon(const std::string &filename, const std::string &base64Data)
{
    std::error_code ec;
    auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
    std::string safeName = std::to_string(nowMs) + "_" + sanitizeFilename(filename);
    fs::path relPath = fs::path(L"icons") / utf8ToWide(safeName);
    fs::path fullPath = fs::path(workspaceDir_) / relPath;
    fs::create_directories(fullPath.parent_path(), ec);

    auto bytes = decodeBase64(base64Data);
    std::ofstream f(fullPath, std::ios::binary);
    if (!f)
        return {};
    f.write(reinterpret_cast<const char *>(bytes.data()), bytes.size());
    f.close();

    std::string relUtf8 = wideToUtf8(relPath.wstring());
    std::replace(relUtf8.begin(), relUtf8.end(), '\\', '/');
    return relUtf8;
}

std::string PersistenceService::copyExternalIcon(const std::wstring &sourceFilePath)
{
    std::error_code ec;
    fs::path src(sourceFilePath);
    if (!fs::exists(src, ec))
        return {};

    auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
    std::string origName = wideToUtf8(src.filename().wstring());
    std::string safeName = std::to_string(nowMs) + "_" + sanitizeFilename(origName);
    fs::path relPath = fs::path(L"icons") / utf8ToWide(safeName);
    fs::path fullPath = fs::path(workspaceDir_) / relPath;
    fs::create_directories(fullPath.parent_path(), ec);
    fs::copy_file(src, fullPath, fs::copy_options::overwrite_existing, ec);
    if (ec)
        return {};

    std::string relUtf8 = wideToUtf8(relPath.wstring());
    std::replace(relUtf8.begin(), relUtf8.end(), '\\', '/');
    return relUtf8;
}
