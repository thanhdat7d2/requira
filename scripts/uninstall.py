#!/usr/bin/env python3
"""Cross-platform uninstaller for Requira:
- Removes the Desktop shortcut
- Removes .requira file association and OS app registration
- Removes installed icon/MIME entries and refreshes the shell
"""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
APP_NAME = "Requira"
ICO_ICON = ROOT_DIR / "assets" / "icons" / "app.ico"


def get_windows_desktop() -> Path:
    import ctypes
    from ctypes import wintypes

    CSIDL_DESKTOPDIRECTORY = 0x0010
    buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
    res = ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_DESKTOPDIRECTORY, None, 0, buf)
    if res == 0 and buf.value:
        return Path(buf.value)
    return Path.home() / "Desktop"


def delete_reg_tree(winreg, root, subkey: str) -> bool:
    try:
        with winreg.OpenKey(root, subkey, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            while True:
                try:
                    child = winreg.EnumKey(key, 0)
                    delete_reg_tree(winreg, root, f"{subkey}\\{child}")
                except OSError:
                    break
        winreg.DeleteKey(root, subkey)
        return True
    except FileNotFoundError:
        return False


def uninstall_windows() -> None:
    import ctypes
    import winreg

    desktop = get_windows_desktop()
    shortcut_path = desktop / f"{APP_NAME}.lnk"
    if shortcut_path.exists():
        shortcut_path.unlink()
        print(f"[OK] Removed Desktop shortcut: {shortcut_path}")
    else:
        print(f"[--] Desktop shortcut not found: {shortcut_path}")

    if ICO_ICON.exists():
        ICO_ICON.unlink()
        print(f"[OK] Removed generated icon:   {ICO_ICON}")

    hkcu = winreg.HKEY_CURRENT_USER
    if delete_reg_tree(winreg, hkcu, r"Software\Classes\.requira"):
        print(r"[OK] Removed registry key:     HKCU\Software\Classes\.requira")
    if delete_reg_tree(winreg, hkcu, r"Software\Classes\Requira.Document"):
        print(r"[OK] Removed registry key:     HKCU\Software\Classes\Requira.Document")
    if delete_reg_tree(winreg, hkcu, r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.requira"):
        print(r"[OK] Removed Explorer cache:   HKCU\...\FileExts\.requira")

    SHCNE_ASSOCCHANGED = 0x08000000
    SHCNF_IDLIST = 0x0000
    ctypes.windll.shell32.SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None)
    print("[OK] Notified Windows Explorer to refresh file associations")


def uninstall_linux() -> None:
    data_home = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    apps_dir = data_home / "applications"
    mime_dir = data_home / "mime" / "packages"
    app_icon = data_home / "icons" / "hicolor" / "256x256" / "apps" / "requira.png"
    mime_icon = data_home / "icons" / "hicolor" / "256x256" / "mimetypes" / "application-x-requira.png"

    targets = [
        Path.home() / "Desktop" / "Requira.desktop",
        apps_dir / "requira.desktop",
        mime_dir / "requira.xml",
        app_icon,
        mime_icon,
    ]
    for t in targets:
        if t.exists() or t.is_symlink():
            t.unlink()
            print(f"[OK] Removed: {t}")

    for cmd in (
        ["update-mime-database", str(data_home / "mime")],
        ["update-desktop-database", str(apps_dir)],
        ["gtk-update-icon-cache", "-f", "-t", str(data_home / "icons" / "hicolor")],
    ):
        if shutil.which(cmd[0]):
            subprocess.run(cmd, check=False)


def uninstall_macos() -> None:
    desktop_link = Path.home() / "Desktop" / f"{APP_NAME}.app"
    bundle_dir = Path.home() / "Applications" / f"{APP_NAME}.app"

    lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
    if bundle_dir.exists() and Path(lsregister).exists():
        subprocess.run([lsregister, "-u", str(bundle_dir)], check=False)

    if desktop_link.exists() or desktop_link.is_symlink():
        desktop_link.unlink()
        print(f"[OK] Removed Desktop shortcut: {desktop_link}")

    if bundle_dir.exists():
        shutil.rmtree(bundle_dir)
        print(f"[OK] Removed App bundle:       {bundle_dir}")


def main() -> int:
    system = platform.system()
    if system == "Windows":
        uninstall_windows()
    elif system == "Linux":
        uninstall_linux()
    elif system == "Darwin":
        uninstall_macos()
    else:
        print(f"Unsupported OS: {system}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
