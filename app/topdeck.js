/* A-DECK · live Top Deck
   Selected 02 Top Deck shell. REC + CONTROL + MEDIA talk to the local bridge; the other tabs stay local previews.
   ES2017-safe for iPad Mini 2 Safari. */
(function () {
  'use strict';

  var TABS = [
    { id: 'rec', label: 'REC', dir: 'Recording', icon: 'rec' },
    { id: 'light', label: 'LIGHT', dir: 'Lighting', icon: 'light' },
    { id: 'audio', label: 'AUDIO', dir: 'Audio', icon: 'audio' },
    { id: 'media', label: 'MEDIA', dir: 'Media', icon: 'media' },
    { id: 'control', label: 'CONTROL', dir: 'Control shortcuts', icon: 'control' },
    { id: 'desk', label: 'DESK', dir: 'Desk and system', icon: 'desk' }
  ];

  var LAYOUT_NAMES = { a: 'CONSOLE RAIL', b: 'TOP DECK', c: 'MONITOR DESK', d: 'BOTTOM DOCK' };
  var LAYOUT_NUMS = { a: '01', b: '02', c: '03', d: '04' };
  var BUILD_LABEL = 'BUILD 7';

  var CUES = [
    { name: 'STUDIO WALKTHROUGH', dur: '02:14' },
    { name: 'TITLE CARD', dur: '00:08' },
    { name: 'PRODUCT B-ROLL', dur: '01:32' },
    { name: 'SIGN-OFF', dur: '00:12' }
  ];

  var APPS = [
    { id: 'dsh', tag: 'DSH', name: 'DSH WORKSPACE', newLabel: 'NEW SESSION', quickLabel: 'TOGGLE HUD' },
    { id: 'dvr', tag: 'DVR', name: 'DAVINCI RESOLVE', newLabel: 'NEW TIMELINE', quickLabel: 'FULLSCREEN VIEWER' },
    { id: 'obsidian', tag: 'OBSN', name: 'OBSIDIAN', newLabel: 'NEW NOTE', quickLabel: 'QUICK SWITCHER' },
    { id: 'obs', tag: 'OBS', name: 'OBS STUDIO', newLabel: 'NEW SCENE', quickLabel: 'STUDIO MODE' },
    { id: 'vscode', tag: 'VS', name: 'VS CODE', newLabel: 'NEW FILE', quickLabel: 'COMMAND PALETTE' },
    { id: 'firefox', tag: 'FF', name: 'FIREFOX', newLabel: 'NEW TAB', quickLabel: 'PRIVATE WINDOW' },
    { id: 'figma', tag: 'FIG', name: 'FIGMA', newLabel: 'NEW FRAME', quickLabel: 'PRESENT' },
    { id: 'spotify', tag: 'SP', name: 'SPOTIFY', newLabel: 'NEW PLAYLIST', quickLabel: 'SEARCH' }
  ];

  var MOODS = {
    interview: { tempK: 4300, key: 72, fill: 48, rim: 35, practical: 80 },
    product: { tempK: 5000, key: 82, fill: 62, rim: 48, practical: 25 },
    mood: { tempK: 3400, key: 42, fill: 18, rim: 55, practical: 90 },
    off: { tempK: 4300, key: 0, fill: 0, rim: 0, practical: 0 }
  };

  var state = {
    layout: 'b',
    tab: 'rec',
    theme: 'dark',
    gainDb: 0,
    scene: 0,
    micMuted: false,
    camOn: true,
    recording: false,
    recStart: 0,
    lightsOn: true,
    channels: { key: 72, fill: 48, rim: 35, practical: 80 },
    tempK: 4300,
    mood: 'interview',
    mix: { mic: 70, desktop: 54, monitor: 42 },
    mixMuted: { mic: false, desktop: false, monitor: false },
    headphones: true,
    dim: false,
    cueIndex: 1,
    playing: false,
    progress: 0.18,
    playbackLevel: 64,
    output: 'desk',
    controlApp: 'dsh',
    appOpen: { dsh: false, dvr: false, obsidian: false, obs: false, vscode: false, firefox: false, figma: false },
    controlLast: { action: '—', act: '', result: 'READY', appId: 'dsh' },
    bridge: false,
    wsOpen: false,
    wsEverOpen: false,
    obsConnected: false,
    phoneConnected: false,
    phoneError: null,
    phoneFrameReady: false,
    phoneFrameSeq: 0,
    phoneFrameW: 0,
    phoneFrameH: 0,
    meterLevel: 0,
    sceneNames: ['S1', 'S2', 'S3', 'S4'],
    camAvailable: true,
    bridgeNotice: '',
    controlReady: false,
    controlError: '',
    controlSupported: { open: true, toggle: true, quit: true },
    controlPending: null,
    controlExtras: { obsidian: { vaults: [] }, firefox: { muted: null, session: false } },
    mediaVolume: null,
    mediaLast: { action: '', result: '' },
    mediaPending: null,
    mediaSources: [],
    mediaSourcesOk: true,
    mediaSelected: null,
    mediaVolumes: { firefox: null, spotify: null, vlc: null },
    sourceVolHold: { firefox: null, spotify: null, vlc: null },
    mediaArt: {},
    mediaSeenVersion: {},
    mediaPop: {},
    mediaNowSeen: '',
    mediaNowPop: false,
    mediaSourcePending: null,
    mediaSourceLast: { app: '', action: '', result: '' },
    dragKey: null,
    pendingRender: false
  };

  var root = null;
  var workspace = null;
  var gearSlot = null;
  var workspaceTimer = null;

  var WIDGETS = {
    monitor: { type: 'monitor', code: 'CAM', title: 'CAMERA MIRROR' },
    voice: { type: 'voice', code: 'VU', title: 'VOICE GAIN' },
    gainDial: { type: 'dial', code: 'K1', title: 'GAIN', key: 'gainDb' },
    sceneKeys: {
      type: 'keys', code: 'K2', title: 'SCENE', stateKey: 'scene', cols: 4,
      options: [{ value: 0, label: 'S1' }, { value: 1, label: 'S2' }, { value: 2, label: 'S3' }, { value: 3, label: 'S4' }]
    },
    shootToggles: {
      type: 'switchPair', code: 'T1/T2', title: 'MIC / CAMERA',
      items: [
        { key: 'micMuted', label: 'MIC MUTE', onText: 'MUTED', offText: 'MIC LIVE' },
        { key: 'camOn', label: 'CAMERA', onText: 'CAM ON', offText: 'CAM OFF' }
      ]
    },
    recordKey: { type: 'record', code: 'K3', title: 'RECORD' },
    channels: {
      type: 'faders', code: 'L1', title: 'FIXTURES',
      items: [
        { key: 'channels.key', label: 'KEY' },
        { key: 'channels.fill', label: 'FILL' },
        { key: 'channels.rim', label: 'RIM' },
        { key: 'channels.practical', label: 'PRACTICAL' }
      ]
    },
    temp: { type: 'dial', code: 'L2', title: 'COLOUR TEMP', key: 'tempK' },
    lightMoods: {
      type: 'keys', code: 'L3', title: 'LIGHT MOODS', stateKey: 'mood', cols: 2,
      options: [
        { value: 'interview', label: 'INTERVIEW' },
        { value: 'product', label: 'PRODUCT' },
        { value: 'mood', label: 'MOOD' },
        { value: 'off', label: 'OFF' }
      ]
    },
    master: { type: 'toggle', code: 'L4', title: 'MASTER', key: 'lightsOn', label: 'LIGHTS MASTER', onText: 'ON', offText: 'STANDBY' },
    mixer: { type: 'mixer', code: 'A1', title: 'INPUT STRIPS' },
    audioToggles: {
      type: 'switchPair', code: 'A4', title: 'MONITOR',
      items: [
        { key: 'headphones', label: 'HEADPHONES', onText: 'ON', offText: 'OFF' },
        { key: 'dim', label: 'DIM', onText: '-20 dB', offText: 'OFF' }
      ]
    },
    nowPlaying: { type: 'nowPlaying', code: 'M1', title: 'NOW PLAYING' },
    transport: { type: 'transport', code: 'M2', title: 'TRANSPORT' },
    cues: { type: 'cues', code: 'M3', title: 'MEDIA SOURCES' },
    playback: { type: 'slider', code: 'M4', title: 'PLAYBACK LEVEL', key: 'playbackLevel', min: 0, max: 100, step: 1 },
    tagMap: { type: 'tagMap', code: 'C1', title: 'TAG MAP · LAPTOP APPS' },
    shortcutDeck: { type: 'shortcutDeck', code: 'C2', title: 'DECK CONTROL · OPEN SHORTCUTS' },
    controlManifest: { type: 'controlManifest', code: 'C3', title: 'DECK CONTROL · DISPATCH' },
    linkMap: {
      type: 'statusList', code: 'D1', title: 'LINK MAP',
      items: [
        { name: 'BRIDGE', val: 'LOCAL', cls: 'ok' },
        { name: 'OBS WEBSOCKET', val: 'LINKED', cls: 'ok' },
        { name: 'PHONE ADB', val: 'OFFLINE', cls: '' },
        { name: 'WI-FI LAN', val: 'PRIVATE', cls: 'ok' }
      ]
    },
    theme: {
      type: 'seg', code: 'D2', title: 'SURFACE', key: 'theme',
      options: [{ value: 'dark', label: 'VOID DARK' }, { value: 'light', label: 'STEEL LIGHT' }]
    },
    session: { type: 'session', code: 'D3', title: 'SESSION' },
    storage: { type: 'storage', code: 'D4', title: 'TAKES' }
  };

  var SPECS = {
    a: {
      light: [
        { id: 'temp', c: [1, 6], r: [1, 5] },
        { id: 'channels', c: [6, 13], r: [1, 5] },
        { id: 'lightMoods', c: [1, 9], r: [5, 9] },
        { id: 'master', c: [9, 13], r: [5, 9] }
      ],
      rec: [
        { id: 'monitor', c: [1, 5], r: [1, 9] },
        { id: 'voice', c: [5, 13], r: [1, 3] },
        { id: 'gainDial', c: [5, 9], r: [3, 7] },
        { id: 'recordKey', c: [9, 13], r: [3, 7] },
        { id: 'sceneKeys', c: [5, 9], r: [7, 9] },
        { id: 'shootToggles', c: [9, 13], r: [7, 9], variant: 'compact' }
      ],
      audio: [
        { id: 'mixer', c: [1, 8], r: [1, 9] },
        { id: 'voice', c: [8, 13], r: [1, 3] },
        { id: 'gainDial', c: [8, 13], r: [3, 7] },
        { id: 'audioToggles', c: [8, 13], r: [7, 9], variant: 'compact' }
      ],
      media: [
        { id: 'nowPlaying', c: [1, 8], r: [1, 4] },
        { id: 'transport', c: [1, 8], r: [4, 6] },
        { id: 'cues', c: [8, 13], r: [1, 9] },
        { id: 'playback', c: [1, 8], r: [6, 9] }
      ],
      control: [
        { id: 'tagMap', c: [1, 8], r: [1, 4] },
        { id: 'controlManifest', c: [1, 8], r: [4, 9] },
        { id: 'shortcutDeck', c: [8, 13], r: [1, 9] }
      ],
      desk: [
        { id: 'linkMap', c: [1, 6], r: [1, 5] },
        { id: 'theme', c: [6, 13], r: [1, 5] },
        { id: 'session', c: [1, 5], r: [5, 9] },
        { id: 'storage', c: [5, 13], r: [5, 9] }
      ]
    },
    b: {
      light: [
        { id: 'temp', c: [1, 4], r: [1, 5] },
        { id: 'channels', c: [4, 13], r: [1, 5] },
        { id: 'lightMoods', c: [1, 9], r: [5, 9] },
        { id: 'master', c: [9, 13], r: [5, 9] }
      ],
    rec: [
      { id: 'monitor', c: [1, 5], r: [1, 9] },
      { id: 'voice', c: [5, 9], r: [1, 3] },
      { id: 'gainDial', c: [5, 9], r: [3, 7] },
      { id: 'recordKey', c: [9, 13], r: [1, 5] },
      { id: 'sceneKeys', c: [9, 13], r: [5, 9] },
      { id: 'shootToggles', c: [5, 9], r: [7, 9], variant: 'compact' }
    ],
      audio: [
        { id: 'mixer', c: [1, 8], r: [1, 9] },
        { id: 'voice', c: [8, 13], r: [1, 3] },
        { id: 'gainDial', c: [8, 13], r: [3, 7] },
        { id: 'audioToggles', c: [8, 13], r: [7, 9], variant: 'compact' }
      ],
      media: [
        { id: 'nowPlaying', c: [1, 8], r: [1, 4] },
        { id: 'transport', c: [1, 8], r: [4, 6] },
        { id: 'cues', c: [8, 13], r: [1, 9] },
        { id: 'playback', c: [1, 8], r: [6, 9] }
      ],
      control: [
        { id: 'tagMap', c: [1, 8], r: [1, 5] },
        { id: 'controlManifest', c: [1, 8], r: [5, 9] },
        { id: 'shortcutDeck', c: [8, 13], r: [1, 9] }
      ],
      desk: [
        { id: 'linkMap', c: [1, 6], r: [1, 9] },
        { id: 'theme', c: [6, 13], r: [1, 5] },
        { id: 'session', c: [6, 10], r: [5, 9] },
        { id: 'storage', c: [10, 13], r: [5, 9] }
      ]
    },
    c: {
      light: [
        { id: 'channels', c: [1, 7], r: [1, 9] },
        { id: 'temp', c: [7, 13], r: [1, 4] },
        { id: 'lightMoods', c: [7, 13], r: [4, 7] },
        { id: 'master', c: [7, 13], r: [7, 9], variant: 'row' }
      ],
      rec: [
        { id: 'voice', c: [1, 9], r: [1, 3] },
        { id: 'gainDial', c: [1, 5], r: [3, 9] },
        { id: 'recordKey', c: [5, 9], r: [3, 9] },
        { id: 'sceneKeys', c: [9, 13], r: [1, 4] },
        { id: 'shootToggles', c: [9, 13], r: [4, 9], variant: 'stack' }
      ],
      audio: [
        { id: 'mixer', c: [1, 8], r: [1, 9] },
        { id: 'voice', c: [8, 13], r: [1, 3] },
        { id: 'gainDial', c: [8, 13], r: [3, 7] },
        { id: 'audioToggles', c: [8, 13], r: [7, 9], variant: 'compact' }
      ],
      media: [
        { id: 'cues', c: [1, 6], r: [1, 9] },
        { id: 'nowPlaying', c: [6, 13], r: [1, 4] },
        { id: 'transport', c: [6, 13], r: [4, 6] },
        { id: 'playback', c: [6, 13], r: [6, 9] }
      ],
      control: [
        { id: 'tagMap', c: [1, 7], r: [1, 4] },
        { id: 'controlManifest', c: [1, 7], r: [4, 9] },
        { id: 'shortcutDeck', c: [7, 13], r: [1, 9] }
      ],
      desk: [
        { id: 'linkMap', c: [1, 7], r: [1, 6] },
        { id: 'theme', c: [7, 13], r: [1, 5] },
        { id: 'session', c: [1, 7], r: [6, 9] },
        { id: 'storage', c: [7, 13], r: [5, 9] }
      ]
    },
    d: {
      light: [
        { id: 'temp', c: [1, 7], r: [1, 5] },
        { id: 'channels', c: [7, 13], r: [1, 5] },
        { id: 'lightMoods', c: [1, 7], r: [5, 9] },
        { id: 'master', c: [7, 13], r: [5, 9] }
      ],
      rec: [
        { id: 'monitor', c: [1, 5], r: [1, 9] },
        { id: 'voice', c: [5, 13], r: [1, 3] },
        { id: 'gainDial', c: [5, 9], r: [3, 7] },
        { id: 'recordKey', c: [9, 13], r: [3, 7] },
        { id: 'sceneKeys', c: [5, 9], r: [7, 9] },
        { id: 'shootToggles', c: [9, 13], r: [7, 9], variant: 'compact' }
      ],
      audio: [
        { id: 'mixer', c: [1, 7], r: [1, 9] },
        { id: 'voice', c: [7, 13], r: [1, 3] },
        { id: 'gainDial', c: [7, 13], r: [3, 7] },
        { id: 'audioToggles', c: [7, 13], r: [7, 9], variant: 'compact' }
      ],
      media: [
        { id: 'cues', c: [1, 5], r: [1, 9] },
        { id: 'nowPlaying', c: [5, 13], r: [1, 4] },
        { id: 'transport', c: [5, 13], r: [4, 6] },
        { id: 'playback', c: [5, 13], r: [6, 9] }
      ],
      control: [
        { id: 'tagMap', c: [1, 7], r: [1, 4] },
        { id: 'controlManifest', c: [1, 7], r: [4, 9] },
        { id: 'shortcutDeck', c: [7, 13], r: [1, 9] }
      ],
      desk: [
        { id: 'linkMap', c: [1, 7], r: [1, 5] },
        { id: 'theme', c: [7, 13], r: [1, 5] },
        { id: 'session', c: [1, 7], r: [5, 9] },
        { id: 'storage', c: [7, 13], r: [5, 9] }
      ]
    }
  };

  var DIALS = {
    gainDb: {
      min: -12, max: 12, step: 0.5,
      format: function (v) { return formatGain(v); }
    },
    tempK: {
      min: 3200, max: 5600, step: 100,
      format: function (v) { return Math.round(v) + ' K'; }
    }
  };

  var FADER_KEYS = ['channels.key', 'channels.fill', 'channels.rim', 'channels.practical'];
  var SLIDER_KEYS = ['playbackLevel', 'mix.mic', 'mix.desktop', 'mix.monitor'];

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function formatTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
  }
  function formatClock(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    return pad2(Math.floor(total / 3600)) + ':' + pad2(Math.floor((total % 3600) / 60)) + ':' + pad2(total % 60);
  }
  function formatGain(v) {
    var r = Math.round(v * 10) / 10;
    return (r > 0 ? '+' : '') + r.toFixed(1) + ' dB';
  }
  function durSeconds(str) {
    var p = String(str).split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }
  function getVal(key) {
    if (key.indexOf('.') < 0) return state[key];
    var a = key.split('.');
    return state[a[0]][a[1]];
  }
  function setVal(key, v) {
    if (key.indexOf('.') < 0) { state[key] = v; return; }
    var a = key.split('.');
    state[a[0]][a[1]] = v;
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
  function currentTabDef() {
    for (var i = 0; i < TABS.length; i++) if (TABS[i].id === state.tab) return TABS[i];
    return TABS[1];
  }

  function findApp(id) {
    for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
    return APPS[0];
  }

  function currentApp() {
    return findApp(state.controlApp);
  }

  /* ——— local bridge ——— */

  var ws = null;
  var bridgeRetry = 600;
  var bridgeRetryTimer = null;
  var lastGainSendAt = 0;
  var gainSendTimer = null;
  var lastMediaSendAt = 0;
  var mediaSendTimer = null;
  var sourceSendTimers = {};
  var lastSourceSendAt = {};
  var MEDIA_SOURCE_IDS = ['firefox', 'spotify', 'vlc'];
  var MEDIA_SOURCE_LABELS = { firefox: 'FIREFOX · YOUTUBE', spotify: 'SPOTIFY', vlc: 'VLC' };
  var lastPhoneSeq = 0;
  var monitorTouch = null;
  var noticeTimer = null;

  function queryParam(name) {
    var parts = location.search.replace(/^\?/, '').split('&');
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var kv = parts[i].split('=');
      if (decodeURIComponent(kv[0]) === name) return decodeURIComponent((kv[1] || '').replace(/\+/g, ' '));
    }
    return '';
  }

  function sendBridge(message) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch (e) {
      return false;
    }
  }

  function scheduleGainSend() {
    if (!state.bridge || !state.wsOpen || gainSendTimer) return;
    var wait = Math.max(0, 60 - (Date.now() - lastGainSendAt));
    gainSendTimer = window.setTimeout(function () {
      gainSendTimer = null;
      lastGainSendAt = Date.now();
      if (state.wsOpen && state.obsConnected) sendBridge({ type: 'gain', value: state.gainDb });
    }, wait);
  }

  function scheduleMediaVolumeSend() {
    if (!state.bridge || !state.wsOpen || mediaSendTimer) return;
    var wait = Math.max(0, 60 - (Date.now() - lastMediaSendAt));
    mediaSendTimer = window.setTimeout(function () {
      mediaSendTimer = null;
      lastMediaSendAt = Date.now();
      if (state.wsOpen) sendBridge({ type: 'mediaVolume', value: clamp(Math.round(state.playbackLevel), 0, 100) });
    }, wait);
  }

  function scheduleSourceVolumeSend(app) {
    if (!state.bridge || !state.wsOpen || sourceSendTimers[app]) return;
    var wait = Math.max(0, 60 - (Date.now() - (lastSourceSendAt[app] || 0)));
    sourceSendTimers[app] = window.setTimeout(function () {
      sourceSendTimers[app] = null;
      lastSourceSendAt[app] = Date.now();
      var value = state.mediaVolumes[app];
      if (state.wsOpen && typeof value === 'number' && isFinite(value)) {
        var out = clamp(Math.round(value), 0, 100);
        state.sourceVolHold[app] = out;
        sendBridge({ type: 'mediaSourceVolume', app: app, value: out });
      }
    }, wait);
  }

  function findSource(id) {
    for (var i = 0; i < state.mediaSources.length; i++) if (state.mediaSources[i].id === id) return state.mediaSources[i];
    return null;
  }

  function selectedSource() {
    return state.mediaSelected ? findSource(state.mediaSelected) : null;
  }

  function sourceLabel(id) {
    return MEDIA_SOURCE_LABELS[id] || String(id || '').toUpperCase();
  }

  function sourceStatusText(status) {
    if (status === 'playing') return 'PLAYING';
    if (status === 'paused') return 'PAUSED';
    return '';
  }

  function sourceResultText(result, ok) {
    var r = result ? String(result) : (ok ? 'DONE' : 'AUDIO_HELPER_FAILED');
    if (r === 'SMTC_SENT' || r === 'VLC_KEY_SENT') return 'SENT';
    if (r === 'MEDIA_KEY_SENT') return 'KEY SENT';
    if (r === 'VLC_UNAVAILABLE') return 'VLC NOT AVAILABLE';
    if (r === 'SMTC_UNAVAILABLE') return 'NOT AVAILABLE';
    if (r === 'UNKNOWN_MEDIA_SOURCE') return 'UNKNOWN SOURCE';
    if (r === 'UNKNOWN_MEDIA_ACTION') return 'UNKNOWN MEDIA ACTION';
    if (r === 'AUDIO_HELPER_FAILED' || r.indexOf('AUDIO_') === 0) return 'AUDIO HELPER FAILED';
    return r;
  }

  function sourceLastText(app) {
    if (state.mediaSourceLast && state.mediaSourceLast.app === app && state.mediaSourceLast.result) return state.mediaSourceLast.result;
    return 'READY';
  }

  function mediaResultText(result, ok) {
    var r = result ? String(result) : (ok ? 'DONE' : 'AUDIO_HELPER_FAILED');
    if (r === 'MEDIA_KEY_SENT') return 'KEY SENT';
    if (r === 'AUDIO_HELPER_FAILED' || r.indexOf('AUDIO_') === 0) return 'AUDIO HELPER FAILED';
    if (r === 'UNKNOWN_MEDIA_ACTION') return 'UNKNOWN MEDIA ACTION';
    if (r === 'VOLUME_SET') return 'VOLUME SET';
    return r;
  }

  function mediaStatusText() {
    if (!state.wsOpen) return 'BRIDGE OFFLINE';
    if (state.mediaPending) return 'SENDING…';
    return state.mediaLast.result || 'READY';
  }

  function applyMediaState(msg) {
    var volume = msg.ok === true && typeof msg.volume === 'number' && isFinite(msg.volume) ? clamp(Math.round(msg.volume), 0, 100) : null;
    state.mediaVolume = volume;
    if (volume !== null) state.playbackLevel = volume;
    if (state.tab === 'media') updateSlider('playbackLevel');
  }

  function applyMediaResult(msg) {
    var action = typeof msg.action === 'string' ? msg.action : '';
    if (state.mediaPending && action && action !== state.mediaPending) return;
    state.mediaPending = null;
    state.mediaLast = { action: action, ok: msg.ok === true, result: mediaResultText(msg.result, msg.ok === true) };
    if (state.tab === 'media') renderWorkspace();
    updateChrome();
  }

  function cleanSourceText(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max || 240) : '';
  }

  function applyMediaSources(msg) {
    var sources = [];
    var raw = Array.isArray(msg.sources) ? msg.sources : [];
    var artChanged = false;
    var i;
    for (i = 0; i < raw.length; i++) {
      var row = raw[i];
      if (!row || typeof row !== 'object') continue;
      if (MEDIA_SOURCE_IDS.indexOf(row.id) < 0) continue;
      var version = Number(row.version);
      sources.push({
        id: row.id,
        label: sourceLabel(row.id),
        title: cleanSourceText(row.title, 240),
        artist: cleanSourceText(row.artist, 160),
        album: cleanSourceText(row.album, 160),
        file: cleanSourceText(row.file, 240),
        status: row.status === 'playing' || row.status === 'paused' ? row.status : 'unknown',
        version: isFinite(version) ? version : 0,
        hasArt: row.hasArt === true
      });
      if (row.art && typeof row.art === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(row.art) && row.art.length <= 900000) {
        if (state.mediaArt[row.id] !== row.art) { state.mediaArt[row.id] = row.art; artChanged = true; }
      } else if (row.hasArt === false) {
        if (state.mediaArt[row.id]) { delete state.mediaArt[row.id]; artChanged = true; }
      }
    }
    var prevOk = state.mediaSourcesOk;
    var prevSelected = state.mediaSelected;
    var prevSources = state.mediaSources;
    state.mediaSourcesOk = msg.ok !== false;
    state.mediaSources = sources;
    state.mediaSelected = null;
    for (i = 0; i < sources.length; i++) {
      if (sources[i].id === msg.selected) state.mediaSelected = sources[i].id;
    }
    if (msg.volumes && typeof msg.volumes === 'object') {
      for (i = 0; i < MEDIA_SOURCE_IDS.length; i++) {
        var sid = MEDIA_SOURCE_IDS[i];
        var v = msg.volumes[sid];
        var nv = typeof v === 'number' && isFinite(v) ? clamp(Math.round(v), 0, 100) : null;
        var hold = state.sourceVolHold[sid];
        var dragging = state.dragKey === 'mediaVolumes.' + sid;
        if (hold !== null && hold !== undefined && nv === hold) { state.sourceVolHold[sid] = null; hold = null; }
        if (!dragging && (hold === null || hold === undefined)) {
          state.mediaVolumes[sid] = nv;
          if (state.tab === 'media') updateSlider('mediaVolumes.' + sid);
        }
      }
    }
    var presentIds = {};
    for (i = 0; i < sources.length; i++) {
      var src = sources[i];
      presentIds[src.id] = true;
      if (state.mediaSeenVersion[src.id] !== src.version) {
        state.mediaPop[src.id] = true;
        state.mediaSeenVersion[src.id] = src.version;
      }
    }
    for (i = 0; i < MEDIA_SOURCE_IDS.length; i++) {
      if (!presentIds[MEDIA_SOURCE_IDS[i]]) {
        delete state.mediaSeenVersion[MEDIA_SOURCE_IDS[i]];
        state.sourceVolHold[MEDIA_SOURCE_IDS[i]] = null;
      }
    }
    var sel = selectedSource();
    var nowKey = sel ? sel.id + ':' + sel.version : '';
    if (nowKey && (nowKey !== state.mediaNowSeen || prevSelected !== state.mediaSelected)) state.mediaNowPop = true;
    state.mediaNowSeen = nowKey;
    var prevIds = [];
    for (i = 0; i < prevSources.length; i++) prevIds.push(prevSources[i].id);
    var nextIds = [];
    for (i = 0; i < sources.length; i++) nextIds.push(sources[i].id);
    var structureChanged = prevSelected !== state.mediaSelected || prevOk !== state.mediaSourcesOk || prevIds.join(',') !== nextIds.join(',');
    if (state.tab === 'media') {
      if (structureChanged) {
        if (state.dragKey) state.pendingRender = true;
        else renderWorkspace();
      } else if (!state.dragKey) {
        updateMediaDom();
      }
    }
    updateChrome();
  }

  function applyMediaSourceResult(msg) {
    var app = MEDIA_SOURCE_IDS.indexOf(msg.app) >= 0 ? msg.app : '';
    var action = typeof msg.action === 'string' ? msg.action : '';
    if (state.mediaSourcePending && action && action !== state.mediaSourcePending) return;
    state.mediaSourcePending = null;
    state.mediaSourceLast = { app: app, action: action, ok: msg.ok === true, result: sourceResultText(msg.result, msg.ok === true) };
    if (state.tab === 'media') renderWorkspace();
    updateChrome();
  }

  function applyMediaSourceSelectResult(msg) {
    if (msg && msg.ok === true && typeof msg.app === 'string' && msg.app) {
      if (findSource(msg.app)) state.mediaSelected = msg.app;
    }
    if (state.tab === 'media') renderWorkspace();
  }

  function applyMediaSourceVolumeResult(msg) {
    var app = MEDIA_SOURCE_IDS.indexOf(msg.app) >= 0 ? msg.app : '';
    if (!app) return;
    if (msg.ok !== true) {
      state.sourceVolHold[app] = null;
      if (state.tab === 'media' && state.dragKey !== 'mediaVolumes.' + app) updateSlider('mediaVolumes.' + app);
      return;
    }
    var v = typeof msg.value === 'number' && isFinite(msg.value) ? clamp(Math.round(msg.value), 0, 100) : null;
    if (v === null) return;
    var hold = state.sourceVolHold[app];
    if (hold !== null && hold !== undefined && v === hold) {
      state.sourceVolHold[app] = null;
      if (state.dragKey !== 'mediaVolumes.' + app) {
        state.mediaVolumes[app] = v;
        if (state.tab === 'media') updateSlider('mediaVolumes.' + app);
      }
    }
  }

  function requestControlStatus() {
    if (state.wsOpen) sendBridge({ type: 'controlStatus' });
  }

  function scheduleBridgeReconnect() {
    if (bridgeRetryTimer) return;
    bridgeRetryTimer = window.setTimeout(function () {
      bridgeRetryTimer = null;
      connectBridge();
    }, bridgeRetry);
    bridgeRetry = Math.min(Math.round(bridgeRetry * 1.6), 5000);
  }

  function connectBridge() {
    if (bridgeRetryTimer) {
      window.clearTimeout(bridgeRetryTimer);
      bridgeRetryTimer = null;
    }
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = proto + '//' + location.host + '/ws';
    var token = queryParam('t');
    if (token) url += '?t=' + encodeURIComponent(token);
    try {
      ws = new WebSocket(url);
    } catch (e) {
      scheduleBridgeReconnect();
      return;
    }
    ws.onopen = function () {
      state.wsOpen = true;
      state.wsEverOpen = true;
      state.bridgeNotice = '';
      bridgeRetry = 600;
      updateChrome();
      requestControlStatus();
      if (state.tab === 'rec' || state.tab === 'control' || state.tab === 'media') renderWorkspace();
    };
    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      handleBridgeMessage(msg);
    };
    ws.onclose = function () {
      state.wsOpen = false;
      state.obsConnected = false;
      state.controlReady = false;
      state.controlPending = null;
      state.mediaPending = null;
      state.mediaVolume = null;
      state.mediaSources = [];
      state.mediaSelected = null;
      state.mediaSourcesOk = false;
      state.mediaVolumes = { firefox: null, spotify: null, vlc: null };
      state.sourceVolHold = { firefox: null, spotify: null, vlc: null };
      state.mediaArt = {};
      state.mediaSeenVersion = {};
      state.mediaPop = {};
      state.mediaNowSeen = '';
      state.mediaNowPop = false;
      state.mediaSourcePending = null;
      state.mediaSourceLast = { app: '', action: '', result: '' };
      updateChrome();
      if (state.tab === 'rec' || state.tab === 'control' || state.tab === 'media') renderWorkspace();
      scheduleBridgeReconnect();
    };
    ws.onerror = function () {};
  }

  function bootBridge() {
    if (!window.fetch || !window.WebSocket) return;
    fetch('/api/info', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('static');
      return res.json();
    }).then(function (info) {
      if (info && info.bridge) {
        state.bridge = true;
        state.bridgeNotice = '';
        state.playing = false;
        updateChrome();
        connectBridge();
      }
    }).catch(function () {
      /* Static preview server: keep the local demo behaviour. */
    });
  }

  function showBridgeNotice(message) {
    if (!message) return;
    state.bridgeNotice = String(message).slice(0, 140);
    updateChrome();
    if (noticeTimer) window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(function () {
      noticeTimer = null;
      state.bridgeNotice = '';
      updateChrome();
    }, 4500);
  }

  function applyBridgeState(msg) {
    state.bridge = true;
    state.playing = false;
    var prevScene = state.scene;
    var prevMuted = state.micMuted;
    var prevCam = state.camOn;
    var prevCamAvail = state.camAvailable;
    var prevRec = state.recording;
    var prevConn = state.obsConnected;
    var prevSceneNames = state.sceneNames.join('|');
    var prevGain = state.gainDb;
    state.obsConnected = !!msg.obsConnected;
    if (Number.isFinite(Number(msg.gainMinDb))) DIALS.gainDb.min = Number(msg.gainMinDb);
    if (Number.isFinite(Number(msg.gainMaxDb))) DIALS.gainDb.max = Number(msg.gainMaxDb);
    if (Array.isArray(msg.scenes) && msg.scenes.length === 4) state.sceneNames = msg.scenes.map(String);
    if (!state.dragKey && Number.isFinite(Number(msg.gainDb))) state.gainDb = Number(msg.gainDb);
    var idx = Number(msg.sceneIndex);
    state.scene = Number.isFinite(idx) ? idx : -1;
    state.micMuted = !!msg.muted;
    state.camAvailable = msg.cameraAvailable !== false;
    state.camOn = !!msg.cameraOn;
    state.recording = !!msg.recording;
    if (state.recording) {
      var elapsed = Number(msg.tallyMs) || 0;
      state.recStart = Date.now() - elapsed;
    } else {
      state.recStart = 0;
    }
    state.phoneConnected = !!msg.phoneConnected;
    state.phoneError = msg.phoneError || null;
    state.phoneFrameReady = !!msg.phoneFrameReady;
    state.phoneFrameSeq = Number(msg.phoneFrameSeq) || 0;
    if (typeof msg.meterLevel === 'number') state.meterLevel = clamp(msg.meterLevel, 0, 1);
    var recChanged = prevScene !== state.scene || prevMuted !== state.micMuted || prevCam !== state.camOn ||
      prevCamAvail !== state.camAvailable || prevRec !== state.recording || prevConn !== state.obsConnected ||
      prevSceneNames !== state.sceneNames.join('|');
    updateChrome();
    updateMonitorDom();
    if (prevGain !== state.gainDb && state.dragKey !== 'gainDb') updateDial('gainDb');
    updateVoiceMeters();
    if (recChanged && state.tab === 'rec') {
      if (state.dragKey) state.pendingRender = true;
      else renderWorkspace();
    }
  }

  // Copies the shared `extras` payload; Obsidian vault rows and Firefox audio state are normalized.
  function copyControlExtras(extras) {
    if (!extras || typeof extras !== 'object') return;
    var next = {};
    for (var key in extras) {
      if (Object.prototype.hasOwnProperty.call(extras, key)) next[key] = extras[key];
    }
    var vaults = [];
    var raw = extras.obsidian && typeof extras.obsidian === 'object' && Array.isArray(extras.obsidian.vaults) ? extras.obsidian.vaults : [];
    for (var i = 0; i < raw.length; i++) {
      var v = raw[i];
      if (v && typeof v.name === 'string' && v.name) vaults.push({ name: v.name, active: !!v.active });
    }
    next.obsidian = { vaults: vaults };
    var ff = extras.firefox && typeof extras.firefox === 'object' ? extras.firefox : {};
    next.firefox = {
      muted: ff.muted === true ? true : (ff.muted === false ? false : null),
      session: ff.session === true
    };
    state.controlExtras = next;
  }

  function controlFirefox() {
    var ex = state.controlExtras;
    var ff = ex && ex.firefox && typeof ex.firefox === 'object' ? ex.firefox : null;
    return ff
      ? { muted: ff.muted === true ? true : (ff.muted === false ? false : null), session: ff.session === true }
      : { muted: null, session: false };
  }

  function firefoxResultText(result, ok) {
    var r = result ? String(result) : (ok ? 'DONE' : 'AUDIO_HELPER_FAILED');
    if (r === 'MUTED') return 'MUTED';
    if (r === 'UNMUTED') return 'UNMUTED';
    if (r === 'NO_AUDIO_SESSION') return 'NO AUDIO SESSION';
    if (r === 'AUDIO_HELPER_FAILED' || r.indexOf('AUDIO_') === 0) return 'AUDIO HELPER FAILED';
    if (r === 'CONTROL_NOT_CONFIGURED') return 'CONTROL NOT CONFIGURED';
    if (r === 'CONTROL_STATUS_FAILED') return 'CONTROL STATUS FAILED';
    return r;
  }

  function controlVaults() {
    var ex = state.controlExtras;
    return ex && ex.obsidian && Array.isArray(ex.obsidian.vaults) ? ex.obsidian.vaults : [];
  }

  function vaultResultText(result, ok, value) {
    var r = result ? String(result) : (ok ? 'VAULT OPENED' : 'OPEN_FAILED');
    if (r === 'VAULT OPENED') return 'VAULT OPENED' + (value ? ' · ' + value : '');
    if (r === 'OPEN_FAILED') return 'OPEN FAILED';
    if (r === 'OBSIDIAN_UNAVAILABLE') return 'OBSIDIAN UNAVAILABLE';
    if (r === 'CONTROL_NOT_CONFIGURED') return 'CONTROL NOT CONFIGURED';
    if (r === 'CONTROL_STATUS_FAILED') return 'CONTROL STATUS FAILED';
    return r;
  }

  function applyControlState(msg) {
    state.controlReady = !!msg.bridge && !msg.error;
    state.controlError = msg.error ? String(msg.error) : '';
    if (Array.isArray(msg.supported)) {
      var supported = {};
      for (var i = 0; i < msg.supported.length; i++) supported[msg.supported[i]] = true;
      state.controlSupported = supported;
    }
    if (Array.isArray(msg.apps)) {
      var next = {};
      for (var a = 0; a < APPS.length; a++) next[APPS[a].id] = false;
      for (var j = 0; j < msg.apps.length; j++) {
        var row = msg.apps[j];
        if (row && row.id) next[row.id] = !!row.open;
      }
      state.appOpen = next;
    }
    copyControlExtras(msg.extras);
    if (state.tab === 'control' && !state.controlPending) renderWorkspace();
    updateChrome();
  }

  function applyControlResult(msg) {
    var pendingBefore = state.controlPending;
    state.controlPending = null;
    if (Array.isArray(msg.apps)) {
      var next = {};
      for (var a = 0; a < APPS.length; a++) next[APPS[a].id] = false;
      for (var j = 0; j < msg.apps.length; j++) {
        var row = msg.apps[j];
        if (row && row.id) next[row.id] = !!row.open;
      }
      state.appOpen = next;
    }
    copyControlExtras(msg.extras);
    if (msg.act === 'openVault') {
      state.controlLast = {
        action: 'OPEN VAULT',
        act: 'openVault',
        result: vaultResultText(msg.result, !!msg.ok, typeof msg.value === 'string' ? msg.value : ''),
        appId: 'obsidian',
        ok: !!msg.ok,
        value: typeof msg.value === 'string' ? msg.value : ''
      };
    } else if (msg.act === 'mute') {
      var firefoxPending = pendingBefore && pendingBefore.appId === 'firefox' && pendingBefore.act === 'mute' ? pendingBefore.label : '';
      var result = msg.result || (msg.ok ? 'DONE' : 'AUDIO_HELPER_FAILED');
      var unmuteDir = result === 'UNMUTED' || (result !== 'MUTED' && (msg.muted === false || firefoxPending === 'UNMUTE FIREFOX'));
      state.controlLast = {
        action: (unmuteDir ? 'UNMUTE' : 'MUTE') + ' · FIREFOX',
        act: 'mute',
        result: firefoxResultText(result, !!msg.ok),
        appId: 'firefox',
        ok: !!msg.ok
      };
    } else {
      state.controlLast = {
        action: msg.label || state.controlLast.action,
        act: msg.act || state.controlLast.act,
        result: msg.result || (msg.ok ? 'DONE' : 'FAILED'),
        appId: msg.appId || state.controlLast.appId,
        ok: !!msg.ok
      };
    }
    if (state.tab === 'control') renderWorkspace();
    updateChrome();
  }

  function handleBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') applyBridgeState(msg);
    else if (msg.type === 'meter') {
      if (state.bridge && state.obsConnected && typeof msg.level === 'number') {
        state.meterLevel = clamp(msg.level, 0, 1);
        updateVoiceMeters();
      }
    } else if (msg.type === 'phoneFrame') {
      state.phoneFrameSeq = Number(msg.seq) || 0;
      state.phoneFrameReady = true;
      state.phoneFrameW = Number(msg.width) || 0;
      state.phoneFrameH = Number(msg.height) || 0;
      updateMonitorDom();
    } else if (msg.type === 'controlState') {
      applyControlState(msg);
    } else if (msg.type === 'controlResult') {
      applyControlResult(msg);
    } else if (msg.type === 'mediaState') {
      applyMediaState(msg);
    } else if (msg.type === 'mediaResult') {
      applyMediaResult(msg);
    } else if (msg.type === 'mediaSources') {
      applyMediaSources(msg);
    } else if (msg.type === 'mediaSourceResult') {
      applyMediaSourceResult(msg);
    } else if (msg.type === 'mediaSourceSelectResult') {
      applyMediaSourceSelectResult(msg);
    } else if (msg.type === 'mediaSourceVolumeResult') {
      applyMediaSourceVolumeResult(msg);
    } else if (msg.type === 'notice') {
      showBridgeNotice(msg.message);
    }
  }

  /* ——— icons ——— */

  function iconSvg(id) {
    if (id === 'rec') return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="11" r="2.3" fill="currentColor" stroke="none"></circle></svg>';
    if (id === 'light') return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"></path></svg>';
    if (id === 'audio') return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"></path></svg>';
    if (id === 'media') return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"></path></svg>';
    if (id === 'control') return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"></rect><path d="M7 10h2M11 10h2M15 10h2M7 14h10"></path></svg>';
    return '<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"></path><circle cx="8" cy="6" r="2.1" fill="currentColor" stroke="none"></circle><circle cx="16" cy="12" r="2.1" fill="currentColor" stroke="none"></circle><circle cx="10" cy="18" r="2.1" fill="currentColor" stroke="none"></circle></svg>';
  }

  function gearSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
  }

  /* ——— top rail, gear and footer ——— */

  function topbarHtml() {
    return '<header class="topbar">' +
      '<div class="tb-left">' +
        '<span class="tb-status"><i class="tiny-led" data-link-led aria-hidden="true"></i>LINK</span>' +
        '<span class="tb-status"><i class="tiny-led" data-tally-led aria-hidden="true"></i>TALLY</span>' +
        '<span class="prep-chip" data-chip>LOCAL DEMO</span>' +
      '</div>' +
      '<div class="tb-brand"><b>A-DECK</b><span>STUDIO</span></div>' +
      '<div class="tb-right"><span class="tb-tally-label">TALLY</span><time class="tb-tally" data-tally-time datetime="PT0S">00:00:00</time></div>' +
      '<div class="gear-slot" data-gear-slot>' +
        '<button class="gear-btn" type="button" data-gear-btn aria-label="Open surface settings" aria-expanded="false" aria-controls="themePop">' + gearSvg() + '</button>' +
        '<div class="theme-pop" id="themePop" data-gear-pop role="dialog" aria-label="Surface settings" hidden>' +
          '<div class="theme-pop-head"><span class="theme-pop-title">SETTINGS</span><span class="theme-pop-sub">SURFACE THEME</span></div>' +
          '<div class="theme-choice">' +
            '<button class="theme-option" type="button" data-theme-choice="dark" aria-pressed="true"><i class="theme-swatch dark" aria-hidden="true"></i>VOID DARK</button>' +
            '<button class="theme-option" type="button" data-theme-choice="light" aria-pressed="false"><i class="theme-swatch light" aria-hidden="true"></i>STEEL LIGHT</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</header>';
  }

  function footerHtml() {
    return '<footer class="footbar"><span data-foot-left>DESIGN PREP · LOCAL DEMO</span><span class="foot-credit">by <b>Project Ashua</b> <i>|</i> <b>A_Viscode</b></span><span data-foot-right>MULTI-TAB · WIDGET LAYOUT</span></footer>';
  }

  function buildNavHtml() {
    var out = '';
    for (var i = 0; i < TABS.length; i++) {
      var t = TABS[i];
      out += '<button class="mode-btn" type="button" data-tab="' + t.id + '" aria-label="' + esc(t.dir) + ' tab">' +
        '<span class="m-led" aria-hidden="true"></span>' +
        '<span class="m-index">0' + (i + 1) + '</span>' +
        iconSvg(t.icon) +
        '<span class="m-label">' + t.label + '</span>' +
      '</button>';
    }
    return out;
  }

  function cMonitorHtml() {
    return '<aside class="monitor-rail" aria-label="Persistent live monitor">' +
      '<header class="monitor-head"><span class="w-code">CAM</span><span class="w-title">LIVE MONITOR</span><span class="w-led live"></span></header>' +
      '<div class="monitor-well" aria-label="Phone camera mirror">' +
        '<div class="monitor-stack">' +
          '<span class="monitor-tag">MIRROR SLOT</span>' +
          '<div class="monitor-phone"><span class="monitor-lens"></span><span class="monitor-focus"></span></div>' +
          '<span class="monitor-title">CAMERA MIRROR</span>' +
          '<span class="monitor-sub">LIVE FRAME HERE<br>TOUCH-THROUGH</span>' +
        '</div>' +
      '</div>' +
      '<div class="monitor-foot">' +
        '<div class="monitor-meta"><span>VOICE GAIN</span><strong data-c-gain>0.0 dB</strong><small>MIC/AUX 2</small></div>' +
        '<div class="monitor-meta"><span>SCENE</span><strong data-c-scene>S1</strong><small>PROGRAM</small></div>' +
        '<div class="monitor-meta"><span>TALLY</span><strong data-c-tally>00:00:00</strong><small data-c-tally-state>STANDBY</small></div>' +
        '<div class="monitor-meta"><span>TAKE</span><strong>04</strong><small>LOCAL DEMO</small></div>' +
      '</div>' +
    '</aside>';
  }

  function shellHtml(layout) {
    if (layout === 'a') {
      return topbarHtml() +
        '<div class="shell-a"><nav class="mode-rail" aria-label="Deck tabs">' + buildNavHtml() + '</nav><section class="workspace" data-workspace aria-live="polite"></section></div>' +
        footerHtml();
    }
    if (layout === 'b') {
      return topbarHtml() +
        '<nav class="mode-tabs" aria-label="Deck tabs">' + buildNavHtml() + '</nav><section class="workspace faceplate" data-workspace aria-live="polite"></section>' +
        footerHtml();
    }
    if (layout === 'c') {
      return topbarHtml() +
        '<div class="shell-c">' + cMonitorHtml() +
          '<div class="work-zone"><div class="work-head"><nav class="work-tabs" aria-label="Deck tabs">' + buildNavHtml() + '</nav></div><section class="workspace" data-workspace aria-live="polite"></section></div>' +
        '</div>' +
        footerHtml();
    }
    return topbarHtml() +
      '<section class="workspace tiles" data-workspace aria-live="polite"></section>' +
      '<nav class="mode-dock" aria-label="Deck tabs">' + buildNavHtml() + '</nav>' +
      footerHtml();
  }

  function applyTheme(theme, rerender) {
    theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    state.theme = theme;
    try { localStorage.setItem('ashuaDeckTheme', theme); } catch (e) {}
    var meta = document.getElementById('themeColor');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#DCDCDC' : '#101010');
    var opts = document.querySelectorAll('.theme-option');
    var i;
    for (i = 0; i < opts.length; i++) {
      opts[i].setAttribute('aria-pressed', opts[i].getAttribute('data-theme-choice') === theme ? 'true' : 'false');
    }
    if (rerender && workspace) {
      renderWorkspace();
    }
  }

  function wireGear() {
    var slot = root.querySelector('[data-gear-slot]');
    if (!slot) return;
    var btn = slot.querySelector('[data-gear-btn]');
    var pop = slot.querySelector('[data-gear-pop]');
    function setOpen(open) {
      pop.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Close surface settings' : 'Open surface settings');
    }
    btn.addEventListener('click', function (e) {
      if (e.stopPropagation) e.stopPropagation();
      setOpen(pop.hidden);
    });
    pop.addEventListener('click', function (e) {
      if (e.stopPropagation) e.stopPropagation();
    });
    var opts = slot.querySelectorAll('.theme-option');
    for (var i = 0; i < opts.length; i++) {
      opts[i].addEventListener('click', function () {
        applyTheme(this.getAttribute('data-theme-choice'), true);
      });
    }
    document.addEventListener('click', function () {
      if (!pop.hidden) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !pop.hidden) {
        setOpen(false);
        btn.focus();
      }
    });
  }

  /* ——— dynamic value helpers ——— */

  var iconLed = {};
  function ledClass(id) {
    if (id === 'recordKey') return state.recording ? 'on' : '';
    if (id === 'master') return state.lightsOn ? 'on' : '';
    if (id === 'voice') return state.micMuted ? '' : 'live';
    if (id === 'monitor') return '';
    if (id === 'linkMap') return 'live';
    return '';
  }

  function voiceStateHtml() {
    return '<div class="voice-top"><span class="voice-value" data-voice-value>' + formatGain(state.gainDb) + '</span><span class="voice-tag">MIC/AUX 2</span></div>' +
      '<div class="voice-meter" data-voice-meter>' + barsHtml(24) + '</div>' +
      '<div class="voice-foot"><span>LIVE INPUT LEVEL</span><span data-voice-state>' + (state.micMuted ? 'MIC MUTED' : 'MIC LIVE') + '</span></div>';
  }

  function barsHtml(count) {
    var s = '';
    for (var i = 0; i < count; i++) s += '<i></i>';
    return s;
  }

  function dialSvgHtml(key) {
    var cfg = DIALS[key];
    var val = getVal(key);
    var angle = ((val - cfg.min) / (cfg.max - cfg.min)) * 270 - 135;
    var minor = '';
    var major = '';
    for (var d = -135; d <= 135; d += 15) {
      var a = d * Math.PI / 180;
      var r1 = 78;
      var r2 = (d % 45 === 0) ? 88 : 84;
      var line = 'M' + (Math.sin(a) * r1).toFixed(2) + ',' + (-Math.cos(a) * r1).toFixed(2) + 'L' + (Math.sin(a) * r2).toFixed(2) + ',' + (-Math.cos(a) * r2).toFixed(2);
      if (d % 45 === 0) major += line; else minor += line;
    }
    var knurl = '';
    for (var i = 0; i < 32; i++) {
      var ka = i * 11.25 * Math.PI / 180;
      var rk1 = 58;
      var rk2 = 66;
      knurl += 'M' + (Math.sin(ka) * rk1).toFixed(2) + ',' + (-Math.cos(ka) * rk1).toFixed(2) + 'L' + (Math.sin(ka) * rk2).toFixed(2) + ',' + (-Math.cos(ka) * rk2).toFixed(2);
    }
    return '<svg class="dial-svg" viewBox="-100 -100 200 200" aria-hidden="true">' +
      '<circle class="dial-gauge" r="93"></circle>' +
      '<path class="dial-tick-minor" d="' + minor + '"></path>' +
      '<path class="dial-tick-major" d="' + major + '"></path>' +
      '<circle class="dial-skirt" r="68"></circle>' +
      '<path class="dial-knurl" d="' + knurl + '"></path>' +
      '<circle class="dial-cap" r="50"></circle>' +
      '<circle class="dial-inner" r="41"></circle>' +
      '<g class="dial-pointer" data-dial-pointer="' + key + '" transform="rotate(' + angle.toFixed(2) + ')"><line x1="0" y1="-8" x2="0" y2="-42" stroke-linecap="round"></line></g>' +
      '<circle class="dial-dimple" r="5.5"></circle>' +
    '</svg>';
  }

  function updateDial(key) {
    var cfg = DIALS[key];
    var val = getVal(key);
    var angle = ((val - cfg.min) / (cfg.max - cfg.min)) * 270 - 135;
    var ptrs = document.querySelectorAll('[data-dial-pointer="' + key + '"]');
    var i;
    for (i = 0; i < ptrs.length; i++) ptrs[i].setAttribute('transform', 'rotate(' + angle.toFixed(2) + ')');
    var reads = document.querySelectorAll('[data-dial-readout="' + key + '"]');
    for (i = 0; i < reads.length; i++) reads[i].textContent = cfg.format(val);
    var hits = document.querySelectorAll('[data-dial="' + key + '"]');
    for (i = 0; i < hits.length; i++) {
      hits[i].setAttribute('aria-valuenow', String(val));
      hits[i].setAttribute('aria-valuetext', cfg.format(val));
    }
    if (key === 'gainDb') updateVoiceMeters();
  }

  function updateFader(key) {
    var val = getVal(key);
    var fills = document.querySelectorAll('[data-fader-fill="' + key + '"]');
    var handles = document.querySelectorAll('[data-fader-handle="' + key + '"]');
    var reads = document.querySelectorAll('[data-fader-value="' + key + '"]');
    var i;
    for (i = 0; i < fills.length; i++) fills[i].style.height = val + '%';
    for (i = 0; i < handles.length; i++) handles[i].style.bottom = val + '%';
    for (i = 0; i < reads.length; i++) reads[i].textContent = Math.round(val) + '%';
    var hits = document.querySelectorAll('[data-fader="' + key + '"]');
    for (i = 0; i < hits.length; i++) {
      hits[i].setAttribute('aria-valuenow', String(Math.round(val)));
      hits[i].setAttribute('aria-valuetext', Math.round(val) + ' percent');
    }
  }

  function updateSlider(key) {
    var val = getVal(key);
    var mediaKey = key === 'playbackLevel' && state.bridge;
    var sourceKey = key.indexOf('mediaVolumes.') === 0;
    var unknown = (mediaKey && state.mediaVolume === null) || (sourceKey && (val === null || typeof val !== 'number'));
    var pos = unknown ? 0 : (mediaKey || sourceKey ? val : val);
    var label = sourceKey
      ? (unknown ? '—' : Math.round(val) + '%')
      : (mediaKey ? (unknown ? '—' : Math.round(state.mediaVolume) + '%') : Math.round(val) + '%');
    var sliders = document.querySelectorAll('[data-hslider="' + key + '"]');
    var i;
    for (i = 0; i < sliders.length; i++) {
      var s = sliders[i];
      var f = s.querySelector('.hslider-fill');
      var h = s.querySelector('.hslider-handle');
      if (f) f.style.width = pos + '%';
      if (h) h.style.left = pos + '%';
      s.setAttribute('aria-valuenow', String(Math.round(pos)));
      s.setAttribute('aria-valuetext', mediaKey || sourceKey ? label : Math.round(val) + ' percent');
    }
    var reads = document.querySelectorAll('[data-slider-readout="' + key + '"]');
    for (i = 0; i < reads.length; i++) reads[i].textContent = label;
    var vals = document.querySelectorAll('[data-slider-value="' + key + '"]');
    for (i = 0; i < vals.length; i++) vals[i].textContent = label;
    if (key.indexOf('mix.') === 0) {
      var mk = key.split('.')[1];
      var rows = document.querySelectorAll('[data-mix-row="' + mk + '"]');
      for (i = 0; i < rows.length; i++) {
        var bars = rows[i].querySelectorAll('.mix-bars i');
        var lit = Math.round(val / 100 * bars.length);
        for (var j = 0; j < bars.length; j++) bars[j].classList.toggle('on', j < lit);
      }
    }
  }

  function updateVoiceMeters() {
    var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var level;
    if (state.bridge) {
      level = state.obsConnected && !state.micMuted ? clamp(state.meterLevel, 0, 1) : 0;
    } else {
      var t = Date.now() / 1000;
      level = reduce ? 0.58 : (0.50 + 0.17 * Math.sin(t * 1.9) + 0.09 * Math.sin(t * 4.7 + 0.8) + 0.05 * Math.sin(t * 9.1 + 2.1));
      level = clamp(level + state.gainDb / 60, 0.06, 0.96);
      if (state.micMuted) level = 0;
    }
    var meters = document.querySelectorAll('[data-voice-meter]');
    for (var m = 0; m < meters.length; m++) {
      var bars = meters[m].querySelectorAll('i');
      var lit = Math.round(level * bars.length);
      for (var i = 0; i < bars.length; i++) bars[i].classList.toggle('on', i < lit);
    }
    var vals = document.querySelectorAll('[data-voice-value]');
    for (var v = 0; v < vals.length; v++) vals[v].textContent = formatGain(state.gainDb);
    var sts = document.querySelectorAll('[data-voice-state]');
    for (var s = 0; s < sts.length; s++) sts[s].textContent = state.micMuted ? 'MIC MUTED' : 'MIC LIVE';
  }

  function updateProgressDom() {
    var cue = CUES[state.cueIndex];
    var total = durSeconds(cue.dur);
    var fills = document.querySelectorAll('[data-progress-fill]');
    var i;
    for (i = 0; i < fills.length; i++) fills[i].style.width = (state.progress * 100).toFixed(1) + '%';
    var texts = document.querySelectorAll('[data-progress-text]');
    for (i = 0; i < texts.length; i++) texts[i].textContent = formatTime(state.progress * total);
    var states = document.querySelectorAll('[data-now-state]');
    for (i = 0; i < states.length; i++) states[i].textContent = state.playing ? 'PLAYING' : 'PAUSED';
  }

  function updateChrome() {
    var def = currentTabDef();
    var tallyLed = document.querySelectorAll('[data-tally-led]');
    var i;
    for (i = 0; i < tallyLed.length; i++) tallyLed[i].classList.toggle('is-on', state.recording);
    var linkLeds = document.querySelectorAll('[data-link-led]');
    for (i = 0; i < linkLeds.length; i++) linkLeds[i].classList.toggle('is-on', state.wsOpen);
    var time = state.recording ? formatClock(Date.now() - state.recStart) : '00:00:00';
    var tally = document.querySelectorAll('[data-tally-time]');
    for (i = 0; i < tally.length; i++) tally[i].textContent = time;
    var chip = document.querySelector('[data-chip]');
    var left = document.querySelector('[data-foot-left]');
    var right = document.querySelector('[data-foot-right]');
    if (state.bridge) {
      if (chip) {
        chip.className = 'prep-chip' + (state.wsOpen && state.obsConnected ? ' is-live' : (state.wsOpen ? '' : ' is-offline'));
        chip.textContent = state.wsOpen ? (state.obsConnected ? 'BRIDGE LIVE' : 'OBS OFFLINE') : (state.wsEverOpen ? 'BRIDGE OFFLINE' : 'CONNECTING');
      }
      if (left) {
        if (state.bridgeNotice) {
          left.textContent = state.bridgeNotice;
        } else if (!state.wsOpen) {
          left.textContent = 'OFFLINE - RECONNECTING TO LOCAL BRIDGE';
        } else if (state.tab === 'rec') {
          var sceneLabel = state.scene >= 0 ? (state.sceneNames[state.scene] || ('S' + (state.scene + 1))) : 'NO SCENE';
          left.textContent = 'OBS ' + (state.obsConnected ? 'LINKED · ' + sceneLabel : 'OFFLINE') + ' · PHONE ' + (state.phoneConnected ? 'LIVE' : 'OFFLINE');
        } else if (state.tab === 'control') {
          left.textContent = state.controlReady ? 'CONTROL BRIDGE · 8 APPS · OPEN/FOCUS · SHOW/HIDE · QUIT WIRED' : 'CONTROL BRIDGE · ' + (state.controlError || 'SYNCING');
        } else if (state.tab === 'media') {
          left.textContent = 'MEDIA · LIVE SOURCES · MASTER VOLUME';
        } else {
          left.textContent = def.label + ' · LOCAL DEMO ONLY · NOT WIRED YET';
        }
      }
      if (right) right.textContent = (state.tab === 'control' ? 'TOP DECK · CONTROL' : 'TOP DECK · LIVE') + ' · ' + BUILD_LABEL;
    } else {
      if (chip) {
        chip.className = 'prep-chip';
        chip.textContent = 'LOCAL DEMO';
      }
      if (left) left.textContent = 'TOP DECK · ' + def.label + ' · LOCAL DEMO';
      if (right) right.textContent = 'LAYOUT 02 · TOP DECK · ' + BUILD_LABEL;
    }
    var cg = document.querySelector('[data-c-gain]');
    if (cg) cg.textContent = formatGain(state.gainDb);
    var cs = document.querySelector('[data-c-scene]');
    if (cs) cs.textContent = 'S' + (state.scene + 1);
    var ct = document.querySelector('[data-c-tally]');
    if (ct) ct.textContent = time;
    var cts = document.querySelector('[data-c-tally-state]');
    if (cts) cts.textContent = state.recording ? 'RECORDING' : 'STANDBY';
  }

  /* ——— drag helpers ——— */

  function eventPoint(e) {
    if (e.touches && e.touches.length) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    if (e.changedTouches && e.changedTouches.length) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    return { x: e.clientX, y: e.clientY };
  }

  function addDragListeners(move, end) {
    function tm(e) { if (e.preventDefault) e.preventDefault(); move(e); }
    function te() { cleanup(); end(); }
    function cleanup() {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('touchmove', tm);
      window.removeEventListener('mouseup', te);
      window.removeEventListener('touchend', te);
      window.removeEventListener('touchcancel', te);
    }
    window.addEventListener('mousemove', move);
    window.addEventListener('touchmove', tm, { passive: false });
    window.addEventListener('mouseup', te);
    window.addEventListener('touchend', te);
    window.addEventListener('touchcancel', te);
  }

  function wireDialButton(btn, key) {
    var cfg = DIALS[key];
    function start(e) {
      if (e.type === 'mousedown' && e.button !== 0) return;
      if (e.preventDefault) e.preventDefault();
      var startY = eventPoint(e).y;
      var startVal = getVal(key);
      var pxRange = 150;
      state.dragKey = key;
      function move(ev) {
        var dy = startY - eventPoint(ev).y;
        var raw = startVal + dy / pxRange * (cfg.max - cfg.min);
        var val = Math.round(raw / cfg.step) * cfg.step;
        setVal(key, clamp(val, cfg.min, cfg.max));
        updateDial(key);
        updateChrome();
        if (key === 'gainDb') scheduleGainSend();
      }
      function end() {
        state.dragKey = null;
        if (key === 'gainDb') scheduleGainSend();
        state.pendingRender = false;
        renderWorkspace();
      }
      addDragListeners(move, end);
    }
    btn.addEventListener('mousedown', start);
    btn.addEventListener('touchstart', start, { passive: false });
    btn.addEventListener('keydown', function (e) {
      var cur = getVal(key);
      var next = cur;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = cur + cfg.step;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = cur - cfg.step;
      else if (e.key === 'Home') next = cfg.min;
      else if (e.key === 'End') next = cfg.max;
      else return;
      e.preventDefault();
      setVal(key, clamp(Math.round(next / cfg.step) * cfg.step, cfg.min, cfg.max));
      updateDial(key);
      updateChrome();
      if (key === 'gainDb') scheduleGainSend();
    });
  }

  function wireFaderButton(btn, key) {
    function start(e) {
      if (e.type === 'mousedown' && e.button !== 0) return;
      if (e.preventDefault) e.preventDefault();
      var rect = btn.getBoundingClientRect();
      var startY = eventPoint(e).y;
      var startVal = getVal(key);
      var h = Math.max(20, rect.height);
      function move(ev) {
        var dy = startY - eventPoint(ev).y;
        var val = Math.round(clamp(startVal + dy / h * 100, 0, 100));
        setVal(key, val);
        updateFader(key);
        var col = btn.parentNode;
        if (col) col.classList.toggle('is-off', val === 0 || !state.lightsOn);
      }
      function end() { renderWorkspace(); }
      addDragListeners(move, end);
    }
    btn.addEventListener('mousedown', start);
    btn.addEventListener('touchstart', start, { passive: false });
    btn.addEventListener('keydown', function (e) {
      var cur = getVal(key);
      var next = cur;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = cur + 1;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = cur - 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 100;
      else return;
      e.preventDefault();
      setVal(key, clamp(Math.round(next), 0, 100));
      updateFader(key);
    });
  }

  function wireHslider(el, key, cfg) {
    var isSourceVol = key.indexOf('mediaVolumes.') === 0;
    var sourceApp = isSourceVol ? key.split('.')[1] : '';
    function sendFor(key) {
      if (isSourceVol) scheduleSourceVolumeSend(sourceApp);
      else if (key === 'playbackLevel' && state.bridge) scheduleMediaVolumeSend();
    }
    function start(e) {
      if (e.type === 'mousedown' && e.button !== 0) return;
      if (e.preventDefault) e.preventDefault();
      var track = el.querySelector('.hslider-track') || el;
      var rect = track.getBoundingClientRect();
      var startX = eventPoint(e).x;
      var startVal = getVal(key);
      if (startVal === null || typeof startVal !== 'number') startVal = 0;
      state.dragKey = key;
      state.pendingRender = false;
      function move(ev) {
        var dx = eventPoint(ev).x - startX;
        var val = Math.round(clamp(startVal + dx / Math.max(20, rect.width) * (cfg.max - cfg.min), cfg.min, cfg.max));
        setVal(key, val);
        updateSlider(key);
        if (isSourceVol) state.sourceVolHold[sourceApp] = val;
        sendFor(key);
      }
      function end() {
        state.dragKey = null;
        state.pendingRender = false;
        sendFor(key);
        renderWorkspace();
      }
      addDragListeners(move, end);
    }
    el.addEventListener('mousedown', start);
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('keydown', function (e) {
      var cur = getVal(key);
      if (cur === null || typeof cur !== 'number') cur = 0;
      var next = cur;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = cur + cfg.step;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = cur - cfg.step;
      else if (e.key === 'Home') next = cfg.min;
      else if (e.key === 'End') next = cfg.max;
      else return;
      e.preventDefault();
      var nextVal = clamp(Math.round(next), cfg.min, cfg.max);
      setVal(key, nextVal);
      updateSlider(key);
      if (isSourceVol) state.sourceVolHold[sourceApp] = nextVal;
      sendFor(key);
    });
  }

  /* ——— widget builders ——— */

  function widgetShell(spec, meta) {
    var w = document.createElement('article');
    w.className = 'widget widget-' + meta.type + (spec.variant ? ' variant-' + spec.variant : '');
    w.setAttribute('data-widget', spec.id);
    if (spec.c) w.style.gridColumn = spec.c[0] + ' / ' + spec.c[1];
    if (spec.r) w.style.gridRow = spec.r[0] + ' / ' + spec.r[1];
    var led = ledClass(spec.id);
    w.innerHTML = '<header class="w-head"><span class="w-code">' + esc(meta.code) + '</span><span class="w-title">' + esc(meta.title) + '</span><span class="w-led ' + led + '"></span></header><div class="w-body"></div>';
    return w;
  }

  function buildMonitor(w) {
    w.querySelector('.w-body').innerHTML =
      '<div class="monitor-slot' + (state.bridge ? ' is-live' : '') + '" data-monitor-slot>' +
        '<img class="monitor-img" data-monitor-img alt="" draggable="false">' +
        '<div class="monitor-stack">' +
          '<span class="monitor-tag">MIRROR SLOT</span>' +
          '<div class="monitor-phone"><span class="monitor-lens"></span><span class="monitor-focus"></span></div>' +
          '<span class="monitor-title">CAMERA MIRROR</span>' +
          '<span class="monitor-sub" data-monitor-sub>LIVE FRAME HERE<br>TOUCH-THROUGH</span>' +
        '</div>' +
      '</div>';
    var slot = w.querySelector('[data-monitor-slot]');
    slot.addEventListener('touchstart', function (e) { startMonitorTouch(e, slot); }, { passive: false });
    slot.addEventListener('touchmove', function (e) { moveMonitorTouch(e, slot); }, { passive: false });
    slot.addEventListener('touchend', function (e) { endMonitorTouch(e, slot); });
    slot.addEventListener('touchcancel', function (e) { endMonitorTouch(e, slot); });
    slot.addEventListener('mousedown', function (e) { startMonitorTouch(e, slot); });
    updateMonitorDom();
  }

  function updateMonitorDom() {
    var slots = document.querySelectorAll('[data-monitor-slot]');
    if (!slots.length) return;
    var has = state.bridge && state.phoneConnected && state.phoneFrameReady && state.phoneFrameSeq > 0;
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      slot.classList.toggle('is-live', state.bridge);
      slot.classList.toggle('has-frame', has);
      var img = slot.querySelector('[data-monitor-img]');
      if (has) {
        var url = '/phone/frame.jpg?seq=' + encodeURIComponent(String(state.phoneFrameSeq));
        if (img && img.getAttribute('src') !== url) img.src = url;
      } else if (img) {
        img.removeAttribute('src');
      }
      var sub = slot.querySelector('[data-monitor-sub]');
      if (sub && state.bridge) {
        if (state.phoneConnected) sub.innerHTML = 'CONNECTING TO PHONE…';
        else sub.innerHTML = 'WAITING FOR PHONE<br>WIRELESS DEBUGGING';
      }
    }
  }

  function monitorPoint(event, slot) {
    var p = eventPoint(event);
    var rect = slot.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var x = (p.x - rect.left) / rect.width;
    var y = (p.y - rect.top) / rect.height;
    var fw = state.phoneFrameW || 0;
    var fh = state.phoneFrameH || 0;
    if (fw > 0 && fh > 0) {
      var aspect = fw / fh;
      var boxAspect = rect.width / rect.height;
      if (aspect < boxAspect) {
        var cw = rect.height * aspect;
        x = (p.x - rect.left - (rect.width - cw) / 2) / cw;
      } else if (aspect > boxAspect) {
        var ch = rect.width / aspect;
        y = (p.y - rect.top - (rect.height - ch) / 2) / ch;
      }
    }
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x: x, y: y };
  }

  function startMonitorTouch(event, slot) {
    if (!state.bridge || !state.wsOpen || !state.phoneFrameReady) return;
    if (event.type === 'mousedown' && event.button !== 0) return;
    if (event.preventDefault) event.preventDefault();
    var p = monitorPoint(event, slot);
    if (!p) return;
    monitorTouch = { sx: p.x, sy: p.y, lx: p.x, ly: p.y, start: Date.now(), moved: false };
    if (event.type === 'mousedown') {
      function onMove(ev) { moveMonitorTouch(ev, slot); }
      function onUp(ev) {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        endMonitorTouch(ev, slot);
      }
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
  }

  function moveMonitorTouch(event, slot) {
    if (!monitorTouch) return;
    if (event.preventDefault) event.preventDefault();
    var p = monitorPoint(event, slot);
    if (!p) return;
    monitorTouch.lx = p.x;
    monitorTouch.ly = p.y;
    var dx = p.x - monitorTouch.sx;
    var dy = p.y - monitorTouch.sy;
    if (dx * dx + dy * dy > 0.0004) monitorTouch.moved = true;
  }

  function endMonitorTouch(event, slot) {
    if (!monitorTouch) return;
    if (event && event.type !== 'touchcancel') {
      var p = monitorPoint(event, slot);
      if (p) { monitorTouch.lx = p.x; monitorTouch.ly = p.y; }
    }
    var t = monitorTouch;
    monitorTouch = null;
    if (!state.bridge || !state.wsOpen) return;
    if (event && event.type === 'touchcancel') return;
    if (t.moved) {
      var duration = clamp(Date.now() - t.start, 100, 900);
      sendBridge({ type: 'phoneSwipe', x1: t.sx, y1: t.sy, x2: t.lx, y2: t.ly, duration: duration });
    } else {
      sendBridge({ type: 'phoneTap', x: t.lx, y: t.ly });
    }
  }

  function buildVoice(w) {
    w.querySelector('.w-body').innerHTML = voiceStateHtml();
  }

  function buildDial(w, meta) {
    var key = meta.key;
    var cfg = DIALS[key];
    var val = getVal(key);
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<div class="dial-stage"><button class="dial-hit" type="button" role="slider" data-dial="' + key + '" aria-label="' + esc(meta.title) + '" aria-valuemin="' + cfg.min + '" aria-valuemax="' + cfg.max + '" aria-valuenow="' + val + '" aria-valuetext="' + esc(cfg.format(val)) + '">' + dialSvgHtml(key) + '</button></div>' +
      '<div class="dial-readout" data-dial-readout="' + key + '">' + esc(cfg.format(val)) + '</div>' +
      '<div class="dial-caption">' + (key === 'tempK' ? 'KELVIN · WARM / DAYLIGHT' : 'K1 · -12 TO +12 dB') + '</div>';
    wireDialButton(b.querySelector('[data-dial]'), key);
  }

  function buildChannels(w, meta) {
    var b = w.querySelector('.w-body');
    var html = '<div class="fader-row">';
    for (var i = 0; i < meta.items.length; i++) {
      var it = meta.items[i];
      var val = getVal(it.key);
      var off = (!state.lightsOn || val === 0) ? ' is-off' : '';
      html += '<div class="fader-col' + off + '">' +
        '<div class="fader-label">' + esc(it.label) + '</div>' +
        '<div class="fader-value" data-fader-value="' + it.key + '">' + Math.round(val) + '%</div>' +
        '<button class="fader-track" type="button" role="slider" data-fader="' + it.key + '" aria-label="' + esc(it.label) + ' intensity" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(val) + '">' +
          '<span class="fader-fill" data-fader-fill="' + it.key + '" style="height:' + val + '%"></span>' +
          '<span class="fader-handle" data-fader-handle="' + it.key + '" style="bottom:' + val + '%"></span>' +
        '</button>' +
      '</div>';
    }
    html += '</div>';
    html += '<div class="fader-baseline" aria-hidden="true"></div>';
    b.innerHTML = html;
    var tracks = b.querySelectorAll('[data-fader]');
    for (i = 0; i < tracks.length; i++) wireFaderButton(tracks[i], tracks[i].getAttribute('data-fader'));
  }

  function buildKeys(w, meta) {
    var b = w.querySelector('.w-body');
    var html = '<div class="key-grid cols-' + (meta.cols || 2) + '">';
    for (var i = 0; i < meta.options.length; i++) {
      var opt = meta.options[i];
      var active = String(getVal(meta.stateKey)) === String(opt.value);
      html += '<button class="key-tile' + (active ? ' is-active' : '') + '" type="button" data-key-option="' + meta.stateKey + '" data-value="' + esc(opt.value) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(opt.label) + '</button>';
    }
    html += '</div>';
    b.innerHTML = html;
    var btns = b.querySelectorAll('[data-key-option]');
    for (i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () {
        var key = this.getAttribute('data-key-option');
        var raw = this.getAttribute('data-value');
        if (key === 'scene') {
          if (state.bridge) {
            if (state.wsOpen && state.obsConnected) sendBridge({ type: 'scene', index: Number(raw) });
            return;
          }
          state.scene = Number(raw);
        } else if (key === 'mood') {
          state.mood = raw;
          var p = MOODS[raw];
          if (p) {
            state.tempK = p.tempK;
            state.channels.key = p.key;
            state.channels.fill = p.fill;
            state.channels.rim = p.rim;
            state.channels.practical = p.practical;
            state.lightsOn = raw !== 'off';
          }
        } else {
          setVal(key, raw);
        }
        renderWorkspace();
      });
    }
  }

  function buildSwitchPair(w, meta) {
    var b = w.querySelector('.w-body');
    var html = '<div class="switch-pair">';
    for (var i = 0; i < meta.items.length; i++) {
      var it = meta.items[i];
      var on = !!state[it.key];
      html += '<button class="switch-item" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" data-switch-key="' + it.key + '">' +
        '<span class="toggle-pill' + (on ? ' is-on' : '') + '"><span class="toggle-knob"></span></span>' +
        '<span class="sw-text"><span class="toggle-label">' + esc(it.label) + '</span><span class="toggle-state">' + (on ? esc(it.onText) : esc(it.offText)) + '</span></span>' +
        '<span class="toggle-led' + (on ? ' is-on' : '') + '"></span>' +
      '</button>';
    }
    html += '</div>';
    b.innerHTML = html;
    var btns = b.querySelectorAll('[data-switch-key]');
    for (i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () {
        var k = this.getAttribute('data-switch-key');
        if (state.bridge && (k === 'micMuted' || k === 'camOn')) {
          if (!state.wsOpen || !state.obsConnected) {
            showBridgeNotice('OBS offline - command not sent');
            return;
          }
          if (k === 'micMuted') sendBridge({ type: 'micMute', value: !state.micMuted });
          else if (state.camAvailable !== false) sendBridge({ type: 'camera', value: !state.camOn });
          return;
        }
        state[k] = !state[k];
        renderWorkspace();
      });
    }
  }

  function buildToggle(w, meta) {
    var b = w.querySelector('.w-body');
    var on = !!state[meta.key];
    b.innerHTML =
      '<button class="toggle-main" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" data-toggle-key="' + meta.key + '">' +
        '<span class="toggle-pill' + (on ? ' is-on' : '') + '"><span class="toggle-knob"></span></span>' +
        '<span class="toggle-label">' + esc(meta.label) + '</span>' +
        '<span class="toggle-state">' + (on ? esc(meta.onText) : esc(meta.offText)) + '</span>' +
        '<span class="toggle-led' + (on ? ' is-on' : '') + '"></span>' +
      '</button>';
    b.querySelector('[data-toggle-key]').addEventListener('click', function () {
      state[meta.key] = !state[meta.key];
      renderWorkspace();
    });
  }

  function recordSvgHtml() {
    return '<svg class="rec-svg" viewBox="-88 -88 176 176" aria-hidden="true">' +
      '<circle class="rec-bezel" r="88"></circle>' +
      '<circle class="rec-ring" r="76"></circle>' +
      '<circle class="rec-face" r="64"></circle>' +
      '<circle class="rec-inner" r="54"></circle>' +
      '<rect class="rec-glyph" x="-13" y="-13" width="26" height="26" rx="3"></rect>' +
    '</svg>';
  }

  function buildRecord(w) {
    if (state.recording) w.classList.add('is-recording');
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<button class="rec-hit" type="button" data-record-btn aria-label="Toggle record">' + recordSvgHtml() + '</button>' +
      '<div class="record-readout"><div class="record-state">' + (state.recording ? 'RECORDING' : 'STANDBY') + '</div><div class="record-time" data-record-time>' + (state.recording ? formatClock(Date.now() - state.recStart) : '00:00:00') + '</div></div>';
    w.querySelector('[data-record-btn]').addEventListener('click', function () {
      if (state.bridge) {
        if (!state.wsOpen || !state.obsConnected) {
          showBridgeNotice('OBS offline - record command not sent');
          return;
        }
        sendBridge({ type: 'record', value: !state.recording });
        return;
      }
      state.recording = !state.recording;
      state.recStart = state.recording ? Date.now() : 0;
      renderWorkspace();
      updateChrome();
    });
  }

  function buildMixer(w) {
    var items = [
      { key: 'mic', label: 'MIC/AUX 2' },
      { key: 'desktop', label: 'DESKTOP AUDIO' },
      { key: 'monitor', label: 'HOST MONITOR' }
    ];
    var b = w.querySelector('.w-body');
    var html = '<div class="mixer">';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var val = state.mix[it.key];
      var muted = !!state.mixMuted[it.key];
      var lit = Math.round(val / 100 * 12);
      html += '<div class="mix-row" data-mix-row="' + it.key + '">' +
        '<div class="mix-top"><span class="mix-name">' + esc(it.label) + '</span><span class="mix-val" data-slider-readout="mix.' + it.key + '">' + val + '%</span>' +
          '<button class="mix-mute' + (muted ? ' is-on' : '') + '" type="button" data-mix-mute="' + it.key + '" aria-pressed="' + (muted ? 'true' : 'false') + '">MUTE</button></div>' +
        '<div class="mix-bottom"><span class="mix-bars" aria-hidden="true">' + barsLit(12, lit) + '</span>' +
          '<button class="hslider" type="button" role="slider" data-hslider="mix.' + it.key + '" aria-label="' + esc(it.label) + ' level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + val + '"><span class="hslider-track"><span class="hslider-fill" style="width:' + val + '%"></span><span class="hslider-handle" style="left:' + val + '%"></span></span></button>' +
        '</div>' +
      '</div>';
    }
    html += '</div>';
    b.innerHTML = html;
    var sliders = b.querySelectorAll('[data-hslider]');
    for (i = 0; i < sliders.length; i++) wireHslider(sliders[i], sliders[i].getAttribute('data-hslider'), { min: 0, max: 100, step: 1 });
    var mutes = b.querySelectorAll('[data-mix-mute]');
    for (i = 0; i < mutes.length; i++) {
      mutes[i].addEventListener('click', function () {
        var k = this.getAttribute('data-mix-mute');
        state.mixMuted[k] = !state.mixMuted[k];
        renderWorkspace();
      });
    }
  }

  function barsLit(count, lit) {
    var s = '';
    for (var i = 0; i < count; i++) s += '<i class="' + (i < lit ? 'on' : '') + '"></i>';
    return s;
  }

  function buildSlider(w, meta) {
    var key = meta.key;
    var val = getVal(key);
    var mediaKey = key === 'playbackLevel' && state.bridge;
    var pos = mediaKey ? (state.mediaVolume === null ? 0 : val) : val;
    var label = mediaKey ? (state.mediaVolume === null ? '—' : Math.round(state.mediaVolume) + '%') : val + '%';
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<div class="slider-value" data-slider-readout="' + key + '">' + label + '</div>' +
      '<button class="hslider" type="button" role="slider" data-hslider="' + key + '" aria-label="' + esc(meta.title) + '" aria-valuemin="' + meta.min + '" aria-valuemax="' + meta.max + '" aria-valuenow="' + Math.round(pos) + '"' + (mediaKey ? ' aria-valuetext="' + esc(label) + '"' : '') + '>' +
        '<span class="hslider-track"><span class="hslider-fill" style="width:' + pos + '%"></span><span class="hslider-handle" style="left:' + pos + '%"></span></span>' +
      '</button>';
    wireHslider(b.querySelector('[data-hslider]'), key, meta);
  }

  function nowPlayingView() {
    var sel = selectedSource();
    if (!sel) return null;
    var title = sel.id === 'vlc' ? (sel.file || sel.title || 'UNTITLED') : (sel.title || 'UNTITLED');
    var sub = sel.id === 'vlc' ? 'VLC MEDIA FILE' : sel.artist;
    var status = sourceStatusText(sel.status);
    var metaParts = [];
    if (status) metaParts.push(status);
    if (sel.id === 'spotify' && sel.album) metaParts.push(sel.album);
    return {
      sel: sel,
      kicker: 'NOW PLAYING · ' + sourceLabel(sel.id),
      title: title,
      sub: sub,
      meta: metaParts.join(' · '),
      art: sel.id === 'spotify' ? (state.mediaArt.spotify || '') : ''
    };
  }

  function nowTextHtml(v) {
    return '<div class="now-title">' + esc(v.title) + '</div>' +
      (v.sub ? '<div class="now-sub">' + esc(v.sub) + '</div>' : '') +
      (v.meta ? '<div class="now-meta">' + esc(v.meta) + '</div>' : '');
  }

  function nowArtHtml(src) {
    return src
      ? '<img class="now-art" src="' + esc(src) + '" alt="">'
      : '<span class="now-art is-empty" aria-hidden="true"></span>';
  }

  function setArtDom(parent, selector, imgClass, emptyClass, src) {
    var el = parent.querySelector(selector);
    if (!el) return;
    if (src) {
      if (el.tagName === 'IMG') {
        if (el.getAttribute('src') !== src) el.setAttribute('src', src);
      } else {
        var img = document.createElement('img');
        img.className = imgClass;
        img.alt = '';
        img.src = src;
        el.parentNode.replaceChild(img, el);
      }
    } else if (el.tagName === 'IMG') {
      var span = document.createElement('span');
      span.className = emptyClass;
      span.setAttribute('aria-hidden', 'true');
      el.parentNode.replaceChild(span, el);
    }
  }

  function setPopDom(el, pop) {
    if (!el) return;
    if (pop) {
      if (el.classList.contains('is-pop')) {
        el.classList.remove('is-pop');
        void el.offsetWidth;
      }
      el.classList.add('is-pop');
    } else {
      el.classList.remove('is-pop');
    }
  }

  function transportView() {
    var sel = selectedSource();
    var busy = !!state.mediaSourcePending;
    var meta;
    if (busy) meta = 'SENDING…';
    else if (!state.wsOpen) meta = 'BRIDGE OFFLINE';
    else if (!sel) meta = 'NO TARGET';
    else meta = sourceLabel(sel.id) + ' · ' + sourceLastText(sel.id);
    return { sel: sel, busy: busy, meta: meta, disabled: busy || !state.wsOpen || !sel, playing: !!(sel && sel.status === 'playing') };
  }

  function playIconHtml(playing) {
    return playing
      ? '<span class="playing-icon" aria-hidden="true"></span>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z"></path></svg>';
  }

  function updateMediaDom() {
    var nowW = workspace.querySelector('.widget-nowPlaying');
    var trW = workspace.querySelector('.widget-transport');
    var cuW = workspace.querySelector('.widget-cues');
    if (!nowW || !trW || !cuW) { renderWorkspace(); return; }
    var i, src, row, subEl;
    var view = nowPlayingView();
    if (view) {
      var kicker = nowW.querySelector('.now-kicker');
      if (kicker) kicker.textContent = view.kicker;
      var text = nowW.querySelector('.now-text');
      if (text) text.innerHTML = nowTextHtml(view);
      if (view.sel.id === 'spotify') {
        if (nowW.querySelector('.now-art')) {
          setArtDom(nowW, '.now-art', 'now-art', 'now-art is-empty', view.art);
        } else {
          var main = nowW.querySelector('.now-main');
          if (main && text) {
            var holder = document.createElement('div');
            holder.innerHTML = nowArtHtml(view.art);
            main.insertBefore(holder.firstChild, text);
          }
        }
      } else {
        var oldArt = nowW.querySelector('.now-art');
        if (oldArt) oldArt.parentNode.removeChild(oldArt);
      }
      setPopDom(nowW.querySelector('.now-body'), state.mediaNowPop);
    }
    var tv = transportView();
    var meta = trW.querySelector('.transport-meta');
    if (meta) meta.textContent = tv.meta;
    var btns = trW.querySelectorAll('[data-transport]');
    for (i = 0; i < btns.length; i++) {
      var btn = btns[i];
      btn.disabled = tv.disabled;
      if (btn.getAttribute('data-transport') === 'play' && !!btn.querySelector('.playing-icon') !== tv.playing) {
        btn.innerHTML = playIconHtml(tv.playing);
      }
    }
    for (i = 0; i < state.mediaSources.length; i++) {
      src = state.mediaSources[i];
      row = cuW.querySelector('[data-source-row="' + src.id + '"]');
      if (!row) continue;
      row.classList.toggle('is-active', src.id === state.mediaSelected);
      setPopDom(row, !!state.mediaPop[src.id]);
      var dot = row.querySelector('.src-dot');
      if (dot) dot.classList.toggle('is-playing', src.status === 'playing');
      var title = row.querySelector('.src-title');
      if (title) title.textContent = src.id === 'vlc' ? (src.file || src.title || 'UNTITLED') : (src.title || 'UNTITLED');
      var sub = src.id === 'vlc' ? 'VLC MEDIA FILE' : src.artist;
      subEl = row.querySelector('.src-sub');
      if (subEl) {
        subEl.textContent = sub || '';
        subEl.style.display = sub ? '' : 'none';
      } else if (sub) {
        var main = row.querySelector('.src-main');
        if (main) {
          subEl = document.createElement('span');
          subEl.className = 'src-sub';
          subEl.textContent = sub;
          main.appendChild(subEl);
        }
      }
      setArtDom(row, '.src-art', 'src-art', 'src-art is-empty', src.id === 'spotify' ? (state.mediaArt.spotify || '') : '');
    }
    state.mediaPop = {};
    state.mediaNowPop = false;
  }

  function buildNowPlaying(w) {
    var b = w.querySelector('.w-body');
    if (!state.bridge) {
      b.innerHTML =
        '<div class="now-body">' +
          '<div class="now-kicker">MEDIA · LOCAL DEMO</div>' +
          '<div class="now-title">NO LIVE MEDIA</div>' +
          '<div class="now-sub">BRIDGE OFFLINE · FIREFOX, SPOTIFY OR VLC NEED THE LOCAL BRIDGE</div>' +
          '<div class="now-meta">DEMO PREVIEW ONLY · NO LIVE OS DATA</div>' +
        '</div>';
      return;
    }
    if (!state.wsOpen) {
      b.innerHTML =
        '<div class="now-body">' +
          '<div class="now-kicker">NOW PLAYING</div>' +
          '<div class="now-title">BRIDGE OFFLINE</div>' +
          '<div class="now-sub">RECONNECTING TO THE LOCAL BRIDGE</div>' +
        '</div>';
      return;
    }
    var v = nowPlayingView();
    if (!v) {
      b.innerHTML =
        '<div class="now-body">' +
          '<div class="now-kicker">NOW PLAYING</div>' +
          '<div class="now-title">NO MEDIA SOURCES</div>' +
          '<div class="now-sub">OPEN FIREFOX, SPOTIFY OR VLC ON THE LAPTOP</div>' +
        '</div>';
      return;
    }
    b.innerHTML =
      '<div class="now-body' + (state.mediaNowPop ? ' is-pop' : '') + '">' +
        '<div class="now-kicker">' + esc(v.kicker) + '</div>' +
        '<div class="now-main">' + (v.sel.id === 'spotify' ? nowArtHtml(v.art) : '') +
          '<div class="now-text">' + nowTextHtml(v) + '</div>' +
        '</div>' +
      '</div>';
  }

  function buildTransport(w) {
    var b = w.querySelector('.w-body');
    if (state.bridge) {
      var tv = transportView();
      b.innerHTML =
        '<div class="transport">' +
          '<span class="transport-meta">' + esc(tv.meta) + '</span>' +
          '<button class="transport-btn" type="button" data-transport="prev" aria-label="Previous track on selected app"' + (tv.disabled ? ' disabled' : '') + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"></path></svg></button>' +
          '<button class="transport-btn play" type="button" data-transport="play" aria-label="Play or pause selected app"' + (tv.disabled ? ' disabled' : '') + '>' + playIconHtml(tv.playing) + '</button>' +
          '<button class="transport-btn" type="button" data-transport="next" aria-label="Next track on selected app"' + (tv.disabled ? ' disabled' : '') + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"></path></svg></button>' +
        '</div>';
      var bridgeBtns = b.querySelectorAll('[data-transport]');
      for (var j = 0; j < bridgeBtns.length; j++) {
        bridgeBtns[j].addEventListener('click', function () {
          if (state.mediaSourcePending) return;
          var current = selectedSource();
          if (!current) return;
          var act = this.getAttribute('data-transport');
          var mediaAct = act === 'play' ? 'playPause' : act;
          if (mediaAct !== 'prev' && mediaAct !== 'playPause' && mediaAct !== 'next') return;
          if (!state.wsOpen) {
            state.mediaSourceLast = { app: current.id, action: mediaAct, ok: false, result: 'BRIDGE OFFLINE' };
            renderWorkspace();
            updateChrome();
            return;
          }
          state.mediaSourcePending = mediaAct;
          state.mediaSourceLast = { app: current.id, action: mediaAct, ok: true, result: 'SENDING…' };
          if (!sendBridge({ type: 'mediaSourceKey', app: current.id, action: mediaAct })) {
            state.mediaSourcePending = null;
            state.mediaSourceLast = { app: current.id, action: mediaAct, ok: false, result: 'BRIDGE OFFLINE' };
          }
          renderWorkspace();
          updateChrome();
        });
      }
      return;
    }
    b.innerHTML =
      '<div class="transport">' +
        '<span class="transport-meta">LOCAL DEMO · NO LIVE TARGET</span>' +
        '<button class="transport-btn" type="button" data-transport="prev" aria-label="Previous track needs the bridge" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"></path></svg></button>' +
        '<button class="transport-btn play" type="button" data-transport="play" aria-label="Play or pause needs the bridge" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z"></path></svg></button>' +
        '<button class="transport-btn" type="button" data-transport="next" aria-label="Next track needs the bridge" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"></path></svg></button>' +
      '</div>';
  }

  function buildCues(w) {
    var b = w.querySelector('.w-body');
    var i;
    if (!state.bridge) {
      b.innerHTML =
        '<div class="src-empty">' +
          '<div class="src-empty-title">NO LIVE MEDIA SOURCES</div>' +
          '<div class="src-empty-sub">LOCAL DEMO · FIREFOX, SPOTIFY AND VLC NEED THE LOCAL BRIDGE</div>' +
        '</div>' +
        '<div class="src-demo-list" aria-hidden="true"><span>FIREFOX · YOUTUBE</span><span>SPOTIFY</span><span>VLC</span></div>';
      return;
    }
    if (!state.wsOpen) {
      b.innerHTML = '<div class="src-empty"><div class="src-empty-title">BRIDGE OFFLINE</div><div class="src-empty-sub">MEDIA SOURCES RECONNECT WHEN THE LOCAL BRIDGE IS BACK</div></div>';
      return;
    }
    if (!state.mediaSources.length) {
      b.innerHTML = '<div class="src-empty"><div class="src-empty-title">NO MEDIA SOURCES</div><div class="src-empty-sub">FIREFOX · SPOTIFY · VLC APPEAR HERE WHEN OPEN</div></div>';
      return;
    }
    var html = '<div class="cue-list src-list">';
    for (i = 0; i < state.mediaSources.length; i++) {
      var src = state.mediaSources[i];
      var active = src.id === state.mediaSelected;
      var vol = state.mediaVolumes[src.id];
      var volKnown = typeof vol === 'number' && isFinite(vol);
      var volPos = volKnown ? clamp(Math.round(vol), 0, 100) : 0;
      var volLabel = volKnown ? Math.round(vol) + '%' : '—';
      var title = src.id === 'vlc' ? (src.file || src.title || 'UNTITLED') : (src.title || 'UNTITLED');
      var sub = src.id === 'vlc' ? 'VLC MEDIA FILE' : src.artist;
      var art = '';
      if (src.id === 'spotify') {
        art = state.mediaArt.spotify
          ? '<img class="src-art" src="' + esc(state.mediaArt.spotify) + '" alt="">'
          : '<span class="src-art is-empty" aria-hidden="true"></span>';
      }
      html += '<div class="cue-row src-row' + (active ? ' is-active' : '') + (state.mediaPop[src.id] ? ' is-pop' : '') + '" data-source-row="' + src.id + '">' +
        '<button class="src-select" type="button" data-source-select="' + src.id + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
          art +
          '<span class="src-main">' +
            '<span class="src-top"><span class="src-app">' + esc(sourceLabel(src.id)) + '</span><i class="src-dot' + (src.status === 'playing' ? ' is-playing' : '') + '" aria-hidden="true"></i></span>' +
            '<span class="src-title">' + esc(title) + '</span>' +
            (sub ? '<span class="src-sub">' + esc(sub) + '</span>' : '') +
          '</span>' +
        '</button>' +
        '<div class="src-vol">' +
          '<span class="src-vol-val" data-slider-readout="mediaVolumes.' + src.id + '">' + volLabel + '</span>' +
          '<button class="hslider" type="button" role="slider" data-hslider="mediaVolumes.' + src.id + '" aria-label="' + esc(sourceLabel(src.id)) + ' volume" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + volPos + '" aria-valuetext="' + volLabel + '"><span class="hslider-track"><span class="hslider-fill" style="width:' + volPos + '%"></span><span class="hslider-handle" style="left:' + volPos + '%"></span></span></button>' +
        '</div>' +
      '</div>';
    }
    html += '</div>';
    b.innerHTML = html;
    var selects = b.querySelectorAll('[data-source-select]');
    for (i = 0; i < selects.length; i++) {
      selects[i].addEventListener('click', function () {
        var app = this.getAttribute('data-source-select');
        var row = findSource(app);
        if (!row) return;
        state.mediaSelected = app;
        state.mediaNowSeen = app + ':' + row.version;
        state.mediaNowPop = true;
        if (state.wsOpen) sendBridge({ type: 'mediaSourceSelect', app: app });
        renderWorkspace();
        updateChrome();
      });
    }
    var sliders = b.querySelectorAll('[data-hslider]');
    for (i = 0; i < sliders.length; i++) {
      wireHslider(sliders[i], sliders[i].getAttribute('data-hslider'), { min: 0, max: 100, step: 1 });
    }
  }

  function buildSeg(w, meta) {
    var b = w.querySelector('.w-body');
    var html = '<div class="seg-group">';
    for (var i = 0; i < meta.options.length; i++) {
      var opt = meta.options[i];
      var active = String(getVal(meta.key)) === String(opt.value);
      html += '<button class="seg-btn' + (active ? ' is-active' : '') + '" type="button" data-seg-key="' + meta.key + '" data-seg-value="' + esc(opt.value) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(opt.label) + '</button>';
    }
    html += '</div>';
    b.innerHTML = html;
    var btns = b.querySelectorAll('[data-seg-key]');
    for (i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () {
        var key = this.getAttribute('data-seg-key');
        var val = this.getAttribute('data-seg-value');
        if (key === 'theme') {
          applyTheme(val, false);
          renderWorkspace();
        } else {
          setVal(key, val);
          renderWorkspace();
        }
      });
    }
  }

  function buildStatusList(w, meta) {
    var b = w.querySelector('.w-body');
    var html = '<div class="status-list">';
    for (var i = 0; i < meta.items.length; i++) {
      var it = meta.items[i];
      html += '<div class="status-row ' + (it.cls === 'ok' ? 'is-ok' : '') + '"><span class="status-dot" aria-hidden="true"></span><span class="status-name">' + esc(it.name) + '</span><span class="status-val">' + esc(it.val) + '</span></div>';
    }
    html += '</div>';
    b.innerHTML = html;
  }

  function buildSession(w) {
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<div class="session-clock" data-session-clock>00:00:00</div>' +
      '<div class="session-row"><span>TAKE <b>04</b></span><span>SCENE <b>S' + (state.scene + 1) + '</b></span><span>OVERS <b>00</b></span></div>';
    updateChrome();
  }

  function buildStorage(w) {
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<div class="storage-value">86 GB FREE</div>' +
      '<div class="storage-sub">TAKES 02–43 · 64 GB USED / 150 GB</div>' +
      '<div class="storage-bar"><span class="storage-fill"></span></div>';
  }

  function buildTagMap(w) {
    var b = w.querySelector('.w-body');
    var html = '<div class="tag-grid">';
    for (var i = 0; i < APPS.length; i++) {
      var app = APPS[i];
      var active = state.controlApp === app.id;
      var open = !!state.appOpen[app.id];
      html += '<button class="tag-tile' + (active ? ' is-active' : '') + (open ? ' is-open' : '') + '" type="button" data-app-tag="' + app.id + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
        '<span class="tag-led" aria-hidden="true"></span>' +
        '<span class="tag-code">' + esc(app.tag) + '</span>' +
        '<span class="tag-name">' + esc(app.name) + '</span>' +
        '<span class="tag-state">' + (open ? 'OPEN' : 'CLOSED') + '</span>' +
      '</button>';
    }
    html += '</div>';
    b.innerHTML = html;
    var tiles = b.querySelectorAll('[data-app-tag]');
    for (i = 0; i < tiles.length; i++) {
      tiles[i].addEventListener('click', function () {
        state.controlApp = this.getAttribute('data-app-tag');
        state.controlLast = { action: '—', act: '', result: 'TAG SELECTED · ' + findApp(state.controlApp).tag, appId: state.controlApp };
        renderWorkspace();
      });
    }
  }

  // Obsidian's app-specific panel (live bridge only): vaults discovered from the laptop's Obsidian registry.
  function buildVaultPicker(b, app, open) {
    var vaults = controlVaults();
    var last = state.controlLast || {};
    var pending = state.controlPending;
    var pendingName = pending && pending.appId === 'obsidian' && pending.act === 'openVault' ? String(pending.value || '') : '';
    var res = { text: 'READY', kind: '' };
    if (last.appId === 'obsidian' && last.act === 'openVault') {
      res.text = last.result || 'READY';
      res.kind = pendingName ? 'is-pending' : (last.ok ? 'is-ok' : 'is-err');
    } else if (pendingName) {
      res.text = 'OPENING…';
      res.kind = 'is-pending';
    }
    var count = vaults.length < 10 ? '0' + vaults.length : String(vaults.length);
    var html = '<div class="sc-target"><span class="sc-tag">' + esc(app.tag) + '</span><span class="sc-name">' + esc(app.name) + '</span><span class="sc-status"><i class="sc-dot' + (open ? ' is-open' : '') + '"></i>' + (open ? 'OPEN' : 'CLOSED') + '</span></div>' +
      '<div class="ov-head"><span class="ov-title">VAULT PICKER</span><span class="ov-count">' + (state.controlReady ? count + (vaults.length === 1 ? ' VAULT' : ' VAULTS') : 'OFFLINE') + '</span></div>' +
      '<div class="ov-hint">TAP A VAULT TO OPEN IT IN OBSIDIAN · ACTIVE VAULT IS ORANGE</div>';
    if (!state.controlReady) {
      html += '<div class="ov-state is-offline"><span class="ov-state-title">CONTROL BRIDGE OFFLINE</span><span class="ov-state-sub">' + esc(state.controlError || 'NO CONTROL STATE FROM THE BRIDGE YET') + '</span></div>';
    } else if (!vaults.length) {
      html += '<div class="ov-state"><span class="ov-state-title">NO VAULTS FOUND</span><span class="ov-state-sub">NO OBSIDIAN VAULTS IN THE LAPTOP VAULT REGISTRY</span></div>';
    } else {
      html += '<div class="ov-list" role="group" aria-label="Obsidian vaults">';
      for (var i = 0; i < vaults.length; i++) {
        var v = vaults[i];
        var isActive = !!v.active;
        var isPending = pendingName === v.name;
        var cls = 'sc-key ov-key' + (isActive ? ' is-active' : '') + (isPending ? ' is-pending' : '');
        var subText = isPending ? 'OPENING…' : (isActive ? 'ACTIVE · OPEN' : 'STANDBY');
        html += '<button class="' + cls + '" type="button" data-ov-vault="' + esc(v.name) + '"' + (pendingName ? ' disabled' : '') + ' aria-label="' + esc('Open Obsidian vault ' + v.name + (isActive ? ', active' : '')) + '">' +
          '<span class="sc-k-code">V' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
          '<span class="sc-k-label ov-name">' + esc(v.name) + '</span>' +
          '<span class="sc-k-sub ov-state-line"><i class="ov-dot' + (isActive ? ' is-open' : '') + '" aria-hidden="true"></i>' + subText + '</span>' +
        '</button>';
      }
      html += '</div>';
    }
    html += '<div class="ov-result' + (res.kind ? ' ' + res.kind : '') + '"><span class="ov-k">RESULT</span><span class="ov-r">' + esc(res.text) + '</span></div>';
    b.innerHTML = html;
    var keys = b.querySelectorAll('[data-ov-vault]');
    for (var k = 0; k < keys.length; k++) {
      keys[k].addEventListener('click', function () {
        var name = this.getAttribute('data-ov-vault');
        if (state.controlPending) return;
        if (!state.controlReady) {
          state.controlLast = { action: 'OPEN VAULT', act: 'openVault', result: 'CONTROL BRIDGE OFFLINE', appId: 'obsidian', ok: false, value: name };
          renderWorkspace();
          return;
        }
        state.controlPending = { appId: 'obsidian', act: 'openVault', label: 'OPEN VAULT', value: name };
        state.controlLast = { action: 'OPEN VAULT', act: 'openVault', result: 'OPENING…', appId: 'obsidian', value: name };
        if (!sendBridge({ type: 'controlDispatch', app: 'obsidian', act: 'openVault', value: name })) {
          state.controlPending = null;
          state.controlLast = { action: 'OPEN VAULT', act: 'openVault', result: 'BRIDGE OFFLINE', appId: 'obsidian', ok: false, value: name };
        }
        renderWorkspace();
      });
    }
  }

  // Firefox's app-specific panel (live bridge only): one tactile key for the laptop's Firefox audio session(s).
  function buildFirefoxMute(b, app, open) {
    var ff = controlFirefox();
    var last = state.controlLast || {};
    var pending = state.controlPending;
    var pendingHere = !!(pending && pending.appId === 'firefox' && pending.act === 'mute');
    var pendingUnmute = pendingHere && pending.label === 'UNMUTE FIREFOX';
    var pendingText = pendingUnmute ? 'UNMUTING…' : 'MUTING…';
    var ready = !!state.controlReady;
    var hasSession = ff.session === true;
    var muted = ff.muted === true;
    var res = { text: 'READY', kind: '' };
    if (last.appId === 'firefox' && last.act === 'mute') {
      res.text = last.result || 'READY';
      res.kind = pendingHere ? 'is-pending' : (last.ok ? 'is-ok' : 'is-err');
    } else if (pendingHere) {
      res.text = pendingText;
      res.kind = 'is-pending';
    } else if (!ready) {
      res.text = 'BRIDGE OFFLINE';
      res.kind = 'is-err';
    } else if (!hasSession) {
      res.text = 'NO AUDIO SESSION';
      res.kind = 'is-err';
    }
    var hint = 'MUTE OR UNMUTE FIREFOX ON THIS LAPTOP · SYSTEM AUDIO SESSION';
    if (!ready) hint = 'FIREFOX AUDIO CONTROL IS UNAVAILABLE UNTIL THE CONTROL BRIDGE RECONNECTS';
    else if (!hasSession) hint = 'FIREFOX IS NOT PLAYING AUDIO RIGHT NOW';
    var html = '<div class="sc-target"><span class="sc-tag">' + esc(app.tag) + '</span><span class="sc-name">' + esc(app.name) + '</span><span class="sc-status"><i class="sc-dot' + (open ? ' is-open' : '') + '"></i>' + (open ? 'OPEN' : 'CLOSED') + '</span></div>' +
      '<div class="ov-head"><span class="ov-title">FIREFOX AUDIO</span><span class="ov-count">' + (!ready ? 'OFFLINE' : (!hasSession ? 'NO SESSION' : (muted ? 'MUTED' : 'UNMUTED'))) + '</span></div>' +
      '<div class="ov-hint">' + esc(hint) + '</div>';
    if (!ready) {
      html += '<div class="ov-state is-offline ff-state"><span class="ov-state-title">CONTROL BRIDGE OFFLINE</span><span class="ov-state-sub">' + esc(state.controlError || 'NO CONTROL STATE FROM THE BRIDGE YET') + '</span></div>';
    } else if (!hasSession) {
      html += '<div class="ov-state ff-state"><span class="ov-state-title">NO AUDIO SESSION</span><span class="ov-state-sub">FIREFOX IS NOT PLAYING AUDIO RIGHT NOW</span></div>';
    } else {
      var label = pendingHere ? pendingText : (muted ? 'UNMUTE FIREFOX' : 'MUTE FIREFOX');
      var statusText = muted ? 'FIREFOX AUDIO MUTED' : 'FIREFOX AUDIO UNMUTED';
      var cls = 'sc-key ff-key' + (muted ? ' is-muted' : '') + (pendingHere ? ' is-pending' : '');
      html += '<div class="ff-stage">' +
        '<button class="' + cls + '" type="button" data-ff-mute' + (pendingHere ? ' disabled' : '') + ' aria-label="' + esc(label + (muted ? ', Firefox audio is currently muted' : ', Firefox audio is currently unmuted')) + '" aria-pressed="' + (muted ? 'true' : 'false') + '">' +
          '<span class="sc-k-code">AUDIO</span>' +
          '<span class="sc-k-label ff-k-label">' + esc(label) + '</span>' +
          '<span class="sc-k-sub ff-k-sub"><i class="ff-dot ' + (muted ? 'is-muted' : 'is-unmuted') + '" aria-hidden="true"></i>' + esc(statusText) + '</span>' +
        '</button>' +
      '</div>';
    }
    html += '<div class="ov-result' + (res.kind ? ' ' + res.kind : '') + '"><span class="ov-k">RESULT</span><span class="ov-r">' + esc(res.text) + '</span></div>';
    b.innerHTML = html;
    var key = b.querySelector('[data-ff-mute]');
    if (!key) return;
    key.addEventListener('click', function () {
      if (state.controlPending) return;
      var current = controlFirefox();
      if (!state.controlReady) {
        state.controlLast = { action: 'MUTE · FIREFOX', act: 'mute', result: 'BRIDGE OFFLINE', appId: 'firefox', ok: false };
        renderWorkspace();
        return;
      }
      if (current.session !== true) {
        state.controlLast = { action: 'MUTE · FIREFOX', act: 'mute', result: 'NO AUDIO SESSION', appId: 'firefox', ok: false };
        renderWorkspace();
        return;
      }
      var unmute = current.muted === true;
      var pendingLabel = unmute ? 'UNMUTE FIREFOX' : 'MUTE FIREFOX';
      var action = unmute ? 'UNMUTE · FIREFOX' : 'MUTE · FIREFOX';
      state.controlPending = { appId: 'firefox', act: 'mute', label: pendingLabel };
      state.controlLast = { action: action, act: 'mute', result: unmute ? 'UNMUTING…' : 'MUTING…', appId: 'firefox' };
      if (!sendBridge({ type: 'controlDispatch', app: 'firefox', act: 'mute' })) {
        state.controlPending = null;
        state.controlLast = { action: action, act: 'mute', result: 'BRIDGE OFFLINE', appId: 'firefox', ok: false };
      }
      renderWorkspace();
    });
  }

  function buildShortcutDeck(w) {
    var app = currentApp();
    var open = !!state.appOpen[app.id];
    var live = state.bridge;
    var b = w.querySelector('.w-body');
    if (app.id === 'obsidian' && live) {
      buildVaultPicker(b, app, open);
      return;
    }
    if (app.id === 'firefox' && live) {
      buildFirefoxMute(b, app, open);
      return;
    }
    var acts = [
      { act: 'open', label: open ? 'FOCUS' : 'OPEN', sub: 'LAUNCH / RAISE WINDOW' },
      { act: 'next', label: 'NEXT WINDOW', sub: 'CYCLE APP WINDOWS' },
      { act: 'toggle', label: 'SHOW / HIDE', sub: 'TOGGLE VISIBILITY' },
      { act: 'new', label: app.newLabel, sub: 'APP SHORTCUT' },
      { act: 'quick', label: app.quickLabel, sub: 'APP SHORTCUT' },
      { act: 'quit', label: 'QUIT APP', sub: 'CLOSE APPLICATION' }
    ];
    var html = '<div class="sc-target"><span class="sc-tag">' + esc(app.tag) + '</span><span class="sc-name">' + esc(app.name) + '</span><span class="sc-status"><i class="sc-dot' + (open ? ' is-open' : '') + '"></i>' + (open ? 'OPEN' : 'CLOSED') + '</span></div>' +
      '<div class="sc-grid">';
    for (var i = 0; i < acts.length; i++) {
      var a = acts[i];
      var last = state.controlLast.appId === app.id && (state.controlLast.act === a.act || state.controlLast.action === a.label);
      var wired = !live || (state.controlReady && !!state.controlSupported[a.act]);
      var pending = live && state.controlPending && state.controlPending.appId === app.id && state.controlPending.act === a.act;
      var subText = a.sub + (live && !wired ? ' · TBD' : '');
      html += '<button class="sc-key' + (last ? ' is-last' : '') + (pending ? ' is-pending' : '') + (live && !wired ? ' is-unwired' : '') + '" type="button" data-sc-action="' + a.act + '" aria-label="' + esc(app.name + ' · ' + a.label) + '">' +
        '<span class="sc-k-code">0' + (i + 1) + '</span>' +
        '<span class="sc-k-label">' + esc(a.label) + '</span>' +
        '<span class="sc-k-sub">' + esc(subText) + '</span>' +
      '</button>';
    }
    html += '</div>';
    b.innerHTML = html;
    var buttons = b.querySelectorAll('[data-sc-action]');
    for (i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        var actionId = this.getAttribute('data-sc-action');
        var chosen = null;
        for (var k = 0; k < acts.length; k++) if (acts[k].act === actionId) chosen = acts[k];
        if (!chosen) return;
        if (state.bridge) {
          if (state.controlPending) return;
          if (!state.controlReady) {
            state.controlLast = { action: chosen.label, act: actionId, result: 'CONTROL BRIDGE OFFLINE', appId: app.id };
            renderWorkspace();
            return;
          }
          if (!state.controlSupported[actionId]) {
            state.controlLast = { action: chosen.label, act: actionId, result: 'NOT WIRED YET · ' + chosen.label, appId: app.id };
            renderWorkspace();
            return;
          }
          state.controlPending = { appId: app.id, act: actionId, label: chosen.label };
          state.controlLast = { action: chosen.label, act: actionId, result: 'DISPATCHING…', appId: app.id };
          if (!sendBridge({ type: 'controlDispatch', app: app.id, act: actionId })) {
            state.controlPending = null;
            state.controlLast = { action: chosen.label, act: actionId, result: 'BRIDGE OFFLINE', appId: app.id };
          }
          renderWorkspace();
          return;
        }
        var wasOpen = !!state.appOpen[app.id];
        var result = '';
        if (actionId === 'open') {
          if (wasOpen) result = 'WINDOW RAISED';
          else { state.appOpen[app.id] = true; result = 'APPLICATION LAUNCHED'; }
        } else if (actionId === 'next') {
          result = 'NEXT WINDOW · ' + app.tag;
        } else if (actionId === 'toggle') {
          if (wasOpen) { state.appOpen[app.id] = false; result = 'WINDOW HIDDEN'; }
          else { state.appOpen[app.id] = true; result = 'WINDOW SHOWN'; }
        } else if (actionId === 'new') {
          state.appOpen[app.id] = true;
          result = app.newLabel + ' · SENT';
        } else if (actionId === 'quick') {
          state.appOpen[app.id] = true;
          result = app.quickLabel + ' · SENT';
        } else if (actionId === 'quit') {
          state.appOpen[app.id] = false;
          result = 'APPLICATION CLOSED';
        }
        state.controlLast = { action: chosen.label, act: actionId, result: result, appId: app.id };
        renderWorkspace();
      });
    }
  }

  function buildControlManifest(w) {
    var app = currentApp();
    var open = !!state.appOpen[app.id];
    var b = w.querySelector('.w-body');
    b.innerHTML =
      '<div class="cd-top"><span class="cd-tag">' + esc(app.tag) + '</span><div class="cd-title"><span class="cd-name">' + esc(app.name) + '</span><span class="cd-sub">DECK CONTROL · OPEN SHORTCUTS</span></div><span class="cd-state"><i class="cd-dot' + (open ? ' is-open' : '') + '"></i>' + (open ? 'OPEN' : 'CLOSED') + '</span></div>' +
      '<div class="cd-grid">' +
        '<div class="cd-cell wide"><span class="cd-k">TARGET</span><strong>' + esc(app.tag) + ' · ' + esc(app.name) + '</strong></div>' +
        '<div class="cd-cell"><span class="cd-k">LAST KEY</span><strong>' + (state.controlLast.action === '—' ? '—' : esc(state.controlLast.action)) + '</strong></div>' +
        '<div class="cd-cell"><span class="cd-k">TAG MAP</span><strong>08 APPS · 01 TARGET</strong></div>' +
        '<div class="cd-cell wide result"><span class="cd-k">RESULT</span><strong>' + esc(state.controlLast.result || 'READY') + '</strong></div>' +
      '</div>' +
      '<div class="cd-foot">' + (state.bridge
        ? (state.controlReady ? 'TAG SELECTS TARGET · DECK KEYS DISPATCH TO LAPTOP · BRIDGE LIVE' : 'TAG SELECTS TARGET · CONTROL BRIDGE ' + esc(state.controlError || 'SYNCING'))
        : 'TAG SELECTS TARGET · DECK KEYS DISPATCH TO LAPTOP · LOCAL DEMO') + '</div>';
  }

  function buildWidget(spec) {
    var meta = WIDGETS[spec.id];
    var w = widgetShell(spec, meta);
    if (meta.type === 'monitor') buildMonitor(w);
    else if (meta.type === 'voice') buildVoice(w);
    else if (meta.type === 'dial') buildDial(w, meta);
    else if (meta.type === 'faders') buildChannels(w, meta);
    else if (meta.type === 'keys') buildKeys(w, meta);
    else if (meta.type === 'switchPair') buildSwitchPair(w, meta);
    else if (meta.type === 'toggle') buildToggle(w, meta);
    else if (meta.type === 'record') buildRecord(w);
    else if (meta.type === 'mixer') buildMixer(w);
    else if (meta.type === 'slider') buildSlider(w, meta);
    else if (meta.type === 'nowPlaying') buildNowPlaying(w);
    else if (meta.type === 'transport') buildTransport(w);
    else if (meta.type === 'cues') buildCues(w);
    else if (meta.type === 'seg') buildSeg(w, meta);
    else if (meta.type === 'statusList') buildStatusList(w, meta);
    else if (meta.type === 'session') buildSession(w);
    else if (meta.type === 'storage') buildStorage(w);
    else if (meta.type === 'tagMap') buildTagMap(w);
    else if (meta.type === 'shortcutDeck') buildShortcutDeck(w);
    else if (meta.type === 'controlManifest') buildControlManifest(w);
    return w;
  }

  function renderWorkspace() {
    if (!workspace) return;
    var specs = SPECS[state.layout][state.tab] || [];
    workspace.innerHTML = '';
    var frag = document.createDocumentFragment();
    for (var i = 0; i < specs.length; i++) frag.appendChild(buildWidget(specs[i]));
    workspace.appendChild(frag);
    state.mediaPop = {};
    state.mediaNowPop = false;
    updateVoiceMeters();
    updateProgressDom();
  }

  /* ——— tabs, timers, boot ——— */

  function updateNav() {
    var btns = root.querySelectorAll('[data-tab]');
    for (var i = 0; i < btns.length; i++) {
      var active = btns[i].getAttribute('data-tab') === state.tab;
      btns[i].classList.toggle('is-active', active);
      if (active) btns[i].setAttribute('aria-current', 'page'); else btns[i].removeAttribute('aria-current');
    }
  }

  function setTab(id) {
    var valid = false;
    for (var i = 0; i < TABS.length; i++) if (TABS[i].id === id) valid = true;
    if (!valid) return;
    state.tab = id;
    updateNav();
    renderWorkspace();
    updateChrome();
    if (id === 'control' && state.bridge) requestControlStatus();
  }

  function tick() {
    var time = state.recording ? formatClock(Date.now() - state.recStart) : '00:00:00';
    var rt = document.querySelectorAll('[data-record-time]');
    for (var i = 0; i < rt.length; i++) rt[i].textContent = time;
    var sc = document.querySelectorAll('[data-session-clock]');
    for (var s = 0; s < sc.length; s++) sc[s].textContent = time;
    var tt = document.querySelectorAll('[data-tally-time]');
    for (var t = 0; t < tt.length; t++) tt[t].textContent = time;
    var ct = document.querySelectorAll('[data-c-tally]');
    for (var c = 0; c < ct.length; c++) ct[c].textContent = time;
    if (state.playing && !state.bridge) {
      var cue = CUES[state.cueIndex];
      var total = durSeconds(cue.dur);
      state.progress = Math.min(1, state.progress + 0.25 / Math.max(1, total));
      if (state.progress >= 1) { state.progress = 0; state.cueIndex = (state.cueIndex + 1) % CUES.length; renderWorkspace(); }
      else updateProgressDom();
    }
  }

  function fitDeck() {
    if (!root) return;
    var w = window.innerWidth || document.documentElement.clientWidth || 1024;
    var h = window.innerHeight || document.documentElement.clientHeight || 768;
    var s = Math.min(w / 1024, h / 768);
    var tr = 'translate(-50%, -50%) scale(' + s + ')';
    root.style.webkitTransform = tr;
    root.style.transform = tr;
  }

  function mount() {
    root = document.querySelector('[data-app]');
    if (!root) return;
    state.layout = 'b';
    state.tab = root.getAttribute('data-default-tab') || 'rec';
    state.theme = currentTheme();
    root.innerHTML = shellHtml(state.layout);
    workspace = root.querySelector('[data-workspace]');
    gearSlot = root.querySelector('[data-gear-slot]');
    var navBtns = root.querySelectorAll('[data-tab]');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].addEventListener('click', function () {
        setTab(this.getAttribute('data-tab'));
      });
    }
    wireGear();
    applyTheme(state.theme, false);
    updateNav();
    renderWorkspace();
    updateChrome();
    updateVoiceMeters();
    fitDeck();
    bootBridge();
    window.addEventListener('resize', fitDeck);
    window.addEventListener('orientationchange', function () { window.setTimeout(fitDeck, 120); });
    document.addEventListener('gesturestart', function (e) { if (e.preventDefault) e.preventDefault(); });

    setInterval(tick, 250);
    setInterval(function () { if (workspace) updateVoiceMeters(); }, 100);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
