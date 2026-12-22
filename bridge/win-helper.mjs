// Windows PowerShell helper for A-DECK Control.
// Passed to powershell.exe as an encoded command; inputs arrive only via allowlisted env vars.
export const WINDOWS_HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
$Mode = [string]$env:ASHUA_CTL_MODE
$ConfigPath = [string]$env:ASHUA_CTL_CONFIG
$AppId = [string]$env:ASHUA_CTL_APP
$Act = [string]$env:ASHUA_CTL_ACT
Write-Output 'ASHUA_CTL_BEGIN'

function Write-Json($obj) {
  Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class AshuaWinCtl {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

try {
  $cfg = Get-Content -LiteralPath $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json
} catch {
  Write-Json @{ ok = $false; result = 'CONFIG_READ_FAILED' }
  exit 0
}
if (-not $cfg.control -or -not $cfg.control.apps) {
  Write-Json @{ ok = $false; result = 'CONTROL_NOT_CONFIGURED' }
  exit 0
}
$apps = $cfg.control.apps

function Get-AppWindowHandles($app) {
  $handles = @()
  foreach ($pn in @($app.processes)) {
    if (-not $pn) { continue }
    try {
      foreach ($p in @(Get-Process -Name $pn -ErrorAction SilentlyContinue)) {
        if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $handles += $p.MainWindowHandle }
      }
    } catch {}
  }
  return $handles
}

try {
  if ($Mode -eq 'status') {
    $out = @()
    foreach ($prop in $apps.PSObject.Properties) {
      $handles = @(Get-AppWindowHandles $prop.Value)
      $out += @{ id = $prop.Name; open = ($handles.Count -gt 0); windows = $handles.Count }
    }
    Write-Json @{ ok = $true; apps = $out }
    exit 0
  }

  if ($Mode -eq 'dispatch') {
    if (-not $AppId -or -not ($apps.PSObject.Properties.Name -contains $AppId)) {
      Write-Json @{ ok = $false; result = 'UNKNOWN_APP' }
      exit 0
    }
    $app = $apps.$AppId
    $handles = @(Get-AppWindowHandles $app)
    $first = $null
    if ($handles.Count -gt 0) { $first = $handles[0] }

    if ($Act -eq 'open') {
      if ($first) {
        [AshuaWinCtl]::ShowWindowAsync($first, 9) | Out-Null
        [AshuaWinCtl]::SetForegroundWindow($first) | Out-Null
        Write-Json @{ ok = $true; result = 'WINDOW RAISED' }
        exit 0
      }
      Write-Json @{ ok = $false; result = 'APP_NOT_OPEN' }
      exit 0
    }

    if ($Act -eq 'toggle') {
      if (-not $first) {
        Write-Json @{ ok = $false; result = 'APP_NOT_OPEN' }
        exit 0
      }
      if ([AshuaWinCtl]::IsIconic($first)) {
        [AshuaWinCtl]::ShowWindowAsync($first, 9) | Out-Null
        [AshuaWinCtl]::SetForegroundWindow($first) | Out-Null
        Write-Json @{ ok = $true; result = 'WINDOW SHOWN' }
      } else {
        [AshuaWinCtl]::ShowWindowAsync($first, 6) | Out-Null
        Write-Json @{ ok = $true; result = 'WINDOW HIDDEN' }
      }
      exit 0
    }

    if ($Act -eq 'quit') {
      if (-not $first) {
        Write-Json @{ ok = $false; result = 'APP_NOT_OPEN' }
        exit 0
      }
      $asked = $false
      foreach ($pn in @($app.processes)) {
        if (-not $pn) { continue }
        try {
          foreach ($p in @(Get-Process -Name $pn -ErrorAction SilentlyContinue)) {
            if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
              try { if ($p.CloseMainWindow()) { $asked = $true } } catch {}
            }
          }
        } catch {}
      }
      if ($asked) { Write-Json @{ ok = $true; result = 'CLOSE REQUESTED' } }
      else { Write-Json @{ ok = $false; result = 'CLOSE_REQUEST_FAILED' } }
      exit 0
    }

    Write-Json @{ ok = $false; result = 'ACTION_NOT_WIRED' }
    exit 0
  }
} catch {
  Write-Json @{ ok = $false; result = 'CONTROL_ERROR' }
  exit 0
}
`;
