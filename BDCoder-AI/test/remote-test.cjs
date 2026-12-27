"use strict"
// Phone remote (core/remote + mobile/): the locked channel, pairing, what a
// phone may and may not do, live events, and work that goes on without the phone.
// The phone's own code (mobile/.../link.js) is used here as it runs in the app.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-remote-"))
process.env.BDCODER_HOME = home
process.env.BDCODER_TETHER = "off"
const root = path.join(__dirname, "..")
const secure = require("../core/remote/secure")
const qr = require("../core/remote/qr")
const { addresses, CHAT_METHODS, RemoteServer } = require("../core/remote/server")
// Node 20 (the release build) has no WebSocket of its own: a small one for this test
const { OP, encodeFrame, FrameParser } = require("../core/bridge/frames")
globalThis.WebSocket = class {
  constructor(url) {
    const u = new URL(url)
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": Buffer.alloc(16, 1).toString("base64") } })
    req.on("error", () => this.onerror && this.onerror({}))
    req.on("response", () => this.onerror && this.onerror({}))
    req.on("upgrade", (_res, socket, head) => {
      this.socket = socket
      let why = ""
      const p = new FrameParser({
        onMessage: (op, d) => this.onmessage({ data: op === OP.TEXT ? d.toString("utf8") : new Uint8Array(d).buffer }),
        onControl: (op, d) => { if (op === OP.CLOSE) { why = d.subarray(2).toString("utf8"); socket.end() } else if (op === OP.PING) socket.write(encodeFrame(OP.PONG, d, { mask: true })) },
      })
      socket.on("data", (c) => p.push(c))
      socket.on("error", () => {})
      socket.on("close", () => this.onclose({ reason: why }))
      this.onopen({})
      if (head.length) p.push(head)
    })
    req.end()
  }
  send(d) { this.socket.write(typeof d === "string" ? encodeFrame(OP.TEXT, d, { mask: true }) : encodeFrame(OP.BINARY, Buffer.from(d), { mask: true })) }
  close() { if (this.socket) this.socket.end() }
}
require("../mobile/app/src/main/assets/link.js")
const { BDLink } = globalThis

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)) } throw new Error("timed out waiting for " + fn) }

