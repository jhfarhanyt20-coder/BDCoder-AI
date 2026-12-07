# BDCoder Tether for VS Code

Connects VS Code to BDCoder AI (the desktop app or `vibe chat`).

- **@selection**: select code in VS Code, then type `@selection` in a BDCoder
  message. BDCoder sees the file, the line range and the text.
- **@file:line**: `@src/app.js:42` or `@src/app.js:40-60` in a message adds those lines.
- **Diff approvals**: when the agent wants to edit or write a file, the change
  opens in VS Code's diff view. Click ✓ **Accept change** or ✕ **Reject change**
  in the editor title bar (or the buttons in the notification). The prompt in
  BDCoder works too; the first answer wins.
- **Open from BDCoder**: the agent can open a file at a line in VS Code.
- **Diagnostics**: VS Code's problems are available to BDCoder as `@diagnostics`.

Commands (Ctrl+Shift+P):

- `BDCoder: Open in BDCoder` — point BDCoder at the current file and line.
- `BDCoder: Send selection` — send the selection now.
- `BDCoder: Accept change` / `BDCoder: Reject change`.
- `BDCoder: Reconnect`.

The status bar shows `BDCoder` with a plug icon while connected.

## How it connects

BDCoder writes `~/.vibe/ide/<port>.json` (or `%VIBE_HOME%\ide`) with a port and a
per-session token. The extension reads it, checks that BDCoder runs and covers
this folder, and connects to `127.0.0.1:<port>`. Nothing leaves your computer.
See [`../PROTOCOL.md`](../PROTOCOL.md).

Settings: `bdcoder.home` (data folder), `bdcoder.shareSelection` (keep BDCoder
told about the selection; default on).

## Build a .vsix (dev step)

The extension has no npm dependencies. Packaging uses `@vscode/vsce` through
`npx` only at build time; it is not a dependency of this extension or of the
BDCoder app.

```text
cd VibeCoderAI-live-fixed/ide/vscode
node scripts/build-vsix.cjs        # syncs lib/ from core/bridge, then: npx @vscode/vsce package
code --install-extension bdcoder-tether-0.1.0.vsix
```

`node scripts/build-vsix.cjs --sync-only` only refreshes `lib/frames.js` and
`lib/peer.js` from `core/bridge/` (the test suite checks they are identical).

To try it without packaging: open `ide/vscode` in VS Code and press F5
(Extension Development Host).
