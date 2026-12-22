// A-DECK — Windows media helper: media keys, master volume, SMTC live sources.
// A fixed PowerShell script (encoded once at load) compiles two small in-memory
// helpers: the existing Core Audio/key helper and a WinRT SMTC helper (via
// CodeDom, no shell strings, inputs only through allowlisted env vars).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWorkerClient } from './win-worker.mjs';

export const MEDIA_ACTIONS = ['prev', 'playPause', 'next'];
export const MEDIA_SOURCES = ['firefox', 'spotify', 'vlc'];
export const VLC_HOTKEYS = { prev: 0x50, playPause: 0x20, next: 0x4E };
const SOURCE_LABELS = { firefox: 'FIREFOX · YOUTUBE', spotify: 'SPOTIFY', vlc: 'VLC' };
const THUMB_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const THUMB_MAX_CHARS = 800000;

export const MEDIA_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$script:smtcRun = $null
$script:audioReady = $false

function Initialize-Smtc {
  if ($null -ne $script:smtcRun) { return }
    $code = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Windows.Media.Control;
using Windows.Storage.Streams;

public static class AshuaMediaSmtc
{
    private static string Esc(string s)
    {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append(" ");
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static string MapApp(string aumid)
    {
        if (string.IsNullOrEmpty(aumid)) return null;
        string id = aumid.Trim().ToLowerInvariant();
        if (id == "308046b0af4a39cb" || id.Contains("firefox")) return "firefox";
        if (id.Contains("spotify")) return "spotify";
        if (id.Contains("vlc")) return "vlc";
        return null;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private const uint WM_KEYDOWN = 0x0100;
    private const uint WM_KEYUP = 0x0101;

    private static IntPtr FindVlcWindow()
    {
        Process[] procs;
        try { procs = Process.GetProcessesByName("vlc"); } catch (Exception) { return IntPtr.Zero; }
        IntPtr preferred = IntPtr.Zero;
        IntPtr fallback = IntPtr.Zero;
        int fallbackCount = 0;
        foreach (var p in procs)
        {
            try
            {
                IntPtr h = p.MainWindowHandle;
                if (h == IntPtr.Zero) continue;
                string title = p.MainWindowTitle ?? "";
                if (title.Length == 0) continue;
                if (title.EndsWith(" - VLC media player", StringComparison.OrdinalIgnoreCase))
                {
                    if (preferred == IntPtr.Zero) preferred = h;
                }
                else
                {
                    fallbackCount++;
                    if (fallback == IntPtr.Zero) fallback = h;
                }
            }
            catch (Exception) { }
        }
        if (preferred != IntPtr.Zero) return preferred;
        if (fallbackCount == 1) return fallback;
        return IntPtr.Zero;
    }

    private static bool TryVlcWindowKey(string action)
    {
        int vk;
        if (action == "prev") vk = 0x50;          // 'p'
        else if (action == "playPause") vk = 0x20; // Space
        else if (action == "next") vk = 0x4E;      // 'n'
        else return false;
        IntPtr hwnd = FindVlcWindow();
        if (hwnd == IntPtr.Zero) return false;
        try
        {
            bool down = PostMessage(hwnd, WM_KEYDOWN, new IntPtr(vk), new IntPtr(1));
            bool up = PostMessage(hwnd, WM_KEYUP, new IntPtr(vk), unchecked((IntPtr)(long)0xC0000001L));
            return down && up;
        }
        catch (Exception) { return false; }
    }

    public static string Run(string mode, string target, string action, string thumbsCsv)
    {
        try
        {
            var mgr = GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask().GetAwaiter().GetResult();
            if (mode == "sourceKey")
            {
                string want = (target ?? "").Trim().ToLowerInvariant();
                if (action != "prev" && action != "playPause" && action != "next")
                    return "{\"ok\":false,\"result\":\"UNKNOWN_MEDIA_ACTION\"}";
                foreach (var s in mgr.GetSessions())
                {
                    if (MapApp(s.SourceAppUserModelId) != want) continue;
                    bool sent;
                    if (action == "prev") sent = s.TrySkipPreviousAsync().AsTask().GetAwaiter().GetResult();
                    else if (action == "playPause") sent = s.TryTogglePlayPauseAsync().AsTask().GetAwaiter().GetResult();
                    else sent = s.TrySkipNextAsync().AsTask().GetAwaiter().GetResult();
                    if (sent) return "{\"ok\":true,\"result\":\"SMTC_SENT\"}";
                    if (want != "vlc") return "{\"ok\":false,\"result\":\"SMTC_UNAVAILABLE\"}";
                    // VLC SMTC session exists but did not accept the command: try its window.
                    break;
                }
                if (want == "vlc")
                {
                    if (TryVlcWindowKey(action)) return "{\"ok\":true,\"result\":\"VLC_KEY_SENT\"}";
                    return "{\"ok\":false,\"result\":\"VLC_UNAVAILABLE\"}";
                }
                return "{\"ok\":false,\"result\":\"SMTC_UNAVAILABLE\"}";
            }

            HashSet<string> wantThumbs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string raw in (thumbsCsv ?? "").Split(','))
            {
                string t = raw.Trim().ToLowerInvariant();
                if (t.Length > 0) wantThumbs.Add(t);
            }
            StringBuilder sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"smtc\":[");
            bool first = true;
            foreach (var s in mgr.GetSessions())
            {
                var props = s.TryGetMediaPropertiesAsync().AsTask().GetAwaiter().GetResult();
                string status = "unknown";
                try
                {
                    var info = s.GetPlaybackInfo();
                    if (info != null)
                    {
                        string ps = info.PlaybackStatus.ToString().ToLowerInvariant();
                        if (ps == "playing" || ps == "paused" || ps == "stopped" || ps == "closed") status = ps;
                    }
                }
                catch (Exception) { }
                string app = MapApp(s.SourceAppUserModelId);
                string thumbB64 = "";
                string thumbType = "";
                var thumb = props.Thumbnail;
                if (thumb != null && app != null && wantThumbs.Contains(app))
                {
                    try
                    {
                        using (var stream = thumb.OpenReadAsync().AsTask().GetAwaiter().GetResult())
                        {
                            string ct = (stream.ContentType ?? "").Trim().ToLowerInvariant();
                            if (ct == "image/png" || ct == "image/jpeg" || ct == "image/webp" || ct == "image/gif")
                            {
                                using (var net = stream.AsStreamForRead())
                                using (var ms = new MemoryStream())
                                {
                                    net.CopyTo(ms);
                                    if (ms.Length > 0 && ms.Length <= 600000)
                                    {
                                        thumbType = ct;
                                        thumbB64 = Convert.ToBase64String(ms.ToArray());
                                    }
                                }
                            }
                        }
                    }
                    catch (Exception) { thumbB64 = ""; thumbType = ""; }
                }
                if (!first) sb.Append(",");
                first = false;
                sb.Append("{\"app\":\"");
                sb.Append(Esc(s.SourceAppUserModelId ?? ""));
                sb.Append("\",\"key\":\"");
                sb.Append(Esc(app ?? ""));
                sb.Append("\",\"title\":\"");
                sb.Append(Esc(props.Title ?? ""));
                sb.Append("\",\"artist\":\"");
                sb.Append(Esc(props.Artist ?? ""));
                sb.Append("\",\"album\":\"");
                sb.Append(Esc(props.AlbumTitle ?? ""));
                sb.Append("\",\"status\":\"");
                sb.Append(Esc(status));
                sb.Append("\",\"hasThumb\":");
                sb.Append(thumb != null ? "true" : "false");
                sb.Append(",\"thumbType\":\"");
                sb.Append(Esc(thumbType));
                sb.Append("\",\"thumb\":\"");
                sb.Append(thumbB64);
                sb.Append("\"}");
            }
            sb.Append("],\"vlc\":[");
            first = true;
            try
            {
                foreach (var p in Process.GetProcessesByName("vlc"))
                {
                    string title = "";
                    try { title = p.MainWindowTitle ?? ""; } catch (Exception) { }
                    if (title.Length == 0) continue;
                    if (!first) sb.Append(",");
                    first = false;
                    sb.Append("{\"title\":\"");
                    sb.Append(Esc(title));
                    sb.Append("\"}");
                }
            }
            catch (Exception) { }
            sb.Append("]}");
            return sb.ToString();
        }
        catch (Exception ex)
        {
            return "{\"ok\":false,\"result\":\"SMTC_HELPER_FAILED\"}";
        }
    }
}
'@
    $provider = New-Object Microsoft.CSharp.CSharpCodeProvider
    $cp = New-Object System.CodeDom.Compiler.CompilerParameters
    $cp.GenerateInMemory = $true
    $runtimeDir = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
    $refs = @('System.dll', 'System.Core.dll', (Join-Path $runtimeDir 'System.Runtime.dll'), (Join-Path $runtimeDir 'System.Runtime.WindowsRuntime.dll'), (Join-Path $runtimeDir 'System.Runtime.InteropServices.WindowsRuntime.dll'))
    $winmd = @()
    try {
      $winmd = @(Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\UnionMetadata' -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\d+(\.\d+)+$' } | Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } | Where-Object { Test-Path $_ })
    } catch { }
    if ($winmd.Count -eq 0) { return }
    foreach ($r in ($refs + $winmd[0])) { [void]$cp.ReferencedAssemblies.Add($r) }
    $res = $provider.CompileAssemblyFromSource($cp, $code)
    if ($res.Errors.HasErrors) {
      try { $msgs = @(); foreach ($ce in $res.Errors) { if ($msgs.Count -lt 4) { $msgs += ([string]$ce.ErrorText) } }; [Console]::Error.WriteLine(($msgs -join ' | ')) } catch { }
      return
    }
    $type = $res.CompiledAssembly.GetType('AshuaMediaSmtc')
    if ($null -eq $type) { return }
    $script:smtcRun = $type.GetMethod('Run')
}

