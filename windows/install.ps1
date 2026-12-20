<#
.SYNOPSIS
  Installs Ninth Dimension ML as an app: a Start-menu shortcut (and optionally a desktop one) that opens the
  dashboard in its own window. Nothing is copied elsewhere; the app runs from this folder. No admin needed.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -DryRun     # show what it would do
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1             # Start-menu shortcut
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop    # also a desktop shortcut
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -SetupDir D:\llm   # folder with auto-update\, datasets\, finetune\ (default: the parent folder)
#>
[CmdletBinding()]
param([switch]$DryRun, [switch]$Desktop, [string]$SetupDir = '')
$ErrorActionPreference = 'Stop'
$App = Split-Path -Parent $PSScriptRoot
$Setup = $(if ($SetupDir) { (Resolve-Path $SetupDir).Path } else { Split-Path -Parent $App })
$Name = 'Ninth Dimension ML'
$StartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$Name.lnk"
$DesktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) "$Name.lnk"
$Icon = Join-Path $PSScriptRoot 'ninth-dimension-ml.ico'
$Launch = Join-Path $PSScriptRoot 'launch.ps1'

# Node.js 22+ is needed
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js not found on PATH. Install Node.js 22 or newer first.' }
$ver = (& node -p "process.versions.node").Trim()
if ([int]($ver.Split('.')[0]) -lt 22) { throw "Node.js $ver is too old; 22 or newer is needed." }

Write-Host "App folder:  $App"
Write-Host "Setup folder (models, scripts, datasets): $Setup"
Write-Host "Node.js:     $ver"
Write-Host "Shortcut:    $StartMenu$(if ($Desktop) { "`n             $DesktopLnk" })"

$cfgPath = Join-Path $App 'config.json'
if (-not (Test-Path $cfgPath)) {
    $cfg = Get-Content (Join-Path $App 'config.default.json') -Raw | ConvertFrom-Json
    $cfg.setupDir = $Setup
    if ($DryRun) { Write-Host "Would write: $cfgPath (setupDir = $Setup)" }
    else { $cfg | ConvertTo-Json -Depth 4 | Set-Content -Path $cfgPath -Encoding UTF8; Write-Host "Wrote:       $cfgPath" }
} else { Write-Host "Keeping:     $cfgPath" }

Write-Host "`nWhat the dashboard can see right now:"
$env:ND_CONFIG = $(if (Test-Path $cfgPath) { $cfgPath } else { '' })
& node (Join-Path $App 'server.mjs') --check | Select-Object -First 40 | ForEach-Object { Write-Host "  $_" }

if ($DryRun) { Write-Host "`nDry run: no shortcuts created. Run again without -DryRun to install."; exit 0 }

$sh = New-Object -ComObject WScript.Shell
foreach ($p in @($StartMenu) + $(if ($Desktop) { @($DesktopLnk) } else { @() })) {
    $l = $sh.CreateShortcut($p)
    $l.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $l.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Launch`""
    $l.WorkingDirectory = $App
    $l.IconLocation = "$Icon,0"
    $l.WindowStyle = 7
    $l.Description = 'Ninth Dimension ML: local models, nightly retrain, training runs and data'
    $l.Save()
}
Write-Host "`nInstalled. Open 'Ninth Dimension ML' from the Start menu." -ForegroundColor Green
Write-Host "Remove it with: powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\uninstall.ps1`""
