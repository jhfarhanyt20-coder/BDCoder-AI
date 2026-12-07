"use strict"
/**
 * Compass client: a small Language Server Protocol client over stdio.
 *
 * JSON-RPC 2.0 messages framed with a Content-Length header, written by hand
 * (no runtime dependency). One client = one language server process for one
 * workspace folder. Every request is bounded by a timeout, so a slow or stuck
 * server can never hang the agent.
 */
const { spawn, spawnSync } = require("child_process")
const { pathToFileURL, fileURLToPath } = require("url")
const fs = require("fs")
const path = require("path")

const DEFAULT_TIMEOUT = 15000
const START_TIMEOUT = 30000
const MAX_BUFFER = 64 * 1024 * 1024

const toUri = (abs) => pathToFileURL(path.resolve(abs)).href
function fromUri(uri) {
  try { return path.normalize(fileURLToPath(String(uri))) } catch { return String(uri || "") }
}

/** Incremental Content-Length frame parser. */
class FrameReader {
  constructor(onMessage) { this.buf = Buffer.alloc(0); this.onMessage = onMessage }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    if (this.buf.length > MAX_BUFFER) { this.buf = Buffer.alloc(0); return }
    for (;;) {
      const end = this.buf.indexOf("\r\n\r\n")
      if (end < 0) return
      const head = this.buf.slice(0, end).toString("ascii")
      const m = /content-length:\s*(\d+)/i.exec(head)
      if (!m) { this.buf = this.buf.slice(end + 4); continue }
      const len = Number(m[1])
      if (this.buf.length < end + 4 + len) return
      const body = this.buf.slice(end + 4, end + 4 + len).toString("utf8")
      this.buf = this.buf.slice(end + 4 + len)
      let msg
      try { msg = JSON.parse(body) } catch { continue }
      try { this.onMessage(msg) } catch {}
    }
  }
}

const frame = (obj) => {
  const body = Buffer.from(JSON.stringify(obj), "utf8")
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body])
}

/** Kill a server and its children (npm shims on Windows start a node child). */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return
  try {
    if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000, stdio: "ignore" })
    else child.kill("SIGTERM")
  } catch {}
  try { child.kill() } catch {}
}

class LspClient {
  /**
   * @param {object} o
   * @param {string} o.command  absolute path or program name
   * @param {string[]} [o.args]
   * @param {string} o.root     workspace folder
   * @param {string} [o.id]     server id (for status)
   * @param {boolean} [o.shell] start through the shell (Windows .cmd shims)
   * @param {object} [o.initializationOptions]
   */
  constructor(o) {
    this.id = o.id || path.basename(o.command)
    this.command = o.command
    this.args = o.args || []
    this.root = path.resolve(o.root)
    this.shell = !!o.shell
    this.env = o.env
    this.initializationOptions = o.initializationOptions
    this.nextId = 1
    this.pending = new Map()
    this.docs = new Map() // uri -> { version, text }
    this.diagnostics = new Map() // uri -> Diagnostic[]
    this.diagWaiters = new Map() // uri -> [resolve]
    this.capabilities = {}
    this.stderr = ""
    this.exited = false
    this.startedAt = 0
    this.lastUsed = 0
  }

