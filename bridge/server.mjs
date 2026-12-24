// A-DECK local bridge — private LAN only.
// Serves the static iPad surface, exposes OBS WebSocket v5 controls/state,
// and relays the Android phone mirror/touch through adb. No cloud calls.
//
// Start:  cd bridge && node server.mjs
// Token:  bridge/ipad-url.txt (generated from config.local.json; never logged here).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import {
  clamp,
  parseTimecodeMs,
  levelNormFromMul,
  tokenFromRequest
} from './core.mjs';
import { createPhoneLink } from './phone.mjs';
import { createControl } from './control.mjs';
import { createObsidian } from './obsidian.mjs';
import { createAudioMute } from './win-audio.mjs';
import { createMedia, clampVolume, normalizeAction, normalizeSourceId, MEDIA_SOURCES, advanceMediaSources } from './win-media.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BRIDGE_DIR, '..');
const APP_DIR = path.join(ROOT, 'app');
const LOGS_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(LOGS_DIR, { recursive: true });

const CONFIG_PATH = process.env.ASHUA_DECK_CONFIG ? path.resolve(process.env.ASHUA_DECK_CONFIG) : path.join(BRIDGE_DIR, 'config.local.json');
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const TOKEN = String(cfg.token || '');
if (!TOKEN || /^replace-with/.test(TOKEN)) {
  console.error('config.local.json token is a placeholder. Fill a local pairing token first.');
  process.exit(1);
}
if (!cfg.obs || !cfg.obs.password || /^replace-with/.test(String(cfg.obs.password))) {
  console.error('config.local.json obs.password is a placeholder.');
  process.exit(1);
}

const HOST = String(cfg.bindHost || '127.0.0.1');
const PORT = Number(cfg.port || 8787);
const BUILD = '20261222b7';
const OBS_URL = String(cfg.obs.url || 'ws://localhost:4455');
const OBS_PASSWORD = String(cfg.obs.password);
const AUDIO_SOURCE = String(cfg.obs.audioSource || 'Mic/Aux 2');
const CAMERA_SOURCE = String(cfg.obs.cameraSource || 'Video Capture Device');
const SCENES = (Array.isArray(cfg.obs.scenes) ? cfg.obs.scenes : []).slice(0, 4).map(String);
if (SCENES.length !== 4) {
  console.error('config.local.json obs.scenes must contain the four scene names in S1..S4 order.');
  process.exit(1);
}
const GAIN_MIN = Number.isFinite(Number(cfg.obs.gainMinDb)) ? Number(cfg.obs.gainMinDb) : -12;
const GAIN_MAX = Number.isFinite(Number(cfg.obs.gainMaxDb)) ? Number(cfg.obs.gainMaxDb) : 12;
const OBS_EVENT_SUBSCRIPTIONS = 65536; // InputVolumeMeters (high-volume)

/* ——— Control: allowlisted laptop app shortcuts ——— */

const control = createControl({
  configPath: CONFIG_PATH,
  control: cfg.control
});
const obsidian = createObsidian();
const firefoxAudio = createAudioMute();
// Tests-only: an in-memory media helper keeps WS tests from firing real keys or changing real volume.
const MEDIA_TEST_FAKE = process.env.ASHUA_MEDIA_TEST_FAKE === '1';
const MEDIA_TEST_FAKE_VLC_UNAVAILABLE = process.env.ASHUA_MEDIA_TEST_FAKE_VLC_UNAVAILABLE === '1';
const mediaTestVolume = { value: 50 };
const fakeAppVolumes = { firefox: 70, spotify: 55, vlc: 40 };
const FAKE_SPOTIFY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nQAAAABJRU5ErkJggg==';
const FAKE_SOURCES = {
  spotify: { title: 'I can’t be high around you anymore', artist: 'FLO', album: 'THERAPY AT THE CLUB', status: 'playing' },
  firefox: { title: 'WW2\'s BEST Soldiers...', artist: 'Historically', album: '', status: 'paused' }
};
async function fakeMediaRunPs(mode, config) {
  if (mode === 'key') {
    audit('fakeKey', { action: config.action || '' });
    return { ok: true, result: 'MEDIA_KEY_SENT' };
  }
  if (mode === 'getVolume') return { ok: true, volume: mediaTestVolume.value, result: 'VOLUME_READ' };
  if (mode === 'setVolume') {
    await new Promise((resolve) => setTimeout(resolve, 60));
    mediaTestVolume.value = config.volume;
    return { ok: true, volume: config.volume, result: 'VOLUME_SET' };
  }
  if (mode === 'sources') {
    const wantThumbs = String(config.thumbApps || '').split(',');
    const smtc = [];
    for (const id of ['spotify', 'firefox']) {
      const s = FAKE_SOURCES[id];
      const row = {
        app: id === 'firefox' ? '308046B0AF4A39CB' : 'Spotify.exe',
        key: id, title: s.title, artist: s.artist, album: s.album, status: s.status,
        hasThumb: id === 'spotify', thumbType: '', thumb: ''
      };
      if (id === 'spotify' && wantThumbs.indexOf('spotify') >= 0) {
        row.thumbType = 'image/png';
        row.thumb = FAKE_SPOTIFY_PNG;
      }
      smtc.push(row);
    }
    return { ok: true, smtc: smtc, vlc: [{ title: '2026-12-21 23-19-11.mp4 - VLC media player' }] };
  }
  if (mode === 'sourceKey') {
    if (config.target === 'vlc') {
      if (MEDIA_TEST_FAKE_VLC_UNAVAILABLE) return { ok: false, result: 'VLC_UNAVAILABLE' };
      return { ok: true, result: 'VLC_KEY_SENT' };
    }
    return { ok: true, result: 'SMTC_SENT' };
  }
  return { ok: false, result: 'AUDIO_HELPER_FAILED' };
}
const media = createMedia(MEDIA_TEST_FAKE ? { runPs: fakeMediaRunPs } : {});
// Per-app Core Audio volume for the MEDIA source rows (fake seam in tests).
const appAudio = createAudioMute(MEDIA_TEST_FAKE ? {
  targets: MEDIA_SOURCES,
  runPs: async (mode, config) => {
    if (mode === 'volumes') {
      return { ok: true, sessions: MEDIA_SOURCES.map((id) => ({ process: id, muted: false, volume: fakeAppVolumes[id] })) };
    }
    if (mode === 'setVolume') {
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (Object.prototype.hasOwnProperty.call(fakeAppVolumes, config.target)) fakeAppVolumes[config.target] = config.volume;
      return { ok: true, sessions: MEDIA_SOURCES.map((id) => ({ process: id, muted: false, volume: fakeAppVolumes[id] })) };
    }
    return { ok: false, error: 'AUDIO_BAD_MODE' };
  }
} : { targets: MEDIA_SOURCES });
const controlState = {
  ready: false,
  refreshing: false,
  refreshPromise: null,
  apps: [],
  error: control.enabled ? '' : 'CONTROL_NOT_CONFIGURED',
  extras: { obsidian: { vaults: [] }, firefox: { muted: null, session: false } }
};

