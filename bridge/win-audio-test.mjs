// Assert-based tests for the A-DECK Windows audio mute helper.
// Run from bridge/: node win-audio-test.mjs
import assert from 'node:assert/strict';
import {
  createAudioMute,
  parseHelperOutput,
  parseVolumeOutput,
  clampAppVolume,
  MEDIA_VOLUME_TARGETS,
  nextMuteState,
  normalizeTargets,
  ENCODED_AUDIO_HELPER,
  AUDIO_HELPER_SCRIPT,
  AUDIO_HELPER_MODES,
  encodeAudioRequest,
  audioWorkerStats,
  stopAudioWorker
} from './win-audio.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('ok - ' + name);
}

function makeFake(initialSessions) {
  let sessions = initialSessions.map((s) => ({ ...s }));
  const calls = [];
  const runPs = async (mode, config) => {
    calls.push({ mode, config: { ...config, targets: config.targets.slice() } });
    if (mode === 'status') return { ok: true, sessions: sessions.map((s) => ({ ...s })) };
    if (mode === 'set') {
      sessions = sessions.map(() => ({ muted: config.muted === true }));
      return { ok: true, sessions: sessions.map((s) => ({ ...s })) };
    }
    return { ok: false, error: 'AUDIO_BAD_MODE' };
  };
  return { runPs, calls, snapshot: () => sessions.map((s) => ({ ...s })) };
}

await test('parse: muted, unmuted, mixed and no-session rows', () => {
  assert.deepEqual(parseHelperOutput({ ok: true, sessions: [{ muted: true }, { muted: true }] }),
    { ok: true, muted: true, session: true });
  assert.deepEqual(parseHelperOutput({ ok: true, sessions: [{ muted: false }, { muted: false }] }),
    { ok: true, muted: false, session: true });
  assert.deepEqual(parseHelperOutput({ ok: true, sessions: [{ muted: true }, { muted: false }] }),
    { ok: true, muted: false, session: true });
  assert.deepEqual(parseHelperOutput({ ok: true, sessions: [] }),
    { ok: true, muted: null, session: false });
  assert.deepEqual(parseHelperOutput('{"ok":true,"sessions":[{"muted":true}]}'),
    { ok: true, muted: true, session: true });
});

await test('parse: helper errors and best-known session flag', () => {
  assert.deepEqual(parseHelperOutput({ ok: false, error: 'AUDIO_COM_FAILED' }),
    { ok: false, muted: null, session: false, error: 'AUDIO_COM_FAILED' });
  assert.deepEqual(parseHelperOutput({ ok: false, error: 'bad code!' }),
    { ok: false, muted: null, session: false, error: 'AUDIO_HELPER_FAILED' });
  assert.deepEqual(parseHelperOutput({ ok: false, error: 'AUDIO_SET_MUTE_FAILED', sessions: [{ muted: true }] }),
    { ok: false, muted: null, session: true, error: 'AUDIO_SET_MUTE_FAILED' });
});

await test('parse: malformed helper output never becomes a mute state', () => {
  const malformed = [
    null, undefined, 42, '', 'not json', '{', '[]', [],
    { ok: true }, { ok: true, sessions: 'nope' }, { ok: true, sessions: [{ muted: 1 }] },
    { ok: true, sessions: [null] }, { ok: true, sessions: [{ muted: true }, { muted: 'true' }] },
    { sessions: [] }, { ok: 'true', sessions: [] }
  ];
  for (const raw of malformed) {
    assert.deepEqual(parseHelperOutput(raw),
      { ok: false, muted: null, session: false, error: 'AUDIO_BAD_OUTPUT' });
  }
});

await test('pure: nextMuteState and target normalization', () => {
  assert.equal(nextMuteState(true), false);
  assert.equal(nextMuteState(false), true);
  assert.equal(nextMuteState(null), true);
  assert.deepEqual(normalizeTargets(), ['firefox']);
  assert.deepEqual(normalizeTargets(['Firefox.exe', ' firefox ', 'Spotify', 'bad, name', '']), ['firefox', 'spotify']);
  assert.deepEqual(normalizeTargets(['../evil']), ['firefox']);
  assert.equal(typeof ENCODED_AUDIO_HELPER, 'string');
  assert.ok(ENCODED_AUDIO_HELPER.length > 100);
});

