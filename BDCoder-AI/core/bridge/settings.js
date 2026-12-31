"use strict"
// Shared settings an editor may show and change (Tether agent channel,
// ide/PROTOCOL.md §6). Every entry reads and writes BDCoder's own stores
// through their existing helpers, so validation and config.json migration stay
// in one place. Keys and secrets are never part of this list.
//
//   store "config"    <home>/config.json (core/config.js: compaction, toolIndex)
//   store "cli"       <home>/cli.json    (CLI defaults: model, thinking, view)
//   store "composer"  <home>/composer.json (vim keys, voice language)
//   store "websearch" <home>/websearch.json (search backend)
//   store "engine"    the running engine only (Crew switches; not saved)
const fs = require("fs")
const path = require("path")

const THINKING = ["none", "low", "medium", "high"]

const SETTINGS = [
  { id: "model.default", group: "models", type: "string", nullable: true, store: "cli", key: "model", label: "Default model", description: "Provider/model for new chats (the same default the CLI uses). Empty = the app's selected model." },
  { id: "model.thinking", group: "models", type: "enum", nullable: true, values: THINKING, store: "cli", key: "thinking", label: "Thinking level", description: "How hard the model thinks before answering. Empty = the provider's default." },
  { id: "compaction.auto", group: "models", type: "boolean", store: "config", label: "Automatic compaction", description: "Summarize old history when the context window fills up." },
  { id: "compaction.background", group: "models", type: "boolean", store: "config", label: "Prepare compaction early", description: "Prepare the next checkpoint before the threshold is reached." },
  { id: "compaction.keep.tokens", group: "models", type: "integer", min: 0, store: "config", label: "History kept after compaction (tokens)", description: "0 = automatic." },
  { id: "compaction.buffer", group: "models", type: "integer", min: 0, store: "config", label: "Reply reserve (tokens)", description: "Tokens kept free for the reply. 0 = automatic." },
  { id: "compaction.percent", group: "models", type: "integer", min: 0, max: 95, store: "config", label: "Compact at (% of the window)", description: "Share of the model's context window (20-95) at which older messages are summarized for the model. Less = fewer tokens per step. Your chat itself stays complete. 0 = automatic." },
  { id: "compaction.softLimit", group: "models", type: "integer", min: 0, store: "config", label: "Shorten long chats at (tokens)", description: "Past this size the model gets a summary of the older part plus the newest steps, even when it could take more. Your chat itself stays complete. Less = faster and fewer free limits used. 0 = only near the model's own limit." },
  { id: "compaction.maxRuns", group: "models", type: "integer", min: 0, store: "config", label: "Compactions per chat", description: "0 = no limit." },
  { id: "compaction.model", group: "models", type: "string", nullable: true, store: "config", label: "Summary model", description: "Provider that writes the compaction summary. Empty = the chat's own model." },
  { id: "toolIndex.enabled", group: "mcp", type: "boolean", store: "config", label: "Tool index", description: "Load big tool families (MCP, connectors, browser) on demand when there are many tools." },
  { id: "toolIndex.threshold", group: "mcp", type: "integer", min: 1, store: "config", label: "Tool index threshold", description: "Number of tools after which the index is used." },
  { id: "websearch.backend", group: "web", type: "enum", values: ["duckduckgo", "brave", "tavily", "serper", "exa"], store: "websearch", label: "Web search backend", description: "DuckDuckGo needs no key. Keys for the others are kept in BDCoder's key store (BDCoder: Manage keys)." },
  { id: "computer.enabled", group: "permissions", type: "boolean", store: "cli", key: "computerUse", label: "Computer Use", description: "Let the agent use the mouse and keyboard (Windows; every risky action still asks)." },
  { id: "crew.enabled", group: "subagents", type: "boolean", store: "engine", label: "Crew (subagents)", description: "Allow the agent to start helper agents." },
  { id: "crew.maxParallel", group: "subagents", type: "integer", min: 1, max: 16, store: "engine", label: "Crew members at once", description: "How many helpers may run in parallel (1-16)." },
  { id: "composer.vim", group: "keyboard", type: "boolean", store: "composer", label: "Vim keys in the message box", description: "Shared with the app and the CLI." },
  { id: "voice.language", group: "voice", type: "enum", values: ["auto", "bn", "en"], store: "composer", label: "Voice input language", description: "auto, Bangla (bn) or English (en)." },
  { id: "view.thinking", group: "appearance", type: "boolean", store: "cli", key: "reasoning", label: "Show thinking", description: "Show the model's thinking text in the chat." },
  { id: "view.verbose", group: "appearance", type: "boolean", store: "cli", key: "verbose", label: "Show tool details", description: "Open tool steps with their full output." },
]
const BY_ID = new Map(SETTINGS.map((s) => [s.id, s]))

function readJsonFile(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""))
    return v && typeof v === "object" && !Array.isArray(v) ? v : {}
  } catch { return {} }
}
function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, file)
}

