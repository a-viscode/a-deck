# A-DECK

A-DECK is a private-LAN control surface for a laptop-driven live shoot or stream. It turns an iPad in landscape into a fixed control deck: one screen, six tabs, and controls that stay where your hands expect them. The interface uses Void and Steel surfaces with Orange and Emerald accents, and opens on the Top Deck layout at 1024 by 768.

The front end is a static ES2017-safe HTML, CSS and JavaScript app. A small Node.js bridge serves it over HTTP and WebSocket, connects to OBS WebSocket v5, and calls Windows PowerShell and C# helpers for desktop control, media and audio. Android phone mirroring runs through adb. Runtime makes no cloud calls and loads no external CDN assets; the two font files are bundled.

![A-DECK REC tab in static local-demo mode](assets/screenshot-rec.png)

![A-DECK CONTROL tab in static local-demo mode](assets/screenshot-control.png)

Both screenshots show the static local-demo mode at 1024 by 768. In that mode the app stays offline and labels itself `LOCAL DEMO`.

## What is wired

| Tab | Wired to the laptop | Notes |
|---|---|---|
| REC | OBS recording start and stop, four OBS scenes, audio gain, mic mute, live input meter, camera source visibility, and the Android phone mirror with tap and swipe touch-through | Scene keys map to the four names in `obs.scenes`. Gain is clamped to `obs.gainMinDb` and `obs.gainMaxDb`. The camera toggle changes the configured `obs.cameraSource` inside the current program scene. The phone panel uses adb screen captures and adb input commands. |
| LIGHT | Nothing | Local demo only. Temperature, fixture faders, moods and master stay in the browser. |
| AUDIO | Nothing | Local demo only. The mixer, headphones and dim controls stay in the browser. Use the REC tab for the live OBS audio input. |
| MEDIA | Now Playing, transport, per-app volume and Windows master volume for Firefox, Spotify and VLC | Firefox is labelled `FIREFOX · YOUTUBE`. Paused SMTC sources stay listed, closed apps drop out once their session is gone, and VLC is listed while it has a media window. Per-app sliders set Core Audio volume for that process; Playback Level sets the Windows output volume. |
| CONTROL | Allowlisted desktop apps: OPEN or FOCUS, SHOW or HIDE, and QUIT. The obsidian tag shows a vault picker and the firefox tag shows an audio mute panel while the bridge is connected. | The other three shortcut keys, NEXT WINDOW, the app's new-item key and the quick key, are visible but show `NOT WIRED YET` in live mode. Only ids in `control.apps` are accepted. The two special panels are usable when CONTROL is configured and ready. |
| DESK | Nothing | Local demo only, apart from the Void Dark and Steel Light surface switch, which is local browser state. |

### REC details

- **Recording.** The record key calls `StartRecord` or `StopRecord` in OBS. The tally and timer follow OBS state, polled every 500 ms while connected.
- **Scenes.** Four keys map to `obs.scenes[0..3]` and call `SetCurrentProgramScene` with the exact configured names. The keys are labelled S1 to S4 in the UI.
- **Gain and mute.** The gain dial calls `SetInputVolume` on `obs.audioSource` in dB, rounded to 0.1 and clamped to the configured range. The mic key calls `SetInputMute`. The live meter reads OBS input levels for the same source.
- **Camera.** The camera switch enables or disables `obs.cameraSource` as a scene item in the current program scene. If that source is not present in the current scene, the bridge reports it unavailable and ignores the toggle until a scene with that source is selected.
- **Phone mirror.** The bridge finds an adb device, captures its screen with `adb exec-out screencap`, converts frames to JPEG with sharp, and pushes them to the deck. Touches and swipes on the mirror are mapped back to the phone and sent with adb input commands.

### MEDIA details

