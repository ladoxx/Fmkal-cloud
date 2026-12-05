# FMKAL Cloud v2 — Windows Storage Agent Installer (PowerShell 5.1+, No Admin Required)
# Usage:
#   .\install-windows.ps1
#   .\install-windows.ps1 -Version v2.0.1.2
#   .\install-windows.ps1 -SkipStartupTask
#   .\install-windows.ps1 -SkipChecksum
#   irm https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-windows.ps1 | iex

[CmdletBinding()]
param(
    [string]$Version = "latest",
    [string]$Repo = "ladoxx/Fmkal-cloud",
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "FMKALAgent"),
    [switch]$SkipStartupTask,
    [switch]$SkipChecksum
)

$ErrorActionPreference = "Stop"

# Ensure TLS 1.2 for GitHub Releases on Windows PowerShell 5.1
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Ignore if already configured by OS defaults
}

function Write-Info {
    param([string]$Message)
    Write-Host "[fmkal-agent] $Message" -ForegroundColor Cyan
}

function Write-Warn {
    param([string]$Message)
    Write-Host "[fmkal-agent] WARNING: $Message" -ForegroundColor Yellow
}

function Find-AgentSourceDir {
    $candidates = @()
    if ($PSScriptRoot) {
        $parent1 = Split-Path -Parent $PSScriptRoot
        if ($parent1) {
            $parent2 = Split-Path -Parent $parent1
            if ($parent2) {
                $candidates += $parent2
            }
        }
    }
    $candidates += (Get-Location).Path
    $candidates += (Join-Path (Join-Path (Get-Location).Path "apps") "agent")

    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path (Join-Path $dir "go.mod")) -and (Test-Path (Join-Path (Join-Path $dir "cmd") "fmkal-agent"))) {
            return (Resolve-Path $dir).Path
        }
    }
    return $null
}

