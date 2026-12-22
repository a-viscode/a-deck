// A-DECK — Obsidian vault discovery + safe vault open.
// Reads Obsidian's own vault registry (%APPDATA%\obsidian\obsidian.json; ASHUA_OBSIDIAN_CONFIG overrides for tests).
// Only discovered vault names can be opened; the URI is handed to a fixed OS handler with no shell.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_NAME = 80;

export function defaultObsidianConfigPath(env) {
  const e = env || process.env;
  if (e.ASHUA_OBSIDIAN_CONFIG) return path.resolve(String(e.ASHUA_OBSIDIAN_CONFIG));
  const appdata = e.APPDATA ? String(e.APPDATA) : '';
  return appdata ? path.join(appdata, 'obsidian', 'obsidian.json') : '';
}

// Parses Obsidian's { vaults: { <id>: { path, open?, ts? } } } into [{ name, active }], active first then name.
export function parseObsidianVaults(raw) {
  const map = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.vaults && typeof raw.vaults === 'object' && !Array.isArray(raw.vaults) ? raw.vaults : null;
  if (!map) return [];
  const byName = new Map();
  for (const key of Object.keys(map)) {
    const v = map[key];
    if (!v || typeof v !== 'object') continue;
    const rawPath = typeof v.path === 'string' ? v.path.trim() : '';
    if (!rawPath) continue;
    const name = path.basename(rawPath.replace(/[\\/]+$/, ''));
    if (!name || name === '.' || name === '..' || name.length > MAX_NAME) continue;
    if (/[\u0000-\u001f\u007f]/.test(name)) continue;
    const active = v.open === true;
    const prev = byName.get(name);
    if (!prev || (active && !prev.active)) byName.set(name, { name, active });
  }
  return Array.from(byName.values()).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    const cmp = a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true });
    if (cmp) return cmp;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

// Fixed OS path: rundll32's FileProtocolHandler -> ShellExecute on the URI. No shell, no client-supplied command.
export function launchObsidianUri(uri, platform, spawnFn) {
  return new Promise((resolve) => {
    if ((platform || process.platform) !== 'win32') {
      resolve({ ok: false, unavailable: true });
      return;
    }
    const spawnChild = typeof spawnFn === 'function' ? spawnFn : spawn;
    let child;
    let settled = false;
    function done(value) {
      if (settled) return;
      settled = true;
      resolve(value);
    }
    try {
      const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
      child = spawnChild(exe, ['url.dll,FileProtocolHandler', uri], { detached: true, stdio: 'ignore', windowsHide: true });
    } catch (e) {
      done({ ok: false });
      return;
    }
    child.once('error', () => done({ ok: false }));
    child.once('spawn', () => {
      try { child.unref(); } catch (e) {}
      done({ ok: true });
    });
    const timer = setTimeout(() => done({ ok: false }), 4000);
    if (timer.unref) timer.unref();
  });
}

// options: { configPath?, env?, readFile?, launch?, platform? } — every dependency is injectable for tests.
export function createObsidian(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const configPath = opts.configPath !== undefined ? opts.configPath : defaultObsidianConfigPath(env);
  const readFile = typeof opts.readFile === 'function' ? opts.readFile : (p) => fs.readFileSync(p, 'utf8');
  const launcher = typeof opts.launch === 'function' ? opts.launch : (uri) => launchObsidianUri(uri, opts.platform, opts.spawnFn);

  function listVaults() {
    if (!configPath) return { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] };
    let raw;
    try {
      raw = JSON.parse(readFile(configPath));
    } catch (e) {
      return { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.vaults || typeof raw.vaults !== 'object' || Array.isArray(raw.vaults)) {
      return { ok: false, error: 'OBSIDIAN_CONFIG_UNAVAILABLE', vaults: [] };
    }
    return { ok: true, error: '', vaults: parseObsidianVaults(raw) };
  }

  async function openVault(name) {
    const listed = listVaults();
    if (!listed.ok) return 'OBSIDIAN_UNAVAILABLE';
    if (typeof name !== 'string' || !listed.vaults.some((v) => v.name === name)) return 'UNKNOWN_VAULT';
    const uri = 'obsidian://open?vault=' + encodeURIComponent(name);
    let res;
    try {
      res = await launcher(uri);
    } catch (e) {
      return 'OPEN_FAILED';
    }
    if (res === true || (res && res.ok === true)) return 'VAULT OPENED';
    if (res === 'OBSIDIAN_UNAVAILABLE' || (res && res.unavailable === true)) return 'OBSIDIAN_UNAVAILABLE';
    return 'OPEN_FAILED';
  }

  return { listVaults, openVault };
}