async function readFirefoxExtra() {
  try {
    const res = await firefoxAudio.status();
    if (res && res.ok) {
      return {
        muted: res.muted === true ? true : (res.muted === false ? false : null),
        session: res.session === true
      };
    }
  } catch (e) {}
  return { muted: null, session: false };
}

async function controlExtras() {
  // Re-read Obsidian's registry and live Firefox audio state on every refresh.
  const firefox = await readFirefoxExtra();
  return { obsidian: { vaults: obsidian.listVaults().vaults }, firefox };
}

function controlMessage() {
  return {
    type: 'controlState',
    bridge: control.enabled && controlState.ready,
    apps: controlState.apps,
    supported: control.supported,
    error: controlState.error || null,
    extras: controlState.extras
  };
}

function sameControlApps(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameControlExtras(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function refreshControl(force) {
  const extras = await controlExtras();
  const extrasChanged = !sameControlExtras(controlState.extras, extras);
  controlState.extras = extras;
  if (!control.enabled) {
    if (force || extrasChanged) broadcast(controlMessage());
    return;
  }
  if (controlState.refreshing) {
    if (force || extrasChanged) broadcast(controlMessage());
    return controlState.refreshPromise;
  }
  controlState.refreshing = true;
  controlState.refreshPromise = (async () => {
    try {
      const res = await control.status();
      if (res.ok) {
        const changed = extrasChanged || !sameControlApps(controlState.apps, res.apps);
        controlState.ready = true;
        controlState.error = '';
        controlState.apps = res.apps;
        if (changed || force) broadcast(controlMessage());
      } else {
        const wasReady = controlState.ready;
        controlState.ready = false;
        controlState.error = res.error || 'CONTROL_STATUS_FAILED';
        if (wasReady || extrasChanged || force) broadcast(controlMessage());
      }
    } finally {
      controlState.refreshing = false;
      controlState.refreshPromise = null;
    }
  })();
  return controlState.refreshPromise;
}

// Obsidian's app-specific action. The vault name must match the discovered registry exactly; openVault builds the URI.
async function dispatchVaultOpen(rawValue) {
  let value = '';
  let outcome;
  if (typeof rawValue !== 'string' || !rawValue || rawValue.length > 120) {
    outcome = { ok: false, result: 'UNKNOWN_VAULT' };
  } else if (!control.enabled) {
    outcome = { ok: false, result: 'CONTROL_NOT_CONFIGURED' };
  } else {
    const result = await obsidian.openVault(rawValue);
    outcome = { ok: result === 'VAULT OPENED', result: result };
    if (result !== 'UNKNOWN_VAULT' && result !== 'OBSIDIAN_UNAVAILABLE') value = rawValue;
  }
  audit('controlDispatch', { app: 'obsidian', act: 'openVault', ok: outcome.ok, result: outcome.result });
  if (!outcome.ok) broadcast({ type: 'notice', message: 'Control: ' + outcome.result });
  if (outcome.ok) await new Promise((resolve) => setTimeout(resolve, 350));
  await refreshControl(false);
  broadcast({ type: 'controlResult', appId: 'obsidian', act: 'openVault', value: value, ok: outcome.ok, result: outcome.result, apps: controlState.apps, extras: controlState.extras });
}

// Firefox's app-specific action: toggle mute on its Core Audio session(s), then report the fresh state.
async function dispatchFirefoxMute() {
  let outcome;
  try {
    outcome = await firefoxAudio.toggle();
  } catch (e) {
    outcome = { ok: false, muted: null, session: false, result: 'AUDIO_HELPER_FAILED' };
  }
  if (!outcome || typeof outcome !== 'object') {
    outcome = { ok: false, muted: null, session: false, result: 'AUDIO_HELPER_FAILED' };
  }
  const ok = outcome.ok === true;
  const result = typeof outcome.result === 'string' && /^[A-Z0-9_]{1,64}$/.test(outcome.result)
    ? outcome.result
    : 'AUDIO_HELPER_FAILED';
  audit('controlDispatch', { app: 'firefox', act: 'mute', ok: ok, result: result });
  if (!ok) broadcast({ type: 'notice', message: 'Control: ' + result });
  if (ok) await new Promise((resolve) => setTimeout(resolve, 350));
  await refreshControl(false);
  broadcast({
    type: 'controlResult',
    appId: 'firefox',
    act: 'mute',
    ok: ok,
    result: result,
    muted: typeof outcome.muted === 'boolean' ? outcome.muted : null,
    session: outcome.session === true,
    apps: controlState.apps,
    extras: controlState.extras
  });
}

async function handleControlDispatch(msg) {
  const appId = typeof msg.app === 'string' ? msg.app.slice(0, 40) : '';
  const act = typeof msg.act === 'string' ? msg.act.slice(0, 20) : '';
  if (appId === 'obsidian' && act === 'openVault') {
    await dispatchVaultOpen(msg.value);
    return;
  }
  if (appId === 'firefox' && act === 'mute') {
    await dispatchFirefoxMute();
    return;
  }
  let outcome;
  if (!control.enabled) outcome = { ok: false, result: 'CONTROL_NOT_CONFIGURED' };
  else outcome = await control.dispatch(appId, act);
  audit('controlDispatch', { app: appId, act: act, ok: outcome.ok, result: outcome.result });
  if (!outcome.ok) broadcast({ type: 'notice', message: 'Control: ' + outcome.result });
  if (outcome.ok) await new Promise((resolve) => setTimeout(resolve, 350));
  await refreshControl(false);
  broadcast({ type: 'controlResult', appId: appId, act: act, ok: outcome.ok, result: outcome.result, apps: controlState.apps, extras: controlState.extras });
}

/* ——— Media: OS media keys + Windows master output volume ——— */

const mediaVolumeState = { volume: null, pending: null, busy: false };

function safeMediaResult(value) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : 'AUDIO_HELPER_FAILED';
}

async function readMediaVolume() {
  try {
    const res = await media.getVolume();
    if (res && res.ok && typeof res.volume === 'number' && Number.isFinite(res.volume)) {
      const volume = Math.max(0, Math.min(100, Math.round(res.volume)));
      mediaVolumeState.volume = volume;
      return { ok: true, volume: volume, result: 'VOLUME_READ' };
    }
    return { ok: false, volume: null, result: safeMediaResult(res && res.result) };
  } catch (e) {
    return { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' };
  }
}

async function sendMediaState(ws) {
  const outcome = await readMediaVolume();
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ type: 'mediaState', volume: outcome.volume, ok: outcome.ok, result: outcome.result }));
  } catch (e) {}
}

