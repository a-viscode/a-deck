# A-DECK bridge watchdog. Dependency-free Windows PowerShell 5.1+.
# Run hidden:  powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<path>\watchdog.ps1"
# Stop:        Stop-Process on the PowerShell PID running this file (or end its scheduled task).
# Optional params (defaults are production): -BridgeDir, -LogDir, -PollSeconds, -HttpTimeoutMs,
# -StartupTimeoutSeconds, -RapidCrashSeconds, -BackoffSeconds, -MaxBackoffSeconds, -MutexName, -NodeExe.
param(
  [string]$BridgeDir = $PSScriptRoot,
  [string]$LogDir = '',
  [int]$PollSeconds = 10,
  [int]$HttpTimeoutMs = 2500,
  [int]$StartupTimeoutSeconds = 15,
  [int]$RapidCrashSeconds = 30,
  [int]$BackoffSeconds = 5,
  [int]$MaxBackoffSeconds = 60,
  [string]$MutexName = 'Local\AshuaDeckBridgeWatchdog',
  [string]$NodeExe = ''
)
$ErrorActionPreference = 'Stop'
$BridgeDir = [IO.Path]::GetFullPath($BridgeDir)
$ServerPath = Join-Path $BridgeDir 'server.mjs'
if (-not $LogDir) { $LogDir = Join-Path (Split-Path -Parent $BridgeDir) 'logs' }
$LogDir = [IO.Path]::GetFullPath($LogDir)
[void][IO.Directory]::CreateDirectory($LogDir)
$LogFile = Join-Path $LogDir 'bridge-watchdog.log'

