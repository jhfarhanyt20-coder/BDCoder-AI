"use strict"
/**
 * Schedules: run a task by itself at a set time. Shared by the desktop app and
 * the CLI; stored in <BDCODER_HOME>/schedules.json.
 *
 * A schedule:
 *   { id, name, enabled, kind: "task" | "facebook_post" | "youtube_upload",
 *     dir, model, access: "ask" | "full",
 *     when: { type: "once", at } | { type: "daily", time } |
 *           { type: "weekly", days: [0-6], time } | { type: "interval", hours, startAt },
 *     prompt                                  (task)
 *     facebook: { pageId, pageName, message, images, approvedAt, approvedHash }
 *     youtube: { title, description, video }  (stored, not runnable yet)
 *     nextRunAt, lastRun: { at, status: ok|failed|skipped, sessionId, summary }, runs: [...] }
 *
 * The scheduler checks every 30 s and starts each due schedule once. A run that
 * was missed while the app was closed runs once on start (marked late), never
 * once per missed slot. One process never runs the same schedule twice at once;
 * a lock file keeps a second process (app + CLI) from starting it too.
 */
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const { newId, homeDir } = require("./util")

const KINDS = ["task", "facebook_post", "youtube_upload"]
const WHEN_TYPES = ["once", "daily", "weekly", "interval"]
const HISTORY_MAX = 20
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const YOUTUBE_SOON = "Connect YouTube first (coming soon)."
const LATE_AFTER_MS = 2 * 60 * 1000
const STALE_LOCK_MS = 12 * 60 * 60 * 1000

/**
 * Platforms a schedule can post to. A platform is runnable when its connector
 * exists and is signed in. YouTube has no connector yet: when one is added
 * (engine.connectors.youtube with connected()), flip `ready` and give it a
 * prompt builder and grant like Facebook's below.
 */
const PLATFORMS = {
  facebook_post: { connector: "facebook", label: "Facebook post", ready: true },
  youtube_upload: { connector: "youtube", label: "YouTube upload", ready: false, notReady: YOUTUBE_SOON },
}

const ID_RE = /^sch_[0-9a-f]+$/

/* ---------------- pure helpers ---------------- */

function parseTime(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? "" : value).trim())
  if (!m) throw new Error(`Use a time like 09:00 (got "${value}").`)
  const h = Number(m[1]), min = Number(m[2])
  if (h > 23 || min > 59) throw new Error(`Use a time like 09:00 (got "${value}").`)
  return { h, m: min }
}
const pad = (n) => String(n).padStart(2, "0")
const clockText = (time) => { const { h, m } = parseTime(time); return `${h}:${pad(m)}` }

const DAY_WORDS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 }
/** "mon,wed" / [1, 3] / "1,3" -> [1, 3] (sorted, unique). */
function parseDays(value) {
  const parts = Array.isArray(value) ? value : String(value == null ? "" : value).split(/[\s,]+/)
  const out = new Set()
  for (const raw of parts) {
    if (raw === "" || raw == null) continue
    const s = String(raw).trim().toLowerCase()
    const n = /^\d$/.test(s) ? Number(s) : DAY_WORDS[s]
    if (!Number.isInteger(n) || n < 0 || n > 6) throw new Error(`Unknown day "${raw}". Use mon, tue, wed, thu, fri, sat, sun (or 0-6).`)
    out.add(n)
  }
  if (!out.size) throw new Error("Pick at least one day of the week.")
  return [...out].sort((a, b) => a - b)
}

function normalizeWhen(w, now = Date.now()) {
  if (!w || typeof w !== "object") throw new Error("Choose when it runs: once, daily, weekly or every N hours.")
  const type = String(w.type || "")
  if (!WHEN_TYPES.includes(type)) throw new Error("Choose when it runs: once, daily, weekly or every N hours.")
  if (type === "once") {
    const t = typeof w.at === "number" ? w.at : Date.parse(String(w.at || ""))
    if (!Number.isFinite(t)) throw new Error("Give the date and time for the one-time run.")
    return { type, at: new Date(t).toISOString() }
  }
  if (type === "daily") { parseTime(w.time); return { type, time: `${pad(parseTime(w.time).h)}:${pad(parseTime(w.time).m)}` } }
  if (type === "weekly") {
    const { h, m } = parseTime(w.time)
    return { type, days: parseDays(w.days), time: `${pad(h)}:${pad(m)}` }
  }
  const hours = Number(w.hours)
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 31) throw new Error("Every N hours needs a whole number of hours, 1 or more.")
  const start = w.startAt == null || w.startAt === "" ? now : (typeof w.startAt === "number" ? w.startAt : Date.parse(String(w.startAt)))
  return { type, hours, startAt: new Date(Number.isFinite(start) ? start : now).toISOString() }
}

