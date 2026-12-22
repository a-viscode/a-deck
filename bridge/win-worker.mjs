// A-DECK — persistent PowerShell helper worker client.
// Lazy-spawns ONE long-lived child per helper module, serializes request lines
// through it (one in-flight at a time), matches one JSON response line per
// request, and resolves null on failure so callers can fall back to one-shot.
// The child and its pipes are unref'd so it never keeps the parent Node process
// alive; closing the parent closes stdin, and the worker exits at EOF.
import { spawn } from 'node:child_process';

const MAX_BUFFER = 4 * 1024 * 1024;

export function createWorkerClient(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const spawnFn = typeof opts.spawnFn === 'function' ? opts.spawnFn : spawn;
  const command = typeof opts.command === 'string' ? opts.command : 'powershell.exe';
  const argsFn = typeof opts.args === 'function' ? opts.args : () => [];
  const scriptPathFn = typeof opts.scriptPath === 'function' ? opts.scriptPath : () => null;
  const envFn = typeof opts.env === 'function' ? opts.env : () => process.env;
  const parseResponse = typeof opts.parseResponse === 'function'
    ? opts.parseResponse
    : (text) => JSON.parse(text);
  const defaultTimeout = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 12000;
  const maxFailures = Number.isFinite(opts.maxFailures) && opts.maxFailures > 0 ? opts.maxFailures : 2;

  let child = null;
  let buffer = '';
  let inFlight = null;
  const queue = [];
  let failures = 0;
  let disabled = false;
  let spawnCount = 0;

  function failPending() {
    if (inFlight) {
      const current = inFlight;
      inFlight = null;
      clearTimeout(current.timer);
      current.resolve(null);
    }
    while (queue.length) {
      const q = queue.shift();
      q.resolve(null);
    }
  }

  function noteFailure() {
    failures += 1;
    if (failures >= maxFailures) disabled = true;
  }

  function handleGone(proc) {
    if (child !== proc) return;
    const hadInFlight = !!inFlight;
    child = null;
    buffer = '';
    if (hadInFlight) noteFailure();
    failPending();
    // Requests that arrive later lazily respawn unless the worker was disabled.
  }

  function handleLine(proc, line) {
    if (child !== proc || !inFlight) return;
    const text = line.trim();
    if (!text) return;
    let parsed;
    try {
      parsed = parseResponse(text);
    } catch (e) {
      return; // stray non-JSON output: ignore; the request timeout remains armed
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const current = inFlight;
    inFlight = null;
    clearTimeout(current.timer);
    failures = 0;
    current.resolve(parsed);
    pump();
  }

  function handleData(proc, chunk) {
    if (child !== proc) return;
    buffer += chunk.toString('utf8');
    if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER);
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      handleLine(proc, line);
    }
  }

  function spawnChild() {
    if (child) return child;
    if (disabled) return null;
    const scriptPath = scriptPathFn();
    if (!scriptPath) {
      disabled = true;
      return null;
    }
    let proc;
    try {
      proc = spawnFn(command, argsFn(scriptPath), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: envFn() });
    } catch (e) {
      noteFailure();
      return null;
    }
    if (!proc || !proc.stdin || !proc.stdout) {
      noteFailure();
      return null;
    }
    child = proc;
    buffer = '';
    spawnCount += 1;
    try {
      if (typeof proc.stdout.setEncoding === 'function') proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => handleData(proc, chunk));
      proc.stdin.on('error', () => {});
      proc.on('error', () => handleGone(proc));
      proc.on('exit', () => handleGone(proc));
      proc.on('close', () => handleGone(proc));
      if (typeof proc.unref === 'function') proc.unref();
      if (proc.stdin && typeof proc.stdin.unref === 'function') proc.stdin.unref();
      if (proc.stdout && typeof proc.stdout.unref === 'function') proc.stdout.unref();
      if (proc.stderr && typeof proc.stderr.unref === 'function') proc.stderr.unref();
    } catch (e) {}
    return proc;
  }

  function pump() {
    if (inFlight) return;
    const next = queue.shift();
    if (!next) return;
    const proc = spawnChild();
    if (!proc) {
      next.resolve(null);
      pump();
      return;
    }
    const timeoutMs = Number.isFinite(next.timeoutMs) && next.timeoutMs > 0 ? next.timeoutMs : defaultTimeout;
    inFlight = next;
    next.timer = setTimeout(() => {
      if (inFlight !== next) return;
      inFlight = null;
      noteFailure();
      try { proc.kill(); } catch (e) {}
      if (child === proc) {
        child = null;
        buffer = '';
      }
      next.resolve(null);
      while (queue.length) {
        const q = queue.shift();
        q.resolve(null);
      }
    }, timeoutMs);
    try {
      proc.stdin.write(next.line + '\n');
    } catch (e) {
      clearTimeout(next.timer);
      inFlight = null;
      noteFailure();
      next.resolve(null);
      try { proc.kill(); } catch (e2) {}
      if (child === proc) {
        child = null;
        buffer = '';
      }
      pump();
    }
  }

  function request(line, timeoutMs) {
    if (typeof line !== 'string' || !line) return Promise.resolve(null);
    if (/[\r\n]/.test(line)) return Promise.resolve(null);
    if (disabled) return Promise.resolve(null);
    return new Promise((resolve) => {
      queue.push({ line: line, timeoutMs: timeoutMs, resolve: resolve, timer: null });
      pump();
    });
  }

  function stop() {
    const proc = child;
    child = null;
    buffer = '';
    try { if (proc) proc.kill(); } catch (e) {}
    failPending();
  }

  function stats() {
    return { alive: !!child, inFlight: !!inFlight, queued: queue.length, failures: failures, disabled: disabled, spawns: spawnCount };
  }

  return { request, stop, stats };
}