await test('fake: status exposes muted, unmuted, mixed, no-session and errors', async () => {
  for (const [rows, expected] of [
    [[{ muted: true }, { muted: true }], { ok: true, muted: true, session: true }],
    [[{ muted: false }], { ok: true, muted: false, session: true }],
    [[{ muted: true }, { muted: false }], { ok: true, muted: false, session: true }],
    [[], { ok: true, muted: null, session: false }]
  ]) {
    const fake = makeFake(rows);
    const audio = createAudioMute({ runPs: fake.runPs });
    assert.deepEqual(await audio.status(), expected);
    assert.equal(fake.calls[0].mode, 'status');
    assert.deepEqual(fake.calls[0].config.targets, ['firefox']);
  }
  const errored = createAudioMute({ runPs: async () => ({ ok: false, error: 'AUDIO_COM_FAILED' }) });
  assert.deepEqual(await errored.status(),
    { ok: false, muted: null, session: false, error: 'AUDIO_COM_FAILED' });
  const thrown = createAudioMute({ runPs: async () => { throw new Error('fake runner down'); } });
  assert.deepEqual(await thrown.status(),
    { ok: false, muted: null, session: false, error: 'AUDIO_HELPER_FAILED' });
  const malformed = createAudioMute({ runPs: async () => ({ ok: true, sessions: [{ muted: 'yes' }] }) });
  assert.deepEqual(await malformed.status(),
    { ok: false, muted: null, session: false, error: 'AUDIO_BAD_OUTPUT' });
});

await test('fake: toggle chooses target state for all-muted, all-unmuted and mixed', async () => {
  const cases = [
    ['all muted -> unmute all', [{ muted: true }, { muted: true }], false, 'UNMUTED', false],
    ['all unmuted -> mute all', [{ muted: false }, { muted: false }], true, 'MUTED', true],
    ['mixed -> mute all', [{ muted: true }, { muted: false }], true, 'MUTED', true]
  ];
  for (const [label, initial, desired, result, expectedMuted] of cases) {
    const fake = makeFake(initial);
    const audio = createAudioMute({ runPs: fake.runPs });
    const out = await audio.toggle();
    assert.deepEqual(out, { ok: true, muted: expectedMuted, session: true, result }, label);
    assert.deepEqual(fake.calls.map((c) => c.mode), ['status', 'set'], label);
    assert.equal(fake.calls[1].config.muted, desired, label);
    assert.deepEqual(fake.snapshot(), initial.map(() => ({ muted: desired })), label);
  }
});

await test('fake: no session returns NO_AUDIO_SESSION without writing', async () => {
  const fake = makeFake([]);
  const audio = createAudioMute({ runPs: fake.runPs });
  assert.deepEqual(await audio.toggle(),
    { ok: false, muted: null, session: false, result: 'NO_AUDIO_SESSION' });
  assert.deepEqual(fake.calls.map((c) => c.mode), ['status']);
});

await test('fake: status/set failures and malformed set output are honest', async () => {
  const modesOnReadError = [];
  const readFails = createAudioMute({
    runPs: async (mode) => {
      modesOnReadError.push(mode);
      return { ok: false, error: 'AUDIO_COM_FAILED' };
    }
  });
  assert.deepEqual(await readFails.toggle(),
    { ok: false, muted: null, session: false, result: 'AUDIO_HELPER_FAILED' });
  assert.deepEqual(modesOnReadError, ['status']);

  for (const setReply of [
    { ok: false, error: 'AUDIO_SET_MUTE_FAILED' },
    { ok: true, sessions: [{ muted: 'loud' }] },
    { ok: true, sessions: [] }
  ]) {
    const audio = createAudioMute({
      runPs: async (mode) => mode === 'status'
        ? { ok: true, sessions: [{ muted: false }] }
        : setReply
    });
    assert.deepEqual(await audio.toggle(),
      { ok: false, muted: null, session: false, result: 'AUDIO_HELPER_FAILED' });
  }
});

