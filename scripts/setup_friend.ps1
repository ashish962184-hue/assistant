$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host '=== Browser Assistant Setup ===' -ForegroundColor Cyan

# 1. Locate Python 3.11+
$pyCmd = $null
$pyArgs = @()
foreach ($candidate in @(
    @{ Cmd = 'py'; Args = @('-3') },
    @{ Cmd = 'python'; Args = @() },
    @{ Cmd = 'python3'; Args = @() }
)) {
    try {
        $ver = & $candidate.Cmd @($candidate.Args + @('-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}"); sys.exit(0 if sys.version_info >= (3, 11) else 1)')) 2>$null
        if ($LASTEXITCODE -eq 0) {
            $pyCmd = $candidate.Cmd
            $pyArgs = $candidate.Args
            Write-Host "Found Python $ver ($pyCmd)" -ForegroundColor Green
            break
        }
    } catch {}
}

if (-not $pyCmd) {
    Write-Host 'Python 3.11 or newer is required.' -ForegroundColor Red
    Write-Host 'Install Python from https://www.python.org/downloads/ (check "Add python.exe to PATH"), then run Setup_Windows.bat again.'
    Read-Host 'Press Enter to exit'
    exit 1
}

# 2. Create virtual environment and install locked dependencies
$venvPython = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
    Write-Host 'Creating Python virtual environment (.venv)...'
    & $pyCmd @($pyArgs + @('-m', 'venv', '.venv'))
    if ($LASTEXITCODE -ne 0) { throw 'Failed to create .venv' }
}

Write-Host 'Installing backend dependencies...'
& $venvPython -m pip install --require-hashes -r (Join-Path $root 'server\requirements.lock.txt')
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }

# 3. Configure server/.env
$envFile = Join-Path $root 'server\.env'
$exampleFile = Join-Path $root 'server\.env.example'
if (-not (Test-Path -LiteralPath $envFile)) {
    Copy-Item -LiteralPath $exampleFile -Destination $envFile
}

$envLines = Get-Content -LiteralPath $envFile
$hasKey = $envLines | Where-Object { $_ -match '^GROQ_API_KEY=.+' }
if (-not $hasKey) {
    Write-Host ''
    Write-Host '--- Groq API Key Setup ---' -ForegroundColor Yellow
    Write-Host 'Get a free API key at: https://console.groq.com/keys'
    Write-Host '(Leave blank and press Enter if you want to add it later in server\.env or use Ollama.)'
    $apiKey = Read-Host 'Paste your GROQ_API_KEY (starts with gsk_...)'
    if ($apiKey -and $apiKey.Trim()) {
        $trimmed = $apiKey.Trim()
        [string[]]$updated = $envLines | ForEach-Object {
            if ($_ -match '^GROQ_API_KEY=') { "GROQ_API_KEY=$trimmed" } else { $_ }
        }
        [System.IO.File]::WriteAllLines($envFile, $updated)
        Write-Host 'Saved GROQ_API_KEY to server\.env.' -ForegroundColor Green
    }
}

# 4. Ask about Desktop & Windows Startup shortcuts
Write-Host ''
$addShortcuts = Read-Host 'Create Desktop shortcut and auto-start on Windows restart? (Y/n)'
if ($addShortcuts -eq '' -or $addShortcuts -match '^[Yy]') {
    $shell = New-Object -ComObject WScript.Shell
    $launcherScript = Join-Path $root 'scripts\start_browser_assistant.ps1'
    $psExe = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
    $chromeExe = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
    if (-not (Test-Path -LiteralPath $chromeExe)) {
        $chromeExe = Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'
    }

    $startupDir = [Environment]::GetFolderPath('Startup')
    $startupShortcut = $shell.CreateShortcut((Join-Path $startupDir 'Browser Assistant Server.lnk'))
    $startupShortcut.TargetPath = $psExe
    $startupShortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcherScript`" -NoBrowser"
    $startupShortcut.WorkingDirectory = $root
    $startupShortcut.WindowStyle = 7
    if (Test-Path -LiteralPath $chromeExe) { $startupShortcut.IconLocation = "$chromeExe,0" }
    $startupShortcut.Save()

    $desktopDir = [Environment]::GetFolderPath('Desktop')
    $desktopShortcut = $shell.CreateShortcut((Join-Path $desktopDir 'Browser Assistant.lnk'))
    $desktopShortcut.TargetPath = $psExe
    $desktopShortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcherScript`""
    $desktopShortcut.WorkingDirectory = $root
    $desktopShortcut.WindowStyle = 7
    if (Test-Path -LiteralPath $chromeExe) { $desktopShortcut.IconLocation = "$chromeExe,0" }
    $desktopShortcut.Save()

    Write-Host 'Created Desktop shortcut ("Browser Assistant") and Startup auto-launch.' -ForegroundColor Green
}

# 5. Start backend and copy extension path for Chrome
$extPath = Join-Path $root 'extension'
try { Set-Clipboard -Value $extPath } catch {}

Write-Host 'Starting Browser Assistant backend...'
& (Join-Path $root 'scripts\start_browser_assistant.ps1')

Write-Host ''
Write-Host '=== Setup Complete! Final Step in Chrome ===' -ForegroundColor Cyan
Write-Host '1. Open a new tab in Chrome and go to: chrome://extensions'
Write-Host '2. Turn ON "Developer mode" (top-right toggle).'
Write-Host '3. Click "Load unpacked" and select:'
Write-Host "   $extPath" -ForegroundColor Yellow
Write-Host '   (This folder path has been copied to your clipboard - just press Ctrl+V!)'
Write-Host '4. Refresh the practice page (http://127.0.0.1:8000/practice) and press ` (backtick) to open!'
Write-Host ''
Read-Host 'Press Enter to close this setup window'
