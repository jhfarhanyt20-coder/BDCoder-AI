# BDCoder for VS Code

BDCoder AI inside VS Code. The chat panel runs on the **same BDCoder engine** as
the desktop app and the `vibe` CLI: the same chats, providers, keys, models,
fallback chain, MCP servers, skills and memory (`~/.vibe`).

## Chat panel

Click the **B** in the Activity Bar.

- Message box with Send / Stop; answers stream in with markdown and code blocks
  (Copy button). Messages sent while BDCoder works wait in a queue.
- Tool steps fold open and closed, with the same plain names as the app
  (Read, Edit, Shell, Search, Web search, Crew, …).
- **Permission cards**: Allow / Always allow / Reject, and "Allow this site" for
  browser steps. Edits also open in VS Code's diff view — answer there or on the card.
- **Plan card** (Plan mode): read the plan, then *Approve & run* or *Keep planning*.
- Questions from the agent, the todo list, and the "start a new chat" card.
- ☰ lists the chats of this folder; ＋ starts a new chat.
- Composer: model picker (every configured provider/model and fallback chain),
  permission mode (Ask / Auto / Full Access / Plan mode), thinking level, answer style.
- `@` mentions a file (`@src/app.js`, `@src/app.js:40-60`), `@selection` and
  `@diagnostics`; ⧉ attaches the current selection; 📎 attaches files (images are sent
  as images, other files as `@` mentions).
- Colours follow the VS Code theme (light, dark, high contrast).
- With no chat open, the folder's recent chats are listed right in the panel; ☰ Chats shows them all.
- Files the agent edits open beside the chat (a preview tab; your focus stays where it is) and the
  changed lines light up for a moment. "Show files the agent opens": Edits only (default), Reads and
  edits, or Off — in Settings → Appearance.

## Commands (Ctrl+Shift+P → "BDCoder")

New chat · Open chat (Ctrl+Alt+B) · Ask about selection (Ctrl+Alt+L) · Explain file ·
Fix diagnostics in file · Switch model · Switch permission mode · Manage keys ·
Manage MCP servers · Skills · Memory · Settings · Open in VS Code Settings · Open in BDCoder · Send selection ·
Accept change / Reject change · Reconnect.

## How it connects

1. If the BDCoder app or `vibe chat` runs, the extension attaches to it through
   Tether: BDCoder writes `~/.vibe/ide/<port>.json` with a port and a per-run token;
   the extension connects to `127.0.0.1:<port>`.
2. Otherwise it starts BDCoder's engine in the background: `vibe ide host`
   (found through the `bdcoder.engine.path` setting, then `vibe` on PATH, then the
   installed BDCoder app, whose own runtime runs the CLI). It stops when VS Code closes.

Nothing leaves your computer except the model requests BDCoder itself makes.
Protocol: [`../PROTOCOL.md`](../PROTOCOL.md) (§6 is the chat channel).

## Settings

**BDCoder Settings** looks and works like the app's Settings: the same left
navigation (Basics, Agent capabilities, Data and statistics, About), page names,
order, texts and controls. Open it with ⚙ in the chat panel (list, then a page) or
*BDCoder: Settings* / the ⚙ in the view title (an editor tab with the navigation on
the left). Pages that only make sense in the desktop app (notifications, terminal,
signing in to connectors, the Marketplace, adding a provider, app updates) say so and
offer to open the app. Changes are written to BDCoder's own files, so the app and the
CLI see them at once.

VS Code's own Settings UI (Settings → Extensions → BDCoder) has pages like the app too: General, Models,
Permissions, Browser and web search, Subagents, MCP and tools, Keyboard, Voice,
Appearance. Settings marked "Shared with the BDCoder app and CLI" are BDCoder's own
(`config.json`, `cli.json`, `composer.json`, `websearch.json`): a change in VS Code
is written there, and a change in the app or CLI shows up in VS Code. A change made
while BDCoder is not connected is written when it connects.

API keys are **never** stored in VS Code settings. *BDCoder: Manage keys* saves a key
in BDCoder's own encrypted key store.

## Build a .vsix (dev step)

The extension has no npm dependencies. Packaging uses `@vscode/vsce` through `npx`
only at build time; it is not a dependency of this extension or of the BDCoder app.

```text
cd VibeCoderAI-live-fixed/ide/vscode
node scripts/build-vsix.cjs        # sync lib/ and the Settings pages, then: npx @vscode/vsce package
code --install-extension bdcoder-tether-0.2.0.vsix
```

`node scripts/build-vsix.cjs --sync-only` only refreshes `lib/frames.js`, `lib/peer.js`
(copies of `core/bridge/`) and `contributes.configuration` in `package.json` (generated
from `lib/settings-map.js`). The tests check both.

To try it without packaging:

```text
code --extensionDevelopmentPath=<repo>/VibeCoderAI-live-fixed/ide/vscode <a folder>
```

Set `bdcoder.engine.path` to `<repo>/VibeCoderAI-live-fixed/cli/vibe.js` to use the
engine from a source checkout. `BDCODER_LOG=<file>` also writes the extension's log to a file.
