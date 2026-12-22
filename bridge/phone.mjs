// Android phone link for the A-DECK bridge.
// Transport: adb over the private LAN (wireless debugging). Video: low-fps
// screencap -> sharp JPEG frames served by the bridge, cached for the iPad.
// Touch: adb shell input tap/swipe. Auto-discovers the changing mDNS port.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { parseAdbDevice, parseMdnsConnectAddress, clamp } from './core.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BRIDGE_DIR, '..');
const FRAME_WIDTH = 592;
const FRAME_HEIGHT = 1296;
const FRAME_INTERVAL_MS = 350;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createPhoneLink(cfg, hooks) {
  const onState = hooks.onState || function () {};
  const onFrame = hooks.onFrame || function () {};
  const adbPath = path.resolve(BRIDGE_DIR, cfg.tools.adb);
  const tempDir = path.join(ROOT, 'logs', 'temp');
  fs.mkdirSync(tempDir, { recursive: true });

  let stopped = false;
  let connected = false;
  let serial = null;
  let discovering = false;
  let capturing = false;
  let latestFrame = null;
  let lastError = null;
  let seq = 0;

  function adbEnv() {
    const env = Object.assign({}, process.env);
    // Some Windows shells' default temp path was not writable for adb; keep it here.
    env.TEMP = tempDir;
    env.TMP = tempDir;
    return env;
  }

  function runAdb(args, options) {
    const opts = options || {};
    const timeoutMs = opts.timeoutMs || 8000;
    return new Promise((resolve, reject) => {
      const child = spawn(adbPath, args, {
        cwd: ROOT,
        env: adbEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const out = [];
      const err = [];
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { child.kill(); } catch (e) {}
        reject(new Error('adb timeout: ' + args.slice(0, 3).join(' ')));
      }, timeoutMs);
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const stdout = Buffer.concat(out);
        const stderr = Buffer.concat(err).toString('utf8').trim();
        if (code !== 0) {
          reject(new Error(stderr || ('adb exited ' + code)));
          return;
        }
        resolve(stdout);
      });
    });
  }

  function state(extra) {
    const base = {
      connected,
      serial,
      error: lastError,
      hasFrame: !!latestFrame,
      frameSeq: latestFrame ? latestFrame.seq : 0
    };
    return Object.assign(base, extra || {});
  }

  function publishState(extra) {
    onState(state(extra));
  }

  async function markConnected(nextSerial) {
    if (connected || stopped) return;
    connected = true;
    serial = nextSerial;
    lastError = null;
    latestFrame = null;
    publishState();
    console.log('[phone] connected ' + serial);
    captureLoop();
  }

  function markDisconnected(error) {
    const was = connected;
    connected = false;
    serial = null;
    latestFrame = null;
    if (error) lastError = error;
    if (was) console.log('[phone] offline: ' + (lastError || 'unknown'));
    publishState();
    if (!stopped) {
      setTimeout(discover, 1500);
    }
  }

  async function discover() {
    if (stopped || connected || discovering) return;
    discovering = true;
    try {
      // Reuse a device that adb already knows about.
      let devices = '';
      try {
        devices = (await runAdb(['devices', '-l'], { timeoutMs: 5000 })).toString('utf8');
        const existing = parseAdbDevice(devices);
        if (existing) {
          discovering = false;
          await markConnected(existing);
          return;
        }
      } catch (e) {}

      let mdns = '';
      try {
        mdns = (await runAdb(['mdns', 'services'], { timeoutMs: 6000 })).toString('utf8');
      } catch (e) {}
      const address = parseMdnsConnectAddress(mdns);
      if (address) {
        try {
          await runAdb(['connect', address], { timeoutMs: 6000 });
        } catch (e) {}
        devices = (await runAdb(['devices', '-l'], { timeoutMs: 5000 })).toString('utf8');
        const existing = parseAdbDevice(devices);
        if (existing) {
          discovering = false;
          await markConnected(existing);
          return;
        }
      }
    } catch (e) {
      lastError = String(e && e.message || e);
    } finally {
      discovering = false;
    }
    if (!stopped && !connected) {
      setTimeout(discover, 4000);
    }
  }

  async function captureLoop() {
    if (capturing) return;
    capturing = true;
    console.log('[phone] capture loop started');
    while (connected && !stopped) {
      const started = Date.now();
      try {
        const png = await runAdb(['-s', serial, 'exec-out', 'screencap', '-p'], { timeoutMs: 9000 });
        if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) {
          throw new Error('screencap did not return a PNG');
        }
        const screenWidth = png.readUInt32BE(16);
        const screenHeight = png.readUInt32BE(20);
        const jpeg = await sharp(png)
          .resize(FRAME_WIDTH, FRAME_HEIGHT, { fit: 'fill' })
          .jpeg({ quality: 68 })
          .toBuffer();
        seq += 1;
        latestFrame = {
          seq,
          buffer: jpeg,
          width: FRAME_WIDTH,
          height: FRAME_HEIGHT,
          screenWidth,
          screenHeight
        };
        onFrame({
          seq,
          width: FRAME_WIDTH,
          height: FRAME_HEIGHT,
          screenWidth,
          screenHeight
        });
      } catch (e) {
        if (!stopped) {
          lastError = String(e && e.message || e);
          connected = false;
          serial = null;
          latestFrame = null;
          console.log('[phone] capture stopped: ' + lastError);
          publishState();
          capturing = false;
          setTimeout(discover, 1500);
          return;
        }
      }
      const wait = Math.max(0, FRAME_INTERVAL_MS - (Date.now() - started));
      await sleep(wait);
    }
    capturing = false;
  }

  async function tap(nx, ny) {
    if (!connected || !serial || !latestFrame) {
      throw new Error('Phone mirror is not connected');
    }
    const x = Math.round(clamp(Number(nx), 0, 1) * latestFrame.screenWidth);
    const y = Math.round(clamp(Number(ny), 0, 1) * latestFrame.screenHeight);
    await runAdb(['-s', serial, 'shell', 'input', 'tap', String(x), String(y)], { timeoutMs: 5000 });
    return { x, y };
  }

  async function swipe(x1, y1, x2, y2, durationMs) {
    if (!connected || !serial || !latestFrame) {
      throw new Error('Phone mirror is not connected');
    }
    const w = latestFrame.screenWidth;
    const h = latestFrame.screenHeight;
    const ax = Math.round(clamp(Number(x1), 0, 1) * w);
    const ay = Math.round(clamp(Number(y1), 0, 1) * h);
    const bx = Math.round(clamp(Number(x2), 0, 1) * w);
    const by = Math.round(clamp(Number(y2), 0, 1) * h);
    const dur = Math.round(clamp(Number(durationMs) || 220, 80, 1000));
    await runAdb(['-s', serial, 'shell', 'input', 'swipe', String(ax), String(ay), String(bx), String(by), String(dur)], { timeoutMs: 5000 });
    return { ax, ay, bx, by, dur };
  }

  async function start() {
    if (stopped) return;
    try {
      await runAdb(['start-server'], { timeoutMs: 10000 });
    } catch (e) {
      lastError = String(e && e.message || e);
    }
    discover();
  }

  function stop() {
    stopped = true;
    connected = false;
  }

  function getFrame() {
    return latestFrame;
  }

  return {
    start,
    stop,
    tap,
    swipe,
    getFrame,
    state: () => state()
  };
}
