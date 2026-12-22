// A-DECK — Windows per-app audio mute helper.
// A fixed PowerShell script (encoded once at load) reads/sets Core Audio sessions
// whose owning process name is in the validated target list. No shell strings.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWorkerClient } from './win-worker.mjs';

const DEFAULT_TARGETS = ['firefox'];
export const MEDIA_VOLUME_TARGETS = ['firefox', 'spotify', 'vlc'];
const TARGET_RE = /^[a-z0-9][a-z0-9 ._-]{0,79}$/i;

export const AUDIO_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$script:audioReady = $false
function Initialize-Audio {
  if ($script:audioReady) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, [MarshalAs(UnmanagedType.Interface)] out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, [MarshalAs(UnmanagedType.Interface)] out IMMDevice endpoint);
    [PreserveSig] int GetDevice(IntPtr id, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(uint index, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, uint clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(uint access, out IntPtr properties);
    [PreserveSig] int GetId(out IntPtr id);
    [PreserveSig] int GetState(out int state);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionManager2
{
    [PreserveSig] int GetAudioSessionControl(IntPtr audioSessionGuid, uint streamFlags, out IntPtr sessionControl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr audioSessionGuid, uint crossProcessSession, out IntPtr audioVolume);
    [PreserveSig] int GetSessionEnumerator([MarshalAs(UnmanagedType.Interface)] out IAudioSessionEnumerator sessionEnum);
    [PreserveSig] int RegisterSessionNotification(IntPtr notification);
    [PreserveSig] int UnregisterSessionNotification(IntPtr notification);
    [PreserveSig] int RegisterDuckNotification(IntPtr sessionId, IntPtr duckNotification);
    [PreserveSig] int UnregisterDuckNotification(IntPtr duckNotification);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionEnumerator
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl session);
}

[ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionControl
{
    [PreserveSig] int GetState(out int state);
}

// IAudioSessionControl2 flattened vtable: the nine IAudioSessionControl slots, then Control2.
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioSessionControl2
{
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(IntPtr value, IntPtr eventContext);
    [PreserveSig] int GetIconPath(out IntPtr path);
    [PreserveSig] int SetIconPath(IntPtr value, IntPtr eventContext);
    [PreserveSig] int GetGroupingParam(out Guid groupingParam);
    [PreserveSig] int SetGroupingParam(IntPtr groupingParam, IntPtr eventContext);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr notifications);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notifications);
    [PreserveSig] int GetSessionIdentifier(out IntPtr id);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
    [PreserveSig] int GetProcessId(out uint processId);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
}

