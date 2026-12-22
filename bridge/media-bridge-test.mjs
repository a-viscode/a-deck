// Isolated real-bridge WS integration test for MEDIA keys + master volume.
// Spawns temporary bridge children on free ports with ASHUA_DECK_CONFIG; never touches port 8787.
// Fake-helper bridge exercises dispatch/clamp/coalescing; the real-helper bridge only reads volume
// and sends an invalid action, so no real media key is fired and the user's volume is never changed.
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
let checks = 0;
function ok(label) { checks++; console.log('ok - ' + label); }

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
  function wait(pred, timeoutMs, from) {
    return new Promise((resolve, reject) => {
      let done = false;
      const start = typeof from === 'number' ? from : messages.length;
      const hit = messages.slice(start).find(pred);
      if (hit) { resolve(hit); return; }
      function fn(msg) {
        if (done || !pred(msg)) return;
        done = true;
        clearTimeout(timer);
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
        resolve(msg);
      }
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
        reject(new Error('timeout waiting for bridge message'));
      }, timeoutMs || 20000);
      listeners.push(fn);
    });
  }
  return { messages, wait };
}

async function startBridge(label, extraEnv) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ashua-media-bridge-'));
  const port = await freePort();
  const token = crypto.randomBytes(24).toString('hex');
  const configPath = path.join(tempDir, 'config.json');
  const logPath = path.join(tempDir, label + '.log');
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
    deckUrl: 'http://127.0.0.1:' + port + '/'
  }, null, 2));
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: BRIDGE_DIR,
    env: Object.assign({}, process.env, { ASHUA_DECK_CONFIG: configPath }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);

  let up = false;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(label + ' bridge exited early; log=' + logPath);
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/api/info');
      if (res.ok) { up = true; break; }
    } catch (e) {}
    await delay(100);
  }
  if (!up) throw new Error(label + ' bridge did not start; log=' + logPath);

  async function stop() {
    if (child.exitCode === null) {
      try { child.kill(); } catch (e) {}
      await Promise.race([once(child, 'exit'), delay(2500)]);
      if (child.exitCode === null) {
        try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
      }
    }
    try { logStream.end(); } catch (e) {}
  }
  return { port, token, logPath, stop };
}

async function connect(port, token) {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?t=' + token);
  const tracker = track(ws);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, tracker };
}

const startedAt = new Date().toISOString();