/** Check and clean a value for one setting; throws a readable error. */
function coerce(def, value) {
  if (value === undefined || value === null || value === "") {
    if (def.nullable) return null
    if (value === "" && def.type === "string") return ""
    throw new Error(`${def.label} needs a value.`)
  }
  if (def.type === "boolean") {
    if (typeof value !== "boolean") throw new Error(`${def.label} needs true or false.`)
    return value
  }
  if (def.type === "integer") {
    const n = Number(value)
    if (!Number.isInteger(n) || (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) {
      throw new Error(`${def.label} needs a whole number${def.min !== undefined ? ` of ${def.min} or more` : ""}${def.max !== undefined ? ` up to ${def.max}` : ""}.`)
    }
    return n
  }
  if (def.type === "enum") {
    const v = String(value)
    if (!def.values.includes(v)) throw new Error(`${def.label} must be one of: ${def.values.join(", ")}.`)
    return v
  }
  return String(value).trim().slice(0, 300)
}

/** Every shared setting as { id: value }. Never throws for a broken file. */
function readSettings({ home, engine } = {}) {
  const config = require("../config")
  const out = {}
  let compaction = config.DEFAULTS.compaction
  let toolIndex = { enabled: true, threshold: 30 }
  try { compaction = config.compactionConfig(home) } catch {}
  try { toolIndex = config.toolIndexConfig(home) } catch {}
  const cli = readJsonFile(path.join(home, "cli.json"))
  const composer = readJsonFile(path.join(home, "composer.json"))
  const search = readJsonFile(path.join(home, "websearch.json"))
  for (const def of SETTINGS) {
    let v
    if (def.store === "config") {
      if (def.id.startsWith("toolIndex.")) v = toolIndex[def.id.slice(10)]
      else if (def.id === "compaction.keep.tokens") v = compaction.keep && compaction.keep.tokens
      else v = compaction[def.id.slice(11)]
    } else if (def.store === "cli") v = cli[def.key]
    else if (def.store === "composer") v = def.id === "composer.vim" ? composer.vim === true : (composer.voice && composer.voice.language) || "auto"
    else if (def.store === "websearch") v = search.backend
    else if (def.store === "engine" && engine) v = def.id === "crew.enabled" ? engine.subagentsEnabled !== false : engine.crewMaxParallel
    out[def.id] = normalizeRead(def, v)
  }
  return out
}
function normalizeRead(def, v) {
  try { return v === undefined ? defaultOf(def) : coerce(def, v) } catch { return defaultOf(def) }
}
function defaultOf(def) {
  const d = { "compaction.auto": true, "compaction.background": false, "compaction.keep.tokens": 0, "compaction.buffer": 0, "compaction.softLimit": 160000, "compaction.percent": 0, "compaction.maxRuns": 0, "toolIndex.enabled": true, "toolIndex.threshold": 30, "websearch.backend": "duckduckgo", "computer.enabled": true, "crew.enabled": true, "crew.maxParallel": 4, "composer.vim": false, "voice.language": "auto", "view.thinking": false, "view.verbose": false }
  return Object.prototype.hasOwnProperty.call(d, def.id) ? d[def.id] : (def.nullable ? null : "")
}

/** Write one setting through its store's own helper. Returns the new snapshot value. */
function writeSetting({ home, engine } = {}, id, value) {
  const def = BY_ID.get(String(id || ""))
  if (!def) throw new Error(`Unknown BDCoder setting "${id}".`)
  const v = coerce(def, value)
  const config = require("../config")
  if (def.store === "config") {
    if (def.id.startsWith("toolIndex.")) {
      const sub = def.id.slice(10)
      if (engine && typeof engine.setToolIndexConfig === "function") engine.setToolIndexConfig({ [sub]: v })
      else config.updateToolIndex(home, { [sub]: v })
    } else {
      const sub = def.id.slice(11)
      const patch = sub === "keep.tokens" ? { keep: { tokens: v } } : { [sub]: v }
      if (engine && typeof engine.setCompactionConfig === "function") engine.setCompactionConfig(patch)
      else config.updateCompaction(home, patch)
    }
  } else if (def.store === "cli") {
    const file = path.join(home, "cli.json")
    const raw = readJsonFile(file)
    if (v === null) delete raw[def.key]
    else raw[def.key] = v
    writeJsonFile(file, raw)
  } else if (def.store === "composer") {
    if (def.id === "composer.vim") require("../keybindings").setComposer(home, { vim: v })
    else require("../voice").setVoiceConfig(home, { language: v })
  } else if (def.store === "websearch") {
    require("../tools/websearch").setBackend(v, home)
  } else if (def.store === "engine") {
    if (!engine) throw new Error(`${def.label} needs a running BDCoder engine.`)
    if (def.id === "crew.enabled") engine.subagentsEnabled = v
    else { engine.crewMaxParallel = v; if (engine.subagents) engine.subagents.maxParallel = v }
  }
  return readSettings({ home, engine })[def.id]
}

/** Files whose change means "settings changed" (watched by the agent channel). */
const WATCHED_FILES = new Set(["config.json", "cli.json", "composer.json", "websearch.json"])

module.exports = { SETTINGS, readSettings, writeSetting, coerce, WATCHED_FILES, THINKING }
