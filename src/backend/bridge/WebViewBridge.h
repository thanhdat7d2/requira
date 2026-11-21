#pragma once
#include <windows.h>

class WebViewBridge
{
public:
    bool initialize(HWND hwnd);
    void resize(HWND hwnd);
    void reload();
    void onAsyncSaveComplete(bool ok);
    bool hasUnsavedChanges() const;
    bool saveBeforeClose();
};