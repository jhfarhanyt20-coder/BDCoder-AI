"use strict"
/**
 * Phone remote: a paired phone works in the chats of this BDCoder over the
 * user's own Wi-Fi. No server in between, no account.
 *
 *   phone  -- WebSocket, locked by secure.js -->  this server  -->  attachAgent
 *
 * Off until the user turns it on. A phone gets in only with its own key (made
 * when it was paired) or with a pairing code that works once and for five
 * minutes. It can do what CHAT_METHODS lists: read the chats of the projects,
 * send work, stop it, answer questions and approvals, pick the model. Not:
 * settings, keys, files by path, or anything else of the engine.
 */
const crypto = require("node:crypto")
const dgram = require("node:dgram")
const fs = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")
const { OP, acceptKey, encodeFrame, FrameParser, closePayload } = require("../bridge/frames")
const secure = require("./secure")
const { attachAgent } = require("../bridge/agent")
const { envGet } = require("../env")

const PORT = 41934 // TCP for the phone, UDP for "where is my computer?"
const CODE_MS = 5 * 60 * 1000
const MAX_TRIES = 10
const MAX_OPEN = 8 // connections that have not proved who they are
const CHAT_METHODS = new Set(["agent.models", "agent.open", "agent.create", "agent.prompt", "agent.stop", "agent.permission", "agent.answer", "agent.dismiss", "agent.model", "agent.mode", "agent.rename", "agent.unwatch"])

const same = (a, b) => (process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b))
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")) } catch { return fallback } }

/** This computer's addresses in the home network, the likeliest first. */
function addresses(nets = os.networkInterfaces()) {
  const out = []
  for (const [name, list] of Object.entries(nets)) for (const n of list || []) {
    if (n.internal || (n.family !== "IPv4" && n.family !== 4) || /^169\.254\./.test(n.address)) continue
    const virtual = /virtual|vethernet|vmware|vbox|hyper-v|wsl|docker|loopback|tap|tun|tailscale|zerotier/i.test(name)
    const home = /^192\.168\./.test(n.address) ? 0 : /^10\./.test(n.address) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(n.address) ? 2 : 3
    out.push({ address: n.address, rank: home + (virtual ? 10 : 0) })
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.address).slice(0, 5)
}