/* ——— 1. Fake-helper bridge: mediaKey/mediaVolume dispatch, validation, clamp, coalescing ——— */
{
  const bridge = await startBridge('fake', { ASHUA_MEDIA_TEST_FAKE: '1' });
  let ws = null;
  try {
    const conn = await connect(bridge.port, bridge.token);
    ws = conn.ws;
    const tracker = conn.tracker;

    const initial = await tracker.wait((m) => m.type === 'mediaState', 15000, 0);
    assert.deepEqual(initial, { type: 'mediaState', volume: 50, ok: true, result: 'VOLUME_READ' });
    ok('fake connect mediaState: volume=50 ok=true result=VOLUME_READ');

    ws.send('not json');
    ws.send(JSON.stringify(null));
    ws.send(JSON.stringify({ type: 'unknownType', value: 1 }));
    await delay(150);
    assert.equal(ws.readyState, WebSocket.OPEN);
    ok('malformed JSON / null / unknown type ignored without crashing');

    let from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaKey', action: 'rewind' }));
    const badKey = await tracker.wait((m) => m.type === 'mediaResult', 10000, from);
    assert.deepEqual(badKey, { type: 'mediaResult', action: 'rewind', ok: false, result: 'UNKNOWN_MEDIA_ACTION' });
    const badKeyNotice = tracker.messages.slice(from).find((m) => m.type === 'notice');
    assert.equal(badKeyNotice.message, 'Media: UNKNOWN_MEDIA_ACTION');
    ok('invalid mediaKey -> mediaResult UNKNOWN_MEDIA_ACTION + notice');

    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaKey', action: { bad: true } }));
    const noAction = await tracker.wait((m) => m.type === 'mediaResult', 10000, from);
    assert.deepEqual(noAction, { type: 'mediaResult', action: '', ok: false, result: 'UNKNOWN_MEDIA_ACTION' });
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaKey' }));
    const missingAction = await tracker.wait((m) => m.type === 'mediaResult', 10000, from);
    assert.deepEqual(missingAction, { type: 'mediaResult', action: '', ok: false, result: 'UNKNOWN_MEDIA_ACTION' });
    ok('non-string / missing mediaKey action -> failed mediaResult with empty action');

    for (const value of ['50; calc', null, true, [50], { v: 50 }]) {
      from = tracker.messages.length;
      ws.send(JSON.stringify({ type: 'mediaVolume', value }));
      const invalid = await tracker.wait((m) => m.type === 'mediaState', 10000, from);
      assert.deepEqual(invalid, { type: 'mediaState', volume: null, ok: false, result: 'INVALID_VOLUME' }, 'value=' + JSON.stringify(value));
    }
    ok('malformed mediaVolume values -> mediaState INVALID_VOLUME (volume=null)');

    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'controlStatus' }));
    const afterBad = await tracker.wait((m) => m.type === 'mediaState', 10000, from);
    assert.deepEqual(afterBad, { type: 'mediaState', volume: 50, ok: true, result: 'VOLUME_READ' });
    ok('server still healthy after bad input: controlStatus re-reads volume=50');

    for (const action of ['prev', 'playPause', 'next']) {
      from = tracker.messages.length;
      ws.send(JSON.stringify({ type: 'mediaKey', action }));
      const result = await tracker.wait((m) => m.type === 'mediaResult', 10000, from);
      assert.deepEqual(result, { type: 'mediaResult', action, ok: true, result: 'MEDIA_KEY_SENT' });
      const notices = tracker.messages.slice(from).filter((m) => m.type === 'notice');
      assert.equal(notices.length, 0);
    }
    ok('mediaKey prev/playPause/next -> mediaResult MEDIA_KEY_SENT (no notice)');

    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaVolume', value: 250 }));
    assert.deepEqual(await tracker.wait((m) => m.type === 'mediaState', 10000, from), { type: 'mediaState', volume: 100, ok: true, result: 'VOLUME_SET' });
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaVolume', value: -5 }));
    assert.deepEqual(await tracker.wait((m) => m.type === 'mediaState', 10000, from), { type: 'mediaState', volume: 0, ok: true, result: 'VOLUME_SET' });
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaVolume', value: 37.6 }));
    assert.deepEqual(await tracker.wait((m) => m.type === 'mediaState', 10000, from), { type: 'mediaState', volume: 38, ok: true, result: 'VOLUME_SET' });
    ok('mediaVolume clamps: 250->100, -5->0, 37.6->38');

    from = tracker.messages.length;
    for (const value of [10, 20, 30, 40]) ws.send(JSON.stringify({ type: 'mediaVolume', value }));
    await tracker.wait((m) => m.type === 'mediaState' && m.volume === 40, 10000, from);
    await delay(250);
    const coalesced = tracker.messages.slice(from).filter((m) => m.type === 'mediaState' && m.result === 'VOLUME_SET');
    assert.deepEqual(coalesced.map((m) => m.volume), [10, 40]);
    ok('rapid mediaVolume writes coalesce last-write-wins: [10,20,30,40] -> [10,40]');

    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'controlStatus' }));
    const refresh = await tracker.wait((m) => m.type === 'mediaState', 10000, from);
    assert.deepEqual(refresh, { type: 'mediaState', volume: 40, ok: true, result: 'VOLUME_READ' });
    ok('controlStatus sends current real-volume mediaState to the client (fake backend=40)');

    const auditPath = path.join(ROOT, 'logs', 'bridge-audit.log');
    assert.ok(fs.existsSync(auditPath), 'audit log exists');
    const entries = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter((entry) => entry && entry.ts >= startedAt);
    const keyEntries = entries.filter((e) => e.event === 'mediaKey');
    const volEntries = entries.filter((e) => e.event === 'mediaVolume');
    assert.ok(keyEntries.some((e) => e.detail.action === 'playPause' && e.detail.ok === true && e.detail.result === 'MEDIA_KEY_SENT'));
    assert.ok(keyEntries.some((e) => e.detail.action === 'rewind' && e.detail.ok === false && e.detail.result === 'UNKNOWN_MEDIA_ACTION'));
    assert.ok(volEntries.some((e) => e.detail.value === 40 && e.detail.ok === true && e.detail.result === 'VOLUME_SET'));
    assert.ok(volEntries.some((e) => e.detail.value === null && e.detail.ok === false && e.detail.result === 'INVALID_VOLUME'));
    for (const e of keyEntries) assert.deepEqual(Object.keys(e.detail).sort(), ['action', 'ok', 'result']);
    for (const e of volEntries) assert.deepEqual(Object.keys(e.detail).sort(), ['ok', 'result', 'value']);
    ok('audit entries recorded for mediaKey/mediaVolume with expected detail keys');

    /* ——— Static cache headers + /api/info build on the real bridge ——— */
    const jsRes = await fetch('http://127.0.0.1:' + bridge.port + '/topdeck.js');
    assert.equal(jsRes.status, 200, 'topdeck.js status');
    const jsCache = jsRes.headers.get('cache-control') || '';
    assert.ok(jsCache.includes('no-store'), 'topdeck.js cache-control has no-store: ' + jsCache);
    assert.equal(jsRes.headers.get('pragma'), 'no-cache', 'topdeck.js pragma');
    assert.equal(jsRes.headers.get('expires'), '0', 'topdeck.js expires');
    await jsRes.arrayBuffer();
    const infoRes = await fetch('http://127.0.0.1:' + bridge.port + '/api/info');
    assert.equal(infoRes.status, 200, 'api/info status');
    assert.ok((infoRes.headers.get('cache-control') || '').includes('no-store'), 'api/info cache-control has no-store');
    assert.equal(infoRes.headers.get('pragma'), 'no-cache', 'api/info pragma');
    assert.equal(infoRes.headers.get('expires'), '0', 'api/info expires');
    const info = await infoRes.json();
    assert.equal(info.bridge, true, 'api/info bridge');
    assert.equal(info.version, '0.2.0', 'api/info version');
    assert.equal(info.build, '20261222b2', 'api/info build');
    const pairRes = await fetch('http://127.0.0.1:' + bridge.port + '/');
    assert.equal(pairRes.status, 200, 'pairing page status');
    assert.ok((pairRes.headers.get('cache-control') || '').includes('no-store'), 'pairing page cache-control has no-store');
    assert.equal(pairRes.headers.get('pragma'), 'no-cache', 'pairing page pragma');
    assert.equal(pairRes.headers.get('expires'), '0', 'pairing page expires');
    await pairRes.arrayBuffer();
    ok('real bridge /topdeck.js + /api/info + pairing page send no-store/no-cache/must-revalidate with Pragma no-cache and Expires 0; /api/info build=20261222b2');

    /* ——— New MEDIA sources contract (fake seam) ——— */
    const sourcesWithRows = (msgs, from) => msgs.slice(from).filter((m) => m.type === 'mediaSources' && Array.isArray(m.sources) && m.sources.length === 3);
    let srcFrom = 0;
    let srcMsg = await tracker.wait((m) => m.type === 'mediaSources' && Array.isArray(m.sources) && m.sources.length === 3, 15000, 0);
    assert.deepEqual(srcMsg.sources.map((s) => s.id), ['firefox', 'spotify', 'vlc']);
    assert.equal(srcMsg.selected, 'spotify', 'playing fake source auto-selected');
    const ffRow = srcMsg.sources[0];
    const spRow = srcMsg.sources[1];
    const vlcRow = srcMsg.sources[2];
    assert.equal(ffRow.title, 'WW2\'s BEST Soldiers...');
    assert.equal(ffRow.artist, 'Historically');
    assert.equal(ffRow.status, 'paused');
    assert.equal(ffRow.hasArt, false);
    assert.equal(spRow.title, 'I can’t be high around you anymore');
    assert.equal(spRow.artist, 'FLO');
    assert.equal(spRow.album, 'THERAPY AT THE CLUB');
    assert.equal(spRow.status, 'playing');
    assert.equal(spRow.hasArt, true);
    assert.ok(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(spRow.art || ''), 'spotify art data URL on first send');
    assert.equal(vlcRow.file, '2026-12-21 23-19-11.mp4');
    assert.equal(vlcRow.title, '2026-12-21 23-19-11.mp4');
    assert.deepEqual(srcMsg.volumes, { firefox: 70, spotify: 55, vlc: 40 });
    ok('mediaSources initial: ordered firefox/spotify/vlc, selected spotify, fields + art + per-app volumes');

    // Art cache: controlStatus resends the state but not identical art; a fresh client gets art once.
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'controlStatus' }));
    const afterStatus = await tracker.wait((m) => m.type === 'mediaSources' && m.sources.length === 3, 10000, from);
    const cachedSpotify = afterStatus.sources.find((s) => s.id === 'spotify');
    assert.equal(cachedSpotify.hasArt, true);
    assert.equal('art' in cachedSpotify, false, 'identical art not resent to the same client');
    const second = await connect(bridge.port, bridge.token);
    try {
      const secondSources = await second.tracker.wait((m) => m.type === 'mediaSources' && m.sources.length === 3, 10000, 0);
      const secondSpotify = secondSources.sources.find((s) => s.id === 'spotify');
      assert.equal(secondSpotify.hasArt, true);
      assert.ok((secondSpotify.art || '').indexOf('data:image/png;base64,') === 0, 'new client receives art once');
    } finally {
      second.ws.close();
    }
    ok('art cache: no resend of identical art on repeat state; fresh client receives art');

    // Selection + invalid selection.
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceSelect', app: 'firefox' }));
    const selectResult = await tracker.wait((m) => m.type === 'mediaSourceSelectResult', 10000, from);
    assert.deepEqual(selectResult, { type: 'mediaSourceSelectResult', app: 'firefox', ok: true, result: 'SOURCE_SELECTED' });
    const selectedMsg = await tracker.wait((m) => m.type === 'mediaSources' && m.selected === 'firefox', 10000, from);
    assert.equal(selectedMsg.selected, 'firefox');
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceSelect', app: 'chrome' }));
    const badSelect = await tracker.wait((m) => m.type === 'mediaSourceSelectResult', 10000, from);
    assert.deepEqual(badSelect, { type: 'mediaSourceSelectResult', app: '', ok: false, result: 'UNKNOWN_MEDIA_SOURCE' });
    assert.equal(tracker.messages.slice(from).some((m) => m.type === 'notice' && m.message === 'Media: UNKNOWN_MEDIA_SOURCE'), true);
    ok('mediaSourceSelect: valid app selects; invalid app rejected with UNKNOWN_MEDIA_SOURCE + notice');

    // Selected-source transport routing: SMTC for Firefox, targeted VLC window for VLC (never global keys).
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', app: 'firefox', action: 'playPause' }));
    const smtcResult = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(smtcResult, { type: 'mediaSourceResult', app: 'firefox', action: 'playPause', ok: true, result: 'SMTC_SENT', via: 'smtc' });
    assert.equal(tracker.messages.slice(from).some((m) => m.type === 'mediaResult'), false, 'source key does not use legacy mediaResult');
    const vlcMark = new Date().toISOString();
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', app: 'vlc', action: 'playPause' }));
    const vlcPlay = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(vlcPlay, { type: 'mediaSourceResult', app: 'vlc', action: 'playPause', ok: true, result: 'VLC_KEY_SENT', via: 'vlc-window' });
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', app: 'vlc', action: 'next' }));
    const vlcNext = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(vlcNext, { type: 'mediaSourceResult', app: 'vlc', action: 'next', ok: true, result: 'VLC_KEY_SENT', via: 'vlc-window' });
    assert.equal(tracker.messages.slice(from).some((m) => m.type === 'mediaResult'), false, 'VLC targeted send does not use legacy mediaResult');
    await delay(120);
    const vlcAudit = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter((entry) => entry && entry.ts >= vlcMark);
    assert.equal(vlcAudit.some((e) => e.event === 'fakeKey'), false, 'VLC targeted send never fired the global media key path');
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', app: 'spotify', action: 'rewind' }));
    const badSourceKey = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(badSourceKey, { type: 'mediaSourceResult', app: 'spotify', action: 'rewind', ok: false, result: 'UNKNOWN_MEDIA_ACTION', via: 'none' });
    // Implicit app uses the selected source.
    ws.send(JSON.stringify({ type: 'mediaSourceSelect', app: 'spotify' }));
    await tracker.wait((m) => m.type === 'mediaSources' && m.selected === 'spotify', 10000, tracker.messages.length - 1);
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', action: 'prev' }));
    const implicit = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(implicit, { type: 'mediaSourceResult', app: 'spotify', action: 'prev', ok: true, result: 'SMTC_SENT', via: 'smtc' });
    ok('mediaSourceKey: SMTC for Firefox, VLC targeted VLC_KEY_SENT via vlc-window (no global key), invalid action rejected, omitted app uses selection');

    // Per-app volume: read/write/clamp, isolation, validation, coalescing.
    const waitVolume = async (app, expectValue) => {
      const start = tracker.messages.length;
      ws.send(JSON.stringify({ type: 'mediaSourceVolume', app, value: expectValue }));
      const res = await tracker.wait((m) => m.type === 'mediaSourceVolumeResult' && m.app === app, 10000, start);
      const rows = await tracker.wait((m) => m.type === 'mediaSources' && m.volumes && m.volumes[app] === res.value, 10000, start);
      return { res, rows };
    };
    let vr = await waitVolume('spotify', 55);
    assert.deepEqual(vr.res, { type: 'mediaSourceVolumeResult', app: 'spotify', value: 55, ok: true, result: 'VOLUME_SET' });
    assert.deepEqual(vr.rows.volumes, { firefox: 70, spotify: 55, vlc: 40 });
    vr = await waitVolume('firefox', 250);
    assert.equal(vr.res.value, 100);
    vr = await waitVolume('firefox', -5);
    assert.equal(vr.res.value, 0);
    vr = await waitVolume('firefox', 37.6);
    assert.equal(vr.res.value, 38);
    assert.deepEqual(vr.rows.volumes, { firefox: 38, spotify: 55, vlc: 40 }, 'only firefox changed');
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceVolume', app: 'chrome', value: 50 }));
    const badApp = await tracker.wait((m) => m.type === 'mediaSourceVolumeResult', 10000, from);
    assert.deepEqual(badApp, { type: 'mediaSourceVolumeResult', app: 'chrome', value: null, ok: false, result: 'UNKNOWN_MEDIA_SOURCE' });
    from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceVolume', app: 'spotify', value: '50' }));
    const badVal = await tracker.wait((m) => m.type === 'mediaSourceVolumeResult', 10000, from);
    assert.deepEqual(badVal, { type: 'mediaSourceVolumeResult', app: 'spotify', value: null, ok: false, result: 'INVALID_VOLUME' });
    from = tracker.messages.length;
    for (const value of [10, 20, 30, 40]) ws.send(JSON.stringify({ type: 'mediaSourceVolume', app: 'vlc', value }));
    await tracker.wait((m) => m.type === 'mediaSourceVolumeResult' && m.app === 'vlc' && m.value === 40, 10000, from);
    await delay(300);
    const coalescedSource = tracker.messages.slice(from).filter((m) => m.type === 'mediaSourceVolumeResult' && m.app === 'vlc');
    assert.deepEqual(coalescedSource.map((m) => m.value), [10, 40], 'per-app writes coalesce last-write-wins');
    ok('mediaSourceVolume: per-app read/write/clamp/isolation, invalid app/value rejected, rapid writes coalesce');

    // New audit entries keep their expected detail keys.
    const newEntries = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter((entry) => entry && entry.ts >= startedAt);
    const sourceKeyEntries = newEntries.filter((e) => e.event === 'mediaSourceKey');
    assert.ok(sourceKeyEntries.some((e) => e.detail.app === 'firefox' && e.detail.result === 'SMTC_SENT' && e.detail.via === 'smtc'));
    assert.ok(sourceKeyEntries.some((e) => e.detail.app === 'vlc' && e.detail.result === 'VLC_KEY_SENT' && e.detail.via === 'vlc-window'));
    for (const e of sourceKeyEntries) assert.deepEqual(Object.keys(e.detail).sort(), ['action', 'app', 'ok', 'result', 'via']);
    const sourceVolEntries = newEntries.filter((e) => e.event === 'mediaSourceVolume');
    assert.ok(sourceVolEntries.some((e) => e.detail.app === 'spotify' && e.detail.value === 55 && e.detail.ok === true));
    for (const e of sourceVolEntries) assert.deepEqual(Object.keys(e.detail).sort(), ['app', 'ok', 'result', 'value']);
    ok('audit entries recorded for mediaSourceKey / mediaSourceVolume with expected detail keys');

    ws.close();
    ws.close();
    ws = null;
  } catch (err) {
    console.error('fake helper section: FAIL - ' + (err && err.message ? err.message : String(err)));
    console.error('bridge log: ' + bridge.logPath);
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    await bridge.stop();
  }
}

