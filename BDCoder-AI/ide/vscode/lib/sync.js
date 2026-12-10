"use strict"
// Two-way sync between VS Code Settings and BDCoder's own settings (through
// the engine: agent.settings.get / agent.settings.set / agent.settings
// notifications). BDCoder's stores stay the source of truth; a change made in
// VS Code while BDCoder was not connected is written when it connects.
const map = require("./settings-map")

const PENDING_KEY = "bdcoder.settings.pending"

class SettingsSync {
  /** deps: { vscode, client, memento, log } */
  constructor(deps) {
    this.d = deps
    this.vs = deps.vscode
    this.snapshot = null
    this.applying = 0
    deps.client.on("connected", () => { if (deps.client.agent) this.pull().catch((e) => this.log("settings: " + e.message)) })
    deps.client.on("settings", (snap) => { if (snap) this.applyFromBDCoder(snap).catch(() => {}) })
  }
  log(t) { try { this.d.log && this.d.log(t) } catch {} }
  cfg() { return this.vs.workspace.getConfiguration() }
  read(key) { return this.cfg().get(key) }

  pending() { return (this.d.memento && this.d.memento.get(PENDING_KEY, [])) || [] }
  setPending(list) { if (this.d.memento) return this.d.memento.update(PENDING_KEY, [...new Set(list)]) }

  /** On connect: write what changed offline, then show BDCoder's values. */
  async pull() {
    const keys = this.pending()
    if (keys.length) {
      const res = await this.d.client.call("settings.get")
      this.snapshot = res.settings
      await this.push((k) => keys.includes(k))
      await this.setPending([])
    }
    const res = await this.d.client.call("settings.get")
    await this.applyFromBDCoder(res.settings)
  }

  /** BDCoder -> VS Code (only keys whose value differs). */
  async applyFromBDCoder(snap) {
    this.snapshot = { ...(this.snapshot || {}), ...snap }
    const updates = map.updatesFromBDCoder(snap, (k) => this.read(k))
    if (!updates.length) return []
    this.applying++
    try {
      for (const u of updates) await this.cfg().update(u.key, u.value, this.vs.ConfigurationTarget.Global)
    } finally { this.applying-- }
    return updates
  }

  /** VS Code -> BDCoder for keys the change affects. */
  async push(affects) {
    const writes = map.writesToBDCoder(affects, (k) => this.read(k), this.snapshot || {})
    if (!writes.length) return []
    if (!this.d.client.connected || !this.d.client.agent) {
      await this.setPending([...this.pending(), ...writes.map((w) => w.key)])
      return []
    }
    const done = []
    for (const w of writes) {
      try {
        const r = await this.d.client.call("settings.set", { id: w.id, value: w.value })
        this.snapshot = { ...(this.snapshot || {}), [w.id]: r.value }
        done.push(w)
        // BDCoder may have cleaned the value (e.g. a number range): show what it kept.
        const shown = map.toVscode(map.BY_ID.get(w.id), r.value)
        if (JSON.stringify(shown) !== JSON.stringify(this.read(w.key))) {
          this.applying++
          try { await this.cfg().update(w.key, shown, this.vs.ConfigurationTarget.Global) } finally { this.applying-- }
        }
      } catch (e) {
        this.vs.window.showWarningMessage(`BDCoder setting not saved: ${e.message}`)
        const back = this.snapshot && map.toVscode(map.BY_ID.get(w.id), this.snapshot[w.id])
        if (back !== undefined) {
          this.applying++
          try { await this.cfg().update(w.key, back, this.vs.ConfigurationTarget.Global) } finally { this.applying-- }
        }
      }
    }
    return done
  }

  /** workspace.onDidChangeConfiguration handler. */
  onDidChange(e) {
    if (this.applying) return Promise.resolve([])
    return this.push((k) => e.affectsConfiguration(k))
  }
}

module.exports = { SettingsSync, PENDING_KEY }
