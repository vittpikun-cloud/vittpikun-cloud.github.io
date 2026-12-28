# Registers Windows Task Scheduler job "Groshyk Auto Publish":
# at logon and every 4 hours runs tools\auto_publish.py (sync + publish to Cloudflare Pages).
# Runs as the current user without admin rights.
$ErrorActionPreference = 'Stop'
$site = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'auto_publish.py'
$pyw = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $pyw) {
  $python = (Get-Command python.exe -ErrorAction Stop).Source
  $pyw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
}
if (-not (Test-Path $pyw)) { throw "pythonw.exe not found next to python.exe" }
$taskName = 'Groshyk Auto Publish'
$arg = "`"$script`" --trigger AUTO"
$action = New-ScheduledTaskAction -Execute $pyw -Argument $arg -WorkingDirectory $site
$tLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$tHourly = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 4)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($tLogon, $tHourly) -Settings $settings -Principal $principal -Description 'Groshyk: auto update catalog and publish site to Cloudflare Pages (at logon + every 4 hours)' -Force | Out-Null
Write-Host "Task '$taskName' registered."
Write-Host "  run: $pyw $arg"
Write-Host "  workdir: $site"
Write-Host "  triggers: at logon + every 4 hours (missed runs start when PC is turned on)"