/* ——— 2. Real-helper bridge: real master volume on connect; invalid action only (no real keys/writes) ——— */
if (process.exitCode !== 1) {
  const bridge = await startBridge('real', {});
  let ws = null;
  try {
    const conn = await connect(bridge.port, bridge.token);
    ws = conn.ws;
    const tracker = conn.tracker;
    const state = await tracker.wait((m) => m.type === 'mediaState', 30000, 0);
    console.log('real connect mediaState: ' + JSON.stringify(state));
    assert.equal(state.ok, true, 'real volume read failed: ' + JSON.stringify(state));
    assert.equal(state.result, 'VOLUME_READ');
    assert.ok(Number.isInteger(state.volume) && state.volume >= 0 && state.volume <= 100);
    ok('real helper on connect -> mediaState volume=' + state.volume + ' ok=true VOLUME_READ');

    const from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaKey', action: 'not-an-action' }));
    const rejected = await tracker.wait((m) => m.type === 'mediaResult', 10000, from);
    assert.deepEqual(rejected, { type: 'mediaResult', action: 'not-an-action', ok: false, result: 'UNKNOWN_MEDIA_ACTION' });
    ok('real helper invalid mediaKey rejected without firing any OS key');

    ws.close();
    ws = null;
  } catch (err) {
    console.error('real helper section: FAIL - ' + (err && err.message ? err.message : String(err)));
    console.error('bridge log: ' + bridge.logPath);
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    await bridge.stop();
  }
}