/**
 * The next time a schedule runs strictly after `from` (ms), or null when it
 * never runs again. Daily and weekly runs are local wall-clock times: each
 * candidate is rebuilt from year/month/day/hour/minute, so month ends, leap
 * days and daylight-saving changes need no special cases.
 */
function nextRun(schedule, from = Date.now()) {
  const w = (schedule && schedule.when) || schedule || {}
  if (w.type === "once") {
    const t = Date.parse(w.at)
    return Number.isFinite(t) && t > from ? t : null
  }
  if (w.type === "daily" || w.type === "weekly") {
    const { h, m } = parseTime(w.time)
    const days = w.type === "daily" ? [0, 1, 2, 3, 4, 5, 6] : (Array.isArray(w.days) ? w.days : [])
    if (!days.length) return null
    const base = new Date(from)
    for (let i = 0; i <= 8; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, h, m, 0, 0)
      if (d.getTime() > from && days.includes(d.getDay())) return d.getTime()
    }
    return null
  }
  if (w.type === "interval") {
    const step = Number(w.hours) * 3600000
    if (!(step > 0)) return null
    const anchor = Date.parse(w.startAt)
    const a = Number.isFinite(anchor) ? anchor : from
    if (a > from) return a
    return a + (Math.floor((from - a) / step) + 1) * step
  }
  return null
}