function Invoke-Smtc([string]$m, [string]$t, [string]$a, [string]$th) {
  if ($null -eq $script:smtcRun) { return '{"ok":false,"result":"SMTC_UNAVAILABLE"}' }
  try { return [string]$script:smtcRun.Invoke($null, @($m, $t, $a, $th)) } catch { return '{"ok":false,"result":"SMTC_HELPER_FAILED"}' }
}

function Initialize-Audio {
  if ($script:audioReady) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, [MarshalAs(UnmanagedType.Interface)] out IMMDevice endpoint);
    [PreserveSig] int GetDevice(IntPtr id, [MarshalAs(UnmanagedType.Interface)] out IntPtr device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, uint clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(uint access, out IntPtr properties);
    [PreserveSig] int GetId(out IntPtr id);
    [PreserveSig] int GetState(out int state);
}

// IAudioEndpointVolume vtable slots 1-7 (the rest are never called).
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioEndpointVolume
{
    [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid eventContext);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid eventContext);
    [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
}

public static class AshuaWinMedia
{
    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const byte VK_MEDIA_NEXT_TRACK = 0xB0;
    private const byte VK_MEDIA_PREV_TRACK = 0xB1;
    private const byte VK_MEDIA_PLAY_PAUSE = 0xB3;
    private const int CLSCTX_ALL = 23;

