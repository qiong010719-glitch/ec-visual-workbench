param(
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$config = (Resolve-Path -LiteralPath $ConfigPath).Path
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$worker = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'sync-hourly.mjs')).Path
$taskName = 'Rongyue Store Dashboard Sync'
$arguments = '"{0}" --config "{1}"' -f $worker, $config
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $PSScriptRoot
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$now = Get-Date
$nextHour = $now.Date.AddHours($now.Hour + 1)
$trigger = New-ScheduledTaskTrigger -Once -At $nextHour -RepetitionInterval (New-TimeSpan -Hours 1)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 52) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Trigger $trigger `
    -Settings $settings -Description 'Rongyue dashboard local read-only shop collection, once per hour.' -Force | Out-Null
$schedule = Join-Path (Split-Path -Parent $config) 'schedule.json'
@{ enabled = $true; intervalMinutes = 60; taskName = $taskName } | ConvertTo-Json |
    Set-Content -LiteralPath $schedule -Encoding utf8
if ($StartNow) { Start-ScheduledTask -TaskName $taskName }
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object TaskName,LastRunTime,NextRunTime,LastTaskResult
