"use strict"
/**
 * Chats as files: export one or more chats, import them again later (another
 * folder, another PC, after a fresh Windows). The app's right-click menu and
 * `bdcoder session export / import` share this file.
 *
 * In the file: title, folder, model, all messages with pictures, the task list,
 * the compacted summary and its archive. API keys and passwords found in the
 * text are replaced by [redacted]. Not in the file: permission rules, full
 * access and running work, so an imported chat never brings permissions along.
 * An import always makes a new chat; it never overwrites an existing one.
 */
const fs = require("node:fs")
const path = require("node:path")
const { redactText } = require("./harness/guard")

const FORMAT = "vibecoder-session" // name of the first export version, still read and written
const BUNDLE = "bdcoder-sessions"
const MAX_BYTES = 300 * 1024 * 1024
const ROLES = new Set(["user", "assistant", "tool"])

const RESERVED = new Set(["__proto__", "prototype", "constructor"])
const SECRET_KEY = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization|cookie|headers|env)$/i
const SECRET_ARG = /(--(?:api[-_]?key|token|secret|password))(?:=|\s+)("[^"]*"|'[^']*'|[^\s]+)/gi

/** Same cleaning as control.publicData, but picture data stays untouched. */
function clean(value, key = "") {
  if (typeof value === "string") {
    if ((key === "data" || key === "dataUrl" || key === "url") && value.length > 512 && /^(?:data:[^,]{0,100},)?[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 2048))) return value
    return redactText(value).replace(SECRET_ARG, "$1 [redacted]")
  }
  if (Array.isArray(value)) return value.map((item) => clean(item, key))
  if (!value || typeof value !== "object") return value
  const out = {}
  for (const [k, item] of Object.entries(value)) {
    if (RESERVED.has(k)) continue
    out[k] = SECRET_KEY.test(k) && typeof item !== "number" ? "[redacted]" : clean(item, k)
  }
  return out
}

const KEEP = ["id", "dir", "profile", "title", "createdAt", "updatedAt", "agent", "style", "usage", "compactions", "compactedSummary", "turnSeq", "todos", "sideNotes", "messages"]

function archivesOf(engine, id) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(engine.store.dir, `${id}.archive.json`), "utf8"))
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

function exportSession(engine, id) {
  const source = engine.getSession(id)
  const session = {}
  for (const key of KEEP) if (source[key] !== undefined) session[key] = clean(source[key], key)
  const archive = clean(archivesOf(engine, id))
  return { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), session, ...(archive.length ? { archive } : {}) }
}

function exportSessions(engine, ids) {
  const list = [...new Set(ids)].map((id) => exportSession(engine, id))
  if (!list.length) throw new Error("No chat was chosen.")
  return list.length === 1 ? list[0] : { format: BUNDLE, version: 1, exportedAt: new Date().toISOString(), sessions: list }
}

/** The chats inside one export file (single or bundle), or a clear error. */
function entriesOf(data) {
  const list = data && data.format === BUNDLE && Array.isArray(data.sessions) ? data.sessions : [data]
  for (const item of list) {
    if (!item || item.format !== FORMAT || item.version !== 1 || !item.session || !Array.isArray(item.session.messages)) throw new Error("Not a BDCoder session export.")
  }
  if (!list.length) throw new Error("Not a BDCoder session export.")
  return list
}

const number = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback)

/** Make a new chat from one exported entry. */
function importEntry(engine, entry, { dir, profile }) {
  const source = entry.session
  const messages = source.messages.filter((m) => m && typeof m === "object" && ROLES.has(m.role) && Array.isArray(m.parts))
  if (source.messages.length && !messages.length) throw new Error("This export has no readable messages.")
  const session = engine.store.create({ dir, profile, title: String(source.title || "Imported chat").slice(0, 200) })
  try {
    session.messages = messages
    session.todos = Array.isArray(source.todos) ? source.todos : []
    if (Array.isArray(source.sideNotes)) session.sideNotes = source.sideNotes
    if (source.usage && typeof source.usage === "object" && !Array.isArray(source.usage)) session.usage = { ...session.usage, ...source.usage }
    if (typeof source.compactedSummary === "string") session.compactedSummary = source.compactedSummary
    session.compactions = number(source.compactions, 0)
    const turns = messages.reduce((n, m) => Math.max(n, number(m.turn, 0)), 0)
    session.turnSeq = Math.max(turns, number(source.turnSeq, 0))
    session.createdAt = number(source.createdAt, session.createdAt)
    session.importedFrom = String(source.id || "").slice(0, 80)
    engine.store.save(session)
    if (Array.isArray(entry.archive) && entry.archive.length) {
      const file = path.join(engine.store.dir, `${session.id}.archive.json`)
      fs.writeFileSync(file, JSON.stringify(entry.archive), { mode: 0o600 })
    }
  } catch (error) {
    try { engine.store.remove(session.id) } catch {}
    throw error
  }
  return session
}

function readExport(file) {
  const size = fs.statSync(file).size
  if (size > MAX_BYTES) throw new Error("The file is larger than 300 MB.")
  let data
  try { data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) } catch { throw new Error(`${path.basename(file)} is not a BDCoder chat file.`) }
  return entriesOf(data)
}

function writeExport(file, data) {
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temp, JSON.stringify(data))
    fs.renameSync(temp, file)
  } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch {}
    throw error
  }
  return { file, bytes: fs.statSync(file).size }
}

/** A file name from the chat's title (any language), safe on Windows. */
function exportName(titles, now = new Date()) {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  if (titles.length > 1) return `BDCoder ${titles.length} chats ${day}.json`
  const name = [...String(titles[0] || "chat").replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, 60).join("").replace(/[. ]+$/, "")
  return `BDCoder ${name || "chat"} ${day}.json`
}

module.exports = { FORMAT, BUNDLE, MAX_BYTES, exportSession, exportSessions, entriesOf, importEntry, readExport, writeExport, exportName }
