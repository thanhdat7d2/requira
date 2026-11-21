# Requira Architecture

Requira is a native Windows desktop application built with **C++20 (Win32 API)**, **Microsoft Edge WebView2**, and **SQLite**, designed to combine native performance and portable file-based storage with a rich, modern web-based UI.

## High-Level Overview

```mermaid
flowchart LR
    UI["Frontend UI\n(HTML / CSS / JS)"] <-- "postMessage JSON\n(WebView2 Bridge)" --> Bridge["WebViewBridge\n(src/backend/bridge)"]
    Bridge --> Service["RequirementService\n(src/backend/services)"]
    Service --> Persist["PersistenceService\n(SQLite3 + ZIP Archive)"]
    Persist --> Workspace["Runtime Workspace\n(data/workspace/project.db + media)"]
    Persist <--> Archive[".requira Archive\n(Portable ZIP Container)"]
```

## Layer Breakdown

### 1. Native Host (`src/app/`)
- **`main.cpp`**: Win32 `WinMain` entry point.
- **`App.h` / `App.cpp`**:
  - Initializes COM (`COINIT_APARTMENTTHREADED`) and GDI+ for PNG icon/splash rendering.
  - Displays a layered, alpha-blended startup splash window (`assets/start_up.png`).
  - Hosts the main Win32 window and forwards resize, reload, async-save, and close-confirmation events to `WebViewBridge`.
  - Runs a background `FindFirstChangeNotificationW` file watcher on `frontend/` when launched with `--debug`, `--watch`, or `REQ_DEBUG=1`.

### 2. Native-Web Bridge (`src/backend/bridge/`)
- **`WebViewBridge.h` / `WebViewBridge.cpp`**:
  - Configures and hosts `ICoreWebView2` and loads `frontend/index.html`.
  - Handles bidirectional JSON messaging between JavaScript (`window.chrome.webview.postMessage`) and C++ (`RequirementService`).
  - Manages native Win32 Open/Save dialogs (`OPENFILENAMEW`), command-line `.requira` file opening, last-opened-file state (`build/config.json`), and non-blocking background archive saving.

### 3. Domain & Services (`src/backend/core/`, `src/backend/services/`)
- **`Json.h`**: Self-contained C++20 JSON parser/serializer with zero external JSON dependencies.
- **`Requirement.h`**: Core domain structs (`ProjectMetadata`, `EquivalentLink`, `Product`, `Version`, `Requirement`).
- **`RequirementService`**: Orchestrates CRUD operations, hierarchical tree reordering/reparenting, product & version cloning, cross-product equivalent linking, and version diffing.
- **`PersistenceService`**:
  - Manages an embedded SQLite3 database (`project.db`) inside the active workspace directory.
  - Stores media attachments (images, videos, audio, files) and product/version icons on disk under `versions/<version_id>/` and `icons/`.
  - Packs/unpacks the workspace directory into portable `.requira` ZIP archives.

### 4. Frontend UI (`frontend/`)
- **`index.html`, `css/app.css`, `js/app.js`**: Split-pane interface featuring project metadata, parity coverage score, product/version tabs, version diff view, hierarchical requirement tree, and a linear rich-content block editor (text, LaTeX math, spreadsheets via jSpreadsheet, images/GIFs, video, audio, code, and file attachments).
- **`js/api.js`**: Abstracts communication with the native WebView2 bridge and includes a `localStorage` fallback so the UI can also be previewed directly in a standard web browser.

## `.requira` File Format

A `.requira` file is a standard ZIP container storing a self-contained project snapshot:

```text
project.requira (ZIP)
├── project.db          # SQLite database (metadata, products, versions, requirements, equivalent_links)
├── metadata.json       # Human-readable project metadata summary
├── icons/              # Product and version icon assets
└── versions/
    └── <version_id>/   # Per-version embedded media & attachments organized by requirement
```
