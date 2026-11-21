#include "App.h"
#include "../backend/bridge/WebViewBridge.h"
#include <algorithm>
#include <chrono>
#include <filesystem>
#include <gdiplus.h>
#include <objidl.h>
#include <string>
#include <thread>
#include <windows.h>

namespace fs = std::filesystem;

static WebViewBridge g_webview;
static HANDLE g_hStopWatcher = nullptr;
static std::thread g_watcherThread;
static HICON g_appIcon = nullptr;

static std::wstring getAppExeDir() {
    wchar_t exePathBuf[MAX_PATH];
    GetModuleFileNameW(nullptr, exePathBuf, MAX_PATH);
    std::wstring exePath(exePathBuf);
    size_t pos = exePath.find_last_of(L"\\/");
    return pos != std::wstring::npos ? exePath.substr(0, pos) : L".";
}

static LRESULT CALLBACK splashWndProc(HWND hwnd, UINT msg, WPARAM wParam,
                                      LPARAM lParam) {
    switch (msg) {
    case WM_TIMER:
        if (wParam == 1) {
            KillTimer(hwnd, 1);
            DestroyWindow(hwnd);
        }
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

static void showStartupSplash(HINSTANCE hInstance,
                              const std::wstring &splashPath) {
    if (!fs::exists(fs::path(splashPath)))
        return;

    Gdiplus::Bitmap *bmp = Gdiplus::Bitmap::FromFile(splashPath.c_str());
    if (!bmp || bmp->GetLastStatus() != Gdiplus::Ok) {
        delete bmp;
        return;
    }

    int imgW = static_cast<int>(bmp->GetWidth());
    int imgH = static_cast<int>(bmp->GetHeight());
    if (imgW <= 0 || imgH <= 0) {
        delete bmp;
        return;
    }

    int screenW = GetSystemMetrics(SM_CXSCREEN);
    int screenH = GetSystemMetrics(SM_CYSCREEN);
    int maxW = (std::min)(720, screenW * 60 / 100);
    int maxH = (std::min)(420, screenH * 60 / 100);
    double scale =
        (std::min)(1.0, (std::min)(static_cast<double>(maxW) / imgW,
                                   static_cast<double>(maxH) / imgH));
    int drawW = (std::max)(1, static_cast<int>(imgW * scale));
    int drawH = (std::max)(1, static_cast<int>(imgH * scale));
    int posX = (screenW - drawW) / 2;
    int posY = (screenH - drawH) / 2;

    WNDCLASSW sc{};
    sc.lpfnWndProc = splashWndProc;
    sc.hInstance = hInstance;
    sc.lpszClassName = L"ReqMgrSplashWindow";
    RegisterClassW(&sc);

    HWND splashHwnd =
        CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
                        sc.lpszClassName, L"", WS_POPUP, posX, posY, drawW,
                        drawH, nullptr, nullptr, hInstance, nullptr);

    if (splashHwnd) {
        HDC screenDC = GetDC(nullptr);
        HDC memDC = CreateCompatibleDC(screenDC);

        BITMAPINFO bmi{};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = drawW;
        bmi.bmiHeader.biHeight = -drawH;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        void *pvBits = nullptr;
        HBITMAP hDib = CreateDIBSection(screenDC, &bmi, DIB_RGB_COLORS, &pvBits,
                                        nullptr, 0);
        if (hDib) {
            HGDIOBJ oldBmp = SelectObject(memDC, hDib);
            {
                Gdiplus::Graphics g(memDC);
                g.SetInterpolationMode(
                    Gdiplus::InterpolationModeHighQualityBicubic);
                g.DrawImage(bmp, 0, 0, drawW, drawH);
            }

            POINT ptDst{posX, posY};
            SIZE sizeWnd{drawW, drawH};
            POINT ptSrc{0, 0};
            BLENDFUNCTION bf{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
            UpdateLayeredWindow(splashHwnd, screenDC, &ptDst, &sizeWnd, memDC,
                                &ptSrc, 0, &bf, ULW_ALPHA);

            SelectObject(memDC, oldBmp);
            DeleteObject(hDib);
        }
        DeleteDC(memDC);
        ReleaseDC(nullptr, screenDC);

        ShowWindow(splashHwnd, SW_SHOWNOACTIVATE);
        SetTimer(splashHwnd, 1, 1000, nullptr);
    }

    delete bmp;
}

int App::run() {
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    Gdiplus::GdiplusStartupInput gdiplusStartupInput;
    ULONG_PTR gdiplusToken = 0;
    Gdiplus::GdiplusStartup(&gdiplusToken, &gdiplusStartupInput, nullptr);

    HINSTANCE hInstance = GetModuleHandle(nullptr);
    std::wstring exeDir = getAppExeDir();

    std::wstring iconPngPath =
        (fs::path(exeDir) / L".." / L"assets" / L"icons" / L"app.png")
            .lexically_normal()
            .wstring();
    if (fs::exists(fs::path(iconPngPath))) {
        Gdiplus::Bitmap *iconBmp =
            Gdiplus::Bitmap::FromFile(iconPngPath.c_str());
        if (iconBmp && iconBmp->GetLastStatus() == Gdiplus::Ok) {
            iconBmp->GetHICON(&g_appIcon);
        }
        delete iconBmp;
    }

    WNDCLASSW wc{};
    wc.lpfnWndProc = wndProc;
    wc.hInstance = hInstance;
    wc.hIcon = g_appIcon;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    wc.hbrBackground = CreateSolidBrush(RGB(54, 54, 54));
    wc.lpszClassName = L"ReqMgrWindow";

    RegisterClassW(&wc);

    HWND hwnd =
        CreateWindowExW(0, wc.lpszClassName, L"Requira | Unsaved",
                        WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                        CW_USEDEFAULT, CW_USEDEFAULT, 1440,
                        880, nullptr, nullptr, hInstance, nullptr);

    if (g_appIcon) {
        SendMessageW(hwnd, WM_SETICON, ICON_BIG,
                     reinterpret_cast<LPARAM>(g_appIcon));
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL,
                     reinterpret_cast<LPARAM>(g_appIcon));
    }

    ShowWindow(hwnd, SW_SHOWMAXIMIZED);

    std::wstring splashPath =
        (fs::path(exeDir) / L".." / L"assets" / L"start_up.png")
            .lexically_normal()
            .wstring();
    showStartupSplash(hInstance, splashPath);

    g_webview.initialize(hwnd);

    // Development auto hot-reload: enabled when launched with --debug or
    // --watch
    const wchar_t *cmdLine = GetCommandLineW();
    bool isDebug = (wcsstr(cmdLine, L"--debug") != nullptr ||
                    wcsstr(cmdLine, L"--watch") != nullptr ||
                    _wgetenv(L"REQ_DEBUG") != nullptr);

    if (isDebug) {
        wchar_t exePathBuf[MAX_PATH];
        GetModuleFileNameW(nullptr, exePathBuf, MAX_PATH);
        std::wstring exePath(exePathBuf);
        size_t pos = exePath.find_last_of(L"\\/");
        std::wstring frontendDir =
            (pos != std::wstring::npos ? exePath.substr(0, pos) : L".") +
            L"\\..\\frontend";

        g_hStopWatcher = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        g_watcherThread = std::thread([hwnd, frontendDir]() {
            HANDLE hChange = FindFirstChangeNotificationW(
                frontendDir.c_str(), TRUE,
                FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_FILE_NAME |
                    FILE_NOTIFY_CHANGE_SIZE);

            if (hChange == INVALID_HANDLE_VALUE)
                return;

            HANDLE handles[2] = {hChange, g_hStopWatcher};
            while (true) {
                DWORD wait =
                    WaitForMultipleObjects(2, handles, FALSE, INFINITE);
                if (wait == WAIT_OBJECT_0) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(150));
                    FindNextChangeNotification(hChange);
                    while (WaitForSingleObject(hChange, 50) == WAIT_OBJECT_0) {
                        FindNextChangeNotification(hChange);
                    }
                    PostMessageW(hwnd, WM_APP_RELOAD, 0, 0);
                } else {
                    break;
                }
            }
            FindCloseChangeNotification(hChange);
        });
    }

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0)) {
        TranslateMessage(&msg);
        DispatchMessage(&msg);
    }

    if (g_appIcon) {
        DestroyIcon(g_appIcon);
        g_appIcon = nullptr;
    }
    Gdiplus::GdiplusShutdown(gdiplusToken);

    return 0;
}

