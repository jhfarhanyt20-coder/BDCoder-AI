"use strict"
/**
 * BDCoder's data folders and the one-time copy from the names used before the
 * rename (2026-12, 0.3.36).
 *
 *   data home   BDCODER_HOME, else VIBE_HOME (old name), else ~/.bdcoder
 *               (was ~/.vibe)
 *   app data    <appData>/bdcoder-ai      (was <appData>/vibe-core)
 *   CLI window  <appData>/bdcoder-ai-cli  (was <appData>/vibe-core-cli)
 *
 * On the first start of the new version, when the new folder is missing (or
 * empty) and the old one exists, everything in the old folder is COPIED (never
 * moved) into the new one, once: sessions, keys, config, skills, memory,
 * schedules, trail, Tether locks and the rest. A marker file in the new folder
 * records it. The old folder stays as it was, so nothing is lost and an older
 * install still finds its data. The copy goes to a temporary folder next to the
 * new one first and is renamed at the end, so two processes starting at the
 * same time never see a half-copied folder.
 */
const fs = require("fs")
const os = require("os")
const path = require("path")
const { envGet } = require("./env")

const HOME_NAME = ".bdcoder"
const OLD_HOME_NAME = ".vibe"
const USER_DATA_NAME = "bdcoder-ai"
const OLD_USER_DATA_NAME = "vibe-core"
const CLI_USER_DATA_NAME = "bdcoder-ai-cli"
const OLD_CLI_USER_DATA_NAME = "vibe-core-cli"
const MARKER = ".migrated-from-vibe.json"

/** Chromium caches and live locks: rebuilt by Electron, never worth copying. */
const USER_DATA_SKIP = new Set([
  "Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache",
  "GrShaderCache", "ShaderCache", "Crashpad", "SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile",
])
const skipUserData = (rel) => USER_DATA_SKIP.has(rel.split(/[\\/]/)[0])

function emptyOrMissing(dir) {
  try { return fs.readdirSync(dir).length === 0 } catch (e) { return e && e.code === "ENOENT" }
}

function copyDir(from, to, rel, skip, errors) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 })
  let entries = []
  try { entries = fs.readdirSync(from, { withFileTypes: true }) } catch (e) { errors.push(`${rel || "."}: ${e.code || e.message}`); return }
  for (const entry of entries) {
    const childRel = rel ? path.join(rel, entry.name) : entry.name
    if (skip(childRel)) continue
    const src = path.join(from, entry.name)
    const dst = path.join(to, entry.name)
    try {
      if (entry.isDirectory()) copyDir(src, dst, childRel, skip, errors)
      else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dst)
      else if (entry.isFile()) {
        fs.copyFileSync(src, dst)
        try { fs.chmodSync(dst, fs.statSync(src).mode & 0o777) } catch {}
      }
    } catch (e) { errors.push(`${childRel}: ${e.code || e.message}`) }
  }
}

/** A copy cut short (power off, killed process) leaves "<name>.copying-*": drop ones older than an hour. */
function removeStaleStages(parent, name) {
  try {
    for (const entry of fs.readdirSync(parent)) {
      if (!entry.startsWith(name + ".copying-")) continue
      const full = path.join(parent, entry)
      try { if (Date.now() - fs.statSync(full).mtimeMs > 3600000) fs.rmSync(full, { recursive: true, force: true }) } catch {}
    }
  } catch {}
}

/**
 * Copy `oldDir` into `newDir` once. Never touches `oldDir`; never overwrites a
 * `newDir` that already holds anything. Best effort per file (a locked file is
 * listed in the marker and skipped). Never throws.
 * Returns { copied, reason?, errors? }.
 */
function copyOnce(oldDir, newDir, { skip = () => false, marker = MARKER } = {}) {
  try {
    if (!oldDir || !newDir) return { copied: false, reason: "no-path" }
    if (path.resolve(oldDir).toLowerCase() === path.resolve(newDir).toLowerCase()) return { copied: false, reason: "same" }
    let st = null
    try { st = fs.statSync(oldDir) } catch {}
    if (!st || !st.isDirectory()) return { copied: false, reason: "no-old" }
    if (!emptyOrMissing(newDir)) return { copied: false, reason: "new-exists" }
    const parent = path.dirname(newDir)
    fs.mkdirSync(parent, { recursive: true })
    removeStaleStages(parent, path.basename(newDir))
    const stage = path.join(parent, `${path.basename(newDir)}.copying-${process.pid}-${Date.now()}`)
    const errors = []
    copyDir(oldDir, stage, "", skip, errors)
    fs.writeFileSync(path.join(stage, marker), JSON.stringify({ from: oldDir, to: newDir, at: new Date().toISOString(), skipped: errors.slice(0, 100) }, null, 2) + "\n", { mode: 0o600 })
    try {
      try { fs.rmdirSync(newDir) } catch {} // an empty folder made by someone else
      fs.renameSync(stage, newDir)
    } catch {
      // Another process won the race (or the new folder appeared): keep theirs.
      try { fs.rmSync(stage, { recursive: true, force: true }) } catch {}
      return { copied: false, reason: "race" }
    }
    return { copied: true, errors }
  } catch (e) {
    return { copied: false, reason: "error", error: e && e.message }
  }
}

const checkedHomes = new Set()

/** Copy ~/.vibe to ~/.bdcoder once (see the top of this file). */
function migrateHome(home = os.homedir()) {
  const target = path.join(home, HOME_NAME)
  return copyOnce(path.join(home, OLD_HOME_NAME), target)
}

/**
 * BDCoder's data folder: BDCODER_HOME, the old VIBE_HOME, or ~/.bdcoder
 * (copied once from ~/.vibe on first use). BDCODER_MIGRATE=off skips the copy.
 */
function homeDir() {
  const set = envGet("HOME")
  if (set) return set
  const home = os.homedir()
  const dir = path.join(home, HOME_NAME)
  if (!checkedHomes.has(dir)) {
    checkedHomes.add(dir)
    if (envGet("MIGRATE") !== "off") migrateHome(home)
  }
  return dir
}

/** The data folder used before the rename (for readers that also look there, such as Tether locks). */
function oldHomeDir() {
  return path.join(os.homedir(), OLD_HOME_NAME)
}

/** Electron's userData under the new name, copied once from the old one. */
function migrateUserData(appData, { cli = false } = {}) {
  const target = path.join(appData, cli ? CLI_USER_DATA_NAME : USER_DATA_NAME)
  const result = envGet("MIGRATE") === "off" ? { copied: false, reason: "off" } : copyOnce(path.join(appData, cli ? OLD_CLI_USER_DATA_NAME : OLD_USER_DATA_NAME), target, { skip: skipUserData })
  return { dir: target, ...result }
}

module.exports = {
  homeDir, oldHomeDir, migrateHome, migrateUserData, copyOnce, skipUserData,
  HOME_NAME, OLD_HOME_NAME, USER_DATA_NAME, OLD_USER_DATA_NAME, CLI_USER_DATA_NAME, OLD_CLI_USER_DATA_NAME, MARKER,
}
