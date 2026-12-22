// Assert-based tests for the A-DECK Windows media key + master volume helper.
// Run from bridge/: node win-media-test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createWorkerClient } from './win-worker.mjs';
import {
  MEDIA_ACTIONS,
  MEDIA_HELPER_SCRIPT,
  ENCODED_MEDIA_HELPER,
  normalizeAction,
  clampVolume,
  parseHelperOutput,
  createMedia,
  MEDIA_SOURCES,
  normalizeSourceId,
  mapSmtcApp,
  vlcFileFromTitle,
  sourceIdentity,
  parseSourcesOutput,
  advanceMediaSources,
  MEDIA_HELPER_MODES,
  encodeMediaRequest,
  mediaWorkerStats,
  stopMediaWorker,
  VLC_HOTKEYS,
  vlcHotkeyForAction
} from './win-media.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('ok - ' + name);
}

function makeFake(initialVolume) {
  let volume = initialVolume;
  const calls = [];
  const runPs = async (mode, config) => {
    calls.push({ mode, config: Object.assign({}, config) });
    if (mode === 'key') return { ok: true, result: 'MEDIA_KEY_SENT' };
    if (mode === 'getVolume') return { ok: true, volume, result: 'VOLUME_READ' };
    if (mode === 'setVolume') { volume = config.volume; return { ok: true, volume, result: 'VOLUME_SET' }; }
    return { ok: false, result: 'AUDIO_HELPER_FAILED' };
  };
  return { runPs, calls, snapshot: () => volume };
}

await test('allowlist: exactly prev, playPause, next', () => {
  assert.deepEqual(MEDIA_ACTIONS, ['prev', 'playPause', 'next']);
  for (const action of MEDIA_ACTIONS) assert.equal(normalizeAction(action), action);
  for (const bad of ['PLAYPAUSE', 'play', 'rewind', '', ' prev', 'prev ', 'prev; calc', '../prev', 'playPause\n', null, undefined, 42, {}, ['prev']]) {
    assert.equal(normalizeAction(bad), null, 'rejected: ' + String(bad));
  }
});

await test('volume: clamp to integer 0..100 and reject non-numbers', () => {
  assert.equal(clampVolume(0), 0);
  assert.equal(clampVolume(100), 100);
  assert.equal(clampVolume(-5), 0);
  assert.equal(clampVolume(150), 100);
  assert.equal(clampVolume(33.4), 33);
  assert.equal(clampVolume(33.5), 34);
  assert.equal(clampVolume(250.9), 100);
  for (const bad of ['50', '50; calc', '50.5', null, undefined, true, {}, [], NaN, Infinity, -Infinity]) {
    assert.equal(clampVolume(bad), null, 'rejected: ' + String(bad));
  }
});

await test('helper script is fixed, encoded, and uses allowlisted env inputs only', () => {
  assert.equal(Buffer.from(ENCODED_MEDIA_HELPER, 'base64').toString('utf16le'), MEDIA_HELPER_SCRIPT);
  assert.ok(ENCODED_MEDIA_HELPER.length > 1000);
  for (const token of ['keybd_event', '0xB1', '0xB3', '0xB0', 'IAudioEndpointVolume', 'GetMasterVolumeLevelScalar', 'SetMasterVolumeLevelScalar', 'ASHUA_MEDIA_MODE', 'ASHUA_MEDIA_ACTION', 'ASHUA_MEDIA_VOLUME']) {
    assert.ok(MEDIA_HELPER_SCRIPT.indexOf(token) >= 0, 'script contains ' + token);
  }
  assert.equal(MEDIA_HELPER_SCRIPT.indexOf('Invoke-Expression'), -1);
  assert.equal(MEDIA_HELPER_SCRIPT.indexOf('Start-Process'), -1);
});

await test('fake: media keys call the runner with the normalized action only', async () => {
  const fake = makeFake(50);
  const media = createMedia({ runPs: fake.runPs });
  assert.deepEqual(await media.send('prev'), { ok: true, action: 'prev', result: 'MEDIA_KEY_SENT' });
  assert.deepEqual(await media.send('playPause'), { ok: true, action: 'playPause', result: 'MEDIA_KEY_SENT' });
  assert.deepEqual(await media.send('next'), { ok: true, action: 'next', result: 'MEDIA_KEY_SENT' });
  assert.deepEqual(fake.calls.map((c) => c.mode), ['key', 'key', 'key']);
  assert.deepEqual(fake.calls.map((c) => c.config.action), ['prev', 'playPause', 'next']);
  for (const c of fake.calls) assert.equal(typeof c.config.timeoutMs, 'number');
});