[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISimpleAudioVolume
{
    [PreserveSig] int SetMasterVolume(float level, ref Guid eventContext);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

internal sealed class AudioComException : Exception
{
    public readonly string Code;
    public AudioComException(string code) { Code = code; }
}

public static class AshuaWinAudio
{
    private sealed class MatchedSession
    {
        public ISimpleAudioVolume Volume;
        public bool Muted;
        public string ProcessName;
        public int VolumePercent;
    }

    private static string NormalizeName(string name)
    {
        if (name == null) return "";
        string n = name.Trim();
        if (n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) n = n.Substring(0, n.Length - 4);
        return n;
    }

    private static List<MatchedSession> Collect(string targetsCsv)
    {
        HashSet<string> targets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string raw in (targetsCsv ?? "").Split(','))
        {
            string name = NormalizeName(raw);
            if (name.Length > 0) targets.Add(name);
        }
        List<MatchedSession> matched = new List<MatchedSession>();
        if (targets.Count == 0) return matched;

        Type enumType = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
        if (enumType == null) throw new AudioComException("AUDIO_COM_FAILED");
        IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);
        IMMDeviceCollection devices;
        int hr = enumerator.EnumAudioEndpoints(0, 1, out devices);
        if (hr != 0 || devices == null) throw new AudioComException("AUDIO_ENUM_FAILED");
        int deviceCount;
        hr = devices.GetCount(out deviceCount);
        if (hr != 0) throw new AudioComException("AUDIO_ENUM_FAILED");

        for (int d = 0; d < deviceCount; d++)
        {
            IMMDevice device;
            hr = devices.Item((uint)d, out device);
            if (hr != 0 || device == null) throw new AudioComException("AUDIO_ENUM_FAILED");
            object rawManager;
            Guid managerIid = typeof(IAudioSessionManager2).GUID;
            hr = device.Activate(ref managerIid, 23, IntPtr.Zero, out rawManager);
            if (hr != 0 || rawManager == null) throw new AudioComException("AUDIO_ACTIVATE_FAILED");
            IAudioSessionManager2 manager = rawManager as IAudioSessionManager2;
            if (manager == null) throw new AudioComException("AUDIO_ACTIVATE_FAILED");

            IAudioSessionEnumerator sessions;
            hr = manager.GetSessionEnumerator(out sessions);
            if (hr != 0 || sessions == null) throw new AudioComException("AUDIO_ENUM_SESSIONS_FAILED");
            int sessionCount;
            hr = sessions.GetCount(out sessionCount);
            if (hr != 0) throw new AudioComException("AUDIO_ENUM_SESSIONS_FAILED");

            for (int s = 0; s < sessionCount; s++)
            {
                IAudioSessionControl control;
                hr = sessions.GetSession(s, out control);
                if (hr != 0 || control == null) throw new AudioComException("AUDIO_GET_SESSION_FAILED");
                IAudioSessionControl2 control2 = control as IAudioSessionControl2;
                if (control2 == null) continue;
                int state;
                hr = control2.GetState(out state);
                if (hr != 0 || state == 2) continue; // 2 = AudioSessionStateExpired
                uint pid;
                hr = control2.GetProcessId(out pid);
                if (hr != 0 || pid == 0) continue;
                string processName;
                try { processName = Process.GetProcessById((int)pid).ProcessName; }
                catch (Exception) { continue; }
                if (!targets.Contains(processName)) continue;
                ISimpleAudioVolume volume = control as ISimpleAudioVolume;
                if (volume == null) continue;
                bool muted;
                hr = volume.GetMute(out muted);
                if (hr != 0) throw new AudioComException("AUDIO_GET_MUTE_FAILED");
                float level;
                hr = volume.GetMasterVolume(out level);
                if (hr != 0) throw new AudioComException("AUDIO_GET_VOLUME_FAILED");
                int percent = (int)Math.Round(level * 100.0);
                if (percent < 0) percent = 0;
                if (percent > 100) percent = 100;
                MatchedSession entry = new MatchedSession();
                entry.Volume = volume;
                entry.Muted = muted;
                entry.ProcessName = processName.ToLowerInvariant();
                entry.VolumePercent = percent;
                matched.Add(entry);
            }
        }
        return matched;
    }

    private static string FormatSessions(List<MatchedSession> sessions)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"sessions\":[");
        for (int i = 0; i < sessions.Count; i++)
        {
            if (i > 0) sb.Append(",");
            sb.Append("{\"muted\":");
            sb.Append(sessions[i].Muted ? "true" : "false");
            sb.Append(",\"process\":\"");
            sb.Append(sessions[i].ProcessName);
            sb.Append("\",\"volume\":");
            sb.Append(sessions[i].VolumePercent);
            sb.Append("}");
        }
        sb.Append("]}");
        return sb.ToString();
    }

    public static string Run(string mode, string targetsCsv, string muteRaw, string targetRaw, string volumeRaw)
    {
        try
        {
            if (mode == "status") return FormatSessions(Collect(targetsCsv));
            if (mode == "volumes") return FormatSessions(Collect(targetsCsv));
            if (mode == "setVolume")
            {
                string target = NormalizeName(targetRaw).ToLowerInvariant();
                if (target.Length == 0) return "{\"ok\":false,\"error\":\"INVALID_VOLUME\"}";
                int percent;
                if (!Int32.TryParse(volumeRaw, out percent)) return "{\"ok\":false,\"error\":\"INVALID_VOLUME\"}";
                if (percent < 0) percent = 0;
                if (percent > 100) percent = 100;
                List<MatchedSession> current = Collect(targetsCsv);
                int failed = 0;
                for (int i = 0; i < current.Count; i++)
                {
                    if (!string.Equals(current[i].ProcessName, target, StringComparison.OrdinalIgnoreCase)) continue;
                    Guid context = Guid.Empty;
                    int hr = current[i].Volume.SetMasterVolume(percent / 100.0f, ref context);
                    if (hr != 0) failed++;
                }
                if (failed != 0) return "{\"ok\":false,\"error\":\"AUDIO_SET_VOLUME_FAILED\"}";
                return FormatSessions(Collect(targetsCsv)); // fresh COM enumeration after the write
            }
            if (mode == "set")
            {
                bool desired = (muteRaw == "1" || string.Equals(muteRaw, "true", StringComparison.OrdinalIgnoreCase));
                List<MatchedSession> current = Collect(targetsCsv);
                if (current.Count == 0) return FormatSessions(current);
                int failed = 0;
                for (int i = 0; i < current.Count; i++)
                {
                    Guid context = Guid.Empty;
                    int hr = current[i].Volume.SetMute(desired, ref context);
                    if (hr != 0) failed++;
                }
                if (failed != 0) return "{\"ok\":false,\"error\":\"AUDIO_SET_MUTE_FAILED\"}";
                return FormatSessions(Collect(targetsCsv)); // fresh COM enumeration after the write
            }
            return "{\"ok\":false,\"error\":\"AUDIO_BAD_MODE\"}";
        }
        catch (AudioComException ex)
        {
            return "{\"ok\":false,\"error\":\"" + ex.Code + "\"}";
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.ToString());
            return "{\"ok\":false,\"error\":\"AUDIO_HELPER_FAILED\"}";
        }
    }
}
'@
  $script:audioReady = $true
}

