#pragma once
#include <windows.h>

#define WM_APP_RELOAD (WM_APP + 1)
#define WM_APP_SAVE_DONE (WM_APP + 2)

class App
{
public:
    int run();

private:
    static LRESULT CALLBACK wndProc(HWND, UINT, WPARAM, LPARAM);
};
