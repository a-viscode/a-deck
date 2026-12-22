// Headless Chromium CDP check of the FIREFOX MUTE custom C2 panel at 1024x768.
// Uses deterministic mock bridge + static preview servers, a temp Chrome profile, and no real audio.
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
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff'
};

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

const apps = [
  { id: 'firefox', open: true }, { id: 'obsidian', open: true }, { id: 'dsh', open: false },
  { id: 'dvr', open: false }, { id: 'obs', open: false }, { id: 'vscode', open: false }, { id: 'figma', open: false }
];
const extras = (muted, session) => ({
  obsidian: { vaults: [{ name: 'TestVault', active: true }] },
  firefox: { muted: muted, session: session }
});

const liveServer = http.createServer(appHandler(true));
const wss = new WebSocketServer({ server: liveServer });
const livePort = await listen(liveServer);
let active = null;
const dispatches = [];
wss.on('connection', (ws) => {
  active = ws;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg && msg.type === 'controlDispatch') dispatches.push(msg);
  });
  ws.send(JSON.stringify({
    type: 'controlState', bridge: false, error: 'CONTROL_NOT_CONFIGURED', apps: apps,
    supported: ['open', 'toggle', 'quit'], extras: extras(null, false)
  }));
});
function pushState(ready, muted, session) {
  active.send(JSON.stringify({
    type: 'controlState', bridge: ready, error: ready ? null : 'CONTROL_NOT_CONFIGURED', apps: apps,
    supported: ['open', 'toggle', 'quit'], extras: extras(muted, session)
  }));
}
function pushResult(ok, result, muted, session) {
  active.send(JSON.stringify({
    type: 'controlResult', appId: 'firefox', act: 'mute', ok: ok, result: result,
    muted: muted, session: session, apps: apps, extras: extras(muted, session)
  }));
}

