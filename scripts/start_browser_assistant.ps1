param(
    [switch]$NoBrowser,
    [switch]$Restart,
    [switch]$Stop,
    [switch]$Toggle,
    [switch]$Overlay,
    [switch]$Notify
)

$ErrorActionPreference = 'Stop'
$workspacePath = Split-Path -Parent $PSScriptRoot
$serverPath = Join-Path $workspacePath 'server'
$pythonPath = Join-Path $workspacePath '.venv\Scripts\python.exe'
$logPath = Join-Path $workspacePath '.cache'

function Test-OllamaServer {
    try {
        Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null
        return $true
    } catch {
        return $false
    }
}

function Ensure-OllamaServer {
    if (Test-OllamaServer) {
        return
    }
    $ollamaCandidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'),
        (Get-Command ollama -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
    $ollamaExe = $ollamaCandidates | Select-Object -First 1
    if (-not $ollamaExe) {
        return
    }
    New-Item -ItemType Directory -Path $logPath -Force | Out-Null
    $ollamaOut = Join-Path $logPath 'ollama.stdout.log'
    $ollamaErr = Join-Path $logPath 'ollama.stderr.log'
    Start-Process -FilePath $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden -RedirectStandardOutput $ollamaOut -RedirectStandardError $ollamaErr | Out-Null
}

function Test-AssistantBackend {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 2
        return ($health.status -eq 'ok')
    } catch {
        return $false
    }
}

function Stop-AssistantBackend {
    $portPids = @(Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
    $allProcs = @(Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue)
    $mainPids = @($allProcs | Where-Object {
        $_.CommandLine -like '*Browser-Assistant*' -and
        ($_.CommandLine -like '*main.py*' -or $_.CommandLine -like '*stealth_overlay.py*') -and
        $_.CommandLine -notlike '*unittest*'
    } | Select-Object -ExpandProperty ProcessId)
    $parentSet = @($portPids + $mainPids)
    $spawnPids = @($allProcs | Where-Object {
        $_.CommandLine -like '*spawn_main*' -and $_.ParentProcessId -in $parentSet
    } | Select-Object -ExpandProperty ProcessId)
    @($portPids + $mainPids + $spawnPids) | Where-Object { $_ -and $_ -ne $PID } | Select-Object -Unique | ForEach-Object {
        try {
            Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
        } catch {}
    }
    Start-Sleep -Milliseconds 400
}

try {
    if ($Toggle) {
        $overlayRunning = @(Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*stealth_overlay.py*' -or ($_.CommandLine -like '*Browser-Assistant*' -and $_.CommandLine -like '*main.py*') }).Count -gt 0
        if ($overlayRunning -or (Test-AssistantBackend)) {
            $Stop = $true
        } else {
            $NoBrowser = $true
            $Overlay = $true
        }
    }

    if ($Stop) {
        Stop-AssistantBackend
        if ($Notify) {
            Add-Type -AssemblyName System.Windows.Forms
            [System.Windows.Forms.MessageBox]::Show(
                'Browser Assistant server and Stealth Overlay have been stopped.',
                'Browser Assistant',
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Information
            ) | Out-Null
        }
        exit 0
    }

    Ensure-OllamaServer

    if ($Restart) {
        Stop-AssistantBackend
    }

    if (-not (Test-AssistantBackend)) {
        Stop-AssistantBackend
        if (Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue) {
            throw 'Port 8000 is already in use by another process. Close it or run with -Restart.'
        }
        if (-not (Test-Path -LiteralPath $pythonPath)) {
            throw "Browser Assistant Python environment was not found at $pythonPath."
        }
        New-Item -ItemType Directory -Path $logPath -Force | Out-Null
        $stdoutLog = Join-Path $logPath 'assistant-launch.stdout.log'
        $stderrLog = Join-Path $logPath 'assistant-launch.stderr.log'
        Start-Process -FilePath $pythonPath -ArgumentList 'main.py' -WorkingDirectory $serverPath -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog | Out-Null

        $backendReady = $false
        $deadline = [DateTime]::UtcNow.AddSeconds(45)
        while ([DateTime]::UtcNow -lt $deadline) {
            if (Test-AssistantBackend) {
                $backendReady = $true
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (-not $backendReady) {
            throw "Backend could not start. Check logs in $logPath."
        }
    }

    if ($Overlay) {
        $overlayScript = Join-Path $serverPath 'stealth_overlay.py'
        $pythonwPath = Join-Path $workspacePath '.venv\Scripts\pythonw.exe'
        $overlayExe = if (Test-Path -LiteralPath $pythonwPath) { $pythonwPath } else { $pythonPath }
        Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*stealth_overlay.py*' } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 200
        if (Test-Path -LiteralPath $overlayScript) {
            Start-Process -FilePath $overlayExe -ArgumentList 'stealth_overlay.py --hidden' -WorkingDirectory $serverPath | Out-Null
        }
    }

    if (-not $NoBrowser) {
        $chromePath = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
        if (-not (Test-Path -LiteralPath $chromePath)) {
            $chromePath = Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'
        }
        $pageUrl = 'http://127.0.0.1:8000/practice'
        if (Test-Path -LiteralPath $chromePath) {
            Start-Process -FilePath $chromePath -ArgumentList $pageUrl | Out-Null
        } else {
            Start-Process $pageUrl | Out-Null
        }
    }
    if ($Notify) {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 3
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show(
            "Browser Assistant server is running at http://127.0.0.1:8000`nVersion: $($health.version) | Groq keys: $($health.groq_api_keys)",
            'Browser Assistant Server'
        ) | Out-Null
    }
} catch {
    if (-not $NoBrowser -or $Notify) {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Browser Assistant') | Out-Null
    }
    exit 1
}
