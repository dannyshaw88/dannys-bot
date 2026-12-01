from pathlib import Path
import shutil
import sys
import tempfile

import PyInstaller.__main__

if sys.platform != "win32":
    raise SystemExit("The UiAutomator2 sidecar must be built on Windows.")


ROOT = Path(__file__).resolve().parent.parent
ENTRY_POINT = ROOT / "artifacts/api-server/src/mobile/uiautomator2SnapchatContinue.py"
OUTPUT_DIR = ROOT / "artifacts/electron/resources/bin/win32/uiautomator2"
WORK_DIR = Path(tempfile.gettempdir()) / "aura-uiautomator2-pyinstaller"

if not ENTRY_POINT.is_file():
    raise SystemExit(f"UiAutomator2 bridge script not found: {ENTRY_POINT}")

shutil.rmtree(OUTPUT_DIR, ignore_errors=True)
shutil.rmtree(WORK_DIR, ignore_errors=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
WORK_DIR.mkdir(parents=True, exist_ok=True)

PyInstaller.__main__.run(
    [
        str(ENTRY_POINT),
        "--noconfirm",
        "--clean",
        "--onefile",
        "--console",
        "--name",
        "aura-uiautomator2",
        "--distpath",
        str(OUTPUT_DIR),
        "--workpath",
        str(WORK_DIR / "build"),
        "--specpath",
        str(WORK_DIR),
        "--collect-all",
        "uiautomator2",
        "--collect-all",
        "adbutils",
        "--collect-all",
        "lxml",
    ]
)

executable = OUTPUT_DIR / "aura-uiautomator2.exe"
if not executable.is_file():
    raise SystemExit(f"PyInstaller did not create the Windows driver: {executable}")

print(f"Created bundled UiAutomator2 driver: {executable}")
