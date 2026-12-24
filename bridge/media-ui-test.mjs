// Headless Chromium CDP check of the MEDIA tab in bridge mode + static demo at 1024x768.
// Deterministic mock bridge + static preview server, temp Chrome profile, no real media keys or volume.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BRIDGE_DIR, '..');
const APP_DIR = path.resolve(BRIDGE_DIR, '..', 'app');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SPOTIFY_ART = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nQAAAABJRU5ErkJggg==';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff'
};
let checks = 0;
function ok(label) { checks++; console.log('ok - ' + label); }

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
}

function appHandler(withInfo) {
  return (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/api/info') {
        if (!withInfo) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
        const body = JSON.stringify({ bridge: true, version: 'test' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      }
      let rel = decodeURIComponent(u.pathname);
      if (rel === '/') rel = '/index.html';
      const target = path.resolve(APP_DIR, '.' + rel);
      if (target !== APP_DIR && !target.startsWith(APP_DIR + path.sep)) { res.writeHead(403); res.end(); return; }
      fs.readFile(target, (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    } catch (e) { res.writeHead(500); res.end('error'); }
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

const liveServer = http.createServer(appHandler(true));
const wss = new WebSocketServer({ server: liveServer });
const livePort = await listen(liveServer);
let active = null;
const sent = [];
wss.on('connection', (ws) => {
  active = ws;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg) sent.push(msg);
  });
  ws.send(JSON.stringify({
    type: 'state', obsConnected: true, scenes: ['S1', 'S2', 'S3', 'S4'], sceneIndex: 0,
    gainDb: 0, gainMinDb: -12, gainMaxDb: 12, muted: false, recording: false, tallyMs: 0,
    cameraAvailable: true, cameraOn: true, meterLevel: 0, phoneConnected: false
  }));
  ws.send(JSON.stringify({ type: 'mediaState', volume: 37, ok: true, result: 'VOLUME_READ' }));
  ws.send(JSON.stringify(sourcesMsg({})));
});
function push(msg) {
  if (active && active.readyState === WebSocket.OPEN) active.send(JSON.stringify(msg));
}
const sentOf = (type) => sent.filter((m) => m.type === type);

// Builds a mediaSources message with the agreed fake rows.
function sourcesMsg(o) {
  o = o || {};
  const base = {
    firefox: { id: 'firefox', label: 'FIREFOX · YOUTUBE', title: "WW2's BEST Soldiers...", artist: 'Historically', album: '', file: '', status: 'paused', version: 1, hasArt: false },
    spotify: { id: 'spotify', label: 'SPOTIFY', title: 'I can’t be high around you anymore', artist: 'FLO', album: 'THERAPY AT THE CLUB', file: '', status: 'playing', version: 1, hasArt: true, art: SPOTIFY_ART },
    vlc: { id: 'vlc', label: 'VLC', title: '2026-12-21 23-19-11.mp4', artist: '', album: '', file: '2026-12-21 23-19-11.mp4', status: 'unknown', version: 1, hasArt: false }
  };
  const ids = o.ids || ['firefox', 'spotify', 'vlc'];
  const rows = o.rows || {};
  const sources = ids.map((id) => {
    const row = Object.assign({}, base[id], rows[id] || {});
    if (row.hasArt === false) delete row.art;
    return row;
  });
  const volumes = Object.assign({ firefox: 70, spotify: 55, vlc: 40 }, o.volumes || {});
  return {
    type: 'mediaSources', ok: o.ok === undefined ? true : o.ok, result: 'SOURCES_READ', rev: o.rev || 1,
    selected: o.selected === undefined ? 'spotify' : o.selected, sources: sources, volumes: volumes
  };
}

const staticServer = http.createServer(appHandler(false));
const staticPort = await listen(staticServer);
const debugPort = await freePort();
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ashua-media-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-background-networking', '--force-device-scale-factor=1',
  '--window-size=1024,768', '--remote-debugging-port=' + debugPort, '--remote-allow-origins=*',
  '--user-data-dir=' + profileDir, 'about:blank'
], { stdio: 'ignore', windowsHide: true });

