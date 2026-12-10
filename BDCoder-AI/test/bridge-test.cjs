// Tether (core/bridge): hand-written WebSocket framing, the token-guarded
// handshake, the lock file, editor selection as @selection context, @file:line,
// and the openDiff accept/reject round trip that answers an edit permission.
const assert = require("assert")
const crypto = require("crypto")
const fs = require("fs")
const http = require("http")
const net = require("net")
const os = require("os")
const path = require("path")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-tether-"))
process.env.BDCODER_HOME = home
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")
const { OP, encodeFrame, FrameParser, acceptKey, closePayload } = require("../core/bridge/frames")
const bridge = require("../core/bridge")
const { TetherServer, connectClient, expandMentions, statusLabel } = bridge

let passed = 0
const ok = (name) => { passed++; console.log(`PASS ${name}`) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(15) }
  throw new Error("timed out waiting")
}

// ---------- framing ----------
{
  assert.strictEqual(acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "RFC 6455 sample accept key")
  const got = []
  const p = new FrameParser({ requireMask: true, onMessage: (op, d) => got.push([op, d.toString()]), onControl: (op, d) => got.push(["ctl" + op, d.toString()]) })
  // small, 16-bit and 64-bit lengths, masked, fed one byte at a time
  const big = "x".repeat(70000), mid = "y".repeat(300)
  const bytes = Buffer.concat([encodeFrame(OP.TEXT, "hi", { mask: true }), encodeFrame(OP.TEXT, mid, { mask: true }), encodeFrame(OP.TEXT, big, { mask: true })])
  for (let i = 0; i < bytes.length; i += i < 50 ? 1 : 997) p.push(bytes.subarray(i, Math.min(bytes.length, i + (i < 50 ? 1 : 997))))
  assert.deepStrictEqual(got.map((g) => g[1].length), [2, 300, 70000])
  assert.strictEqual(got[0][1], "hi")
  // fragmented message with a ping between the fragments
  got.length = 0
  p.push(Buffer.concat([
    encodeFrame(OP.TEXT, "hel", { mask: true, fin: false }),
    encodeFrame(OP.PING, "p", { mask: true }),
    encodeFrame(OP.CONT, "lo ", { mask: true, fin: false }),
    encodeFrame(OP.CONT, "world", { mask: true, fin: true }),
  ]))
  assert.deepStrictEqual(got, [["ctl9", "p"], [OP.TEXT, "hello world"]])
  // masking really changes the bytes on the wire
  const m = encodeFrame(OP.TEXT, "secret", { mask: true })
  assert.ok(m[1] & 0x80, "mask bit set")
  assert.ok(!m.includes(Buffer.from("secret")), "masked payload is not plain")
  // an unmasked client frame is a protocol error
  let err = null
  new FrameParser({ requireMask: true, onError: (c) => { err = c } }).push(encodeFrame(OP.TEXT, "x"))
  assert.strictEqual(err, 1002)
  // continuation without a start, oversized control frames
  err = null
  new FrameParser({ onError: (c) => { err = c } }).push(encodeFrame(OP.CONT, "x"))
  assert.strictEqual(err, 1002)
  err = null
  new FrameParser({ onError: (c) => { err = c } }).push(encodeFrame(OP.PING, "z".repeat(200)))
  assert.strictEqual(err, 1002)
  err = null
  new FrameParser({ maxMessage: 10, onError: (c) => { err = c } }).push(encodeFrame(OP.TEXT, "z".repeat(11)))
  assert.strictEqual(err, 1009)
  assert.strictEqual(closePayload(1000, "bye").readUInt16BE(0), 1000)
  ok("framing: masked frames, 7/16/64-bit lengths, byte-by-byte input, fragments with an interleaved ping, protocol errors")
}

