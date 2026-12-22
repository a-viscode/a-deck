// Pure helpers shared by the A-DECK bridge (no I/O).
export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function parseTimecodeMs(timecode) {
  if (typeof timecode !== 'string') return 0;
  const m = timecode.match(/^(\d+):(\d+):(\d+)(?:\.(\d+))?$/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const frac = m[4] ? Number(('0.' + m[4])) : 0;
  return Math.round(((h * 60 + min) * 60 + s + frac) * 1000);
}

// obs-websocket InputVolumeMeters gives linear amplitude multipliers per channel.
// OBS's visible meter spans about -60..0 dBFS; silence is below that.
export function levelNormFromMul(inputLevelsMul) {
  let peak = 0;
  if (Array.isArray(inputLevelsMul)) {
    for (const channel of inputLevelsMul) {
      if (!Array.isArray(channel)) continue;
      for (const v of channel) {
        if (typeof v === 'number' && isFinite(v) && v > peak) peak = v;
      }
    }
  }
  const db = 20 * Math.log10(Math.max(peak, 1e-9));
  return clamp((db + 60) / 60, 0, 1);
}

export function tokenFromRequest(reqUrl, cookieHeader) {
  try {
    const u = new URL(reqUrl, 'http://localhost');
    const t = u.searchParams.get('t');
    if (t) return t;
  } catch (e) {}
  if (typeof cookieHeader === 'string') {
    const parts = cookieHeader.split(';');
    for (const part of parts) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      if (part.slice(0, i).trim() === 'deck_token') {
        try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return part.slice(i + 1).trim(); }
      }
    }
  }
  return '';
}

export function parseAdbDevice(devicesText) {
  const lines = String(devicesText || '').split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('List of devices') || line.startsWith('*')) continue;
    const m = line.match(/^(\S+)\s+device(?:\s|$)/);
    if (m) return m[1];
  }
  return null;
}

export function parseMdnsConnectAddress(mdnsText) {
  const m = String(mdnsText || '').match(/_adb-tls-connect\._tcp\s+(\d{1,3}(?:\.\d{1,3}){3}:\d+)/);
  return m ? m[1] : null;
}
