# Contributing to Requira

Thank you for your interest in contributing to **Requira**!

## Development Setup

1. Install **Visual Studio 2022+** with the **Desktop development with C++** workload (MSVC + Windows SDK) and **Microsoft Edge WebView2 Runtime**.
2. Clone the repository:
   ```bash
   git clone <repository-url>
   cd requira
   ```
3. Build from a **Developer Command Prompt for VS**:
   ```cmd
   nmake
   ```
4. Launch with hot-reload enabled for frontend development:
   ```cmd
   build\RequirementManager.exe --debug
   ```
   Editing files in `frontend/` will automatically reload the WebView2 UI.

## Code Organization

- `src/app/` — Win32 application lifecycle, window management, splash screen, and debug file watcher.
- `src/backend/core/` — Domain models (`Requirement.h`) and lightweight JSON parser/serializer (`Json.h`).
- `src/backend/services/` — Business logic (`RequirementService`) and SQLite + `.requira` archive persistence (`PersistenceService`).
- `src/backend/bridge/` — Asynchronous JSON message bridge between the WebView2 UI and the native C++ backend (`WebViewBridge`).
- `frontend/` — Vanilla HTML/CSS/JS UI with a browser `localStorage` fallback for UI prototyping.
- `scripts/` — OS integration scripts (`install.py`, `uninstall.py`).

## Submitting Changes

1. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Keep changes focused and verify the project compiles cleanly with `nmake`.
3. Open a pull request describing the motivation, changes, and verification steps.
