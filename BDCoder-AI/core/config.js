"use strict"
/**
 * User config: <BDCODER_HOME>/config.json (optional; every key has a safe default).
 *
 * {
 *   "configVersion": 1,         // layout version; see core/config-migrate.js (missing = written by 0.3.33 or older)
 *   "compaction": {
 *     "auto": true,             // false = no automatic compaction; /compact and overflow recovery still work
 *     "keep": { "tokens": 0 },  // recent history to keep after a checkpoint; 0 = automatic (today's min(20000, 20%))
 *     "buffer": 0,              // tokens reserved for the reply; 0 = today's maxOutput reserve
 *     "softLimit": 160000,    // past this size the model gets a summary of the older part (the chat stays complete); 0 = only near the model's own limit
 *     "percent": 0,             // the same, as a share of the model's window (20-95); 0 = automatic (softLimit)
 *     "maxRuns": 0,             // automatic compactions allowed per session; 0 = unlimited
 *     "model": null,            // profile id that writes the checkpoint summary; null = the session's own model
 *     "background": false       // prepare the next checkpoint before the threshold is crossed
 *   },
 *   "toolIndex": { "enabled": true, "threshold": 30 }  // Index: defer big tool families past N tools
 * }
 *
 * The file is read on demand (a few hundred bytes) so an edit takes effect on the
 * next prompt without restarting the app. Loading upgrades old files once
 * (with a config.json.bak-v<N> backup), keeps unknown fields, and reports bad
 * values instead of crashing: see core/config-migrate.js.
 */
const fs = require("fs")
const path = require("path")
const { homeDir } = require("./util")
const migrate = require("./config-migrate")

const DEFAULTS = {
  compaction: {
    auto: true,
    keep: { tokens: 0 },
    buffer: 0,
    softLimit: 160000,
    percent: 0,
    maxRuns: 0,
    model: null,
    background: false,
  },
}

const bool = (value, fallback) => (typeof value === "boolean" ? value : fallback)
const count = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

function normalizeCompaction(raw) {
  const value = raw && typeof raw === "object" ? raw : {}
  const keep = value.keep && typeof value.keep === "object" ? value.keep : {}
  return {
    auto: bool(value.auto, DEFAULTS.compaction.auto),
    keep: { tokens: count(keep.tokens) },
    buffer: count(value.buffer),
    softLimit: value.softLimit === undefined || value.softLimit === null ? DEFAULTS.compaction.softLimit : count(value.softLimit),
    percent: count(value.percent) ? Math.min(95, Math.max(20, count(value.percent))) : 0,
    maxRuns: count(value.maxRuns),
    model: value.model ? String(value.model).trim() || null : null,
    background: bool(value.background, DEFAULTS.compaction.background),
  }
}

function configFile(home) {
  return path.join(home || homeDir(), "config.json")
}

/**
 * Full load: migrated document (unknown fields kept), the normalized known
 * settings and the list of problems found. Never throws.
 * options.write = false only reports; nothing on disk changes.
 */
function loadConfig(home, options = {}) {
  const result = migrate.loadConfigFile(configFile(home), options)
  return { ...result, config: { compaction: normalizeCompaction(result.doc && result.doc.compaction) } }
}

/** Problems in config.json as readable lines, for `bdcoder config check` and the app banner. */
function checkConfig(home, options = {}) {
  const result = loadConfig(home, options)
  return {
    file: result.file,
    exists: result.exists,
    configVersion: result.exists && !result.broken && result.doc.configVersion !== undefined ? result.doc.configVersion : null,
    currentVersion: migrate.CONFIG_VERSION,
    migrated: result.migrated,
    broken: result.broken,
    problems: result.problems,
    messages: migrate.formatProblems(result.problems),
    ok: result.problems.length === 0,
  }
}

function readConfig(home) {
  return loadConfig(home).config
}

const compactionConfig = (home) => readConfig(home).compaction

/**
 * Index (deferred tool loading): config.json "toolIndex": { "enabled": true, "threshold": 30 }.
 * Past the threshold, MCP/connector/browser/computer tools are loaded on demand
 * with tool_search. Env BDCODER_TOOL_INDEX=off (CLI --no-index) turns it off.
 */
function toolIndexConfig(home) {
  const doc = migrate.loadConfigFile(configFile(home), { write: false }).doc
  return require("./tools/toolindex").normalize(doc && doc.toolIndex)
}

/** Save a partial toolIndex update, keeping every other key. */
function updateToolIndex(home, patch) {
  const file = configFile(home)
  let raw = migrate.loadConfigFile(file).doc
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {}
  const previous = raw.toolIndex && typeof raw.toolIndex === "object" && !Array.isArray(raw.toolIndex) ? raw.toolIndex : {}
  const change = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {}
  const next = { ...previous }
  if (typeof change.enabled === "boolean") next.enabled = change.enabled
  if (change.threshold !== undefined) {
    const n = Number(change.threshold)
    if (!Number.isInteger(n) || n < 1) throw new Error("toolIndex.threshold needs a whole number of 1 or more.")
    next.threshold = n
  }
  const doc = { configVersion: migrate.CONFIG_VERSION, ...raw, toolIndex: next }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(doc, null, 2), { mode: 0o600 })
  fs.renameSync(temp, file)
  return require("./tools/toolindex").normalize(next, {})
}

/**
 * Persist a partial compaction update without discarding unrelated config keys.
 * The desktop UI uses this so non-technical users never need to edit JSON by
 * hand. The write is atomic: readers see either the old or the complete new
 * file, never a half-written settings document.
 */
function updateCompaction(home, patch) {
  const file = configFile(home)
  // Migrates an old file first (backup kept); a broken file is copied aside
  // before it is replaced, so nothing the user wrote is lost.
  let raw = migrate.loadConfigFile(file).doc
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {}
  const previous = raw.compaction && typeof raw.compaction === "object" && !Array.isArray(raw.compaction)
    ? raw.compaction
    : {}
  const change = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {}
  const merged = {
    ...previous,
    ...change,
    keep: {
      ...(previous.keep && typeof previous.keep === "object" ? previous.keep : {}),
      ...(change.keep && typeof change.keep === "object" ? change.keep : {}),
    },
  }
  const normalized = normalizeCompaction(merged)
  const next = {
    configVersion: migrate.CONFIG_VERSION,
    ...raw,
    compaction: {
      ...previous,
      ...normalized,
      keep: {
        ...(previous.keep && typeof previous.keep === "object" ? previous.keep : {}),
        ...normalized.keep,
      },
    },
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 })
  fs.renameSync(temp, file)
  return normalized
}

module.exports = { DEFAULTS, CONFIG_VERSION: migrate.CONFIG_VERSION, configFile, loadConfig, checkConfig, readConfig, compactionConfig, updateCompaction, normalizeCompaction, toolIndexConfig, updateToolIndex }