// a stand-in model: slow words, so a run can be watched and stopped
let release = null
const model = http.createServer((req, res) => {
  let body = ""
  req.on("data", (c) => (body += c))
  req.on("end", async () => {
    const ask = JSON.parse(body || "{}")
    const text = JSON.stringify((ask.messages || []).filter((m) => m.role === "user").at(-1) || "")
    res.writeHead(200, { "content-type": "text/event-stream" })
    const say = (t) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`)
    say("hello ")
    if (text.includes("SLOW")) await new Promise((r) => { release = r; res.on("close", r) })
    say("phone")
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
  })
})

async function main() {
  // ---- locked channel ----
  {
    const secret = Buffer.alloc(32, 7)
    const c = secure.startHello("x")
    const s = secure.answerHello(c.hello, secret)
    const box = c.finish(s.reply, secret)
    const sealed = box.seal("বাংলা")
    assert.ok(!sealed.includes(Buffer.from("বাংলা")))
    assert.equal(s.box.open(sealed), "বাংলা")
    assert.throws(() => s.box.open(sealed), "the same message twice is refused")
    const wrong = c.finish(s.reply, Buffer.alloc(32, 8))
    assert.throws(() => s.box.open(wrong.seal("x")), "another secret does not open it")
    const changed = box.seal("y"); changed[0] ^= 1
    assert.throws(() => s.box.open(changed))
    assert.match(secure.newCode(), /^[2-9A-HJKMNP-Z]{10}$/)
    assert.deepEqual(Buffer.from(await BDLink.codeSecret("abcde-fghjk")), await secure.codeSecret("ABCDEFGHJK"), "phone and computer stretch a code the same way")
    ok("channel: only the shared secret opens it; no repeats, no changes")
  }
  {
    // known picture: finder corners, size, and the same text always gives the same code
    const m = qr.matrix("bdcoder://pair?a=192.168.1.5&p=41934&c=7KQ2MXW9TB")
    assert.equal(m.length, 33)
    for (const [r, c] of [[0, 0], [0, 26], [26, 0]]) assert.deepEqual(m[r].slice(c, c + 7), [1, 1, 1, 1, 1, 1, 1])
    assert.match(qr.svg("x"), /^<svg /)
    assert.ok(qr.text("x").split("\n").length > 10)
    assert.throws(() => qr.matrix("x".repeat(400)))
    ok("QR code: shape, SVG and terminal text")
  }
  {
    const nets = { "vEthernet (WSL)": [{ family: "IPv4", address: "172.20.0.1" }], lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }], Ethernet: [{ family: "IPv4", address: "10.0.0.4" }], "Wi-Fi": [{ family: "IPv6", address: "fe80::1" }, { family: "IPv4", address: "192.168.1.5" }] }
    assert.deepEqual(addresses(nets), ["192.168.1.5", "10.0.0.4", "172.20.0.1"])
    const lines = (f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n")
    assert.equal(lines("mobile/app/src/main/assets/preview.html"), require("../mobile/sync.cjs").page, "the phone's preview page matches core/visual.js (run node mobile/sync.cjs)")
    ok("addresses: the home network first, virtual adapters last")
  }

  // ---- a real engine ----
  await new Promise((r) => model.listen(0, "127.0.0.1", r))
  fs.writeFileSync(path.join(home, "profiles.json"), JSON.stringify([
    { id: "mock", name: "Mock", format: "openai-chat", baseURL: `http://127.0.0.1:${model.address().port}`, model: "one", models: [{ id: "one" }, { id: "two" }], noAuth: true }]))
  const { createVibe } = require("../sdk")
  const engine = createVibe({ permission: "ask" }).engine
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-remote-mine-"))
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-remote-other-"))
  fs.writeFileSync(path.join(home, "workspaces-backup.json"), JSON.stringify({ workspaces: [{ dir: mine, name: "My shop" }] }))
  const old = engine.createSession({ dir: mine, profile: "mock/one", title: "Old chat" })
  const hidden = engine.createSession({ dir: other, profile: "mock/one", title: "Not shown" })

  const remote = engine.remote = new RemoteServer(engine, { port: 0, name: "Test PC", host: "127.0.0.1" })
  assert.equal(remote.status().on, false, "off until the user turns it on")
  assert.throws(() => remote.pairCode(), /Turn the phone remote on/)
  await remote.start()
  const port = remote.port
  const at = ["127.0.0.1"]
  const pairWith = async (code) => BDLink.connectAny(at, port, "pair", await BDLink.codeSecret(code))

  // ---- pairing ----
  await assert.rejects(pairWith("AAAAA-AAAAA"), /unknown/, "no code was made yet")
  const made = remote.pairCode()
  const link = BDLink.readLink(made.link)
  assert.equal(link.port, port)
  assert.equal(link.name, "Test PC")
  assert.equal(secure.showCode(link.code), made.code)
  await assert.rejects(pairWith("AAAAA-AAAAA"))
  const first = await pairWith(made.code.toLowerCase())
  await assert.rejects(first.request("remote.projects"), /may not/, "a pairing connection can only pair")
  const got = await first.request("remote.pair", { name: "Farhan's phone" })
  await assert.rejects(first.request("remote.pair", {}), /Already/)
  first.close()
  await assert.rejects(pairWith(made.code), /unknown/, "a code works once")
  {
    const c = remote.pairCode()
    for (let i = 0; i < 10; i++) await assert.rejects(pairWith("BBBBBBBBBB"))
    await assert.rejects(pairWith(c.code), /unknown/, "ten wrong tries end the code")
    const d = remote.pairCode()
    remote.code.until = Date.now() - 1
    await assert.rejects(pairWith(d.code), /unknown/, "an old code is refused")
  }
  assert.ok(!JSON.stringify(remote.status()).includes(got.key), "the status never shows a key")
  await assert.rejects(BDLink.connectAny(at, port, got.device, new Uint8Array(32)), "a known id with a wrong key")
  ok("pairing: one-time code, ten tries, five minutes, then a key of its own")

  // ---- projects, chats, live work ----
  const phone = await BDLink.connectAny(at, port, got.device, BDLink.unb64(got.key))
  const events = [], news = []
  phone.onNotify = (m, p) => (m === "agent.event" ? events : news).push(p)
  const projects = await phone.request("remote.projects")
  assert.deepEqual(projects.map((p) => [p.name, p.chats]), [["My shop", 1]])
  const chats = await phone.request("remote.chats", { dir: mine })
  assert.deepEqual(chats.map((c) => c.title), ["Old chat"])
  await assert.rejects(phone.request("remote.chats", { dir: other }), /not in BDCoder/)
  await assert.rejects(phone.request("agent.open", { sessionId: hidden.id }), /not in BDCoder/)
  await assert.rejects(phone.request("agent.prompt", { sessionId: hidden.id, text: "x" }), /not in BDCoder/)
  await assert.rejects(phone.request("agent.create", { dir: other }), /not in BDCoder/)
  for (const m of ["agent.call", "agent.settings.set", "agent.export", "agent.import", "agent.pageAction", "agent.delete", "agent.voice.start"]) {
    assert.ok(!CHAT_METHODS.has(m))
    await assert.rejects(phone.request(m, {}), /may not/, m)
  }
  ok("a phone sees the shown projects only, and nothing but chat work")

  const desktop = []
  engine.on((e) => desktop.push(e))
  const chat = await phone.request("agent.open", { sessionId: old.id })
  assert.equal(chat.title, "Old chat")
  await phone.request("agent.prompt", { sessionId: old.id, text: "কাজ শুরু SLOW" })
  await until(() => events.some((e) => e.type === "text.delta")).catch((e) => { console.log(JSON.stringify(events).slice(0, 1500)); throw e })
  assert.ok(desktop.some((e) => e.type === "remote.prompt" && e.text === "কাজ শুরু SLOW" && e.sessionId === old.id), "the computer shows the phone's message")
  const queued = await phone.request("agent.prompt", { sessionId: old.id, text: "then this" })
  assert.equal(queued.queued, true, "a message during the work waits")
  assert.ok(news.some((n) => n.what === "started" && n.title))
  // the phone goes away: the work and the waiting message go on
  phone.close()
  await until(() => remote.peers.size === 0)
  await until(() => release); release()
  await until(() => engine.getSession(old.id).messages.filter((m) => m.role === "assistant").length === 2 && !engine.isBusy(old.id))
  const back = await BDLink.connectAny(at, port, got.device, BDLink.unb64(got.key))
  const seen = await back.request("agent.open", { sessionId: old.id })
  assert.deepEqual(seen.items.filter((i) => i.kind === "user").map((i) => i.text), ["কাজ শুরু SLOW", "then this"])
  assert.equal(seen.items.filter((i) => i.kind === "assistant").at(-1).text, "hello phone")
  ok("live: words arrive as they are written, and the work goes on without the phone")

  // ---- model, stop, new chat, permission ----
  const models = await back.request("agent.models")
  assert.ok(models.providers.some((p) => p.models.some((m) => m.key === "mock/two")))
  await back.request("agent.model", { sessionId: old.id, profile: "mock/two" })
  assert.equal(engine.getSession(old.id).profile, "mock/two")
  assert.ok(desktop.some((e) => e.type === "remote.changed" && e.what === "model"))
  release = null
  await back.request("agent.prompt", { sessionId: old.id, text: "SLOW again" })
  await until(() => release)
  await back.request("agent.stop", { sessionId: old.id })
  await until(() => !engine.isBusy(old.id))
  assert.equal(models.current, "mock/one", "a new chat starts with the newest chat's model when nothing is picked")
  const fresh = await back.request("agent.create", { dir: mine })
  assert.equal(fresh.dir, mine)
  assert.equal(fresh.access, "auto")
  const heard = []
  back.onNotify = (m, p) => heard.push([m, p])
  const answer = engine._ask(engine.getSession(fresh.id), new AbortController().signal, (ev) => engine._emit(fresh.id, ev))({ tool: "bash", subject: "npm publish" })
  const card = await until(() => (heard.find(([m, p]) => m === "agent.event" && p.type === "permission.ask") || [])[1])
  await back.request("agent.permission", { permissionId: card.permissionId, decision: "deny" })
  assert.equal(await answer, false)
  ok("model switch, stop, new chat and permission answers from the phone")

  // ---- long history, removal, off ----
  for (let i = 0; i < 90; i++) engine.getSession(old.id).messages.push({ role: "user", parts: [{ type: "text", text: "m" + i }] })
  const long = await back.request("agent.open", { sessionId: old.id })
  assert.equal(long.items.length, 60)
  assert.ok(long.more > 0)
  const closed = new Promise((r) => { back.onClose = r })
  remote.forget(got.device)
  await closed
  await assert.rejects(BDLink.connectAny(at, port, got.device, BDLink.unb64(got.key)), (e) => e.code === "unknown")
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "remote.json"), "utf8")).devices, [])
  remote.stop({ remember: false })
  assert.equal(new RemoteServer(engine).data.on, true, "closing the app keeps it on for the next start")
  await remote.start()
  remote.stop()
  assert.equal(new RemoteServer(engine).data.on, false)
  ok("a removed phone is out at once; off stays off")

  model.close(); model.closeAllConnections()
  console.log(`\n${passed} phone remote checks passed`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
