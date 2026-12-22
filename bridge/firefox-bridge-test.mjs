// Isolated real-bridge integration test for Firefox audio extras + dispatch and Obsidian regression.
// Spawns a temporary bridge child on a free port with ASHUA_DECK_CONFIG; never touches port 8787.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BRIDGE_DIR, '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function track(ws) {
  const messages = [];
  const listeners = [];
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    messages.push(msg);
    for (const fn of listeners.slice()) fn(msg);
  });
  function wait(pred, timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
        reject(new Error('timeout waiting for bridge message'));
      }, timeoutMs || 20000);
      function fn(msg) {
        if (done || !pred(msg)) return;
        done = true;
        clearTimeout(timer);
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
        resolve(msg);
      }
      listeners.push(fn);
    });
  }
  return { messages, wait };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ashua-ff-bridge-'));
const port = await freePort();
const token = crypto.randomBytes(24).toString('hex');
const configPath = path.join(tempDir, 'config.json');
const obsidianPath = path.join(tempDir, 'obsidian.json');
const logPath = path.join(tempDir, 'bridge.log');
fs.writeFileSync(configPath, JSON.stringify({
  bindHost: '127.0.0.1',
  port,
  token,
  obs: {
    url: 'ws://localhost:1',
    password: 'isolated-test-only-not-a-real-password',
    audioSource: 'Mic/Aux 2',
    cameraSource: 'Video Capture Device',
    scenes: ['S1', 'S2', 'S3', 'S4']
  },
  tools: {
    adb: path.join(tempDir, 'missing-adb.exe'),
    scrcpy: path.join(tempDir, 'missing-scrcpy.exe')
  },
  deckUrl: 'http://127.0.0.1:' + port + '/',
  control: {
    apps: {
      firefox: { processes: ['firefox'], launch: 'C:\\Windows\\System32\\notepad.exe', args: [] }
    }
  }
}, null, 2));
fs.writeFileSync(obsidianPath, JSON.stringify({
  vaults: { fixture: { path: path.join(tempDir, 'AshuaFixtureVault'), open: true, ts: Date.now() } }
}, null, 2));

const logStream = fs.createWriteStream(logPath, { flags: 'a' });
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: BRIDGE_DIR,
  env: Object.assign({}, process.env, {
    ASHUA_DECK_CONFIG: configPath,
    ASHUA_OBSIDIAN_CONFIG: obsidianPath
  }),
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);