await test('fake: targets option is normalized and forwarded', async () => {
  const fake = makeFake([{ muted: false }]);
  const audio = createAudioMute({ runPs: fake.runPs, targets: ['Firefox.exe', 'Spotify'] });
  await audio.status();
  assert.deepEqual(fake.calls[0].config.targets, ['firefox', 'spotify']);
  const fakeAlias = makeFake([{ muted: false }]);
  const alias = createAudioMute({ runPs: fakeAlias.runPs, processes: ['Spotify'] });
  await alias.status();
  assert.deepEqual(fakeAlias.calls[0].config.targets, ['spotify']);
});

await test('volume parse: per-process rows, clamps, multiple sessions and malformed output', () => {
  assert.deepEqual(MEDIA_VOLUME_TARGETS, ['firefox', 'spotify', 'vlc']);
  assert.equal(clampAppVolume(0), 0);
  assert.equal(clampAppVolume(100), 100);
  assert.equal(clampAppVolume(-5), 0);
  assert.equal(clampAppVolume(250), 100);
  assert.equal(clampAppVolume(37.6), 38);
  for (const bad of ['50', null, undefined, true, {}, [], NaN, Infinity, -Infinity]) {
    assert.equal(clampAppVolume(bad), null, 'rejected: ' + String(bad));
  }
  const parsed = parseVolumeOutput({ ok: true, sessions: [
    { muted: false, process: 'Firefox', volume: 70 },
    { muted: false, process: 'firefox', volume: 20 },
    { muted: true, process: 'spotify.exe', volume: 155 },
    { muted: false, process: 'vlc', volume: -4 },
    { muted: false, process: 'notepad', volume: 50 }
  ] });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.volumes, { firefox: 70, spotify: 100, vlc: 0 }, 'first session per process wins');
  assert.equal(parsed.sessions.length, 5);
  assert.deepEqual(parsed.sessions[1], { process: 'firefox', muted: false, volume: 20 });
  assert.equal(parseVolumeOutput({ ok: true, sessions: [] }).volumes.firefox, null);
  const stringParsed = parseVolumeOutput('{"ok":true,"sessions":[{"muted":false,"process":"spotify","volume":33.6}]}');
  assert.equal(stringParsed.volumes.spotify, 34);
  assert.equal(stringParsed.volumes.firefox, null);
  assert.deepEqual(parseVolumeOutput({ ok: false, error: 'AUDIO_COM_FAILED' }),
    { ok: false, volumes: { firefox: null, spotify: null, vlc: null }, sessions: [], error: 'AUDIO_COM_FAILED' });
  for (const raw of [null, undefined, 42, '', 'not json', '[]', [], { ok: true }, { ok: true, sessions: 'x' },
    { ok: true, sessions: [{ muted: false, process: 'firefox', volume: '50' }] },
    { ok: true, sessions: [{ muted: 'no', process: 'firefox', volume: 50 }] },
    { ok: true, sessions: [{ muted: false, process: 'bad, name', volume: 50 }] },
    { ok: true, sessions: [null] }, { ok: 'true', sessions: [] }]) {
    assert.deepEqual(parseVolumeOutput(raw),
      { ok: false, volumes: { firefox: null, spotify: null, vlc: null }, sessions: [], error: 'AUDIO_BAD_OUTPUT' },
      'raw=' + JSON.stringify(raw));
  }
});

function makeVolumeFake(initial) {
  let volumes = Object.assign({ firefox: 60, spotify: 45, vlc: 80 }, initial || {});
  const calls = [];
  const runPs = async (mode, config) => {
    calls.push({ mode, config: Object.assign({}, config) });
    if (mode === 'volumes') {
      return { ok: true, sessions: Object.keys(volumes).map((p) => ({ process: p, muted: false, volume: volumes[p] })) };
    }
    if (mode === 'setVolume') {
      if (Object.prototype.hasOwnProperty.call(volumes, config.target)) volumes[config.target] = config.volume;
      return { ok: true, sessions: Object.keys(volumes).map((p) => ({ process: p, muted: false, volume: volumes[p] })) };
    }
    if (mode === 'status') return { ok: true, sessions: [{ muted: false }] };
    return { ok: false, error: 'AUDIO_BAD_MODE' };
  };
  return { runPs, calls, snapshot: () => Object.assign({}, volumes) };
}

