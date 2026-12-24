# Isolated self-test for bridge/watchdog.ps1 (uses a synthetic config, loopback high port, temp log dir).
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<bridge>\watchdog-test.ps1"
# Never deletes files; stops only the watchdog/bridge processes it started.
$ErrorActionPreference = 'Stop'
$BridgeDir = $PSScriptRoot
$Root = Split-Path -Parent $BridgeDir
$LogsRoot = Join-Path $Root 'logs'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$TestDir = Join-Path $LogsRoot "watchdog-test-$Stamp"
$LogDir = Join-Path $TestDir 'logs'
[void][IO.Directory]::CreateDirectory($LogDir)
$WatchdogScript = Join-Path $BridgeDir 'watchdog.ps1'
$ServerPath = Join-Path $BridgeDir 'server.mjs'
$PsExe = Join-Path $PSHOME 'powershell.exe'
$NodeExe = (Get-Command 'node.exe' -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$WatchLog = Join-Path $LogDir 'bridge-watchdog.log'
$TestMutexName = "Local\AshuaDeckBridgeWatchdogTest-$PID"
$TestToken = 'wdtest-secret-token-9f4c2a7e-DO-NOT-LOG'
$DummyObsPassword = 'wdtest-dummy-obs-password-DO-NOT-LOG'

# Pick a free loopback port, then write a synthetic config (never touches config.local.json or ipad-url.txt).
$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$Port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$listener.Stop()
$ConfigPath = Join-Path $TestDir 'config.test.json'
$testCfg = @{
  bindHost = '127.0.0.1'
  port = $Port
  token = $TestToken
  obs = @{ url = 'ws://localhost:9'; password = $DummyObsPassword; audioSource = 'Mic/Aux 2'; scenes = @('S1', 'S2', 'S3', 'S4') }
  tools = @{ adb = 'C:\nonexistent\adb.exe'; scrcpy = 'C:\nonexistent\scrcpy.exe' }
}
[IO.File]::WriteAllText($ConfigPath, ($testCfg | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
$env:ASHUA_DECK_CONFIG = $ConfigPath

function Get-HealthStatus {
  $resp = $null
  try {
    $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/")
    $req.Method = 'GET'
    $req.Proxy = $null
    $req.Timeout = 1500
    $req.ReadWriteTimeout = 1500
    $req.KeepAlive = $false
    $req.AllowAutoRedirect = $false
    $resp = $req.GetResponse()
    return [int]$resp.StatusCode
  } catch { return 0 } finally { if ($resp) { try { $resp.Close() } catch {} } }
}
function Get-TestListenerPids {
  try {
    return @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty OwningProcess -Unique)
  } catch { return @() }
}
function Get-TestWatchdogProcs {
  return @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($WatchdogScript, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    $_.CommandLine.IndexOf($LogDir, [StringComparison]::OrdinalIgnoreCase) -ge 0
  })
}
function Wait-Until([scriptblock]$Condition, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Condition) { return $true }
    Start-Sleep -Milliseconds 250
  }
  return [bool](& $Condition)
}
function Get-LogText {
  if (Test-Path -LiteralPath $WatchLog) { return (Get-Content -LiteralPath $WatchLog -Raw -ErrorAction SilentlyContinue) }
  return ''
}
function Start-TestWatchdog([string]$OutSuffix) {
  $argline = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -LogDir "{1}" -PollSeconds 2 -HttpTimeoutMs 1500 -StartupTimeoutSeconds 15 -RapidCrashSeconds 6 -BackoffSeconds 1 -MaxBackoffSeconds 4 -MutexName "{2}" -NodeExe "{3}"' -f $WatchdogScript, $LogDir, $TestMutexName, $NodeExe
  return Start-Process -FilePath $PsExe -ArgumentList $argline -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $TestDir "watchdog-$OutSuffix.out.log") -RedirectStandardError (Join-Path $TestDir "watchdog-$OutSuffix.err.log")
}

$w1 = $null; $w2 = $null; $pid1 = $null; $pid2 = $null
$script:passCount = 0
$errorMsg = $null
function Pass([string]$Msg) {
  $script:passCount++
  Write-Output "PASS: $Msg"
}
function Assert-True([bool]$Cond, [string]$Msg) {
  if (-not $Cond) { throw "assertion failed: $Msg" }
  Pass $Msg
}