- **Sources.** Firefox and Spotify come from Windows SMTC sessions. VLC comes from SMTC when present and from its main window title otherwise. A paused SMTC source stays visible. A source with no active session is removed. VLC stays visible while a VLC window has a media title, and disappears when VLC closes.
- **Transport.** Previous, play/pause and next are sent to the selected source. Firefox and Spotify use the matching SMTC session. VLC tries SMTC first, then posts the VLC default hotkeys `p`, `Space` and `n` to its main window. VLC never falls back to a global media key.
- **Volume.** Each present row has its own 0 to 100 Core Audio slider. The Playback Level slider controls the Windows master output volume. Rapid slider moves coalesce to the last value, and a drag holds its local value until the matching echo returns so stale polls do not pull the slider back.
- **Polling.** Source metadata is polled every 1 second while at least one deck client is connected. Per-app Core Audio volumes refresh every third poll, about every 3 seconds. A metadata change updates the MEDIA text and art in place; the workspace is rebuilt only when the source list, selection or ok state changes.

### CONTROL details

- **Allowlist.** `control.apps` accepts ids matching `^[a-z0-9][a-z0-9_-]{0,31}$`. Each entry needs a non-empty `processes` array and a `launch` path. Only listed ids can be opened, toggled or quit.
- **Actions.** `open` raises an open app's first visible window or launches the allowlisted executable when it is closed. `toggle` hides or shows the first window. `quit` sends a normal close request to the app's windows. It is not a force kill.
- **Obsidian panel.** When the bridge is connected, the `obsidian` tag shows the vault picker. When CONTROL is configured and ready, it reads Obsidian's own vault registry, normally `%APPDATA%\obsidian\obsidian.json`, lists the vault names, and opens the selected name through the fixed `obsidian://open?vault=...` handler. Names that are not in the registry are rejected.
- **Firefox panel.** When the bridge is connected, the `firefox` tag shows the Firefox audio panel. When CONTROL is configured and ready, it shows the Firefox audio state and offers MUTE FIREFOX or UNMUTE FIREFOX. It changes every Firefox Core Audio session and shows NO AUDIO SESSION when Firefox has none.
- **Not wired.** NEXT WINDOW, the new-item key, the quick key, custom hotkeys and arbitrary commands are not implemented. The deck blocks those keys and shows `NOT WIRED YET`; an unsupported action id sent to the bridge returns `ACTION_NOT_WIRED`.

## Requirements

- **Windows 10 or 11** for the bridge helpers. The OBS and static parts are Node.js, but CONTROL, MEDIA and the Firefox panel depend on PowerShell, C# and Windows Core Audio or SMTC.
- **Node.js 20 or newer** for the bridge and tests. Verified on Node 26.13.0 with npm 11.20.0.
- **iPad or a modern desktop browser** at 1024 by 768 landscape. The layout is written ES2017-safe for older iPad Safari. The browser tests run in Chrome.
- **Optional OBS Studio** with its WebSocket server v5 enabled. The example config expects port 4455 and the four scene names in `obs.scenes`.
- **Optional Android platform-tools** for the phone mirror. A scrcpy wrapper is included as a separate manual tool; the bridge itself uses adb only.
- **Optional desktop apps** for CONTROL, such as Obsidian, Firefox, Spotify, OBS, VS Code, DaVinci Resolve or Figma.

## Quick start

Full setup, configuration fields and optional integrations are in [SETUP.md](SETUP.md). The shortest path on Windows:

```powershell
cd a-deck\bridge
npm ci
Copy-Item config.example.json config.local.json
notepad config.local.json
npm start
```

Set `bindHost` to the laptop's LAN IP, set a long random `token`, set the OBS password and scene names, and save. Then open `bridge\ipad-url.txt` and enter that URL on the iPad. The file contains the pairing token, so do not share it.

## Keep the bridge running

