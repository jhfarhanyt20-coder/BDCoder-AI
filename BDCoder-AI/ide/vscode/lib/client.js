"use strict"
// One connection from VS Code to a BDCoder engine over Tether. It prefers a
// running BDCoder (app or `bdcoder chat`) whose bridge offers the agent channel,
// and otherwise starts `bdcoder ide host` (lib/engine.js) and connects to that.
// The same connection carries the editor side (selection, diffs) and the chat
// side (agent.* requests, agent.event notifications). No vscode API here.
const { EventEmitter } = require("events")

class BDCoderClient extends EventEmitter {
  /**
   * deps: { connectClient, findBridges(home, folders), findEngine(), startEngine(spec, opts),
   *         folders(): string[], home(): string, hello(): object, allowStart(): boolean }
   */
  constructor(deps) {
    super()
    this.deps = deps
    this.peer = null
    this.bridge = null
    this.child = null // engine we started
    this.mode = "off" // "attached" | "started" | "off"
    this.agent = false
    this.connecting = null
    this.closedByUs = false
  }

  get connected() { return !!this.peer }

  /** Connect (once at a time). opts.start: may start an engine when none runs. */
  connect(opts = {}) {
    if (this.peer && (this.agent || !opts.start)) return Promise.resolve(this.status())
    if (this.connecting) {
      // A plain attempt is running and this caller may start an engine: try again after it.
      if (opts.start && !this.connectingStart) return this.connecting.catch(() => {}).then(() => this.connect(opts))
      return this.connecting
    }
    if (this.peer && opts.start && !this.agent) this.disconnect() // an old BDCoder: start our own engine instead
    this.connectingStart = !!opts.start
    this.connecting = this._connect(opts).finally(() => { this.connecting = null; this.connectingStart = false })
    return this.connecting
  }

  async _connect({ start = false } = {}) {
    const d = this.deps
    const folders = d.folders()
    const rows = d.findBridges(d.home(), folders)
    // Bridges with the agent channel first (newer BDCoder), then any for editor features.
    const ordered = [...rows.filter((b) => b.agent === true), ...rows.filter((b) => b.agent !== true)]
    const wantAgent = start && (d.allowStart ? d.allowStart() : true)
    for (const lock of ordered) {
      if (wantAgent && lock.agent !== true && ordered.some((b) => b.agent === true)) continue
      try {
        await this._use({ port: lock.port, token: lock.token }, lock, "attached")
        if (this.agent || !wantAgent) return this.status()
        // An older BDCoder without the agent channel: keep editor features on
        // it only when we may not start our own engine.
        this.disconnect()
      } catch { this.disconnect() }
    }
    if (!wantAgent) return this.status()
    const spec = d.findEngine()
    const started = await d.startEngine(spec, { cwd: folders[0] })
    this.child = started.child
    started.child.on("exit", () => { if (this.child === started.child) { this.child = null; if (this.mode === "started") this.disconnect() } })
    try {
      await this._use({ port: started.port, token: started.token }, { port: started.port, pid: started.pid, version: started.version, app: "BDCoder" }, "started")
    } catch (e) { this.stopEngine(); throw e }
    return this.status()
  }

  async _use(conn, lock, mode) {
    const peer = await this.deps.connectClient(conn)
    this.peer = peer
    this.bridge = lock
    this.mode = mode
    peer.on("close", () => {
      if (this.peer !== peer) return
      this.peer = null; this.bridge = null; this.agent = false; this.mode = "off"
      this.emit("disconnected", { byUs: this.closedByUs })
      this.closedByUs = false
    })
    peer.handle("agent.event", (ev) => this.emit("event", ev))
    peer.handle("agent.voice", (p) => this.emit("voice", p && p.levels))
    peer.handle("agent.settings", (p) => this.emit("settings", p && p.settings))
    this.emit("peer", peer)
    const hello = await peer.request("hello", this.deps.hello(), { timeoutMs: 8000 })
    this.agent = !!(hello && hello.agent)
    this.hello = hello
    this.emit("connected", this.status())
    return hello
  }

  status() {
    return { connected: !!this.peer, mode: this.mode, agent: this.agent, port: this.bridge && this.bridge.port, pid: this.bridge && this.bridge.pid, version: (this.hello && this.hello.version) || (this.bridge && this.bridge.version) || "" }
  }

  request(method, params = {}, opts = {}) {
    if (!this.peer) return Promise.reject(new Error("Not connected to BDCoder."))
    return this.peer.request(method, params, opts)
  }
  notify(method, params = {}) { return this.peer ? this.peer.notify(method, params) : false }

  /** agent.<method>; refuses with a clear message when the engine has no agent channel. */
  call(method, params = {}, opts = {}) {
    if (!this.peer) return Promise.reject(new Error("Not connected to BDCoder."))
    if (!this.agent) return Promise.reject(new Error("This BDCoder is too old to run chats from VS Code. Update the app, or close it so VS Code can start its own engine."))
    return this.peer.request("agent." + method, params, { timeoutMs: 120000, ...opts })
  }

  disconnect() {
    const p = this.peer
    if (p) { this.closedByUs = true; try { p.close(1000, "VS Code") } catch {} }
    this.peer = null; this.bridge = null; this.agent = false; this.mode = "off"
  }
  stopEngine() {
    const c = this.child
    this.child = null
    if (!c) return
    try { c.stdin.end() } catch {}
    setTimeout(() => { try { c.kill() } catch {} }, 3000).unref?.()
  }
  dispose() { this.disconnect(); this.stopEngine(); this.removeAllListeners() }
}

module.exports = { BDCoderClient }