function Install-AgentBinary {
    param(
        [string]$TargetDir
    )

    if (-not (Test-Path $TargetDir)) {
        New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    }

    $exePath = Join-Path $TargetDir "fmkal-agent.exe"
    $tmpDir = Join-Path ([IO.Path]::GetTempPath()) ("fmkal-agent-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

    try {
        $tmpExe = Join-Path $tmpDir "fmkal-agent.exe"
        $goCmd = Get-Command go -ErrorAction SilentlyContinue
        $srcDir = Find-AgentSourceDir

        if ($goCmd -and $srcDir) {
            Write-Info "Go toolchain detected and local source found at $srcDir; building pure-Go binary (windows/amd64)..."
            Push-Location $srcDir
            try {
                $prevCgo = $env:CGO_ENABLED
                $prevOs = $env:GOOS
                $prevArch = $env:GOARCH
                $env:CGO_ENABLED = "0"
                $env:GOOS = "windows"
                $env:GOARCH = "amd64"
                & go build -trimpath -ldflags="-s -w" -o $tmpExe ./cmd/fmkal-agent
                if ($LASTEXITCODE -ne 0) {
                    throw "go build failed with exit code $LASTEXITCODE"
                }
            } finally {
                $env:CGO_ENABLED = $prevCgo
                $env:GOOS = $prevOs
                $env:GOARCH = $prevArch
                Pop-Location
            }
        } else {
            $asset = "fmkal-agent-windows-amd64.exe"
            if ($Version -eq "latest") {
                $baseUrl = "https://github.com/$Repo/releases/latest/download"
            } else {
                $baseUrl = "https://github.com/$Repo/releases/download/$Version"
            }

            $downloadUrl = "$baseUrl/$asset"
            Write-Info "Downloading $asset from $downloadUrl..."
            Invoke-WebRequest -Uri $downloadUrl -OutFile $tmpExe -UseBasicParsing

            if ($SkipChecksum) {
                Write-Warn "Skipping SHA256 checksum verification (-SkipChecksum)."
            } else {
                $sumsPath = Join-Path $tmpDir "SHA256SUMS.txt"
                try {
                    Invoke-WebRequest -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing
                } catch {
                    throw "Failed to download $baseUrl/SHA256SUMS.txt for SHA256 verification ($($_.Exception.Message)). Re-run with -SkipChecksum to bypass (not recommended)."
                }

                $expectedHash = $null
                foreach ($line in (Get-Content $sumsPath)) {
                    if ($line -match '^([a-fA-F0-9]{64})\s+\*?(.+)$') {
                        if ($Matches[2].Trim() -eq $asset) {
                            $expectedHash = $Matches[1].ToLowerInvariant()
                            break
                        }
                    }
                }
                if (-not $expectedHash) {
                    throw "SHA256SUMS.txt does not contain an entry for $asset. Re-run with -SkipChecksum to bypass (not recommended)."
                }

                $actualHash = (Get-FileHash -Path $tmpExe -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($actualHash -ne $expectedHash) {
                    throw "SHA256 checksum mismatch for $asset (expected $expectedHash, got $actualHash)"
                }
                Write-Info "SHA256 checksum verified."
            }
        }

        # Stop running instance if present before replacing binary
        $running = Get-Process -Name "fmkal-agent" -ErrorAction SilentlyContinue
        if ($running) {
            Write-Info "Stopping running fmkal-agent process before updating binary..."
            $running | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 500
        }

        Copy-Item -Path $tmpExe -Destination $exePath -Force
        Write-Info "Installed binary to $exePath"
        return $exePath
    } finally {
        Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Add-ToUserPath {
    param([string]$Dir)

    $currentUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $segments = @()
    if ($currentUserPath) {
        $segments = $currentUserPath.Split(";") | Where-Object { $_ -and $_.Trim() -ne "" }
    }

    $normalizedTarget = $Dir.TrimEnd("\").ToLowerInvariant()
    $exists = $false
    foreach ($seg in $segments) {
        if ($seg.Trim().TrimEnd("\").ToLowerInvariant() -eq $normalizedTarget) {
            $exists = $true
            break
        }
    }

    if (-not $exists) {
        $newPath = ($segments + $Dir) -join ";"
        [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
        Write-Info "Added $Dir to User PATH."
    } else {
        Write-Info "$Dir is already in User PATH."
    }

    # Update current session PATH immediately
    if ($env:Path -notlike "*$Dir*") {
        $env:Path = "$Dir;$env:Path"
    }
}

function Register-LogonTask {
    param([string]$ExePath)

    $taskName = "FMKALStorageAgent"
    $userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }

    try {
        # Run hidden in background without flashing a console window
        $escapedExe = $ExePath -replace "'", "''"
        $psArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"& '$escapedExe' start`""
        $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
        $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -StartWhenAvailable `
            -RestartCount 999 `
            -RestartInterval (New-TimeSpan -Minutes 1) `
            -ExecutionTimeLimit ([TimeSpan]::Zero)

        Register-ScheduledTask `
            -TaskName $taskName `
            -Description "FMKAL Cloud v2 Storage Agent (background user service)" `
            -Action $action `
            -Trigger $trigger `
            -Principal $principal `
            -Settings $settings `
            -Force | Out-Null

        Write-Info "Registered logon Scheduled Task '$taskName' (runs hidden on login, no admin required)."
    } catch {
        Write-Warn "Could not register Scheduled Task '$taskName': $($_.Exception.Message)"
        Write-Warn "You can still run the agent manually via: fmkal-agent start"
    }
}

# --- Main ---
Write-Info "Installing FMKAL Cloud v2 Storage Agent for Windows (amd64)..."
$installedExe = Install-AgentBinary -TargetDir $InstallDir
Add-ToUserPath -Dir $InstallDir

if (-not $SkipStartupTask) {
    Register-LogonTask -ExePath $installedExe
} else {
    Write-Info "Skipped logon Scheduled Task registration (-SkipStartupTask)."
}

$versionOut = & $installedExe version 2>$null
if ($versionOut) {
    Write-Info "Ready: $versionOut"
}

Write-Host ""
Write-Host "====================================================================" -ForegroundColor Green
Write-Host " FMKAL Cloud v2 Storage Agent installed successfully!" -ForegroundColor Green
Write-Host "====================================================================" -ForegroundColor Green
Write-Host ""
Write-Host "Next steps (open a new terminal if 'fmkal-agent' is not recognized yet):"
Write-Host "  1. Pair this PC (generate a code in FMKAL Cloud web panel):"
Write-Host "     fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name `"$env:COMPUTERNAME`""
Write-Host ""
Write-Host "  2. Authorize one or more local folders:"
Write-Host "     fmkal-agent add-folder D:\Photos --label `"Photos`""
Write-Host ""
Write-Host "  3. Start the agent in background (or foreground):"
if (-not $SkipStartupTask) {
    Write-Host "     Start-ScheduledTask -TaskName `"FMKALStorageAgent`""
}
Write-Host "     fmkal-agent start"
Write-Host "====================================================================" -ForegroundColor Green
