# Tether protocol (version 1)

Tether connects BDCoder (the desktop app or `vibe chat`) to a code editor. It is
editor-neutral: the VS Code extension in `ide/vscode/` is the first client, and a
JetBrains plugin (or any other editor) can implement the same messages.

BDCoder is the **server**; the editor is the **client**.

## 1. Finding BDCoder: the lock file

When BDCoder starts the bridge it listens on `127.0.0.1` on a random port and
writes `<home>/ide/<port>.json`, where `<home>` is `VIBE_HOME` or `~/.vibe`.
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
- The app shows "VS Code connected" in the composer; `vibe chat` shows it in the
  status line. `vibe ide` / `/ide` lists editors; `vibe ide attach <id>` picks the
  one used when several are connected.
- `VIBE_TETHER=off` turns the bridge off.

## 5. Writing a new client (JetBrains and others)

1. Read the lock file as in §1, connect as in §2, send `hello`.
2. Send `selection` when the caret or selection changes (debounce ~300 ms).
3. Handle `openDiff` by showing the platform's diff viewer with Accept/Reject;
   answer the request; close the view on `closeDiff`.
4. Handle `openFile` and `showMessage`.
5. Reconnect when the socket closes (BDCoder restarted: new port and token).