async function dispatchMediaKey(rawAction) {
  const action = normalizeAction(rawAction);
  let outcome;
  if (!action) {
    outcome = { ok: false, action: typeof rawAction === 'string' ? rawAction.slice(0, 40) : '', result: 'UNKNOWN_MEDIA_ACTION' };
  } else {
    try {
      outcome = await media.send(action);
    } catch (e) {
      outcome = { ok: false, action: action, result: 'AUDIO_HELPER_FAILED' };
    }
  }
  const ok = !!(outcome && outcome.ok === true);
  const result = safeMediaResult(outcome && outcome.result);
  const shown = action || (outcome && typeof outcome.action === 'string' ? outcome.action : '');
  audit('mediaKey', { action: shown, ok: ok, result: result });
  if (!ok) broadcast({ type: 'notice', message: 'Media: ' + result });
  broadcast({ type: 'mediaResult', action: shown, ok: ok, result: result });
}

// Last-write-wins: quick slider drags coalesce into the newest pending value while a write is in flight.
function queueMediaVolume(rawValue) {
  const target = clampVolume(rawValue);
  if (target === null) {
    audit('mediaVolume', { value: null, ok: false, result: 'INVALID_VOLUME' });
    broadcast({ type: 'notice', message: 'Media: INVALID_VOLUME' });
    broadcast({ type: 'mediaState', volume: null, ok: false, result: 'INVALID_VOLUME' });
    return;
  }
  mediaVolumeState.pending = target;
  if (mediaVolumeState.busy) return;
  mediaVolumeState.busy = true;
  (async () => {
    try {
      while (mediaVolumeState.pending !== null) {
        const value = mediaVolumeState.pending;
        mediaVolumeState.pending = null;
        let outcome;
        try {
          outcome = await media.setVolume(value);
        } catch (e) {
          outcome = { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' };
        }
        const volume = outcome && outcome.ok === true && typeof outcome.volume === 'number' && Number.isFinite(outcome.volume)
          ? Math.max(0, Math.min(100, Math.round(outcome.volume)))
          : null;
        const ok = volume !== null;
        const result = safeMediaResult(outcome && outcome.result);
        mediaVolumeState.volume = volume;
        audit('mediaVolume', { value: value, ok: ok, result: result });
        if (!ok) broadcast({ type: 'notice', message: 'Media: ' + result });
        broadcast({ type: 'mediaState', volume: volume, ok: ok, result: result });
      }
    } finally {
      mediaVolumeState.busy = false;
    }
  })();
}

/* ——— Media sources: live SMTC/VLC rows, per-app volume, cover art ——— */

// All media helper spawns run one at a time so polling can never pile up.
const mediaJobChain = { promise: Promise.resolve() };
function mediaJob(fn) {
  const next = mediaJobChain.promise.then(fn, fn);
  mediaJobChain.promise = next.catch(() => {});
  return next;
}

const mediaSourcesState = {
  ok: true,
  result: 'SOURCES_READ',
  apps: {},
  versions: {},
  lastActive: {},
  sources: [],
  selected: null,
  rev: 0,
  volumes: { firefox: null, spotify: null, vlc: null },
  art: {},
  polling: false
};
let mediaPollTick = 0;

function safeSourceResult(value) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : 'AUDIO_HELPER_FAILED';
}

function sourceVolume(id, value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}

function hashArt(type, data) {
  return crypto.createHash('sha1').update(type + ':' + data).digest('hex').slice(0, 16);
}

function mediaSourcesMessageFor(ws) {
  const sources = mediaSourcesState.sources.map((row) => {
    const entry = mediaSourcesState.art[row.id];
    const artUrl = entry && entry.dataUrl ? entry.dataUrl : null;
    const out = {
      id: row.id, label: row.label, title: row.title, artist: row.artist, album: row.album,
      file: row.file, status: row.status, version: row.version, hasArt: !!artUrl
    };
    if (artUrl && ws) {
      if (!ws.__mediaArt) ws.__mediaArt = {};
      if (ws.__mediaArt[row.id] !== entry.id) out.art = artUrl;
    } else if (artUrl && !ws) {
      out.art = artUrl;
    }
    return out;
  });
  return {
    type: 'mediaSources',
    ok: mediaSourcesState.ok,
    result: mediaSourcesState.result,
    rev: mediaSourcesState.rev,
    selected: mediaSourcesState.selected,
    sources: sources,
    volumes: {
      firefox: mediaSourcesState.volumes.firefox,
      spotify: mediaSourcesState.volumes.spotify,
      vlc: mediaSourcesState.volumes.vlc
    }
  };
}