LRESULT CALLBACK App::wndProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
    case WM_ERASEBKGND:
        return 1;

    case WM_SIZE:
        g_webview.resize(hwnd);
        return 0;

    case WM_APP_RELOAD:
        g_webview.reload();
        return 0;

    case WM_APP_SAVE_DONE:
        g_webview.onAsyncSaveComplete(w != 0);
        return 0;

    case WM_CLOSE:
        if (g_webview.hasUnsavedChanges()) {
            int choice = MessageBoxW(
                hwnd, L"You have unsaved changes. Save before closing?",
                L"Requira", MB_YESNOCANCEL | MB_ICONWARNING);
            if (choice == IDCANCEL) {
                return 0;
            }
            if (choice == IDYES) {
                if (!g_webview.saveBeforeClose()) {
                    return 0;
                }
            }
        }
        DestroyWindow(hwnd);
        return 0;

    case WM_DESTROY:
        if (g_hStopWatcher) {
            SetEvent(g_hStopWatcher);
            if (g_watcherThread.joinable())
                g_watcherThread.join();
            CloseHandle(g_hStopWatcher);
            g_hStopWatcher = nullptr;
        }
        PostQuitMessage(0);
        return 0;
    }

    return DefWindowProcW(hwnd, msg, w, l);
}