const staticServer = http.createServer(appHandler(false));
const staticPort = await listen(staticServer);
const debugPort = await freePort();
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ashua-ff-chrome-'));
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
    throw new Error('timeout waiting for ' + label + '; state=' + JSON.stringify(await panel()));
  }
  async function navigate(url) {
    await send('Page.navigate', { url });
    await waitUntil("document.readyState === 'complete' && !!document.querySelector('[data-tab=\"control\"]')", 'page load');
    await evaluate("(function(){var b=document.querySelector('[data-tab=\"control\"]'); b.click(); return true;})()");
    await waitUntil("!!document.querySelector('[data-app-tag=\"firefox\"]')", 'control tab');
    await evaluate("(function(){document.querySelector('[data-app-tag=\"firefox\"]').click(); return true;})()");
    await waitUntil("!!document.querySelector('.widget-shortcutDeck .ov-head, .widget-shortcutDeck .sc-grid')", 'deck panel');
  }
  const panelExpr = "(function(){var p=document.querySelector('.widget-shortcutDeck'); if(!p) return null;" +
    "var k=p.querySelector('[data-ff-mute]'); var s=p.querySelector('.ff-state'); var r=p.querySelector('.ov-r');" +
    "var m=document.querySelector('.widget-controlManifest');" +
    "return {key:k?{label:(k.querySelector('.ff-k-label')||{}).textContent||'',sub:(k.querySelector('.ff-k-sub')||{}).textContent||'',disabled:!!k.disabled,cls:String(k.className),pressed:k.getAttribute('aria-pressed')}:null," +
    "stateTitle:s?((s.querySelector('.ov-state-title')||{}).textContent||''):'',stateSub:s?((s.querySelector('.ov-state-sub')||{}).textContent||''):''," +
    "hint:(p.querySelector('.ov-hint')||{}).textContent||'',count:(p.querySelector('.ov-count')||{}).textContent||''," +
    "result:r?r.textContent:'',monitor:m?m.innerText.replace(/\\s+/g,' ').trim():''};})()";
  const panel = () => evaluate(panelExpr);
  const layoutExpr = "(function(){var b=document.querySelector('.widget-shortcutDeck .w-body'); var w=b.closest('.widget');" +
    "var wr=w.getBoundingClientRect(); function box(sel){var el=b.querySelector(sel); if(!el) return null; var r=el.getBoundingClientRect();" +
    "return {w:Math.round(r.width),h:Math.round(r.height),inside:r.top>=wr.top-1&&r.bottom<=wr.bottom+1&&r.left>=wr.left-1&&r.right<=wr.right+1};}" +
    "return {widget:{w:Math.round(wr.width),h:Math.round(wr.height)},body:{cw:b.clientWidth,ch:b.clientHeight,sw:b.scrollWidth,sh:b.scrollHeight}," +
    "overflow:b.scrollHeight>b.clientHeight+1||b.scrollWidth>b.clientWidth+1,key:box('[data-ff-mute]'),stage:box('.ff-stage'),result:box('.ov-result')};})()";
  const layout = () => evaluate(layoutExpr);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await navigate('http://127.0.0.1:' + livePort + '/');
  assert.ok(active, 'mock bridge socket connected');

  // 1. Offline control state.
  await waitUntil("(function(){var s=document.querySelector('.widget-shortcutDeck .ov-state-title');return !!s && s.textContent==='CONTROL BRIDGE OFFLINE';})()", 'offline state');
  let p = await panel();
  assert.equal(p.key, null);
  assert.equal(p.result, 'BRIDGE OFFLINE');
  assert.equal(p.count, 'OFFLINE');
  console.log('ok - offline panel: CONTROL BRIDGE OFFLINE, no key, result BRIDGE OFFLINE');

  // 2. Ready but no Firefox audio session.
  pushState(true, null, false);
  await waitUntil("(function(){var s=document.querySelector('.widget-shortcutDeck .ov-state-title');return !!s && s.textContent==='NO AUDIO SESSION';})()", 'no-session state');
  p = await panel();
  assert.equal(p.key, null);
  assert.ok(p.hint.indexOf('FIREFOX IS NOT PLAYING AUDIO RIGHT NOW') >= 0);
  assert.equal(p.result, 'NO AUDIO SESSION');
  assert.equal(p.count, 'NO SESSION');
  console.log('ok - no-session panel: disabled/empty NO AUDIO SESSION, hint exact, no fake mute key');

  // 3. Live unmuted session.
  pushState(true, false, true);
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && !k.disabled && k.querySelector('.ff-k-label').textContent==='MUTE FIREFOX';})()", 'unmuted key');
  p = await panel();
  assert.equal(p.key.label, 'MUTE FIREFOX');
  assert.equal(p.key.sub, 'FIREFOX AUDIO UNMUTED');
  assert.equal(p.key.pressed, 'false');
  assert.equal(p.key.disabled, false);
  assert.ok(p.key.cls.indexOf('is-muted') < 0);
  const layoutUnmuted = await layout();
  assert.equal(layoutUnmuted.overflow, false);
  assert.ok(layoutUnmuted.stage && layoutUnmuted.stage.inside && layoutUnmuted.key.inside && layoutUnmuted.result.inside);
  assert.ok(layoutUnmuted.key.h >= 150 && layoutUnmuted.key.w >= 300);
  console.log('ok - unmuted panel: MUTE FIREFOX / FIREFOX AUDIO UNMUTED; layout=' + JSON.stringify(layoutUnmuted));

  // 4. Click -> pending -> duplicate click guard -> muted result.
  await evaluate("(function(){document.querySelector('[data-ff-mute]').click();return true;})()");
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && k.disabled && k.querySelector('.ff-k-label').textContent==='MUTING…';})()", 'muting pending');
  assert.equal(dispatches.length, 1);
  assert.deepEqual(dispatches[0], { type: 'controlDispatch', app: 'firefox', act: 'mute' });
  p = await panel();
  assert.equal(p.result, 'MUTING…');
  await evaluate("(function(){document.querySelector('[data-ff-mute]').click();return true;})()");
  await delay(250);
  assert.equal(dispatches.length, 1, 'pending key must not dispatch twice');
  pushResult(true, 'MUTED', true, true);
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && !k.disabled && k.classList.contains('is-muted') && k.querySelector('.ff-k-label').textContent==='UNMUTE FIREFOX';})()", 'muted result');
  p = await panel();
  assert.equal(p.key.sub, 'FIREFOX AUDIO MUTED');
  assert.equal(p.key.pressed, 'true');
  assert.equal(p.result, 'MUTED');
  assert.equal(p.count, 'MUTED');
  assert.ok(p.monitor.indexOf('MUTE · FIREFOX') >= 0 && p.monitor.indexOf('MUTED') >= 0);
  const layoutMuted = await layout();
  assert.equal(layoutMuted.overflow, false);
  assert.ok(layoutMuted.stage && layoutMuted.stage.inside && layoutMuted.key.inside && layoutMuted.result.inside);
  console.log('ok - pending + single dispatch + muted panel: UNMUTE FIREFOX / FIREFOX AUDIO MUTED / MUTED; activeKey=' + JSON.stringify(layoutMuted.key));

  // 5. Click -> UNMUTING… -> unmuted result.
  await evaluate("(function(){document.querySelector('[data-ff-mute]').click();return true;})()");
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && k.disabled && k.querySelector('.ff-k-label').textContent==='UNMUTING…';})()", 'unmuting pending');
  assert.equal(dispatches.length, 2);
  pushResult(true, 'UNMUTED', false, true);
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && !k.disabled && !k.classList.contains('is-muted') && k.querySelector('.ff-k-label').textContent==='MUTE FIREFOX';})()", 'unmuted result');
  p = await panel();
  assert.equal(p.key.sub, 'FIREFOX AUDIO UNMUTED');
  assert.equal(p.result, 'UNMUTED');
  assert.equal(p.count, 'UNMUTED');
  assert.ok(p.monitor.indexOf('UNMUTE · FIREFOX') >= 0 && p.monitor.indexOf('UNMUTED') >= 0);
  console.log('ok - pending UNMUTING… + unmuted result: MUTE FIREFOX / UNMUTED; monitor shows UNMUTE · FIREFOX');

  // 6. Honest helper failure mapping.
  await evaluate("(function(){document.querySelector('[data-ff-mute]').click();return true;})()");
  await waitUntil("(function(){var k=document.querySelector('[data-ff-mute]');return !!k && k.disabled && k.querySelector('.ff-k-label').textContent==='MUTING…';})()", 'failure pending');
  assert.equal(dispatches.length, 3);
  pushResult(false, 'AUDIO_HELPER_FAILED', null, false);
  await waitUntil("(function(){var r=document.querySelector('.widget-shortcutDeck .ov-r');return !!r && r.textContent==='AUDIO HELPER FAILED';})()", 'helper failure result');
  p = await panel();
  assert.equal(p.stateTitle, 'NO AUDIO SESSION');
  assert.equal(p.result, 'AUDIO HELPER FAILED');
  assert.ok(p.monitor.indexOf('AUDIO HELPER FAILED') >= 0 && p.monitor.indexOf('MUTE · FIREFOX') >= 0);
  console.log('ok - AUDIO_HELPER_FAILED rendered as AUDIO HELPER FAILED; monitor readable; 3 dispatches total');

  // 7. Static preview (no /api/info) keeps the old six-key deck.
  await navigate('http://127.0.0.1:' + staticPort + '/');
  await waitUntil("document.querySelectorAll('.widget-shortcutDeck [data-sc-action]').length===6 && !document.querySelector('[data-ff-mute]')", 'static six-key demo');
  const staticKeys = await evaluate("Array.prototype.map.call(document.querySelectorAll('.widget-shortcutDeck [data-sc-action]'),function(b){return b.getAttribute('data-sc-action');})");
  assert.deepEqual(staticKeys, ['open', 'next', 'toggle', 'new', 'quick', 'quit']);
  console.log('ok - static demo keeps six-key deck: ' + staticKeys.join(','));

  assert.deepEqual(runtimeErrors, [], 'no page exceptions or console errors');
  console.log('ok - no page exceptions or console errors');
  console.log('firefox UI integration: PASS (viewport 1024x768)');
} catch (err) {
  console.error('firefox UI integration: FAIL - ' + (err && err.stack ? err.stack : String(err)));
  console.error('runtime errors: ' + JSON.stringify(runtimeErrors));
  process.exitCode = 1;
} finally {
  try { if (cdp) cdp.close(); } catch (e) {}
  try { for (const client of wss.clients) client.terminate(); wss.close(); } catch (e) {}
  try { if (chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
  try { liveServer.close(); staticServer.close(); } catch (e) {}
}