function sendMediaSources(ws) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const msg = mediaSourcesMessageFor(ws);
  try {
    ws.send(JSON.stringify(msg));
    if (!ws.__mediaArt) ws.__mediaArt = {};
    for (const row of msg.sources) {
      if (row.art) {
        const entry = mediaSourcesState.art[row.id];
        if (entry) ws.__mediaArt[row.id] = entry.id;
      } else if (!row.hasArt) {
        delete ws.__mediaArt[row.id];
      }
    }
  } catch (e) {}
}

function broadcastMediaSources() {
  for (const client of wss.clients) {
    if (!client || client.readyState !== WebSocket.OPEN) continue;
    sendMediaSources(client);
  }
}

async function pollMediaSources(force) {
  if (mediaSourcesState.polling) return;
  if (!force && wss.clients.size === 0) return;
  mediaSourcesState.polling = true;
  try {
    const thumbs = [];
    for (const id of MEDIA_SOURCES) {
      const current = mediaSourcesState.apps[id];
      const cached = mediaSourcesState.art[id];
      if (!cached || (current && cached.identity !== current.identity)) thumbs.push(id);
    }
    const snap = await mediaJob(() => media.listSources({ thumbApps: thumbs }));
    let changed = false;
    if (snap && snap.ok) {
      const next = advanceMediaSources(mediaSourcesState, snap.apps, Date.now());
      const prevSelected = mediaSourcesState.selected;
      mediaSourcesState.ok = true;
      mediaSourcesState.result = 'SOURCES_READ';
      mediaSourcesState.apps = next.apps;
      mediaSourcesState.versions = next.versions;
      mediaSourcesState.lastActive = next.lastActive;
      mediaSourcesState.sources = next.sources;
      mediaSourcesState.rev = next.rev;
      mediaSourcesState.selected = next.selected;
      for (const id of MEDIA_SOURCES) {
        const snapApp = snap.apps[id];
        if (!snapApp || !snapApp.present) {
          if (mediaSourcesState.art[id]) { delete mediaSourcesState.art[id]; changed = true; }
          continue;
        }
        const identity = next.apps[id] ? next.apps[id].identity : '';
        const existing = mediaSourcesState.art[id];
        if (snapApp.thumb && snapApp.thumb.data) {
          const artId = hashArt(snapApp.thumb.type, snapApp.thumb.data);
          if (!existing || existing.id !== artId) {
            mediaSourcesState.art[id] = {
              id: artId,
              type: snapApp.thumb.type,
              dataUrl: 'data:' + snapApp.thumb.type + ';base64,' + snapApp.thumb.data,
              identity: identity
            };
            changed = true;
          } else if (existing.identity !== identity) {
            existing.identity = identity;
          }
        } else if (!existing || existing.identity !== identity) {
          mediaSourcesState.art[id] = { id: 'none-' + identity, type: '', dataUrl: null, identity: identity };
          changed = true;
        }
      }
      if (next.changed || prevSelected !== next.selected) changed = true;
    } else if (snap) {
      mediaSourcesState.ok = false;
      mediaSourcesState.result = safeSourceResult(snap.result);
      changed = force;
    }
    let vol = null;
    // Metadata can refresh every second; per-app Core Audio reads are the costly half.
    if (force || mediaPollTick++ % (MEDIA_TEST_FAKE ? 1 : 3) === 0) {
      try {
        vol = await mediaJob(() => appAudio.volumes());
      } catch (e) {
        vol = null;
      }
    }
    if (vol && vol.ok) {
      for (const id of MEDIA_SOURCES) {
        const v = sourceVolume(id, vol.volumes[id]);
        if (mediaSourcesState.volumes[id] !== v) {
          mediaSourcesState.volumes[id] = v;
          changed = true;
        }
      }
    }
    if (changed || force) broadcastMediaSources();
  } finally {
    mediaSourcesState.polling = false;
  }
}

function selectMediaSource(rawApp) {
  const app = normalizeSourceId(rawApp);
  const present = app && mediaSourcesState.sources.some((row) => row.id === app);
  if (!app || !present) {
    const result = !app ? 'UNKNOWN_MEDIA_SOURCE' : 'SOURCE_NOT_OPEN';
    audit('mediaSourceSelect', { app: app || (typeof rawApp === 'string' ? rawApp.slice(0, 20) : ''), ok: false, result: result });
    broadcast({ type: 'notice', message: 'Media: ' + result });
    broadcast({ type: 'mediaSourceSelectResult', app: app || '', ok: false, result: result });
    return;
  }
  mediaSourcesState.selected = app;
  mediaSourcesState.lastActive[app] = Date.now();
  audit('mediaSourceSelect', { app: app, ok: true, result: 'SOURCE_SELECTED' });
  broadcast({ type: 'mediaSourceSelectResult', app: app, ok: true, result: 'SOURCE_SELECTED' });
  broadcastMediaSources();
}

const sourceVolumeQueue = {
  firefox: { pending: null, busy: false },
  spotify: { pending: null, busy: false },
  vlc: { pending: null, busy: false }
};

