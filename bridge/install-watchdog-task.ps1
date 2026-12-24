# Registers the A-DECK bridge watchdog as a self-healing per-user scheduled task.
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<bridge>\install-watchdog-task.ps1"
# Params: -TaskName (default 'A-DECK Bridge Watchdog'), -IntervalMinutes (1 or 2, default 1).
param(
  [string]$TaskName = 'A-DECK Bridge Watchdog',
  [ValidateRange(1, 2)][int]$IntervalMinutes = 1
)
$ErrorActionPreference = 'Stop'
$bridgeDir = [IO.Path]::GetFullPath($PSScriptRoot)
$watchdog = Join-Path $bridgeDir 'watchdog.ps1'
if (-not (Test-Path -LiteralPath $watchdog -PathType Leaf)) {
  throw "watchdog.ps1 was not found beside this installer: $watchdog"
}
$systemRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
$psExe = Join-Path $systemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $psExe -PathType Leaf)) { throw "Windows PowerShell not found: $psExe" }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$actionArgs = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $watchdog
$action = New-ScheduledTaskAction -Execute $psExe -Argument $actionArgs -WorkingDirectory $bridgeDir

$now = Get-Date
$interval = New-TimeSpan -Minutes $IntervalMinutes
function New-IndefiniteRepetition {
  $repetition = (New-ScheduledTaskTrigger -Once -At $now -RepetitionInterval $interval).Repetition
  $repetition.StopAtDurationEnd = $false
  return $repetition
}
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$logonTrigger.StartBoundary = $now.ToString('yyyy-MM-ddTHH:mm:ss')
$logonTrigger.Repetition = New-IndefiniteRepetition
# A time trigger anchored at install keeps repetition active without waiting for the next logon.
$intervalTrigger = New-ScheduledTaskTrigger -Once -At $now
$intervalTrigger.Repetition = New-IndefiniteRepetition

$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$description = "Keeps the A-DECK bridge watchdog running for $user. Logon and install-anchored triggers repeat every $IntervalMinutes min indefinitely; the watchdog mutex makes duplicate triggers harmless."

[void](Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($logonTrigger, $intervalTrigger) -Settings $settings `
  -Principal $principal -Description $description -Force)
$installed = Get-ScheduledTask -TaskName $TaskName
$logon = $installed.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' } | Select-Object -First 1
$timed = $installed.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' } | Select-Object -First 1
Write-Output ("Installed task '{0}' for {1}: logon trigger starts {2} and install-anchored trigger starts {3}; both repeat every {4} with no end; MultipleInstances={5}; StartWhenAvailable={6}; batteries allowed={7}; ExecutionTimeLimit={8}; RestartCount={9} every {10}; action={11} {12}" -f `
  $installed.TaskName, $user, $logon.StartBoundary, $timed.StartBoundary, $timed.Repetition.Interval, `
  $installed.Settings.MultipleInstances, $installed.Settings.StartWhenAvailable, `
  (-not $installed.Settings.DisallowStartIfOnBatteries), $installed.Settings.ExecutionTimeLimit, `
  $installed.Settings.RestartCount, $installed.Settings.RestartInterval, $installed.Actions[0].Execute, $installed.Actions[0].Arguments)
