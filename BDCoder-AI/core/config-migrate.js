"use strict"
/**
 * config.json versioning, migration and validation (no dependencies).
 *
 * - `configVersion` says which layout a file uses. Files written by every
 *   release up to 0.3.33 have no version; they count as version 0.
 * - MIGRATIONS[n] upgrades a document from version n to n + 1. Each step runs
 *   once, at load. Before the upgraded file is saved, the old file is copied to
 *   `config.json.bak-v<n>` (an existing backup is never overwritten).
 * - Unknown fields are always carried over untouched, so a newer or older app
 *   never throws away settings it does not understand.
 * - validateConfig() checks the known fields. A bad value is reported with a
 *   clear message and the safe default (the same value older releases used) is
 *   taken instead; nothing throws.
 * - A file that is not valid JSON, or not a JSON object, is copied to
 *   `config.json.broken-<hash>` and the app runs on defaults with a warning.
 *   The original is left where it is so the user can fix it by hand.
 */
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")

const CONFIG_VERSION = 1

const MIGRATIONS = [
  // 0 -> 1: introduce `configVersion`. The layout of every other field is unchanged.
  (doc) => {
    const { configVersion, ...rest } = doc
    return { configVersion: 1, ...rest }
  },
]

const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value)
const show = (value) => {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text.length > 60 ? text.slice(0, 57) + "..." : text
  } catch {
    return String(value)
  }
}

/** The version a document claims. Anything that is not a whole number >= 0 counts as 0 (pre-version). */
function versionOf(doc, problems) {
  if (!Object.prototype.hasOwnProperty.call(doc, "configVersion")) return 0
  const v = doc.configVersion
  if (Number.isInteger(v) && v >= 0) return v
  if (problems) problems.push({ level: "warning", path: "configVersion", message: `configVersion must be a whole number 0 or more (got ${show(v)}); treating the file as an old one and upgrading it.` })
  return 0
}

/**
 * Run every migration step from the document's version up to CONFIG_VERSION.
 * Returns { doc, from, to, steps }. A document from a newer app is returned as is.
 */
function migrateDocument(input, problems = []) {
  let doc = isObject(input) ? { ...input } : {}
  const from = versionOf(doc, problems)
  if (from > CONFIG_VERSION) {
    problems.push({ level: "warning", path: "configVersion", message: `config.json was written by a newer BDCoder AI (version ${from}; this app knows ${CONFIG_VERSION}). It is used as is and not rewritten; unknown settings are kept.` })
    return { doc, from, to: from, steps: 0 }
  }
  let version = from
  if (version === 0 && Object.prototype.hasOwnProperty.call(doc, "configVersion")) delete doc.configVersion
  while (version < CONFIG_VERSION) {
    doc = MIGRATIONS[version](doc)
    version += 1
    doc.configVersion = version
  }
  return { doc, from, to: version, steps: version - from }
}

// ---- validation ------------------------------------------------------------
// The value produced for each field is exactly what older releases produced
// (see normalizeCompaction in config.js); validation only adds the report.

function checkBool(problems, where, value, fallback) {
  if (value === undefined) return
  if (typeof value !== "boolean") problems.push({ level: "warning", path: where, message: `${where} must be true or false (got ${show(value)}); using ${fallback}.` })
}

function checkCount(problems, where, value) {
  if (value === undefined || value === null) return
  const numeric = typeof value === "number" || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
  const n = Number(value)
  if (!numeric || !Number.isFinite(n)) {
    problems.push({ level: "warning", path: where, message: `${where} must be a whole number 0 or more (got ${show(value)}); using ${Number.isFinite(n) && n > 0 ? Math.floor(n) : 0}.` })
  } else if (n < 0) {
    problems.push({ level: "warning", path: where, message: `${where} cannot be negative (got ${show(value)}); using 0.` })
  }
}

/**
 * Validate a (migrated) document. Returns the list of problems; never throws.
 * Unknown fields are not reported: they belong to other versions or tools.
 */
