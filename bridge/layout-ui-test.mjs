// Deterministic layout regression test at 1024x768 (headless Chrome CDP, mock bridge + static server).
// Covers all six tabs: widget containment, scrollable body capabilities, spacing without flex gap,
// dial sizing, key/tile sizing, CONTROL rebalance, and the Firefox/Obsidian panels inside the deck.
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

const LONG_TITLE = "I can't be high around you anymore, extended live session version with a very long title that must wrap";
function sourcesMsg() {
  return {
    type: 'mediaSources', ok: true, result: 'SOURCES_READ', rev: 1, selected: 'spotify',
    sources: [
      { id: 'firefox', label: 'FIREFOX · YOUTUBE', title: "WW2's BEST Soldiers...", artist: 'Historically', album: '', file: '', status: 'paused', version: 1, hasArt: false },
      { id: 'spotify', label: 'SPOTIFY', title: LONG_TITLE, artist: 'FLO', album: 'THERAPY AT THE CLUB', file: '', status: 'playing', version: 1, hasArt: true, art: SPOTIFY_ART },
      { id: 'vlc', label: 'VLC', title: '2026-12-21 23-19-11.mp4', artist: '', album: '', file: '2026-12-21 23-19-11.mp4', status: 'unknown', version: 1, hasArt: false }
    ],
    volumes: { firefox: 70, spotify: 55, vlc: 40 }
  };
}
const apps = [
  { id: 'dsh', open: true }, { id: 'dvr', open: false }, { id: 'obsidian', open: true }, { id: 'obs', open: false },
  { id: 'vscode', open: false }, { id: 'figma', open: false }, { id: 'firefox', open: true }
];

const liveServer = http.createServer(appHandler(true));
const wss = new WebSocketServer({ server: liveServer });
const livePort = await listen(liveServer);
let active = null;
const posted = [];
wss.on('connection', (ws) => {
  active = ws;
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg) posted.push(msg);
  });
  ws.send(JSON.stringify({
    type: 'state', obsConnected: true, scenes: ['S1', 'S2', 'S3', 'S4'], sceneIndex: 0,
    gainDb: 0, gainMinDb: -12, gainMaxDb: 12, muted: false, recording: false, tallyMs: 0,
    cameraAvailable: true, cameraOn: true, meterLevel: 0, phoneConnected: false
  }));
  ws.send(JSON.stringify({ type: 'mediaState', volume: 37, ok: true, result: 'VOLUME_READ' }));
  ws.send(JSON.stringify(sourcesMsg()));
  ws.send(JSON.stringify({
    type: 'controlState', bridge: true, error: null, apps: apps, supported: ['open', 'toggle', 'quit'],
    extras: { obsidian: { vaults: [{ name: 'TestVault', active: true }] }, firefox: { muted: false, session: true } }
  }));
});
function pushControlState(ready) {
  if (!active) return;
  active.send(JSON.stringify({
    type: 'controlState', bridge: ready, error: ready ? null : 'CONTROL_NOT_CONFIGURED', apps: apps,
    supported: ['open', 'toggle', 'quit'],
    extras: { obsidian: { vaults: [{ name: 'TestVault', active: true }] }, firefox: { muted: false, session: true } }
  }));
}

