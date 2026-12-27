"use strict"
// Tether agent channel (ide/PROTOCOL.md §6): lets an editor run chats on this
// same BDCoder engine — sessions, prompts, the event stream, permission and
// question answers, models, modes and shared settings. It is registered on an
// editor's connection after `hello`, so it is guarded by the same lock-file
// token as the rest of Tether. BDCODER_TETHER_AGENT=off leaves it out.
const fs = require("fs")
const crypto = require("crypto")
const settings = require("./settings")
const sessionFile = require("../session-file")

const MAX_OUTPUT = 24000 // tool output forwarded per event (the full text stays in the session)
const MAX_PICTURES = 8 * 1024 * 1024 // picture data (base64) sent with an opened chat
const ACCESS = ["ask", "auto", "full"]

/** An event as sent to the editor: big tool output cut, binary payloads left out. */
function slimEvent(ev) {
  if (!ev || typeof ev !== "object") return ev
  const out = { ...ev }
  if (typeof out.output === "string" && out.output.length > MAX_OUTPUT) out.output = out.output.slice(0, MAX_OUTPUT) + `\n… (${out.output.length - MAX_OUTPUT} more characters in BDCoder)`
  if (out.screenshot) out.screenshot = true
  if (out.type === "image" && out.data) { delete out.data; out.omitted = true }
  return out
}

/** A folder path compared the way the file system does (no case on Windows). */
function sameDir(dir) {
  const r = require("path").resolve(String(dir || ""))
  return process.platform === "win32" ? r.toLowerCase() : r
}

/** Session summary for a history list. */
function sessionRow(s, engine) {
  return {
    id: s.id, title: s.title || "New session", dir: s.dir, profile: s.profile,
    updated: s.updated || s.updatedAt || s.time || s.created || 0,
    busy: !!(engine && engine.isBusy && engine.isBusy(s.id)),
  }
}

/** The newest pictures of a chat that fit in one answer; older ones are only counted. */
function picturesToSend(messages, budget = MAX_PICTURES) {
  const keep = new Set()
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") continue
    for (const part of Array.isArray(messages[i].parts) ? messages[i].parts : []) {
      if (!part || part.type !== "image" || part.agentOnly || typeof part.data !== "string") continue
      budget -= part.data.length
      if (budget < 0) return keep
      keep.add(part)
    }
  }
  return keep
}

/**
 * A session's messages as plain transcript items for the panel. A user item has
 * the message's `id` (for agent.rewind) and its pictures.
 */
function transcript(session) {
  const items = []
  const tools = new Map()
  const messages = Array.isArray(session.messages) ? session.messages : []
  const pictures = picturesToSend(messages)
  for (let index = 0; index < messages.length; index++) {
    const msg = messages[index]
    let mine = null // this message's user item
    for (const part of Array.isArray(msg.parts) ? msg.parts : []) {
      if (!part || part.agentOnly) continue
      if (part.type === "text" && msg.role === "user") { mine = { kind: "user", text: String(part.text || ""), id: "msg-" + index }; items.push(mine) }
      else if (part.type === "text" && msg.role === "assistant") items.push({ kind: "assistant", text: String(part.text || "") })
      else if (part.type === "reasoning" && part.text) items.push({ kind: "thinking", text: String(part.text) })
      else if (part.type === "tool_call") { const row = { kind: "tool", id: part.id, name: part.name, args: part.args || {}, status: "running" }; tools.set(part.id, row); items.push(row) }
      else if (part.type === "tool_result") {
        const row = tools.get(part.id)
        const output = String(part.output || "")
        const cut = output.length > MAX_OUTPUT ? output.slice(0, MAX_OUTPUT) + "\n…" : output
        if (row) { row.status = part.isError ? "error" : "done"; row.output = cut }
        else if (msg.role !== "user") items.push({ kind: "tool", id: part.id, name: part.name, args: {}, status: part.isError ? "error" : "done", output: cut })
      } else if (part.type === "image" && msg.role === "user") {
        if (!mine) { mine = { kind: "user", text: "", id: "msg-" + index }; items.push(mine) }
        if (pictures.has(part)) (mine.images = mine.images || []).push({ mime: String(part.mime || "image/png"), data: part.data })
        else mine.imagesLeftOut = (mine.imagesLeftOut || 0) + 1
      }
    }
  }
  for (const row of tools.values()) if (row.status === "running") row.status = "done"
  return items
}

