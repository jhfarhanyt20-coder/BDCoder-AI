"use strict"
// Tether peer: JSON-RPC 2.0 over one WebSocket connection, either side.
// Shared by BDCoder (server side) and the editor extension (client side);
// ide/vscode/lib/peer.js is an identical copy (checked by test/bridge-test.cjs).
const crypto = require("crypto")
const http = require("http")
const { OP, encodeFrame, FrameParser, closePayload } = require("./frames")

class Peer {
  /** role "server": frames from the other side must be masked; "client": ours are. */
  constructor(socket, { role = "server", head = null } = {}) {
    this.socket = socket
    this.role = role
    this.seq = 0
    this.waiting = new Map()
    this.handlers = new Map()
    this.listeners = new Map()
    this.closed = false
    this.parser = new FrameParser({
      requireMask: role === "server",
      forbidMask: role === "client",
      onMessage: (op, data) => this._message(op, data),
      onControl: (op, data) => this._control(op, data),
      onError: (code, reason) => this.close(code, reason),
    })
    socket.setNoDelay?.(true)
    socket.on("data", (chunk) => this.parser.push(chunk))
    socket.on("close", () => this._gone())
    socket.on("error", () => this._gone())
    if (head && head.length) this.parser.push(head)
  }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, new Set()); this.listeners.get(event).add(fn); return () => this.listeners.get(event).delete(fn) }
  _fire(event, ...args) { for (const fn of this.listeners.get(event) || []) { try { fn(...args) } catch {} } }
  /** Answer requests for `method` with fn(params) (sync or async). */
  handle(method, fn) { this.handlers.set(method, fn) }
  _raw(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false
    try { this.socket.write(encodeFrame(opcode, payload, { mask: this.role === "client" })); return true } catch { return false }
  }
  _json(obj) { return this._raw(OP.TEXT, JSON.stringify(obj)) }
  /** A JSON-RPC notification (no answer). */
  notify(method, params = {}) { return this._json({ jsonrpc: "2.0", method, params }) }
  /** A JSON-RPC request; resolves with the result, rejects with the error. */
  request(method, params = {}, { timeoutMs = 0 } = {}) {
    if (this.closed) return Promise.reject(new Error("Tether connection is closed"))
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null }
      if (timeoutMs > 0) entry.timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method} timed out`)) }, timeoutMs)
      this.waiting.set(id, entry)
      if (!this._json({ jsonrpc: "2.0", id, method, params })) { this.waiting.delete(id); reject(new Error("Tether connection is closed")) }
    })
  }
  async _message(op, data) {
    if (op !== OP.TEXT) return
    let msg
    try { msg = JSON.parse(data.toString("utf8")) } catch { return this._json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) }
    if (!msg || typeof msg !== "object") return
    if (msg.method === undefined && msg.id !== undefined && msg.id !== null) {
      const w = this.waiting.get(msg.id)
      if (!w) return
      this.waiting.delete(msg.id)
      if (w.timer) clearTimeout(w.timer)
      if (msg.error) w.reject(Object.assign(new Error(String(msg.error.message || "Tether error")), { code: msg.error.code }))
      else w.resolve(msg.result)
      return
    }
    if (typeof msg.method !== "string") return
    const isRequest = msg.id !== undefined && msg.id !== null
    const fn = this.handlers.get(msg.method)
    this._fire("message", msg.method, msg.params || {}, isRequest)
    if (!isRequest) { if (fn) { try { await fn(msg.params || {}, this) } catch {} } return }
    if (!fn) return this._json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } })
    try {
      const result = await fn(msg.params || {}, this)
      this._json({ jsonrpc: "2.0", id: msg.id, result: result === undefined ? null : result })
    } catch (e) {
      this._json({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e && e.message || e) } })
    }
  }
  _control(op, data) {
    if (op === OP.PING) this._raw(OP.PONG, data)
    else if (op === OP.CLOSE) {
      if (!this.closed) { this._raw(OP.CLOSE, data.length >= 2 ? data.subarray(0, 2) : closePayload(1000)); this.closed = true }
      this.socket.end()
      this._gone()
    }
  }
  ping() { return this._raw(OP.PING, "") }
  close(code = 1000, reason = "") {
    if (!this.closed) { this._raw(OP.CLOSE, closePayload(code, reason)); this.closed = true }
    try { this.socket.end() } catch {}
    setTimeout(() => { try { this.socket.destroy() } catch {} }, 200).unref?.()
    this._gone()
  }
  _gone() {
    if (this._ended) return
    this._ended = true
    this.closed = true
    for (const [, w] of this.waiting) { if (w.timer) clearTimeout(w.timer); w.reject(new Error("Tether connection closed")) }
    this.waiting.clear()
    this._fire("close")
  }
}

/**
 * Open a client connection to a Tether server: an HTTP upgrade to 127.0.0.1
 * with the token header. Resolves with a client Peer.
 */
function connectClient({ port, token, host = "127.0.0.1", headers = {}, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64")
    const req = http.request({
      host, port, path: "/tether", method: "GET",
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key, "X-Tether-Token": token, ...headers },
      timeout: timeoutMs,
    })
    req.on("upgrade", (res, socket, head) => {
      const { acceptKey } = require("./frames")
      if (res.headers["sec-websocket-accept"] !== acceptKey(key)) { socket.destroy(); return reject(new Error("Bad Sec-WebSocket-Accept")) }
      resolve(new Peer(socket, { role: "client", head }))
    })
    req.on("response", (res) => { reject(Object.assign(new Error(`Tether refused the connection (HTTP ${res.statusCode})`), { status: res.statusCode })); res.resume() })
    req.on("timeout", () => req.destroy(new Error("Tether connect timed out")))
    req.on("error", reject)
    req.end()
  })
}

module.exports = { Peer, connectClient }