    private static void Tap(byte vk)
    {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    private static IAudioEndpointVolume OpenVolume()
    {
        Type enumType = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
        if (enumType == null) throw new InvalidOperationException("AUDIO_COM_FAILED");
        IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);
        IMMDevice device;
        int hr = enumerator.GetDefaultAudioEndpoint(0, 0, out device); // eRender, eConsole
        if (hr != 0 || device == null) throw new InvalidOperationException("AUDIO_ENDPOINT_FAILED");
        object raw;
        Guid iid = typeof(IAudioEndpointVolume).GUID;
        hr = device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out raw);
        if (hr != 0 || raw == null) throw new InvalidOperationException("AUDIO_ACTIVATE_FAILED");
        IAudioEndpointVolume volume = raw as IAudioEndpointVolume;
        if (volume == null) throw new InvalidOperationException("AUDIO_ACTIVATE_FAILED");
        return volume;
    }

    private static string FormatVolume(int volume, string result)
    {
        return "{\"ok\":true,\"volume\":" + volume + ",\"result\":\"" + result + "\"}";
    }

    public static string Run(string mode, string action, string volumeRaw)
    {
        try
        {
            if (mode == "key")
            {
                byte vk;
                if (action == "prev") vk = VK_MEDIA_PREV_TRACK;
                else if (action == "playPause") vk = VK_MEDIA_PLAY_PAUSE;
                else if (action == "next") vk = VK_MEDIA_NEXT_TRACK;
                else return "{\"ok\":false,\"result\":\"UNKNOWN_MEDIA_ACTION\"}";
                Tap(vk);
                return "{\"ok\":true,\"result\":\"MEDIA_KEY_SENT\"}";
            }
            if (mode == "getVolume")
            {
                IAudioEndpointVolume volume = OpenVolume();
                float scalar;
                int hr = volume.GetMasterVolumeLevelScalar(out scalar);
                if (hr != 0) return "{\"ok\":false,\"result\":\"AUDIO_HELPER_FAILED\"}";
                int percent = (int)Math.Round(scalar * 100.0);
                if (percent < 0) percent = 0;
                if (percent > 100) percent = 100;
                return FormatVolume(percent, "VOLUME_READ");
            }
            if (mode == "setVolume")
            {
                int percent;
                if (!Int32.TryParse(volumeRaw, out percent)) return "{\"ok\":false,\"result\":\"AUDIO_HELPER_FAILED\"}";
                if (percent < 0) percent = 0;
                if (percent > 100) percent = 100;
                IAudioEndpointVolume volume = OpenVolume();
                Guid context = Guid.Empty;
                int hr = volume.SetMasterVolumeLevelScalar(percent / 100.0f, ref context);
                if (hr != 0) return "{\"ok\":false,\"result\":\"AUDIO_HELPER_FAILED\"}";
                float scalar;
                hr = volume.GetMasterVolumeLevelScalar(out scalar);
                int now = (hr == 0) ? (int)Math.Round(scalar * 100.0) : percent;
                if (now < 0) now = 0;
                if (now > 100) now = 100;
                return FormatVolume(now, "VOLUME_SET");
            }
            return "{\"ok\":false,\"result\":\"UNKNOWN_MEDIA_MODE\"}";
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.ToString());
            return "{\"ok\":false,\"result\":\"AUDIO_HELPER_FAILED\"}";
        }
    }
}
'@
  $script:audioReady = $true
}

