# Tether protocol (version 1)

Tether connects BDCoder (the desktop app or `bdcoder chat`) to a code editor. It is
editor-neutral: the VS Code extension in `ide/vscode/` is the first client, and a
JetBrains plugin (or any other editor) can implement the same messages.

BDCoder is the **server**; the editor is the **client**.

## 1. Finding BDCoder: the lock file

When BDCoder starts the bridge it listens on `127.0.0.1` on a random port and
writes `<home>/ide/<port>.json`, where `<home>` is `BDCODER_HOME` or `~/.bdcoder`.
The file is created owner-only (mode 0600) and removed when BDCoder exits.

```json
{
  "app": "BDCoder", "version": "0.3.34", "protocol": 1,
  "port": 53122, "token": "<nonce>.<hmac>", "pid": 4120,
  "workspaceFolders": ["C:\\work\\shop"],
  "editors": [{ "id": "ed_…", "kind": "vscode", "name": "VS Code", "workspaceFolders": ["C:\\work\\shop"] }]
}
```

An editor:

1. reads every `*.json` in `<home>/ide/`;
2. skips files whose `pid` is not running;
3. prefers a file whose `workspaceFolders` contain, or are inside, one of its own
   workspace folders (newest file first);
4. watches the folder, so a BDCoder started later is found at once.

BDCoder adds a folder to `workspaceFolders` when a chat in that folder is used.

## 2. Connecting

A standard WebSocket (RFC 6455) upgrade:

```
GET /tether HTTP/1.1
Host: 127.0.0.1:<port>
Connection: Upgrade
Upgrade: websocket
Sec-WebSocket-Version: 13
Sec-WebSocket-Key: <random>
X-Tether-Token: <token from the lock file>
```

BDCoder refuses (and closes) the connection when:

| Check | Answer |
|---|---|
| path is not `/tether` or method not GET | 404 |
| not a version-13 WebSocket upgrade | 400 / 426 |
| an `Origin` header is present (a web page) | 403 |
| `Host` is not `127.0.0.1:<port>` or `localhost:<port>` | 403 |
| token missing or wrong | 401 |

The token is `<32 hex nonce>.<64 hex HMAC-SHA256>`. The HMAC key is random per
BDCoder process and never leaves it; the token changes every time BDCoder starts.
Client frames must be masked; server frames are not (RFC 6455 §5.1). Text
frames carry JSON; fragmented messages and ping/pong are supported. A message
may be up to 16 MiB.

## 3. Messages

JSON-RPC 2.0 over text frames. A request has an `id` and gets one answer; a
notification has no `id`. Positions are zero-based (`line`, `character`), like
LSP. `line` in `openFile` is one-based (as shown to people). Paths are absolute.

### 3.1 First message (editor → BDCoder, request)

`hello` `{ editor: "vscode" | "jetbrains" | …, name, version, workspaceFolders: string[] }`
→ `{ app, version, protocol: 1, editorId, workspaceFolders }`

BDCoder ignores the editor for agent work until `hello` arrives.

### 3.2 Editor → BDCoder

| Method | Params | Meaning |
|---|---|---|
| `selection` | `{ file, range: {start, end}, text, languageId? }` | The current selection (empty `text` = only the cursor). Becomes `@selection`. Text over 200 KB is cut. |
| `openFile` | `{ file, line?, text? }` | "Open in BDCoder": the user points at this file/line. |
| `diagnostics` | `{ file, diagnostics: [{ range, severity: "error"\|"warning"\|"info"\|"hint", message, source? }] }` | The editor's problems for one file (notification or request). Becomes `@diagnostics`. |
| `ping` | `{}` | → `{ pong: <time> }` |

`selection`, `openFile` and `diagnostics` answer `{ ok: true }` when sent as requests.

### 3.3 BDCoder → editor

| Method | Kind | Params | Answer |
|---|---|---|---|
| `openDiff` | request | `{ diffId, file, before, after, title, tool }` | `{ accepted: boolean }` once the user decides |
| `closeDiff` | notification | `{ diffId }` | — the prompt was answered in BDCoder; close the view |
| `openFile` | request | `{ file, line? }` | `{ ok: true }` |
| `showMessage` | notification | `{ level: "info"\|"warning"\|"error", text }` | — |

`openDiff` is sent when the agent asks permission to `edit` or `write` a file
and an editor covering that folder is attached. The same prompt stays open in
BDCoder: whichever answer comes first wins (Accept = allow once, Reject = deny).
The editor only shows the change; BDCoder writes the file after an Accept.
If the editor disconnects, its open diffs count as not answered and the
BDCoder prompt keeps waiting.

## 4. Agent side

- `@selection` in a message adds the attached editor's current selection.
- `@diagnostics` adds the editor's reported problems.
- `@path/to/file:12` adds that line with a few lines around it;
  `@path/to/file:10-40` adds exactly that range (up to 400 lines). This works
  without an editor too. Files outside the project and secret files are refused.
- The app shows "VS Code connected" in the composer; `bdcoder chat` shows it in the
  status line. `bdcoder ide` / `/ide` lists editors; `bdcoder ide attach <id>` picks the
  one used when several are connected.
- `BDCODER_TETHER=off` turns the bridge off.

## 5. Writing a new client (JetBrains and others)

1. Read the lock file as in §1, connect as in §2, send `hello`.
2. Send `selection` when the caret or selection changes (debounce ~300 ms).
3. Handle `openDiff` by showing the platform's diff viewer with Accept/Reject;
   answer the request; close the view on `closeDiff`.
4. Handle `openFile` and `showMessage`.
5. Reconnect when the socket closes (BDCoder restarted: new port and token).