await test('fake: invalid action and invalid volume never reach the runner', async () => {
  const fake = makeFake(50);
  const media = createMedia({ runPs: fake.runPs });
  const longBad = 'x'.repeat(100) + '; calc';
  assert.deepEqual(await media.send('prev; calc'), { ok: false, action: 'prev; calc', result: 'UNKNOWN_MEDIA_ACTION' });
  assert.deepEqual(await media.send(longBad), { ok: false, action: longBad.slice(0, 40), result: 'UNKNOWN_MEDIA_ACTION' });
  assert.deepEqual(await media.send({ action: 'prev' }), { ok: false, action: '', result: 'UNKNOWN_MEDIA_ACTION' });
  assert.deepEqual(await media.setVolume('50; calc'), { ok: false, volume: null, result: 'INVALID_VOLUME' });
  assert.deepEqual(await media.setVolume(null), { ok: false, volume: null, result: 'INVALID_VOLUME' });
  assert.equal(fake.calls.length, 0);
});

await test('fake: volume read/set round-trip and clamp before the runner', async () => {
  const fake = makeFake(50);
  const media = createMedia({ runPs: fake.runPs });
  assert.deepEqual(await media.getVolume(), { ok: true, volume: 50, result: 'VOLUME_READ' });
  assert.deepEqual(await media.setVolume(37.6), { ok: true, volume: 38, result: 'VOLUME_SET' });
  assert.equal(fake.snapshot(), 38);
  assert.deepEqual(await media.getVolume(), { ok: true, volume: 38, result: 'VOLUME_READ' });
  assert.deepEqual(await media.setVolume(250), { ok: true, volume: 100, result: 'VOLUME_SET' });
  assert.equal(fake.snapshot(), 100);
  assert.deepEqual(await media.setVolume(-9), { ok: true, volume: 0, result: 'VOLUME_SET' });
  assert.equal(fake.snapshot(), 0);
  assert.deepEqual(fake.calls.map((c) => c.mode), ['getVolume', 'setVolume', 'getVolume', 'setVolume', 'setVolume']);
  assert.deepEqual(fake.calls.filter((c) => c.mode === 'setVolume').map((c) => c.config.volume), [38, 100, 0]);
  assert.equal(fake.calls[1].config.action, undefined);
});