`bridge\watchdog.ps1` keeps the Node bridge listening. Every 10 seconds it requests `http://<bindHost>:<port>/`. If the bridge is already healthy, the watchdog monitors the listener without starting another. After two consecutive failed checks, or when no listener exists, it starts `bridge\server.mjs` hidden and logs the launch. If the port is held by an unresponsive process that is not this copy's `node.exe server.mjs`, the watchdog leaves it alone. A second watchdog exits quietly, so repeated triggers do not stack monitors.

From `bridge\`, register a per-user scheduled task that starts the watchdog hidden at logon and from an install-anchored trigger, repeating every minute:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install-watchdog-task.ps1
```

The default task name is `A-DECK Bridge Watchdog`. `-TaskName <name>` changes it, and `-IntervalMinutes 2` sets the trigger repetition to two minutes. The task allows batteries, starts when available, ignores overlapping runs and has no execution time limit.

The watchdog appends to `logs\bridge-watchdog.log` and writes one `logs\bridge-server-<timestamp>.log` and `.err.log` pair per bridge launch. It never logs the pairing token or OBS password. Disable the task with `Disable-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'`, or remove it with `Unregister-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'`. Stopping the current run with `Stop-ScheduledTask` or stopping the PowerShell process running `watchdog.ps1` ends that run, but the repeating trigger starts another at the next interval unless the task is disabled. Stopping the watchdog does not stop a bridge that is already running.

Run the isolated self-test from `bridge\`:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\watchdog-test.ps1
```

The test uses a synthetic config and a free loopback port, verifies initial launch, quiet duplicate exit, external-kill recovery and log contents without synthetic secrets, then stops only the processes it started. Files stay under ignored `logs\watchdog-test-<timestamp>\`. It never touches `config.local.json`, `ipad-url.txt` or port 8787.

The watchdog covers only the bridge's HTTP listener. It does not supervise OBS, the iPad, the phone, media apps or config changes, and the scheduled task is per-user and runs only while that user is logged on. It needs Windows PowerShell 5.1 or newer. Set `-NodeExe <path>` on `watchdog.ps1` when `node.exe` is not in Program Files Node.js or `PATH`. Full commands and settings are in [SETUP.md](SETUP.md#bridge-watchdog-and-scheduled-task).

## Tests

Run from `bridge\` after `npm ci`. These results come from the sanitized copy on Windows, with Node 26.13.0, npm 11.20.0 and Chrome at its default Windows path.

| Command | What it covers | Result on the verification run |
|---|---|---|
| `npm.cmd test` | `bridge-test.mjs`, `control-test.mjs`, `obsidian-test.mjs` | Pass. 16 core assertions, 20 control assertions and 60 Obsidian assertions. |
| `node win-audio-test.mjs` | Pure audio parsing, fake helper paths and the live Windows Core Audio helper. The live part toggles Firefox only when an unmuted session exists, then restores it. | Pass. 18 tests. It found a live Firefox session, muted it and restored it. |
| `node win-media-test.mjs` | Media key allowlist, volume clamping, fake helper paths and the live Windows helper. The live part reads master volume, writes the same value back and reads SMTC and VLC sources without changing them. | Pass. 19 tests. |
| `node firefox-bridge-test.mjs` | Isolated bridge with a temporary config, real Firefox audio session and Obsidian fixture registry. Toggles and restores Firefox mute when a session is present. | Pass. It found a live Firefox session, muted and restored it. |
| `node firefox-ui-test.mjs` | Headless Chrome check of the Firefox panel at 1024 by 768 with a mock bridge. | Pass. 8 checks. |
| `node media-bridge-test.mjs` | Isolated bridges with fake media helpers, plus a read-only real helper check. Covers validation, coalescing, source selection, VLC targeting, audit records, static cache headers and build info. | Pass. 21 checks. |
| `node media-ui-test.mjs` | Headless Chrome check of MEDIA sources, transport, sliders, per-app drag echo stability, offline fallback and static fallback at 1024 by 768 with a mock bridge. | Pass. 13 checks. |
| `node layout-ui-test.mjs` | Headless Chrome layout regression at 1024 by 768 with a mock bridge and static server. Covers all six tabs, widget containment, scrollable panel bodies, dial and key sizes, spacing, versioned asset links, the BUILD 7 footer marker, and the Firefox and Obsidian shortcut panels. | Pass. 15 checks. |
| `powershell.exe -NoProfile -ExecutionPolicy Bypass -File watchdog-test.ps1` | Isolated watchdog self-test on a free loopback port with a synthetic config. Covers initial launch, quiet duplicate exit, external-kill recovery, timestamped bridge logs and no synthetic secrets in the watchdog log. | Pass. 27 checks; all test processes stopped. |

The UI tests need Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe` or a path in `CHROME_PATH`. The live helper and Firefox tests need Windows and a working PowerShell. Tests use temporary configs and free ports, and never touch the bridge on port 8787. They create `logs\` when needed; it is gitignored. The automated suite does not exercise a physical iPad, a real OBS instance or an Android phone.

## Repository layout

```text
a-deck/
  README.md
  SETUP.md
  LICENSE
  THIRD_PARTY_NOTICES.md
  .gitignore
  app/
    index.html
    topdeck.js
    theme.css
    widgets.css
    live.css
    serve.mjs
    fonts/
      Inter-400.woff2
      JetBrainsMono-400.woff2
  bridge/
    server.mjs
    core.mjs
    control.mjs
    obsidian.mjs
    phone.mjs
    win-helper.mjs
    win-worker.mjs
    win-audio.mjs
    win-media.mjs
    win-control.ps1
    watchdog.ps1
    watchdog-test.ps1
    install-watchdog-task.ps1
    package.json
    package-lock.json
    config.example.json
    *-test.mjs
  scripts/
    adb.cmd
    scrcpy.cmd
  assets/
    screenshot-rec.png
    screenshot-control.png