  start({ timeout = START_TIMEOUT } = {}) {
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      let child
      try {
        const cmd = this.shell ? `"${this.command}"` : this.command
        child = spawn(cmd, this.args, {
          cwd: this.root,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: this.shell,
          env: { ...process.env, ...(this.env || {}) },
        })
      } catch (e) { reject(e); return }
      this.child = child
      this.startedAt = this.lastUsed = Date.now()
      const reader = new FrameReader((m) => this._onMessage(m))
      child.stdout.on("data", (d) => reader.push(d))
      child.stderr.on("data", (d) => { this.stderr = (this.stderr + d.toString("utf8")).slice(-4000) })
      child.stdin.on("error", () => {})
      child.on("error", (e) => { this.exited = true; this._failAll(e); reject(e) })
      child.on("exit", (code) => {
        this.exited = true
        this._failAll(new Error(`Language server ${this.id} stopped (exit ${code}).${this.stderr ? " " + this.stderr.trim().split(/\r?\n/).slice(-2).join(" ") : ""}`))
        if (this.onExit) try { this.onExit(code) } catch {}
      })
      // A language server never keeps the app or CLI alive by itself.
      try { child.unref(); child.stdout.unref?.(); child.stderr.unref?.(); child.stdin.unref?.() } catch {}
      this.request("initialize", {
        processId: process.pid,
        clientInfo: { name: "BDCoder Compass" },
        rootUri: toUri(this.root),
        rootPath: this.root,
        workspaceFolders: [{ uri: toUri(this.root), name: path.basename(this.root) || this.root }],
        initializationOptions: this.initializationOptions,
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          workspace: { workspaceFolders: true, configuration: true, symbol: { dynamicRegistration: false } },
          textDocument: {
            synchronization: { didSave: false, dynamicRegistration: false },
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            publishDiagnostics: { relatedInformation: false },
            diagnostic: { dynamicRegistration: false },
          },
          window: { workDoneProgress: false },
        },
      }, timeout).then((res) => {
        this.capabilities = (res && res.capabilities) || {}
        this.notify("initialized", {})
        resolve(this)
      }, (e) => { this.stop(); reject(e) })
    })
    this.ready.catch(() => {})
    return this.ready
  }

  _send(obj) {
    if (this.exited || !this.child || !this.child.stdin.writable) throw new Error(`Language server ${this.id} is not running.`)
    this.child.stdin.write(frame(obj))
  }

  _failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err) }
    this.pending.clear()
    for (const list of this.diagWaiters.values()) for (const r of list) r()
    this.diagWaiters.clear()
  }

  _onMessage(m) {
    if (m.id != null && (m.result !== undefined || m.error !== undefined) && m.method === undefined) {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      clearTimeout(p.timer)
      if (m.error) p.reject(new Error(m.error.message || `LSP error ${m.error.code}`))
      else p.resolve(m.result)
      return
    }
    if (m.method && m.id != null) return this._onServerRequest(m)
    if (m.method === "textDocument/publishDiagnostics" && m.params) {
      const uri = String(m.params.uri || "")
      const key = this._key(uri)
      this.diagnostics.set(key, Array.isArray(m.params.diagnostics) ? m.params.diagnostics : [])
      const list = this.diagWaiters.get(key)
      if (list) { this.diagWaiters.delete(key); for (const r of list) r() }
    }
  }

  _onServerRequest(m) {
    let result = null
    if (m.method === "workspace/configuration") result = Array.isArray(m.params?.items) ? m.params.items.map(() => null) : []
    else if (m.method === "workspace/workspaceFolders") result = [{ uri: toUri(this.root), name: path.basename(this.root) }]
    else if (!["window/workDoneProgress/create", "client/registerCapability", "client/unregisterCapability", "window/showMessageRequest", "workspace/diagnostic/refresh", "workspace/semanticTokens/refresh", "workspace/inlayHint/refresh", "workspace/codeLens/refresh"].includes(m.method)) {
      try { this._send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not supported by this client" } }) } catch {}
      return
    }
    try { this._send({ jsonrpc: "2.0", id: m.id, result }) } catch {}
  }

  // Normalised uri key (servers may return file:///c%3A/... for file:///C:/...).
  _key(uri) {
    const p = fromUri(uri)
    return process.platform === "win32" ? p.toLowerCase() : p
  }

  request(method, params, timeout = DEFAULT_TIMEOUT) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        try { this.notify("$/cancelRequest", { id }) } catch {}
        reject(Object.assign(new Error(`${this.id} did not answer ${method} within ${timeout >= 1000 ? Math.round(timeout / 1000) + " s" : timeout + " ms"}.`), { code: "ETIMEDOUT" }))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.lastUsed = Date.now()
      try { this._send({ jsonrpc: "2.0", id, method, params }) } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e) }
    })
  }

  notify(method, params) { this._send({ jsonrpc: "2.0", method, params }) }

  /** Open (or refresh) a document from disk. Returns its uri. */
  openFile(abs, languageId) {
    const uri = toUri(abs)
    const text = fs.readFileSync(abs, "utf8")
    const doc = this.docs.get(uri)
    if (!doc) {
      this.docs.set(uri, { version: 1, text })
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } })
    } else if (doc.text !== text) {
      doc.version++
      doc.text = text
      this.diagnostics.delete(this._key(uri))
      this.notify("textDocument/didChange", { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] })
    }
    this.lastUsed = Date.now()
    return uri
  }

  /** Diagnostics for an open document: pull when supported, else wait for the next push. */
  async fileDiagnostics(uri, timeout = 8000) {
    if (this.capabilities.diagnosticProvider) {
      try {
        const r = await this.request("textDocument/diagnostic", { textDocument: { uri } }, timeout)
        if (r && Array.isArray(r.items)) return r.items
      } catch {}
    }
    const key = this._key(uri)
    if (!this.diagnostics.has(key)) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, timeout)
        const list = this.diagWaiters.get(key) || []
        list.push(() => { clearTimeout(timer); resolve() })
        this.diagWaiters.set(key, list)
      })
    }
    return this.diagnostics.get(key) || []
  }

  async stop() {
    if (this.stopped) return
    this.stopped = true
    if (!this.exited && this.child) {
      try { await this.request("shutdown", null, 2000) } catch {}
      try { this.notify("exit", null) } catch {}
    }
    killTree(this.child)
    this._failAll(new Error(`Language server ${this.id} was stopped.`))
  }

  /** Synchronous kill for process exit. */
  killNow() { this.stopped = true; killTree(this.child) }
}

module.exports = { LspClient, FrameReader, frame, toUri, fromUri, killTree }