function Write-Wlog([string]$Line) {
  $stamp = [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
  try { Add-Content -LiteralPath $LogFile -Value ("$stamp [watchdog] $Line") -Encoding UTF8 } catch {}
}
function Resolve-NodeExe([string]$Requested) {
  if ($Requested) {
    $cmd = Get-Command $Requested -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) { return [IO.Path]::GetFullPath([string]$cmd.Source) }
    if (Test-Path -LiteralPath $Requested -PathType Leaf) { return [IO.Path]::GetFullPath($Requested) }
    return $null
  }
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe') }
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return [IO.Path]::GetFullPath($candidate) }
  }
  $cmd = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and $cmd.Source) { return [IO.Path]::GetFullPath([string]$cmd.Source) }
  return $null
}
function Get-Backoff([int]$Attempt) {
  $exp = [Math]::Min([Math]::Max($Attempt - 1, 0), 6)
  $secs = [int]($BackoffSeconds * [Math]::Pow(2, $exp))
  return [int][Math]::Max(1, [Math]::Min($MaxBackoffSeconds, $secs))
}
function Test-BridgeHealth {
  $req = $null
  $resp = $null
  try {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = 'GET'
    $req.Proxy = $null
    $req.Timeout = $HttpTimeoutMs
    $req.ReadWriteTimeout = $HttpTimeoutMs
    $req.KeepAlive = $false
    $req.AllowAutoRedirect = $false
    $resp = $req.GetResponse()
    $code = [int]$resp.StatusCode
    return ($code -eq 200)
  } catch {
    return $false
  } finally {
    if ($resp) { try { $resp.Close() } catch {} }
  }
}
function Get-ListenerPids {
  try {
    $conns = @(Get-NetTCPConnection -LocalAddress $BindHost -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    return @($conns | Select-Object -ExpandProperty OwningProcess -Unique)
  } catch { return @() }
}
function Test-BridgeProcess([int]$ProcId) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcId" -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  if ([string]$p.Name -ine 'node.exe') { return $false }
  if (-not $p.ExecutablePath -or [IO.Path]::GetFullPath([string]$p.ExecutablePath) -ine $NodeExe) { return $false }
  if (-not $p.CommandLine) { return $false }
  return ($p.CommandLine.IndexOf($ServerPath, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}
function Start-Bridge {
  $stamp = [DateTime]::Now.ToString('yyyyMMdd-HHmmss')
  $out = Join-Path $LogDir "bridge-server-$stamp.log"
  $err = Join-Path $LogDir "bridge-server-$stamp.err.log"
  while ((Test-Path -LiteralPath $out) -or (Test-Path -LiteralPath $err)) {
    Start-Sleep -Milliseconds 1100
    $stamp = [DateTime]::Now.ToString('yyyyMMdd-HHmmss')
    $out = Join-Path $LogDir "bridge-server-$stamp.log"
    $err = Join-Path $LogDir "bridge-server-$stamp.err.log"
  }
  try {
    $proc = Start-Process -FilePath $NodeExe -ArgumentList ('"' + $ServerPath + '"') -WorkingDirectory $BridgeDir `
      -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -ErrorAction Stop
  } catch {
    Write-Wlog 'launch command failed before a process started'
    return $null
  }
  return [pscustomobject]@{ Process = $proc; Out = $out; Err = $err; Started = [DateTime]::Now }
}

$mutex = $null
$owned = $false
try {
  $mutex = New-Object System.Threading.Mutex($false, $MutexName)
  try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
  if (-not $owned) {
    # Scheduled repetition fires while this watchdog is alive; exit without logging noise.
    exit 0
  }

  $ConfigPath = if ($env:ASHUA_DECK_CONFIG) { [IO.Path]::GetFullPath($env:ASHUA_DECK_CONFIG) } else { Join-Path $BridgeDir 'config.local.json' }
  try {
    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json
    $BindHost = [string]$cfg.bindHost
    $Port = [int]$cfg.port
    if (-not $BindHost -or $Port -lt 1 -or $Port -gt 65535) { throw 'invalid bindHost/port' }
  } catch {
    Write-Wlog 'cannot read bindHost/port from config; exiting without logging config contents'
    exit 1
  }
  $cfg = $null
  $requestedNode = $NodeExe
  $NodeExe = Resolve-NodeExe $NodeExe
  if (-not $NodeExe) {
    Write-Wlog "node.exe not found (requested='$requestedNode'); pass -NodeExe or install Node.js"
    exit 1
  }
  $Url = "http://${BindHost}:${Port}/"
  Write-Wlog "started pid=$PID host=$BindHost port=$Port poll=${PollSeconds}s node=$NodeExe mutex=$MutexName"

  $healthy = Test-BridgeHealth
  $failCount = 0
  $launchFailures = 0
  $rapidFailures = 0
  $lastLaunchAt = $null
  if ($healthy) {
    $pids = @(Get-ListenerPids)
    $adopt = if ($pids.Count -gt 0) { ($pids -join ',') } else { 'unknown' }
    Write-Wlog "bridge already healthy; adopted listener PID=$adopt; monitoring only"
  } else {
    Write-Wlog 'initial health check failed; starting recovery'
  }

  while ($true) {
    if ($healthy) {
      Start-Sleep -Seconds $PollSeconds
      if (Test-BridgeHealth) {
        if ($failCount -gt 0) {
          Write-Wlog "health returned before action (failures=$failCount)"
          $failCount = 0
        }
        continue
      }
      $failCount++
      $pids = @(Get-ListenerPids)
      $who = if ($pids.Count -eq 0) { 'no listener' } else { 'listener PID=' + ($pids -join ',') }
      Write-Wlog "health check failed ($failCount/2; $who)"
      if ($failCount -lt 2) { continue }
      Write-Wlog 'two consecutive health failures; beginning recovery'
      $healthy = $false
    }

    $pids = @(Get-ListenerPids)
    if ($pids.Count -gt 0) {
      $blocked = $false
      foreach ($lp in $pids) {
        if (-not (Test-BridgeProcess $lp)) {
          Write-Wlog "listener PID=$lp unresponsive but NOT verified as this bridge's node.exe; not terminating; will retry"
          $blocked = $true
          continue
        }
        Write-Wlog "listener PID=$lp unresponsive; verified node.exe running $ServerPath; terminating"
        try { Stop-Process -Id $lp -Force -ErrorAction Stop } catch {
          Write-Wlog "terminate PID=$lp failed; will retry"
          $blocked = $true
          continue
        }
        $gone = $false
        for ($i = 0; $i -lt 25; $i++) {
          if (-not (Get-Process -Id $lp -ErrorAction SilentlyContinue)) { $gone = $true; break }
          Start-Sleep -Milliseconds 200
        }
        if ($gone) { Write-Wlog "terminated unresponsive listener PID=$lp" }
        else {
          Write-Wlog "listener PID=$lp still present after terminate; will retry"
          $blocked = $true
        }
      }
      if ($blocked) {
        $healthy = $true
        $failCount = 0
        continue
      }
    }

    if ($null -ne $lastLaunchAt -and ((Get-Date) - $lastLaunchAt).TotalSeconds -lt $RapidCrashSeconds) {
      $rapidFailures++
      $cool = Get-Backoff $rapidFailures
      $up = [int]((Get-Date) - $lastLaunchAt).TotalSeconds
      Write-Wlog "rapid bridge failure ${up}s after launch; cooling down ${cool}s"
      Start-Sleep -Seconds $cool
    } elseif ($null -ne $lastLaunchAt) {
      $rapidFailures = 0
    }

    Write-Wlog 'no listener; launching bridge'
    $launch = Start-Bridge
    if ($null -eq $launch) {
      $launchFailures++
      $cool = Get-Backoff $launchFailures
      Write-Wlog "launch failed; backoff ${cool}s (attempt=$launchFailures)"
      Start-Sleep -Seconds $cool
      continue
    }
    $lastLaunchAt = $launch.Started
    $childPid = $launch.Process.Id
    Write-Wlog "launched bridge PID=$childPid stdout=$($launch.Out) stderr=$($launch.Err); waiting for HTTP 200"
    $deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)
    $ok = $false
    while ((Get-Date) -lt $deadline) {
      if (Test-BridgeHealth) { $ok = $true; break }
      if ($launch.Process.HasExited) { break }
      Start-Sleep -Milliseconds 400
    }
    if (-not $ok) { $ok = Test-BridgeHealth }
    if (-not $ok) {
      $launchFailures++
      $cool = Get-Backoff $launchFailures
      $detail = if ($launch.Process.HasExited) { try { $launch.Process.Refresh(); "exited code=$($launch.Process.ExitCode)" } catch { 'exited' } } else { 'still running but unhealthy' }
      Write-Wlog "launch PID=$childPid did not become healthy ($detail); backoff ${cool}s"
      if (-not $launch.Process.HasExited -and (Test-BridgeProcess $childPid)) {
        try { Stop-Process -Id $childPid -Force -ErrorAction Stop; Write-Wlog "stopped failed launch PID=$childPid (verified)" } catch {}
      }
      Start-Sleep -Seconds $cool
      continue
    }
    $elapsed = [Math]::Round(((Get-Date) - $launch.Started).TotalSeconds, 1)
    $launchFailures = 0
    $failCount = 0
    $healthy = $true
    $pids = @(Get-ListenerPids)
    $listener = if ($pids.Count -gt 0) { ($pids -join ',') } else { 'unknown' }
    Write-Wlog "bridge healthy after ${elapsed}s; launched PID=$childPid listener PID=$listener; monitoring"
  }
} finally {
  if ($owned -and $mutex) { try { $mutex.ReleaseMutex() } catch {} }
  if ($mutex) { $mutex.Dispose() }
}
