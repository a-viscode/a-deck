# A-DECK Setup Guide

This guide takes a fresh Windows machine from the repository to a paired iPad controlling OBS, desktop apps and media on the same private network. OBS, the Android phone and desktop apps are optional. The deck runs without them in local demo mode, and labels itself offline when the bridge is missing.

## 1. What you need

- **Windows 10 or 11.** The bridge helpers use PowerShell, C# and Windows Core Audio or SMTC. The Node.js bridge itself is cross-platform, but the CONTROL, MEDIA and Firefox features are Windows-only.
- **Node.js 20 or newer.** This copy was verified on Node 26.13.0 with npm 11.20.0. Run the commands below from PowerShell.
- **An iPad in landscape**, or a modern desktop browser at 1024 by 768 for testing. The front end is written ES2017-safe for older iPad Safari, including iOS 12.
- **A private LAN** shared by the laptop and iPad. Guest Wi-Fi and client isolation can block device-to-device traffic.
- **Optional OBS Studio** with the WebSocket server v5 enabled. The default example port is 4455.
- **Optional Android platform-tools** for the phone mirror. scrcpy is optional and is used only by the manual wrapper, not by the bridge.
- **Optional desktop apps** for CONTROL, such as Obsidian, Firefox, Spotify, OBS, VS Code, DaVinci Resolve or Figma.

## 2. Repository layout

```text
a-deck/
  app/                  static front end and local preview server
  bridge/               Node.js bridge, Windows helpers, watchdog scripts, tests and config example
  scripts/              adb.cmd and scrcpy.cmd wrappers for tools/
  assets/               static-mode screenshots
  README.md
  SETUP.md
  LICENSE
  THIRD_PARTY_NOTICES.md
```

The following paths are local-only and ignored by Git:

- `bridge/config.local.json` and any `*.local.json` file
- `bridge/ipad-url.txt`
- `bridge/node_modules`
- `logs/`
- `tools/`
- `.env*`
- OS junk such as `Thumbs.db` and `.DS_Store`

The repository ships no `config.local.json`, `ipad-url.txt`, `node_modules`, `tools` or `logs`.

## 3. Install Node.js dependencies

Open PowerShell at the repository root:

```powershell
cd a-deck\bridge
npm ci
```

`npm ci` installs the pinned `ws` and `sharp` versions from `package-lock.json` into `bridge\node_modules`. Do not commit that folder. If your npm policy blocks install scripts, `sharp` may need its install script allowed before the bridge can decode phone frames.

## 4. Create and edit `config.local.json`

Copy the example, then open it in an editor:

```powershell
Copy-Item config.example.json config.local.json
notepad config.local.json
```

The example is valid JSON and contains example values and placeholders only. The bridge reads `bridge\config.local.json` by default. The `ASHUA_DECK_CONFIG` environment variable can point it at another file, which is how the tests use temporary configs.

### Every field

