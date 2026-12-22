# Third-Party Notices

A-DECK is MIT licensed. It bundles two font subsets and installs npm dependencies at setup time. The notices below cover those third-party components.

## Bundled fonts

The files under `app/fonts/` are the regular-weight subsets used by the interface.

| File | Font | Author | Source | License |
|---|---|---|---|---|
| `Inter-400.woff2` | Inter Regular | Rasmus Andersson | https://rsms.me/inter/ and https://github.com/rsms/inter | SIL Open Font License 1.1 |
| `JetBrainsMono-400.woff2` | JetBrains Mono Regular | JetBrains | https://www.jetbrains.com/lp/mono/ and https://github.com/JetBrains/JetBrainsMono | SIL Open Font License 1.1 |

The SIL Open Font License 1.1 is available at https://openfontlicense.org and https://scripts.sil.org/OFL. The font files remain under the OFL. They are not covered by the MIT license of the A-DECK application code.

## npm dependencies

These packages are listed in `bridge/package.json` and pinned by `bridge/package-lock.json`. They are installed into `bridge/node_modules` and are not committed to the repository.

| Package | Locked version | License | Source |
|---|---|---|---|
| `ws` | 8.23.4 | MIT | https://github.com/websockets/ws |
| `sharp` | 0.34.5 | Apache-2.0 | https://github.com/lovell/sharp |

`sharp` installs optional platform-specific binary packages resolved by npm for the target operating system. Their license and notice files are included in the installed packages under `bridge/node_modules`. The Apache License 2.0 text is available at https://www.apache.org/licenses/LICENSE-2.0.

## OBS WebSocket

A-DECK speaks the OBS WebSocket v5 protocol to a locally running OBS Studio instance. OBS Studio is not bundled or redistributed by this repository.
