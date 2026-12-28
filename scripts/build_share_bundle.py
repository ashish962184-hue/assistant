"""Build a clean, secret-free shareable ZIP bundle for friends."""
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile

import package_release

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT.parent

SETUP_WINDOWS_BAT = """@echo off
title Browser Assistant Setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\\setup_friend.ps1"
"""

SETUP_MAC_LINUX_SH = """#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=== Browser Assistant Setup (macOS / Linux) ==="

PYTHON_BIN=""
for candidate in python3.14 python3.12 python3.11 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    if "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then
      PYTHON_BIN="$candidate"
      break
    fi
  fi
done

if [ -z "$PYTHON_BIN" ]; then
  echo "Error: Python 3.11+ is required. Install Python 3.11+ and rerun this script."
  exit 1
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "Creating .venv with $PYTHON_BIN..."
  "$PYTHON_BIN" -m venv .venv
fi

echo "Installing backend dependencies..."
.venv/bin/python -m pip install --require-hashes -r server/requirements.lock.txt

if [ ! -f "server/.env" ]; then
  cp server/.env.example server/.env
fi

if ! grep -q '^GROQ_API_KEY=.\\+' server/.env; then
  echo ""
  echo "Get a free Groq API key at: https://console.groq.com/keys"
  read -r -p "Paste your GROQ_API_KEY (or press Enter to edit server/.env later): " API_KEY
  if [ -n "$API_KEY" ]; then
    "$PYTHON_BIN" -c '
from pathlib import Path
import sys
p = Path("server/.env")
lines = p.read_text(encoding="utf-8").splitlines()
key = sys.argv[1].strip()
out = [f"GROQ_API_KEY={key}" if l.startswith("GROQ_API_KEY=") else l for l in lines]
p.write_text("\\n".join(out) + "\\n", encoding="utf-8")
' "$API_KEY"
  fi
fi

echo ""
echo "=== Final Step in Chrome ==="
echo "1. Open chrome://extensions in Chrome"
echo "2. Enable Developer mode (top-right)"
echo "3. Click 'Load unpacked' and select: $(pwd)/extension"
echo ""
echo "Starting backend at http://127.0.0.1:8000 (keep this terminal open while using)..."
cd server
exec ../.venv/bin/python main.py
"""

START_HERE_MD = """# Browser Assistant — Friend Setup Guide

Everything is pre-built. You do **not** need Node.js—only **Google Chrome** and **Python 3.11+**.

## 1. Extract this ZIP
Extract the entire folder somewhere permanent (for example `Documents\\Browser-Assistant` or `Desktop\\Browser-Assistant`), because Chrome loads the `extension` folder directly from where you extract it.

## 2. Run the setup script
- **Windows:** Double-click **`Setup_Windows.bat`**
  - Installs Python dependencies into `.venv`
  - Asks for your own free Groq API key from [console.groq.com/keys](https://console.groq.com/keys) (starts with `gsk_...`)
  - Optionally adds a **Desktop shortcut** (`Browser Assistant`) and **auto-start on Windows restart**
  - Starts the local backend at `http://127.0.0.1:8000` and copies the `extension` folder path to your clipboard
- **macOS / Linux:** Open Terminal in this folder and run:
  ```bash
  chmod +x setup_mac_linux.sh
  ./setup_mac_linux.sh
  ```

## 3. Load the extension in Google Chrome
1. Open Chrome and go to **`chrome://extensions`**.
2. Turn **Developer mode** **ON** (top-right toggle).
3. Click **Load unpacked** (top-left) and select the **`extension`** folder inside this extracted folder *(on Windows, press `Ctrl+V` in the folder dialog)*.
4. Pin **Browser Assistant** from Chrome's Extensions (puzzle) icon if you want quick access to the status popup.

## 4. Test & Use
1. Open **`http://127.0.0.1:8000/practice`** (or any quiz/coding webpage) and refresh (`F5`).
2. Press **`` ` ``** (backtick) to open the panel (it stays hidden on refresh until you press `` ` ``).
3. Press **`]`** or click **`×`** to hide it, **`\\`** for Vision scan, **`Alt+A`** for automation, **`Shift+4`** for one-question submit, or **`Shift+3`** to tick without submitting.

## 5. Where to start & where automation stops
- **MCQ / Quiz (`Alt+A`):** Start on *Start Practice* or any question -> solves through *Next*, sequential *MCQ Practice* / *Proceed*, or final quiz submit.
- **Course Coding Practice (`Alt+A`):** Start on the practice list (*TESTCASES PASSED*) or inside a *← Coding Practice | ...* question -> skips `10/10` / *Solved*, solves all remaining rows, and stops (`COMPLETED`) when the practice is done.
- **Question Bank (`/problems-set`, `Alt+A`):** Start on page 1 with *Not Attempted* & *In Progress* checked -> runs across numbered pages until the end. (Standalone `/question/...` solves only that single question.)
- **Single question (`Shift+4` / `Shift+3`):** Answers only the question on screen (`Shift+4` submits without clicking *Next*; `Shift+3` selects only).

## Adding extra Groq keys (optional)
If you hit Groq's tokens-per-minute limit during heavy sessions, create keys on **separate Groq accounts** and add them as `GROQ_API_KEY_2=...`, `GROQ_API_KEY_3=...`, etc. in `server/.env`, then restart the server.
"""