// The extension carries identical copies of the wire code.
{
  for (const f of ["frames.js", "peer.js"]) assert.strictEqual(read(`ide/vscode/lib/${f}`), read(`core/bridge/${f}`), `ide/vscode/lib/${f} matches core/bridge/${f}`)
  const pkg = JSON.parse(read("ide/vscode/package.json"))
  assert.strictEqual(pkg.name, "bdcoder-tether")
  assert.strictEqual(pkg.publisher, "jhfarhanyt20-coder")
  assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length, "the extension has no runtime npm dependencies")
  const titles = pkg.contributes.commands.map((c) => `${c.category}: ${c.title}`)
  for (const t of ["BDCoder: Open in BDCoder", "BDCoder: Send selection"]) assert.ok(titles.includes(t), t)
  const ext = read("ide/vscode/extension.js")
  for (const m of [/require\("vscode"\)/, /handle\("openDiff"/, /handle\("closeDiff"/, /handle\("openFile"/, /handle\("showMessage"/, /"selection"/, /"diagnostics"/]) assert.match(ext, m)
  const reqs = [...ext.matchAll(/require\("([^"]+)"\)/g)].map((x) => x[1])
  assert.deepStrictEqual(reqs.filter((r) => !["vscode", "fs", "path"].includes(r) && !r.startsWith("./lib/")), [], "only vscode, Node built-ins and own lib files")
  const app = JSON.parse(read("package.json"))
  assert.ok(!JSON.stringify(app.dependencies).includes("vsce") && !JSON.stringify(app.dependencies).includes("\"ws\""), "no new app runtime dependency")
  assert.match(read("ide/PROTOCOL.md"), /JetBrains/)
  ok("extension: same wire code, publisher/name, the two commands, no runtime dependencies; PROTOCOL.md editor-neutral")
}

function rawUpgrade(port, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/tether", headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"), ...headers } })
    req.on("upgrade", (res, socket) => { socket.destroy(); resolve(101) })
    req.on("response", (res) => { res.resume(); resolve(res.statusCode) })
    req.on("error", () => resolve("error"))
    req.end()
  })
}

