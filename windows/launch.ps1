# Opens Ninth Dimension ML: starts the local server if it is not running, then opens it as an app window.
# Started by the Start-menu shortcut that install.ps1 creates. Safe to run any time.
$ErrorActionPreference = 'SilentlyContinue'
$App = Split-Path -Parent $PSScriptRoot
$port = 7199
$cfgPath = Join-Path $App 'config.json'
if (Test-Path $cfgPath) { $c = Get-Content $cfgPath -Raw | ConvertFrom-Json; if ($c.port) { $port = [int]$c.port } }
$url = "http://127.0.0.1:$port/"

function Test-Up {
    try { $r = Invoke-RestMethod -Uri "$($url)api/ping" -TimeoutSec 2; return ($r.app -eq 'ninth-dimension-ml') } catch { return $false }
}
function Show-Error([string]$msg) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($msg, 'Ninth Dimension ML') | Out-Null
}

if (-not (Test-Up)) {
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { Show-Error 'Node.js was not found. Install Node.js 22 or newer, then open Ninth Dimension ML again.'; exit 1 }
    Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $App 'server.mjs') + '"') -WorkingDirectory $App -WindowStyle Hidden
    for ($i = 0; $i -lt 40 -and -not (Test-Up); $i++) { Start-Sleep -Milliseconds 250 }
    if (-not (Test-Up)) { Show-Error "The dashboard server did not start on port $port. Run this to see why:`n`nnode `"$App\server.mjs`""; exit 1 }
}

$browsers = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) { Start-Process -FilePath $browser -ArgumentList "--app=$url", '--window-size=1380,900' }
else { Start-Process $url }
