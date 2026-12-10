"use strict"
// Tether: the local bridge between BDCoder and code editors (VS Code first).
// A WebSocket server written on Node's http "upgrade" event (no ws package),
// bound to 127.0.0.1 on a random port, guarded by a per-session token. The
// token is an HMAC of a random nonce under a secret that never leaves this
// process; it is written only into the owner-only lock file
// <home>/ide/<port>.json that an editor reads to find this BDCoder.
// Protocol: ide/PROTOCOL.md (editor-neutral JSON-RPC 2.0).
const crypto = require("crypto")
const fs = require("fs")
const http = require("http")
const path = require("path")
const { acceptKey } = require("./frames")
const { Peer } = require("./peer")

const PROTOCOL = 1
const MAX_SELECTION = 200 * 1024

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" }
}

function lockDir(home) { return path.join(home, "ide") }

/** Every live Tether lock file (dead owners are removed). */
function listLocks(home) {
  const dir = lockDir(home)
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)) } catch { return [] }
  const out = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const lock = JSON.parse(fs.readFileSync(file, "utf8"))
      if (!pidAlive(lock.pid)) { try { fs.unlinkSync(file) } catch {} ; continue }
      out.push({ ...lock, file })
    } catch {}
  }
  return out
}

const norm = (p) => {
  const r = path.resolve(String(p || ""))
  return process.platform === "win32" ? r.toLowerCase() : r
}
function inside(root, file) {
  const a = norm(root), b = norm(file)
  if (a === b) return true
  const rel = path.relative(a, b)
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel)
}

class TetherServer {
  /**
   * @param {{home:string, workspaces?:string[], app?:string, version?:string, onEvent?:Function}} opts
   */
  constructor(opts = {}) {
    this.home = opts.home
    this.workspaces = (opts.workspaces || []).map((w) => path.resolve(w))
    this.app = opts.app || "BDCoder"
    this.version = opts.version || ""
    this.onEvent = typeof opts.onEvent === "function" ? opts.onEvent : () => {}
    // Optional agent channel (core/bridge/agent.js): fn(peer, info) registers
    // the agent.* methods on an editor's connection after its hello.
    this.agent = typeof opts.agent === "function" ? opts.agent : null
    this.secret = crypto.randomBytes(32)
    this.nonce = crypto.randomBytes(16).toString("hex")
    this.server = null
    this.port = 0
    this.token = ""
    this.lockFile = ""
    this.peers = new Map() // editorId -> { peer, info }
    this.activeId = null
    this.diffs = new Map() // diffId -> editorId
    this.seq = 0
    this._exitHook = () => this._removeLock()
  }

