# Requira

<img src="./assets/start_up.png" alt="logo" style="zoom:20%;" />

**Requira** is a native Windows desktop Requirement Management & Version Control application built with **C++20 (Win32 API)**, **Microsoft Edge WebView2**, and **SQLite**. It helps engineering teams author rich hierarchical requirements, track lifecycle status across multiple products and versions, compare revisions visually, and package entire projects into portable `.requira` archive files.



![demo atiso](./docs/demo_atiso.png)

---

## Key Features

- **Hierarchical Requirement Tree**: Create, nest, indent, reparent, reorder, copy/cut/paste, color-code, and search requirements in a responsive split-pane workspace.
- **Rich Block-Based Content Editor**: Author structured requirement documents with linear content blocks supporting formatted text, LaTeX math formulas, interactive spreadsheets (`jSpreadsheet`), images/GIFs, embedded video/audio, code blocks, and file attachments.
- **Multi-Product & Multi-Version Management**: Manage multiple products within one project; each new version performs a full on-disk snapshot clone from the latest version so historical baselines remain immutable.
- **Visual Version Diff**: Compare any two versions of a product side-by-side with color-coded highlights for **Added** (green), **Deleted** (red), and **Changed** (yellow) requirements.
- **Cross-Product Equivalent Links**: Link semantically equivalent requirements across different products (e.g., Web, Mobile, Desktop) to track feature parity and jump seamlessly between linked items when switching products.
- **Parity Coverage Score**: Real-time completion metric calculating completed requirements over all active requirements (excluding `reference` and `obsoleted` statuses), with per-stage lifecycle timestamps (`draft`, `approved`, `implementing`, `testing`, `completed`, `obsoleted`).
- **Portable `.requira` Archives**: Save and load self-contained `.requira` project files (ZIP container bundling SQLite data, metadata, icons, and embedded media) with asynchronous background saving and OS file-association support.
- **Developer Hot-Reload & Browser Fallback**: Launch with `--debug` to auto-reload the WebView2 UI on `frontend/` edits, or open `frontend/index.html` directly in a browser using the built-in `localStorage` fallback.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Native Host & Windowing** | C++20, Win32 API, GDI+, COM/WRL |
| **UI Runtime** | Microsoft Edge WebView2 (`ICoreWebView2`) |
| **Persistence & Packaging** | Embedded SQLite3 (`sqlite3.c`), ZIP-based `.requira` archives |
| **Frontend** | Vanilla HTML5, CSS3, JavaScript (ES6+), jSpreadsheet, MathJax fonts |
| **Build & Tooling** | MSVC (`cl.exe` / `nmake`), Python 3 (`scripts/install.py`) |

---

## Project Structure

```text
requira/
├── Makefile                    # Root MSVC NMAKE build configuration
├── src/
│   ├── app/                    # Win32 entry point, window lifecycle, splash screen, hot-reload watcher
│   └── backend/
│       ├── bridge/             # WebView2 <-> C++ JSON message bridge & native file dialogs
│       ├── core/               # Domain models (Requirement.h) & zero-dependency JSON parser (Json.h)
│       └── services/           # Business logic (RequirementService) & SQLite/ZIP storage (PersistenceService)
├── frontend/
│   ├── index.html              # Split-pane application shell
│   ├── css/                    # Application styling
│   ├── js/                     # UI logic (app.js) & bridge/fallback API (api.js)
│   ├── fonts/                  # Local MathJax fonts
│   └── vendor/                 # Vendored jSpreadsheet & jSuites assets
├── assets/                     # App icons and startup splash artwork
├── external/                   # Vendored SQLite3 amalgamation & WebView2 headers/lib
├── samples/                    # Sample .requira project archive
├── scripts/                    # Desktop shortcut & .requira file-association installer/uninstaller
└── docs/
    └── ARCHITECTURE.md         # Detailed system architecture and .requira format specification
```

---

## Getting Started

### Prerequisites

- **Windows 10 / 11**
- **Visual Studio 2022+** with the **Desktop development with C++** workload (MSVC `cl` & `nmake`)
- **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 11)
- **Python 3.9+** *(optional, for desktop shortcut and `.requira` file association scripts)*

### Build

Open a **Developer Command Prompt for Visual Studio** in the repository root and run:

```cmd
nmake
```

This compiles the C++20 backend and SQLite3 into `build\RequirementManager.exe`.

To clean build outputs:

```cmd
nmake clean
```

### Run

```cmd
build\RequirementManager.exe
```

You can also pass a `.requira` file directly (e.g., the included sample project):

```cmd
build\RequirementManager.exe samples\sample_project.requira
```

For frontend development with automatic hot-reload:

```cmd
build\RequirementManager.exe --debug
```

### Optional: Register `.requira` File Association & Desktop Shortcut

```bash
python scripts/install.py
```

To remove the shortcut and file association:

```bash
python scripts/uninstall.py
```

---

## Platform Support & Roadmap

- **Windows (Full Native Support)**: Win32 host + Microsoft Edge WebView2 + SQLite3 + `.requira` archive persistence.
- **Linux & macOS (Installer + Browser Preview)**:
  - `scripts/install.py` and `scripts/uninstall.py` already support Linux (XDG `.desktop` + MIME types) and macOS (`.app` bundle + `Info.plist`).
  - `frontend/index.html` can be opened in any modern browser on any OS using the built-in `localStorage` fallback in `frontend/js/api.js` (without native `.requira` file I/O).
- **Planned**: Native Linux (`WebKitGTK`) and macOS (`WKWebView`) hosts with a cross-platform CMake build.

---

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for a breakdown of the Win32/WebView2 bridge, SQLite persistence layer, and `.requira` archive structure.

---

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
