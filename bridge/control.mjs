// A-DECK — allowlisted Control bridge.
// Node validates app id + action, then calls a fixed PowerShell helper via -EncodedCommand.
// Inputs reach PowerShell only as env vars from the allowlist. No shell, no free-form commands.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WINDOWS_HELPER_SCRIPT } from './win-helper.mjs';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ENCODED_HELPER = Buffer.from(WINDOWS_HELPER_SCRIPT, 'utf16le').toString('base64');

export const SUPPORTED_ACTIONS = ['open', 'toggle', 'quit'];

export function parseControlConfig(control) {
  const apps = {};
  if (!control || typeof control !== 'object' || !control.apps || typeof control.apps !== 'object') {
    return { enabled: false, apps };
  }
  for (const id of Object.keys(control.apps)) {
    if (!ID_RE.test(id)) continue;
    const raw = control.apps[id];
    if (!raw || typeof raw !== 'object') continue;
    const processes = Array.isArray(raw.processes)
      ? raw.processes.filter((p) => typeof p === 'string' && p.trim() && p.length <= 80).map((p) => p.trim())
      : [];
    const launch = typeof raw.launch === 'string' && raw.launch.trim().length <= 260 ? raw.launch.trim() : '';
    const args = Array.isArray(raw.args) ? raw.args.filter((a) => typeof a === 'string' && a.length <= 200).slice(0, 6) : [];
    if (!processes.length || !launch) continue;
    apps[id] = { processes, launch, args };
  }
  return { enabled: Object.keys(apps).length > 0, apps };
}

function runPowerShell(mode, appId, act, configPath, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    function finish(result) {
      if (settled) return;
      settled = true;
      resolve(result);
    }
    try {
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED_HELPER], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, {
          ASHUA_CTL_MODE: mode,
          ASHUA_CTL_APP: appId || '',
          ASHUA_CTL_ACT: act || '',
          ASHUA_CTL_CONFIG: configPath
        })
      });
    } catch (e) {
      finish({ ok: false, result: 'SPAWN_FAILED' });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) {}
      finish({ ok: false, result: 'TIMEOUT' });
    }, timeoutMs || 12000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); if (stdout.length > 65536) stdout = stdout.slice(-65536); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); if (stderr.length > 4096) stderr = stderr.slice(-4096); });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, result: 'SPAWN_FAILED' }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === 'object') { finish(parsed); return; }
        } catch (e) {}
      }
      finish({ ok: false, result: 'BAD_HELPER_OUTPUT', detail: 'code=' + code + ' out=' + stdout.slice(0, 240) + ' err=' + stderr.slice(0, 240) });
    });
  });
}

export function createControl(options) {
  const configPath = String(options.configPath || '');
  const parsed = parseControlConfig(options.control);
  const allow = parsed.apps;
  const runner = typeof options.runPs === 'function'
    ? options.runPs
    : (mode, appId, act) => runPowerShell(mode, appId, act, configPath, options.timeoutMs || 12000);
  const launcher = typeof options.launchApp === 'function' ? options.launchApp : launchAllowed;
  const spawnApp = typeof options.spawnApp === 'function' ? options.spawnApp : spawn;

  function launchAllowed(appId) {
    const app = allow[appId];
    if (!app) return Promise.resolve({ ok: false, result: 'UNKNOWN_APP' });
    if (!/\.exe$/i.test(app.launch) || !fs.existsSync(app.launch)) {
      return Promise.resolve({ ok: false, result: 'LAUNCH_PATH_NOT_FOUND' });
    }
    return new Promise((resolve) => {
      let settled = false;
      function done(result) {
        if (settled) return;
        settled = true;
        resolve(result);
      }
      let child;
      // Launch from the app folder (OBS resolves its locale/data relative to cwd) and without ELECTRON_RUN_AS_NODE so Electron apps open as GUI apps.
      const env = Object.assign({}, process.env);
      delete env.ELECTRON_RUN_AS_NODE;
      try {
        child = spawnApp(app.launch, app.args, { cwd: path.dirname(app.launch), env: env, detached: true, stdio: 'ignore', windowsHide: false });
      } catch (e) {
        done({ ok: false, result: 'LAUNCH_FAILED' });
        return;
      }
      child.once('error', () => done({ ok: false, result: 'LAUNCH_FAILED' }));
      child.once('spawn', () => {
        try { child.unref(); } catch (e) {}
        done({ ok: true, result: 'APPLICATION LAUNCHED' });
      });
      setTimeout(() => done({ ok: false, result: 'LAUNCH_TIMEOUT' }), 2500);
    });
  }

  async function status() {
    if (!parsed.enabled || !configPath) return { ok: false, error: 'CONTROL_NOT_CONFIGURED', apps: [] };
    const raw = await runner('status', '', '');
    if (!raw || !raw.ok || !Array.isArray(raw.apps)) {
      return { ok: false, error: String((raw && raw.result) || 'CONTROL_STATUS_FAILED'), apps: [] };
    }
    const apps = raw.apps
      .filter((a) => a && typeof a.id === 'string' && allow[a.id])
      .map((a) => ({ id: a.id, open: !!a.open, windows: Number(a.windows) || 0 }));
    return { ok: true, apps };
  }

  async function dispatch(appId, act) {
    if (typeof appId !== 'string' || !allow[appId]) return { ok: false, result: 'UNKNOWN_APP' };
    if (!SUPPORTED_ACTIONS.includes(act)) return { ok: false, result: 'ACTION_NOT_WIRED' };
    if (!configPath) return { ok: false, result: 'CONTROL_NOT_CONFIGURED' };
    if (act === 'open') {
      const current = await status();
      if (!current.ok) return { ok: false, result: current.error || 'CONTROL_STATUS_FAILED' };
      const row = current.apps.find((a) => a.id === appId);
      if (row && row.open) {
        const raw = await runner('dispatch', appId, act);
        return { ok: !!(raw && raw.ok), result: String((raw && raw.result) || 'CONTROL_ERROR').slice(0, 120) };
      }
      return launcher(appId);
    }
    const raw = await runner('dispatch', appId, act);
    return {
      ok: !!(raw && raw.ok),
      result: String((raw && raw.result) || (raw && raw.ok ? 'DONE' : 'CONTROL_ERROR')).slice(0, 120)
    };
  }

  return { enabled: parsed.enabled, supported: SUPPORTED_ACTIONS.slice(), status, dispatch };
}