function queueSourceVolume(rawApp, rawValue) {
  const app = normalizeSourceId(rawApp);
  const target = clampVolume(rawValue);
  if (!app || target === null) {
    const result = !app ? 'UNKNOWN_MEDIA_SOURCE' : 'INVALID_VOLUME';
    const shown = app || (typeof rawApp === 'string' ? rawApp.slice(0, 20) : '');
    audit('mediaSourceVolume', { app: shown, value: null, ok: false, result: result });
    broadcast({ type: 'notice', message: 'Media: ' + result });
    broadcast({ type: 'mediaSourceVolumeResult', app: shown, value: null, ok: false, result: result });
    return;
  }
  const q = sourceVolumeQueue[app];
  q.pending = target;
  if (q.busy) return;
  q.busy = true;
  (async () => {
    try {
      while (q.pending !== null) {
        const value = q.pending;
        q.pending = null;
        let outcome;
        try {
          outcome = await mediaJob(() => appAudio.setVolume(app, value));
        } catch (e) {
          outcome = { ok: false, volume: null, volumes: null, result: 'AUDIO_HELPER_FAILED' };
        }
        const volume = outcome && outcome.ok === true ? sourceVolume(app, outcome.volume) : null;
        const ok = volume !== null;
        const result = safeSourceResult(outcome && outcome.result);
        if (outcome && outcome.volumes && typeof outcome.volumes === 'object') {
          for (const id of MEDIA_SOURCES) mediaSourcesState.volumes[id] = sourceVolume(id, outcome.volumes[id]);
        }
        if (ok) mediaSourcesState.volumes[app] = volume;
        audit('mediaSourceVolume', { app: app, value: value, ok: ok, result: result });
        if (!ok) broadcast({ type: 'notice', message: 'Media: ' + result });
        broadcast({ type: 'mediaSourceVolumeResult', app: app, value: volume, ok: ok, result: result });
        broadcastMediaSources();
      }
    } finally {
      q.busy = false;
    }
  })();
}

// Source-targeted transport: SMTC session method first. Firefox/Spotify fall
// back to the global Windows media key; VLC never does — it is targeted at the
// VLC window (PostMessage) so the fallback can never hit YouTube.
async function dispatchSourceKey(rawApp, rawAction) {
  const implicit = rawApp === undefined || rawApp === null || rawApp === '';
  const app = implicit ? mediaSourcesState.selected : normalizeSourceId(rawApp);
  const action = normalizeAction(rawAction);
  let outcome;
  if (!app) {
    outcome = { ok: false, app: typeof rawApp === 'string' ? rawApp.slice(0, 40) : '', action: action || (typeof rawAction === 'string' ? rawAction.slice(0, 40) : ''), result: 'UNKNOWN_MEDIA_SOURCE', via: 'none' };
  } else if (!action) {
    outcome = { ok: false, app: app, action: typeof rawAction === 'string' ? rawAction.slice(0, 40) : '', result: 'UNKNOWN_MEDIA_ACTION', via: 'none' };
  } else {
    let smtc;
    try {
      smtc = await mediaJob(() => media.sendTo(app, action));
    } catch (e) {
      smtc = { ok: false, result: 'SMTC_UNAVAILABLE' };
    }
    if (smtc && smtc.ok === true && smtc.result === 'SMTC_SENT') {
      outcome = { ok: true, app: app, action: action, result: 'SMTC_SENT', via: 'smtc' };
    } else if (smtc && smtc.ok === true && smtc.result === 'VLC_KEY_SENT' && app === 'vlc') {
      outcome = { ok: true, app: app, action: action, result: 'VLC_KEY_SENT', via: 'vlc-window' };
    } else if (app === 'vlc') {
      outcome = { ok: false, app: app, action: action, result: safeSourceResult(smtc && smtc.result), via: 'vlc-window' };
    } else {
      let key;
      try {
        key = await mediaJob(() => media.send(action));
      } catch (e) {
        key = { ok: false, result: 'AUDIO_HELPER_FAILED' };
      }
      outcome = key && key.ok === true
        ? { ok: true, app: app, action: action, result: 'MEDIA_KEY_SENT', via: 'key' }
        : { ok: false, app: app, action: action, result: safeSourceResult(key && key.result), via: 'key' };
    }
  }
  audit('mediaSourceKey', { app: outcome.app || '', action: outcome.action || '', ok: !!outcome.ok, result: outcome.result, via: outcome.via });
  if (!outcome.ok) broadcast({ type: 'notice', message: 'Media: ' + outcome.result });
  broadcast({ type: 'mediaSourceResult', app: outcome.app || '', action: outcome.action || '', ok: !!outcome.ok, result: outcome.result, via: outcome.via });
}

function audit(event, detail) {
  try {
    fs.appendFileSync(
      path.join(LOGS_DIR, 'bridge-audit.log'),
      JSON.stringify({ ts: new Date().toISOString(), event, detail: detail || null }) + '\n'
    );
  } catch (e) {}
}

/* ——— OBS WebSocket v5 client ——— */

const obs = {
  socket: null,
  connecting: false,
  connected: false,
  nextId: 1,
  pending: new Map(),
  polling: false,
  retryTimer: null,
  retryMs: 1000,
  gainBusy: false,
  gainPending: null,
  error: null,
  gainDb: 0,
  muted: false,
  recording: false,
  tallyMs: 0,
  currentSceneName: null,
  sceneIndex: -1,
  cameraAvailable: false,
  cameraOn: false,
  cameraItemId: null
};

function obsSocketSend(payload) {
  if (!obs.socket || obs.socket.readyState !== WebSocket.OPEN) return;
  obs.socket.send(JSON.stringify(payload));
}

function rejectObsPending(error) {
  for (const p of obs.pending.values()) {
    clearTimeout(p.timer);
    p.reject(error);
  }
  obs.pending.clear();
}

function markObsDown(reason) {
  const wasConnected = obs.connected;
  obs.connected = false;
  obs.connecting = false;
  obs.polling = false;
  obs.gainBusy = false;
  obs.gainPending = null;
  obs.error = reason || 'OBS disconnected';
  rejectObsPending(new Error(obs.error));
  if (wasConnected) console.log('[obs] down: ' + obs.error);
  broadcastState();
  scheduleObsReconnect();
}

function scheduleObsReconnect() {
  if (obs.retryTimer) return;
  obs.retryTimer = setTimeout(() => {
    obs.retryTimer = null;
    connectObs();
  }, obs.retryMs);
  obs.retryMs = Math.min(Math.round(obs.retryMs * 1.6), 5000);
}