| Field | Meaning |
|---|---|
| `_note` | Human note only. The bridge ignores it. |
| `bindHost` | The laptop's LAN IP address, for example `192.168.1.50`. Replace the example value. This is the address the iPad connects to. The code falls back to `127.0.0.1` only when the field is missing, which is safe but unreachable from the iPad. Never use `0.0.0.0`. |
| `port` | TCP port for the HTTP and WebSocket server. Default is `8787`. |
| `token` | A long random secret shared with the iPad. The bridge exits if it is empty or starts with `replace-with`. Generate one with Node.js: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`. |
| `deckUrl` | A human-readable copy of the URL you expect to open on the iPad, for example `http://192.168.1.50:8787/`. The bridge builds the real pairing URL from `bindHost`, `port` and `token`; it does not read `deckUrl`. Keep it in sync for your own reference. |
| `obs.url` | OBS WebSocket v5 URL. `ws://localhost:4455` is correct when OBS runs on the same laptop and uses the default port. |
| `obs.password` | The password set in OBS WebSocket Server Settings. The bridge exits if it is empty or starts with `replace-with`. |
| `obs.audioSource` | Exact OBS input name for the live gain dial, mic mute and live meter. The example uses `Mic/Aux 2`; change it to the name in your OBS scene collection. |
| `obs.cameraSource` | Exact OBS source name for the camera switch. The example uses `Video Capture Device`; change it to your camera source name. |
| `obs.gainMinDb` | Lowest gain in dB allowed by the dial and the bridge. Defaults to `-12` if omitted or not finite. |
| `obs.gainMaxDb` | Highest gain in dB allowed by the dial and the bridge. Defaults to `12` if omitted or not finite. |
| `obs.scenes` | Exactly four OBS scene names in S1 to S4 order. The bridge exits if the array does not contain four entries. Names must match OBS exactly, including spacing and case. |
| `tools.adb` | Path to `adb.exe`, resolved relative to the `bridge` folder unless absolute. The example uses `../tools/platform-tools/adb.exe`. The bridge uses this for the phone mirror. |
| `tools.scrcpy` | Path kept in the example for parity with the manual scrcpy tool. The bridge runtime does not read or launch this field. `scripts\scrcpy.cmd` always uses `tools\scrcpy\scrcpy.exe`. |
| `control._note` | Human note only. The bridge ignores it. |
| `control.apps` | Object of allowlisted desktop apps, keyed by app id. Each id must match `^[a-z0-9][a-z0-9_-]{0,31}$`. An entry is ignored unless it has a non-empty `processes` array and a non-empty `launch` string. |
| `control.apps.<id>.processes` | Array of Windows process names, without `.exe`, as shown by Task Manager or accepted by PowerShell `Get-Process -Name`. At least one is required. |
| `control.apps.<id>.launch` | Absolute path to the executable used when the app is closed. It must end in `.exe` and exist at that path. |
| `control.apps.<id>.args` | Optional array of launch arguments, up to six strings. Use `[]` when there are none. |

The example `token` and `obs.password` are deliberately rejected placeholders. The bridge also refuses to start if `obs.scenes` does not contain four entries.

### Minimal shape

```json
{
  "bindHost": "192.168.1.50",
  "port": 8787,
  "token": "replace-with-a-long-random-token",
  "obs": {
    "url": "ws://localhost:4455",
    "password": "replace-with-obs-websocket-password",
    "audioSource": "Mic/Aux 2",
    "cameraSource": "Video Capture Device",
    "gainMinDb": -12,
    "gainMaxDb": 12,
    "scenes": ["S1", "S2", "S3", "S4"]
  },
  "tools": {
    "adb": "../tools/platform-tools/adb.exe",
    "scrcpy": "../tools/scrcpy/scrcpy.exe"
  },
  "deckUrl": "http://192.168.1.50:8787/",
  "control": {
    "apps": {}
  }
}
```

`scenes` must contain your real OBS scene names, not necessarily the literal strings `S1` to `S4`. The four buttons are always labelled S1 to S4 and map to the four names in order.

## 5. Start the bridge and pair the iPad

From `bridge\`:

```powershell
npm start
```

Or run `node server.mjs` directly. A healthy start prints lines like these, using your configured values:

```text
[bridge] A-DECK bridge listening on http://192.168.1.50:8787/
[bridge] Pairing URL is saved in bridge/ipad-url.txt (token not printed).
[bridge] OBS: ws://localhost:4455 · audio: Mic/Aux 2 · scenes: S1, S2, S3, S4
[bridge] Private LAN only. Ctrl+C to stop.
```

When OBS connects, an additional line appears:

```text
[obs] connected to OBS WebSocket 5.x
```

When the iPad opens the deck, the bridge prints `[ws] deck connected (1 client)`. Phone lines appear only when the phone mirror connects. Keep this terminal open while you use the deck. Stop with Ctrl+C.

The bridge writes the full pairing URL, including the token, to `bridge\ipad-url.txt`. Open that file on the laptop and type the URL on the iPad, or send it to yourself privately. Treat the file like a password. Do not commit it, paste it into chat or share it.

### Pairing page fallback

If you open `http://192.168.1.50:8787/` without a token, the bridge serves the `A-DECK · Pair` page instead of the deck. Enter the token from `config.local.json` and press Open deck. A wrong token shows `That token was not accepted. Check bridge/ipad-url.txt on the laptop.` A successful pairing sets an HttpOnly cookie, so the iPad does not need the token in the address on every visit.

### Add to Home Screen on iPad