/** One phone's connection: the same face as bridge/peer.js, but every message is locked. */
class PhonePeer {
  constructor(socket, head, { findSecret, onReady }) {
    this.socket = socket
    this.handlers = new Map()
    this.closers = new Set()
    this.closed = false
    this.box = null
    this.ready = false
    this.alive = true
    this.parser = new FrameParser({
      requireMask: true,
      maxMessage: 4096, // until the phone has proved itself
      onMessage: (op, data) => { this.chain = (this.chain || Promise.resolve()).then(() => this._message(op, data, { findSecret, onReady })).catch(() => this.close(1008, "refused")) },
      onControl: (op, data) => { this.alive = true; if (op === OP.PING) this._raw(OP.PONG, data); else if (op === OP.CLOSE) this.close(1000) },
      onError: (code, why) => this.close(code, why),
    })
    socket.setNoDelay(true)
    socket.setTimeout(0)
    socket.on("data", (c) => this.parser.push(c))
    socket.on("end", () => this.close(1000)) // the phone hung up without a goodbye
    socket.on("close", () => this._gone())
    socket.on("error", () => this._gone())
    this.timer = setTimeout(() => { if (!this.ready) this.close(1008, "too slow") }, 15000)
    this.timer.unref?.()
    if (head && head.length) this.parser.push(head)
  }
  _raw(op, data) {
    if (this.closed || this.socket.destroyed) return false
    try { this.socket.write(encodeFrame(op, data)); return true } catch { return false }
  }
  async _message(op, data, { findSecret, onReady }) {
    if (this.closed) return
    this.alive = true
    if (!this.box) {
      const hello = JSON.parse(data.toString("utf8"))
      if (hello.v !== secure.VERSION) { this._raw(OP.TEXT, JSON.stringify({ error: "version" })); return this.close(1008, "version") }
      const who = await findSecret(String(hello.who || ""))
      if (!who) { this._raw(OP.TEXT, JSON.stringify({ error: "unknown" })); return this.close(1008, "unknown") }
      this.who = who
      const { reply, box } = secure.answerHello(hello, who.secret)
      this.box = box
      this._raw(OP.TEXT, JSON.stringify(reply))
      return
    }
    let msg
    try { msg = JSON.parse(this.box.open(data)) } catch {
      if (!this.ready && this.who.onWrong) this.who.onWrong()
      return this.close(1008, "refused")
    }
    if (!this.ready) {
      this.ready = true
      clearTimeout(this.timer)
      this.parser.maxMessage = 16 * 1024 * 1024
      onReady(this)
    }
    if (typeof msg.method !== "string") return
    this._answer(msg) // not awaited: a long request must not hold the others
  }
  async _answer({ id, method, params }) {
    const fn = this.handlers.get(method)
    try {
      if (!fn) throw new Error("This phone may not do that.")
      const result = await fn(params && typeof params === "object" ? params : {})
      if (id != null) this._json({ id, result: result === undefined ? null : result })
    } catch (e) { if (id != null) this._json({ id, error: { message: String((e && e.message) || e) } }) }
  }
  _json(obj) { return !!this.box && !this.closed && this._raw(OP.BINARY, this.box.seal(JSON.stringify(obj))) }
  handle(method, fn) { this.handlers.set(method, fn) }
  notify(method, params = {}) { return this._json({ method, params }) }
  on(event, fn) { if (event === "close") this.closers.add(fn); return () => this.closers.delete(fn) }
  beat() { if (!this.alive) return this.close(1001, "gone"); this.alive = false; this._raw(OP.PING, "") }
  close(code = 1000, why = "") {
    if (!this.closed) this._raw(OP.CLOSE, closePayload(code, why))
    try { this.socket.end() } catch {}
    setTimeout(() => { try { this.socket.destroy() } catch {} }, 200).unref?.()
    this._gone()
  }
  _gone() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    for (const fn of this.closers) { try { fn() } catch {} }
  }
}

class RemoteServer {
  constructor(engine, { port, name, host } = {}) {
    this.host = host || envGet("REMOTE_HOST") || "0.0.0.0"
    this.engine = engine
    this.home = engine.home
    this.file = path.join(this.home, "remote.json")
    this.wantPort = Number.isInteger(port) ? port : PORT
    this.name = String(name || os.hostname() || "BDCoder").slice(0, 60)
    this.peers = new Set()
    this.code = null
    this.live = new Map() // chat -> the words of the step being written now (not saved yet)
    this.work = { queues: new Map(), running: new Set() } // goes on when the phone's screen turns off
    this.load()
  }

  /** The app and a `bdcoder remote` share this file: read it again before using or changing it. */
  load() {
    const saved = readJson(this.file, {})
    const id = this.data && this.data.id
    this.data = { on: saved.on === true, id: /^[0-9a-f]{16}$/.test(saved.id) ? saved.id : id || crypto.randomBytes(8).toString("hex"), devices: (Array.isArray(saved.devices) ? saved.devices : []).filter((d) => d && typeof d.id === "string" && typeof d.key === "string") }
  }