function connectObs() {
  if (obs.socket || obs.connecting) return;
  obs.connecting = true;
  let ws;
  try {
    ws = new WebSocket(OBS_URL);
  } catch (e) {
    obs.connecting = false;
    markObsDown('Cannot create OBS WebSocket');
    return;
  }
  obs.socket = ws;
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    handleObsMessage(msg);
  });
  ws.on('close', () => {
    if (obs.socket !== ws) return;
    obs.socket = null;
    markObsDown(obs.connected ? 'OBS WebSocket closed' : (obs.error || 'OBS offline'));
  });
  ws.on('error', () => {
    // 'close' follows; avoid spamming a second state.
  });
}

function handleObsMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.op === 0) {
    const identify = { rpcVersion: 1, eventSubscriptions: OBS_EVENT_SUBSCRIPTIONS };
    const a = msg.d && msg.d.authentication;
    if (a) {
      const secret = crypto.createHash('sha256').update(OBS_PASSWORD + a.salt).digest('base64');
      identify.authentication = crypto.createHash('sha256').update(secret + a.challenge).digest('base64');
    }
    obsSocketSend({ op: 1, d: identify });
    return;
  }
  if (msg.op === 2) {
    obs.connected = true;
    obs.connecting = false;
    obs.error = null;
    obs.retryMs = 1000;
    console.log('[obs] connected to OBS ' + (msg.d && msg.d.obsWebSocketVersion ? 'WebSocket ' + msg.d.obsWebSocketVersion : ''));
    broadcastState();
    pollObs();
    return;
  }
  if (msg.op === 5) {
    handleObsEvent(msg.d || {});
    return;
  }
  if (msg.op === 7) {
    const d = msg.d || {};
    const p = obs.pending.get(d.requestId);
    if (!p) return;
    obs.pending.delete(d.requestId);
    clearTimeout(p.timer);
    if (d.requestStatus && d.requestStatus.result === false) {
      p.reject(new Error((d.requestStatus.comment || 'OBS request failed') + (d.requestStatus.code ? ' (' + d.requestStatus.code + ')' : '')));
    } else {
      p.resolve(d.responseData || {});
    }
  }
}

function rpc(requestType, requestData) {
  return new Promise((resolve, reject) => {
    if (!obs.connected || !obs.socket || obs.socket.readyState !== WebSocket.OPEN) {
      reject(new Error('OBS is not connected'));
      return;
    }
    const id = String(obs.nextId++);
    const timer = setTimeout(() => {
      obs.pending.delete(id);
      reject(new Error('OBS timeout: ' + requestType));
    }, 4500);
    obs.pending.set(id, { resolve, reject, timer });
    try {
      obsSocketSend({ op: 6, d: { requestType, requestId: id, requestData: requestData || {} } });
    } catch (e) {
      clearTimeout(timer);
      obs.pending.delete(id);
      reject(e);
    }
  });
}

let meterValue = 0;
let meterTimer = null;

function scheduleMeterSend() {
  if (meterTimer) return;
  meterTimer = setTimeout(() => {
    meterTimer = null;
    broadcast({ type: 'meter', level: Math.round(meterValue * 1000) / 1000 });
  }, 80);
}

function handleObsEvent(d) {
  if (d.eventType !== 'InputVolumeMeters') return;
  const inputs = d.eventData && d.eventData.inputs;
  if (!Array.isArray(inputs)) return;
  const input = inputs.find((i) => i && i.inputName === AUDIO_SOURCE);
  if (!input) return;
  meterValue = obs.muted ? 0 : levelNormFromMul(input.inputLevelsMul);
  scheduleMeterSend();
}

async function pollObs() {
  if (!obs.connected || obs.polling) return;
  obs.polling = true;
  try {
    const sceneData = await rpc('GetCurrentProgramScene');
    const current = sceneData.currentProgramSceneName;
    const [vol, mute, rec] = await Promise.all([
      rpc('GetInputVolume', { inputName: AUDIO_SOURCE }),
      rpc('GetInputMute', { inputName: AUDIO_SOURCE }),
      rpc('GetRecordStatus')
    ]);
    let cameraItem = null;
    try {
      const items = await rpc('GetSceneItemList', { sceneName: current });
      cameraItem = (items.sceneItems || []).find((i) => i && i.sourceName === CAMERA_SOURCE) || null;
    } catch (e) {
      cameraItem = null;
    }
    obs.currentSceneName = current;
    obs.sceneIndex = SCENES.indexOf(current);
    obs.gainDb = Number.isFinite(Number(vol.inputVolumeDb)) ? Number(vol.inputVolumeDb) : 0;
    obs.muted = !!mute.inputMuted;
    obs.recording = !!rec.outputActive;
    obs.tallyMs = parseTimecodeMs(rec.outputTimecode);
    obs.cameraAvailable = !!cameraItem;
    obs.cameraOn = !!(cameraItem && cameraItem.sceneItemEnabled);
    obs.cameraItemId = cameraItem ? cameraItem.sceneItemId : null;
    obs.error = null;
    if (obs.muted) meterValue = 0;
    broadcastState();
  } catch (e) {
    obs.error = String(e && e.message || e);
    console.error('[obs] poll: ' + obs.error);
    broadcastState();
  } finally {
    obs.polling = false;
  }
}

function queueGain(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return;
  obs.gainPending = clamp(Math.round(n * 10) / 10, GAIN_MIN, GAIN_MAX);
  if (obs.gainBusy) return;
  obs.gainBusy = true;
  (async () => {
    while (obs.gainPending !== null && obs.connected) {
      const target = obs.gainPending;
      obs.gainPending = null;
      try {
        await rpc('SetInputVolume', { inputName: AUDIO_SOURCE, inputVolumeDb: target });
        audit('gain', { db: target });
      } catch (e) {
        reportError('Gain change failed', e);
        break;
      }
    }
    obs.gainBusy = false;
    pollObs();
  })();
}