$mediaServe = ($env:ASHUA_MEDIA_SERVE -eq '1') -or ($args -contains '-Serve')
if ($mediaServe) {
  try { Initialize-Smtc } catch { $script:smtcRun = $null; try { [Console]::Error.WriteLine($_.Exception.Message) } catch { } }
  try { Initialize-Audio } catch { $script:audioReady = $false; try { [Console]::Error.WriteLine($_.Exception.Message) } catch { } }
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Length -eq 0) { continue }
    $out = '{"ok":false,"result":"AUDIO_HELPER_FAILED"}'
    try {
      $p = $line.Split([char]9)
      $rmode = ''
      $raction = ''
      $rvolume = ''
      $rtarget = ''
      $rthumbs = ''
      if ($p.Length -gt 0) { $rmode = [string]$p[0] }
      if ($p.Length -gt 1) { $raction = [string]$p[1] }
      if ($p.Length -gt 2) { $rvolume = [string]$p[2] }
      if ($p.Length -gt 3) { $rtarget = [string]$p[3] }
      if ($p.Length -gt 4) { $rthumbs = [string]$p[4] }
      if ($rmode -eq 'sources' -or $rmode -eq 'sourceKey') {
        $out = Invoke-Smtc $rmode $rtarget $raction $rthumbs
      } elseif ($script:audioReady) {
        $out = [string][AshuaWinMedia]::Run($rmode, $raction, $rvolume)
      }
    } catch {
      $out = '{"ok":false,"result":"AUDIO_HELPER_FAILED"}'
    }
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
  }
  exit 0
}