await test('fake: helper failure, thrown runner and malformed output are honest', async () => {
  const failedStatus = createMedia({ runPs: async () => ({ ok: false, error: 'AUDIO_ENDPOINT_FAILED' }) });
  assert.deepEqual(await failedStatus.send('prev'), { ok: false, action: 'prev', result: 'AUDIO_ENDPOINT_FAILED' });
  assert.deepEqual(await failedStatus.getVolume(), { ok: false, volume: null, result: 'AUDIO_ENDPOINT_FAILED' });
  assert.deepEqual(await failedStatus.setVolume(30), { ok: false, volume: null, result: 'AUDIO_ENDPOINT_FAILED' });

  const thrown = createMedia({ runPs: async () => { throw new Error('fake runner down'); } });
  assert.deepEqual(await thrown.send('playPause'), { ok: false, action: 'playPause', result: 'AUDIO_HELPER_FAILED' });
  assert.deepEqual(await thrown.getVolume(), { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' });
  assert.deepEqual(await thrown.setVolume(30), { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' });

  for (const raw of [{ ok: true, result: 'MEDIA_KEY_SENT' }, { ok: true, result: 'WHAT?' }, { ok: true, result: 'VOLUME_READ', volume: '50' }, {}, null, 'not json']) {
    const media = createMedia({ runPs: async () => raw });
    assert.deepEqual(await media.getVolume(), { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' }, 'raw=' + JSON.stringify(raw));
    assert.deepEqual(await media.setVolume(30), { ok: false, volume: null, result: 'AUDIO_HELPER_FAILED' }, 'raw=' + JSON.stringify(raw));
  }
});

await test('parse: helper JSON success and failure shapes', () => {
  assert.deepEqual(parseHelperOutput('{"ok":true,"result":"MEDIA_KEY_SENT"}'), { ok: true, result: 'MEDIA_KEY_SENT' });
  assert.deepEqual(parseHelperOutput({ ok: true, result: 'VOLUME_READ', volume: 64 }), { ok: true, result: 'VOLUME_READ', volume: 64 });
  assert.deepEqual(parseHelperOutput({ ok: true, result: 'VOLUME_SET', volume: 150 }), { ok: true, result: 'VOLUME_SET', volume: 100 });
  assert.deepEqual(parseHelperOutput({ ok: false, result: 'UNKNOWN_MEDIA_ACTION' }), { ok: false, result: 'UNKNOWN_MEDIA_ACTION' });
  assert.deepEqual(parseHelperOutput({ ok: false, error: 'AUDIO_ENDPOINT_FAILED' }), { ok: false, result: 'AUDIO_ENDPOINT_FAILED' });
  assert.deepEqual(parseHelperOutput({ ok: false, error: 'bad code!' }), { ok: false, result: 'AUDIO_HELPER_FAILED' });
  for (const raw of [null, undefined, 42, '', '{', '[]', [], { ok: true }, { sessions: [] }, { ok: 'true', result: 'MEDIA_KEY_SENT' }]) {
    assert.deepEqual(parseHelperOutput(raw), { ok: false, result: 'AUDIO_HELPER_FAILED' }, 'raw=' + String(raw));
  }
});

await test('sources: app mapping, VLC title parsing and allowlist', () => {
  assert.deepEqual(MEDIA_SOURCES, ['firefox', 'spotify', 'vlc']);
  assert.equal(mapSmtcApp('308046B0AF4A39CB'), 'firefox');
  assert.equal(mapSmtcApp('firefox.exe'), 'firefox');
  assert.equal(mapSmtcApp('Spotify.exe'), 'spotify');
  assert.equal(mapSmtcApp('VLC.exe'), 'vlc');
  for (const bad of ['Notepad.exe', '', null, undefined, 42, {}]) assert.equal(mapSmtcApp(bad), null, 'rejected: ' + String(bad));
  assert.equal(vlcFileFromTitle('2026-12-21 23-19-11.mp4 - VLC media player'), '2026-12-21 23-19-11.mp4');
  assert.equal(vlcFileFromTitle('clip.mkv - VLC media player'), 'clip.mkv');
  assert.equal(vlcFileFromTitle('VLC media player'), '');
  assert.equal(vlcFileFromTitle('clip.mp4'), 'clip.mp4');
  assert.equal(vlcFileFromTitle(null), '');
  for (const good of ['firefox', 'spotify', 'vlc']) assert.equal(normalizeSourceId(good), good);
  for (const bad of ['chrome', 'Spotify', 'spotify; calc', '', null, 3, ['vlc']]) assert.equal(normalizeSourceId(bad), null);
});

await test('parse sources: SMTC + VLC window composition, paused vs closed, thumbnail validation', () => {
  const raw = {
    ok: true,
    smtc: [
      { app: 'Spotify.exe', key: '', title: 'Song A', artist: 'Artist A', album: 'Alb', status: 'paused', hasThumb: true, thumbType: 'image/png', thumb: 'iVBORw0KGgo=' },
      { app: '308046B0AF4A39CB', key: '', title: 'Video X', artist: 'Channel Y', album: '', status: 'paused', hasThumb: false, thumbType: '', thumb: '' },
      { app: 'SomeOther.exe', key: '', title: 'Nope', artist: '', album: '', status: 'playing', hasThumb: false, thumbType: '', thumb: '' }
    ],
    vlc: [{ title: 'clip.mp4 - VLC media player' }]
  };
  const parsed = parseSourcesOutput(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.apps.spotify.present, true);
  assert.equal(parsed.apps.spotify.title, 'Song A');
  assert.equal(parsed.apps.spotify.artist, 'Artist A');
  assert.equal(parsed.apps.spotify.album, 'Alb');
  assert.equal(parsed.apps.spotify.status, 'paused');
  assert.deepEqual(parsed.apps.spotify.thumb, { type: 'image/png', data: 'iVBORw0KGgo=' });
  assert.equal(parsed.apps.firefox.present, true);
  assert.equal(parsed.apps.firefox.title, 'Video X');
  assert.equal(parsed.apps.firefox.artist, 'Channel Y');
  assert.equal(parsed.apps.vlc.present, true);
  assert.equal(parsed.apps.vlc.file, 'clip.mp4');
  assert.equal(parsed.apps.vlc.title, 'clip.mp4');

  // Closed apps stay present:false; playing beats paused for the same app.
  const onlyFirefox = parseSourcesOutput({ ok: true, smtc: [{ app: '308046B0AF4A39CB', title: 'Only', artist: 'C', status: 'playing' }], vlc: [] });
  assert.equal(onlyFirefox.apps.firefox.present, true);
  assert.equal(onlyFirefox.apps.spotify.present, false);
  assert.equal(onlyFirefox.apps.vlc.present, false);
  const both = parseSourcesOutput({ ok: true, smtc: [
    { app: 'Spotify.exe', title: 'Old', artist: 'A', status: 'paused' },
    { app: 'Spotify.exe', title: 'New', artist: 'B', status: 'playing', thumb: 'bad!', thumbType: 'image/svg+xml' }
  ], vlc: [] });
  assert.equal(both.apps.spotify.title, 'New');
  assert.equal(both.apps.spotify.status, 'playing');
  assert.equal(both.apps.spotify.thumb, null, 'svg/not-base64 thumbnail rejected');

  // VLC SMTC session carries status; window title fills a missing file name.
  const vlcSmtc = parseSourcesOutput({ ok: true, smtc: [{ app: 'VLC.exe', title: '', artist: '', status: 'playing' }], vlc: [{ title: 'movie.mkv - VLC media player' }] });
  assert.equal(vlcSmtc.apps.vlc.present, true);
  assert.equal(vlcSmtc.apps.vlc.status, 'playing');
  assert.equal(vlcSmtc.apps.vlc.file, 'movie.mkv');

  for (const bad of [null, undefined, 42, '', '{', '[]', [], { ok: true }, { ok: true, smtc: 'x' }, { ok: false, result: 'SMTC_UNAVAILABLE' }]) {
    const out = parseSourcesOutput(bad);
    assert.equal(out.ok, false, 'rejected: ' + String(bad));
  }
  assert.equal(parseSourcesOutput({ ok: true, smtc: [], vlc: [{ title: 'a.mp4 - VLC media player' }, { title: 'b.mp4 - VLC media player' }] }).apps.vlc.file, 'a.mp4');
});

await test('sources state: order, versions bump only on identity change, selection rules', () => {
  const base = () => ({
    firefox: { present: true, title: 'Vid', artist: 'Chan', album: '', file: '', status: 'paused' },
    spotify: { present: true, title: 'Song', artist: 'Art', album: 'Alb', file: '', status: 'playing' },
    vlc: { present: true, title: 'clip.mp4', artist: '', album: '', file: 'clip.mp4', status: 'unknown' }
  });
  assert.equal(sourceIdentity('spotify', base().spotify), 'Song\nArt\nAlb');
  assert.equal(sourceIdentity('firefox', base().firefox), 'Vid\nChan');
  assert.equal(sourceIdentity('vlc', base().vlc), 'clip.mp4');

  const a = advanceMediaSources(null, base(), 1000);
  assert.deepEqual(a.sources.map((s) => s.id), ['firefox', 'spotify', 'vlc']);
  assert.deepEqual(a.sources.map((s) => s.version), [1, 1, 1]);
  assert.equal(a.selected, 'spotify', 'playing app auto-selected');
  assert.equal(a.rev, 1);
  assert.equal(a.changed, true);

  const b = advanceMediaSources(a, base(), 2000);
  assert.equal(b.changed, false, 'identical poll does not bump');
  assert.deepEqual(b.sources.map((s) => s.version), [1, 1, 1]);
  assert.equal(b.rev, 1);
  assert.equal(b.selected, 'spotify');

  const second = base();
  second.spotify.title = 'Song 2';
  second.spotify.status = 'paused';
  second.firefox.status = 'playing';
  const c = advanceMediaSources(b, second, 3000);
  assert.deepEqual(c.sources.map((s) => s.version), [1, 2, 1], 'only real identity change bumps');
  assert.equal(c.changed, true);
  assert.equal(c.selected, 'spotify', 'selection kept while it exists');

  const closed = base();
  closed.firefox.present = false;
  closed.spotify.present = false;
  const d = advanceMediaSources(c, closed, 4000);
  assert.deepEqual(d.sources.map((s) => s.id), ['vlc']);
  assert.equal(d.selected, 'vlc', 'falls back when selected closes');
  assert.deepEqual(d.sources.map((s) => s.version), [1]);

  const reopened = base();
  reopened.vlc.present = false;
  reopened.firefox.present = false;
  const e = advanceMediaSources(d, reopened, 5000);
  assert.deepEqual(e.sources.map((s) => s.id), ['spotify']);
  assert.equal(e.sources[0].version, 3, 'reappear gets a new version');
  assert.equal(e.selected, 'spotify');

  // No playing app: most recently active (newly appeared) app wins when none is selected.
  const firstFirefox = advanceMediaSources(null, { firefox: base().firefox }, 100);
  assert.equal(firstFirefox.selected, 'firefox');
  const withSpotify = advanceMediaSources(firstFirefox, { firefox: base().firefox, spotify: { present: true, title: 'Song', artist: 'Art', album: 'Alb', status: 'paused' } }, 200);
  assert.equal(withSpotify.selected, 'firefox', 'existing selection kept');
  const fresh = advanceMediaSources(null, { firefox: base().firefox, spotify: { present: true, title: 'Song', artist: 'Art', album: 'Alb', status: 'paused' } }, 200);
  assert.equal(fresh.selected, 'firefox', 'tie picks fixed order');
  const noSelected = advanceMediaSources({ apps: fresh.apps, versions: fresh.versions, lastActive: { firefox: 100, spotify: 200 }, selected: null, rev: 1 }, { firefox: base().firefox, spotify: { present: true, title: 'Song', artist: 'Art', album: 'Alb', status: 'paused' } }, 300);
  assert.equal(noSelected.selected, 'spotify', 'most recently active wins when none playing');
});

await test('fake: listSources forwards thumb apps and sendTo routes/clamps before runner', async () => {
  const calls = [];
  const runPs = async (mode, config) => {
    calls.push({ mode, config: Object.assign({}, config) });
    if (mode === 'sources') {
      return { ok: true, smtc: [
        { app: 'Spotify.exe', title: 'Song A', artist: 'Artist A', album: '', status: 'playing', thumbType: 'image/png', thumb: 'iVBORw0KGgo=' },
        { app: '308046B0AF4A39CB', title: 'Video X', artist: 'Channel Y', album: '', status: 'paused' }
      ], vlc: [{ title: 'clip.mp4 - VLC media player' }] };
    }
    if (mode === 'sourceKey') return config.target === 'vlc' ? { ok: true, result: 'VLC_KEY_SENT' } : { ok: true, result: 'SMTC_SENT' };
    return { ok: false, result: 'AUDIO_HELPER_FAILED' };
  };
  const media = createMedia({ runPs });
  const listed = await media.listSources({ thumbApps: ['spotify', 'bogus', 'spotify'] });
  assert.equal(listed.ok, true);
  assert.equal(calls[0].mode, 'sources');
  assert.equal(calls[0].config.thumbApps, 'spotify');
  assert.equal(listed.apps.spotify.title, 'Song A');
  assert.equal(listed.apps.firefox.artist, 'Channel Y');
  assert.equal(listed.apps.vlc.file, 'clip.mp4');
  assert.deepEqual(await media.sendTo('spotify', 'playPause'), { ok: true, app: 'spotify', action: 'playPause', result: 'SMTC_SENT' });
  assert.deepEqual(await media.sendTo('vlc', 'next'), { ok: true, app: 'vlc', action: 'next', result: 'VLC_KEY_SENT' });
  assert.equal(calls[1].config.target, 'spotify');
  assert.equal(calls[1].config.action, 'playPause');
  assert.equal(calls[2].config.target, 'vlc');
  const before = calls.length;
  assert.equal((await media.sendTo('chrome', 'next')).result, 'UNKNOWN_MEDIA_SOURCE');
  assert.equal((await media.sendTo('spotify', 'rewind')).result, 'UNKNOWN_MEDIA_ACTION');
  assert.equal(calls.length, before, 'invalid source/action never reaches the runner');
  const scriptOk = MEDIA_HELPER_SCRIPT.indexOf('AshuaMediaSmtc') >= 0 && MEDIA_HELPER_SCRIPT.indexOf('TryTogglePlayPauseAsync') >= 0 &&
    MEDIA_HELPER_SCRIPT.indexOf('TrySkipPreviousAsync') >= 0 && MEDIA_HELPER_SCRIPT.indexOf('TrySkipNextAsync') >= 0 &&
    MEDIA_HELPER_SCRIPT.indexOf('OpenReadAsync') >= 0 && MEDIA_HELPER_SCRIPT.indexOf('ASHUA_MEDIA_TARGET') >= 0;
  assert.ok(scriptOk, 'helper script carries SMTC source/key code');
});

await test('vlc transport: hotkey map, VLC_KEY_SENT success, VLC_UNAVAILABLE failure path', async () => {
  assert.deepEqual(VLC_HOTKEYS, { prev: 0x50, playPause: 0x20, next: 0x4E });
  assert.equal(vlcHotkeyForAction('prev'), 0x50);
  assert.equal(vlcHotkeyForAction('playPause'), 0x20);
  assert.equal(vlcHotkeyForAction('next'), 0x4E);
  for (const bad of ['rewind', '', null, undefined, 42, {}]) assert.equal(vlcHotkeyForAction(bad), null);
  for (const token of ['VLC_KEY_SENT', 'VLC_UNAVAILABLE', 'FindVlcWindow', 'PostMessage', 'WM_KEYDOWN', 'WM_KEYUP', '0xC0000001',
    'vk = 0x50', 'vk = 0x20', 'vk = 0x4E', 'MainWindowHandle', ' - VLC media player']) {
    assert.ok(MEDIA_HELPER_SCRIPT.indexOf(token) >= 0, 'helper script contains ' + token);
  }
  const okRunner = createMedia({ runPs: async (mode, config) => mode === 'sourceKey' ? { ok: true, result: 'VLC_KEY_SENT' } : { ok: false, result: 'AUDIO_HELPER_FAILED' } });
  assert.deepEqual(await okRunner.sendTo('vlc', 'playPause'), { ok: true, app: 'vlc', action: 'playPause', result: 'VLC_KEY_SENT' });
  // VLC_KEY_SENT is only accepted for the vlc target.
  const weird = createMedia({ runPs: async () => ({ ok: true, result: 'VLC_KEY_SENT' }) });
  assert.deepEqual(await weird.sendTo('spotify', 'next'), { ok: false, app: 'spotify', action: 'next', result: 'SMTC_UNAVAILABLE' });
  // Helper reports no VLC window / PostMessage failure -> honest VLC_UNAVAILABLE (never a global key result).
  const noWindow = createMedia({ runPs: async (mode, config) => ({ ok: false, result: 'VLC_UNAVAILABLE' }) });
  assert.deepEqual(await noWindow.sendTo('vlc', 'next'), { ok: false, app: 'vlc', action: 'next', result: 'VLC_UNAVAILABLE' });
  const noWindowOkTrue = createMedia({ runPs: async () => ({ ok: true, result: 'SMTC_UNAVAILABLE' }) });
  assert.deepEqual(await noWindowOkTrue.sendTo('vlc', 'prev'), { ok: false, app: 'vlc', action: 'prev', result: 'SMTC_UNAVAILABLE' });
});

await test('worker encoder: media request line validates/allowlists every field', () => {
  assert.deepEqual(MEDIA_HELPER_MODES, ['key', 'getVolume', 'setVolume', 'sources', 'sourceKey']);
  assert.equal(encodeMediaRequest('key', { action: 'prev' }), 'key\tprev\t\t\t');
  assert.equal(encodeMediaRequest('key', { action: 'playPause' }), 'key\tplayPause\t\t\t');
  assert.equal(encodeMediaRequest('key', { action: 'rewind' }), null);
  assert.equal(encodeMediaRequest('key', { action: 'prev\nkey\tnext' }), null);
  assert.equal(encodeMediaRequest('key', { action: 'prev\r' }), null);
  assert.equal(encodeMediaRequest('getVolume', {}), 'getVolume\t\t\t\t');
  assert.equal(encodeMediaRequest('setVolume', { volume: 37.6 }), 'setVolume\t\t38\t\t');
  assert.equal(encodeMediaRequest('setVolume', { volume: 250 }), 'setVolume\t\t100\t\t');
  assert.equal(encodeMediaRequest('setVolume', { volume: -5 }), 'setVolume\t\t0\t\t');
  for (const bad of ['50', null, undefined, NaN, Infinity, {}, []]) {
    assert.equal(encodeMediaRequest('setVolume', { volume: bad }), null, 'volume=' + String(bad));
  }
  assert.equal(encodeMediaRequest('sourceKey', { target: 'vlc', action: 'next' }), 'sourceKey\tnext\t\tvlc\t');
  assert.equal(encodeMediaRequest('sourceKey', { target: 'chrome', action: 'next' }), null);
  assert.equal(encodeMediaRequest('sourceKey', { target: 'vlc', action: 'rewind' }), null);
  assert.equal(encodeMediaRequest('sourceKey', { target: 'vlc\tspotify', action: 'next' }), null);
  assert.equal(encodeMediaRequest('sources', { thumbApps: 'spotify,firefox,spotify' }), 'sources\t\t\t\tspotify,firefox');
  assert.equal(encodeMediaRequest('sources', { thumbApps: '' }), 'sources\t\t\t\t');
  assert.equal(encodeMediaRequest('sources', { thumbApps: ['vlc'] }), 'sources\t\t\t\tvlc');
  assert.equal(encodeMediaRequest('sources', { thumbApps: 'spotify,chrome' }), null);
  assert.equal(encodeMediaRequest('sources', { thumbApps: 'spotify\tvlc' }), null);
  assert.equal(encodeMediaRequest('sources', { thumbApps: 'vlc\nchrome' }), null);
  for (const badMode of ['run', 'MEDIA', '', null, 42]) assert.equal(encodeMediaRequest(badMode, {}), null);
  for (const mode of MEDIA_HELPER_MODES) {
    const line = mode === 'key' ? encodeMediaRequest(mode, { action: 'next' })
      : mode === 'setVolume' ? encodeMediaRequest(mode, { volume: 10 })
      : mode === 'sourceKey' ? encodeMediaRequest(mode, { target: 'spotify', action: 'prev' })
      : encodeMediaRequest(mode, {});
    assert.equal(typeof line, 'string');
    assert.equal(/[\r\n]/.test(line), false);
    assert.equal(line.split('\t').length, 5, mode + ' has exactly five fields');
  }
});

await test('worker script: serve loop compiles once, reads tab lines, flushes one JSON line, exits on EOF', () => {
  for (const token of ['ASHUA_MEDIA_SERVE', "$args -contains '-Serve'", 'function Initialize-Smtc', 'function Initialize-Audio',
    '[Console]::In.ReadLine()', '[Console]::Out.WriteLine($out)', '[Console]::Out.Flush()', 'if ($null -eq $line) { break }',
    '$p = $line.Split([char]9)']) {
    assert.ok(MEDIA_HELPER_SCRIPT.indexOf(token) >= 0, 'script contains ' + token);
  }
});

function makeFakeChild() {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.lines = [];
  proc.killed = false;
  proc._closed = false;
  proc.stdin.on('data', (d) => {
    for (const line of d.toString('utf8').split('\n')) if (line) proc.lines.push(line);
  });
  proc.kill = () => {
    proc.killed = true;
    if (!proc._closed) { proc._closed = true; proc.emit('exit', 1, null); }
  };
  proc.unref = () => {};
  proc.stdin.unref = () => {};
  proc.stdout.unref = () => {};
  return proc;
}

await test('worker client: persistent, serialized, respawns after death, falls back null on timeout', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const children = [];
  const spawnCalls = [];
  const client = createWorkerClient({
    scriptPath: () => 'helper-fake.ps1',
    args: (p) => ['-NoLogo', '-File', p, '-Serve'],
    env: () => ({}),
    timeoutMs: 500,
    spawnFn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      const c = makeFakeChild();
      children.push(c);
      return c;
    }
  });
  assert.equal(await client.request('bad\nline', 100), null, 'newline injection rejected before spawn');
  assert.equal(children.length, 0);

  const p1 = client.request('key\tnext\t\t\t', 500);
  await wait(20);
  assert.equal(children.length, 1, 'one lazy spawn');
  assert.equal(spawnCalls[0].cmd, 'powershell.exe');
  assert.equal(spawnCalls[0].args[spawnCalls[0].args.length - 1], '-Serve');
  assert.ok(spawnCalls[0].args.indexOf('helper-fake.ps1') >= 0);
  assert.deepEqual(children[0].lines, ['key\tnext\t\t\t']);
  assert.equal(spawnCalls[0].opts.stdio[0], 'pipe');
  assert.equal(spawnCalls[0].opts.stdio[1], 'pipe');
  assert.equal(spawnCalls[0].opts.windowsHide, true);
  const p2 = client.request('key\tprev\t\t\t', 500);
  await wait(20);
  assert.deepEqual(children[0].lines, ['key\tnext\t\t\t'], 'second request waits (serialized)');
  children[0].stdout.write('stray banner line\n');
  children[0].stdout.write('{"ok":true,"result":"MEDIA_KEY_SENT"}\n');
  assert.deepEqual(await p1, { ok: true, result: 'MEDIA_KEY_SENT' });
  await wait(20);
  assert.deepEqual(children[0].lines, ['key\tnext\t\t\t', 'key\tprev\t\t\t'], 'second request sent after first response');
  children[0].stdout.write('{"ok":true,"result":"MEDIA_KEY_SENT"}\r\n');
  assert.deepEqual(await p2, { ok: true, result: 'MEDIA_KEY_SENT' });
  assert.equal(children.length, 1, 'worker is persistent/reused');
  assert.equal(client.stats().spawns, 1);

  // Worker dies mid-request -> resolves null; next request respawns a fresh child.
  const p3 = client.request('getVolume\t\t\t\t', 500);
  await wait(20);
  children[0].emit('exit', 1, null);
  assert.equal(await p3, null);
  assert.equal(client.stats().alive, false);
  const p4 = client.request('getVolume\t\t\t\t', 500);
  await wait(20);
  assert.equal(children.length, 2, 'respawned after exit');
  assert.equal(client.stats().alive, true);
  children[1].stdout.write('{"ok":true,"volume":42,"result":"VOLUME_READ"}\n');
  assert.deepEqual(await p4, { ok: true, volume: 42, result: 'VOLUME_READ' });
  assert.equal(client.stats().spawns, 2);

  // Timeout kills the child, resolves null, and a second failure disables the worker.
  const p5 = client.request('getVolume\t\t\t\t', 50);
  assert.equal(await p5, null);
  assert.equal(children[1].killed, true, 'timed-out worker killed');
  const p6 = client.request('getVolume\t\t\t\t', 50);
  await wait(10);
  assert.equal(children.length, 3, 'respawn after timeout');
  assert.equal(await p6, null);
  assert.equal(client.stats().disabled, true, 'two consecutive failures disable the worker');
  const p7 = client.request('getVolume\t\t\t\t', 50);
  assert.equal(await p7, null);
  assert.equal(children.length, 3, 'disabled worker is not respawned; caller falls back one-shot');
  client.stop();
});

await test('worker client: missing script path fails closed; stop() resolves pending null', async () => {
  const noScript = createWorkerClient({ scriptPath: () => null, spawnFn: () => { throw new Error('must not spawn'); } });
  assert.equal(await noScript.request('getVolume\t\t\t\t', 100), null);
  assert.equal(noScript.stats().disabled, true);
  const children = [];
  const client = createWorkerClient({
    scriptPath: () => 'x.ps1',
    timeoutMs: 500,
    spawnFn: () => { const c = makeFakeChild(); children.push(c); return c; }
  });
  const pending = client.request('getVolume\t\t\t\t', 500);
  await new Promise((resolve) => setTimeout(resolve, 20));
  client.stop();
  assert.equal(await pending, null);
  assert.equal(children[0].killed, true);
});

if (process.platform === 'win32') {
  await test('live: real master volume read, then restore-safe same-value write', async () => {
    const media = createMedia();
    const before = await media.getVolume();
    console.log('live.volume.before=' + JSON.stringify(before));
    assert.equal(before.ok, true, 'live volume read failed: ' + JSON.stringify(before));
    assert.ok(Number.isInteger(before.volume) && before.volume >= 0 && before.volume <= 100);
    const write = await media.setVolume(before.volume);
    console.log('live.volume.sameWrite=' + JSON.stringify(write));
    assert.equal(write.ok, true);
    assert.equal(write.result, 'VOLUME_SET');
    assert.equal(write.volume, before.volume);
    const after = await media.getVolume();
    console.log('live.volume.after=' + JSON.stringify(after));
    assert.equal(after.ok, true);
    assert.equal(after.volume, before.volume);
    assert.equal(mediaWorkerStats().spawns, 1, 'live master volume calls share one persistent media worker');
  });

  await test('live: read-only SMTC/VLC sources through the same persistent worker', async () => {
    const media = createMedia();
    const src = await media.listSources({ thumbApps: [] });
    console.log('live.sources=' + JSON.stringify(src.ok ? { ok: true, result: src.result, apps: ['firefox', 'spotify', 'vlc'].map((id) => ({ id, present: src.apps[id].present, title: src.apps[id].title, artist: src.apps[id].artist, file: src.apps[id].file, status: src.apps[id].status })) } : src));
    assert.equal(src.ok === true || src.result === 'SMTC_UNAVAILABLE' || src.result === 'SMTC_COMPILE_FAILED', true, 'unexpected sources result: ' + JSON.stringify(src));
    if (src.ok) {
      for (const id of ['firefox', 'spotify', 'vlc']) assert.equal(typeof src.apps[id].present, 'boolean');
    }
    assert.equal(mediaWorkerStats().spawns, 1, 'same persistent worker serves audio + SMTC modes');
    stopMediaWorker();
  });
}

console.log('win-media-test: PASS (' + passed + ' tests)');
