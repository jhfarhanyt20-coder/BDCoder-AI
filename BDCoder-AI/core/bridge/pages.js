"use strict"
// Data behind the BDCoder Settings pages an editor shows (Tether agent
// channel: agent.page / agent.pageAction, ide/PROTOCOL.md §6). Each page reads
// BDCoder's own stores through their existing helpers; actions are a fixed
// list. Keys can be saved (write-only) but are never read back.
const path = require("path")
const settings = require("./settings")

const PAGES = ["general", "appearance", "model-settings", "browser-use", "computer-use", "keyboard", "memory", "subagents", "connectors", "schedules", "phone", "marketplace", "plugins", "mcp", "skills", "commands", "hooks", "usage", "privacy", "app-updates"]

function safe(fn, fallback) { try { const v = fn(); return v === undefined ? fallback : v } catch { return fallback } }
async function safeAsync(fn, fallback) { try { return await fn() } catch { return fallback } }

async function pageData(engine, page, { directory } = {}) {
  if (!PAGES.includes(page)) throw new Error(`Unknown settings page "${page}".`)
  const home = engine.home
  const { createControl } = require("../control")
  const control = createControl(engine)
  const call = (action, args = {}) => control.call(action, { directory, ...args })
  const base = { page, settings: settings.readSettings({ home, engine }) }
  let version = ""
  try { version = require("../../package.json").version } catch {}
  switch (page) {
    case "general":
      return { ...base, trusted: safe(() => require("../harness/trust").trustedProjects(home), []) }
    case "model-settings": {
      const profiles = engine.listProfiles().map((p) => ({
        id: p.id, name: p.name || p.label || p.id, model: p.model || "", models: (p.models || []).map((m) => m && m.id).filter(Boolean),
        format: p.format || "", baseURL: p.baseURL || "", disabled: !!p.disabled, hasKey: !!p.hasKey, noAuth: !!p.noAuth,
      }))
      const groups = safe(() => require("../llm/groups").listGroups(home).map((g) => ({ id: g.id, name: g.name || g.id, models: g.models || [] })), [])
      return { ...base, profiles, groups }
    }
    case "browser-use":
      return { ...base, websearch: safe(() => require("../tools/websearch").status(home), null) }
    case "computer-use":
      return { ...base, platform: process.platform }
    case "keyboard":
      return { ...base, keybindings: safe(() => require("../keybindings").loadKeybindings(home, "app"), []) }
    case "memory":
      return { ...base, memory: await safeAsync(() => call("memory.list"), { file: path.join(home, "memories.json"), entries: [] }) }
    case "subagents":
      return { ...base, agents: await safeAsync(() => call("agents.list"), []) }
    case "connectors": {
      const store = require("../connectors/store")
      return { ...base, connectors: ["github", "facebook"].map((id) => ({ id, ...(safe(() => store.get(id, home), null) || { connected: false }) })).map(({ token, accessToken, ...rest }) => rest) }
    }
    case "schedules":
      return { ...base, schedules: await safeAsync(() => call("schedules.list"), []) }
    case "phone":
      return { ...base, phone: await call("remote.status"), pairing: await call("remote.shown") }
    case "plugins":
    case "hooks":
      return { ...base, extensions: await safeAsync(() => call("extensions.list"), []), folder: path.join(home, "extensions") }
    case "mcp":
      return { ...base, servers: await safeAsync(() => call("mcp.list"), []), file: path.join(home, "mcp.json") }
    case "skills":
      return { ...base, skills: await safeAsync(() => call("skills.list"), []) }
    case "commands":
      return { ...base, recipes: await safeAsync(() => call("recipes.list"), []), folder: path.join(home, "recipes") }
    case "usage":
      return { ...base, usage: await safeAsync(() => call("usage.get", { all: true }), null) }
    case "app-updates":
      return { ...base, version }
    default:
      return { ...base, version }
  }
}

/** The fixed list of things a settings page may change. */
async function pageAction(engine, action, args = {}, { directory } = {}) {
  const home = engine.home
  const { createControl } = require("../control")
  const control = createControl(engine)
  const call = (name, extra = {}) => control.call(name, { directory, ...extra })
  const a = args && typeof args === "object" ? args : {}
  switch (action) {
    case "setting": return { value: settings.writeSetting({ home, engine }, a.id, a.value) }
    case "providerKey": {
      // Write-only: the key goes to BDCoder's encrypted key store and is never returned.
      const r = await call("profiles.key", { id: String(a.id || ""), key: String(a.key || "") })
      return { saved: r.saved }
    }
    case "websearchKey": {
      const ws = require("../tools/websearch")
      const key = String(a.key || "").trim()
      if (key && !/^[ -~]+$/.test(key)) throw new Error("The key contains invalid characters. Paste the exact key from the search provider.")
      ws.setKey(String(a.backend || ""), key, home)
      return ws.status(home)
    }
    case "trustRevoke": return { revoked: require("../harness/trust").revokeProject(String(a.directory || ""), home) }
    case "memoryAdd": return call("memory.add", { text: String(a.text || "") })
    case "memoryRemove": return call("memory.remove", { id: String(a.id || "") })
    case "scheduleEnable": return call("schedules.enable", { id: String(a.id || ""), enabled: a.enabled !== false })
    case "phoneOn": return call("remote.on")
    case "phoneOff": return call("remote.off")
    case "phoneCode": return call("remote.code")
    case "phoneForget": return call("remote.forget", { id: String(a.id || "") })
    case "mcpAdd": {
      // "npx -y @scope/server --flag" -> ["npx", "-y", "@scope/server", "--flag"] (quotes keep spaces)
      const command = Array.isArray(a.command) ? a.command.map(String) : String(a.command || "").match(/"[^"]*"|'[^']*'|\S+/g)
      return call("mcp.add", { name: String(a.name || ""), type: a.type === "remote" ? "remote" : "local", ...(a.type === "remote" ? { url: String(a.url || "") } : { command: (command || []).map((x) => x.replace(/^(["'])(.*)\1$/, "$2")) }), global: a.global === true })
    }
    case "mcpRemove": return call("mcp.remove", { name: String(a.name || ""), global: a.global === true })
    case "skillsImport": return call("skills.import", { source: String(a.source || ""), global: a.global === true })
    case "extensionsReload": return call("extensions.reload")
    default: throw new Error(`Unknown settings action "${action}".`)
  }
}

module.exports = { PAGES, pageData, pageAction }