1. Open the pairing URL in Safari on iOS 12 or newer.
2. Tap Share, then Add to Home Screen.
3. The page title is `A-DECK`. If an older home-screen icon still shows the previous product name, rename it manually on the home screen; iOS keeps the old label until you do.
4. Open the deck from the icon, rotate to landscape and confirm all six tabs fit at 1024 by 768.
5. For a locked-down shoot setup, enable Guided Access under Settings, Accessibility, Guided Access. Triple-click the side or home button to start it, and set Auto-Lock to Never while on power. Keep the iPad on a charger for long sessions.

### Bridge watchdog and scheduled task

`bridge\watchdog.ps1` is a dependency-free Windows PowerShell 5.1+ script that keeps the bridge listening. It requests `http://<bindHost>:<port>/` every 10 seconds. If the bridge is already healthy, it adopts the listener and monitors only. After two consecutive failed health checks, or when no listener exists, it starts `node.exe server.mjs` hidden from the `bridge` folder and writes timestamped stdout and stderr logs. If an unresponsive listener is verified as this copy's `node.exe` running `server.mjs`, the watchdog terminates it before relaunching. Any other process on the port is left alone. Launch failures and rapid crash loops back off from 5 to 60 seconds by default. A named mutex makes duplicate watchdogs exit quietly with code 0.