function dateText(t) {
  const d = new Date(t)
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} at ${d.getHours()}:${pad(d.getMinutes())}`
}

/** "Every day at 9:00", "Every Mon, Wed at 18:30", "Every 3 hours", "Once on 5 Dec 2026 at 9:00". */
function describeWhen(w) {
  if (!w) return ""
  try {
    if (w.type === "once") return `Once on ${dateText(Date.parse(w.at))}`
    if (w.type === "daily") return `Every day at ${clockText(w.time)}`
    if (w.type === "weekly") {
      const days = Array.isArray(w.days) ? w.days : []
      if (days.length === 7) return `Every day at ${clockText(w.time)}`
      if (days.join(",") === "1,2,3,4,5") return `Every weekday at ${clockText(w.time)}`
      if (days.join(",") === "0,6") return `Every weekend at ${clockText(w.time)}`
      return `Every ${days.map((d) => DAY_NAMES[d]).join(", ")} at ${clockText(w.time)}`
    }
    if (w.type === "interval") return Number(w.hours) === 1 ? "Every hour" : `Every ${w.hours} hours`
  } catch {}
  return ""
}

const normMessage = (s) => String(s == null ? "" : s).replace(/\r\n?/g, "\n").trim()
const normImage = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.\//, "")

/** Hash of exactly what the user approved: the Page, the message and the image list. */
function approvalHash(fb) {
  const f = fb || {}
  const images = (Array.isArray(f.images) ? f.images : []).map(normImage)
  return crypto.createHash("sha256").update(JSON.stringify(["facebook_post", String(f.pageId || ""), normMessage(f.message), images])).digest("hex")
}

/** Keep an image path relative to the project, and inside it. */
function projectFile(dir, p) {
  const abs = path.resolve(dir, String(p || ""))
  const rel = path.relative(dir, abs)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`The image "${p}" must be a file inside the project folder.`)
  return normImage(rel)
}

/**
 * Validate and clean a schedule. `prev` is the stored copy when editing.
 * Approval fields from the caller are ignored: only save({ approve: true })
 * sets them, after the user confirmed the exact post.
 */
function normalize(input = {}, prev = null, now = Date.now()) {
  const kind = String(input.kind || (prev && prev.kind) || "task")
  if (!KINDS.includes(kind)) throw new Error(`Unknown kind "${kind}". Use task, facebook_post or youtube_upload.`)
  const name = String(input.name != null ? input.name : (prev && prev.name) || "").replace(/\s+/g, " ").trim().slice(0, 80)
  if (!name) throw new Error("Give the schedule a name.")
  const rawDir = input.dir != null ? input.dir : input.directory != null ? input.directory : prev && prev.dir
  if (!rawDir || !String(rawDir).trim()) throw new Error("Choose a project folder.")
  const dir = path.resolve(String(rawDir))
  const access = String(input.access || (prev && prev.access) || "ask")
  if (!["ask", "full"].includes(access)) throw new Error("Access must be ask or full.")
  const model = String(input.model != null ? input.model : (prev && prev.model) || "").trim().slice(0, 300)
  const when = normalizeWhen(input.when || (prev && prev.when), now)
  let enabled = input.enabled != null ? input.enabled !== false : prev ? prev.enabled !== false : true
  const out = {
    id: prev ? prev.id : newId("sch"),
    name,
    enabled,
    kind,
    dir,
    model,
    access,
    when,
    createdAt: prev && prev.createdAt ? prev.createdAt : now,
    updatedAt: now,
    nextRunAt: null,
    lastRun: prev && prev.lastRun ? prev.lastRun : null,
    runs: prev && Array.isArray(prev.runs) ? prev.runs.slice(0, HISTORY_MAX) : [],
  }
  if (kind === "task") {
    const prompt = String(input.prompt != null ? input.prompt : (prev && prev.prompt) || "").trim()
    if (!prompt) throw new Error("Write what the agent should do.")
    out.prompt = prompt.slice(0, 20000)
  } else if (kind === "facebook_post") {
    const f = input.facebook || (prev && prev.facebook) || {}
    const pageId = String(f.pageId || "").trim()
    if (!/^[\w.-]+$/.test(pageId)) throw new Error("Choose the Facebook Page (its id).")
    const message = normMessage(f.message)
    if (!message) throw new Error("Write the post text.")
    const images = (Array.isArray(f.images) ? f.images : []).filter((x) => String(x || "").trim()).map((p) => projectFile(dir, p))
    if (images.length > 10) throw new Error("Use at most 10 images.")
    out.facebook = { pageId, pageName: String(f.pageName || "").trim().slice(0, 120), message: message.slice(0, 60000), images }
  } else {
    const y = input.youtube || (prev && prev.youtube) || {}
    out.youtube = { title: String(y.title || "").trim().slice(0, 100), description: String(y.description || "").slice(0, 5000), video: String(y.video || "").trim() }
    // Not runnable until a YouTube connector exists: stored switched off.
    if (!PLATFORMS.youtube_upload.ready) enabled = out.enabled = false
  }
  out.nextRunAt = enabled ? nextRun(out, now) : null
  if (enabled && when.type === "once" && out.nextRunAt == null) throw new Error("The one-time run is in the past. Pick a time in the future.")
  return out
}

/** Why a schedule cannot run now ("" when it can). Pure, so the tests can call it. */
function runBlocker(s, { connectors = {}, exists = fs.existsSync } = {}) {
  if (!s) return "This schedule no longer exists."
  const platform = PLATFORMS[s.kind]
  if (platform && !platform.ready) return platform.notReady || `${platform.label} is not available yet.`
  if (!s.dir || !exists(s.dir)) return `The project folder is missing: ${s.dir}. Nothing was run.`
  if (s.kind === "task" && !String(s.prompt || "").trim()) return "The task has no prompt."
  if (s.kind === "facebook_post") {
    const fb = connectors.facebook
    const on = fb && typeof fb.connected === "function" ? fb.connected() : false
    if (!on) return "Facebook is not connected. Sign in under Connectors → Facebook. Nothing was posted."
    const f = s.facebook || {}
    if (!f.approvedHash) return "This post was not approved. Open the schedule and press Approve this post. Nothing was posted."
    if (approvalHash(f) !== f.approvedHash) return "The post changed after you approved it. Approve it again. Nothing was posted."
    for (const img of f.images || []) if (!exists(path.resolve(s.dir, img))) return `Image not found: ${img}. Nothing was posted.`
  }
  return ""
}

/** The prompt the scheduled run sends. */
function runPrompt(s) {
  if (s.kind === "task") return s.prompt
  if (s.kind === "facebook_post") {
    const f = s.facebook
    const page = `${f.pageName ? `"${f.pageName}" ` : ""}(id ${f.pageId})`
    const how = f.images.length
      ? `Use facebook_upload_photo with page="${f.pageId}" and publish=true for each image, in this order: ${f.images.join(", ")}. Give the first photo the caption below, exactly; give the other photos no caption.`
      : `Use facebook_create_post with page="${f.pageId}", publish=true and message set to the text below, exactly.`
    return [
      `Scheduled Facebook post "${s.name}". Post the message below on the Facebook Page ${page}.`,
      "Do not change, shorten, translate or add to the message. Do not post anything else and do not post it twice.",
      how,
      "The message is everything between the two marker lines (not the markers):",
      "<<<MESSAGE",
      f.message,
      "MESSAGE>>>",
      "When it is done, reply in one short line with the post id.",
    ].join("\n")
  }
  return ""
}

const fileKey = (p) => { const r = path.resolve(String(p || "")); return process.platform === "win32" ? r.toLowerCase() : r }

/** What a facebook_post run may publish without asking: that Page, that text, those images. */
function facebookGrant(s) {
  const f = s.facebook || {}
  return { scheduleId: s.id, pageId: String(f.pageId), message: normMessage(f.message), images: (f.images || []).map((img) => fileKey(path.resolve(s.dir, img))), used: new Set(), posted: 0 }
}

/**
 * Does the grant cover this critical Facebook request? `meta` comes from the
 * Facebook tool ({ action: "post" | "photo", page, message | file, caption }).
 * Each approved post or image is allowed once; anything else still asks.
 */
function grantAllows(grant, meta) {
  if (!grant || !meta || typeof meta !== "object") return false
  if (String(meta.page || "") !== grant.pageId) return false
  if (meta.action === "post") {
    if (grant.images.length || meta.scheduled || meta.link || grant.posted > 0) return false
    if (normMessage(meta.message) !== grant.message) return false
    grant.posted++
    return true
  }
  if (meta.action === "photo") {
    const key = fileKey(meta.file)
    if (!grant.images.includes(key) || grant.used.has(key)) return false
    const caption = normMessage(meta.caption)
    if (caption && caption !== grant.message) return false
    grant.used.add(key)
    grant.posted++
    return true
  }
  return false
}

/* ---------------- store ---------------- */

class ScheduleStore {
  constructor(home) {
    this.home = home || homeDir()
    this.file = path.join(this.home, "schedules.json")
  }
  read() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"))
      return Array.isArray(data && data.schedules) ? data.schedules.filter((s) => s && ID_RE.test(String(s.id))) : []
    } catch { return [] }
  }
  write(list) {
    fs.mkdirSync(this.home, { recursive: true })
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, schedules: list }, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
  list() { return this.read() }
  get(id) {
    const s = this.read().find((x) => x.id === String(id))
    if (!s) throw new Error(`Schedule not found: ${id}`)
    return s
  }
  /** Add or edit. approve=true stores the user's approval of the exact Facebook post. */
  save(input = {}, { approve = false, now = Date.now() } = {}) {
    const list = this.read()
    const idx = input.id ? list.findIndex((x) => x.id === String(input.id)) : -1
    if (input.id && idx < 0) throw new Error(`Schedule not found: ${input.id}`)
    const prev = idx >= 0 ? list[idx] : null
    const s = normalize(input, prev, now)
    if (s.kind === "facebook_post") {
      const hash = approvalHash(s.facebook)
      if (approve) { s.facebook.approvedAt = new Date(now).toISOString(); s.facebook.approvedHash = hash }
      else if (prev && prev.facebook && prev.facebook.approvedHash === hash) { s.facebook.approvedAt = prev.facebook.approvedAt; s.facebook.approvedHash = hash }
    }
    if (idx >= 0) list[idx] = s
    else list.push(s)
    this.write(list)
    return s
  }
  remove(id) {
    const list = this.read()
    const next = list.filter((x) => x.id !== String(id))
    if (next.length === list.length) throw new Error(`Schedule not found: ${id}`)
    this.write(next)
    return { removed: true, id: String(id) }
  }
  setEnabled(id, on, now = Date.now()) {
    return this.update(id, (s) => {
      if (on) {
        const platform = PLATFORMS[s.kind]
        if (platform && !platform.ready) throw new Error(platform.notReady)
        const next = nextRun(s, now)
        if (s.when && s.when.type === "once" && next == null) throw new Error("The one-time run is in the past. Edit it and pick a time in the future.")
        s.enabled = true
        s.nextRunAt = next
      } else {
        s.enabled = false
        s.nextRunAt = null
      }
      s.updatedAt = now
    })
  }
  /** Read-modify-write one schedule (fresh from disk, so other edits are kept). */
  update(id, fn) {
    const list = this.read()
    const s = list.find((x) => x.id === String(id))
    if (!s) throw new Error(`Schedule not found: ${id}`)
    fn(s)
    this.write(list)
    return s
  }
  history(id) {
    const s = this.get(id)
    return (s.runs || []).slice(0, HISTORY_MAX)
  }
}

/** List rows with the plain-words fields the UI and CLI show. */
function view(s) {
  return { ...s, whenText: describeWhen(s.when), kindLabel: s.kind === "task" ? "Task" : (PLATFORMS[s.kind] || {}).label || s.kind, runnable: !(PLATFORMS[s.kind] && !PLATFORMS[s.kind].ready), notReady: (PLATFORMS[s.kind] && !PLATFORMS[s.kind].ready) ? PLATFORMS[s.kind].notReady : "" }
}

/* ---------------- scheduler ---------------- */

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e && e.code === "EPERM" }
}

/**
 * createScheduler({ store, execute, now, intervalMs })
 *   execute(schedule, { late, manual }) -> Promise<{ status, sessionId, summary }>
 * The host (engine) does the actual run; this part decides when, keeps one run
 * per schedule, and records the result.
 */
function createScheduler({ store, execute, now = Date.now, intervalMs = 30000, lateAfterMs = LATE_AFTER_MS, emit = () => {}, lockDir } = {}) {
  if (!store || typeof execute !== "function") throw new Error("createScheduler needs a store and an execute function.")
  const running = new Map() // schedule id -> promise of the run
  const locks = lockDir || path.join(store.home, "schedules-running")
  let timer = null
  let firstTimer = null
  let exactTimer = null
  // The 30-second check can start a run up to 30 s late: when the next run is
  // closer than one check, also wake exactly at its time.
  function armExact() {
    if (!timer) return
    if (exactTimer) { clearTimeout(exactTimer); exactTimer = null }
    let soonest = Infinity
    try { for (const s of store.list()) if (s.enabled && s.nextRunAt != null && s.nextRunAt < soonest) soonest = s.nextRunAt } catch { return }
    const wait = soonest - now()
    if (!(wait < intervalMs)) return
    exactTimer = setTimeout(() => { exactTimer = null; tick(); armExact() }, Math.max(0, wait) + 50)
    if (exactTimer && typeof exactTimer.unref === "function") exactTimer.unref()
  }

  const lockFile = (id) => path.join(locks, `${id}.lock`)
  function claim(id) {
    fs.mkdirSync(locks, { recursive: true })
    const file = lockFile(id)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: now() }), { flag: "wx" })
        return true
      } catch (e) {
        if (!e || e.code !== "EEXIST") return false
        let held = null
        try { held = JSON.parse(fs.readFileSync(file, "utf8")) } catch {}
        const age = now() - Number(held && held.at)
        // Held by a live process (this one included: a second engine in the
        // same process) and not ancient: someone else is running it.
        const live = held && (held.pid === process.pid || pidAlive(held.pid)) && age < STALE_LOCK_MS
        if (live) return false
        try { fs.unlinkSync(file) } catch {}
      }
    }
    return false
  }
  function release(id) { try { fs.unlinkSync(lockFile(id)) } catch {} }

  function record(id, entry, { disableOnce = false } = {}) {
    try {
      return store.update(id, (s) => {
        s.lastRun = entry
        s.runs = [entry, ...(Array.isArray(s.runs) ? s.runs : [])].slice(0, HISTORY_MAX)
        delete s.running
        delete s.needsAnswer
        if (disableOnce && s.when && s.when.type === "once") { s.enabled = false; s.nextRunAt = null }
      })
    } catch { return null } // deleted while it ran
  }

  /** Start one run. Resolves with the history entry. */
  function start(s, { late = false, manual = false, at = now() } = {}) {
    if (running.has(s.id)) return running.get(s.id)
    if (!claim(s.id)) return null
    let fresh
    try {
      fresh = store.get(s.id)
      // Another process may have run it between our read and the lock.
      if (!manual && (!fresh.enabled || fresh.nextRunAt == null || fresh.nextRunAt > at)) { release(s.id); return null }
      fresh = store.update(s.id, (x) => {
        x.running = { at, pid: process.pid, late: !!late, manual: !!manual }
        if (!manual) {
          // Move on to the next slot now: missed slots are not run one by one.
          if (x.when && x.when.type === "once") { x.enabled = false; x.nextRunAt = null }
          else x.nextRunAt = nextRun(x, Math.max(at, now()))
        }
      })
    } catch (e) { release(s.id); throw e }
    const startedAt = new Date(at).toISOString()
    const p = (async () => {
      let result
      try { result = await execute(fresh, { late, manual }) } catch (e) { result = { status: "failed", summary: String((e && e.message) || e) } }
      const status = ["ok", "failed", "skipped"].includes(result && result.status) ? result.status : "failed"
      const entry = {
        at: startedAt,
        finishedAt: new Date(now()).toISOString(),
        status,
        sessionId: (result && result.sessionId) || null,
        summary: String((result && result.summary) || "").slice(0, 500),
        ...(late ? { late: true } : {}),
        ...(manual ? { manual: true } : {}),
        ...(result && result.waited ? { waited: true } : {}),
      }
      record(fresh.id, entry, { disableOnce: !manual })
      try { emit({ type: "schedule.finished", scheduleId: fresh.id, name: fresh.name, kind: fresh.kind, ...entry }) } catch {}
      return entry
    })().finally(() => { running.delete(fresh.id); release(fresh.id) })
    running.set(fresh.id, p)
    return p
  }

  /** Check once: start every due, enabled schedule. Returns the started runs' promises. */
  function tick(at = now()) {
    const started = []
    let list
    try { list = store.list() } catch { return started }
    for (const s of list) {
      if (!s.enabled || s.nextRunAt == null || s.nextRunAt > at) continue
      const late = at - s.nextRunAt > lateAfterMs
      if (running.has(s.id)) {
        // The next slot came while the previous run still works: skip this slot.
        const entry = { at: new Date(at).toISOString(), finishedAt: new Date(at).toISOString(), status: "skipped", sessionId: null, summary: "Skipped: the previous run was still working." }
        try {
          store.update(s.id, (x) => {
            x.lastRun = entry
            x.runs = [entry, ...(x.runs || [])].slice(0, HISTORY_MAX)
            x.nextRunAt = x.when && x.when.type === "once" ? null : nextRun(x, at)
          })
          emit({ type: "schedule.finished", scheduleId: s.id, name: s.name, kind: s.kind, ...entry })
        } catch {}
        continue
      }
      try {
        const p = start(s, { late, at })
        if (p) started.push(p)
      } catch {}
    }
    return started
  }

  /** Run now (from the UI or CLI), whatever its time. */
  function runNow(id) {
    const s = store.get(id)
    if (running.has(s.id)) throw new Error("This schedule is already running.")
    const p = start(s, { manual: true })
    if (!p) throw new Error("This schedule is already running (in another BDCoder window or the CLI).")
    return p
  }

  function startTimer({ firstDelayMs = 3000 } = {}) {
    if (timer) return
    timer = setInterval(() => { tick(); armExact() }, intervalMs)
    if (timer && typeof timer.unref === "function") timer.unref()
    // Catch up on runs missed while the app was closed (each one once).
    firstTimer = setTimeout(() => { firstTimer = null; tick(); armExact() }, firstDelayMs)
    if (firstTimer && typeof firstTimer.unref === "function") firstTimer.unref()
  }
  function stopTimer() {
    if (timer) clearInterval(timer)
    if (firstTimer) clearTimeout(firstTimer)
    if (exactTimer) clearTimeout(exactTimer)
    exactTimer = null
    timer = null
    firstTimer = null
  }
  const markWaiting = (id, info) => { try { store.update(id, (s) => { s.needsAnswer = { ...info, at: new Date(now()).toISOString() } }) } catch {} }
  const clearWaiting = (id) => { try { store.update(id, (s) => { delete s.needsAnswer }) } catch {} }

  return { tick, runNow, start, startTimer, stopTimer, armExact, isRunning: (id) => running.has(id), running, markWaiting, clearWaiting, get active() { return !!timer } }
}

module.exports = {
  KINDS, WHEN_TYPES, HISTORY_MAX, PLATFORMS, YOUTUBE_SOON,
  parseTime, parseDays, normalizeWhen, nextRun, describeWhen, approvalHash, normalize,
  runBlocker, runPrompt, facebookGrant, grantAllows, ScheduleStore, createScheduler, view,
}