await test('fake volume: volumes() maps all targets and setVolume changes only its target', async () => {
  const fake = makeVolumeFake();
  const audio = createAudioMute({ targets: ['firefox', 'spotify', 'vlc'], runPs: fake.runPs });
  const first = await audio.volumes();
  assert.equal(first.ok, true);
  assert.deepEqual(first.volumes, { firefox: 60, spotify: 45, vlc: 80 });
  assert.equal(fake.calls[0].mode, 'volumes');
  assert.deepEqual(fake.calls[0].config.targets, ['firefox', 'spotify', 'vlc']);
  const set = await audio.setVolume('spotify', 55);
  assert.equal(set.ok, true);
  assert.equal(set.result, 'VOLUME_SET');
  assert.equal(set.volume, 55);
  assert.deepEqual(set.volumes, { firefox: 60, spotify: 55, vlc: 80 });
  assert.equal(fake.calls[1].mode, 'setVolume');
  assert.equal(fake.calls[1].config.target, 'spotify');
  assert.equal(fake.calls[1].config.volume, 55);
  assert.deepEqual(fake.snapshot(), { firefox: 60, spotify: 55, vlc: 80 }, 'only spotify changed');
  // Old mute contract still works on the same instance.
  assert.deepEqual(await audio.status(), { ok: true, muted: false, session: true });
});

await test('fake volume: clamp before runner and reject unknown targets/values', async () => {
  const fake = makeVolumeFake();
  const audio = createAudioMute({ targets: ['firefox', 'spotify', 'vlc'], runPs: fake.runPs });
  assert.equal((await audio.setVolume('firefox', 250)).volume, 100);
  assert.equal(fake.calls[0].config.volume, 100);
  assert.equal((await audio.setVolume('firefox', -5)).volume, 0);
  assert.equal(fake.calls[1].config.volume, 0);
  assert.equal((await audio.setVolume('Firefox.exe', 37.6)).volume, 38);
  assert.equal(fake.calls[2].config.target, 'firefox');
  assert.equal(fake.calls[2].config.volume, 38);
  const before = fake.calls.length;
  for (const badTarget of ['chrome', 'obs', 'firefox; calc', '', null, 42, '../vlc']) {
    const out = await audio.setVolume(badTarget, 50);
    assert.equal(out.ok, false, 'target=' + String(badTarget));
    assert.equal(out.result, 'UNKNOWN_AUDIO_TARGET');
  }
  for (const badValue of ['50', null, undefined, NaN, Infinity, {}, []]) {
    const out = await audio.setVolume('spotify', badValue);
    assert.equal(out.ok, false, 'value=' + String(badValue));
    assert.equal(out.result, 'INVALID_VOLUME');
  }
  assert.equal(fake.calls.length, before, 'rejected inputs never reach the runner');
  // Target must also be part of this instance's configured targets (default is firefox only).
  const firefoxOnly = createAudioMute({ runPs: fake.runPs });
  assert.equal((await firefoxOnly.setVolume('spotify', 50)).result, 'UNKNOWN_AUDIO_TARGET');
});

await test('fake volume: helper failures, no-session target and thrown runner are honest', async () => {
  const noSession = createAudioMute({
    targets: ['firefox', 'spotify', 'vlc'],
    runPs: async (mode) => mode === 'setVolume'
      ? { ok: true, sessions: [{ process: 'firefox', muted: false, volume: 10 }] }
      : { ok: true, sessions: [{ process: 'firefox', muted: false, volume: 10 }] }
  });
  const out = await noSession.setVolume('spotify', 50);
  assert.equal(out.ok, false);
  assert.equal(out.result, 'NO_AUDIO_SESSION');
  assert.equal(out.volume, null);
  const failed = createAudioMute({
    targets: ['firefox', 'spotify', 'vlc'],
    runPs: async (mode) => mode === 'setVolume'
      ? { ok: false, error: 'AUDIO_SET_VOLUME_FAILED' }
      : { ok: false, error: 'AUDIO_COM_FAILED' }
  });
  assert.equal((await failed.volumes()).ok, false);
  assert.equal((await failed.setVolume('firefox', 30)).result, 'AUDIO_SET_VOLUME_FAILED');
  const thrown = createAudioMute({
    targets: ['firefox', 'spotify', 'vlc'],
    runPs: async () => { throw new Error('down'); }
  });
  assert.equal((await thrown.volumes()).ok, false);
  assert.equal((await thrown.setVolume('firefox', 30)).result, 'AUDIO_HELPER_FAILED');
});

