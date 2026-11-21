#!/usr/bin/env python3
"""Cross-platform installer for Requira:
- Creates a Desktop shortcut to the Requira executable
- Associates .requira files with Requira
- Configures the Requira app icon for .requira files in the system file explorer
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import struct
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
APP_NAME = "Requira"
PNG_ICON = ROOT_DIR / "assets" / "icons" / "app.png"
ICO_ICON = ROOT_DIR / "assets" / "icons" / "app.ico"


def create_ico_from_png(png_path: Path, ico_path: Path) -> Path:
    """Wrap a PNG image in a standard Windows .ico container (Vista+ PNG-in-ICO)."""
    png_bytes = png_path.read_bytes()
    if png_bytes[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a valid PNG file: {png_path}")

    # Read width & height from PNG IHDR chunk (bytes 16..24)
    width, height = struct.unpack(">II", png_bytes[16:24])
    ico_w = 0 if width >= 256 else width
    ico_h = 0 if height >= 256 else height

    # ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes) + PNG payload
    icondir = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack(
        "<BBBBHHII",
        ico_w,
        ico_h,
        0,      # color count
        0,      # reserved
        1,      # color planes
        32,     # bits per pixel
        len(png_bytes),
        6 + 16, # offset to image data
    )
    ico_path.write_bytes(icondir + entry + png_bytes)
    return ico_path


def find_executable(explicit_exe: str | None) -> Path:
    if explicit_exe:
        p = Path(explicit_exe).expanduser().resolve()
        if not p.exists():
            raise FileNotFoundError(f"Executable not found: {p}")
        return p

    system = platform.system()
    candidates = (
        [ROOT_DIR / "build" / "RequirementManager.exe"]
        if system == "Windows"
        else [ROOT_DIR / "build" / "RequirementManager", ROOT_DIR / "build" / "Requira"]
    )
    for c in candidates:
        if c.exists():
            return c.resolve()
    raise FileNotFoundError(
        f"Could not find Requira executable in {ROOT_DIR / 'build'}. "
        "Build the app first or pass --exe <path>."
    )


def get_windows_desktop() -> Path:
    import ctypes
    from ctypes import wintypes

    CSIDL_DESKTOPDIRECTORY = 0x0010
    buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
    res = ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_DESKTOPDIRECTORY, None, 0, buf)
    if res == 0 and buf.value:
        return Path(buf.value)
    return Path.home() / "Desktop"


def install_windows(exe_path: Path) -> None:
    import ctypes
    import winreg

    if not PNG_ICON.exists():
        raise FileNotFoundError(f"App icon not found: {PNG_ICON}")

    ico_path = create_ico_from_png(PNG_ICON, ICO_ICON)
    desktop = get_windows_desktop()
    shortcut_path = desktop / f"{APP_NAME}.lnk"

    # 1. Create Desktop shortcut (.lnk)
    ps_script = (
        "$ws = New-Object -ComObject WScript.Shell; "
        f"$sc = $ws.CreateShortcut('{str(shortcut_path).replace(chr(39), chr(39)*2)}'); "
        f"$sc.TargetPath = '{str(exe_path).replace(chr(39), chr(39)*2)}'; "
        f"$sc.WorkingDirectory = '{str(exe_path.parent).replace(chr(39), chr(39)*2)}'; "
        f"$sc.IconLocation = '{str(ico_path).replace(chr(39), chr(39)*2)},0'; "
        "$sc.Description = 'Requira Requirement Management System'; "
        "$sc.Save()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        check=True,
    )

    # 2. Associate .requira per-user (HKCU\Software\Classes) - no admin rights needed
    prog_id = "Requira.Document"
    classes_root = winreg.HKEY_CURRENT_USER

    with winreg.CreateKey(classes_root, r"Software\Classes\.requira") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, prog_id)

    with winreg.CreateKey(classes_root, rf"Software\Classes\{prog_id}") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "Requira Project")

    with winreg.CreateKey(classes_root, rf"Software\Classes\{prog_id}\DefaultIcon") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, f'"{ico_path}",0')

    with winreg.CreateKey(classes_root, rf"Software\Classes\{prog_id}\shell\open\command") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, f'"{exe_path}" "%1"')

    # Notify Explorer to refresh file associations & icons immediately
    SHCNE_ASSOCCHANGED = 0x08000000
    SHCNF_IDLIST = 0x0000
    ctypes.windll.shell32.SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None)

    print(f"[OK] Desktop shortcut created: {shortcut_path}")
    print(f"[OK] Generated Windows icon:   {ico_path}")
    print(f"[OK] Associated .requira ->    {exe_path}")


def install_linux(exe_path: Path) -> None:
    if not PNG_ICON.exists():
        raise FileNotFoundError(f"App icon not found: {PNG_ICON}")

    data_home = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    apps_dir = data_home / "applications"
    mime_dir = data_home / "mime" / "packages"
    app_icon_dir = data_home / "icons" / "hicolor" / "256x256" / "apps"
    mime_icon_dir = data_home / "icons" / "hicolor" / "256x256" / "mimetypes"
    desktop_dir = Path.home() / "Desktop"

    for d in (apps_dir, mime_dir, app_icon_dir, mime_icon_dir):
        d.mkdir(parents=True, exist_ok=True)

    shutil.copy2(PNG_ICON, app_icon_dir / "requira.png")
    shutil.copy2(PNG_ICON, mime_icon_dir / "application-x-requira.png")

    mime_xml = mime_dir / "requira.xml"
    mime_xml.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">\n'
        '  <mime-type type="application/x-requira">\n'
        '    <comment>Requira Project</comment>\n'
        '    <icon name="application-x-requira"/>\n'
        '    <glob pattern="*.requira"/>\n'
        '  </mime-type>\n'
        '</mime-info>\n',
        encoding="utf-8",
    )

    desktop_entry = (
        "[Desktop Entry]\n"
        "Type=Application\n"
        f"Name={APP_NAME}\n"
        "Comment=Requira Requirement Management System\n"
        f'Exec="{exe_path}" %f\n'
        "Icon=requira\n"
        "Terminal=false\n"
        "Categories=Development;Utility;\n"
        "MimeType=application/x-requira;\n"
    )
    app_desktop = apps_dir / "requira.desktop"
    app_desktop.write_text(desktop_entry, encoding="utf-8")
    app_desktop.chmod(0o755)

    if desktop_dir.exists():
        desk_file = desktop_dir / "Requira.desktop"
        desk_file.write_text(desktop_entry, encoding="utf-8")
        desk_file.chmod(0o755)

    for cmd in (
        ["update-mime-database", str(data_home / "mime")],
        ["update-desktop-database", str(apps_dir)],
        ["gtk-update-icon-cache", "-f", "-t", str(data_home / "icons" / "hicolor")],
    ):
        if shutil.which(cmd[0]):
            subprocess.run(cmd, check=False)

    print(f"[OK] Desktop entry created in {apps_dir} and {desktop_dir}")
    print("[OK] Registered application/x-requira MIME type and icon")


def install_macos(exe_path: Path) -> None:
    if not PNG_ICON.exists():
        raise FileNotFoundError(f"App icon not found: {PNG_ICON}")

    apps_dir = Path.home() / "Applications"
    apps_dir.mkdir(parents=True, exist_ok=True)
    bundle_dir = apps_dir / f"{APP_NAME}.app"
    macos_dir = bundle_dir / "Contents" / "MacOS"
    res_dir = bundle_dir / "Contents" / "Resources"
    macos_dir.mkdir(parents=True, exist_ok=True)
    res_dir.mkdir(parents=True, exist_ok=True)

    shutil.copy2(PNG_ICON, res_dir / "app.png")
    launcher = macos_dir / APP_NAME
    launcher.write_text(f'#!/bin/bash\nexec "{exe_path}" "$@"\n', encoding="utf-8")
    launcher.chmod(0o755)

    plist = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0">\n'
        '<dict>\n'
        '  <key>CFBundleName</key><string>Requira</string>\n'
        '  <key>CFBundleIdentifier</key><string>com.requira.app</string>\n'
        '  <key>CFBundleExecutable</key><string>Requira</string>\n'
        '  <key>CFBundleIconFile</key><string>app.png</string>\n'
        '  <key>CFBundleDocumentTypes</key>\n'
        '  <array>\n'
        '    <dict>\n'
        '      <key>CFBundleTypeName</key><string>Requira Project</string>\n'
        '      <key>CFBundleTypeRole</key><string>Editor</string>\n'
        '      <key>CFBundleTypeExtensions</key><array><string>requira</string></array>\n'
        '      <key>CFBundleTypeIconFile</key><string>app.png</string>\n'
        '    </dict>\n'
        '  </array>\n'
        '</dict>\n'
        '</plist>\n'
    )
    (bundle_dir / "Contents" / "Info.plist").write_text(plist, encoding="utf-8")

    desktop_link = Path.home() / "Desktop" / f"{APP_NAME}.app"
    if desktop_link.exists() or desktop_link.is_symlink():
        desktop_link.unlink()
    desktop_link.symlink_to(bundle_dir)

    lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
    if Path(lsregister).exists():
        subprocess.run([lsregister, "-f", str(bundle_dir)], check=False)

    print(f"[OK] App bundle created: {bundle_dir}")
    print(f"[OK] Desktop shortcut:   {desktop_link}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Install Requira desktop shortcut and .requira file association.")
    parser.add_argument("--exe", help="Optional path to the Requira executable.")
    args = parser.parse_args()

    exe_path = find_executable(args.exe)
    system = platform.system()

    if system == "Windows":
        install_windows(exe_path)
    elif system == "Linux":
        install_linux(exe_path)
    elif system == "Darwin":
        install_macos(exe_path)
    else:
        print(f"Unsupported OS: {system}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