## 6. Agent channel (chats from the editor)

A BDCoder that offers it says so with `"agent": true` in the lock file and in the
`hello` answer. The editor can then run chats on that same engine — the same
sessions, providers, keys, models, MCP servers, skills and memory as the app and
the CLI. It uses the same connection and the same token as §2; nothing else is
opened. `BDCODER_TETHER_AGENT=off` leaves the channel out (`agent: false`).

When neither the app nor `bdcoder chat` runs, an editor may start a headless engine
with `bdcoder ide host --dir <folder>` (`ELECTRON_RUN_AS_NODE=1 "BDCoder AI.exe"
<resources>/app.asar/cli/bdcoder.js ide host` works too). It prints one JSON line
`{ port, token, pid, version, agent }`, writes the usual lock file, and exits when
its stdin is closed.

### 6.1 Requests (editor → BDCoder)

| Method | Params | Answer |
|---|---|---|
| `agent.info` | `{ directory?, visuals? }` (`visuals: true`: this client draws `show_visual` previews itself) | `{ version, home, models: { providers: [{ provider, label, hasKey, models: [{ key, label, isDefault }] }], fallbacks: [{ key, label, models }] }, styles, access, thinking, settings, settingsList }` |
| `agent.models` | `{}` | `models` as above |
| `agent.sessions` | `{ dir?, limit? }` | `[{ id, title, dir, profile, updated, busy }]`, newest first |
| `agent.open` | `{ sessionId }` | `{ id, title, profile, access, planMode, style, todos, busy, items, permissions, forms, queued }`; also subscribes to its events |
| `agent.create` | `{ dir, profile?, title?, access?, planMode?, style? }` | same as `agent.open` |
| `agent.prompt` | `{ sessionId, text, files?: [{ mime, data }], reasoningEffort? }` | `{ started: true }`, or `{ queued: true, pendingID }` while the chat works (it runs when free) |
| `agent.rewind` | `{ sessionId, messageId, text? }` | same as `agent.open`; takes that user message and all after it out of the chat. `text` must be the message's own words |
| `agent.changes` | `{ sessionId }` | `{ step, turn, redo }`: which file changes can be undone or redone |
| `agent.undo` | `{ sessionId, kind: "step"\|"turn"\|"redo" }` | same as `agent.open` |
| `agent.export` | `{ sessionIds, file }` | `{ count, file, bytes }`; same file as `bdcoder session export` |
| `agent.import` | `{ file, dir, profile? }` | `{ sessions }`; always new chats |
| `agent.voice.status` / `agent.voice.start` / `agent.voice.stop` | `{ sessionId?, profile?, cancel? }` | record on this computer, then `{ text }`; `cancel` drops the recording |
| `agent.stop` | `{ sessionId }` | `{ ok }` |
| `agent.permission` | `{ permissionId, decision: "once" \| "always" \| "deny" }` | `{ ok }` |
| `agent.answer` / `agent.dismiss` | `{ formId, answer? }` | `{ ok }` — questions, the plan card ("Approve & run") and the new-session card are forms |
| `agent.model` | `{ sessionId, profile }` (`provider`, `provider/model` or `group:<id>`) | `{ sessionId, profile }` |
| `agent.mode` | `{ sessionId, access?: "ask"\|"auto"\|"full", planMode?, style? }` | `{ sessionId, access, planMode, style }` |
| `agent.rename` / `agent.delete` / `agent.unwatch` | `{ sessionId, title? }` | |
| `agent.settings.get` | `{}` | `{ settings: { "<id>": value } }` (ids in `core/bridge/settings.js`) |
| `agent.settings.set` | `{ id, value }` | `{ id, value }` (written through BDCoder's own helpers; bad values are refused) |
| `agent.page` | `{ page, directory? }` | the data behind one BDCoder Settings page (`core/bridge/pages.js`; pages as in the app: `general`, `appearance`, `model-settings`, `browser-use`, `computer-use`, `keyboard`, `memory`, `subagents`, `connectors`, `schedules`, `marketplace`, `plugins`, `mcp`, `skills`, `commands`, `hooks`, `usage`, `privacy`, `app-updates`). Keys are never included. |
| `agent.pageAction` | `{ action, args, directory? }` | a fixed list: `setting`, `providerKey`, `websearchKey` (write-only), `trustRevoke`, `memoryAdd`, `memoryRemove`, `scheduleEnable`, `mcpAdd`, `mcpRemove`, `skillsImport`, `extensionsReload` |
| `agent.call` | `{ action, args }` | any action of the CLI's control API (`core/control.js`) |

User items in `items` have the message's `id` (`msg-<n>`) and `images: [{ mime, data }]`; pictures
over 8 MB in total are left out, oldest first (`imagesLeftOut`).

API keys never travel in settings; `agent.call` `profiles.key` stores a key in
BDCoder's encrypted key store.

### 6.2 Notifications (BDCoder → editor)

- `agent.event` `{ ...event }` — every engine event of an opened or created chat
  (`run.start`, `step.start`, `text.delta`, `text.reset`, `reasoning.delta`,
  `tool.start`, `tool.end`, `permission.ask`, `permission.replied`,
  `question.ask`, `question.replied`, `todo.update`, `plan.mode`, `side.created`,
  `prompt.queued`, `prompts.attached`, `notice`, `error`, `done`, …). Tool output
  is cut to 24 000 characters; image data is left out.
- `agent.voice` `{ levels }` — how loud the recording is, 0 to 1 for each 50 ms.
- `agent.settings` `{ settings }` — the shared settings changed (the app, the CLI
  or a hand edit of `config.json`, `cli.json`, `composer.json`, `websearch.json`).