async function setScene(index) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= SCENES.length) throw new Error('Unknown scene index');
  await rpc('SetCurrentProgramScene', { sceneName: SCENES[i] });
  audit('scene', { name: SCENES[i] });
  await pollObs();
}

async function setMicMute(value) {
  await rpc('SetInputMute', { inputName: AUDIO_SOURCE, inputMuted: !!value });
  audit('micMute', { value: !!value });
  await pollObs();
}

async function setCamera(value) {
  if (!obs.connected) throw new Error('OBS is not connected');
  if (!obs.cameraAvailable || obs.cameraItemId == null || !obs.currentSceneName) {
    throw new Error('Camera source is not present in the current scene');
  }
  await rpc('SetSceneItemEnabled', {
    sceneName: obs.currentSceneName,
    sceneItemId: obs.cameraItemId,
    sceneItemEnabled: !!value
  });
  audit('camera', { value: !!value, scene: obs.currentSceneName });
  await pollObs();
}

async function setRecord(value) {
  if (!!value) await rpc('StartRecord');
  else await rpc('StopRecord');
  audit('record', { value: !!value });
  await pollObs();
}

/* ——— deck WebSocket fan-out ——— */

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const phoneInfo = { connected: false, error: null };
let phone = null;

function publicState() {
  const frame = phone && phone.getFrame ? phone.getFrame() : null;
  return {
    type: 'state',
    obsConnected: obs.connected,
    obsError: obs.error || null,
    scenes: SCENES.slice(),
    sceneIndex: obs.sceneIndex,
    currentSceneName: obs.currentSceneName,
    gainDb: Math.round(obs.gainDb * 10) / 10,
    gainMinDb: GAIN_MIN,
    gainMaxDb: GAIN_MAX,
    muted: obs.muted,
    recording: obs.recording,
    tallyMs: obs.tallyMs,
    cameraAvailable: obs.cameraAvailable,
    cameraOn: obs.cameraOn,
    cameraSource: CAMERA_SOURCE,
    audioSource: AUDIO_SOURCE,
    meterLevel: Math.round(meterValue * 1000) / 1000,
    phoneConnected: !!phoneInfo.connected,
    phoneError: phoneInfo.error || null,
    phoneFrameReady: !!frame,
    phoneFrameSeq: frame ? frame.seq : 0
  };
}

function broadcast(message) {
  const text = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client && client.readyState === WebSocket.OPEN) {
      try { client.send(text); } catch (e) {}
    }
  }
}

function broadcastState() {
  broadcast(publicState());
}

function reportError(prefix, error) {
  const detail = error && error.message ? error.message : String(error || 'Unknown error');
  console.error('[command] ' + prefix + ': ' + detail);
  broadcast({ type: 'notice', message: prefix + ': ' + detail });
}

wss.on('connection', (ws) => {
  console.log('[ws] deck connected (' + wss.clients.size + ' client' + (wss.clients.size === 1 ? '' : 's') + ')');
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'gain':
        if (obs.connected) queueGain(msg.value);
        break;
      case 'scene':
        setScene(msg.index).catch((e) => reportError('Scene change failed', e));
        break;
      case 'micMute':
        setMicMute(msg.value).catch((e) => reportError('Mic mute failed', e));
        break;
      case 'camera':
        setCamera(msg.value).catch((e) => reportError('Camera change failed', e));
        break;
      case 'record':
        setRecord(msg.value).catch((e) => reportError('Record change failed', e));
        break;
      case 'phoneTap':
        if (phone) {
          phone.tap(msg.x, msg.y)
            .then(() => audit('phoneTap', { x: Number(msg.x), y: Number(msg.y) }))
            .catch((e) => reportError('Phone tap failed', e));
        }
        break;
      case 'phoneSwipe':
        if (phone) {
          phone.swipe(msg.x1, msg.y1, msg.x2, msg.y2, msg.duration)
            .then(() => audit('phoneSwipe', { x1: Number(msg.x1), y1: Number(msg.y1), x2: Number(msg.x2), y2: Number(msg.y2) }))
            .catch((e) => reportError('Phone swipe failed', e));
        }
        break;
      case 'controlStatus':
        refreshControl(true);
        sendMediaState(ws).catch(() => {});
        sendMediaSources(ws);
        pollMediaSources(false).catch(() => {});
        break;
      case 'controlDispatch':
        handleControlDispatch(msg).catch((e) => reportError('Control dispatch failed', e));
        break;
      case 'mediaKey':
        dispatchMediaKey(msg.action).catch((e) => reportError('Media key failed', e));
        break;
      case 'mediaVolume':
        queueMediaVolume(msg.value);
        break;
      case 'mediaSourceSelect':
        selectMediaSource(msg.app);
        break;
      case 'mediaSourceVolume':
        queueSourceVolume(msg.app, msg.value);
        break;
      case 'mediaSourceKey':
        dispatchSourceKey(msg.app, msg.action).catch((e) => reportError('Media source key failed', e));
        break;
      default:
        break;
    }
  });
  ws.on('error', () => {});
  try { ws.send(JSON.stringify(publicState())); } catch (e) {}
  try { ws.send(JSON.stringify(controlMessage())); } catch (e) {}
  refreshControl(false).catch(() => {});
  sendMediaState(ws).catch(() => {});
  sendMediaSources(ws);
  pollMediaSources(false).catch(() => {});
});

/* ——— HTTP server: auth, static app, phone frame, pairing page ——— */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function isAuthorized(req) {
  const t = tokenFromRequest(req.url, req.headers.cookie);
  return !!t && t === TOKEN;
}

function tokenCookie() {
  return 'deck_token=' + encodeURIComponent(TOKEN) + '; Path=/; HttpOnly; Max-Age=31536000';
}