$audioServe = ($env:ASHUA_AUDIO_SERVE -eq '1') -or ($args -contains '-Serve')
if ($audioServe) {
  try { Initialize-Audio } catch { $script:audioReady = $false; try { [Console]::Error.WriteLine($_.Exception.Message) } catch { } }
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Length -eq 0) { continue }
    $out = '{"ok":false,"error":"AUDIO_HELPER_FAILED"}'
    try {
      $p = $line.Split([char]9)
      $rmode = ''
      $rtargets = ''
      $rmute = '0'
      $rtarget = ''
      $rvolume = ''
      if ($p.Length -gt 0) { $rmode = [string]$p[0] }
      if ($p.Length -gt 1) { $rtargets = [string]$p[1] }
      if ($p.Length -gt 2) { $rmute = [string]$p[2] }
      if ($p.Length -gt 3) { $rtarget = [string]$p[3] }
      if ($p.Length -gt 4) { $rvolume = [string]$p[4] }
      if ($script:audioReady) { $out = [string][AshuaWinAudio]::Run($rmode, $rtargets, $rmute, $rtarget, $rvolume) }
    } catch {
      $out = '{"ok":false,"error":"AUDIO_HELPER_FAILED"}'
    }
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
  }
  exit 0
}

$mode = [string]$env:ASHUA_AUDIO_MODE
$targets = [string]$env:ASHUA_AUDIO_TARGETS
$mute = [string]$env:ASHUA_AUDIO_MUTE
$target = [string]$env:ASHUA_AUDIO_TARGET
$volume = [string]$env:ASHUA_AUDIO_VOLUME
try {
  Initialize-Audio
  Write-Output ([AshuaWinAudio]::Run($mode, $targets, $mute, $target, $volume))
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  Write-Output '{"ok":false,"error":"AUDIO_HELPER_FAILED"}'
}
exit 0
`;

export const ENCODED_AUDIO_HELPER = Buffer.from(AUDIO_HELPER_SCRIPT, 'utf16le').toString('base64');

// -EncodedCommand is capped by the Windows command-line limit (32767 chars) and the
// extended helper exceeds it (measured: 34,648 encoded chars), so this fixed script
// is written to a hash-named temp file and run with -File. A pre-existing file is
// never trusted: its content must match the fixed script or it is rewritten.
let helperFile = null;
function helperScriptPath() {
  if (helperFile) return helperFile;
  try {
    const dir = path.join(os.tmpdir(), 'ashua-deck-media');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'audio-' + crypto.createHash('sha1').update(AUDIO_HELPER_SCRIPT).digest('hex').slice(0, 12) + '.ps1');
    const expected = '\ufeff' + AUDIO_HELPER_SCRIPT;
    let existing = null;
    try { existing = fs.readFileSync(file, 'utf8'); } catch (e) { existing = null; }
    if (existing !== expected) fs.writeFileSync(file, expected, 'utf8');
    helperFile = file;
  } catch (e) {
    helperFile = null;
  }
  return helperFile;
}

function failed(error, session = false) {
  return { ok: false, muted: null, session, error };
}

function safeError(value, fallback = 'AUDIO_HELPER_FAILED') {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : fallback;
}

// Accepts the helper's parsed JSON object (or raw JSON text) and folds session rows.
export function parseHelperOutput(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { return failed('AUDIO_BAD_OUTPUT'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failed('AUDIO_BAD_OUTPUT');
  if (value.ok === false) {
    const rows = Array.isArray(value.sessions) && value.sessions.length > 0
      && value.sessions.every((s) => s && typeof s === 'object' && typeof s.muted === 'boolean');
    return failed(safeError(value.error), rows);
  }
  if (value.ok !== true || !Array.isArray(value.sessions)) return failed('AUDIO_BAD_OUTPUT');
  if (!value.sessions.every((s) => s && typeof s === 'object' && typeof s.muted === 'boolean')) {
    return failed('AUDIO_BAD_OUTPUT');
  }
  if (value.sessions.length === 0) return { ok: true, muted: null, session: false };
  return { ok: true, muted: value.sessions.every((s) => s.muted === true), session: true };
}

// All matching sessions muted -> unmute; otherwise (including mixed) -> mute all.
export function nextMuteState(currentMuted) {
  return currentMuted !== true;
}

export function normalizeTargets(processes) {
  const list = Array.isArray(processes) ? processes : DEFAULT_TARGETS;
  const targets = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const name = item.trim().replace(/\.exe$/i, '').toLowerCase();
    if (!TARGET_RE.test(name)) continue;
    if (!targets.includes(name)) targets.push(name);
  }
  return targets.length ? targets : DEFAULT_TARGETS.slice();
}

function emptyVolumes() {
  const volumes = {};
  for (const name of MEDIA_VOLUME_TARGETS) volumes[name] = null;
  return volumes;
}

function failedVolumes(error) {
  return { ok: false, volumes: emptyVolumes(), sessions: [], error };
}

// Accepts the helper's parsed JSON object (or raw JSON text) for the
// volumes/setVolume modes: rows carry process + volume (0..100) per session.
export function parseVolumeOutput(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { return failedVolumes('AUDIO_BAD_OUTPUT'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failedVolumes('AUDIO_BAD_OUTPUT');
  if (value.ok === false) return failedVolumes(safeError(value.error));
  if (value.ok !== true || !Array.isArray(value.sessions)) return failedVolumes('AUDIO_BAD_OUTPUT');
  const volumes = emptyVolumes();
  const sessions = [];
  for (const row of value.sessions) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return failedVolumes('AUDIO_BAD_OUTPUT');
    const process = typeof row.process === 'string' ? row.process.trim().replace(/\.exe$/i, '').toLowerCase() : '';
    if (!TARGET_RE.test(process)) return failedVolumes('AUDIO_BAD_OUTPUT');
    if (typeof row.muted !== 'boolean') return failedVolumes('AUDIO_BAD_OUTPUT');
    if (typeof row.volume !== 'number' || !Number.isFinite(row.volume)) return failedVolumes('AUDIO_BAD_OUTPUT');
    const volume = Math.max(0, Math.min(100, Math.round(row.volume)));
    sessions.push({ process, muted: row.muted, volume });
    if (MEDIA_VOLUME_TARGETS.includes(process) && volumes[process] === null) volumes[process] = volume;
  }
  return { ok: true, volumes, sessions };
}

export function clampAppVolume(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeSingleTarget(name) {
  if (typeof name !== 'string') return null;
  const target = name.trim().replace(/\.exe$/i, '').toLowerCase();
  return TARGET_RE.test(target) ? target : null;
}

export const AUDIO_HELPER_MODES = ['status', 'set', 'volumes', 'setVolume'];

// Builds one validated tab-separated worker request line
// (mode, targets, mute, target, volume) or null when any field is not allowlisted.
export function encodeAudioRequest(mode, config) {
  if (typeof mode !== 'string' || AUDIO_HELPER_MODES.indexOf(mode) < 0) return null;
  const cfg = config && typeof config === 'object' ? config : {};
  const rawTargets = Array.isArray(cfg.targets) ? cfg.targets : [];
  const targets = [];
  for (const item of rawTargets) {
    const name = normalizeSingleTarget(item);
    if (!name) return null;
    if (targets.indexOf(name) < 0) targets.push(name);
  }
  if (!targets.length) return null;
  let mute = '0';
  let target = '';
  let volume = '';
  if (mode === 'set') mute = cfg.muted === true ? '1' : '0';
  if (mode === 'setVolume') {
    target = normalizeSingleTarget(cfg.target) || '';
    if (!target || MEDIA_VOLUME_TARGETS.indexOf(target) < 0) return null;
    const clamped = clampAppVolume(cfg.volume);
    if (clamped === null) return null;
    volume = String(clamped);
  }
  const fields = [mode, targets.join(','), mute, target, volume];
  for (const field of fields) {
    if (/[\r\n\t]/.test(field)) return null;
  }
  return fields.join('\t');
}

const audioWorker = createWorkerClient({
  scriptPath: helperScriptPath,
  args: (scriptPath) => ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Serve'],
  env: () => Object.assign({}, process.env, { ASHUA_AUDIO_SERVE: '1' })
});

export function audioWorkerStats() {
  return audioWorker.stats();
}

export function stopAudioWorker() {
  audioWorker.stop();
}

function runPowerShell(mode, config, timeoutMs) {
  const line = encodeAudioRequest(mode, config);
  if (line) {
    return audioWorker.request(line, timeoutMs).then((res) => {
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
      if (!scriptPath) { finish({ ok: false, error: 'AUDIO_SPAWN_FAILED' }); return; }
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: Object.assign({}, process.env, {
          ASHUA_AUDIO_MODE: mode,
          ASHUA_AUDIO_TARGETS: (config.targets || []).join(','),
          ASHUA_AUDIO_MUTE: config.muted === true ? '1' : '0',
          ASHUA_AUDIO_TARGET: typeof config.target === 'string' ? config.target : '',
          ASHUA_AUDIO_VOLUME: typeof config.volume === 'number' ? String(config.volume) : ''
        })
      });
    } catch (e) {
      finish({ ok: false, error: 'AUDIO_SPAWN_FAILED' });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) {}
      finish({ ok: false, error: 'AUDIO_TIMEOUT' });
    }, timeoutMs || 12000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 65536) stdout = stdout.slice(-65536);
    });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, error: 'AUDIO_SPAWN_FAILED' }); });
    child.on('close', () => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { finish(parsed); return; }
        } catch (e) {}
      }
      finish({ ok: false, error: 'AUDIO_BAD_OUTPUT' });
    });
  });
}

export function createAudioMute(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const requested = Array.isArray(opts.targets) ? opts.targets : opts.processes;
  const targets = normalizeTargets(requested);
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 12000;
  const runner = typeof opts.runPs === 'function'
    ? opts.runPs
    : (mode, config) => runPowerShell(mode, config, timeoutMs);

  async function invoke(mode, extra = {}) {
    try {
      const raw = await runner(mode, Object.assign({ targets: targets.slice(), timeoutMs }, extra));
      if (mode === 'volumes' || mode === 'setVolume') return parseVolumeOutput(raw);
      return parseHelperOutput(raw);
    } catch (e) {
      if (mode === 'volumes' || mode === 'setVolume') return failedVolumes('AUDIO_HELPER_FAILED');
      return failed('AUDIO_HELPER_FAILED');
    }
  }

  async function status() {
    return invoke('status');
  }

  async function toggle() {
    const before = await invoke('status');
    if (!before.ok) return { ok: false, muted: before.muted, session: before.session, result: 'AUDIO_HELPER_FAILED' };
    if (!before.session) return { ok: false, muted: null, session: false, result: 'NO_AUDIO_SESSION' };
    const target = nextMuteState(before.muted);
    const after = await invoke('set', { muted: target });
    if (!after.ok || !after.session) {
      return { ok: false, muted: after.ok ? null : after.muted, session: after.ok ? false : after.session, result: 'AUDIO_HELPER_FAILED' };
    }
    return { ok: true, muted: after.muted, session: true, result: after.muted ? 'MUTED' : 'UNMUTED' };
  }

  async function volumes() {
    return invoke('volumes');
  }

  async function setVolume(name, value) {
    const target = normalizeSingleTarget(name);
    const volume = clampAppVolume(value);
    if (!target || !MEDIA_VOLUME_TARGETS.includes(target) || !targets.includes(target)) {
      return { ok: false, target: target || '', volume: null, volumes: emptyVolumes(), result: 'UNKNOWN_AUDIO_TARGET' };
    }
    if (volume === null) {
      return { ok: false, target, volume: null, volumes: emptyVolumes(), result: 'INVALID_VOLUME' };
    }
    const after = await invoke('setVolume', { target, volume });
    if (!after.ok) {
      return { ok: false, target, volume: null, volumes: after.volumes, result: safeError(after.error) };
    }
    const now = after.volumes[target];
    if (typeof now !== 'number') {
      return { ok: false, target, volume: null, volumes: after.volumes, result: 'NO_AUDIO_SESSION' };
    }
    return { ok: true, target, volume: now, volumes: after.volumes, result: 'VOLUME_SET' };
  }

  return { status, toggle, volumes, setVolume };
}