try {
  Write-Output "Test dir: $TestDir"
  Write-Output "Isolated config: $ConfigPath (127.0.0.1:$Port, synthetic values)"

  # 1. Watchdog starts the absent bridge.
  $w1 = Start-TestWatchdog 'primary'
  $started = Wait-Until {
    if ((Get-HealthStatus) -eq 200) { $p = @(Get-TestListenerPids); return ($p.Count -eq 1) }
    return $false
  } 25
  if (-not $started) { throw "bridge did not become healthy on isolated port $Port" }
  $pid1 = @(Get-TestListenerPids)[0]
  Pass "watchdog launched absent bridge: HTTP 200, listener PID=$pid1, port=$Port"
  $firstUp = Wait-Until { (Get-LogText).Contains("bridge healthy after") } 10
  Assert-True $firstUp 'watchdog logged initial launch and healthy transition'

  # 2. Bridge output logs follow the timestamped convention and capture output.
  $nonErrBefore = @(Get-ChildItem -LiteralPath $LogDir -Filter 'bridge-server-*.log' | Where-Object { $_.Name -notlike '*.err.log' })
  $errBefore = @(Get-ChildItem -LiteralPath $LogDir -Filter 'bridge-server-*.err.log')
  Assert-True ($nonErrBefore.Count -eq 1 -and $errBefore.Count -eq 1) "one bridge log and one err log created (files: $($nonErrBefore.Name -join ', '); $($errBefore.Name -join ', '))"
  Assert-True ($nonErrBefore[0].Name -match '^bridge-server-\d{8}-\d{6}\.log$') "bridge log name follows bridge-server-YYYYMMDD-HHmmss.log: $($nonErrBefore[0].Name)"
  $loggedListening = Wait-Until { (Get-Content -LiteralPath $nonErrBefore[0].FullName -Raw -ErrorAction SilentlyContinue).Contains("listening on http://127.0.0.1:$Port/") } 10
  Assert-True $loggedListening 'new bridge stdout log contains listening line'

  # 3. Second watchdog exits cleanly and leaves only one watchdog plus one bridge child.
  $logBeforeDup = Get-LogText
  & $PsExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $WatchdogScript -LogDir $LogDir -PollSeconds 2 -HttpTimeoutMs 1500 -StartupTimeoutSeconds 15 -RapidCrashSeconds 6 -BackoffSeconds 1 -MaxBackoffSeconds 4 -MutexName $TestMutexName -NodeExe $NodeExe
  $secondCode = $LASTEXITCODE
  Assert-True ($secondCode -eq 0) "second watchdog exited cleanly with code $secondCode"
  Start-Sleep -Milliseconds 300
  $wdProcs = @(Get-TestWatchdogProcs)
  Assert-True ($wdProcs.Count -eq 1 -and $wdProcs[0].ProcessId -eq $w1.Id) "single watchdog remains (PID=$($wdProcs[0].ProcessId)); second launch exited"
  Assert-True ((Get-LogText) -eq $logBeforeDup) 'duplicate trigger exit is quiet (no new log line)'
  $childrenBefore = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($w1.Id)" -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'node.exe' })
  Assert-True ($childrenBefore.Count -eq 1 -and $childrenBefore[0].ProcessId -eq $pid1) "exactly one node.exe child of watchdog (PID=$($childrenBefore[0].ProcessId))"

  # 4. Let the bridge stay up past RapidCrashSeconds, then kill it externally and expect auto-restart.
  $p1 = Get-Process -Id $pid1 -ErrorAction Stop
  $age = ((Get-Date) - $p1.StartTime).TotalSeconds
  if ($age -lt 6.5) { Start-Sleep -Milliseconds ([int]((6.5 - $age) * 1000)) }
  $killedAt = Get-Date
  Stop-Process -Id $pid1 -Force -ErrorAction Stop
  $gone = Wait-Until { -not (Get-Process -Id $pid1 -ErrorAction SilentlyContinue) } 8
  Assert-True $gone "bridge PID=$pid1 stopped externally"
  $recovered = Wait-Until {
    if ((Get-HealthStatus) -eq 200) {
      $p = @(Get-TestListenerPids)
      return ($p.Count -eq 1 -and $p[0] -ne $pid1)
    }
    return $false
  } 25
  if (-not $recovered) { throw 'watchdog did not auto-restart bridge within 25s' }
  $recoveredAt = Get-Date
  $pid2 = @(Get-TestListenerPids)[0]
  $elapsed = [Math]::Round(($recoveredAt - $killedAt).TotalSeconds, 1)
  Pass "watchdog auto-restarted bridge: new PID=$pid2, HTTP 200, recovery ${elapsed}s after kill (was PID=$pid1)"

  # 5. New timestamped log pair exists and output confirms the relaunch.
  $nonErrAfter = @(Get-ChildItem -LiteralPath $LogDir -Filter 'bridge-server-*.log' | Where-Object { $_.Name -notlike '*.err.log' })
  $errAfter = @(Get-ChildItem -LiteralPath $LogDir -Filter 'bridge-server-*.err.log')
  Assert-True ($nonErrAfter.Count -eq 2 -and $errAfter.Count -eq 2) "second bridge log/err pair created ($($nonErrAfter.Name -join ', '))"
  $reLog = $nonErrAfter | Where-Object { $_.Name -ne $nonErrBefore[0].Name } | Select-Object -First 1
  $reLogged = Wait-Until { (Get-Content -LiteralPath $reLog.FullName -Raw -ErrorAction SilentlyContinue).Contains("listening on http://127.0.0.1:$Port/") } 10
  Assert-True $reLogged 'restarted bridge stdout log contains listening line'

  # 6. One bridge process/PID; process is the watchdog's node child and command line has exact server.mjs path.
  $childrenAfter = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($w1.Id)" -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'node.exe' })
  $pidsListening = @(Get-TestListenerPids)
  Assert-True ($pidsListening.Count -eq 1 -and $pidsListening[0] -eq $pid2) "only one listener PID on isolated port (PID=$($pidsListening -join ','))"
  Assert-True ($childrenAfter.Count -eq 1 -and $childrenAfter[0].ProcessId -eq $pid2) "exactly one node.exe child after restart (PID=$pid2)"
  $cmd2 = Get-CimInstance Win32_Process -Filter "ProcessId=$pid2"
  Assert-True ($cmd2.Name -eq 'node.exe' -and $cmd2.CommandLine.IndexOf($ServerPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) "restarted process is node.exe with exact server.mjs path in command line"

  # 7. Watchdog log has expected events, PIDs and no synthetic secrets.
  $logReady = Wait-Until { (Get-LogText).Contains("listener PID=$pid2") } 10
  Assert-True $logReady "watchdog log records relaunch PID=$pid2"
  $logText = Get-LogText
  Assert-True ($logText.Contains("started pid=$($w1.Id) host=127.0.0.1 port=$Port")) 'log has startup with host/port'
  Assert-True ($logText.Contains("node=$NodeExe")) "log records resolved node path (-NodeExe: $NodeExe)"
  Assert-True ($logText.Contains("mutex=$TestMutexName")) "test watchdog used unique mutex $TestMutexName (not production mutex)"
  Assert-True ($logText.Contains("launched bridge PID=$pid1")) "log has first launch PID=$pid1"
  Assert-True ($logText.Contains('health check failed (1/2; no listener)')) 'log has first consecutive health failure'
  Assert-True ($logText.Contains('health check failed (2/2; no listener)')) 'log has second consecutive health failure'
  Assert-True ($logText.Contains('two consecutive health failures; beginning recovery')) 'log has recovery transition'
  Assert-True ($logText.Contains("launched bridge PID=$pid2")) "log has relaunch PID=$pid2"
  Assert-True ($logText.IndexOf($TestToken) -lt 0 -and $logText.IndexOf($DummyObsPassword) -lt 0) 'watchdog log contains no synthetic token or password'
  Pass "watchdog log lines: $((Get-Content -LiteralPath $WatchLog | Measure-Object -Line).Lines)"
} catch {
  $errorMsg = $_.Exception.Message
} finally {
  # Stop only processes started by this test: watchdog(s) first, then their bridge children / isolated listener.
  if ($w2 -and -not $w2.HasExited) { try { Stop-Process -Id $w2.Id -Force -ErrorAction SilentlyContinue } catch {} }
  $toStop = New-Object System.Collections.Generic.List[int]
  foreach ($known in @($pid2)) { if ($known) { $toStop.Add([int]$known) } }
  if ($w1) {
    foreach ($child in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($w1.Id)" -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'node.exe' })) {
      if (-not $toStop.Contains([int]$child.ProcessId)) { $toStop.Add([int]$child.ProcessId) }
    }
  }
  foreach ($lp in @(Get-TestListenerPids)) {
    if ($lp -and -not $toStop.Contains([int]$lp)) { $toStop.Add([int]$lp) }
  }
  if ($w1 -and (Get-Process -Id $w1.Id -ErrorAction SilentlyContinue)) {
    try { Stop-Process -Id $w1.Id -Force -ErrorAction SilentlyContinue } catch {}
    [void](Wait-Until { -not (Get-Process -Id $w1.Id -ErrorAction SilentlyContinue) } 5)
  }
  foreach ($tp in $toStop) {
    try { Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($toStop.Count -gt 0) { [void](Wait-Until { $left = @($toStop | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }); return ($left.Count -eq 0) } 8) }
  Start-Sleep -Milliseconds 300
  $leftListeners = @(Get-TestListenerPids)
  $leftWatchdogs = @(Get-TestWatchdogProcs)
  $leftBridgeProcs = @($toStop | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  Write-Output "Cleanup: stopped test watchdogs and bridge PIDs ($($toStop -join ', ')); remaining listeners=$($leftListeners.Count), test watchdogs=$($leftWatchdogs.Count), test bridge processes=$($leftBridgeProcs.Count); artifacts kept at $TestDir"
  if ($leftListeners.Count -gt 0 -or $leftWatchdogs.Count -gt 0 -or $leftBridgeProcs.Count -gt 0) {
    if (-not $errorMsg) { $errorMsg = 'cleanup left test processes behind' }
  }
}
if ($errorMsg) {
  Write-Output "RESULT: FAIL ($($script:passCount) checks passed before failure): $errorMsg"
  exit 1
}
Write-Output "RESULT: PASS ($($script:passCount) checks; all test processes stopped; files left in $TestDir)"
exit 0