let cdp = null;
let cdpId = 0;
const cdpPending = new Map();
const runtimeErrors = [];
try {
  let pageWsUrl = '';
  for (let i = 0; i < 120 && !pageWsUrl; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) pageWsUrl = page.webSocketDebuggerUrl;
    } catch (e) {}
    if (!pageWsUrl) await delay(100);
  }
  if (!pageWsUrl) throw new Error('Chrome DevTools endpoint did not become ready');
  cdp = new WebSocket(pageWsUrl);
  await new Promise((resolve, reject) => { cdp.once('open', resolve); cdp.once('error', reject); });
  cdp.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg.id && cdpPending.has(msg.id)) {
      const p = cdpPending.get(msg.id);
      cdpPending.delete(msg.id);
      if (msg.error) p.reject(new Error('CDP ' + msg.error.message)); else p.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push((msg.params && msg.params.exceptionDetails && msg.params.exceptionDetails.text) || 'exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
      runtimeErrors.push('console.error: ' + ((msg.params.args || []).map((a) => a.value || a.description || '').join(' ')));
    }
  });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++cdpId;
      cdpPending.set(id, { resolve, reject });
      cdp.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error('page evaluate failed: ' + (res.exceptionDetails.text || 'exception'));
    return res.result ? res.result.value : undefined;
  }
  async function waitUntil(expression, label, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 7000);
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await delay(60);
    }
    throw new Error('timeout waiting for ' + label + '; state=' + JSON.stringify(await panel().catch(() => null)));
  }
  async function waitSent(type, count, label, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 5000);
    while (Date.now() < deadline) {
      if (sentOf(type).length >= count) return;
      await delay(30);
    }
    throw new Error('timeout waiting for ' + label + '; sent=' + JSON.stringify(sent));
  }
  async function openMediaTab(url) {
    await send('Page.navigate', { url });
    await waitUntil("document.readyState === 'complete' && !!document.querySelector('[data-tab=\"media\"]')", 'page load');
    await evaluate("(function(){document.querySelector('[data-tab=\"media\"]').click(); return true;})()");
    await waitUntil("!!document.querySelector('.widget-nowPlaying') && !!document.querySelector('.widget-transport') && !!document.querySelector('.widget-slider') && !!document.querySelector('.widget-cues')", 'media tab');
  }
  async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(ROOT, 'logs', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    return file;
  }
  const panelExpr = `(function(){
    var np=document.querySelector('.widget-nowPlaying');
    var tr=document.querySelector('.widget-transport');
    var sl=document.querySelector('.widget-slider');
    var cu=document.querySelector('.widget-cues');
    if(!np||!tr||!sl||!cu) return null;
    var rows=Array.prototype.map.call(cu.querySelectorAll('[data-source-row]'),function(r){
      var sel=r.querySelector('[data-source-select]');
      var vs=r.querySelector('[data-hslider]');
      var img=r.querySelector('.src-art');
      return {
        id:r.getAttribute('data-source-row'),
        active:r.classList.contains('is-active'),
        pop:r.classList.contains('is-pop'),
        app:((r.querySelector('.src-app')||{}).textContent||''),
        title:((r.querySelector('.src-title')||{}).textContent||''),
        sub:((r.querySelector('.src-sub')||{}).textContent||''),
        hasArt:!!img,
        artSrc:img?img.getAttribute('src'):'',
        volReadout:((r.querySelector('[data-slider-readout]')||{}).textContent||''),
        volNow:vs?vs.getAttribute('aria-valuenow'):null,
        volValuetext:vs?vs.getAttribute('aria-valuetext'):null,
        fill:vs?((vs.querySelector('.hslider-fill')||{}).style||{}).width:null,
        playingDot:!!r.querySelector('.src-dot.is-playing'),
        pressed:sel?sel.getAttribute('aria-pressed'):null
      };
    });
    var btns=Array.prototype.map.call(tr.querySelectorAll('[data-transport]'),function(b){return {act:b.getAttribute('data-transport'),disabled:!!b.disabled,playingIcon:!!b.querySelector('.playing-icon')};});
    var slider=sl.querySelector('[data-hslider="playbackLevel"]');
    var nowImg=np.querySelector('.now-art');
    return {
      title:((np.querySelector('.now-title')||{}).textContent||''),
      kicker:((np.querySelector('.now-kicker')||{}).textContent||''),
      sub:((np.querySelector('.now-sub')||{}).textContent||''),
      meta:((np.querySelector('.now-meta')||{}).textContent||''),
      nowText:((np.querySelector('.now-body')||np).innerText||'').replace(/\\s+/g,' ').trim(),
      nowArt:nowImg?nowImg.getAttribute('src'):'',
      nowPop:!!np.querySelector('.now-body.is-pop'),
      hasProgress:!!np.querySelector('.progress'),
      hasTime:!!np.querySelector('.now-time'),
      transportMeta:((tr.querySelector('.transport-meta')||{}).textContent||''),
      buttons:btns,
      slider:{readout:((sl.querySelector('[data-slider-readout]')||{}).textContent||''),valuenow:slider?slider.getAttribute('aria-valuenow'):null,valuetext:slider?slider.getAttribute('aria-valuetext'):null,fill:slider?((slider.querySelector('.hslider-fill')||{}).style||{}).width:null},
      rows:rows,
      rowIds:rows.map(function(r){return r.id;}),
      cuesTitle:((cu.querySelector('.w-title')||{}).textContent||''),
      sourcesEmpty:((cu.querySelector('.src-empty-title')||{}).textContent||''),
      hasOutputs:!!document.querySelector('[data-seg-key="output"]') || /DESK BUS|STREAM BUS|OUTPUT/.test((cu.closest('.workspace')||document.body).innerText),
      footerLeft:((document.querySelector('[data-foot-left]')||{}).textContent||''),
      footerRight:((document.querySelector('[data-foot-right]')||{}).textContent||''),
      footCredit:((document.querySelector('.foot-credit')||{}).textContent||''),
      brandTop:((document.querySelector('.tb-brand b')||{}).textContent||''),
      brandSub:((document.querySelector('.tb-brand span')||{}).textContent||''),
      docTitle:document.title,
      homeTitle:((document.querySelector('meta[name="apple-mobile-web-app-title"]')||{}).getAttribute('content')||''),
      chip:((document.querySelector('[data-chip]')||{}).textContent||'')
    };
  })()`;
  const panel = () => evaluate(panelExpr);
  const rowById = (p, id) => p.rows.find((r) => r.id === id);
  const clickSel = (sel) => evaluate("(function(){var el=document.querySelector(" + JSON.stringify(sel) + ");if(!el) return false;el.click();return true;})()");
  const pressKeys = (sel, key, times) => evaluate("(function(){var el=document.querySelector(" + JSON.stringify(sel) + ");if(!el) return false;for(var i=0;i<" + times + ";i++)el.dispatchEvent(new KeyboardEvent('keydown',{key:" + JSON.stringify(key) + ",bubbles:true}));return true;})()");

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });

  /* ——— Bridge mode: mock bridge ——— */
  await openMediaTab('http://127.0.0.1:' + livePort + '/');
  await waitUntil("(function(){var r=document.querySelector('[data-slider-readout=\"playbackLevel\"]');return !!r && r.textContent==='37%' && (document.querySelector('[data-chip]')||{}).textContent==='BRIDGE LIVE' && document.querySelectorAll('[data-source-row]').length===3;})()", 'bridge media ready');
  let p = await panel();
  assert.equal(p.footerLeft, 'MEDIA · LIVE SOURCES · MASTER VOLUME');
  assert.equal(p.footerRight, 'TOP DECK · LIVE · BUILD 7');
  assert.equal(p.footCredit, 'by Project Ashua | A_Viscode');
  assert.equal(p.brandTop, 'A-DECK');
  assert.equal(p.brandSub, 'STUDIO');
  assert.equal(p.docTitle, 'A-DECK — Top Deck');
  assert.equal(p.homeTitle, 'A-DECK');
  assert.equal(p.chip, 'BRIDGE LIVE');
  assert.equal(p.cuesTitle, 'MEDIA SOURCES');
  assert.equal(p.kicker, 'NOW PLAYING · SPOTIFY');
  assert.equal(p.title, 'I can’t be high around you anymore');
  assert.equal(p.sub, 'FLO');
  assert.equal(p.meta, 'PLAYING · THERAPY AT THE CLUB');
  assert.equal(p.nowArt, SPOTIFY_ART);
  assert.equal(p.hasProgress, false);
  assert.equal(p.hasTime, false);
  assert.deepEqual(p.rowIds, ['firefox', 'spotify', 'vlc']);
  let ff = rowById(p, 'firefox');
  let sp = rowById(p, 'spotify');
  let vl = rowById(p, 'vlc');
  assert.equal(ff.app, 'FIREFOX · YOUTUBE');
  assert.equal(ff.title, "WW2's BEST Soldiers...");
  assert.equal(ff.sub, 'Historically');
  assert.equal(ff.active, false);
  assert.equal(ff.playingDot, false);
  assert.equal(ff.volReadout, '70%');
  assert.equal(ff.volNow, '70');
  assert.equal(ff.hasArt, false);
  assert.equal(sp.app, 'SPOTIFY');
  assert.equal(sp.title, 'I can’t be high around you anymore');
  assert.equal(sp.sub, 'FLO');
  assert.equal(sp.active, true);
  assert.equal(sp.pressed, 'true');
  assert.equal(sp.playingDot, true);
  assert.equal(sp.hasArt, true);
  assert.equal(sp.artSrc, SPOTIFY_ART);
  assert.equal(sp.volReadout, '55%');
  assert.equal(sp.volNow, '55');
  assert.equal(sp.fill, '55%');
  assert.equal(vl.app, 'VLC');
  assert.equal(vl.title, '2026-12-21 23-19-11.mp4');
  assert.equal(vl.sub, 'VLC MEDIA FILE');
  assert.equal(vl.volReadout, '40%');
  assert.equal(p.hasOutputs, false);
  assert.equal(p.slider.readout, '37%');
  assert.equal(p.slider.valuenow, '37');
  assert.deepEqual(p.buttons.map((b) => b.act), ['prev', 'play', 'next']);
  assert.ok(p.buttons.every((b) => b.disabled === false));
  assert.equal(p.buttons.find((b) => b.act === 'play').playingIcon, true, 'real playing status shown');
  assert.equal(p.transportMeta, 'SPOTIFY · READY');
  assert.equal(sentOf('mediaKey').length, 0);
  assert.equal(sentOf('mediaVolume').length, 0);
  assert.equal(sentOf('mediaSourceSelect').length, 0);
  assert.equal(sentOf('mediaSourceVolume').length, 0);
  assert.equal(sentOf('mediaSourceKey').length, 0);
  ok('bridge MEDIA initial: live source rows (Firefox/Spotify/VLC), selected Spotify Now Playing + art, per-app + master sliders, no Outputs, no sends');
  const bridgeShot = await screenshot('media-sources-ui.png');

  // Identical poll (same versions) must not pop; a real identity change pops row + Now Playing.
  push(sourcesMsg({}));
  await delay(150);
  p = await panel();
  assert.ok(p.rows.every((r) => r.pop === false), 'identical poll must not pop rows');
  assert.equal(p.nowPop, false, 'identical poll must not pop Now Playing');
  await evaluate("(function(){window.__keepRow=document.querySelector('[data-source-row=\"spotify\"]');window.__keepNow=document.querySelector('.widget-nowPlaying .now-body');window.__keepNowArt=document.querySelector('.widget-nowPlaying .now-art');window.__keepSrcArt=document.querySelector('[data-source-row=\"spotify\"] .src-art');return true;})()");
  push(sourcesMsg({ rev: 2, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("(function(){var r=document.querySelector('[data-source-row=\"spotify\"]');var n=document.querySelector('.widget-nowPlaying .now-body');return !!r && r.classList.contains('is-pop') && !!n && n.classList.contains('is-pop') && (document.querySelector('.widget-nowPlaying .now-title')||{}).textContent==='Song Two';})()", 'spotify pop on version change');
  p = await panel();
  assert.equal(rowById(p, 'spotify').pop, true);
  assert.equal(rowById(p, 'firefox').pop, false);
  assert.equal(rowById(p, 'vlc').pop, false);
  assert.equal(p.nowPop, true);
  const kept = await evaluate("(function(){return {row:window.__keepRow===document.querySelector('[data-source-row=\"spotify\"]'),now:window.__keepNow===document.querySelector('.widget-nowPlaying .now-body'),nowArt:window.__keepNowArt===document.querySelector('.widget-nowPlaying .now-art'),srcArt:window.__keepSrcArt===document.querySelector('[data-source-row=\"spotify\"] .src-art')};})()");
  assert.deepEqual(kept, { row: true, now: true, nowArt: true, srcArt: true }, 'media change updates MEDIA DOM in place');
  push(sourcesMsg({ rev: 2, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("(function(){return !document.querySelector('.src-row.is-pop') && !document.querySelector('.now-body.is-pop');})()", 'pop cleared on identical repeat');
  ok('media-change pop: identity/version change pops only Spotify row + Now Playing; identical poll/repeat does not');

  // Selecting an app row targets Now Playing + transport.
  await clickSel('[data-source-select="firefox"]');
  await waitSent('mediaSourceSelect', 1, 'mediaSourceSelect firefox');
  assert.deepEqual(sentOf('mediaSourceSelect')[0], { type: 'mediaSourceSelect', app: 'firefox' });
  await waitUntil("(function(){var t=document.querySelector('.widget-nowPlaying .now-title');return !!t && t.textContent===\"WW2's BEST Soldiers...\";})()", 'firefox now playing');
  p = await panel();
  assert.equal(rowById(p, 'firefox').active, true);
  assert.equal(rowById(p, 'spotify').active, false);
  assert.equal(p.kicker, 'NOW PLAYING · FIREFOX · YOUTUBE');
  assert.equal(p.title, "WW2's BEST Soldiers...");
  assert.equal(p.sub, 'Historically');
  assert.equal(p.meta, 'PAUSED');
  assert.equal(p.nowArt, '');
  assert.equal(p.transportMeta, 'FIREFOX · YOUTUBE · READY');
  assert.equal(p.buttons.find((b) => b.act === 'play').playingIcon, false);
  push({ type: 'mediaSourceSelectResult', app: 'firefox', ok: true, result: 'SOURCE_SELECTED' });
  push(sourcesMsg({ selected: 'firefox', rev: 2, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("(function(){var f=document.querySelector('[data-source-row=\"firefox\"]');return !!f && f.classList.contains('is-active') && (document.querySelector('.widget-nowPlaying .now-title')||{}).textContent===\"WW2's BEST Soldiers...\";})()", 'firefox selected ack');
  ok('selecting a row selects Firefox/YouTube: Now Playing title + channel, transport target, server ack keeps selection');

  // Transport targets the selected app; pending guards double dispatch; real status unchanged.
  await clickSel('.widget-transport [data-transport="play"]');
  await waitSent('mediaSourceKey', 1, 'mediaSourceKey playPause');
  assert.deepEqual(sentOf('mediaSourceKey')[0], { type: 'mediaSourceKey', app: 'firefox', action: 'playPause' });
  await waitUntil("(function(){var m=document.querySelector('.widget-transport .transport-meta');return !!m && m.textContent==='SENDING…';})()", 'transport pending');
  p = await panel();
  assert.ok(p.buttons.every((b) => b.disabled === true));
  assert.equal(p.meta, 'PAUSED', 'no fake PLAYING while pending');
  await clickSel('.widget-transport [data-transport="play"]');
  await delay(200);
  assert.equal(sentOf('mediaSourceKey').length, 1, 'pending transport must not double-dispatch');
  push({ type: 'mediaSourceResult', app: 'firefox', action: 'playPause', ok: true, result: 'SMTC_SENT', via: 'smtc' });
  await waitUntil("(function(){var m=document.querySelector('.widget-transport .transport-meta');return !!m && m.textContent==='FIREFOX · YOUTUBE · SENT';})()", 'smtc sent');
  p = await panel();
  assert.ok(p.buttons.every((b) => b.disabled === false));
  assert.equal(p.buttons.find((b) => b.act === 'play').playingIcon, false);
  assert.equal(p.meta, 'PAUSED');
  await clickSel('.widget-transport [data-transport="prev"]');
  await waitSent('mediaSourceKey', 2, 'mediaSourceKey prev');
  assert.deepEqual(sentOf('mediaSourceKey')[1], { type: 'mediaSourceKey', app: 'firefox', action: 'prev' });
  push({ type: 'mediaSourceResult', app: 'firefox', action: 'prev', ok: false, result: 'AUDIO_HELPER_FAILED' });
  await waitUntil("(function(){var m=document.querySelector('.widget-transport .transport-meta');return !!m && m.textContent==='FIREFOX · YOUTUBE · AUDIO HELPER FAILED';})()", 'prev failure mapping');
  ok('transport targets selected Firefox: playPause → mediaSourceKey, SENDING… guards double dispatch, SMTC SENT / failure mapped, no fake status');

  // VLC: file name in Now Playing; transport targets the VLC window (never global keys).
  await clickSel('[data-source-select="vlc"]');
  await waitSent('mediaSourceSelect', 2, 'mediaSourceSelect vlc');
  assert.deepEqual(sentOf('mediaSourceSelect')[1], { type: 'mediaSourceSelect', app: 'vlc' });
  push({ type: 'mediaSourceSelectResult', app: 'vlc', ok: true, result: 'SOURCE_SELECTED' });
  push(sourcesMsg({ selected: 'vlc', rev: 2, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("(function(){var t=document.querySelector('.widget-nowPlaying .now-title');var m=document.querySelector('.widget-transport .transport-meta');return !!t && t.textContent==='2026-12-21 23-19-11.mp4' && !!m && m.textContent==='VLC · READY';})()", 'vlc now playing');
  p = await panel();
  assert.equal(p.kicker, 'NOW PLAYING · VLC');
  assert.equal(p.title, '2026-12-21 23-19-11.mp4');
  assert.equal(p.sub, 'VLC MEDIA FILE');
  assert.equal(p.meta, '');
  assert.equal(p.nowArt, '');
  await clickSel('.widget-transport [data-transport="next"]');
  await waitSent('mediaSourceKey', 3, 'mediaSourceKey vlc next');
  assert.deepEqual(sentOf('mediaSourceKey')[2], { type: 'mediaSourceKey', app: 'vlc', action: 'next' });
  push({ type: 'mediaSourceResult', app: 'vlc', action: 'next', ok: true, result: 'VLC_KEY_SENT', via: 'vlc-window' });
  await waitUntil("(function(){var m=document.querySelector('.widget-transport .transport-meta');return !!m && m.textContent==='VLC · SENT';})()", 'vlc targeted sent');
  p = await panel();
  assert.equal(p.transportMeta, 'VLC · SENT');
  assert.equal(p.meta, '');
  // VLC window unavailable -> readable failure label, no fake/global-key state.
  push({ type: 'mediaSourceResult', app: 'vlc', action: 'next', ok: false, result: 'VLC_UNAVAILABLE', via: 'vlc-window' });
  await waitUntil("(function(){var m=document.querySelector('.widget-transport .transport-meta');return !!m && m.textContent==='VLC · VLC NOT AVAILABLE';})()", 'vlc unavailable label');
  ok('VLC selected: file name in Now Playing; transport next → mediaSourceKey vlc / targeted window shows SENT; VLC_UNAVAILABLE shows VLC NOT AVAILABLE');

  // Per-app volume slider (throttled) + echo updates only that app.
  await pressKeys('[data-hslider="mediaVolumes.spotify"]', 'ArrowRight', 3);
  await waitSent('mediaSourceVolume', 1, 'throttled mediaSourceVolume');
  await delay(220);
  assert.deepEqual(sentOf('mediaSourceVolume'), [{ type: 'mediaSourceVolume', app: 'spotify', value: 58 }]);
  push(sourcesMsg({ selected: 'vlc', rev: 2, rows: { spotify: { version: 2, title: 'Song Two' } }, volumes: { firefox: 70, spotify: 58, vlc: 40 } }));
  await waitUntil("(function(){var r=document.querySelector('[data-source-row=\"spotify\"] [data-slider-readout]');return !!r && r.textContent==='58%';})()", 'spotify volume echo');
  p = await panel();
  sp = rowById(p, 'spotify');
  assert.equal(sp.volReadout, '58%');
  assert.equal(sp.volNow, '58');
  assert.equal(sp.fill, '58%');
  assert.equal(rowById(p, 'firefox').volReadout, '70%');
  assert.equal(rowById(p, 'vlc').volReadout, '40%');
  ok('per-app volume slider: Spotify 55→58 sends throttled mediaSourceVolume; echo shows 58% only on Spotify');

  // Master slider stays Windows master volume (mediaVolume/mediaState), with — when unknown.
  await pressKeys('.widget-slider [data-hslider="playbackLevel"]', 'ArrowRight', 3);
  await waitSent('mediaVolume', 1, 'throttled mediaVolume');
  await delay(220);
  assert.deepEqual(sentOf('mediaVolume'), [{ type: 'mediaVolume', value: 40 }]);
  p = await panel();
  assert.equal(p.slider.readout, '37%', 'master readout follows real mediaState while pending');
  assert.equal(p.slider.valuenow, '40');
  push({ type: 'mediaState', volume: 40, ok: true, result: 'VOLUME_SET' });
  await waitUntil("(function(){var r=document.querySelector('[data-slider-readout=\"playbackLevel\"]');return !!r && r.textContent==='40%';})()", 'master volume 40');
  push({ type: 'mediaState', volume: null, ok: false, result: 'AUDIO_HELPER_FAILED' });
  await waitUntil("(function(){var r=document.querySelector('[data-slider-readout=\"playbackLevel\"]');return !!r && r.textContent==='—';})()", 'master volume unknown');
  push({ type: 'mediaState', volume: 40, ok: true, result: 'VOLUME_READ' });
  await waitUntil("(function(){var r=document.querySelector('[data-slider-readout=\"playbackLevel\"]');return !!r && r.textContent==='40%';})()", 'master volume restored');
  p = await panel();
  assert.equal(p.slider.readout, '40%');
  assert.equal(p.slider.fill, '40%');
  ok('master Playback Level stays Windows master volume: keyboard throttle → mediaVolume 40, mediaState 40 / — reflected');

  // Screenshot with all three rows, one selected, per-app sliders + master slider, no Outputs (1024x768).
  const domCheck = await evaluate("(function(){var ws=document.querySelector('[data-workspace]');var cells={};var list=ws.querySelectorAll(':scope > .widget');var bad=[];for(var i=0;i<list.length;i++){var w=list[i];var gc=(w.style.gridColumn||'').split('/');var gr=(w.style.gridRow||'').split('/');if(gc.length<2||gr.length<2){bad.push('span');continue;}var c1=parseInt(gc[0],10),c2=parseInt(gc[1],10),r1=parseInt(gr[0],10),r2=parseInt(gr[1],10);for(var c=c1;c<c2;c++)for(var r=r1;r<r2;r++){var k=c+','+r;if(cells[k])bad.push('overlap '+k);cells[k]=1;}}for(var c=1;c<=12;c++)for(var r=1;r<=8;r++){if(!cells[c+','+r])bad.push('hole '+c+','+r);}return {count:Object.keys(cells).length,bad:bad,seg:ws.querySelectorAll('.widget-seg').length};})()");
  assert.equal(domCheck.count, 96, '1024x768 workspace has no empty grid cells');
  assert.deepEqual(domCheck.bad, []);
  assert.equal(domCheck.seg, 0, 'no OUTPUT/seg widget on MEDIA');
  const srcText = fs.readFileSync(path.join(APP_DIR, 'topdeck.js'), 'utf8');
  const mediaBlocks = [];
  const blockRe = /media:\s*\[([\s\S]*?)\n\s*\],/g;
  let bm;
  while ((bm = blockRe.exec(srcText))) mediaBlocks.push(bm[1]);
  assert.equal(mediaBlocks.length, 4, 'four MEDIA layouts (a/b/c/d)');
  for (const block of mediaBlocks) {
    const cells = new Set();
    const itemRe = /\{ id: '([a-zA-Z]+)', c: \[(\d+), (\d+)\], r: \[(\d+), (\d+)\]/g;
    let im;
    while ((im = itemRe.exec(block))) {
      const id = im[1];
      assert.notEqual(id, 'outputs', 'outputs widget absent from every MEDIA layout');
      assert.ok(['nowPlaying', 'transport', 'cues', 'playback'].indexOf(id) >= 0, 'unexpected MEDIA widget ' + id);
      for (let c = +im[2]; c < +im[3]; c++) for (let r = +im[4]; r < +im[5]; r++) {
        const key = c + ',' + r;
        assert.equal(cells.has(key), false, 'overlap at ' + key);
        cells.add(key);
      }
    }
    assert.equal(cells.size, 96, 'MEDIA layout tiles 12x8 with no holes');
  }
  ok('layout: no OUTPUTS in any of the four MEDIA layouts, 12x8 tiled with no holes/overlap (source + DOM 1024x768)');

  // Newly appeared row / Now Playing pop; unchanged rows do not.
  push(sourcesMsg({ selected: 'spotify', ids: ['firefox', 'spotify'], rev: 3, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("document.querySelectorAll('[data-source-row]').length===2 && !document.querySelector('[data-source-row=\"vlc\"]')", 'vlc removed');
  push(sourcesMsg({ selected: 'spotify', rev: 4, rows: { spotify: { version: 2, title: 'Song Two' }, vlc: { version: 2, title: 'new-clip.mp4', file: 'new-clip.mp4' } }, volumes: { firefox: 70, spotify: 58, vlc: 40 } }));
  await waitUntil("(function(){var r=document.querySelector('[data-source-row=\"vlc\"]');return !!r && r.classList.contains('is-pop');})()", 'new vlc row pop');
  p = await panel();
  assert.equal(rowById(p, 'vlc').pop, true);
  assert.equal(rowById(p, 'firefox').pop, false);
  assert.equal(rowById(p, 'spotify').pop, false);
  assert.equal(p.nowPop, false);
  push(sourcesMsg({ selected: null, ids: [], rev: 5 }));
  await waitUntil("(function(){var s=document.querySelector('.widget-cues .src-empty-title');var t=document.querySelector('.widget-nowPlaying .now-title');return !!s && s.textContent==='NO MEDIA SOURCES' && !!t && t.textContent==='NO MEDIA SOURCES';})()", 'no sources state');
  push(sourcesMsg({ selected: 'spotify', rev: 6, rows: { spotify: { version: 2, title: 'Song Two' } } }));
  await waitUntil("(function(){var t=document.querySelector('.widget-nowPlaying .now-title');var n=document.querySelector('.widget-nowPlaying .now-body');var r=document.querySelector('[data-source-row=\"spotify\"]');return !!t && t.textContent==='Song Two' && !!n && n.classList.contains('is-pop') && !!r && r.classList.contains('is-pop');})()", 'new now playing pop');
  ok('newly appeared row and newly appeared Now Playing get the pop; unchanged rows do not');

  // WS reconnect: offline state clears sources/volume; reconnect re-syncs.
  const oldSocket = active;
  oldSocket.close();
  await waitUntil("(function(){var f=document.querySelector('[data-foot-left]');var t=document.querySelector('.widget-nowPlaying .now-title');var s=document.querySelector('.widget-cues .src-empty-title');return !!f && f.textContent.indexOf('OFFLINE - RECONNECTING TO LOCAL BRIDGE')===0 && !!t && t.textContent==='BRIDGE OFFLINE' && !!s && s.textContent==='BRIDGE OFFLINE';})()", 'offline media');
  p = await panel();
  assert.equal(p.rows.length, 0);
  assert.equal(p.transportMeta, 'BRIDGE OFFLINE');
  assert.ok(p.buttons.every((b) => b.disabled === true));
  assert.equal(p.slider.readout, '—');
  await waitUntil("(function(){var f=document.querySelector('[data-foot-left]');var r=document.querySelector('[data-slider-readout=\"playbackLevel\"]');return !!f && f.textContent==='MEDIA · LIVE SOURCES · MASTER VOLUME' && !!r && r.textContent==='37%' && document.querySelectorAll('[data-source-row]').length===3;})()", 'reconnected media', 9000);
  p = await panel();
  assert.equal(p.title, 'I can’t be high around you anymore');
  assert.notEqual(active, oldSocket);
  ok('ws reconnect: offline MEDIA shows BRIDGE OFFLINE/cleared rows/volume —, reconnect re-syncs sources and volume 37%');

  // Per-app volume drag: stale echoes and volume-only polls must not yank the slider or rebuild it mid-drag.
  const volSentBefore = sentOf('mediaSourceVolume').length;
  const dragStart = await evaluate(`(function(){
    var row=document.querySelector('[data-source-row="spotify"]');
    var el=row.querySelector('[data-hslider="mediaVolumes.spotify"]');
    var track=el.querySelector('.hslider-track'); var r=track.getBoundingClientRect();
    window.__volDragRow=row; el.__volDragMarker='drag';
    var y=r.top+r.height/2;
    function ev(type,x){ return new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y}); }
    el.dispatchEvent(ev('mousedown', r.left + r.width*0.55));
    window.dispatchEvent(ev('mousemove', r.left + r.width*0.80));
    return {now:el.getAttribute('aria-valuenow'), readout:(row.querySelector('[data-slider-readout]')||{}).textContent};
  })()`);
  const dragLocal = Number(dragStart.now);
  assert.ok(dragLocal >= 78 && dragLocal <= 82, 'drag moves Spotify volume to ~80%: ' + JSON.stringify(dragStart));
  await waitSent('mediaSourceVolume', volSentBefore + 1, 'drag mediaSourceVolume');
  await delay(80);
  const dragSends = sentOf('mediaSourceVolume');
  assert.equal(dragSends[dragSends.length - 1].value, dragLocal, 'drag sends local value ' + dragLocal);
  // A stale poll echo (50%) arrives mid-drag: must be ignored, slider and DOM stay put.
  push(sourcesMsg({ rev: 7, volumes: { firefox: 70, spotify: 50, vlc: 40 } }));
  await delay(160);
  const midDrag = await evaluate(`(function(){
    var row=document.querySelector('[data-source-row="spotify"]'); var el=row.querySelector('[data-hslider="mediaVolumes.spotify"]');
    return {readout:(row.querySelector('[data-slider-readout]')||{}).textContent, now:el.getAttribute('aria-valuenow'), fill:(el.querySelector('.hslider-fill')||{style:{}}).style.width,
      sameEl: el.__volDragMarker==='drag', sameRow: window.__volDragRow===row};
  })()`);
  assert.equal(midDrag.now, String(dragLocal), 'stale echo mid-drag does not move aria-valuenow');
  assert.equal(midDrag.readout, dragLocal + '%', 'stale echo mid-drag does not move the readout');
  assert.equal(midDrag.fill, dragLocal + '%', 'stale echo mid-drag does not move the fill');
  assert.equal(midDrag.sameEl, true, 'slider DOM element is not rebuilt mid-drag');
  assert.equal(midDrag.sameRow, true, 'workspace is not re-rendered mid-drag');
  // Release; a stale echo after release is held off until the matching echo lands.
  await evaluate("window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true}))");
  await delay(40);
  await waitSent('mediaSourceVolume', volSentBefore + 2, 'release mediaSourceVolume');
  await delay(120);
  push(sourcesMsg({ rev: 8, volumes: { firefox: 70, spotify: 50, vlc: 40 } }));
  await delay(120);
  const afterRelease = await evaluate(`(function(){
    var row=document.querySelector('[data-source-row="spotify"]'); var el=row.querySelector('[data-hslider="mediaVolumes.spotify"]');
    el.__volHoldMarker='keep'; window.__volHoldRow=row;
    return {readout:(row.querySelector('[data-slider-readout]')||{}).textContent, now:el.getAttribute('aria-valuenow')};
  })()`);
  assert.equal(afterRelease.now, String(dragLocal), 'stale echo after release does not snap the slider back');
  assert.equal(afterRelease.readout, dragLocal + '%', 'stale echo after release keeps the local readout');
  // Matching final echo settles at the dragged value without rebuilding the workspace.
  push(sourcesMsg({ rev: 9, volumes: { firefox: 70, spotify: dragLocal, vlc: 40 } }));
  await delay(140);
  const settled = await evaluate(`(function(){
    var row=document.querySelector('[data-source-row="spotify"]'); var el=row.querySelector('[data-hslider="mediaVolumes.spotify"]');
    return {readout:(row.querySelector('[data-slider-readout]')||{}).textContent, now:el.getAttribute('aria-valuenow'), fill:(el.querySelector('.hslider-fill')||{style:{}}).style.width,
      sameEl: el.__volHoldMarker==='keep', sameRow: window.__volHoldRow===row};
  })()`);
  assert.equal(settled.now, String(dragLocal), 'final echo settles at dragged value');
  assert.equal(settled.readout, dragLocal + '%', 'final echo readout settles at dragged value');
  assert.equal(settled.fill, dragLocal + '%', 'final echo fill settles at dragged value');
  assert.equal(settled.sameEl, true, 'volume-only echoes do not rebuild the slider DOM');
  assert.equal(settled.sameRow, true, 'volume-only echoes do not re-render the workspace');
  // After settling, a normal poll update touches the volume without rebuilding the panel.
  push(sourcesMsg({ rev: 10, volumes: { firefox: 70, spotify: dragLocal - 4, vlc: 40 } }));
  await delay(140);
  const polled = await evaluate(`(function(){
    var row=document.querySelector('[data-source-row="spotify"]'); var el=row.querySelector('[data-hslider="mediaVolumes.spotify"]');
    return {readout:(row.querySelector('[data-slider-readout]')||{}).textContent, now:el.getAttribute('aria-valuenow'), sameRow: window.__volHoldRow===row};
  })()`);
  assert.equal(polled.now, String(dragLocal - 4), 'normal volume echo updates the slider after settling');
  assert.equal(polled.readout, (dragLocal - 4) + '%', 'normal volume echo readout updates after settling');
  assert.equal(polled.sameRow, true, 'post-settle volume poll updates without rebuilding the workspace');
  ok('per-app volume drag: local value holds through stale mid-drag and post-release echoes, DOM is not rebuilt mid-drag or by volume-only echoes, final echo settles at ' + dragLocal + '%, later poll updates to ' + (dragLocal - 4) + '%');

  /* ——— Static preview: honest local fallback ——— */
  await openMediaTab('http://127.0.0.1:' + staticPort + '/');
  await waitUntil("(function(){var f=document.querySelector('[data-foot-left]');return !!f && f.textContent==='TOP DECK · MEDIA · LOCAL DEMO';})()", 'static media ready');
  p = await panel();
  assert.equal(p.footerLeft, 'TOP DECK · MEDIA · LOCAL DEMO');
  assert.equal(p.footerRight, 'LAYOUT 02 · TOP DECK · BUILD 7');
  assert.equal(p.footCredit, 'by Project Ashua | A_Viscode');
  assert.equal(p.brandTop, 'A-DECK');
  assert.equal(p.docTitle, 'A-DECK — Top Deck');
  assert.equal(p.homeTitle, 'A-DECK');
  assert.equal(p.chip, 'LOCAL DEMO');
  assert.equal(p.cuesTitle, 'MEDIA SOURCES');
  assert.equal(p.rows.length, 0, 'no fake source rows in static mode');
  assert.equal(p.sourcesEmpty, 'NO LIVE MEDIA SOURCES');
  assert.equal(p.kicker, 'MEDIA · LOCAL DEMO');
  assert.equal(p.title, 'NO LIVE MEDIA');
  assert.ok(p.sub.indexOf('BRIDGE OFFLINE') >= 0, 'static sub: ' + p.sub);
  assert.equal(p.hasProgress, false);
  assert.equal(p.hasTime, false);
  assert.ok(p.nowText.indexOf('PLAYING') < 0, 'no fake PLAYING: ' + p.nowText);
  assert.ok(p.nowText.indexOf('PAUSED') < 0, 'no fake PAUSED: ' + p.nowText);
  assert.equal(p.transportMeta, 'LOCAL DEMO · NO LIVE TARGET');
  assert.ok(p.buttons.every((b) => b.disabled === true && b.playingIcon === false));
  assert.equal(p.slider.readout, '64%');
  assert.equal(p.slider.valuenow, '64');
  assert.equal(p.hasOutputs, false);
  assert.equal(sentOf('mediaKey').length, 0, 'static mode sends nothing');
  const staticShot = await screenshot('media-sources-static.png');
  ok('static demo honest fallback: LOCAL DEMO, no live rows, NO LIVE MEDIA, no PLAYING/PAUSED/progress, disabled transport, local 64% master, no Outputs');

  assert.deepEqual(runtimeErrors, [], 'no page exceptions or console errors');
  ok('no page exceptions or console errors');
  console.log('media UI integration: PASS (' + checks + ' checks, viewport 1024x768, shots=' + bridgeShot + ',' + staticShot + ')');
} catch (err) {
  console.error('media UI integration: FAIL - ' + (err && err.stack ? err.stack : String(err)));
  console.error('runtime errors: ' + JSON.stringify(runtimeErrors));
  process.exitCode = 1;
} finally {
  try { if (cdp) cdp.close(); } catch (e) {}
  try { for (const client of wss.clients) client.terminate(); wss.close(); } catch (e) {}
  try { if (chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
  try { liveServer.close(); staticServer.close(); } catch (e) {}
}