```

Local-only paths are ignored: `bridge/config.local.json`, `bridge/ipad-url.txt`, `bridge/node_modules`, `logs`, `tools`, `*.local.json` and `.env*`. The static preview server is optional and local-only:

```powershell
node app\serve.mjs
```

It prints the `A-DECK static preview` URL on `127.0.0.1` port 8787 and serves the local demo without the bridge.

## Limits

- **Private LAN only.** The bridge uses plain HTTP and WebSocket on your local network. It has one shared pairing token and no accounts, roles or TLS. Do not expose it to the internet.
- **Windows helpers.** CONTROL, MEDIA, live audio and the Firefox panel rely on Windows APIs. They are not portable to macOS or Linux as shipped.
- **OBS scope.** A-DECK controls recording start and stop, four named scenes, one named audio input and one named camera source. It does not control streaming, transitions, filters, source transforms or arbitrary OBS actions.
- **Phone mirror quality.** The mirror is a low-rate adb screen capture loop converted to JPEG, not an scrcpy video stream. It can be slow, has no phone audio, and needs the phone unlocked and awake. The `scrcpy.cmd` wrapper is a separate manual tool.
- **VLC limits.** VLC transport depends on SMTC accepting the command or on the default VLC hotkeys reaching its main window. Custom VLC hotkeys, a minimized or hidden window, or several VLC windows can break that fallback.
- **CONTROL limits.** Generic app actions use the first main window of the configured processes. The UI has eight fixed app tags, including Spotify. Extra app ids can be configured, but the deck has no tag for them. Three visible shortcut keys remain unwired. A cold launch runs the app from its own folder and clears the Electron run-as-Node flag, so OBS finds its locale files and Electron apps open as windows.
- **Static mode is a demo.** Without the bridge, the app shows local demo controls and labels live areas offline. It does not send commands to the laptop.

## Credits and license

Built by Darell Joshua, [A_Viscode](https://github.com/a-viscode). The deck footer reads `by Project Ashua | A_Viscode`.

MIT licensed. Copyright (c) 2026 Darell Joshua. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
