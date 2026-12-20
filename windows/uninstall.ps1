# Removes the Ninth Dimension ML shortcuts and stops its server. Leaves this folder, your models and data alone.
$ErrorActionPreference = 'SilentlyContinue'
$Name = 'Ninth Dimension ML'
foreach ($p in @((Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$Name.lnk"), (Join-Path ([Environment]::GetFolderPath('Desktop')) "$Name.lnk"))) {
    if (Test-Path $p) { Remove-Item $p -Force; Write-Host "Removed $p" }
}
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*ninth-dimension-ml*server.mjs*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "Stopped server (pid $($_.ProcessId))" }
Write-Host 'Done. Delete the ninth-dimension-ml folder too if you want it gone completely.'