def main():
    groups = package_release.release_files()
    package_release.validate_inputs(groups)

    version = json.loads((ROOT / 'extension/manifest.json').read_text(encoding='utf-8'))['version']
    ext_files = tuple('extension/' + f for f in package_release.EXTENSION)
    backend_files = package_release.BACKEND
    extra_scripts = (
        'scripts/start_browser_assistant.ps1',
        'scripts/setup_friend.ps1',
    )
    all_files = tuple(dict.fromkeys((*ext_files, *backend_files, *extra_scripts)))

    for rel in all_files:
        path = ROOT / rel
        assert path.is_file(), f'Missing file: {rel}'
        assert path.name != '.env' and path.suffix not in {'.db', '.log', '.zip', '.pyc'}, rel
        text = path.read_text(encoding='utf-8-sig')
        assert not re.search(r'gsk_[a-zA-Z0-9]{24,}|\bsk-[a-zA-Z0-9]{24,}', text), f'Secret detected in {rel}'

    bundle_name = f'Browser-Assistant-Share-v{version}.zip'
    bundle_path = OUT_DIR / bundle_name
    folder_prefix = f'Browser-Assistant-v{version}'

    with ZipFile(bundle_path, 'w', ZIP_DEFLATED) as zf:
        for rel in all_files:
            zf.write(ROOT / rel, f'{folder_prefix}/{rel}')
        zf.writestr(f'{folder_prefix}/Setup_Windows.bat', SETUP_WINDOWS_BAT.replace('\n', '\r\n'))
        zf.writestr(f'{folder_prefix}/setup_mac_linux.sh', SETUP_MAC_LINUX_SH)
        zf.writestr(f'{folder_prefix}/START_HERE.md', START_HERE_MD)

    with ZipFile(bundle_path) as zf:
        assert zf.testzip() is None
        names = set(zf.namelist())
        assert f'{folder_prefix}/server/.env' not in names
        assert f'{folder_prefix}/server/scan_history.db' not in names
        assert f'{folder_prefix}/extension/manifest.json' in names
        for name in names:
            data = zf.read(name)
            assert not re.search(rb'gsk_[a-zA-Z0-9]{24,}', data), f'Secret leaked into {name}'

    digest = hashlib.sha256(bundle_path.read_bytes()).hexdigest()
    bundle_path.with_suffix('.zip.sha256').write_text(f'{digest}  {bundle_name}\n', encoding='utf-8')
    print(f'Created {bundle_path} ({len(all_files) + 3} files, {bundle_path.stat().st_size} bytes, sha256={digest})')


if __name__ == '__main__':
    main()