/** Pending permission prompts of a chat (and its helpers), public fields only. */
function pendingPermissions(engine, sessionId) {
  const out = []
  for (const [permissionId, p] of engine.pending || []) {
    const s = p.session || {}
    if (sessionId && s.id !== sessionId && s.parentId !== sessionId && !(p.inherits && p.inherits.id === sessionId)) continue
    out.push({ type: "permission.ask", permissionId, tool: p.tool, subject: p.subject, sessionId: s.parentId || s.id, ...(p.remembers ? { remembers: p.remembers } : {}), ...(p.critical ? { critical: true } : {}) })
  }
  return out
}

/** Pickable models: each enabled provider with its models, then fallback groups. */
function modelChoices(engine) {
  const list = []
  for (const p of engine.listProfiles()) {
    if (p.disabled) continue
    const ids = [...new Set([p.model, ...(Array.isArray(p.models) ? p.models.map((m) => m && m.id) : [])].filter(Boolean))]
    list.push({ provider: p.id, label: p.name || p.label || p.id, hasKey: p.hasKey !== false || p.noAuth === true, models: ids.map((id) => ({ key: `${p.id}/${id}`, label: id, isDefault: id === p.model })) })
  }
  let fallbacks = []
  try { fallbacks = require("../llm/groups").listGroups(engine.home).filter((g) => g.models && g.models.length).map((g) => ({ key: `group:${g.id}`, label: g.name || g.id, models: g.models })) } catch {}
  return { providers: list, fallbacks }
}

/**
 * How full a chat's context window is, the way the app's ring measures it:
 * the latest step that reported tokens (everything the model read and wrote in
 * it) against the context window of the model that answered (else the chat's
 * model), plus the chat's totals and cost.
 */
function contextUsage(engine, sessionOrId) {
  let s = sessionOrId
  try { if (typeof s === "string") s = engine.getSession(s) } catch { s = null }
  if (!s) return null
  const { inputTotal, outputTotal } = require("../llm/usage")
  let last = null
  const msgs = Array.isArray(s.messages) ? s.messages : []
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m && m.role === "assistant" && m.usage) { last = m; break }
    // a summary checkpoint starts a fresh window: nothing before it counts
    if (m && m.summary === true) break
  }
  const used = last ? (inputTotal(last.usage) || 0) + (outputTotal(last.usage) || 0) : 0
  // context window of the model that answered last, else the chat's model
  const profiles = (() => { try { return engine.listProfiles() } catch { return [] } })()
  const tag = last && last.model
  const profileId = tag && tag.providerID ? tag.providerID : String(s.profile || "").split("/")[0]
  const modelId = tag && tag.id ? tag.id : (String(s.profile || "").includes("/") ? String(s.profile).split("/").slice(1).join("/") : "")
  const p = profiles.find((x) => x.id === profileId) || profiles.find((x) => x.id === s.profile)
  let limit = 0
  if (p) {
    const row = Array.isArray(p.models) ? p.models.find((m) => m && (m.id === modelId || m.id === p.model)) : null
    limit = Number((row && (row.context || row.contextLimit)) || p.contextLimit) || 0
  }
  const ratio = limit ? used / limit : 0
  const u = s.usage || {}
  return {
    sessionId: s.id,
    used, limit,
    pct: limit ? Math.round(ratio * 100) : null,
    level: !limit ? "unknown" : ratio >= 0.9 ? "crit" : ratio >= 0.7 ? "warn" : "ok",
    model: tag && tag.providerID ? `${tag.providerID}/${tag.id}` : String(s.profile || ""),
    last: last ? { input: Number(last.usage.input) || 0, output: Number(last.usage.output) || 0, reasoning: Number(last.usage.reasoning) || 0, cacheRead: Number(last.usage.cache && last.usage.cache.read) || 0, cacheWrite: Number(last.usage.cache && last.usage.cache.write) || 0 } : null,
    totalInput: Number(u.totalInput) || 0,
    totalOutput: Number(u.totalOutput) || 0,
    cost: u.totalCost !== undefined ? Number(u.totalCost) : null,
  }
}