let ws = null;
try {
  let up = false;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('isolated bridge exited early; log=' + logPath);
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/api/info');
      if (res.ok) { up = true; break; }
    } catch (e) {}
    await delay(100);
  }
  if (!up) throw new Error('isolated bridge did not start; log=' + logPath);

  ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?t=' + token);
  const tracker = track(ws);
  const initialState = tracker.wait((m) => m.type === 'controlState' && m.bridge === true
    && m.extras && m.extras.firefox && typeof m.extras.firefox.session === 'boolean'
    && m.extras.obsidian && Array.isArray(m.extras.obsidian.vaults)
    && m.extras.obsidian.vaults.some((v) => v.name === 'AshuaFixtureVault' && v.active === true));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const initial = await initialState;
  const before = initial.extras.firefox;
  assert.ok(before.session === true || before.session === false);
  assert.ok(before.muted === true || before.muted === false || before.muted === null);
  assert.equal(before.session ? typeof before.muted : before.muted, before.session ? 'boolean' : null);
  assert.ok(Array.isArray(initial.apps));
  console.log('ok - isolated controlState extras: firefox=' + JSON.stringify(before) + ' obsidianFixture=AshuaFixtureVault');

  const auditPath = path.join(ROOT, 'logs', 'bridge-audit.log');
  let expectedLastResult = null;
  if (before.session && before.muted === false) {
    const beforeIndex = tracker.messages.length;
    const toggledP = tracker.wait((m) => m.type === 'controlResult' && m.appId === 'firefox' && m.act === 'mute');
    ws.send(JSON.stringify({ type: 'controlDispatch', app: 'firefox', act: 'mute' }));
    const toggled = await toggledP;
    assert.equal(toggled.ok, true);
    assert.equal(toggled.result, 'MUTED');
    assert.equal(toggled.muted, true);
    assert.equal(toggled.session, true);
    assert.equal(toggled.extras.firefox.muted, true);
    assert.equal(toggled.extras.firefox.session, true);
    const during = tracker.messages.slice(beforeIndex);
    const refreshed = during.filter((m) => m.type === 'controlState' && m.extras && m.extras.firefox);
    assert.ok(refreshed.some((m) => m.extras.firefox.muted === true && m.extras.firefox.session === true));
    console.log('ok - firefox mute dispatch: ' + JSON.stringify({ ok: toggled.ok, result: toggled.result, muted: toggled.muted, extras: toggled.extras.firefox }));

    const restoredP = tracker.wait((m) => m.type === 'controlResult' && m.appId === 'firefox' && m.act === 'mute');
    ws.send(JSON.stringify({ type: 'controlDispatch', app: 'firefox', act: 'mute' }));
    const restored = await restoredP;
    assert.equal(restored.ok, true);
    assert.equal(restored.result, 'UNMUTED');
    assert.equal(restored.muted, false);
    assert.equal(restored.session, true);
    assert.equal(restored.extras.firefox.muted, false);
    assert.equal(restored.extras.firefox.session, true);
    console.log('ok - firefox unmute restore: ' + JSON.stringify({ ok: restored.ok, result: restored.result, muted: restored.muted, extras: restored.extras.firefox }));
    expectedLastResult = restored.result;
  } else if (before.session) {
    console.log('skip - live firefox toggle left untouched because session was already muted');
  } else {
    const noSessionP = tracker.wait((m) => m.type === 'controlResult' && m.appId === 'firefox' && m.act === 'mute');
    ws.send(JSON.stringify({ type: 'controlDispatch', app: 'firefox', act: 'mute' }));
    const noSession = await noSessionP;
    assert.equal(noSession.ok, false);
    assert.equal(noSession.result, 'NO_AUDIO_SESSION');
    assert.equal(noSession.muted, null);
    assert.equal(noSession.session, false);
    assert.equal(noSession.extras.firefox.muted, null);
    assert.equal(noSession.extras.firefox.session, false);
    console.log('ok - firefox no-session dispatch: ' + JSON.stringify({ ok: noSession.ok, result: noSession.result, extras: noSession.extras.firefox }));
    expectedLastResult = noSession.result;
  }

  const obsP = tracker.wait((m) => m.type === 'controlResult' && m.appId === 'obsidian' && m.act === 'openVault');
  ws.send(JSON.stringify({ type: 'controlDispatch', app: 'obsidian', act: 'openVault', value: '__ashua_missing_fixture_vault__' }));
  const obs = await obsP;
  assert.equal(obs.ok, false);
  assert.equal(obs.result, 'UNKNOWN_VAULT');
  assert.equal(obs.value, '');
  assert.ok(Array.isArray(obs.extras.obsidian.vaults) && obs.extras.obsidian.vaults.some((v) => v.name === 'AshuaFixtureVault' && v.active === true));
  assert.ok(obs.extras.firefox && typeof obs.extras.firefox.session === 'boolean');
  console.log('ok - obsidian openVault branch unchanged: UNKNOWN_VAULT with fixture vaults intact');

  if (expectedLastResult && fs.existsSync(auditPath)) {
    const entries = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter((entry) => entry && entry.event === 'controlDispatch' && entry.detail && entry.detail.app === 'firefox' && entry.detail.act === 'mute');
    const last = entries[entries.length - 1];
    assert.ok(last, 'expected firefox controlDispatch audit entry');
    assert.deepEqual(Object.keys(last.detail).sort(), ['act', 'app', 'ok', 'result']);
    assert.equal(last.detail.result, expectedLastResult);
    console.log('ok - audit detail keys: ' + Object.keys(last.detail).sort().join(',') + ' result=' + last.detail.result);
  }

  console.log('firefox bridge integration: PASS (temp log ' + logPath + ')');
} catch (err) {
  console.error('firefox bridge integration: FAIL - ' + (err && err.message ? err.message : String(err)));
  console.error('bridge log: ' + logPath);
  process.exitCode = 1;
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  if (child.exitCode === null) {
    try { child.kill(); } catch (e) {}
    await Promise.race([once(child, 'exit'), delay(2500)]);
    if (child.exitCode === null) {
      try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
    }
  }
  try { logStream.end(); } catch (e) {}
}
