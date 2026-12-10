# BDCoder AI on Windows, macOS and Linux

Windows is the main platform and behaves exactly as before. macOS and Linux
builds of the desktop app and the CLI are built by
`.github/workflows/build-mac-linux.yml` on every push and pull request
(`npm test` on `macos-latest` and `ubuntu-latest`, then the packages). The
packages are kept as **workflow artifacts only**; they are not attached to
GitHub Releases yet (the owner decides that later).

## Where the differences live

`core/platform.js` holds every OS difference that new code needs:

| Topic | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Agent shell | PowerShell (UTF-8, `&&` rewrite) | bash (`/bin/sh` if missing) | bash (`/bin/sh` if missing) |
| Kill a process tree | `taskkill /T /F` | SIGKILL to the process group | SIGKILL to the process group |
| Find a program | PATH + PATHEXT (`where`) | PATH (`which`) | PATH (`which`) |
| npm / npx shims | `cmd.exe /d /s /c` | run directly | run directly |
| Open a link | `explorer.exe` | `open` | `xdg-open` |
| App data folder (Electron userData) | `%APPDATA%` | `~/Library/Application Support` | `$XDG_CONFIG_HOME` or `~/.config` |
| BDCoder data (`BDCODER_HOME`) | `~/.bdcoder` | `~/.bdcoder` | `~/.bdcoder` |
| Bangla font | Nirmala UI | Kohinoor Bangla / Bangla Sangam MN | Noto Sans Bengali / Lohit Bengali |
| Shortcut key | Ctrl | Cmd (the renderer accepts both) | Ctrl |
| Menu bar | none | standard app / Edit / Window menu (Cmd+C, Cmd+V, Cmd+Q) | none |
| Window / tray icon | `build/icon.ico` | `build/icon.png` (512 px) | `build/icon.png` |
| Computer Use | yes | not offered | not offered |
| Saved API keys | DPAPI | file with 0600 permissions | file with 0600 permissions |

## Computer Use

Computer Use drives Windows UI Automation (`core/computer/`). On macOS and
Linux its tools are never registered with the agent, the Settings switch is
off and disabled with a note, and `bdcoder computer status` says it works on
Windows only. Nothing crashes.

## Updates

- **Windows: unchanged.** electron-updater reads `latest.yml` from the GitHub
  Release; Check for Updates, Update Now (in-app download) and
  Install & Restart work as before.
- **macOS and Linux: check only.** The packages are unsigned and releases do
  not carry `latest-mac.yml` / `latest-linux.yml`, so there is no in-app
  install path yet. Check for Updates asks the GitHub "latest release" API and
  compares versions. When a newer version exists, **Update Now opens the
  release page** in the browser (only a `github.com` address), where the user
  downloads the new package; Install & Restart is refused with a short note.
  This is the only case where the app sends the user to a web page, and only
  because no in-app path exists on these systems. `BDCODER_UPDATER_MODE=auto` or
  `manual` overrides the choice (tests).
- To give macOS / Linux in-app updates later: sign and notarize the macOS app,
  attach the mac zip + `latest-mac.yml` and the AppImage + `latest-linux.yml`
  to each release, and switch `updaterMode()` to `auto` for those systems.

## Packages

```text
npm run dist:mac     # dmg + zip, x64 + arm64, unsigned
npm run dist:linux   # AppImage + deb, x64
```

macOS builds are unsigned: on first start, right-click the app and choose
Open (or run `xattr -cr "/Applications/BDCoder AI.app"`). `build/icon.png`
is made from `build/icon-256.png` with `node scripts/make-png-512.cjs`.

## Known gaps on macOS / Linux

- No Computer Use (Windows UI Automation only).
- `voice_over` (media tools) uses the Windows voices and is not offered.
- The CLI's own Ctrl+V clipboard read is Windows only; terminals on macOS and
  Linux paste natively.
- The frameless desktop window draws its own window buttons on every OS.