await test('worker encoder: audio request line validates/allowlists every field', () => {
  assert.deepEqual(AUDIO_HELPER_MODES, ['status', 'set', 'volumes', 'setVolume']);
  assert.equal(encodeAudioRequest('status', { targets: ['firefox'] }), 'status\tfirefox\t0\t\t');
  assert.equal(encodeAudioRequest('volumes', { targets: ['firefox', 'spotify', 'vlc'] }), 'volumes\tfirefox,spotify,vlc\t0\t\t');
  assert.equal(encodeAudioRequest('status', { targets: ['Firefox.exe', 'spotify', 'firefox'] }), 'status\tfirefox,spotify\t0\t\t');
  assert.equal(encodeAudioRequest('set', { targets: ['firefox'], muted: true }), 'set\tfirefox\t1\t\t');
  assert.equal(encodeAudioRequest('set', { targets: ['firefox'], muted: false }), 'set\tfirefox\t0\t\t');
  assert.equal(encodeAudioRequest('setVolume', { targets: ['firefox', 'spotify'], target: 'Spotify.exe', volume: 37.6 }), 'setVolume\tfirefox,spotify\t0\tspotify\t38');
  assert.equal(encodeAudioRequest('setVolume', { targets: ['firefox', 'vlc'], target: 'vlc', volume: 250 }), 'setVolume\tfirefox,vlc\t0\tvlc\t100');
  assert.equal(encodeAudioRequest('setVolume', { targets: ['firefox'], target: 'firefox', volume: -5 }), 'setVolume\tfirefox\t0\tfirefox\t0');
  for (const badMode of ['x', '', null, 42, 'SET']) assert.equal(encodeAudioRequest(badMode, { targets: ['firefox'] }), null);
  for (const badTargets of [[], null, 'firefox', ['bad, name'], ['firefox\tx'], ['firefox\nx'], ['\t'], [42]]) {
    assert.equal(encodeAudioRequest('status', { targets: badTargets }), null, 'targets=' + JSON.stringify(badTargets));
  }
  for (const badTarget of ['chrome', 'obs', 'firefox;calc', 'firefox\tsetVolume', '', null, 42]) {
    assert.equal(encodeAudioRequest('setVolume', { targets: ['firefox', 'spotify'], target: badTarget, volume: 50 }), null, 'target=' + String(badTarget));
  }
  for (const badVolume of ['50', null, undefined, NaN, Infinity, {}, []]) {
    assert.equal(encodeAudioRequest('setVolume', { targets: ['firefox'], target: 'firefox', volume: badVolume }), null, 'volume=' + String(badVolume));
  }
  for (const mode of AUDIO_HELPER_MODES) {
    const cfg = { targets: ['firefox'] };
    if (mode === 'set') cfg.muted = true;
    if (mode === 'setVolume') { cfg.target = 'firefox'; cfg.volume = 20; }
    const line = encodeAudioRequest(mode, cfg);
    assert.equal(/[\r\n]/.test(line), false);
    assert.equal(line.split('\t').length, 5, mode + ' has exactly five fields');
  }
});

await test('worker script: serve loop compiles once, reads tab lines, flushes one JSON line, exits on EOF', () => {
  assert.equal(Buffer.from(ENCODED_AUDIO_HELPER, 'base64').toString('utf16le'), AUDIO_HELPER_SCRIPT);
  for (const token of ['ASHUA_AUDIO_SERVE', "$args -contains '-Serve'", 'function Initialize-Audio',
    '[Console]::In.ReadLine()', '[Console]::Out.WriteLine($out)', '[Console]::Out.Flush()', 'if ($null -eq $line) { break }',
    '$p = $line.Split([char]9)']) {
    assert.ok(AUDIO_HELPER_SCRIPT.indexOf(token) >= 0, 'script contains ' + token);
  }
});