  _sign(nonce) {
    return crypto.createHmac("sha256", this.secret).update(`tether:${PROTOCOL}:${this.port}:${process.pid}:${nonce}`).digest("hex")
  }
  /** Constant-time check of a presented token. */
  verifyToken(token) {
    const m = /^([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(String(token || ""))
    if (!m || m[1] !== this.nonce) return false
    const want = Buffer.from(this._sign(m[1]), "hex")
    const got = Buffer.from(m[2], "hex")
    return got.length === want.length && crypto.timingSafeEqual(got, want)
  }

  start() {
    if (this.server) return Promise.resolve(this.status())
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        // Only the WebSocket upgrade is served; plain HTTP learns nothing.
        res.writeHead(426, { "Content-Type": "text/plain", Connection: "close" })
        res.end("Upgrade required")
      })
      server.on("upgrade", (req, socket, head) => this._upgrade(req, socket, head))
      server.on("clientError", (_e, socket) => { try { socket.destroy() } catch {} })
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        this.server = server
        this.port = server.address().port
        this.token = `${this.nonce}.${this._sign(this.nonce)}`
        this._writeLock()
        process.on("exit", this._exitHook)
        server.unref?.()
        resolve(this.status())
      })
    })
  }

  stop() {
    for (const [, e] of this.peers) { try { e.peer.close(1001, "BDCoder closed") } catch {} }
    this.peers.clear()
    this.activeId = null
    this._removeLock()
    process.off("exit", this._exitHook)
    const s = this.server
    this.server = null
    if (s) { try { s.close() } catch {} }
  }

  _lockData() {
    return {
      app: this.app, version: this.version, protocol: PROTOCOL,
      port: this.port, token: this.token, pid: process.pid, agent: !!this.agent,
      workspaceFolders: this.workspaces,
      editors: this.editors().map(({ id, kind, name, workspaceFolders }) => ({ id, kind, name, workspaceFolders })),
    }
  }
  _writeLock() {
    if (!this.port || !this.home) return
    const dir = lockDir(this.home)
    fs.mkdirSync(dir, { recursive: true })
    this.lockFile = path.join(dir, `${this.port}.json`)
    const tmp = this.lockFile + ".tmp"
    fs.writeFileSync(tmp, JSON.stringify(this._lockData(), null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.lockFile)
    try { fs.chmodSync(this.lockFile, 0o600) } catch {}
  }
  _removeLock() { if (this.lockFile) { try { fs.unlinkSync(this.lockFile) } catch {} } }

  setWorkspaces(list) {
    const next = [...new Set((list || []).filter(Boolean).map((w) => path.resolve(w)))]
    if (JSON.stringify(next) === JSON.stringify(this.workspaces)) return
    this.workspaces = next
    if (this.server) this._writeLock()
  }
  addWorkspace(dir) { if (dir && !this.workspaces.some((w) => norm(w) === norm(dir))) this.setWorkspaces([...this.workspaces, dir]) }

  _refuse(socket, code, text) {
    try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`) } catch {}
    setTimeout(() => { try { socket.destroy() } catch {} }, 100).unref?.()
  }

  _upgrade(req, socket, head) {
    const h = req.headers
    const url = String(req.url || "").split("?")[0]
    if (req.method !== "GET" || url !== "/tether") return this._refuse(socket, 404, "Not Found")
    if (String(h.upgrade || "").toLowerCase() !== "websocket" || !/upgrade/i.test(String(h.connection || ""))) return this._refuse(socket, 400, "Bad Request")
    if (String(h["sec-websocket-version"] || "") !== "13" || !h["sec-websocket-key"]) return this._refuse(socket, 426, "Upgrade Required")
    // Browser pages send an Origin; an editor's extension host does not. Any
    // page (any origin) is refused, so a website cannot reach the bridge.
    if (h.origin !== undefined) return this._refuse(socket, 403, "Forbidden")
    // DNS-rebinding guard: the Host must be this loopback address and port.
    const host = String(h.host || "").toLowerCase()
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return this._refuse(socket, 403, "Forbidden")
    if (!this.verifyToken(h["x-tether-token"])) return this._refuse(socket, 401, "Unauthorized")
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${acceptKey(h["sec-websocket-key"])}`,
      "", "",
    ].join("\r\n"))
    const peer = new Peer(socket, { role: "server", head })
    this._attach(peer)
  }

  _attach(peer) {
    const id = `ed_${Date.now().toString(36)}${(++this.seq).toString(36)}`
    const info = { id, kind: "editor", name: "Editor", version: "", workspaceFolders: [], connectedAt: Date.now(), selection: null, activeFile: null, diagnostics: {}, ready: false }
    this.peers.set(id, { peer, info })
    peer.handle("hello", (p) => {
      info.kind = String(p.editor || p.kind || "editor").slice(0, 40)
      info.name = String(p.name || info.kind).slice(0, 80)
      info.version = String(p.version || "").slice(0, 40)
      info.workspaceFolders = (Array.isArray(p.workspaceFolders) ? p.workspaceFolders : []).slice(0, 20).map((w) => path.resolve(String(w)))
      const first = !info.ready
      info.ready = true
      if (!this.activeId || !this.peers.has(this.activeId)) this.activeId = id
      this._writeLock()
      this._event({ type: "tether.connected", editor: this._public(info) })
      let agent = false
      if (this.agent) {
        if (first) { try { this.agent(peer, info); info.agent = true } catch {} }
        agent = info.agent === true
      }
      return { app: this.app, version: this.version, protocol: PROTOCOL, editorId: id, workspaceFolders: this.workspaces, agent }
    })
    peer.handle("selection", (p) => {
      const text = String(p.text || "")
      info.selection = p.file ? {
        file: path.resolve(String(p.file)),
        range: normRange(p.range),
        text: text.length > MAX_SELECTION ? text.slice(0, MAX_SELECTION) : text,
        truncated: text.length > MAX_SELECTION,
        languageId: p.languageId ? String(p.languageId).slice(0, 40) : undefined,
        time: Date.now(),
      } : null
      if (info.selection) info.activeFile = info.selection.file
      this.activeId = id
      this._event({ type: "tether.selection", editorId: id, file: info.selection && info.selection.file, range: info.selection && info.selection.range, empty: !text })
      return { ok: true }
    })
    peer.handle("openFile", (p) => {
      // The editor's "Open in BDCoder": the file (and line) the user points at.
      if (!p.file) throw new Error("openFile needs a file")
      info.activeFile = path.resolve(String(p.file))
      this.activeId = id
      this._event({ type: "tether.openFile", editorId: id, file: info.activeFile, line: Number(p.line) || undefined, text: p.text ? String(p.text).slice(0, MAX_SELECTION) : undefined })
      return { ok: true }
    })
    peer.handle("diagnostics", (p) => {
      const list = Array.isArray(p.diagnostics) ? p.diagnostics.slice(0, 500) : []
      if (p.file) info.diagnostics[path.resolve(String(p.file))] = list.map((d) => ({
        range: normRange(d.range), severity: String(d.severity || "error").slice(0, 12),
        message: String(d.message || "").slice(0, 2000), source: d.source ? String(d.source).slice(0, 40) : undefined,
      }))
      const files = Object.keys(info.diagnostics)
      if (files.length > 200) delete info.diagnostics[files[0]]
      this._event({ type: "tether.diagnostics", editorId: id, file: p.file ? path.resolve(String(p.file)) : null, count: list.length })
      return { ok: true }
    })
    peer.handle("ping", () => ({ pong: Date.now() }))
    peer.on("close", () => {
      this.peers.delete(id)
      for (const [d, e] of this.diffs) if (e === id) this.diffs.delete(d)
      if (this.activeId === id) this.activeId = this.peers.size ? [...this.peers.keys()].pop() : null
      if (this.server) this._writeLock()
      this._event({ type: "tether.disconnected", editorId: id, name: info.name })
    })
  }

  _event(ev) { try { this.onEvent(ev) } catch {} }
  _public(info) {
    return { id: info.id, kind: info.kind, name: info.name, version: info.version, workspaceFolders: info.workspaceFolders, connectedAt: info.connectedAt, activeFile: info.activeFile, active: info.id === this.activeId, hasSelection: !!(info.selection && info.selection.text) }
  }
  editors() { return [...this.peers.values()].filter((e) => e.info.ready).map((e) => this._public(e.info)) }

  /** The editor to talk to for a folder: the active one if it covers it, else any that does. */
  editorFor(dir) {
    const ready = [...this.peers.values()].filter((e) => e.info.ready)
    if (!ready.length) return null
    const covers = (e) => !dir || !e.info.workspaceFolders.length || e.info.workspaceFolders.some((w) => inside(w, dir) || inside(dir, w))
    const active = ready.find((e) => e.info.id === this.activeId)
    if (active && covers(active)) return active
    return ready.find(covers) || null
  }
  attach(editorId) {
    const e = this.peers.get(editorId)
    if (!e || !e.info.ready) throw new Error(`No connected editor ${editorId}`)
    this.activeId = editorId
    this._event({ type: "tether.active", editorId })
    return this._public(e.info)
  }
  selection(dir) {
    const e = this.editorFor(dir)
    return e && e.info.selection ? { ...e.info.selection, editorId: e.info.id, editor: e.info.name } : null
  }
  diagnosticsFor(dir) {
    const e = this.editorFor(dir)
    return e ? { ...e.info.diagnostics } : {}
  }

  /**
   * Show a proposed file change in the editor's diff view. Resolves
   * { accepted:boolean, editorId } once the user decides there, or null when
   * no editor covers that file. cancel() closes the diff on the editor side.
   */
  openDiff({ file, before = "", after = "", title, dir, tool } = {}) {
    const e = this.editorFor(dir || path.dirname(String(file || "")))
    if (!e) return null
    const diffId = `diff_${Date.now().toString(36)}${(++this.seq).toString(36)}`
    this.diffs.set(diffId, e.info.id)
    const promise = e.peer.request("openDiff", { diffId, file: path.resolve(String(file)), before: String(before), after: String(after), title: title || `BDCoder: ${path.basename(String(file))}`, tool })
      .then((r) => ({ accepted: !!(r && r.accepted), editorId: e.info.id }))
      .catch(() => null)
      .finally(() => this.diffs.delete(diffId))
    return { diffId, editorId: e.info.id, promise, cancel: () => { if (this.diffs.has(diffId)) { this.diffs.delete(diffId); e.peer.notify("closeDiff", { diffId }) } } }
  }
  openFile(file, line, dir) {
    const e = this.editorFor(dir || path.dirname(String(file || "")))
    if (!e) return false
    return e.peer.request("openFile", { file: path.resolve(String(file)), line: Number(line) || undefined }, { timeoutMs: 10000 }).then(() => true).catch(() => false)
  }
  showMessage(text, level = "info", dir) {
    const e = this.editorFor(dir)
    if (!e) return false
    return e.peer.notify("showMessage", { level: ["info", "warning", "error"].includes(level) ? level : "info", text: String(text).slice(0, 2000) })
  }
  status() {
    return { running: !!this.server, port: this.port, lockFile: this.lockFile, workspaceFolders: this.workspaces, editors: this.editors(), activeEditor: this.activeId }
  }
}

function normRange(r) {
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0))
  if (!r || typeof r !== "object") return null
  const s = r.start || {}, e = r.end || {}
  return { start: { line: n(s.line), character: n(s.character) }, end: { line: n(e.line), character: n(e.character) } }
}

module.exports = { TetherServer, listLocks, lockDir, pidAlive, inside, PROTOCOL }