function pairingPage(invalid) {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="apple-mobile-web-app-capable" content="yes">' +
    '<title>A-DECK · Pair</title><style>' +
    'html,body{margin:0;height:100%;background:#0D0D0F;color:#F2F2F0;font-family:-apple-system,Helvetica,Arial,sans-serif}' +
    '.wrap{min-height:100%;display:grid;place-items:center;padding:24px;box-sizing:border-box}' +
    '.card{width:min(460px,100%);border:1px solid #3D4047;border-radius:16px;background:#1C1D21;padding:28px;box-sizing:border-box}' +
    'h1{font-size:18px;letter-spacing:.18em;font-weight:500;margin:0 0 14px}' +
    'p{font-size:14px;line-height:1.55;color:#A9ABA3;margin:0 0 18px}' +
    'label{display:block;font-size:11px;letter-spacing:.12em;color:#8C8F88;margin-bottom:8px}' +
    'input{width:100%;box-sizing:border-box;background:#0D0D0F;border:1px solid #50535B;border-radius:8px;color:#F2F2F0;font:16px ui-monospace,Menlo,monospace;padding:12px;letter-spacing:.08em}' +
    'button{margin-top:14px;width:100%;background:#FFBA0C;border:0;border-radius:8px;color:#0D0D0F;font:600 14px Helvetica,Arial,sans-serif;letter-spacing:.08em;padding:13px;text-transform:uppercase}' +
    '.err{color:#FFBA0C;font-size:12px;margin:0 0 14px}' +
    '</style></head><body><div class="wrap"><div class="card">' +
    '<h1>A-DECK · PAIR</h1>' +
    (invalid ? '<p class="err">That token was not accepted. Check bridge/ipad-url.txt on the laptop.</p>' : '') +
    '<p>This iPad needs the local pairing token once. On the laptop open <strong>bridge/ipad-url.txt</strong> (or the token field in config.local.json), then enter the token below. It stays on your private LAN.</p>' +
    '<form method="GET" action="/"><label for="t">PAIRING TOKEN</label><input id="t" name="t" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus><button type="submit">Open deck</button></form>' +
    '</div></div></body></html>'
  );
}

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const pathname = u.pathname;
    if (pathname !== '/ws' && pathname !== '/phone/frame.jpg') console.log('[http] ' + String((req.socket && req.socket.remoteAddress) || '?').replace('::ffff:', '') + ' ' + req.method + ' ' + pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }
    if (pathname === '/api/info') {
      const body = JSON.stringify({ bridge: true, version: '0.2.0', build: BUILD });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' });
      if (req.method === 'HEAD') res.end(); else res.end(body);
      return;
    }
    if (pathname === '/phone/frame.jpg') {
      if (!isAuthorized(req)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('Unauthorized');
        return;
      }
      const frame = phone ? phone.getFrame() : null;
      if (!frame) {
        res.writeHead(204, { 'Cache-Control': 'no-store', 'Content-Length': '0' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': frame.buffer.length, 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') res.end(); else res.end(frame.buffer);
      return;
    }
    let rel = decodeURIComponent(pathname);
    if (rel === '/') rel = '/index.html';
    const target = path.resolve(APP_DIR, '.' + rel);
    if (target !== APP_DIR && !target.startsWith(APP_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const isPage = /\.html$/i.test(target);
    if (isPage && !isAuthorized(req)) {
      const body = pairingPage(!!u.searchParams.get('t'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' });
      if (req.method === 'HEAD') res.end(); else res.end(body);
      return;
    }
    fs.stat(target, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
      const headers = {
        'Content-Type': type,
        'Content-Length': st.size,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      };
      if (isPage) headers['Set-Cookie'] = tokenCookie();
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(target).pipe(res);
    });
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error');
  }
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { socket.destroy(); return; }
  if (pathname !== '/ws') { socket.destroy(); return; }
  if (!isAuthorized(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

/* ——— start ——— */

phone = createPhoneLink(cfg, {
  onState: (s) => {
    phoneInfo.connected = !!s.connected;
    phoneInfo.error = s.error || null;
    broadcastState();
  },
  onFrame: (f) => {
    broadcast({
      type: 'phoneFrame',
      seq: f.seq,
      width: f.width,
      height: f.height,
      screenWidth: f.screenWidth,
      screenHeight: f.screenHeight
    });
  }
});

connectObs();
setInterval(pollObs, 500);
const MEDIA_POLL_MS = Number.isFinite(Number(process.env.ASHUA_MEDIA_POLL_MS)) && Number(process.env.ASHUA_MEDIA_POLL_MS) >= 200
  ? Math.min(30000, Number(process.env.ASHUA_MEDIA_POLL_MS))
  : (MEDIA_TEST_FAKE ? 400 : 1000);
setInterval(() => {
  if (wss.clients.size > 0) pollMediaSources(false).catch(() => {});
}, MEDIA_POLL_MS);
phone.start();
if (control.enabled) {
  refreshControl(false).catch(() => {});
  setInterval(() => {
    if (wss.clients.size > 0) refreshControl(false).catch(() => {});
  }, 4000);
}

server.listen(PORT, HOST, () => {
  const url = 'http://' + HOST + ':' + PORT + '/?t=' + TOKEN + '&v=' + BUILD;
  if (!process.env.ASHUA_DECK_CONFIG) {
    try { fs.writeFileSync(path.join(BRIDGE_DIR, 'ipad-url.txt'), url + '\n'); } catch (e) {}
  }
  console.log('[bridge] A-DECK bridge listening on http://' + HOST + ':' + PORT + '/');
  console.log('[bridge] Pairing URL is saved in bridge/ipad-url.txt (token not printed).');
  console.log('[bridge] OBS: ' + OBS_URL + ' · audio: ' + AUDIO_SOURCE + ' · scenes: ' + SCENES.join(', '));
  console.log('[bridge] Private LAN only. Ctrl+C to stop.');
});

function shutdown() {
  try { phone && phone.stop(); } catch (e) {}
  try { obs.socket && obs.socket.close(); } catch (e) {}
  try { server.close(); } catch (e) {}
  setTimeout(() => process.exit(0), 200);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