if (process.platform === 'win32') {
  await test('live: status, safe toggle when unmuted, and restore previous state', async () => {
    const live = createAudioMute();
    const before = await live.status();
    console.log('live.status.before=' + JSON.stringify(before));
    assert.equal(before.ok, true, 'live status failed: ' + JSON.stringify(before));

    if (!before.session) {
      const noSession = await live.toggle();
      console.log('live.toggle=' + JSON.stringify(noSession));
      assert.deepEqual(noSession, { ok: false, muted: null, session: false, result: 'NO_AUDIO_SESSION' });
      const after = await live.status();
      console.log('live.status.after=' + JSON.stringify(after));
      assert.deepEqual(after, before);
      return;
    }

    if (before.muted === true) {
      // Do not unmute an already-muted session live: that could start audio.
      console.log('live.toggle=SKIPPED_INITIALLY_MUTED');
      const after = await live.status();
      console.log('live.status.after=' + JSON.stringify(after));
      assert.equal(after.ok, true);
      assert.equal(after.session, true);
      assert.equal(after.muted, true);
      return;
    }

    let afterRestore = null;
    try {
      const toggled = await live.toggle();
      console.log('live.toggle=' + JSON.stringify(toggled));
      const afterToggle = await live.status();
      console.log('live.status.afterToggle=' + JSON.stringify(afterToggle));
      assert.deepEqual(toggled, { ok: true, muted: true, session: true, result: 'MUTED' });
      assert.equal(afterToggle.ok, true);
      assert.equal(afterToggle.session, true);
      assert.equal(afterToggle.muted, true);
    } finally {
      for (let attempt = 0; attempt < 2; attempt++) {
        const now = await live.status();
        if (!now.ok || !now.session || now.muted !== true) break;
        const restored = await live.toggle();
        console.log('live.restore.toggle=' + JSON.stringify(restored));
        if (restored.ok && restored.result === 'UNMUTED') break;
      }
      afterRestore = await live.status();
      console.log('live.status.restored=' + JSON.stringify(afterRestore));
    }
    assert.equal(afterRestore.ok, true);
    assert.equal(afterRestore.session, true);
    assert.equal(afterRestore.muted, false);
  });

  await test('live: no matching process returns no-session and refuses to toggle', async () => {
    const absent = createAudioMute({ targets: ['ashua-no-such-process-9f3c'] });
    const before = await absent.status();
    console.log('live.noSession.status=' + JSON.stringify(before));
    assert.deepEqual(before, { ok: true, muted: null, session: false });
    const toggled = await absent.toggle();
    console.log('live.noSession.toggle=' + JSON.stringify(toggled));
    assert.deepEqual(toggled, { ok: false, muted: null, session: false, result: 'NO_AUDIO_SESSION' });
    assert.deepEqual(await absent.status(), before);
  });

  await test('live: read-only per-app volumes (no writes to user apps)', async () => {
    const live = createAudioMute({ targets: ['firefox', 'spotify', 'vlc'] });
    const res = await live.volumes();
    console.log('live.volumes=' + JSON.stringify(res));
    assert.equal(res.ok, true, 'live volumes read failed: ' + JSON.stringify(res));
    for (const id of ['firefox', 'spotify', 'vlc']) {
      const v = res.volumes[id];
      assert.ok(v === null || (Number.isInteger(v) && v >= 0 && v <= 100), id + ' volume=' + v);
    }
    for (const row of res.sessions) {
      assert.equal(typeof row.process, 'string');
      assert.equal(typeof row.muted, 'boolean');
      assert.ok(Number.isInteger(row.volume) && row.volume >= 0 && row.volume <= 100);
    }
    assert.equal(audioWorkerStats().spawns, 1, 'live audio calls share one persistent worker');
    stopAudioWorker();
  });
} else {
  console.log('live tests skipped: platform=' + process.platform);
}

console.log('win-audio tests: ' + passed + ' passed');