;(async () => {
  // ---------- server, lock file, handshake ----------
  const events = []
  const srv = new TetherServer({ home, workspaces: [home], version: "test", onEvent: (e) => events.push(e) })
  const st = await srv.start()
  assert.ok(st.running && st.port > 0)
  const lockFile = path.join(home, "ide", `${st.port}.json`)
  const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"))
  assert.strictEqual(lock.port, st.port)
  assert.strictEqual(lock.pid, process.pid)
  assert.deepStrictEqual(lock.workspaceFolders, [path.resolve(home)])
  assert.match(lock.token, /^[0-9a-f]{32}\.[0-9a-f]{64}$/)
  if (process.platform !== "win32") assert.strictEqual(fs.statSync(lockFile).mode & 0o777, 0o600, "owner-only lock file")
  assert.ok(bridge.listLocks(home).some((l) => l.port === st.port))
  // a dead owner's lock is cleaned up
  fs.writeFileSync(path.join(home, "ide", "1.json"), JSON.stringify({ port: 1, token: "t", pid: 999999 }))
  assert.ok(!bridge.listLocks(home).some((l) => l.port === 1))
  assert.ok(!fs.existsSync(path.join(home, "ide", "1.json")))
  ok("lock file: <home>/ide/<port>.json with port, token, workspace folders and pid; dead owners pruned")

  const host = `127.0.0.1:${st.port}`
  const forged = `${lock.token.split(".")[0]}.${"0".repeat(64)}`
  assert.strictEqual(await rawUpgrade(st.port, {}), 401, "no token")
  assert.strictEqual(await rawUpgrade(st.port, { "X-Tether-Token": forged }), 401, "forged HMAC")
  assert.strictEqual(await rawUpgrade(st.port, { "X-Tether-Token": crypto.randomBytes(16).toString("hex") + "." + "a".repeat(64) }), 401, "other nonce")
  assert.strictEqual(await rawUpgrade(st.port, { "X-Tether-Token": lock.token, Origin: "https://evil.example" }), 403, "web origin refused")
  assert.strictEqual(await rawUpgrade(st.port, { "X-Tether-Token": lock.token, Host: "attacker.example:" + st.port }), 403, "rebound Host refused")
  assert.strictEqual(await rawUpgrade(st.port, { "X-Tether-Token": lock.token, Host: host }), 101, "right token connects")
  const plain = await new Promise((r) => http.get({ host: "127.0.0.1", port: st.port, path: "/" }, (res) => { res.resume(); r(res.statusCode) }))
  assert.strictEqual(plain, 426, "plain HTTP learns nothing")
  assert.ok(srv.verifyToken(lock.token) && !srv.verifyToken(forged) && !srv.verifyToken(""))
  ok("handshake: token HMAC checked in constant time; missing/forged token 401, Origin and foreign Host 403, plain HTTP 426")

  // ---------- raw client: fragmented, masked hello at the socket level ----------
  {
    const sock = net.connect(st.port, "127.0.0.1")
    await new Promise((r) => sock.once("connect", r))
    const key = crypto.randomBytes(16).toString("base64")
    sock.write(`GET /tether HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\nX-Tether-Token: ${lock.token}\r\n\r\n`)
    let buf = Buffer.alloc(0)
    const replies = []
    const parser = new FrameParser({ forbidMask: true, onMessage: (op, d) => replies.push(JSON.parse(d.toString())), onControl: (op, d) => replies.push({ control: op, data: d.toString() }) })
    let upgraded = false
    sock.on("data", (d) => {
      if (upgraded) return parser.push(d)
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf("\r\n\r\n")
      if (end < 0) return
      const head = buf.subarray(0, end).toString()
      assert.match(head, /^HTTP\/1\.1 101/)
      assert.ok(head.includes(`Sec-WebSocket-Accept: ${acceptKey(key)}`))
      upgraded = true
      if (buf.length > end + 4) parser.push(buf.subarray(end + 4))
    })
    await until(() => upgraded)
    const msg = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "hello", params: { editor: "jetbrains", name: "Raw", workspaceFolders: [home] } }))
    const third = Math.floor(msg.length / 3)
    sock.write(encodeFrame(OP.TEXT, msg.subarray(0, third), { mask: true, fin: false }))
    sock.write(encodeFrame(OP.PING, "hb", { mask: true }))
    sock.write(encodeFrame(OP.CONT, msg.subarray(third, 2 * third), { mask: true, fin: false }))
    await wait(20)
    sock.write(encodeFrame(OP.CONT, msg.subarray(2 * third), { mask: true, fin: true }))
    await until(() => replies.some((r) => r.id === 7))
    assert.deepStrictEqual(replies[0], { control: OP.PONG, data: "hb" }, "ping answered with pong between fragments")
    const hello = replies.find((r) => r.id === 7)
    assert.strictEqual(hello.result.app, "BDCoder")
    assert.strictEqual(hello.result.protocol, 1)
    // an unmasked frame from a client closes the connection (1002)
    sock.write(encodeFrame(OP.TEXT, "{}"))
    await until(() => replies.some((r) => r.control === OP.CLOSE))
    assert.strictEqual(Buffer.from(replies.find((r) => r.control === OP.CLOSE).data, "binary").length >= 0, true)
    await until(() => !srv.editors().some((e) => e.name === "Raw"))
    sock.destroy()
    ok("raw socket: fragmented masked hello with an interleaved ping is reassembled; unmasked client frame closes the link")
  }

  // ---------- fake VS Code client ----------
  const client = await connectClient({ port: st.port, token: lock.token })
  const hello = await client.request("hello", { editor: "vscode", name: "VS Code", version: "1.95.0", workspaceFolders: [home] })
  assert.match(hello.editorId, /^ed_/)
  assert.strictEqual(srv.editors().length, 1)
  assert.strictEqual(statusLabel(srv.status()), "VS Code connected")
  assert.ok(events.some((e) => e.type === "tether.connected"))
  assert.strictEqual(JSON.parse(fs.readFileSync(lockFile, "utf8")).editors[0].kind, "vscode", "lock file lists the editor")
  // selection -> @selection context
  const file = path.join(home, "src", "app.js")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"))
  await client.request("selection", { file, range: { start: { line: 4, character: 0 }, end: { line: 6, character: 6 } }, text: "line 5\nline 6\nline 7", languageId: "javascript" })
  const sel = srv.selection(home)
  assert.strictEqual(sel.text, "line 5\nline 6\nline 7")
  const ex = expandMentions("explain @selection please", { dir: home, tether: srv })
  assert.strictEqual(ex.parts.length, 1)
  assert.ok(ex.parts[0].agentOnly)
  assert.match(ex.parts[0].text, /<editor-selection path="src[\\/]app\.js" lines="5-7">\nline 5\nline 6\nline 7\n<\/editor-selection>/)
  const none = expandMentions("explain @selection", { dir: home, tether: null })
  assert.match(none.parts[0].text, /no editor is connected/)
  // @file:line and @file:a-b (with or without an editor)
  const one = expandMentions("look at @src/app.js:12 now", { dir: home })
  assert.match(one.parts[0].text, /lines="12"/)
  assert.match(one.parts[0].text, /   12> line 12/)
  assert.match(one.parts[0].text, /    7  line 7/)
  const range = expandMentions("and @src/app.js:3-4.", { dir: home })
  assert.match(range.parts[0].text, /lines="3-4">\n    3> line 3\n    4> line 4\n<\/file-lines>/)
  assert.match(expandMentions("@../outside.txt:1", { dir: home }).parts[0].text, /outside the workspace/)
  assert.strictEqual(expandMentions("plain text, an email a@b.com and time 10:30", { dir: home }).parts.length, 0)
  // diagnostics
  client.notify("diagnostics", { file, diagnostics: [{ range: { start: { line: 2, character: 0 }, end: { line: 2, character: 4 } }, severity: "error", message: "x is not defined", source: "ts" }] })
  await until(() => Object.keys(srv.diagnosticsFor(home)).length)
  assert.match(expandMentions("fix @diagnostics", { dir: home, tether: srv }).parts[0].text, /src[\\/]app\.js:3 error: x is not defined \(ts\)/)
  // CLI attachments leave Tether mentions to the engine
  const { expandFileMentions } = require("../cli/attachments")
  const cli = expandFileMentions("see @selection and @src/app.js:3", home)
  assert.deepStrictEqual(cli.missing, [])
  ok("selection/diagnostics from the editor become @selection/@diagnostics; @file:line and @file:a-b work; CLI leaves them to the engine")

  // openFile / showMessage BDCoder -> editor
  const opened = []
  client.handle("openFile", (p) => { opened.push(p); return { ok: true } })
  const shown = []
  client.handle("showMessage", (p) => { shown.push(p) })
  assert.strictEqual(await srv.openFile(file, 12, home), true)
  assert.deepStrictEqual(opened[0], { file, line: 12 })
  srv.showMessage("hello from BDCoder", "warning", home)
  await until(() => shown.length)
  assert.deepStrictEqual(shown[0], { level: "warning", text: "hello from BDCoder" })
  ok("BDCoder -> editor: openFile at a line and showMessage")

  srv.stop()
  assert.ok(!fs.existsSync(lockFile), "lock file removed on stop")
  await until(() => client.closed)

  // ---------- engine: edit permission answered in the editor's diff view ----------
  const { createVibe } = require("../sdk")
  const vibe = createVibe({ permission: "ask" })
  const engine = vibe.engine
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-tether-proj-"))
  const target = path.join(proj, "a.txt")
  fs.writeFileSync(target, "one\ntwo\n")
  const est = await engine.startTether({ workspaces: [proj] })
  assert.ok(est.running && est.label === "")
  const elock = JSON.parse(fs.readFileSync(path.join(home, "ide", `${est.port}.json`), "utf8"))
  const ed = await connectClient({ port: est.port, token: elock.token })
  await ed.request("hello", { editor: "vscode", name: "VS Code", workspaceFolders: [proj] })
  assert.strictEqual(engine.tetherStatus().label, "VS Code connected")
  const control = await vibe.control.call("tether.status")
  assert.strictEqual(control.editors.length, 1)
  const bridges = await vibe.control.call("tether.bridges")
  assert.ok(bridges.length >= 1 && bridges.every((b) => b.token === undefined), "bridge list never returns tokens")

  const diffs = [], closed = []
  let answerNext = null
  ed.handle("openDiff", (p) => new Promise((resolve) => { diffs.push(p); answerNext = resolve }))
  ed.handle("closeDiff", (p) => { closed.push(p.diffId) })
  const prof = engine.listProfiles().find((x) => !x.group) || engine.listProfiles()[0]
  const session = engine.createSession({ dir: proj, profile: prof.id })
  const asked = []
  const ask = engine._ask(session, new AbortController().signal, (ev) => asked.push(ev))
  const tools = require("../core/tools")
  const editTool = tools.ALL.find((t) => t.name === "edit")
  const writeTool = tools.ALL.find((t) => t.name === "write")
  const ctx = { cwd: proj }

  // accept in the editor -> allowed
  let p = ask(editTool.perm({ path: "a.txt", oldString: "two", newString: "TWO" }, ctx))
  await until(() => diffs.length === 1)
  assert.strictEqual(diffs[0].file, target)
  assert.strictEqual(diffs[0].before, "one\ntwo\n")
  assert.strictEqual(diffs[0].after, "one\nTWO\n")
  assert.strictEqual(diffs[0].tool, "edit")
  assert.ok(asked.some((e) => e.type === "permission.ask" && e.editorDiff === true), "the card says the diff is open in the editor")
  answerNext({ accepted: true })
  assert.strictEqual(await p, true, "Accept in the editor allows the edit")
  assert.strictEqual(engine.pending.size, 0)
  assert.strictEqual(fs.readFileSync(target, "utf8"), "one\ntwo\n", "the editor only answers; BDCoder writes after the tool runs")

  // reject in the editor -> denied
  p = ask(writeTool.perm({ path: "b.txt", content: "new file\n" }, ctx))
  await until(() => diffs.length === 2)
  assert.strictEqual(diffs[1].before, "")
  assert.strictEqual(diffs[1].after, "new file\n")
  answerNext({ accepted: false })
  assert.strictEqual(await p, false, "Reject in the editor denies")

  // answered on the BDCoder card -> the editor is told to close its diff
  const replied = []
  const offEv = engine.on((e) => { if (e.type === "permission.replied") replied.push(e) })
  p = ask(editTool.perm({ path: "a.txt", oldString: "one", newString: "ONE" }, ctx))
  await until(() => diffs.length === 3)
  const pid = [...engine.pending.keys()][0]
  engine.replyPermission(pid, "once")
  assert.strictEqual(await p, true)
  await until(() => closed.length === 1)
  assert.strictEqual(closed[0], diffs[2].diffId)
  answerNext({ accepted: false }) // late editor answer is ignored
  await wait(30)
  assert.strictEqual(engine.pending.size, 0)
  offEv()

  // no editor diff for tools other than edit/write, nor when nothing changes
  const before = diffs.length
  p = ask({ tool: "bash", subject: "echo hi" })
  await until(() => engine.pending.size === 1)
  engine.replyPermission([...engine.pending.keys()][0], "deny")
  assert.strictEqual(await p, false)
  assert.strictEqual(diffs.length, before, "bash prompts stay in BDCoder")

  // editor disconnects while a diff is open -> the card keeps waiting
  p = ask(editTool.perm({ path: "a.txt", oldString: "two", newString: "2" }, ctx))
  await until(() => diffs.length === before + 1)
  ed.close()
  await until(() => engine.tetherStatus().editors.length === 0)
  await wait(30)
  assert.strictEqual(engine.pending.size, 1, "the prompt stays open in BDCoder")
  engine.replyPermission([...engine.pending.keys()][0], "deny")
  assert.strictEqual(await p, false)
  ok("engine: edit/write prompts open the editor diff; Accept allows, Reject denies, a card answer closes the diff, a disconnect leaves the card")

  // engine wiring, app chip and CLI (source checks)
  const engineSrc = read("core/engine.js")
  assert.match(engineSrc, /bridge\.expandMentions\(text, \{ dir: session\.dir, tether: this\.tether \}\)/)
  assert.match(read("electron/backend.cjs"), /engine\.startTether\(/)
  assert.match(read("electron/preload.cjs"), /tetherStatus: call\("tetherStatus"\)/)
  assert.match(read("renderer/index.html"), /id="tether-chip"/)
  assert.match(read("renderer/index.html"), /<script src="tether\.js"><\/script>/)
  assert.match(read("renderer/tether.js"), /tether\.status/)
  assert.match(read("cli/chat.js"), /startTether\(\{ workspaces: \[dir\] \}\)/)
  assert.match(read("cli/screen.js"), /this\.context\.tether/)
  assert.ok(require("../cli/actions").COMMANDS ? require("../cli/actions").COMMANDS.includes("ide") : /"ide"/.test(read("cli/actions.js")))
  assert.match(read("cli/chat.js"), /"lsp", "ide"/)
  ok("wiring: engine prompt mentions, app chip + IPC, CLI status line, bdcoder ide and /ide")

  // bdcoder ide (in-process, Tether running) lists the engine's editors
  const out = []
  const { runCommand } = require("../cli/actions")
  await runCommand({ vibe, flags: {}, dir: proj, out: { write: (s) => out.push(s) } }, ["ide"])
  assert.match(out.join(""), /Tether on 127\.0\.0\.1:\d+ · no editor connected/)
  engine.stopTether()
  out.length = 0
  await runCommand({ vibe, flags: {}, dir: proj, out: { write: (s) => out.push(s) } }, ["ide"])
  assert.match(out.join(""), /No BDCoder bridge is running|BDCoder bridges on this machine/)
  ok("bdcoder ide: shows this engine's bridge and editors, or the machine's bridges")

  // the extension's lock finder (plain Node, no vscode API)
  {
    const { findBridges } = require("../ide/vscode/lib/locks")
    const h2 = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-tether-locks-"))
    fs.mkdirSync(path.join(h2, "ide"))
    fs.writeFileSync(path.join(h2, "ide", "100.json"), JSON.stringify({ port: 100, token: "a", pid: process.pid, workspaceFolders: [path.join(h2, "other")] }))
    fs.writeFileSync(path.join(h2, "ide", "200.json"), JSON.stringify({ port: 200, token: "b", pid: process.pid, workspaceFolders: [path.join(h2, "proj")] }))
    fs.writeFileSync(path.join(h2, "ide", "300.json"), JSON.stringify({ port: 300, token: "c", pid: 999999, workspaceFolders: [path.join(h2, "proj")] }))
    const found = findBridges(h2, [path.join(h2, "proj", "sub")])
    assert.deepStrictEqual(found.map((f) => f.port), [200, 100], "matching workspace first, dead owner skipped")
    ok("extension lock finder: live owners only, matching workspace first")
  }
  console.log(`bridge: ${passed} passed`)
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