  save() {
    fs.mkdirSync(this.home, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
    try { fs.chmodSync(this.file, 0o600) } catch {}
  }
  changed() { try { this.engine._emit(null, { type: "remote.status", status: this.status() }) } catch {} }

  /** remember: false = only for this run (the CLI); the app's switch stays as it is. */
  async start({ remember = true } = {}) {
    if (this.server) return this.status()
    const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/plain; charset=utf-8", connection: "close" }); res.end("BDCoder phone remote. Open the BDCoder Remote app on your phone.") })
    server.on("upgrade", (req, socket, head) => this._upgrade(req, socket, head))
    server.on("clientError", (_e, s) => { try { s.destroy() } catch {} })
    const listen = (port) => new Promise((resolve, reject) => {
      const bad = (e) => { server.off("listening", good); reject(e) }
      const good = () => { server.off("error", bad); resolve() }
      server.once("error", bad); server.once("listening", good)
      server.listen(port, this.host)
    })
    let last
    for (let i = 0; i < 10; i++) {
      try { await listen(this.wantPort ? this.wantPort + i : 0); last = null; break } catch (e) { last = e; if (e.code !== "EADDRINUSE" && e.code !== "EACCES") break }
    }
    if (last) throw new Error(`The phone remote could not start: ${last.message}`)
    server.on("error", () => {})
    server.unref()
    this.server = server
    this.port = server.address().port
    this._listenForPhones()
    this.offLive = this.engine.on((ev) => this._follow(ev))
    this.beat = setInterval(() => { for (const p of [...this.peers]) p.beat() }, 20000)
    this.beat.unref?.()
    if (remember) { this.load(); this.data.on = true }
    this.save()
    this.changed()
    return this.status()
  }

  /** Answers a phone that asks in the home network where its computer is (its address may have changed). */
  _listenForPhones() {
    if (!this.wantPort) return
    const udp = dgram.createSocket({ type: "udp4", reuseAddr: true })
    udp.on("error", () => { try { udp.close() } catch {} })
    udp.on("message", (m, from) => {
      if (m.length > 100 || m.toString("utf8") !== "bdcoder:where") return
      const answer = Buffer.from(JSON.stringify({ bdcoder: 1, id: this.data.id, name: this.name, port: this.port }))
      udp.send(answer, from.port, from.address, () => {})
    })
    udp.bind(PORT, this.host)
    udp.unref()
    this.udp = udp
  }

  /** remember: false keeps it switched on for the next start (the app is only closing). */
  stop({ remember = true } = {}) {
    for (const p of [...this.peers]) p.close(1001, "off")
    clearInterval(this.beat)
    if (this.offLive) this.offLive()
    this.live.clear()
    try { this.udp && this.udp.close() } catch {}
    try { this.server && this.server.close() } catch {}
    this.server = this.udp = null
    this.port = 0
    this.code = null
    if (remember) { this.load(); this.data.on = false; this.save(); this.changed() }
    return this.status()
  }

  /** A new pairing code: { code, link } where link is what the QR code holds. */
  pairCode() {
    if (!this.server) throw new Error("Turn the phone remote on first.")
    const code = secure.newCode()
    const q = new URLSearchParams({ a: addresses().join(","), p: String(this.port), c: code, i: this.data.id, n: this.name })
    const link = `bdcoder://pair?${q}`
    const shown = { code: secure.showCode(code), until: Date.now() + CODE_MS, link, svg: require("./qr").svg(link) }
    this.code = { until: shown.until, shown, tries: 0, secret: secure.codeSecret(code) }
    return shown
  }
  /** The code that is waiting for a phone now, or null. */
  openCode() { return this.code && Date.now() < this.code.until ? this.code.shown : null }
  forget(id) {
    this.load()
    this.data.devices = this.data.devices.filter((d) => d.id !== id)
    this.save()
    for (const p of [...this.peers]) if (p.device && p.device.id === id) p.close(1008, "removed")
    this.changed()
    return this.status()
  }
  status() {
    const online = new Set([...this.peers].map((p) => p.device && p.device.id))
    this.load()
    return {
      on: !!this.server, port: this.port || 0, name: this.name, addresses: this.server ? addresses() : [],
      devices: this.data.devices.map(({ key, ...d }) => ({ ...d, online: online.has(d.id) })),
    }
  }

  _follow(ev) {
    if (!ev.sessionId || ev.subagentId) return
    if (ev.type === "text.delta" || ev.type === "reasoning.delta") {
      let l = this.live.get(ev.sessionId)
      if (!l) this.live.set(ev.sessionId, (l = { text: "", thinking: "" }))
      l[ev.type === "text.delta" ? "text" : "thinking"] += String(ev.delta || "")
    } else if (ev.type === "text.reset") { const l = this.live.get(ev.sessionId); if (l) l.text = "" }
    else if (/^(step\.start|step\.end|done)$/.test(ev.type)) this.live.delete(ev.sessionId)
  }

  async _secretOf(who) {
    if (who !== "pair") {
      this.load()
      const d = this.data.devices.find((x) => x.id === who)
      return d ? { device: d, secret: Buffer.from(d.key, "base64") } : null
    }
    const c = this.code
    if (!c || Date.now() > c.until) return null
    // counted before the check, so many tries at once cannot get around the limit
    if (++c.tries > MAX_TRIES) { this.code = null; return null }
    return { pairing: c, secret: await c.secret }
  }

  _upgrade(req, socket, head) {
    const h = req.headers
    const refuse = (s) => { try { socket.end(`HTTP/1.1 ${s}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`) } catch {} }
    if (String(req.url).split("?")[0] !== "/remote" || String(h.upgrade || "").toLowerCase() !== "websocket" || !h["sec-websocket-key"]) return refuse("404 Not Found")
    if ([...this.peers].filter((p) => !p.ready).length >= MAX_OPEN) return refuse("503 Busy")
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(h["sec-websocket-key"])}`, "", ""].join("\r\n"))
    const peer = new PhonePeer(socket, null, { findSecret: (who) => this._secretOf(who), onReady: (p) => this._ready(p) })
    this.peers.add(peer)
    peer.on("close", () => { this.peers.delete(peer); if (peer.device) this.changed() })
    if (head && head.length) peer.parser.push(head)
  }

  _ready(peer) {
    peer.handle("remote.hello", () => ({ name: this.name, id: this.data.id, version: require("../../package.json").version }))
    if (peer.who.pairing) {
      // the code is used up now, whatever comes next
      if (this.code !== peer.who.pairing) return peer.close(1008, "used")
      this.code = null
      peer.handle("remote.pair", (p) => {
        if (peer.paired) throw new Error("Already paired.")
        peer.paired = true
        const device = { id: crypto.randomBytes(8).toString("hex"), name: String(p.name || "Phone").replace(/[\x00-\x1f]/g, "").slice(0, 60) || "Phone", key: crypto.randomBytes(32).toString("base64"), addedAt: Date.now(), lastSeen: Date.now() }
        this.load()
        this.data.devices.push(device)
        this.save()
        this.changed()
        return { device: device.id, key: device.key, computer: { id: this.data.id, name: this.name } }
      })
      return
    }
    const device = this.data.devices.find((d) => d.id === peer.who.device.id)
    if (!device) return peer.close(1008, "removed")
    peer.device = device
    device.lastSeen = Date.now()
    this.save()
    this._serve(peer)
    this.changed()
  }

  /** The projects of the app's sidebar; without that list, the folders of the chats. */
  projects() {
    const chats = this.engine.listSessions()
    const list = []
    const add = (dir, name) => { if (dir && !list.some((p) => same(p.dir, dir))) list.push({ dir, name: name || path.basename(dir) || dir, chats: 0, updated: 0, busy: false }) }
    const saved = readJson(path.join(this.home, "workspaces-backup.json"), {}).workspaces
    for (const w of Array.isArray(saved) ? saved : []) if (w && typeof w.dir === "string") add(w.dir, w.name)
    if (!list.length) for (const s of chats) add(s.dir)
    for (const s of chats) {
      const p = list.find((x) => same(x.dir, s.dir))
      if (!p) continue
      p.chats++
      p.updated = Math.max(p.updated, s.updatedAt || 0)
      if (this.engine.isBusy(s.id)) p.busy = true
    }
    return list
  }
  /** Only chats and folders of the shown projects can be used from the phone. */
  _allowedDir(dir) {
    const p = this.projects().find((x) => same(x.dir, String(dir || "")))
    if (!p) throw new Error("That project is not in BDCoder on the computer.")
    return p.dir
  }

  /** The model a new chat starts with: the app's pick, else the newest chat's, else the first that is ready. */
  _model() {
    let pick = ""
    try { pick = (this.defaultModel && this.defaultModel()) || "" } catch {}
    const last = this.engine.listSessions()[0]
    const ready = this.engine.listProfiles().find((p) => !p.disabled && p.model && (p.hasKey || p.noAuth))
    return pick || (last && last.profile) || (ready && ready.id) || ""
  }

  _serve(peer) {
    const engine = this.engine
    // the chat operations of the editor bridge, but only the ones on the list
    const face = {
      handle: (method, fn) => { if (CHAT_METHODS.has(method)) peer.handle(method, fn) },
      notify: (method, params) => (method === "agent.event" ? peer.notify(method, params) : false),
      on: (event, fn) => peer.on(event, fn),
    }
    attachAgent(face, { engine, info: { id: `phone_${peer.device.id}` }, work: this.work })
    engine.showsVisuals = true // the phone draws show_visual previews itself
    const models = peer.handlers.get("agent.models")
    peer.handle("agent.models", () => ({ ...models(), current: this._model() }))
    const inner = (name) => peer.handlers.get(name)
    const open = inner("agent.open"), create = inner("agent.create"), prompt = inner("agent.prompt")
    const checkChat = (id) => this._allowedDir(engine.getSession(String(id || "")).dir)

    peer.handle("remote.projects", () => this.projects())
    peer.handle("remote.chats", (p) => {
      const dir = this._allowedDir(p.dir)
      return engine.listSessions().filter((s) => same(s.dir, dir)).slice(0, 200).map((s) => ({ id: s.id, title: s.title || "New session", updated: s.updatedAt || 0, busy: engine.isBusy(s.id) }))
    })
    peer.handle("agent.open", async (p) => {
      checkChat(p.sessionId)
      const chat = await open(p)
      // a long chat: the newest part first, more when the phone asks
      const want = Math.max(20, Math.min(2000, Number(p.last) || 60))
      return { ...chat, more: Math.max(0, chat.items.length - want), live: chat.busy ? this.live.get(chat.id) || null : null, items: chat.items.slice(-want) }
    })
    peer.handle("agent.create", async (p) => {
      const profile = String(p.profile || "") || this._model()
      if (!profile) throw new Error("Add a model in BDCoder on the computer first.")
      const chat = await create({ dir: this._allowedDir(p.dir), profile, access: ["ask", "full"].includes(p.access) ? p.access : "auto" })
      engine._emit(chat.id, { type: "remote.created", title: chat.title, dir: chat.dir })
      return chat
    })
    peer.handle("agent.prompt", (p) => {
      checkChat(p.sessionId)
      const text = String(p.text || "")
      if (text.trim()) engine._emit(String(p.sessionId), { type: "remote.prompt", text, queued: engine.isBusy(String(p.sessionId)), device: peer.device.name })
      return prompt(p)
    })
    for (const name of ["agent.stop", "agent.model", "agent.mode", "agent.rename"]) {
      const fn = inner(name)
      peer.handle(name, async (p) => {
        checkChat(p.sessionId)
        const r = await fn(p)
        if (name === "agent.model" || name === "agent.rename") engine._emit(String(p.sessionId), { type: "remote.changed", what: name.slice(6), title: r.title, profile: r.profile })
        return r
      })
    }

    // Small news about every chat: the lists stay right and the phone can notify.
    const off = engine.on((ev) => {
      if (!ev || !ev.sessionId || ev.subagentId) return
      const what = { "run.start": "started", done: "done", "permission.ask": "permission", "question.ask": "question", "remote.created": "created" }[ev.type]
      if (!what) return
      let s
      try { s = engine.getSession(ev.sessionId); if (s.kind === "subagent" || s.parentId) return; this._allowedDir(s.dir) } catch { return }
      peer.notify("remote.news", { what, sessionId: s.id, title: s.title, dir: s.dir, ...(ev.reason ? { reason: ev.reason } : {}), ...(ev.tool ? { tool: ev.tool } : {}) })
    })
    peer.on("close", off)
  }
}

module.exports = { RemoteServer, PhonePeer, addresses, PORT, CHAT_METHODS }