$mode = [string]$env:ASHUA_MEDIA_MODE
$action = [string]$env:ASHUA_MEDIA_ACTION
$volume = [string]$env:ASHUA_MEDIA_VOLUME
$target = [string]$env:ASHUA_MEDIA_TARGET
$thumbs = [string]$env:ASHUA_MEDIA_THUMBS
try {
  if ($mode -eq 'sources' -or $mode -eq 'sourceKey') {
    Initialize-Smtc
    Write-Output (Invoke-Smtc $mode $target $action $thumbs)
  } else {
    Initialize-Audio
    Write-Output ([AshuaWinMedia]::Run($mode, $action, $volume))
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  Write-Output '{"ok":false,"result":"AUDIO_HELPER_FAILED"}'
}
exit 0
`;

export const ENCODED_MEDIA_HELPER = Buffer.from(MEDIA_HELPER_SCRIPT, 'utf16le').toString('base64');

// -EncodedCommand is capped by the Windows command-line limit (32767 chars) and the
// extended helper exceeds it (measured: 38,292 encoded chars), so this fixed script
// is written to a hash-named temp file and run with -File. A pre-existing file is
// never trusted: its content must match the fixed script or it is rewritten.
let helperFile = null;
function helperScriptPath() {
  if (helperFile) return helperFile;
  try {
    const dir = path.join(os.tmpdir(), 'ashua-deck-media');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'media-' + crypto.createHash('sha1').update(MEDIA_HELPER_SCRIPT).digest('hex').slice(0, 12) + '.ps1');
    const expected = '\ufeff' + MEDIA_HELPER_SCRIPT;
    let existing = null;
    try { existing = fs.readFileSync(file, 'utf8'); } catch (e) { existing = null; }
    if (existing !== expected) fs.writeFileSync(file, expected, 'utf8');
    helperFile = file;
  } catch (e) {
    helperFile = null;
  }
  return helperFile;
}

export function normalizeAction(action) {
  return typeof action === 'string' && MEDIA_ACTIONS.indexOf(action) >= 0 ? action : null;
}

export function normalizeSourceId(app) {
  return typeof app === 'string' && MEDIA_SOURCES.indexOf(app) >= 0 ? app : null;
}

export function clampVolume(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

// SMTC SourceAppUserModelId -> app key. Firefox reports its AUMID hash, not a name.
export function mapSmtcApp(appId) {
  if (typeof appId !== 'string' || !appId) return null;
  const id = appId.trim().toLowerCase();
  if (id === '308046b0af4a39cb' || id.indexOf('firefox') >= 0) return 'firefox';
  if (id.indexOf('spotify') >= 0) return 'spotify';
  if (id.indexOf('vlc') >= 0) return 'vlc';
  return null;
}

// VLC main window title is "<file> - VLC media player"; keep only the file name.
export function vlcFileFromTitle(title) {
  if (typeof title !== 'string') return '';
  const file = title.replace(/\s+-\s+VLC media player\s*$/i, '').trim();
  if (!file || /^vlc media player$/i.test(file)) return '';
  return file;
}

// VLC default hotkey virtual-key codes (key-prev=p, key-play-pause=Space, key-next=n).
export function vlcHotkeyForAction(action) {
  const normalized = normalizeAction(action);
  return normalized ? VLC_HOTKEYS[normalized] : null;
}

function safeCode(value) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null;
}

function failed(result, extra) {
  return Object.assign({ ok: false, result: safeCode(result) || 'AUDIO_HELPER_FAILED' }, extra || {});
}

// Accepts the helper's parsed JSON object (or raw JSON text).
export function parseHelperOutput(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { return failed('AUDIO_HELPER_FAILED'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failed('AUDIO_HELPER_FAILED');
  const result = safeCode(value.result);
  if (value.ok === false) return failed(result || value.error);
  if (value.ok !== true || !result) return failed('AUDIO_HELPER_FAILED');
  const parsed = { ok: true, result: result };
  if (value.volume !== undefined) {
    const volume = clampVolume(value.volume);
    if (volume === null || typeof value.volume !== 'number') return failed('AUDIO_HELPER_FAILED');
    parsed.volume = volume;
  }
  return parsed;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 300);
}

function normalizeStatus(value) {
  return value === 'playing' || value === 'paused' ? value : 'unknown';
}

function emptyApp() {
  return { present: false, title: '', artist: '', album: '', file: '', status: 'unknown', thumb: null };
}

function validThumb(thumb, type) {
  if (typeof thumb !== 'string' || !thumb || thumb.length > THUMB_MAX_CHARS) return null;
  const t = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if (THUMB_TYPES.indexOf(t) < 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(thumb)) return null;
  return { type: t, data: thumb };
}

// Parses the SMTC/VLC helper JSON into per-app descriptors. Only allowlisted
// apps and image thumbnails are accepted; closed apps stay present:false.
export function parseSourcesOutput(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { return { ok: false, result: 'SMTC_HELPER_FAILED' }; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, result: 'SMTC_HELPER_FAILED' };
  if (value.ok === false) return { ok: false, result: safeCode(value.result || value.error) || 'SMTC_HELPER_FAILED' };
  if (value.ok !== true || !Array.isArray(value.smtc)) return { ok: false, result: 'SMTC_HELPER_FAILED' };
  const apps = {};
  for (const id of MEDIA_SOURCES) apps[id] = emptyApp();
  for (const row of value.smtc) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const id = normalizeSourceId(row.key) || mapSmtcApp(row.app);
    if (!id) continue;
    const candidate = {
      present: true,
      title: cleanText(row.title),
      artist: cleanText(row.artist),
      album: cleanText(row.album),
      file: '',
      status: normalizeStatus(row.status),
      thumb: validThumb(row.thumb, row.thumbType)
    };
    const cur = apps[id];
    // Prefer a playing session over a paused one for the same app.
    if (!cur.present || (cur.status !== 'playing' && candidate.status === 'playing') || (!cur.title && candidate.title)) {
      apps[id] = candidate;
    }
  }
  const vlcRows = Array.isArray(value.vlc) ? value.vlc : [];
  for (const row of vlcRows) {
    if (!row || typeof row !== 'object') continue;
    const file = vlcFileFromTitle(cleanText(row.title, 400));
    if (!file) continue;
    const vlc = apps.vlc;
    if (!vlc.present) {
      apps.vlc = { present: true, title: file, artist: '', album: '', file: file, status: 'unknown', thumb: null };
    } else if (!vlc.file) {
      vlc.file = file;
      if (!vlc.title) vlc.title = file;
    }
    break;
  }
  if (apps.vlc.present && !apps.vlc.file) apps.vlc.file = apps.vlc.title;
  return { ok: true, apps, result: 'SOURCES_READ' };
}

// Media identity for pop/version tracking: real metadata changes only, not polls.
export function sourceIdentity(id, app) {
  const a = app && typeof app === 'object' ? app : {};
  if (id === 'spotify') return [a.title, a.artist, a.album].map((v) => cleanText(v)).join('\n');
  if (id === 'firefox') return [a.title, a.artist].map((v) => cleanText(v)).join('\n');
  return cleanText(a.file || a.title);
}

// Pure state step: composes the ordered source rows, bumps a version only when an
// app's media identity changes or it newly appears, and owns auto-selection.
export function advanceMediaSources(prev, snapshotApps, now) {
  const base = prev && typeof prev === 'object' ? prev : {};
  const prevApps = base.apps && typeof base.apps === 'object' ? base.apps : {};
  const versions = Object.assign({}, base.versions && typeof base.versions === 'object' ? base.versions : {});
  const lastActive = Object.assign({}, base.lastActive && typeof base.lastActive === 'object' ? base.lastActive : {});
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const nextApps = {};
  let changed = false;
  for (const id of MEDIA_SOURCES) {
    const snap = snapshotApps && snapshotApps[id];
    if (!snap || snap.present !== true) {
      if (prevApps[id]) changed = true;
      continue;
    }
    const before = prevApps[id];
    const identity = sourceIdentity(id, snap);
    let version;
    if (!before || before.identity !== identity) {
      version = (Number(versions[id]) || 0) + 1;
      versions[id] = version;
      lastActive[id] = ts;
      changed = true;
    } else {
      version = before.version;
      if (snap.status === 'playing' && before.status !== 'playing') {
        lastActive[id] = ts;
        changed = true;
      }
      if (normalizeStatus(snap.status) !== before.status) changed = true;
    }
    if (!lastActive[id]) lastActive[id] = ts;
    const row = {
      id: id,
      label: SOURCE_LABELS[id],
      title: cleanText(snap.title),
      artist: cleanText(snap.artist),
      album: cleanText(snap.album),
      file: cleanText(snap.file),
      status: normalizeStatus(snap.status),
      version: version,
      identity: identity
    };
    nextApps[id] = row;
    if (before) {
      for (const key of ['title', 'artist', 'album', 'file', 'status']) {
        if (before[key] !== row[key]) changed = true;
      }
    }
  }
  let selected = base.selected && nextApps[base.selected] ? base.selected : null;
  if (!selected) {
    const present = MEDIA_SOURCES.filter((id) => nextApps[id]);
    if (present.length) {
      const playing = present.filter((id) => nextApps[id].status === 'playing');
      const pool = playing.length ? playing : present;
      pool.sort((a, b) => (Number(lastActive[b]) || 0) - (Number(lastActive[a]) || 0) || MEDIA_SOURCES.indexOf(a) - MEDIA_SOURCES.indexOf(b));
      selected = pool[0];
    }
  }
  if (selected !== (base.selected || null)) changed = true;
  const sources = MEDIA_SOURCES.filter((id) => nextApps[id]).map((id) => {
    const r = nextApps[id];
    return { id: r.id, label: r.label, title: r.title, artist: r.artist, album: r.album, file: r.file, status: r.status, version: r.version };
  });
  const rev = (Number(base.rev) || 0) + (changed ? 1 : 0);
  return { apps: nextApps, versions: versions, lastActive: lastActive, selected: selected, sources: sources, rev: rev, changed: changed };
}

export const MEDIA_HELPER_MODES = ['key', 'getVolume', 'setVolume', 'sources', 'sourceKey'];

// Builds one validated tab-separated worker request line
// (mode, action, volume, target, thumbApps) or null when any field is not
// allowlisted; no CR/LF/tab can ever reach the worker stdin.
export function encodeMediaRequest(mode, config) {
  if (typeof mode !== 'string' || MEDIA_HELPER_MODES.indexOf(mode) < 0) return null;
  const cfg = config && typeof config === 'object' ? config : {};
  let action = '';
  let volume = '';
  let target = '';
  let thumbs = '';
  if (mode === 'key') {
    action = normalizeAction(cfg.action) || '';
    if (!action) return null;
  } else if (mode === 'setVolume') {
    if (typeof cfg.volume !== 'number') return null;
    const clamped = clampVolume(cfg.volume);
    if (clamped === null) return null;
    volume = String(clamped);
  } else if (mode === 'sourceKey') {
    target = normalizeSourceId(cfg.target) || '';
    action = normalizeAction(cfg.action) || '';
    if (!target || !action) return null;
  } else if (mode === 'sources') {
    let raw = [];
    if (typeof cfg.thumbApps === 'string') raw = cfg.thumbApps === '' ? [] : cfg.thumbApps.split(',');
    else if (Array.isArray(cfg.thumbApps)) raw = cfg.thumbApps;
    const list = [];
    for (const item of raw) {
      const id = normalizeSourceId(typeof item === 'string' ? item.trim() : item);
      if (!id) return null;
      if (list.indexOf(id) < 0) list.push(id);
    }
    thumbs = list.join(',');
  }
  const fields = [mode, action, volume, target, thumbs];
  for (const field of fields) {
    if (/[\r\n\t]/.test(field)) return null;
  }
  return fields.join('\t');
}

const mediaWorker = createWorkerClient({
  scriptPath: helperScriptPath,
  args: (scriptPath) => ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Serve'],
  env: () => Object.assign({}, process.env, { ASHUA_MEDIA_SERVE: '1' })
});

export function mediaWorkerStats() {
  return mediaWorker.stats();
}

export function stopMediaWorker() {
  mediaWorker.stop();
}

function runPowerShell(mode, config, timeoutMs) {
  const line = encodeMediaRequest(mode, config);
  if (line) {
    return mediaWorker.request(line, timeoutMs).then((res) => {
      if (res) return res;
      return runOneShotPowerShell(mode, config, timeoutMs);
    });
  }
  return runOneShotPowerShell(mode, config, timeoutMs);
}

function runOneShotPowerShell(mode, config, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    let child;
    function finish(value) {
      if (settled) return;
      settled = true;
      resolve(value);
    }
    try {
      const scriptPath = helperScriptPath();
      if (!scriptPath) { finish({ ok: false, result: 'AUDIO_HELPER_FAILED' }); return; }
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: Object.assign({}, process.env, {
          ASHUA_MEDIA_MODE: mode,
          ASHUA_MEDIA_ACTION: config.action || '',
          ASHUA_MEDIA_VOLUME: typeof config.volume === 'number' ? String(config.volume) : '',
          ASHUA_MEDIA_TARGET: typeof config.target === 'string' ? config.target : '',
          ASHUA_MEDIA_THUMBS: typeof config.thumbApps === 'string' ? config.thumbApps : ''
        })
      });
    } catch (e) {
      finish({ ok: false, result: 'AUDIO_HELPER_FAILED' });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) {}
      finish({ ok: false, result: 'AUDIO_HELPER_FAILED' });
    }, timeoutMs || 12000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-4 * 1024 * 1024);
    });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, result: 'AUDIO_HELPER_FAILED' }); });
    child.on('close', () => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { finish(parsed); return; }
        } catch (e) {}
      }
      finish({ ok: false, result: 'AUDIO_HELPER_FAILED' });
    });
  });
}

export function createMedia(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 12000;
  const runner = typeof opts.runPs === 'function'
    ? opts.runPs
    : (mode, config) => runPowerShell(mode, config, timeoutMs);

  async function invoke(mode, config) {
    try {
      return parseHelperOutput(await runner(mode, Object.assign({ timeoutMs }, config)));
    } catch (e) {
      return failed('AUDIO_HELPER_FAILED');
    }
  }

  async function send(action) {
    const normalized = normalizeAction(action);
    if (!normalized) {
      return { ok: false, action: typeof action === 'string' ? action.slice(0, 40) : '', result: 'UNKNOWN_MEDIA_ACTION' };
    }
    const parsed = await invoke('key', { action: normalized });
    if (parsed.ok && parsed.result === 'MEDIA_KEY_SENT') {
      return { ok: true, action: normalized, result: 'MEDIA_KEY_SENT' };
    }
    return { ok: false, action: normalized, result: parsed.ok ? 'AUDIO_HELPER_FAILED' : parsed.result };
  }

  async function getVolume() {
    const parsed = await invoke('getVolume', {});
    if (parsed.ok && parsed.result === 'VOLUME_READ' && typeof parsed.volume === 'number') {
      return { ok: true, volume: parsed.volume, result: 'VOLUME_READ' };
    }
    return { ok: false, volume: null, result: parsed.ok ? 'AUDIO_HELPER_FAILED' : parsed.result };
  }

  async function setVolume(value) {
    const clamped = clampVolume(value);
    if (clamped === null) return { ok: false, volume: null, result: 'INVALID_VOLUME' };
    const parsed = await invoke('setVolume', { volume: clamped });
    if (parsed.ok && parsed.result === 'VOLUME_SET' && typeof parsed.volume === 'number') {
      return { ok: true, volume: parsed.volume, result: 'VOLUME_SET' };
    }
    return { ok: false, volume: null, result: parsed.ok ? 'AUDIO_HELPER_FAILED' : parsed.result };
  }

  async function listSources(options = {}) {
    const requested = options && Array.isArray(options.thumbApps) ? options.thumbApps : [];
    const thumbs = [];
    for (const app of requested) {
      const id = normalizeSourceId(app);
      if (id && thumbs.indexOf(id) < 0) thumbs.push(id);
    }
    let raw;
    try {
      raw = await runner('sources', { timeoutMs, action: '', target: '', thumbApps: thumbs.join(',') });
    } catch (e) {
      return { ok: false, result: 'SMTC_HELPER_FAILED' };
    }
    return parseSourcesOutput(raw);
  }

  async function sendTo(app, action) {
    const target = normalizeSourceId(app);
    if (!target) {
      return { ok: false, app: typeof app === 'string' ? app.slice(0, 40) : '', action: typeof action === 'string' ? action.slice(0, 40) : '', result: 'UNKNOWN_MEDIA_SOURCE' };
    }
    const normalized = normalizeAction(action);
    if (!normalized) {
      return { ok: false, app: target, action: typeof action === 'string' ? action.slice(0, 40) : '', result: 'UNKNOWN_MEDIA_ACTION' };
    }
    const parsed = await invoke('sourceKey', { target: target, action: normalized });
    if (parsed.ok && (parsed.result === 'SMTC_SENT' || (target === 'vlc' && parsed.result === 'VLC_KEY_SENT'))) {
      return { ok: true, app: target, action: normalized, result: parsed.result };
    }
    return { ok: false, app: target, action: normalized, result: parsed.ok ? 'SMTC_UNAVAILABLE' : parsed.result };
  }

  return { send, getVolume, setVolume, listSources, sendTo };
}
