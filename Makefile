# Requira — MSVC NMAKE Build Configuration
# Run from a Visual Studio Developer Command Prompt:
#   nmake          (build release binary into build\RequirementManager.exe)
#   nmake clean    (remove compiled objects and binary)

BUILD_DIR=build
APP=$(BUILD_DIR)\RequirementManager.exe
SQLITE_OBJ=$(BUILD_DIR)\sqlite3.obj

CPP_SRC= \
	src\app\main.cpp \
	src\app\App.cpp \
	src\backend\services\RequirementService.cpp \
	src\backend\services\PersistenceService.cpp \
	src\backend\bridge\WebViewBridge.cpp

CXXFLAGS=/O2 /std:c++20 /EHsc /DUNICODE /D_UNICODE \
	/Isrc\app \
	/Isrc\backend \
	/Iexternal \
	/Iexternal\sqlite3

LIBS=user32.lib gdi32.lib gdiplus.lib ole32.lib shell32.lib comdlg32.lib \
	external\webview2\lib\WebView2Loader.dll.lib

LDFLAGS=/link /SUBSYSTEM:WINDOWS

all: $(BUILD_DIR) $(SQLITE_OBJ)
	cl $(CXXFLAGS) $(CPP_SRC) $(SQLITE_OBJ) $(LIBS) /Fo$(BUILD_DIR)\ /Fe$(APP) $(LDFLAGS)

$(BUILD_DIR):
	if not exist $(BUILD_DIR) mkdir $(BUILD_DIR)

$(SQLITE_OBJ): external\sqlite3\sqlite3.c $(BUILD_DIR)
	cl /c /O2 external\sqlite3\sqlite3.c /Fo$(SQLITE_OBJ)

clean:
	if exist $(BUILD_DIR)\*.obj del /Q $(BUILD_DIR)\*.obj
	if exist $(APP) del /Q $(APP)