const staticServer = http.createServer(appHandler(false));
const staticPort = await listen(staticServer);
const debugPort = await freePort();
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adeck-layout-chrome-'));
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
    let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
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
    const deadline = Date.now() + (timeoutMs || 8000);
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await delay(60);
    }
    throw new Error('timeout waiting for ' + label);
  }
  async function openTab(url, tab) {
    await send('Page.navigate', { url });
    await waitUntil("document.readyState === 'complete' && document.querySelectorAll('[data-tab]').length === 6", 'page load');
    await evaluate("(function(){document.querySelector('[data-tab=\"" + tab + "\"]').click(); return true;})()");
    await delay(220);
  }
  async function openControlApp(appId) {
    await waitUntil("!!document.querySelector('[data-app-tag=\"" + appId + "\"]')", 'tag ' + appId);
    await evaluate("(function(){document.querySelector('[data-app-tag=\"" + appId + "\"]').click(); return true;})()");
    await delay(180);
  }

  const auditExpr = `(function(){
    var ws = document.querySelector('[data-workspace]');
    var issues = [], bodies = [];
    var widgets = ws.querySelectorAll('.widget');
    for (var i = 0; i < widgets.length; i++) {
      var w = widgets[i];
      var wr = w.getBoundingClientRect();
      var body = w.querySelector('.w-body');
      var scrollable = /(^|\\s)widget-(mixer|cues|tagMap|statusList)(\\s|$)/.test(w.className);
      var cs = body ? getComputedStyle(body) : null;
      var ios = (cs && cs.webkitOverflowScrolling) || '';
      if (!ios && body) {
        var sheets = document.styleSheets;
        for (var s = 0; s < sheets.length && !ios; s++) {
          var rules = null;
          try { rules = sheets[s].cssRules; } catch (e) { rules = null; }
          if (!rules) continue;
          for (var r = 0; r < rules.length && !ios; r++) {
            var rule = rules[r];
            if (!rule.selectorText || !rule.style || rule.style.getPropertyValue('-webkit-overflow-scrolling') !== 'touch') continue;
            var sels = rule.selectorText.split(',');
            for (var k = 0; k < sels.length; k++) {
              try { if (body.matches(sels[k].trim())) { ios = 'touch'; break; } } catch (e) {}
            }
          }
        }
      }
      var kids = [];
      var descMaxB = -1e9, descMaxT = 1e9, descMaxEl = '';
      if (body) {
        for (var c = 0; c < body.children.length; c++) {
          var kc = body.children[c];
          var kr = kc.getBoundingClientRect();
          kids.push({ cls: String(kc.className).slice(0, 24), t: Math.round(kr.top), b: Math.round(kr.bottom), h: Math.round(kr.height) });
        }
        var bd = body.querySelectorAll('*');
        for (var d = 0; d < bd.length; d++) {
          var dr = bd[d].getBoundingClientRect();
          if (dr.height <= 0) continue;
          if (dr.bottom > descMaxB) { descMaxB = dr.bottom; descMaxEl = bd[d].tagName.toLowerCase() + '.' + String(bd[d].className.baseVal !== undefined ? bd[d].className.baseVal : bd[d].className).slice(0, 24); }
          if (dr.top < descMaxT) descMaxT = dr.top;
        }
      }
      bodies.push({
        cls: w.className, id: w.getAttribute('data-widget') || '', scrollable: scrollable,
        overflowY: cs ? cs.overflowY : '', overflowX: cs ? cs.overflowX : '',
        touchAction: cs ? cs.touchAction : '', iosScroll: ios,
        sh: body ? body.scrollHeight : 0, ch: body ? body.clientHeight : 0,
        sw: body ? body.scrollWidth : 0, cw: body ? body.clientWidth : 0, kids: kids,
        descMaxB: Math.round(descMaxB), descMinT: Math.round(descMaxT), descMaxEl: descMaxEl
      });
      var all = w.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        var el = all[j];
        var st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        var r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.left < wr.left - 1 || r.right > wr.right + 1 || r.top < wr.top - 1 || r.bottom > wr.bottom + 1) {
          issues.push({ widget: w.className, el: el.tagName.toLowerCase() + '.' + String(el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 40), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], wrect: [Math.round(wr.left), Math.round(wr.top), Math.round(wr.right), Math.round(wr.bottom)] });
        }
      }
    }
    return {
      issues: issues, bodies: bodies,
      page: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight }
    };
  })()`;
  const audit = () => evaluate(auditExpr);

  function assertAudit(tab, a) {
    assert.deepEqual(a.issues, [], tab + ': every visible descendant must sit inside its widget; issues=' + JSON.stringify(a.issues.slice(0, 5)));
    assert.ok(a.page.sw <= a.page.cw + 1 && a.page.sh <= a.page.ch + 1, tab + ': no page scrollbars ' + JSON.stringify(a.page));
    const overflowing = [];
    for (const b of a.bodies) {
      if (b.scrollable) {
        assert.equal(b.overflowY, 'auto', tab + ' ' + b.cls + ': overflow-y auto');
        assert.equal(b.touchAction, 'pan-y', tab + ' ' + b.cls + ': touch-action pan-y');
      } else {
        if (b.sh > b.ch + 1 || b.sw > b.cw + 1) overflowing.push({ cls: b.cls, id: b.id, sh: b.sh, ch: b.ch, sw: b.sw, cw: b.cw, kids: b.kids, descMaxB: b.descMaxB, descMinT: b.descMinT, descMaxEl: b.descMaxEl });
      }
    }
    assert.deepEqual(overflowing, [], tab + ': non-scrollable bodies must not overflow: ' + JSON.stringify(overflowing));
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });

  const tabs = ['rec', 'light', 'audio', 'media', 'control', 'desk'];
  const liveUrl = 'http://127.0.0.1:' + livePort + '/';
  const staticUrl = 'http://127.0.0.1:' + staticPort + '/';

  /* ——— Live mock bridge: all six tabs ——— */
  await openTab(liveUrl, 'rec');
  await waitUntil("document.querySelector('[data-chip]') && document.querySelector('[data-chip]').textContent === 'BRIDGE LIVE' && !!document.querySelector('.widget-dial [data-dial]')", 'mock ready');

  // REC
  await evaluate("(function(){document.querySelector('[data-tab=\"rec\"]').click(); return true;})()");
  await delay(200);
  let a = await audit();
  assertAudit('rec', a);
  ok('REC: every visible descendant inside its widget, 6 widgets, no non-scrollable overflow, page has no scrollbars');
  const rec = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var w = document.querySelector('.widget-dial');
    var body = w.querySelector('.w-body');
    var dial = w.querySelector('.dial-hit');
    var readout = w.querySelector('.dial-readout');
    var cap = w.querySelector('.dial-caption');
    var keysW = document.querySelector('.widget-keys');
    var kw = rect(keysW); var kb = rect(keysW.querySelector('.w-body'));
    var tiles = Array.prototype.map.call(keysW.querySelectorAll('.key-tile'), function(t){var r=rect(t);return {l:r.l,t:r.t,r:r.r,b:r.b,w:r.w,h:r.h,inside:r.l>=kw.l-1&&r.r<=kw.r+1&&r.t>=kw.t-1&&r.b<=kw.b+1,belowHeader:r.t>=kb.t-1};});
    var keysBody = keysW.querySelector('.w-body');
    return {dial: rect(dial), readout: rect(readout), caption: rect(cap), body: rect(body),
      dialBodyGap: rect(readout).t - rect(dial).b, readoutCaptionGap: rect(cap).t - rect(readout).b,
      captionInside: rect(cap).b <= rect(body).b + 1 && rect(cap).t >= rect(body).t - 1,
      tiles: tiles,
      keysOverflow: getComputedStyle(keysBody).overflowY, keysSh: keysBody.scrollHeight, keysCh: keysBody.clientHeight,
      keysWidgetBottom: kw.b, keysWidgetH: kw.h, keysBodyH: kb.h};
  })()`);
  assert.ok(rec.dial.w <= 180 && rec.dial.w >= 140 && rec.dial.h <= 180 && rec.dial.h >= 140, 'REC dial box within 140..180: ' + JSON.stringify(rec.dial));
  assert.ok(rec.dialBodyGap >= 6, 'REC dial to readout gap >= 6: ' + rec.dialBodyGap);
  assert.ok(rec.captionInside, 'REC caption inside body');
  assert.ok(rec.readoutCaptionGap >= 4, 'REC readout to caption gap >= 4: ' + rec.readoutCaptionGap);
  assert.equal(rec.tiles.length, 4, 'REC has 4 K2 scene keys');
  for (const t of rec.tiles) {
    assert.ok(t.inside && t.belowHeader, 'REC K2 key inside widget/body: ' + JSON.stringify(t));
    assert.ok(t.h >= 140, 'REC K2 key expanded tall (>= 140px): ' + t.h);
  }
  assert.equal(rec.keysOverflow, 'hidden', 'REC K2 scene body must not scroll');
  assert.ok(rec.keysSh <= rec.keysCh + 1, 'REC K2 scene body has no overflow: ' + rec.keysSh + '/' + rec.keysCh);
  assert.ok(rec.keysWidgetBottom >= 720 && rec.keysWidgetH >= 290, 'REC K2 scene panel expanded down to bottom: bottom=' + rec.keysWidgetBottom + ' h=' + rec.keysWidgetH);
  ok('REC: dial ' + Math.round(rec.dial.w) + 'x' + Math.round(rec.dial.h) + 'px, dial-readout gap ' + Math.round(rec.dialBodyGap) + 'px, caption inside body, K2 scene panel expanded down (h=' + Math.round(rec.keysWidgetH) + 'px) with 4 keys inside, no scroll, key height ' + Math.round(rec.tiles[0].h) + 'px');

  // LIGHT
  await evaluate("(function(){document.querySelector('[data-tab=\"light\"]').click(); return true;})()");
  await delay(200);
  a = await audit();
  assertAudit('light', a);
  const light = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var w = document.querySelector('.widget-keys');
    var wr = rect(w);
    var tiles = Array.prototype.map.call(w.querySelectorAll('.key-tile'), function(t){var r=rect(t);return {l:r.l,t:r.t,r:r.r,b:r.b,w:r.w,h:r.h,inside:r.l>=wr.l-1&&r.r<=wr.r+1&&r.t>=wr.t-1&&r.b<=wr.b+1};});
    var dw = document.querySelector('.widget-dial'); var dial = dw.querySelector('.dial-hit'); var ro = dw.querySelector('.dial-readout'); var cap = dw.querySelector('.dial-caption'); var db = dw.querySelector('.w-body');
    var kb = w.querySelector('.w-body'); var kbcs = getComputedStyle(kb);
    var fw = document.querySelector('.widget-faders'); var fwb = fw.querySelector('.w-body'); var fwbr = rect(fwb); var fwcs = getComputedStyle(fwb);
    var tracks = Array.prototype.map.call(fw.querySelectorAll('.fader-track'), function(t){var r=rect(t);return {t:r.t,b:r.b,l:r.l,r:r.r};});
    var bl = fw.querySelector('.fader-baseline'); var blr = bl ? rect(bl) : null;
    return {tiles:tiles, dial:rect(dial), dialGap:rect(ro).t-rect(dial).b, captionInside:rect(cap).b<=rect(db).b+1,
      keysOverflow:kbcs.overflowY, keysSh:kb.scrollHeight, keysCh:kb.clientHeight,
      faderPadBottom:fwcs.paddingBottom, faderBodyBottom:fwbr.b, tracks:tracks, baseline:blr,
      baselineBg: bl ? getComputedStyle(bl).backgroundColor : '', faderWidgetBottom:rect(fw).b};
  })()`);
  assert.equal(light.tiles.length, 4, 'LIGHT has 4 mood keys');
  for (const t of light.tiles) { assert.ok(t.inside, 'LIGHT mood key inside widget: ' + JSON.stringify(t)); assert.ok(t.h >= 80 && t.h <= 112, 'LIGHT mood key compact (80..112px): ' + t.h); }
  assert.equal(light.keysOverflow, 'hidden', 'LIGHT mood body must not scroll');
  assert.ok(light.keysSh <= light.keysCh + 1, 'LIGHT mood body has no overflow: ' + light.keysSh + '/' + light.keysCh);
  assert.ok(light.dial.w <= 180 && light.dial.w >= 140 && light.dialGap >= 6 && light.captionInside, 'LIGHT temp dial sizing');
  assert.equal(light.faderPadBottom, '0px', 'LIGHT fixtures body keeps full fader travel (no padding shrink): ' + light.faderPadBottom);
  assert.equal(light.tracks.length, 4, 'LIGHT fixtures has 4 fader tracks');
  for (const tr of light.tracks) {
    assert.ok(tr.b <= light.faderBodyBottom + 1 && tr.b - tr.t >= 180, 'LIGHT fixture fader keeps full travel inside body: ' + JSON.stringify(tr) + ' bodyBottom=' + light.faderBodyBottom);
  }
  assert.ok(light.baseline && light.baseline.h === 1, 'LIGHT fixtures has a 1px baseline stop line: ' + JSON.stringify(light.baseline));
  assert.ok(light.baseline.l <= light.tracks[0].l - 1 && light.baseline.r >= light.tracks[3].r + 1, 'LIGHT fixtures baseline line spans all four faders: ' + JSON.stringify(light.baseline));
  assert.ok(light.baseline.t - light.tracks[0].b >= 6 && light.baseline.t - light.tracks[0].b <= 8, 'LIGHT fixtures baseline sits 7px below the fader tracks: ' + (light.baseline.t - light.tracks[0].b));
  assert.ok(light.baseline.b <= light.faderBodyBottom + 1, 'LIGHT fixtures baseline stays inside body');
  assert.ok(light.baselineBg !== 'rgba(0, 0, 0, 0)' && light.baselineBg !== 'transparent', 'LIGHT fixtures baseline is a visible line: ' + light.baselineBg);
  const faderZero = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var track = document.querySelector('.widget-faders [data-fader]');
    track.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    var fw = document.querySelector('.widget-faders'); var body = fw.querySelector('.w-body');
    var handle = fw.querySelector('.fader-handle'); var bl = fw.querySelector('.fader-baseline');
    return { value: track.getAttribute('aria-valuenow'), handle: rect(handle), baseline: rect(bl), body: rect(body) };
  })()`);
  assert.equal(faderZero.value, '0', 'LIGHT fixture fader can reach 0%');
  assert.ok(faderZero.handle.h >= 10 && faderZero.handle.t >= faderZero.body.t - 1, 'LIGHT fixture handle at 0% stays inside body: ' + JSON.stringify(faderZero.handle));
  assert.ok(faderZero.baseline.t - faderZero.handle.b >= 1.5 && faderZero.baseline.t - faderZero.handle.b <= 3, 'LIGHT fixture handle at 0% rests about 2px above the baseline stop line without touching it: handleBottom=' + faderZero.handle.b + ' baselineTop=' + faderZero.baseline.t);
  ok('LIGHT: 4 compact mood keys inside widget without scroll (' + Math.round(light.tiles[0].h) + 'px tall), temp dial ' + Math.round(light.dial.w) + 'px, fixtures keep full fader travel with a 1px baseline stop line; handle at 0% rests 2px above it, clear of the line');

  // AUDIO
  await evaluate("(function(){document.querySelector('[data-tab=\"audio\"]').click(); return true;})()");
  await delay(200);
  a = await audit();
  assertAudit('audio', a);
  const audio = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var m = document.querySelector('.widget-mixer'); var mb = m.querySelector('.w-body'); var mbr = rect(mb);
    var rows = Array.prototype.map.call(m.querySelectorAll('.mix-row'), function(r){var x=rect(r);return {h:x.h,t:x.t,b:x.b,inside:x.l>=mbr.l-1&&x.r<=mbr.r+1&&x.t>=mbr.t-1&&x.b<=mbr.b+1};});
    var dw = document.querySelector('.widget-dial'); var dial = dw.querySelector('.dial-hit'); var ro = dw.querySelector('.dial-readout'); var cap = dw.querySelector('.dial-caption'); var db = dw.querySelector('.w-body');
    return {rows:rows, body:{t:mbr.t,b:mbr.b,h:mbr.h}, dial:rect(dial), dialGap:rect(ro).t-rect(dial).b, captionInside:rect(cap).b<=rect(db).b+1, cs:getComputedStyle(mb).overflowY, touch:getComputedStyle(mb).touchAction, ios:getComputedStyle(mb).webkitOverflowScrolling};
  })()`);
  assert.equal(audio.cs, 'auto', 'AUDIO mixer body overflow-y auto');
  assert.equal(audio.touch, 'pan-y', 'AUDIO mixer body touch-action pan-y');
  assert.equal(audio.rows.length, 3, 'AUDIO has 3 mixer rows');
  for (const r of audio.rows) assert.ok(r.inside, 'AUDIO mix row inside body: ' + JSON.stringify(r));
  assert.ok(audio.dial.w <= 180 && audio.dial.w >= 140 && audio.dialGap >= 6 && audio.captionInside, 'AUDIO gain dial sizing');
  ok('AUDIO: mixer body overflow-y auto / pan-y / iOS touch scroll, 3 mix rows incl HOST MONITOR inside body, dial ' + Math.round(audio.dial.w) + 'px with ' + Math.round(audio.dialGap) + 'px gap');

  // MEDIA
  await evaluate("(function(){document.querySelector('[data-tab=\"media\"]').click(); return true;})()");
  await delay(260);
  a = await audit();
  assertAudit('media', a);
  const media = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var cues = document.querySelector('.widget-cues'); var cb = cues.querySelector('.w-body');
    var spot = document.querySelector('[data-source-row="spotify"]');
    var art = spot.querySelector('.src-art'); var main = spot.querySelector('.src-main');
    var title = spot.querySelector('.src-title'); var sub = spot.querySelector('.src-sub');
    var row = spot; var vol = spot.querySelector('.src-vol');
    var nowW = document.querySelector('.widget-nowPlaying');
    var nart = nowW.querySelector('.now-art'); var ntext = nowW.querySelector('.now-text');
    var rows = Array.prototype.map.call(document.querySelectorAll('[data-source-row]'), function(r){
      var rr = rect(r); var ts = r.querySelector('.src-title'); var vs = r.querySelector('.src-vol');
      var tr = rect(ts); var vr = rect(vs);
      var tcs = getComputedStyle(ts);
      return { id: r.getAttribute('data-source-row'), inside: rr.l>=0 && rr.b <= rect(cues.querySelector('.w-body')).b + 1,
        titleH: tr.h, lineH: parseFloat(tcs.lineHeight), clamp: tcs.webkitLineClamp || tcs.getPropertyValue('-webkit-line-clamp'),
        titleInsideRow: tr.l >= rr.l-1 && tr.r <= rr.r+1 && tr.t >= rr.t-1 && tr.b <= rr.b+1,
        volInsideRow: vr.l >= rr.l-1 && vr.r <= rr.r+1 && vr.t >= rr.t-1 && vr.b <= rr.b+1,
        rowBottom: rr.b, bodyBottom: rect(cues.querySelector('.w-body')).b };
    });
    var sb = rect(cb);
    return { rows: rows,
      selectGap: rect(main).l - rect(art).r, artMarginRight: parseFloat(getComputedStyle(art).marginRight),
      nowGap: rect(ntext).l - rect(nart).r, nowArtMarginLeft: parseFloat(getComputedStyle(ntext).marginLeft),
      cuesOverflow: getComputedStyle(cb).overflowY, cuesTouch: getComputedStyle(cb).touchAction, cuesIos: getComputedStyle(cb).webkitOverflowScrolling,
      cuesScrollable: getComputedStyle(cb).overflowY === 'auto' && cb.scrollHeight >= cb.clientHeight,
      nowTitle: (document.querySelector('.widget-nowPlaying .now-title')||{}).textContent || '',
      subMarginTop: parseFloat(getComputedStyle(sub).marginTop)
    };
  })()`);
  assert.equal(media.cuesOverflow, 'auto', 'MEDIA cues body overflow-y auto');
  assert.equal(media.cuesTouch, 'pan-y', 'MEDIA cues body touch-action pan-y');
  assert.equal(media.selectGap, 12, 'MEDIA .src-art to .src-main spacing is 12px (margin)');
  assert.equal(media.artMarginRight, 12, 'MEDIA .src-art margin-right 12px');
  assert.ok(media.selectGap >= 10, 'MEDIA art to main gap >= 10px');
  assert.equal(media.nowGap, 14, 'MEDIA .now-art to .now-text spacing is 14px (margin)');
  assert.equal(media.nowArtMarginLeft, 14, 'MEDIA .now-text margin-left 14px');
  assert.ok(media.nowGap >= 12, 'MEDIA now art to text gap >= 12px');
  assert.equal(media.rows.length, 3, 'MEDIA has 3 source rows');
  const spotRow = media.rows.find((r) => r.id === 'spotify');
  assert.ok(spotRow.titleInsideRow && spotRow.volInsideRow, 'MEDIA Spotify title and volume row fit inside the row: ' + JSON.stringify(spotRow));
  assert.ok(spotRow.titleH <= spotRow.lineH * 2 + 1.5, 'MEDIA long Spotify title clamps to <= 2 lines: height ' + spotRow.titleH + ' line ' + spotRow.lineH);
  assert.ok(spotRow.titleH >= spotRow.lineH * 1.5, 'MEDIA long Spotify title actually wrapped to 2 lines: height ' + spotRow.titleH);
  assert.equal(String(spotRow.clamp), '2', 'MEDIA title has -webkit-line-clamp 2');
  assert.equal(media.nowTitle, LONG_TITLE, 'MEDIA now playing shows the long Spotify title');
  assert.equal(media.subMarginTop, 2, 'MEDIA source row sub margin-top 2px');
  ok('MEDIA: 3 source rows with Spotify art, src-art margin 12px / gap 12px, now-art gap 14px, long title wraps to 2 lines and fits, cues body scrollable');

  // CONTROL
  await evaluate("(function(){document.querySelector('[data-tab=\"control\"]').click(); return true;})()");
  await delay(260);
  a = await audit();
  assertAudit('control', a);
  const control = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var tag = document.querySelector('.widget-tagMap'); var man = document.querySelector('.widget-controlManifest'); var deck = document.querySelector('.widget-shortcutDeck');
    var tbr = rect(tag.querySelector('.w-body')); var mbr = rect(man.querySelector('.w-body')); var dbr = rect(deck.querySelector('.w-body'));
    var tr = rect(tag), mr = rect(man);
    var tiles = Array.prototype.map.call(tag.querySelectorAll('.tag-grid > *'), function(t){var r=rect(t);return {inside:r.l>=tr.l-1&&r.r<=tr.r+1&&r.t>=tr.t-1&&r.b<=tr.b+1&&r.t>=tbr.t-1&&r.b<=tbr.b+1,h:r.h,w:r.w};});
    var lastTagEl = tag.querySelector('.tag-grid > :last-child');
    var lastTag = lastTagEl ? lastTagEl.getAttribute('data-app-tag') : '';
    var lastText = lastTagEl ? lastTagEl.textContent.replace(/\s+/g, ' ') : '';
    var summaryCount = tag.querySelectorAll('.tag-summary').length;
    var result = man.querySelector('.cd-cell.result'); var rr = rect(result);
    var grid = man.querySelector('.cd-grid'); var gr = rect(grid);
    var foot = man.querySelector('.cd-foot'); var fr = rect(foot);
    var keys = Array.prototype.map.call(deck.querySelectorAll('.sc-key'), function(k){var r=rect(k);return {inside:r.l>=dbr.l-1&&r.r<=dbr.r+1&&r.t>=dbr.t-1&&r.b<=dbr.b+1,h:r.h};});
    return {
      tagBottom: tr.b, manTop: mr.t, tagBodyH: tbr.h, manBodyH: mbr.h,
      tiles: tiles, result: {h:rr.h, inside: rr.b <= mbr.b+1 && rr.l>=mbr.l-1 && rr.r<=mbr.r+1},
      gridInside: gr.t >= mbr.t-1 && gr.b <= mbr.b+1 && gr.l>=mbr.l-1 && gr.r<=mbr.r+1,
      footInside: fr.b <= mbr.b+1 && fr.t >= mbr.t-1,
      keys: keys, lastTag: lastTag, lastText: lastText, summaryCount: summaryCount,
      tagOverflow: getComputedStyle(tag.querySelector('.w-body')).overflowY,
      manOverflow: getComputedStyle(man.querySelector('.w-body')).overflowY,
      deckOverflow: getComputedStyle(deck.querySelector('.w-body')).overflowY
    };
  })()`);
  assert.ok(Math.abs(control.tagBottom - control.manTop) <= 1, 'CONTROL tagMap bottom == controlManifest top: ' + control.tagBottom + ' vs ' + control.manTop);
  assert.ok(control.tagBodyH >= 220 && control.tagBodyH <= 270, 'CONTROL tag map body taller (~248px): ' + control.tagBodyH);
  assert.ok(control.manBodyH >= 220 && control.manBodyH <= 270, 'CONTROL dispatch body shorter (~248px): ' + control.manBodyH);
  assert.equal(control.tiles.length, 8, 'CONTROL tag map has 8 app tiles');
  assert.equal(control.lastTag, 'spotify', 'CONTROL tag map last (07) slot is the Spotify tile: ' + control.lastTag);
  assert.ok(control.lastText.indexOf('SP') >= 0 && control.lastText.indexOf('SPOTIFY') >= 0, 'CONTROL Spotify tile shows its tag and name: ' + control.lastText);
  assert.equal(control.summaryCount, 0, 'CONTROL tag map summary placeholder is replaced by the Spotify tile');
  for (const t of control.tiles) { assert.ok(t.inside, 'CONTROL tag tile inside tag widget/body: ' + JSON.stringify(t)); assert.ok(t.h >= 84 && t.h <= 100, 'CONTROL tag tile compact (84..100px tall): ' + t.h); }
  assert.ok(control.result.h >= 64 && control.result.h < 160, 'CONTROL result cell reasonable height 64..160: ' + control.result.h);
  assert.ok(control.result.inside && control.gridInside && control.footInside, 'CONTROL dispatch cells/grid/foot inside body');
  assert.equal(control.keys.length, 6, 'CONTROL shortcut deck has 6 keys');
  for (const k of control.keys) { assert.ok(k.inside, 'CONTROL shortcut key inside deck/body: ' + JSON.stringify(k)); assert.ok(k.h >= 96 && k.h <= 150, 'CONTROL shortcut key compact (96..150px tall): ' + k.h); }
  assert.equal(control.tagOverflow, 'auto', 'CONTROL tagMap body scroll-capable');
  assert.equal(control.manOverflow, 'hidden', 'CONTROL controlManifest body must not scroll');
  assert.equal(control.deckOverflow, 'hidden', 'CONTROL shortcutDeck body must not scroll');
  const tagOverflowCheck = await evaluate(`(function(){
    var body = document.querySelector('.widget-tagMap .w-body'); var grid = body.querySelector('.tag-grid');
    var before = {sh: body.scrollHeight, ch: body.clientHeight};
    var extra = grid.querySelector('.tag-tile').cloneNode(true); extra.setAttribute('data-extra-test', '1'); grid.appendChild(extra);
    var after = {sh: body.scrollHeight, ch: body.clientHeight, tiles: grid.children.length};
    grid.removeChild(extra);
    return {before: before, after: after};
  })()`);
  assert.ok(tagOverflowCheck.before.sh <= tagOverflowCheck.before.ch + 1, 'CONTROL tag map default 8 tiles fit without scrolling: ' + JSON.stringify(tagOverflowCheck.before));
  assert.ok(tagOverflowCheck.after.sh > tagOverflowCheck.after.ch + 1, 'CONTROL tag map scrolls once extra tiles go beyond the eight app tiles: ' + JSON.stringify(tagOverflowCheck));
  ok('CONTROL: tagMap bottom == manifest top (' + Math.round(control.tagBottom) + '), bodies ' + Math.round(control.tagBodyH) + '/' + Math.round(control.manBodyH) + 'px, 8 compact app tiles including SPOTIFY fit without scrolling (' + Math.round(control.tiles[0].h) + 'px tall) and a 9th tile triggers scroll, dispatch fits without scroll (result ' + Math.round(control.result.h) + 'px), 6 compact shortcut keys inside without scroll (' + Math.round(control.keys[0].h) + 'px tall)');

  // Firefox and Obsidian special panels inside shortcutDeck (live mock).
  await openControlApp('firefox');
  await waitUntil("!!document.querySelector('.widget-shortcutDeck .ff-key')", 'firefox panel');
  a = await audit();
  assertAudit('control-firefox', a);
  const ff = await evaluate(`(function(){var b=document.querySelector('.widget-shortcutDeck .w-body');var w=b.closest('.widget');var wr=w.getBoundingClientRect();var k=b.querySelector('[data-ff-mute]');var kr=k.getBoundingClientRect();var res=b.querySelector('.ov-result');var rr=res.getBoundingClientRect();return {sh:b.scrollHeight,ch:b.clientHeight,sw:b.scrollWidth,cw:b.clientWidth,keyH:kr.height,inside:kr.top>=wr.top-1&&kr.bottom<=wr.bottom+1&&rr.bottom<=wr.bottom+1,inside2:kr.left>=wr.left-1&&kr.right<=wr.right+1};})()`);
  assert.ok(ff.sh <= ff.ch + 1 && ff.sw <= ff.cw + 1, 'Firefox panel fits its body: ' + JSON.stringify(ff));
  assert.ok(ff.inside && ff.inside2 && ff.keyH >= 150, 'Firefox mute key inside widget/body and >= 150px tall: ' + JSON.stringify(ff));
  ok('CONTROL Firefox panel: fits body without overflow, mute key ' + Math.round(ff.keyH) + 'px tall, all descendants inside widget');
  await openControlApp('obsidian');
  await waitUntil("!!document.querySelector('.widget-shortcutDeck .ov-list')", 'obsidian panel');
  a = await audit();
  assertAudit('control-obsidian', a);
  const obs = await evaluate(`(function(){var b=document.querySelector('.widget-shortcutDeck .w-body');var lst=b.querySelector('.ov-list');var key=lst.querySelector('.ov-key');var kr=key.getBoundingClientRect();var wr=b.closest('.widget').getBoundingClientRect();return {sh:b.scrollHeight,ch:b.clientHeight,vaults:lst.querySelectorAll('.ov-key').length,inside:kr.top>=wr.top-1&&kr.bottom<=wr.bottom+1&&kr.left>=wr.left-1&&kr.right<=wr.right+1};})()`);
  assert.ok(obs.sh <= obs.ch + 1, 'Obsidian vault picker fits body without overflow: ' + JSON.stringify(obs));
  assert.equal(obs.vaults, 1, 'Obsidian picker rendered one vault fixture');
  assert.ok(obs.inside, 'Obsidian vault key inside widget');
  ok('CONTROL Obsidian panel: vault picker fits body, vault key inside widget, all descendants inside widget');
  // restore default DSH panel for any later use
  await openControlApp('dsh');

  // DESK
  await evaluate("(function(){document.querySelector('[data-tab=\"desk\"]').click(); return true;})()");
  await delay(220);
  a = await audit();
  assertAudit('desk', a);
  const desk = await evaluate(`(function(){
    function rect(el){var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};}
    var w = document.querySelector('.widget-statusList'); var b = w.querySelector('.w-body'); var br = rect(b);
    var rows = Array.prototype.map.call(w.querySelectorAll('.status-row'), function(r){var x=rect(r);return {h:x.h,t:x.t,b:x.b,inside:x.l>=br.l-1&&x.r<=br.r+1&&x.t>=br.t-1&&x.b<=br.b+1};});
    return {rows:rows, overflow:getComputedStyle(b).overflowY, touch:getComputedStyle(b).touchAction, ios:getComputedStyle(b).webkitOverflowScrolling};
  })()`);
  assert.equal(desk.rows.length, 4, 'DESK link map has 4 status rows');
  for (const r of desk.rows) assert.ok(r.inside, 'DESK status row inside body: ' + JSON.stringify(r));
  assert.equal(desk.overflow, 'auto', 'DESK link map body scroll-capable');
  assert.equal(desk.touch, 'pan-y', 'DESK link map body touch-action pan-y');
  ok('DESK: 4 status rows inside link map body, body overflow-y auto / pan-y / iOS touch scroll');

  // Build marker: footer-right on every live tab names BUILD 2.
  for (const tab of tabs) {
    await evaluate("(function(){document.querySelector('[data-tab=\"" + tab + "\"]').click(); return true;})()");
    await delay(140);
    const right = await evaluate("(document.querySelector('[data-foot-right]')||{}).textContent || ''");
    assert.equal(right, tab === 'control' ? 'TOP DECK · CONTROL · BUILD 7' : 'TOP DECK · LIVE · BUILD 7', 'bridge ' + tab + ' footer-right');
  }

  /* ——— Static local-demo mode: all six tabs + empty/demo cues spacing ——— */
  await openTab(staticUrl, 'rec');
  for (const tab of tabs) {
    await evaluate("(function(){document.querySelector('[data-tab=\"" + tab + "\"]').click(); return true;})()");
    await delay(150);
    const sa = await audit();
    assertAudit('static-' + tab, sa);
    assert.equal(await evaluate("(document.querySelector('[data-foot-right]')||{}).textContent || ''"), 'LAYOUT 02 · TOP DECK · BUILD 7', 'static ' + tab + ' footer-right shows BUILD 7');
  }
  ok('static local-demo: all six tabs pass widget containment, scrollable capabilities and non-scrollable body fit');
  const indexHtml = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
  const assetRefs = (indexHtml.match(/(?:href|src)="[^"]+\.(?:css|js)(?:\?[^"]*)?"/g) || []).sort();
  assert.deepEqual(assetRefs, [
    'href="live.css?v=20261222b7"',
    'href="theme.css?v=20261222b7"',
    'href="widgets.css?v=20261222b7"',
    'src="topdeck.js?v=20261222b7"'
  ], 'index.html links exactly the four versioned assets: ' + JSON.stringify(assetRefs));
  ok('BUILD 7 marker on all six bridge tabs and all six static tabs footer-right; index.html links only versioned theme.css, widgets.css, live.css and topdeck.js at ?v=20261222b7');
  await evaluate("(function(){document.querySelector('[data-tab=\"media\"]').click(); return true;})()");
  await delay(150);
  const staticMedia = await evaluate(`(function(){
    var d=document.querySelector('.src-empty'), sub=d.querySelector('.src-empty-sub');
    var list=document.querySelector('.src-demo-list'); var spans=list.querySelectorAll('span');
    var cs=getComputedStyle(sub); var s0=getComputedStyle(spans[0]); var sLast=getComputedStyle(spans[spans.length-1]);
    var fb=document.querySelector('.footbar'); var fcs=getComputedStyle(fb);
    return {subMarginTop: cs.marginTop, firstMarginRight: s0.marginRight, lastMarginRight: sLast.marginRight, footGap: fcs.columnGap, emptyInside: (function(){var wr=document.querySelector('.widget-cues').getBoundingClientRect();var r=d.getBoundingClientRect();return r.top>=wr.top-1&&r.bottom<=wr.bottom+1&&r.left>=wr.left-1&&r.right<=wr.right+1;})()};
  })()`);
  assert.equal(staticMedia.subMarginTop, '7px', 'MEDIA empty sub uses margin-top 7px (no flex gap)');
  assert.equal(staticMedia.firstMarginRight, '6px', 'MEDIA demo list spans use margin-right 6px');
  assert.equal(staticMedia.lastMarginRight, '0px', 'MEDIA demo list last span has no margin-right');
  assert.equal(staticMedia.footGap, '18px', 'footer grid column gap 18px');
  assert.ok(staticMedia.emptyInside, 'MEDIA empty state inside widget');
  ok('static MEDIA: empty state uses margin spacing (7px sub, 6px demo-list margins, 0 last) and footer column-gap 18px');

  // CSS declaration check: every scrollable widget body carries the iOS 12 momentum-scroll and
  // overscroll declarations. Desktop Chrome ignores the Apple-only property in CSSOM, so verify
  // the parsed stylesheet source alongside the computed overflow-y / touch-action checks above.
  const widgetsCssText = fs.readFileSync(path.join(APP_DIR, 'widgets.css'), 'utf8');
  const scrollClasses = ['mixer', 'cues', 'tagMap', 'statusList'];
  const scrollFound = new Set();
  const scrollRuleRe = /([^{}]+)\{([^{}]*)\}/g;
  let srm;
  while ((srm = scrollRuleRe.exec(widgetsCssText))) {
    const sel = srm[1];
    const block = srm[2];
    for (const c of scrollClasses) {
      if (sel.indexOf('.widget-' + c + ' .w-body') < 0) continue;
      scrollFound.add(c);
      for (const decl of ['overflow-y: auto', 'overflow-x: hidden', '-webkit-overflow-scrolling: touch', 'touch-action: pan-y', 'overscroll-behavior: contain']) {
        assert.ok(block.indexOf(decl) >= 0, '.widget-' + c + ' .w-body must declare ' + decl);
      }
    }
  }
  for (const c of scrollClasses) assert.ok(scrollFound.has(c), 'scrollable body rule found for .widget-' + c);
  ok('CSS: all 4 scrollable widget bodies (mixer, cues, tagMap, statusList) declare overflow-y auto, overflow-x hidden, -webkit-overflow-scrolling touch, touch-action pan-y, overscroll-behavior contain');

  // CSS static check: no bare flex `gap:` declarations in the app stylesheets; grid gaps allowed.
  const cssFiles = ['widgets.css', 'theme.css', 'live.css'].map((f) => path.join(APP_DIR, f));
  let bareGap = 0;
  for (const f of cssFiles) {
    const css = fs.readFileSync(f, 'utf8');
    const matches = css.match(/(^|[;\s{])(gap|row-gap|column-gap)\s*:/g) || [];
    // column-gap on the CSS grid footer is legitimate when paired with grid-column-gap.
    const allowed = (f.endsWith('theme.css') ? 1 : 0);
    assert.ok(matches.length <= allowed, path.basename(f) + ' has unexpected bare gap declarations: ' + JSON.stringify(matches));
    bareGap += matches.length;
  }
  assert.equal(bareGap, 1, 'only the footer column-gap fallback remains');
  ok('CSS: zero flex gap declarations; only the footer grid column-gap fallback remains alongside grid-column-gap');

  assert.deepEqual(runtimeErrors, [], 'no page exceptions or console errors');
  ok('no page exceptions or console errors');
  console.log('layout UI integration: PASS (' + checks + ' checks, viewport 1024x768)');
} catch (err) {
  console.error('layout UI integration: FAIL - ' + (err && err.stack ? err.stack : String(err)));
  console.error('runtime errors: ' + JSON.stringify(runtimeErrors));
  process.exitCode = 1;
} finally {
  try { if (cdp) cdp.close(); } catch (e) {}
  try { for (const client of wss.clients) client.terminate(); wss.close(); } catch (e) {}
  try { if (chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
  try { liveServer.close(); staticServer.close(); } catch (e) {}
}