/* ——— 3. Fake seam: VLC unavailable must NEVER fall back to global media keys ——— */
if (process.exitCode !== 1) {
  const sectionStart = new Date().toISOString();
  const auditPath = path.join(ROOT, 'logs', 'bridge-audit.log');
  const bridge = await startBridge('fake-vlc-down', { ASHUA_MEDIA_TEST_FAKE: '1', ASHUA_MEDIA_TEST_FAKE_VLC_UNAVAILABLE: '1' });
  let ws = null;
  try {
    const conn = await connect(bridge.port, bridge.token);
    ws = conn.ws;
    const tracker = conn.tracker;
    await tracker.wait((m) => m.type === 'mediaSources' && Array.isArray(m.sources) && m.sources.length === 3, 15000, 0);
    const from = tracker.messages.length;
    ws.send(JSON.stringify({ type: 'mediaSourceKey', app: 'vlc', action: 'playPause' }));
    const down = await tracker.wait((m) => m.type === 'mediaSourceResult', 10000, from);
    assert.deepEqual(down, { type: 'mediaSourceResult', app: 'vlc', action: 'playPause', ok: false, result: 'VLC_UNAVAILABLE', via: 'vlc-window' });
    assert.equal(tracker.messages.slice(from).some((m) => m.type === 'mediaResult'), false, 'no legacy mediaResult on VLC failure');
    await delay(150);
    const entries = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter((entry) => entry && entry.ts >= sectionStart);
    assert.equal(entries.some((e) => e.event === 'fakeKey'), false, 'VLC failure never fired a global media key');
    assert.ok(entries.some((e) => e.event === 'mediaSourceKey' && e.detail.app === 'vlc' && e.detail.result === 'VLC_UNAVAILABLE' && e.detail.via === 'vlc-window'));
    assert.equal(entries.some((e) => e.event === 'mediaSourceKey' && e.detail.app === 'vlc' && e.detail.via === 'key'), false);
    ok('VLC unavailable -> mediaSourceResult VLC_UNAVAILABLE via vlc-window; no global media-key fallback');
    ws.close();
    ws = null;
  } catch (err) {
    console.error('fake vlc-down section: FAIL - ' + (err && err.message ? err.message : String(err)));
    console.error('bridge log: ' + bridge.logPath);
    process.exitCode = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    await bridge.stop();
  }
}

if (!process.exitCode) console.log('media bridge integration: PASS (' + checks + ' checks)');