function validateConfig(doc, problems = []) {
  if (!isObject(doc)) {
    problems.push({ level: "error", path: "", message: "config.json must contain a JSON object; using default settings." })
    return problems
  }
  if (!Object.prototype.hasOwnProperty.call(doc, "compaction") || doc.compaction === undefined) return problems
  const comp = doc.compaction
  if (!isObject(comp)) {
    problems.push({ level: "warning", path: "compaction", message: `compaction must be an object (got ${show(comp)}); using default compaction settings.` })
    return problems
  }
  checkBool(problems, "compaction.auto", comp.auto, true)
  checkBool(problems, "compaction.background", comp.background, false)
  if (comp.keep !== undefined && comp.keep !== null && !isObject(comp.keep)) {
    problems.push({ level: "warning", path: "compaction.keep", message: `compaction.keep must be an object like {"tokens": 12000} (got ${show(comp.keep)}); using automatic.` })
  } else if (isObject(comp.keep)) {
    checkCount(problems, "compaction.keep.tokens", comp.keep.tokens)
  }
  checkCount(problems, "compaction.buffer", comp.buffer)
  checkCount(problems, "compaction.softLimit", comp.softLimit)
  checkCount(problems, "compaction.percent", comp.percent)
  checkCount(problems, "compaction.maxRuns", comp.maxRuns)
  if (comp.model !== undefined && comp.model !== null && typeof comp.model !== "string") {
    problems.push({ level: "warning", path: "compaction.model", message: `compaction.model must be a profile id text or null (got ${show(comp.model)}); it is read as text.` })
  }
  return problems
}

// ---- file handling ---------------------------------------------------------

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, text, { mode: 0o600 })
  fs.renameSync(temp, file)
}

/** Copy `file` to `<file><suffix>` without overwriting an existing copy. Returns the path used. */
function keepCopy(file, suffix, text) {
  let target = `${file}${suffix}`
  if (fs.existsSync(target)) {
    try {
      if (fs.readFileSync(target, "utf8") === text) return target
    } catch {}
    target = `${file}${suffix}.${Date.now()}`
  }
  fs.writeFileSync(target, text, { mode: 0o600 })
  return target
}

/**
 * Load config.json: read, migrate (saving a backup and the upgraded file),
 * and validate. Never throws.
 *
 * options.write = false: report only; nothing on disk changes (used by
 * `bdcoder config check`).
 *
 * Returns { file, exists, doc, problems, migrated: {from,to,steps,saved,backup}|null, broken: {copy,error}|null }
 * `doc` is the full document including unknown fields; it is {} when the
 * file is missing, empty or broken.
 */
function loadConfigFile(file, { write = true } = {}) {
  const result = { file, exists: false, doc: {}, problems: [], migrated: null, broken: null }
  let text
  try {
    text = fs.readFileSync(file, "utf8")
    result.exists = true
  } catch (error) {
    if (error && error.code !== "ENOENT") result.problems.push({ level: "error", path: "", message: `Could not read config.json (${error.code || error.message}); using default settings.` })
    return result
  }
  const body = text.replace(/^﻿/, "")
  // An empty file is what older releases treated as "no settings": stay quiet.
  if (!body.trim()) return result

  let parsed
  let parseError = null
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    parseError = String(error && error.message || error)
  }
  if (parseError !== null || !isObject(parsed)) {
    const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 8)
    let copy = `${file}.broken-${hash}`
    if (write) {
      try {
        copy = keepCopy(file, `.broken-${hash}`, text)
      } catch (error) {
        copy = null
      }
    }
    const why = parseError !== null ? `is not valid JSON (${parseError})` : "does not contain a JSON object"
    const kept = copy ? (write ? ` A copy was kept at ${copy}.` : ` A copy will be kept at ${copy} on the next load.`) : " A copy could not be saved."
    result.broken = { copy, error: parseError || "not an object" }
    result.problems.push({ level: "error", path: "", message: `config.json ${why}.${kept} Using default settings until the file is fixed.` })
    return result
  }

  const migration = migrateDocument(parsed, result.problems)
  result.doc = migration.doc
  if (migration.steps > 0) {
    result.migrated = { from: migration.from, to: migration.to, steps: migration.steps, saved: false, backup: null }
    if (write) {
      try {
        result.migrated.backup = keepCopy(file, `.bak-v${migration.from}`, text)
        atomicWrite(file, JSON.stringify(migration.doc, null, 2))
        result.migrated.saved = true
      } catch (error) {
        result.problems.push({ level: "warning", path: "", message: `config.json was upgraded to version ${migration.to} in memory but could not be saved (${error.code || error.message}). It will be tried again next time.` })
      }
    }
  }
  validateConfig(result.doc, result.problems)
  return result
}

/** One readable line per problem. */
function formatProblems(problems) {
  return (problems || []).map((p) => `${p.level === "error" ? "Error" : "Warning"}: ${p.message}`)
}

module.exports = { CONFIG_VERSION, MIGRATIONS, migrateDocument, validateConfig, loadConfigFile, formatProblems, versionOf }