/** `work`: queued and running prompts kept by the host, so they go on after this connection ends (the phone). */
function attachAgent(peer, { engine, info = {}, work = null } = {}) {
  if (!engine) throw new Error("attachAgent needs an engine")
  const { createControl } = require("../control")
  const control = createControl(engine)
  const home = engine.home
  const watched = new Set()
  const queues = work ? work.queues : new Map() // sessionId -> [{ id, text, files, opts }]
  const running = work ? work.running : new Set() // prompts this editor started and is draining
  let closed = false
  let recording = null // voice input in progress
  let levelTimer = null

  const send = (ev) => { if (!closed) peer.notify("agent.event", slimEvent(ev)) }
  const off = engine.on((ev) => {
    if (!ev || !ev.sessionId || String(ev.type || "").startsWith("tether.")) return
    if (!watched.has(ev.sessionId)) return
    send(ev)
    if (ev.type === "usage" || ev.type === "done" || ev.type === "compaction.end") {
      const ctx = contextUsage(engine, ev.sessionId)
      if (ctx) send({ type: "context.usage", ...ctx })
    }
  })

  // Settings files changed by the app, the CLI or a hand edit -> tell the editor.
  let watcher = null, timer = null, lastJson = ""
  const pushSettings = () => {
    try {
      const snap = settings.readSettings({ home, engine })
      const json = JSON.stringify(snap)
      if (json !== lastJson) { lastJson = json; if (!closed) peer.notify("agent.settings", { settings: snap }) }
    } catch {}
  }
  try {
    watcher = fs.watch(home, (_e, name) => {
      if (name && !settings.WATCHED_FILES.has(String(name))) return
      clearTimeout(timer)
      timer = setTimeout(pushSettings, 250)
    })
    watcher.on("error", () => {})
  } catch {}

  const resolveModel = (wanted) => control.call("profiles.resolve", { id: String(wanted || "") }).then((r) => r.id)

  const drain = async (sessionId, text, opts) => {
    running.add(sessionId)
    try {
      for await (const _ev of engine.prompt(sessionId, text, opts)) { void _ev } // events reach the editor through engine.on
    } catch (e) {
      send({ type: "error", sessionId, message: String(e && e.message || e) })
      send({ type: "done", sessionId, reason: "error" })
    } finally {
      running.delete(sessionId)
    }
    const next = (queues.get(sessionId) || []).shift()
    if (next && (!closed || work)) {
      // another window was quicker: keep the message first in line
      if (engine.isBusy(sessionId)) { (queues.get(sessionId) || queues.set(sessionId, []).get(sessionId)).unshift(next); return waitIdle(sessionId) }
      if (!(queues.get(sessionId) || []).length) queues.delete(sessionId)
      setImmediate(() => startPrompt(sessionId, next.text, { ...next.opts, pendingID: next.id }).catch((e) => send({ type: "error", sessionId, message: e.message })))
    }
  }
  const startPrompt = async (sessionId, text, opts) => {
    watched.add(sessionId)
    if (engine.isBusy(sessionId)) {
      const id = "pending_" + crypto.randomBytes(8).toString("hex")
      engine.queuePrompt(sessionId, { id, text, files: opts.files })
      if (!queues.has(sessionId)) queues.set(sessionId, [])
      queues.get(sessionId).push({ id, text, opts })
      // A run started elsewhere (the app): pick the queue up when it ends.
      if (!running.has(sessionId)) waitIdle(sessionId)
      send({ type: "prompt.queued", sessionId, pendingID: id, text })
      return { queued: true, pendingID: id }
    }
    drain(sessionId, text, opts)
    return { started: true }
  }
  const waitIdle = (sessionId) => {
    const offIdle = engine.on((ev) => {
      if (ev.sessionId !== sessionId || ev.type !== "done") return
      offIdle()
      setTimeout(() => {
        const next = (queues.get(sessionId) || []).shift()
        if (!next || (closed && !work)) return
        if (!(queues.get(sessionId) || []).length) queues.delete(sessionId)
        if (engine.isBusy(sessionId)) { (queues.get(sessionId) || queues.set(sessionId, []).get(sessionId)).unshift(next); return waitIdle(sessionId) }
        startPrompt(sessionId, next.text, { ...next.opts, pendingID: next.id }).catch(() => {})
      }, 50)
    })
  }

  const openSession = (id) => {
    const s = engine.getSession(id)
    watched.add(s.id)
    return {
      id: s.id, title: s.title, dir: s.dir, profile: s.profile,
      access: engine.accessMode(s), planMode: s.planMode === true, style: engine.outputStyleOf(s),
      todos: Array.isArray(s.todos) ? s.todos : [],
      busy: engine.isBusy(s.id),
      items: transcript(s),
      permissions: pendingPermissions(engine, s.id),
      forms: engine.listForms(s.id),
      queued: (s.pendingPrompts || []).map((p) => ({ id: p.id, text: p.text })),
      context: contextUsage(engine, s),
    }
  }
  const applyModes = (id, { access, planMode, style } = {}) => {
    if (access !== undefined) engine.setAccessMode(id, ACCESS.includes(access) ? access : "ask")
    if (planMode !== undefined) engine.setPlanMode(id, planMode === true, { by: "user" })
    if (style !== undefined && style !== null && style !== "") engine.setOutputStyle(id, style)
  }

  const H = {
    "agent.info": (p = {}) => {
      if (p.visuals === true) engine.showsVisuals = true // this panel draws show_visual previews itself
      let version = ""
      try { version = require("../../package.json").version } catch {}
      let styles = []
      try { styles = require("../styles").listStyles({ home, dir: p.directory || undefined }).map((s) => ({ id: s.id, name: s.name || s.id, description: s.description || "" })) } catch {}
      return {
        app: "BDCoder", version, home, editorId: info.id,
        models: modelChoices(engine),
        styles, access: ACCESS, thinking: settings.THINKING,
        settings: settings.readSettings({ home, engine }),
        settingsList: settings.SETTINGS.map(({ store, key, ...rest }) => rest),
      }
    },
    "agent.models": () => modelChoices(engine),
    // Chats of a folder. The folder is compared without case on Windows: VS Code says
    // "c:\work", the app saved "C:\work" for the same folder.
    "agent.sessions": (p = {}) => {
      const want = p.dir ? sameDir(String(p.dir)) : null
      return engine.listSessions().filter((s) => !want || sameDir(s.dir) === want).map((s) => sessionRow(s, engine)).sort((a, b) => b.updated - a.updated).slice(0, Math.max(1, Math.min(500, Number(p.limit) || 100)))
    },
    "agent.open": (p = {}) => openSession(String(p.sessionId || "")),
    "agent.create": async (p = {}) => {
      const profile = p.profile ? await resolveModel(p.profile) : undefined
      // "c:\x" from VS Code is saved as "C:\x", like the app and the CLI save it.
      const dir = p.dir ? String(p.dir).replace(/^([a-z]):/, (_m, d) => d.toUpperCase() + ":") : undefined
      const s = engine.createSession({ dir, profile, title: p.title ? String(p.title).slice(0, 120) : undefined })
      applyModes(s.id, p)
      return openSession(s.id)
    },
    "agent.prompt": (p = {}) => {
      const sessionId = String(p.sessionId || "")
      const text = String(p.text || "")
      const files = (Array.isArray(p.files) ? p.files : []).filter((f) => f && f.data && String(f.mime || "").startsWith("image/")).slice(0, 8).map((f) => ({ mime: String(f.mime), data: String(f.data) }))
      if (!sessionId) throw new Error("agent.prompt needs a sessionId")
      if (!text.trim() && !files.length) throw new Error("Write a message first.")
      engine.getSession(sessionId)
      const opts = { files }
      if (p.reasoningEffort && settings.THINKING.includes(p.reasoningEffort)) opts.reasoningEffort = p.reasoningEffort
      return startPrompt(sessionId, text, opts)
    },
    "agent.stop": (p = {}) => { const id = String(p.sessionId || ""); queues.delete(id); engine.interrupt(id); return { ok: true } },
    "agent.permission": (p = {}) => {
      const decision = ["once", "always", "deny"].includes(p.decision) ? p.decision : "deny"
      return { ok: engine.replyPermission(String(p.permissionId || ""), decision, { via: "editor" }) }
    },
    "agent.answer": (p = {}) => ({ ok: engine.replyForm(String(p.formId || ""), p.answer) }),
    "agent.dismiss": (p = {}) => ({ ok: engine.cancelForm(String(p.formId || ""), p.message ? String(p.message) : undefined) }),
    "agent.model": async (p = {}) => {
      const id = await resolveModel(p.profile)
      const s = engine.switchModel(String(p.sessionId || ""), id)
      const ctx = contextUsage(engine, s)
      if (ctx) send({ type: "context.usage", ...ctx })
      return { sessionId: s.id, profile: s.profile, context: ctx }
    },
    "agent.mode": (p = {}) => {
      const id = String(p.sessionId || "")
      applyModes(id, p)
      const s = engine.getSession(id)
      return { sessionId: id, access: engine.accessMode(s), planMode: s.planMode === true, style: engine.outputStyleOf(s) }
    },
    "agent.rename": (p = {}) => sessionRow(engine.renameSession(String(p.sessionId || ""), String(p.title || "").slice(0, 120)), engine),
    "agent.delete": (p = {}) => { engine.removeSession(String(p.sessionId || "")); return { ok: true } },
    /**
     * Take a user message and everything after it out of the chat, like "Rewind to
     * here" in the app. `text` (when given) must be that message's own words, so a
     * chat that changed meanwhile is never cut at the wrong place. Files stay as they are.
     */
    "agent.rewind": (p = {}) => {
      const id = String(p.sessionId || "")
      if (p.text !== undefined) {
        const m = engine.getSession(id).messages[Number(/^msg-(\d+)$/.exec(String(p.messageId || ""))?.[1])]
        const words = m && m.role === "user" ? (m.parts || []).filter((x) => x && x.type === "text" && !x.agentOnly).map((x) => String(x.text || "")) : null
        if (!words || !(words.length ? words : [""]).includes(String(p.text))) throw new Error("The chat has changed. Open it again, then rewind.")
      }
      engine.revertSession(id, String(p.messageId || ""))
      return openSession(id)
    },
    /** File changes of the latest turn or step: what can be undone or redone now. */
    "agent.changes": (p = {}) => {
      const id = String(p.sessionId || "")
      const step = engine.listStepSnapshots(id)[0], turn = engine.listSnapshots(id)[0]
      return { step: step ? { turn: step.turn, step: step.step } : null, turn: turn ? { turn: turn.turn } : null, redo: engine.listRedo(id).length > 0 }
    },
    "agent.undo": (p = {}) => {
      const id = String(p.sessionId || "")
      if (p.kind === "redo") engine.redoSession(id)
      else if (p.kind === "step") {
        const step = engine.listStepSnapshots(id)[0]
        if (!step) throw new Error("Nothing to undo: the agent has not changed any files in this chat.")
        engine.undoStepSession(id, step.turn, step.step)
      } else engine.undoSession(id)
      return openSession(id)
    },
    /** Chats to and from a file on this computer (same files as the app and `bdcoder session export / import`). */
    "agent.export": (p = {}) => {
      const ids = (Array.isArray(p.sessionIds) ? p.sessionIds : [p.sessionId]).map(String)
      return { count: ids.length, ...sessionFile.writeExport(String(p.file || ""), sessionFile.exportSessions(engine, ids)) }
    },
    "agent.import": async (p = {}) => {
      const dir = p.dir ? String(p.dir).replace(/^([a-z]):/, (_m, d) => d.toUpperCase() + ":") : undefined
      const made = []
      for (const entry of sessionFile.readExport(String(p.file || ""))) {
        let profile
        try { profile = await resolveModel(entry.session.profile) } catch { profile = await resolveModel(p.profile || "") }
        made.push(sessionRow(sessionFile.importEntry(engine, entry, { dir, profile }), engine))
      }
      return { sessions: made }
    },
    "agent.unwatch": (p = {}) => { watched.delete(String(p.sessionId || "")); return { ok: true } },
    "agent.settings.get": () => ({ settings: settings.readSettings({ home, engine }) }),
    "agent.settings.set": (p = {}) => {
      const value = settings.writeSetting({ home, engine }, p.id, p.value)
      lastJson = JSON.stringify(settings.readSettings({ home, engine }))
      return { id: p.id, value }
    },
    // Voice input, like the app's mic button: record on this computer (sox or
    // ffmpeg), then speech-to-text through the chat's provider or a local whisper.
    "agent.voice.status": async (p = {}) => {
      let profileId = ""
      try { profileId = p.sessionId ? engine.getSession(String(p.sessionId)).profile : "" } catch {}
      return require("../voice").status({ home, profileId: profileId || p.profile || "" })
    },
    "agent.voice.start": async () => {
      if (recording) throw new Error("Already recording.")
      const rec = await require("../voice").startRecording()
      if (closed || recording) { rec.stop().catch(() => {}); throw new Error("Already recording.") }
      recording = rec
      // how loud it is right now, for the sound wave in the editor
      levelTimer = setInterval(() => { const levels = rec.levels ? rec.levels() : []; if (levels.length && !closed) peer.notify("agent.voice", { levels }) }, 100)
      if (levelTimer.unref) levelTimer.unref()
      return { recording: true, tool: rec.tool }
    },
    "agent.voice.stop": async (p = {}) => {
      const rec = recording
      recording = null
      clearInterval(levelTimer)
      if (!rec) throw new Error("Not recording.")
      const bytes = await rec.stop()
      if (p.cancel) return { text: "" }
      let profileId = ""
      try { profileId = p.sessionId ? engine.getSession(String(p.sessionId)).profile : "" } catch {}
      return require("../voice").transcribe({ home, profileId: profileId || p.profile || "", bytes, mime: "audio/wav" })
    },
    // The BDCoder Settings pages (same pages as the app; core/bridge/pages.js).
    "agent.page": (p = {}) => require("./pages").pageData(engine, String(p.page || ""), { directory: p.directory ? String(p.directory) : undefined }),
    "agent.pageAction": async (p = {}) => {
      const r = await require("./pages").pageAction(engine, String(p.action || ""), p.args, { directory: p.directory ? String(p.directory) : undefined })
      lastJson = JSON.stringify(settings.readSettings({ home, engine }))
      return r
    },
    // Anything the CLI's control API offers (skills, MCP, memory, fallback, ...).
    "agent.call": (p = {}) => control.call(String(p.action || ""), p.args && typeof p.args === "object" ? p.args : {}),
  }
  for (const [method, fn] of Object.entries(H)) peer.handle(method, fn)

  peer.on("close", () => {
    closed = true
    off()
    clearInterval(levelTimer)
    if (recording) { const r = recording; recording = null; r.stop().catch(() => {}) }
    clearTimeout(timer)
    try { watcher && watcher.close() } catch {}
    if (!work) queues.clear()
  })
  return { methods: Object.keys(H), close: () => { closed = true; off() } }
}

module.exports = { contextUsage, attachAgent, slimEvent, transcript, sessionRow, pendingPermissions, modelChoices }