Install or refresh the per-user scheduled task from the repository root (or run the same script from `bridge\`):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File bridge\install-watchdog-task.ps1
```

The installer registers the task `A-DECK Bridge Watchdog` for the current user with a limited interactive principal and this action:

```text
powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "<bridge>\watchdog.ps1"
```

It adds a logon trigger and an install-anchored time trigger. Both repeat every configured interval, one minute by default, with no end. The task runs after sign-in, and the install-anchored trigger starts it without waiting for the next logon. Task settings allow batteries, start when available, ignore new instances while one is running, set no execution time limit, and restart on failure up to three times at one-minute intervals. Optional parameters are `-TaskName <name>` (default `A-DECK Bridge Watchdog`) and `-IntervalMinutes 2` (default 1). The Running task state is held by the watchdog's PowerShell process. The bridge it launches is a child `node.exe` process.

Check the task and its action with `Get-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'` and run it now with `Start-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'`.

By default the watchdog appends to `logs\bridge-watchdog.log` and writes one `logs\bridge-server-YYYYMMDD-HHmmss.log` plus a matching `.err.log` per bridge launch, relative to the repository root. Pass `-LogDir <path>` to `watchdog.ps1` to change the folder. The watchdog logs starts, health failures, PIDs, launches, termination decisions and backoff. It does not log the pairing token or OBS password.

Disable or remove the scheduled task with `Disable-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'` or `Unregister-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'`. Stopping the current watchdog run with `Stop-ScheduledTask` or stopping its PowerShell process ends that run, but the repeating trigger starts another at the next interval unless the task is disabled. Stopping the watchdog does not stop a bridge that is already running. Stop the bridge itself with Ctrl+C in the terminal that started it or by ending its `node.exe` process.

Run the isolated self-test from `bridge\`:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\watchdog-test.ps1
```

The test writes a synthetic config and logs under ignored `logs\watchdog-test-<timestamp>\` and uses a free loopback port. It starts the watchdog, checks that the bridge launches and serves HTTP 200, checks timestamped bridge logs, runs a duplicate watchdog and confirms a quiet single-instance exit, kills the bridge and verifies relaunch, checks one listener and child process, and confirms the watchdog log contains no synthetic token or password. It never touches `config.local.json`, `ipad-url.txt` or port 8787, and it leaves its artifacts in place.

The watchdog monitors only the bridge's HTTP listener. It does not supervise OBS, the iPad, the phone, media apps or config changes. The scheduled task is not a Windows service and runs as the current user only, so it does not run while that user is signed out. `watchdog.ps1` accepts `-NodeExe <path>`; without it, `node.exe` must be in Program Files Node.js, `%LOCALAPPDATA%\Programs\nodejs`, or `PATH`. If `bindHost` or `port` cannot be read from the config, the watchdog exits with code 1 without logging config contents.

## 6. Optional OBS setup

A-DECK speaks OBS WebSocket v5. In OBS, open the WebSocket Server Settings, enable the WebSocket server, set a password and confirm the port. Current OBS releases use port 4455 by default. Put the same port in `obs.url` and the same password in `obs.password`.

Prepare these OBS items:

- **Four scenes.** Create four scenes and put their exact names in `obs.scenes` in S1 to S4 order. The deck switches the program scene with those names.
- **One audio input.** Use the exact input name in `obs.audioSource`. The gain dial, mic mute and live meter all target this input.
- **One camera source.** Use the exact source name in `obs.cameraSource`. The T2 camera switch toggles that source as a scene item in the current program scene. If the current scene has no item with that source name, the bridge reports the camera unavailable and ignores the switch. Select a scene that contains the source, or update `obs.cameraSource`.

What the REC tab sends to OBS:

- Record key: `StartRecord` when starting, `StopRecord` when stopping.
- Scene keys: `SetCurrentProgramScene` with the exact configured scene name.
- Gain dial: `SetInputVolume` for `obs.audioSource`, clamped to `gainMinDb` and `gainMaxDb`.
- Mic key: `SetInputMute` for `obs.audioSource`.
- Camera key: `SetSceneItemEnabled` for `obs.cameraSource` in the current program scene.
- State reads: current program scene, input volume, input mute, record status and camera scene item every 500 ms.

If OBS is closed or the WebSocket connection fails, the REC tab shows `OBS OFFLINE` and refuses to send record, scene, gain, mute or camera commands. Fix the connection and restart OBS or the bridge as needed.

## 7. Optional Android phone mirror

The bridge mirrors the phone with adb, not with scrcpy. It captures the screen with `adb exec-out screencap`, converts the PNG to a 592 by 1296 JPEG with sharp, and serves frames to the deck. Tap and swipe gestures on the mirror are converted to phone coordinates and sent with adb input commands.

### Install the tools

1. Download the official Android SDK Platform-Tools package and extract it so `adb.exe`, `AdbWinApi.dll` and `AdbWinUsbApi.dll` sit in `a-deck\tools\platform-tools\`.
2. Optionally download a scrcpy release and extract it so `scrcpy.exe` and its support files sit in `a-deck\tools\scrcpy\`.
3. If you keep adb somewhere else, set `tools.adb` in `config.local.json` to that `adb.exe`. The manual scrcpy wrapper still sets `ADB` to `tools\platform-tools\adb.exe` and runs `tools\scrcpy\scrcpy.exe`.

### Enable wireless debugging on the phone

1. Connect the phone to the same Wi-Fi as the laptop.
2. Enable Developer options, then turn on USB debugging and Wireless debugging.
3. In Wireless debugging, choose Pair device with pairing code. Note the phone's IP, pairing port and six-digit code. The connect port shown on the Wireless debugging screen is usually different from the pairing port.
4. Run the pairing and connection commands from the repository root. Replace the example phone IP and ports with the values on your phone:

```powershell
scripts\adb.cmd pair 192.168.1.77:37123
scripts\adb.cmd connect 192.168.1.77:5555
scripts\adb.cmd devices -l
```

5. Approve the debugging prompt on the phone if one appears. `adb devices -l` should list a device with state `device`.

The bridge discovers a device in two ways. It reuses a device already visible in `adb devices -l`, or it reads `adb mdns services`, finds the `_adb-tls-connect._tcp` address, connects to it and then reads the device list again. It retries while the phone is missing. Keep the phone unlocked and awake during the shoot; screen timeout or a lock screen stops useful captures. A USB cable is a valid fallback: enable USB debugging, authorize the computer, confirm the device in `adb devices -l`, and restart the bridge if needed.

### Test the manual scrcpy wrapper

```powershell
scripts\scrcpy.cmd --max-size=1024 --max-fps=15 --video-bit-rate=2M --no-audio --stay-awake
```

This is a separate manual tool for looking at the phone. The bridge does not launch it and does not need scrcpy installed for the mirror panel to work.

### Phone troubleshooting

- **Port changes.** Wireless debugging ports can change after a reboot or after toggling wireless debugging. Re-run `adb connect` with the new port or restart the bridge so discovery runs again.
- **mDNS fails.** Some networks block multicast. Run `scripts\adb.cmd connect <phone-ip>:<port>` manually, confirm `adb devices -l` shows `device`, then restart the bridge.
- **Phone shows WAITING.** The deck is waiting for `phoneConnected` and a first frame. Check the bridge console for `[phone] connected` and `[phone] capture loop started`. Confirm `tools.adb` points to the real `adb.exe`, the phone is unlocked and the same phone is visible in `adb devices -l`.

## 8. Optional desktop apps for CONTROL

The deck ships eight app tags: `dsh` (DSH WORKSPACE), `dvr` (DaVinci Resolve), `obsidian`, `obs`, `vscode`, `firefox`, `figma` and `spotify`. Configure only the ones you want in `control.apps`, using those ids so the tag matches.

Example entry:

```json
"obsidian": {
  "processes": ["Obsidian"],
  "launch": "C:\\Users\\YOUR_USER\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe",
  "args": []
}
```

Replace the process name and executable path with your actual install. `processes` takes names without `.exe`. `launch` needs an absolute `.exe` path that exists. `args` is optional and accepts up to six strings. The complete example file includes entries for all eight tags; delete or edit the ones that do not apply.

What each action does:

- **OPEN or FOCUS.** If the app has an open main window, the bridge raises and focuses it. If it is closed, the bridge launches `launch` with `args` from the executable's own folder and with the Electron run-as-Node flag removed.
- **SHOW or HIDE.** The bridge hides the first main window if visible, or restores and focuses it if minimized or hidden.
- **QUIT APP.** The bridge sends a normal close request to the app's windows. It does not force-kill a process that ignores the request.
- **NEXT WINDOW, the new-item key and the quick key.** These buttons are visible in live mode but show `NOT WIRED YET`. They are not implemented.
- **Unknown ids.** Any id not in `control.apps` returns `UNKNOWN_APP` and never reaches PowerShell. Client input cannot add apps, pass a command line or choose a different executable.

### Obsidian special panel

While the bridge is connected, the `obsidian` tag replaces the generic shortcut grid with a vault picker. The picker becomes usable when `obsidian` is in the allowlist and CONTROL is ready. The bridge reads Obsidian's vault registry, normally `%APPDATA%\obsidian\obsidian.json`. The `ASHUA_OBSIDIAN_CONFIG` environment variable can override that path for tests or portable setups. The picker shows vault folder names, active vault first, then alphabetical. Choosing one opens `obsidian://open?vault=<name>` through the fixed Windows URI handler. Only names discovered in the registry are accepted.

### Firefox special panel

While the bridge is connected, the `firefox` tag replaces the generic shortcut grid with a Firefox audio panel. The panel becomes usable when `firefox` is in the allowlist and CONTROL is ready. MUTE FIREFOX or UNMUTE FIREFOX changes the mute state of every Firefox Core Audio session. If no Firefox audio session exists, the panel shows NO AUDIO SESSION and the key does nothing. The deck reads the state again after each change.

## 9. Security notes

- **Private LAN only.** Bind to the laptop's LAN IP or `127.0.0.1`. Never bind `0.0.0.0`, never forward the port on your router and never expose it to the internet.
- **Secrets stay local.** The pairing token and OBS password belong only in `bridge\config.local.json`. The generated `bridge\ipad-url.txt` also contains the token. Both files are gitignored. Do not paste either file into chat, screenshots or issues.
- **Rotate a leaked token.** Edit `token` in `config.local.json`, restart the bridge and re-pair the iPad with the new `ipad-url.txt`. Old URLs and cookies stop working. Change the OBS password in OBS and in the config if that password leaks.
- **No cloud calls.** Runtime talks to OBS on your machine, Windows audio and media APIs, local desktop apps and adb on your LAN. It loads no remote scripts, fonts or analytics. `npm ci` is the only step that downloads packages.
- **Plain LAN transport.** The bridge serves HTTP and WebSocket without TLS. HTML pages, `/ws` and `/phone/frame.jpg` require the token. Static assets and `/api/info` do not. The token can appear in browser history or logs on a compromised device, so keep the iPad and laptop trusted.

## 10. Tests

Run these from `bridge\` after `npm ci`.

### Deterministic prerequisites

```powershell
npm.cmd test
```

This runs `bridge-test.mjs`, `control-test.mjs` and `obsidian-test.mjs`. They need Node.js only and do not touch OBS, audio devices, desktop apps or the live bridge. On the verification run they passed with 16, 20 and 60 assertions.

### Watchdog self-test

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\watchdog-test.ps1
```

This starts an isolated watchdog and bridge on a free loopback port with a synthetic config. It covers absent-bridge launch, quiet duplicate-trigger exit, external-kill recovery, timestamped bridge logs and a watchdog log without synthetic secrets. On the verification run it passed 27 checks and stopped every test process. Files are kept under ignored `logs\watchdog-test-<timestamp>\`. See [Bridge watchdog and scheduled task](#bridge-watchdog-and-scheduled-task) for installation, stopping and limits.

### Live Windows helper suites

```powershell
node win-audio-test.mjs
node win-media-test.mjs
```

- `win-audio-test.mjs` covers audio output parsing, target normalization, fake helper paths and the live Windows Core Audio helper. Its live portion checks Firefox status, toggles mute only when an unmuted Firefox audio session exists, then restores the previous state. It also reads per-app volumes without writing them. On the verification run it found a live Firefox session, muted and restored it, and passed 18 tests.
- `win-media-test.mjs` covers media key allowlists, volume clamping, fake helper paths and the live Windows helper. Its live portion reads master volume, writes the same value back, and reads SMTC and VLC sources without changing them. On the verification run it passed 19 tests.

Both suites run their live sections only on Windows. On other platforms those sections are skipped.

### Integration and browser suites

```powershell
node firefox-bridge-test.mjs
node firefox-ui-test.mjs
node media-bridge-test.mjs
node media-ui-test.mjs
node layout-ui-test.mjs
```

- `firefox-bridge-test.mjs` starts an isolated bridge on a free port with a temporary config and fixture Obsidian registry. It needs Windows and a real Firefox audio session for the live mute branch. On the verification run it found a session, muted and restored it, and passed.
- `firefox-ui-test.mjs` drives headless Chrome at 1024 by 768 against mock bridge and static servers. It needs Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe` or `CHROME_PATH`. On the verification run it passed 8 checks.
- `media-bridge-test.mjs` starts isolated bridges with fake media helpers and performs a read-only real helper check. It covers validation, coalescing, source selection, VLC targeting, audit records, static cache headers and build info. On the verification run it passed 21 checks.
- `media-ui-test.mjs` drives headless Chrome at 1024 by 768 against a mock bridge. It covers live source rows, selection, transport, per-app and master sliders, per-app drag echo stability, reconnect and static fallback. It needs Chrome or `CHROME_PATH` and writes screenshots to ignored `logs\`. On the verification run it passed 13 checks.
- `layout-ui-test.mjs` drives headless Chrome at 1024 by 768 against mock bridge and static servers. It checks widget containment, scrollable panel bodies, dial and key sizes, spacing, versioned asset links, the BUILD 7 footer marker, the CONTROL tag map and dispatch split, and the Firefox and Obsidian shortcut panels across all six tabs. On the verification run it passed 15 checks.

To point the browser tests at a different Chrome:

```powershell
$env:CHROME_PATH = 'D:\Apps\Chrome\Application\chrome.exe'
```

The tests spawn temporary bridges on free ports and never touch a bridge on port 8787. They create `logs\` when needed, so a fresh copy with no `logs\` folder passes. They do not exercise a physical iPad, a real OBS instance or an Android phone.

## 11. Troubleshooting

| Symptom | Check and fix |
|---|---|
| iPad cannot reach the deck | Confirm the iPad and laptop are on the same non-isolated LAN. Confirm `bindHost` is the laptop's current LAN IP and `port` matches the URL. Allow Node.js through Windows Firewall on private networks. Test `http://<laptop-ip>:<port>/api/info` from the laptop browser first. Use `http://`, not `https://`. |
| Token rejected or pairing page loops | Copy the full URL from `bridge\ipad-url.txt` again. Confirm the token in `config.local.json` has no extra spaces or newlines and is not the placeholder. Restart the bridge after any config edit. Clear the site cookie or open the new URL if an old token was cached. |
| iPad still shows an old layout after refresh | The bridge serves static files with `no-store` and writes a versioned pairing URL to `bridge\ipad-url.txt`. Open that current URL in Safari on the iPad once, or fully close the home-screen app from the app switcher and reopen it. The footer right side should read `BUILD 7`. If it still does not, the iPad is holding a cached copy. |
| OBS shows OFFLINE | Start OBS, enable its WebSocket server v5, confirm the port matches `obs.url` and the password matches `obs.password`. The default URL is `ws://localhost:4455`. Look for `[obs] connected` in the bridge console. A wrong scene count stops the bridge before it listens. |
| Phone shows WAITING | Confirm `tools.adb` points to a real `adb.exe`. Run `scripts\adb.cmd devices -l` and check for state `device`. Unlock the phone and keep it awake. Re-pair or reconnect wireless debugging, especially after a port change. USB is a valid fallback. Restart the bridge after connecting. |
| MEDIA shows no rows | Open Firefox, Spotify or VLC on the laptop and start media. SMTC must expose the session for Firefox and Spotify. Paused SMTC sources stay listed; closed apps drop out once their session is gone. A VLC row needs a VLC window with a media title. Confirm the bridge is running on Windows 10 or 11. |
| VLC shows NOT AVAILABLE | Bring the VLC main window up and play or pause a file, then select the VLC row again. The fallback sends the default hotkeys `p`, `Space` and `n` with PostMessage. Custom VLC hotkeys, a hidden or minimized window, or several VLC windows can break it. VLC never falls back to global media keys, so another app is not toggled by mistake. |
| MEDIA shows helper unavailable or NOT AVAILABLE | `AUDIO_HELPER_FAILED` or `AUDIO_SPAWN_FAILED` usually means PowerShell is blocked, unavailable or failed to compile the C# helper. Run `node win-audio-test.mjs` and `node win-media-test.mjs` for a direct error. `SMTC_UNAVAILABLE` means Windows did not expose a usable media session for that app; VLC still tries its window fallback. |
| CONTROL shows offline or rejects an app | Confirm `control.apps` contains the id, with a non-empty `processes` array and a valid `launch` path. Restart after editing. Check the tag id matches one of the eight shipped ids. The three unwired keys always report `NOT WIRED YET`. |
| Camera key does nothing | The configured `obs.cameraSource` is not a scene item in the current program scene. Switch to a scene that contains it, or correct the source name in `config.local.json`. |
| Firefox panel says NO AUDIO SESSION | Firefox has no active Core Audio session. Play audio in Firefox, wait for the next CONTROL refresh, then try MUTE FIREFOX. |
| Browser tests cannot find Chrome | Set `CHROME_PATH` to `chrome.exe` and rerun the test. Check the path has no quotes inside the variable. |
| Tests fail on a missing `logs` folder | Pull the current copy. The bridge and UI tests create `logs\` themselves. Never commit that folder. |
| Watchdog does not restart the bridge | Check the task with `Get-ScheduledTask -TaskName 'A-DECK Bridge Watchdog'` and its run history in `logs\bridge-watchdog.log`. Confirm `node.exe` is installed where the script looks, or pass `-NodeExe <path>`. If another process holds the bridge port, the watchdog leaves it alone and keeps retrying. Disable the task before stopping the watchdog manually if it should stay stopped. |

## 12. Limits

A-DECK is a private-LAN reference build, not a hardened internet service. It has one shared token, plain HTTP and Windows-only helpers. REC covers OBS recording, four scenes, one audio input and one camera source. LIGHT, AUDIO and DESK remain local demos. CONTROL keeps three shortcut keys unwired. MEDIA depends on SMTC and on VLC's default hotkeys for its window fallback. The phone mirror is an adb screenshot loop with no audio and a low frame rate. The scrcpy wrapper is optional and separate. The watchdog keeps only the bridge's HTTP listener alive; it does not supervise OBS, the iPad, the phone or other apps, and its scheduled task runs only while its user is logged on. See [README.md](README.md) for the full capability table and limits.

Built by Darell Joshua, [A_Viscode](https://github.com/a-viscode). MIT licensed, see [LICENSE](LICENSE).
