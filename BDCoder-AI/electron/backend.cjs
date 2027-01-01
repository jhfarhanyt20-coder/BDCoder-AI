"use strict"
const { envGet } = require("../core/env")

/*
 * Electron-to-SDK adapter. This repository ships the SDK/core under the project
 * root, not inside electron/. Keep IPC responses in the {ok,data|error} shape
 * consumed by preload.cjs, and keep filesystem/provider secrets out of events.
 */
const fs = require("node:fs")
const { AsyncLocalStorage } = require("node:async_hooks")
const path = require("node:path")
const os = require("node:os")
const { execFile } = require("node:child_process")
const { promisify } = require("node:util")
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, Notification, globalShortcut, screen } = require("electron")
const { createBDCoder } = require("../sdk")
const { createServer } = require("../cli/server")
const { convertMessages, tailMessages } = require("./messages.cjs")
const updater = require("./updater.cjs")
const { setWindowTheme } = require("./window-theme.cjs")
const pane = require("./pane.cjs")
const { notices } = require("./notice.cjs")
const sessionFile = require("../core/session-file")
const { homeDir } = require("../core/util")
const profileStore = require("../core/llm/profiles")
const groupStore = require("../core/llm/groups")
const secrets = require("../core/store/secrets")
const providerMeta = require("../core/llm/provider-meta")
const { createBDCoderAccount, PROFILE_ID: BDCODER_PROFILE_ID } = require("./bdcoder-account.cjs")
const mcp = require("../core/mcp")
const trust = require("../core/harness/trust")
const plugins = require("../core/plugins")
const skills = require("../core/skills")
const catalog = require("../core/extensions/catalog")
const execFileAsync = promisify(execFile)
// Code panel files (only inside the open project folder).
const codeFiles = require("./code-files.cjs")

const home = homeDir()
fs.mkdirSync(home, { recursive: true })
const vibe = createBDCoder({ home, permission: "ask" })
const engine = vibe.engine
engine.showsVisuals = true // the app's chat draws show_visual previews (renderer/visual-card.js)
const uiStateFile = path.join(home, "electron-ui-state.json")
const memoriesFile = path.join(home, "memories.json")
const customProfilesFile = path.join(home, "profiles.json")
const authFile = path.join(home, "auth.json")
const providerDraftsFile = path.join(home, "provider-drafts.json")

let win = null
let server = null
let serverToken = envGet("SERVE_TOKEN") || null
let eventOff = null
let registered = false
let browserResultRegistered = false
let appUpdateRegistered = false
let providerWatcher = null
let providerWatchTimer = null
let vibecoderSyncOff = null
// Settings → Computer Use. On by default; a saved "off" is kept.
let computerUseEnabled = process.platform === "win32"
let lastToolIndex = null // Index status of the latest run ("N tools, M deferred")
let computerKillRegistered = false
let providerWatcherStarted = false
// What each half of the window has open. The split view shows a second chat with
// its own folder, chat, model and picked files; without it only mainView is used.
const newView = (from = {}) => ({ directory: from.directory || process.cwd(), sessionId: null, model: from.model || null, picked: new Set() })
const mainView = newView()
let paneView = null
const viewScope = new AsyncLocalStorage()
const view = {}
for (const key of ["directory", "sessionId", "model", "picked"]) Object.defineProperty(view, key, { get: () => (viewScope.getStore() || mainView)[key], set: (value) => { (viewScope.getStore() || mainView)[key] = value } })
let activeAgent = "BDCoder AI"
let subagentsEnabled = true
const runState = new Map()
const subagentContinuations = new Map()
const disabledAgents = new Set()
let backendClosing = false

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) } catch { return fallback }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(temp, file)
}
function providerDraftKey(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\x00-\x1F\x7F]/.test(value) || ["__proto__", "prototype", "constructor"].includes(value)) throw new Error("Invalid provider draft key.")
  return value
}
function readProviderDrafts() {
  const entries = readJson(providerDraftsFile, {})
  return entries && typeof entries === "object" && !Array.isArray(entries) ? entries : {}
}
function loadProviderDraft(key) {
  const entries = readProviderDrafts()
  if (!Object.prototype.hasOwnProperty.call(entries, key)) return null
  try {
    const draft = JSON.parse(secrets.decrypt(entries[key]))
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new Error()
    return draft
  } catch { throw new Error("The saved provider draft could not be decrypted. Remove the draft and re-enter its details.") }
}
function saveProviderDraft(a) {
  const key = providerDraftKey(a.key)
  if (!secrets.available()) throw new Error("Secure provider draft storage is unavailable on this platform. The draft was not saved.")
  if (!a.draft || typeof a.draft !== "object" || Array.isArray(a.draft)) throw new Error("Provider draft must be an object.")
  let serialized
  try { serialized = JSON.stringify(a.draft) } catch { throw new Error("Provider draft must contain JSON-compatible fields.") }
  if (serialized.length > 100000) throw new Error("Provider draft must be 100 KB or smaller.")
  const draft = JSON.parse(serialized)
  if (draft.apiKey != null && typeof draft.apiKey !== "string") throw new Error("The API key must be a string.")
  const apiKey = String(draft.apiKey || "").trim()
  if (apiKey.length > 4096) throw new Error("The API key is too long.")
  if (apiKey && !/^[\x20-\x7E]+$/.test(apiKey)) throw new Error("The API key contains non-ASCII characters. Re-enter the exact key from the provider dashboard.")
  draft.apiKey = a.clearApiKey === true ? "" : apiKey || loadProviderDraft(key)?.apiKey || ""
  const entries = readProviderDrafts()
  if (!Object.prototype.hasOwnProperty.call(entries, key) && Object.keys(entries).length >= 100) throw new Error("Remove an old provider draft before adding another.")
  // Encrypt the entire raw form so incomplete header/body text cannot leak credentials either.
  const stored = secrets.encrypt(JSON.stringify(draft))
  writeJson(providerDraftsFile, { ...entries, [key]: stored })
  return { key, saved: true }
}
function removeProviderDraft(key) {
  const entries = readProviderDrafts()
  const removed = Object.prototype.hasOwnProperty.call(entries, key)
  if (removed) {
    delete entries[key]
    writeJson(providerDraftsFile, entries)
  }
  return { key, removed }
}
function safeResolveDirectory(value) {
  const target = path.resolve(String(value || process.cwd()))
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error(`Directory does not exist: ${target}`)
  return target
}

// Project-scoped extensions/plugins/MCP servers are executable. Nothing from a
// new workspace is loaded until the user approves the exact files once.
const declinedTrust = new Set()
async function ensureProjectTrust(directory) {
  if (!directory) return true
  if (trust.isProjectTrusted(directory, home)) return true
  const signature = trust.projectSignature(directory)
  if (!signature) return true
  const key = `${path.resolve(directory)}|${signature}`
  if (declinedTrust.has(key)) return false
  const files = trust.projectFiles(directory)
  const relative = files.map((file) => path.relative(directory, file).replace(/\\/g, "/"))
  const options = {
    type: "warning",
    buttons: ["Trust and load project tools", "Keep disabled"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: "Trust this project?",
    message: "This workspace contains executable extensions, plugins or MCP servers.",
    detail: `${relative.slice(0, 12).join("\n")}${relative.length > 12 ? `\n…and ${relative.length - 12} more` : ""}\n\nThese files can run code with your Windows account. Only trust a project whose files you have reviewed. Global plugins stay enabled either way.`,
  }
  const result = win && !win.isDestroyed()
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  if (result.response === 0) {
    trust.trustProject(directory, home)
    declinedTrust.delete(key)
    return true
  }
  declinedTrust.add(key)
  return false
}
function slug(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
}
const PROTECTED_PROVIDER_HEADERS = /authorization|auth|cookie|api[_-]?key|token|secret|password|credential|^user-agent$|^x-opencode-/i
function providerHeaders(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {}
  const out = {}
  for (const [rawName, rawValue] of Object.entries(source)) {
    const name = String(rawName || "").trim()
    const headerValue = String(rawValue == null ? "" : rawValue).trim()
    if (!name || !headerValue) continue
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error(`Invalid provider header name "${name}".`)
    if (PROTECTED_PROVIDER_HEADERS.test(name)) throw new Error(`${name} is a protected credential header. Use the API key field instead of storing secrets in provider headers.`)
    if (/\r|\n/.test(headerValue)) throw new Error(`Provider header "${name}" contains a line break.`)
    if (headerValue.length > 4096) throw new Error(`Provider header "${name}" is too long.`)
    out[name] = headerValue
  }
  return out
}
function providerBodyValue(value, pathName) {
  if (Array.isArray(value)) return value.map((item, index) => providerBodyValue(item, `${pathName}[${index}]`))
  if (!value || typeof value !== "object") return value
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error(`Unsafe request body key "${key}".`)
    if (/api[_-]?key|token|secret|password|authorization|auth|cookie|credential/i.test(key)) throw new Error(`${pathName}.${key} looks like a credential. Keep secrets in the API key field.`)
    out[key] = providerBodyValue(item, `${pathName}.${key}`)
  }
  return out
}
function providerBody(value) {
  if (value == null) return {}
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Extra request body must be a JSON object.")
  const out = providerBodyValue(value, "body")
  if (JSON.stringify(out).length > 50000) throw new Error("Extra request body must be 50 KB or smaller.")
  return out
}
function publicProviderBody(value) {
  if (Array.isArray(value)) return value.map(publicProviderBody)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/api[_-]?key|token|secret|password|authorization|auth|cookie|credential/i.test(key) && !["__proto__", "prototype", "constructor"].includes(key))
    .map(([key, item]) => [key, publicProviderBody(item)]))
}
function idOf(a = {}) { return a.sessionID || a.sessionId || a.id || view.sessionId || null }
function requireSession(id) {
  if (!id) throw new Error("No active session. Create or open a session first.")
  return engine.getSession(id)
}
function persistUIState() { writeJson(uiStateFile, { directory: mainView.directory, selectedModel: mainView.model, activeAgent, computerUse: { enabled: computerUseEnabled }, [updater.PREF_KEY]: updater.serializePrefs() }) }
// Things the window does once, however many chats it shows: only the first page gets them.
const WINDOW_EVENTS = new Set(["notification.chime", "notification.clicked", "computer.stopped", "app.openUrl"])
function sendMain(channel, payload) {
  try { if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) win.webContents.send(channel, payload) } catch {}
}
function send(channel, payload) {
  sendMain(channel, payload)
  if (channel === "vibe:event" && !WINDOW_EVENTS.has(payload && payload.type)) { try { pane.current()?.send(channel, payload) } catch {} }
}
pane.onChange((guest) => { if (!guest) { paneView = null; sendMain("vibe:pane", { type: "gone" }) } })
function emitUI(type, sessionID, data = {}) {
  const payloadData = { ...data }
  if (sessionID && !payloadData.sessionID) payloadData.sessionID = sessionID
  send("vibe:event", { type, sessionID: sessionID || payloadData.sessionID || null, data: payloadData, ...payloadData })
}
function normalizeResult(result) {
  if (result && typeof result === "object" && result.ok === false) throw new Error(result.error || "Operation failed")
  if (result && typeof result === "object" && result.ok === true && Object.prototype.hasOwnProperty.call(result, "data")) return result.data
  if (result && typeof result === "object" && result.ok === true) { const { ok, ...rest } = result; return rest }
  return result
}
function readMemory() {
  const d = readJson(memoriesFile, [])
  return Array.isArray(d) ? d.filter((x) => x && typeof x.text === "string") : []
}
function saveMemory(entries) { writeJson(memoriesFile, entries.slice(-500)) }
function selectedProfileId() {
  // Choose only a provider represented in the current Composer catalog. This
  // prevents an unconfigured built-in profile or a deleted/stale selection from
  // becoming the default for a new session.
  const rows = modelRows()
  const available = new Set(rows.map((row) => row.providerID))
  if (view.model) {
    const pid = view.model.split("/")[0]
    // A fallback group is selected as one entry; the session stores its full
    // "group/<id>" identity so every run follows the same chain.
    if (pid === "group" && available.has("group")) return view.model
    if (available.has(pid)) return pid
  }
  const preferred = ["openai", "groq-gpt-oss-120b"].find((id) => available.has(id))
  if (preferred) return preferred
  // The first row may be the Fallback model: its identity is "group/<id>", never
  // the bare word "group" (that gave "Unknown model profile "group"" when the
  // selected provider had just left the list).
  const first = rows[0]
  if (!first) return null
  return first.providerID === "group" ? `group/${first.id}` : first.providerID
}
function profileFormat(value) {
  const fmt = String(value || "chat").toLowerCase()
  if (fmt === "chat" || fmt === "openai-chat") return "openai-chat"
  if (fmt === "responses" || fmt === "openai-responses") return "openai-responses"
  if (fmt === "anthropic") return "anthropic"
  // video / audio providers: used by the agent's media tools, never for chat
  if (fmt === "video" || fmt === "audio") return fmt
  throw new Error(`Unsupported provider format "${value}". Use chat, responses, anthropic, video or audio.`)
}
function profileApiFormat(value) { return value === "openai-responses" || value === "responses" ? "responses" : value === "anthropic" ? "anthropic" : value === "video" || value === "audio" ? value : "chat" }
const mediaModels = require("../core/llm/media")
// Model lists of video / audio providers come from the same OpenAI-style /models route.
const listFormat = (apiFormat) => (apiFormat === "video" || apiFormat === "audio" ? "chat" : apiFormat)
function customProfiles(profileList = engine.listProfiles()) {
  const built = new Set(profileStore.BUILTIN.map((p) => p.id))
  return profileList.filter((p) => !built.has(p.id))
}
function customProviderRows(profileList = engine.listProfiles()) {
  return customProfiles(profileList).map((p) => ({
    id: p.id,
    name: p.name || p.label || p.id,
    label: p.label || p.name || p.id,
    baseURL: p.baseURL,
    apiFormat: profileApiFormat(p.format),
    format: p.format,
    hasKey: profileStore.hasKey(p, home),
    maskedKey: profileStore.hasKey(p, home) ? "••••••••" : "",
    headers: Object.fromEntries(Object.entries(p.headers || {}).filter(([name]) => !PROTECTED_PROVIDER_HEADERS.test(name))),
    body: p.quirks?.extraBody && typeof p.quirks.extraBody === "object" ? publicProviderBody(p.quirks.extraBody) : {},
    models: Array.isArray(p.models) && p.models.length
      ? p.models
      : [{ id: p.model, context: p.contextLimit, output: p.maxOutput, image: !!p.image }],
    scope: p.scope || "global",
    disabled: !!p.disabled,
  }))
}
const imageCheck = require("../core/llm/image-check")
function modelRows(profileList = engine.listProfiles()) {
  const built = new Set(profileStore.BUILTIN.map((p) => p.id))
  const custom = []
  const configuredBuiltins = []

  for (const p of profileList) {
    if (!p || !p.id || p.disabled) continue
    const isBuiltin = built.has(p.id)
    const hasKey = !!p.noAuth || profileStore.hasKey(p, home)

    // Keep public/custom endpoints available even if they need no API key.
    // Built-ins, however, should not crowd the picker unless configured; this
    // was the source of old Anthropic/OpenAI groups lingering above new custom
    // providers when those built-ins had no credentials.
    if (isBuiltin && !hasKey) continue

    const models = Array.isArray(p.models) && p.models.length
      ? p.models
      : [{ id: p.model, context: p.contextLimit, output: p.maxOutput, image: p.image }]

    for (const m of models) {
      if (!m || !m.id) continue
      // video / audio models are listed too, marked, so they can be picked in the
      // composer (the message becomes the prompt); chat models stay as they were
      // Every model of a provider is listed; the model decides the endpoint by
      // itself (chat -> chat completions, video -> /videos, audio -> /audio/...).
      const kind = mediaModels.effectiveKind(p, m.id)
      const row = {
        providerID: p.id,
        id: String(m.id),
        name: String(m.name || m.id) + (kind === "chat" ? "" : ` · ${kind}`),
        kind,
        providerName: String(p.name || p.label || p.id),
        context: Number(m.context || p.contextLimit) || 0,
        output: Number(m.output || p.maxOutput) || 0,
        // the model's own entry decides (as in the engine), and a provider that refused pictures takes none
        image: !!(typeof m.image === "boolean" ? m.image : p.image) && !imageCheck.isBlind({ baseURL: p.baseURL, model: m.id }, home),
        hasKey,
        isBuiltin,
        // BDCoder account models carry a Free flag and capability tags.
        ...(m.free ? { free: true } : {}),
        ...(Array.isArray(m.tags) && m.tags.length ? { tags: m.tags.map(String).slice(0, 8) } : {}),
      }
      ;(isBuiltin ? configuredBuiltins : custom).push(row)
    }
  }

  // Custom providers first, with configured built-ins afterwards. A new or
  // renamed provider is visible without scrolling through unrelated defaults.
  // The fallback group is one selectable entry above every provider.
  const providerRows = [...custom, ...configuredBuiltins]
  const groupRows = groupStore.listGroups(home)
    .filter((g) => Array.isArray(g.models) && g.models.length)
    .map((g) => {
      const cursor = Math.min(Math.max(0, Number(g.cursor) || 0), g.models.length - 1)
      // Mirror the engine: the active model is the sticky cursor when it still
      // resolves, otherwise the next usable model in the chain. Its context
      // window is what the ring and compaction must use.
      let active = null
      let activeKey = ""
      for (let k = 0; k < g.models.length; k++) {
        const key = g.models[(cursor + k) % g.models.length]
        const row = providerRows.find((item) => `${item.providerID}/${item.id}` === key)
        if (row) { active = row; activeKey = key; break }
      }
      return {
        providerID: "group",
        id: g.id,
        name: g.name || "Fallback model",
        providerName: g.name || "Fallback model",
        // Composer context/image behavior follows the model at the sticky cursor.
        context: Number(active?.context) || 0,
        output: Number(active?.output) || 0,
        image: !!active?.image,
        hasKey: true,
        isBuiltin: true,
        isGroup: true,
        groupModels: g.models.slice(),
        groupCursor: cursor,
        activeModel: activeKey,
      }
    })
  return [...groupRows, ...providerRows]
}
function providerCatalogData() {
  const profileList = engine.listProfiles()
  reconcileSelectedModel(profileList)
  return {
    custom: customProviderRows(profileList),
    formats: [
      { id: "chat", label: "OpenAI Chat Completions" },
      { id: "responses", label: "OpenAI Responses" },
      { id: "anthropic", label: "Anthropic Messages" },
    ],
    models: modelRows(profileList),
    selectedModel: view.model,
    fallback: groupStore.getGroup("fallback", home),
    source: {
      profilesFile: customProfilesFile,
      authFile,
    },
    changedAt: Date.now(),
  }
}

function reconcileSelectedModel(profileList = null) {
  if (!view.model) return false
  const valid = modelRows(profileList || engine.listProfiles()).some((row) => `${row.providerID}/${row.id}` === view.model)
  if (valid) return false
  view.model = null
  persistUIState()
  return true
}

function scheduleProviderRefresh(reason = "disk-change") {
  if (providerWatchTimer) clearTimeout(providerWatchTimer)
  providerWatchTimer = setTimeout(() => {
    providerWatchTimer = null
    try {
      // The model metadata catalog is also disk-backed; clear its in-memory
      // snapshot when an external editor replaces it.
      if (reason === "models.dev.json") providerMeta.reloadModelsDevFromDisk?.()
      // Profiles and auth are loaded from disk on every read. Reconcile the
      // persisted model choice before notifying the renderer; never include keys.
      const selectedReset = viewScope.run(mainView, () => reconcileSelectedModel())
      if (paneView) viewScope.run(paneView, () => reconcileSelectedModel())
      const profiles = engine.listProfiles()
      emitUI("providers.changed", null, {
        reason,
        count: profiles.length,
        selectedModel: mainView.model,
        selectedReset,
        changedAt: Date.now(),
      })
    } catch (error) {
      emitUI("app.error", null, {
        title: "Provider refresh failed",
        message: String(error?.message || error),
      })
    }
  }, 180)
  providerWatchTimer.unref?.()
}

function startProviderWatcher() {
  if (providerWatcherStarted) return
  providerWatcherStarted = true
  try {
    // Watch the containing directory, not just the file handle: editors commonly
    // replace JSON files atomically via rename, which invalidates file watchers.
    providerWatcher = fs.watch(home, { persistent: false }, (_event, filename) => {
      const name = filename == null ? "" : String(filename)
      // Only the provider metadata files need a catalog reload. A missing
      // filename (common on Windows) used to refresh the whole provider UI for
      // every session/draft/cursor write, which made provider clicks feel slow.
      if (["profiles.json", "auth.json", "provider-meta.json", "models.dev.json"].includes(name)) {
        scheduleProviderRefresh(name)
      }
    })
    providerWatcher.on("error", (error) => {
      try { providerWatcher?.close() } catch {}
      providerWatcher = null
      providerWatcherStarted = false
      emitUI("app.error", null, {
        title: "Provider file watcher stopped",
        message: String(error?.message || error),
      })
    })
  } catch (error) {
    providerWatcherStarted = false
    // The manual refresh button and explicit provider IPC actions remain usable.
    console.warn("[bdcoder] provider file watcher unavailable:", error?.message || error)
  }
}

function stopProviderWatcher() {
  if (providerWatchTimer) clearTimeout(providerWatchTimer)
  providerWatchTimer = null
  try { providerWatcher?.close() } catch {}
  providerWatcher = null
  providerWatcherStarted = false
}
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function scheduleSubagentContinuation(sessionID, event) {
  const subagentID = event.subagentId
  if (!sessionID || !subagentID || event.subagentBackground === false || subagentContinuations.has(subagentID)) return
  const job = (async () => {
    const deadline = Date.now() + 30 * 60 * 1000
    // Several helpers started together: continue once, after the last one is
    // done (one answer for all of them, not one repeat per helper).
    const othersRunning = () => {
      try { return engine.listSubagents(sessionID).some((m) => m.id !== subagentID && m.status === "running" && m.background !== false) } catch { return false }
    }
    while (!backendClosing && Date.now() < deadline) {
      if (engine.isBusy(sessionID) || othersRunning()) { await waitMs(250); continue }
      const details = engine.subagentDetails(subagentID)
      if (!details) return
      try {
        const child = engine.getSession(details.childSessionId)
        if (child.subagentResultDeliveredAt) return
      } catch { return }
      try {
        runState.set(sessionID, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null })
        emitUI("session.execution.started", sessionID, { source: "subagent-result", subagentID })
        const prompt = "A background subagent has finished. Review the attached subagent result, report the useful answer to the user now, and continue any work that depended on it. Do not say you are still waiting."
        for await (const _event of vibe.session.prompt(sessionID, prompt, { agentOnly: true, summaryModel: "session" })) {}
        return
      } catch (error) {
        if (/Session is busy/i.test(String(error?.message || error))) { await waitMs(120); continue }
        const state = runState.get(sessionID)
        if (state) state.failed = String(error?.message || error)
        flushText(sessionID); flushReasoning(sessionID)
        emitUI("session.execution.failed", sessionID, { error: { message: String(error?.message || error) }, persisted: true, source: "subagent-result", subagentID })
        runState.delete(sessionID)
        return
      }
    }
  })().finally(() => subagentContinuations.delete(subagentID))
  subagentContinuations.set(subagentID, job)
}
function flushText(sessionID) {
  const s = runState.get(sessionID)
  if (!s || !s.text) return
  emitUI("session.text.ended", sessionID, { assistantMessageID: s.assistantMessageID, ordinal: s.ordinal, text: s.text })
  s.text = ""
  s.ordinal += 1
  s.assistantMessageID = `asst_${Date.now().toString(36)}_${s.ordinal}`
}
/** Does the agent's last reply wait for the user's answer? */
function waitsForUser(session) {
  const last = (session.messages || []).at(-1)
  if (!last || last.role !== "assistant") return false
  return require("../core/agent/speech-guard").asksUser(last.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n"))
}
function flushReasoning(sessionID) {
  const s = runState.get(sessionID)
  if (s?.reasoningStarted) {
    emitUI("session.reasoning.ended", sessionID, { assistantMessageID: s.assistantMessageID })
    s.reasoningStarted = false
  }
}
function onEngineEvent(ev) {
  const sid = ev.sessionId || ev.sessionID || null
  const data = { ...ev }
  delete data.sessionId
  // emitUI's first argument is the renderer-facing event name. Never let the
  // engine's raw `type` field overwrite mappings such as compaction.end ->
  // session.compaction.ended; that left a successfully saved checkpoint card
  // spinning forever in the renderer.
  delete data.type
  // Child-run events have their own timeline. Never feed their text/tool deltas
  // into the parent's streaming state; the renderer routes this envelope to the
  // clickable subagent view. Permission prompts remain parent-visible below.
  if (ev.subagentId && ev.type !== "permission.ask") {
    emitUI("subagent.event", sid, { ...data, eventType: ev.type })
    if (ev.type === "subagent.result") scheduleSubagentContinuation(sid, ev)
    return
  }
  switch (ev.type) {
    case "prompts.attached": emitUI("session.prompts.attached", sid, { ids: ev.ids }); break
    case "connector.changed": emitUI("connector.changed", null, { connector: ev.connector }); break
    case "schedule.started": {
      // A scheduled run streams into its own chat like a normal prompt.
      if (sid) {
        runState.set(sid, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null, source: "schedule" })
        emitUI("session.execution.started", sid, { source: "schedule", scheduleId: ev.scheduleId })
      }
      emitUI("schedule.started", sid, data)
      break
    }
    case "side.started": {
      // A chat the user moved out of another one streams like a normal prompt.
      if (sid) {
        runState.set(sid, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null, source: "side" })
        emitUI("session.execution.started", sid, { source: "side", parentId: ev.parentId })
      }
      emitUI("side.started", sid, data)
      break
    }
    case "text.reset": {
      // the engine dropped a reply that got stuck in a word loop: take it off the screen
      const st = sid && runState.get(sid)
      if (st) { st.text = ""; st.ordinal = (st.ordinal || 0) + 1 }
      emitUI("session.text.reset", sid, { assistantMessageID: st ? st.assistantMessageID : undefined })
      break
    }
    case "text.delta": {
      if (!sid) break
      const state = runState.get(sid) || { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null }
      runState.set(sid, state)
      state.text += String(ev.delta || "")
      if (state.text.trim()) flushReasoning(sid) // the answer has begun: the thinking clock stops here
      emitUI("session.text.delta", sid, { assistantMessageID: state.assistantMessageID, ordinal: state.ordinal, delta: String(ev.delta || "") })
      break
    }
    case "reasoning.delta": {
      if (!sid) break
      const state = runState.get(sid) || { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null }
      runState.set(sid, state)
      if (!state.reasoningStarted && state.text.trim()) flushText(sid) // thinking again after some text: a new row below it
      if (!state.reasoningStarted) { state.reasoningStarted = true; emitUI("session.reasoning.started", sid, { assistantMessageID: state.assistantMessageID }) }
      emitUI("session.reasoning.delta", sid, { assistantMessageID: state.assistantMessageID, delta: String(ev.delta || "") })
      break
    }
    case "tool.draft": {
      // the model is still writing this call (a big file): show it live
      if (!sid) break
      flushText(sid); flushReasoning(sid)
      emitUI("session.tool.draft", sid, { id: ev.id, name: ev.name, path: String(ev.path || ""), lines: Number(ev.lines) || 0, chars: Number(ev.chars) || 0 })
      break
    }
    case "tool.start": {
      flushText(sid); flushReasoning(sid)
      const input = ev.args && typeof ev.args === "object" ? ev.args : {}
      emitUI("session.tool.input.started", sid, { id: ev.id, name: ev.name, input })
      emitUI("session.tool.input.ended", sid, { id: ev.id, name: ev.name, input })
      emitUI("session.tool.called", sid, { id: ev.id, name: ev.name, input })
      break
    }
    case "tool.end": {
      const output = String(ev.output ?? "")
      const content = [{ type: "text", text: output }]
      const shot = ev.screenshot
      if (shot && typeof shot.data === "string" && shot.data) {
        const mime = String(shot.mime || "image/png")
        content.push({
          type: "image",
          mime,
          dataUrl: `data:${mime};base64,${shot.data}`,
          url: String(shot.url || ""),
          title: String(shot.title || ""),
          tabID: String(shot.tabID || ""),
        })
      }
      const metadata = { ...(ev.stats || {}), ...(Number.isFinite(ev.durationMs) ? { durationMs: ev.durationMs } : {}), ...(Array.isArray(ev.artifacts) ? { artifacts: ev.artifacts } : {}) }
      const auto = ev.autoApproved === true ? { autoApproved: true } : {}
      emitUI(ev.isError ? "session.tool.failed" : "session.tool.success", sid, ev.isError
        ? { id: ev.id, name: ev.name, error: { message: output }, content, metadata, ...auto }
        : { id: ev.id, name: ev.name, content, metadata, ...auto })
      break
    }
    // The phone remote (core/remote): its message shows as the user's, and its chats and model picks reach this window.
    case "remote.prompt": emitUI("session.remote.prompt", sid, { text: ev.text, queued: ev.queued === true }); break
    case "remote.created": emitUI("session.remote.changed", sid, { what: "created" }); break
    case "remote.changed": emitUI("session.remote.changed", sid, data); break
    case "remote.status": keepAwake(!!(ev.status && ev.status.on)); emitUI("remote.status", null, { status: ev.status }); break
    case "run.start":
      // a run this window did not start (phone, VS Code): show it as running here too
      if (sid && !runState.has(sid)) {
        runState.set(sid, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null, source: "remote" })
        emitUI("session.execution.started", sid, { source: "remote" })
      }
      emitUI("session.pulse.started", sid, data); break
    case "step.start": emitUI("session.pulse.step.started", sid, data); break
    case "step.end": emitUI("session.pulse.step.ended", sid, data); break
    case "permission.lock": emitUI("session.permission.locked", sid, data); break
    case "recipe.start": emitUI("session.recipe.started", sid, data); break
    case "usage":
      emitUI("session.step.ended", sid, {
        assistantMessageID: `${runState.get(sid)?.assistantMessageID || "usage"}-step-${ev.step || 0}`,
        model: ev.model,
        cost: ev.cost,
        costSource: ev.costSource,
        tokens: {
          input: Number(ev.input) || 0,
          output: Number(ev.output) || 0,
          reasoning: Number(ev.reasoning) || 0,
          cache: {
            read: Number(ev.cache?.read) || 0,
            write: Number(ev.cache?.write) || 0,
          },
        },
      })
      break
    case "permission.ask":
      emitUI("session.permissions", sid, { permissionId: ev.permissionId, tool: ev.tool, subject: ev.subject, ...(ev.subagentId ? { subagentId: ev.subagentId } : {}) })
      break
    case "error": {
      const message = String(ev.message || "Agent step failed")
      if (sid) {
        const state = runState.get(sid) || { text: "", reasoningStarted: false }
        state.failed = message
        state.failureCode = ev.code || null
        state.retryable = ev.retryable !== false
        runState.set(sid, state)
      }
      emitUI("session.step.failed", sid, {
        error: { message, ...(ev.code ? { code: ev.code } : {}) },
        retryable: ev.retryable !== false,
        persisted: true,
      })
      break
    }
    case "done": {
      flushText(sid); flushReasoning(sid)
      const state = runState.get(sid)
      if (ev.reason === "interrupted") emitUI("session.execution.interrupted", sid, { reason: "user", ...(state?.source ? { source: state.source } : {}) })
      else if (ev.reason === "error" || state?.failed) emitUI("session.execution.failed", sid, {
        error: {
          message: state?.failed || "The run failed.",
          ...(state?.failureCode ? { code: state.failureCode } : {}),
        },
        retryable: state?.retryable !== false,
        persisted: true,
        ...(state?.source ? { source: state.source } : {}),
      })
      else emitUI("session.execution.succeeded", sid, { reason: ev.reason || "stop", ...(state?.source ? { source: state.source } : {}) })
      runState.delete(sid)
      // a message the user sent while this chat was busy waits in the queue:
      // run it now that the chat is free (like a typed follow-up)
      if (sid && ev.reason !== "interrupted") setTimeout(() => drainBusyQueue(sid), 250)
      break
    }
    case "compaction.start": emitUI("compaction.start", sid, data); emitUI("session.compaction.started", sid, data); break
    case "compaction.delta": emitUI("compaction.delta", sid, data); emitUI("session.compaction.delta", sid, data); break
    case "compaction.end": emitUI("compaction.end", sid, data); emitUI("session.compaction.ended", sid, data); break
    // V-10: `question` -> the renderer's interactive form card. The renderer
    // refreshes the pending list; these events make it instant instead of
    // waiting for the 1.5 s poll.
    case "question.ask": emitUI("form.created", sid, { form: ev.form }); break
    case "question.replied": emitUI("form.replied", sid, { form: ev.form, answers: ev.answers }); break
    case "question.cancelled": emitUI("form.cancelled", sid, { form: ev.form, message: ev.message }); break
    case "shell.started": emitUI("session.shell.started", sid, { shell: ev.shell }); break
    case "shell.output": emitUI("session.shell.output", sid, { shell: ev.shell, delta: ev.delta || "" }); break
    case "shell.input": emitUI("session.shell.input", sid, { shell: ev.shell, bytes: ev.bytes || 0, eof: !!ev.eof }); break
    case "shell.waiting": emitUI("session.shell.waiting", sid, { shell: ev.shell, prompt: ev.prompt || "" }); break
    case "shell.backgrounded": emitUI("session.shell.backgrounded", sid, { shell: ev.shell }); break
    case "shell.ended": emitUI("session.shell.ended", sid, { shell: ev.shell }); break
    case "shell.completed": emitUI("session.shell.completed", sid, { shell: ev.shell, output: ev.output || "" }); break
    case "shell.resume.started": {
      runState.set(sid, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null, source: "shell-result" })
      emitUI("session.execution.started", sid, { source: "shell-result" })
      break
    }
    case "todo.update": emitUI("todo.updated", sid, data); break
    case "tether.connected": case "tether.disconnected": case "tether.active": emitUI("tether.status", null, { status: engine.tetherStatus() }); break
    case "tools.index": lastToolIndex = { total: ev.total || 0, deferred: ev.deferred || 0, text: ev.text || "" }; emitUI("tools.index", sid, data); break
    default: emitUI(ev.type || "engine.event", sid, data)
  }
}
// While the phone remote is on the computer must not fall asleep (the screen may turn off).
let awakeId = null
function keepAwake(on) {
  try {
    const { powerSaveBlocker } = require("electron")
    if (on && awakeId === null) awakeId = powerSaveBlocker.start("prevent-app-suspension")
    else if (!on && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null }
  } catch {}
}
function internalMessagesToUI(session) { return convertMessages(session) }

function profileDetails(id) {
  const p = engine.listProfiles().find((x) => x.id === id)
  if (!p) throw new Error(`Unknown provider: ${id}`)
  return p
}
function profileApiKey(p, candidate) {
  const provided = String(candidate || "").trim()
  return provided || (p.noAuth ? "" : profileStore.getKey(p, home))
}
function deleteCustomProfile(id) {
  if (profileStore.BUILTIN.some((p) => p.id === id)) throw new Error("Built-in providers cannot be deleted")
  const list = readJson(customProfilesFile, [])
  const next = list.filter((p) => p.id !== id)
  if (next.length === list.length) throw new Error(`Custom provider not found: ${id}`)
  writeJson(customProfilesFile, next)
  const auth = readJson(authFile, {})
  if (Object.prototype.hasOwnProperty.call(auth, id)) { delete auth[id]; writeJson(authFile, auth) }
  if (view.model?.startsWith(id + "/")) view.model = null
  persistUIState()
  return { removed: true }
}

// "Sign in with BDCoder": device-code sign-in, an encrypted app token and the
// free models kept as the "BDCoder AI" provider profile. See bdcoder-account.cjs.
const bdcoderAccount = createBDCoderAccount({
  deviceName: `BDCoder on ${os.hostname()}`.slice(0, 60),
  openExternal: (url) => shell.openExternal(url),
  emit: (type, data) => emitUI(type, null, data),
  keys: {
    get: () => { try { return profileStore.getKey({ id: BDCODER_PROFILE_ID }, home) } catch { return "" } },
    set: (value) => engine.setKey(BDCODER_PROFILE_ID, value),
    clear: () => engine.setKey(BDCODER_PROFILE_ID, ""),
  },
  profiles: {
    exists: () => engine.listProfiles().some((p) => p.id === BDCODER_PROFILE_ID),
    upsert: (profile) => {
      const current = engine.listProfiles().find((p) => p.id === BDCODER_PROFILE_ID)
      // Keep the user's own choices (enabled/disabled, chosen model) across refreshes.
      const keep = current ? { disabled: !!current.disabled, ...(profile.models.some((m) => m.id === current.model) ? { model: current.model } : {}) } : {}
      engine.upsertProfile({ ...profile, ...keep })
      scheduleProviderRefresh("vibecoder-models")
    },
    remove: () => {
      if (readJson(customProfilesFile, []).some((p) => p.id === BDCODER_PROFILE_ID)) deleteCustomProfile(BDCODER_PROFILE_ID)
      scheduleProviderRefresh("vibecoder-signed-out")
    },
  },
})


// ---- Computer Use (desktop host side) ----
// The engine's computer_* tools call these hooks: while the agent controls the
// computer the app window steps aside (so it is not in the way of screenshots
// and clicks), a small always-on-top badge says so, and Ctrl+Alt+Esc stops it.
let computerOverlay = null
let computerActiveSession = null
let computerMinimizedApp = false
const COMPUTER_BADGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:600 13px "Segoe UI",system-ui,sans-serif;-webkit-user-select:none;user-select:none}
/* A soft glow around the whole screen says the agent is in control. */
.edge{position:fixed;inset:0;border:2px solid rgba(255,138,61,.85);box-shadow:inset 0 0 28px 6px rgba(255,138,61,.45);pointer-events:none;animation:g 2.4s ease-in-out infinite}
@keyframes g{50%{box-shadow:inset 0 0 18px 3px rgba(255,138,61,.28)}}
.wrap{position:fixed;inset:0;display:flex;align-items:flex-start;justify-content:center;padding-top:14vh;pointer-events:none}
.pill{display:flex;align-items:center;gap:9px;height:34px;padding:0 16px;border-radius:17px;background:rgba(18,20,26,.88);color:#f3f4f8;box-shadow:0 6px 22px rgba(0,0,0,.4);border:1px solid rgba(255,138,61,.55)}
.dot{width:9px;height:9px;border-radius:50%;background:#ff4f7b;box-shadow:0 0 0 0 rgba(255,79,123,.7);animation:p 1.4s infinite}
@keyframes p{70%{box-shadow:0 0 0 8px rgba(255,79,123,0)}100%{box-shadow:0 0 0 0 rgba(255,79,123,0)}}
kbd{font:600 12px "Segoe UI",sans-serif;background:rgba(255,255,255,.14);padding:2px 6px;border-radius:5px}
</style></head><body><div class="edge"></div><div class="wrap"><div class="pill"><span class="dot"></span><span>BDCoder is using your computer</span><span>·</span><span>Press <kbd>Ctrl+Alt+Esc</kbd> to stop</span></div></div></body></html>`

function showComputerBadge() {
  try {
    if (!computerOverlay || computerOverlay.isDestroyed()) {
      computerOverlay = new BrowserWindow({
        width: 800, height: 600, frame: false, transparent: true, resizable: false, movable: false,
        focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, fullscreenable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
      })
      computerOverlay.setAlwaysOnTop(true, "screen-saver")
      computerOverlay.setIgnoreMouseEvents(true) // clicks pass through to the app below
      computerOverlay.setContentProtection(true) // kept out of the agent's screenshots
      computerOverlay.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(COMPUTER_BADGE_HTML))
    }
    const area = screen.getPrimaryDisplay().workArea
    // The whole screen: the glow runs along every edge and the label sits a little
    // above the middle (clear of the app's own text). Clicks pass through and screenshots never include it.
    computerOverlay.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height })
    computerOverlay.showInactive()
  } catch {}
}
function hideComputerBadge() { try { if (computerOverlay && !computerOverlay.isDestroyed()) computerOverlay.hide() } catch {} }
function ownWindowHandle() {
  try { const h = win.getNativeWindowHandle(); return h.length >= 8 ? h.readBigUInt64LE(0).toString() : String(h.readUInt32LE(0)) } catch { return "" }
}

// The window as it was before Computer Use made it a side panel.
let computerSideSaved = null
function sideWindowBegin() {
  if (computerSideSaved) return true // already the side panel: keep the real size that was saved
  try {
    if (!win || win.isDestroyed() || win.isFullScreen()) return false
    const maximized = win.isMaximized()
    if (maximized) win.unmaximize()
    const bounds = maximized ? win.getNormalBounds() : win.getBounds()
    const [minW, minH] = win.getMinimumSize()
    computerSideSaved = { bounds, maximized, minW, minH, onTop: win.isAlwaysOnTop() }
    const area = screen.getDisplayMatching(bounds).workArea
    const w = Math.round(Math.min(440, Math.max(360, area.width * 0.27)))
    win.setMinimumSize(320, 400)
    win.setBounds({ x: area.x + area.width - w, y: area.y, width: w, height: area.height })
    win.setAlwaysOnTop(true, "floating") // the other app never covers the chat
    return true
  } catch {
    computerSideSaved = null
    return false
  }
}
function sideWindowEnd() {
  const saved = computerSideSaved
  computerSideSaved = null
  if (!saved || !win || win.isDestroyed()) return
  try {
    win.setAlwaysOnTop(!!saved.onTop)
    if (win.isMinimized()) win.restore()
    win.setMinimumSize(saved.minW || 980, saved.minH || 640)
    win.setBounds(saved.bounds)
    if (saved.maximized) win.maximize()
    win.show()
    win.focus()
  } catch {}
}

const computerHooks = {
  async begin({ session }) {
    const sid = session && (session.parentId || session.id)
    if (computerActiveSession) return
    computerActiveSession = sid || "active"
    if (engine.computer) engine.computer.stopped = false
    ensureComputerKillKey()
    showComputerBadge()
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      // Step aside into a narrow panel on one side of the screen, so the user
      // keeps watching the chat while the agent works in the other app. The old
      // size and position come back after computer_done. ("minimize" keeps the
      // older behaviour: the window goes to the taskbar.)
      if ((engine.computerUse && engine.computerUse.windowMode) === "minimize" || !sideWindowBegin()) {
        win.minimize()
        computerMinimizedApp = true
      }
      await new Promise((r) => setTimeout(r, 400))
    }
    emitUI("computer.active", sid, { active: true })
  },
  end({ sessionId } = {}) {
    if (!computerActiveSession) return
    if (sessionId && computerActiveSession !== "active" && sessionId !== computerActiveSession) {
      let s = null
      try { s = engine.store?.get?.(sessionId) } catch {}
      const nothingRuns = !engine.runs || engine.runs.size === 0
      // a helper finished while the main task still runs: keep control
      if (s && s.parentId !== computerActiveSession && !nothingRuns) return
    }
    computerActiveSession = null
    hideComputerBadge()
    if (computerMinimizedApp && win && !win.isDestroyed()) { win.restore(); computerMinimizedApp = false }
    sideWindowEnd()
    emitUI("computer.active", sessionId || null, { active: false })
  },
  // The overlay label sits in the middle of the screen: hide it for the moment
  // of a screenshot so the agent sees the app, then show it again.
  async beforeCapture() {
    if (!computerActiveSession || !computerOverlay || computerOverlay.isDestroyed() || !computerOverlay.isVisible()) return
    computerOverlay.hide()
    await new Promise((r) => setTimeout(r, 120))
  },
  afterCapture() {
    if (computerActiveSession && computerOverlay && !computerOverlay.isDestroyed()) computerOverlay.showInactive()
  },
  isOwnWindow(fg) {
    if (!fg) return false
    const own = ownWindowHandle()
    return (own && String(fg.hwnd) === own) || Number(fg.pid) === process.pid
  },
}
engine.computerHooks = computerHooks

/** Ctrl+Alt+Esc: stop the agent's computer control at once. */
function computerKillSwitch(source = "kill-switch") {
  const sid = computerActiveSession
  if (engine.computer) { engine.computer.stopped = true; engine.computer.releaseAll().catch(() => {}) }
  if (sid) {
    for (const id of [...engine.runs.keys()]) { try { engine.interrupt(id) } catch {} }
    computerHooks.end({})
  } else computerCleanup() // nothing was in control: still take away a leftover badge / side panel
  emitUI("computer.stopped", sid && sid !== "active" ? sid : null, { reason: source })
}

/** Badge off, window back, chat out of side-panel mode: the "not in control" look. */
function computerCleanup() {
  computerActiveSession = null
  hideComputerBadge()
  if (computerMinimizedApp && win && !win.isDestroyed()) { try { win.restore() } catch {}; computerMinimizedApp = false }
  sideWindowEnd()
  emitUI("computer.active", null, { active: false })
}

/**
 * The "using your computer" state with no task running is left over (the run
 * ended without computer_done, or crashed): clear it. Called when the window
 * comes back from the tray and on a timer while control is on.
 */
function computerSweep() {
  if (!computerActiveSession) return false
  if (engine.runs && engine.runs.size > 0) return false
  if ((engine._computerInflight || 0) > 0) return false
  computerCleanup()
  return true
}
setInterval(() => { try { computerSweep() } catch {} }, 15000).unref?.()

/** Ctrl+Alt+Esc must work while the app sits in the tray: (re)register it when control starts. */
function ensureComputerKillKey() {
  if (process.platform !== "win32") return
  try {
    if (globalShortcut.isRegistered("Control+Alt+Escape")) { computerKillRegistered = true; return }
    computerKillRegistered = globalShortcut.register("Control+Alt+Escape", () => computerKillSwitch())
    if (!computerKillRegistered) console.warn("[bdcoder] Ctrl+Alt+Esc is taken by another program; use the tray menu's Stop Computer Use.")
  } catch {}
}
const computerState = () => ({ active: !!computerActiveSession })

function applyComputerUse(enabled) {
  computerUseEnabled = !!enabled && process.platform === "win32"
  engine.computerUse = { ...(engine.computerUse || {}), enabled: computerUseEnabled, askRisky: true }
  // Turning it off mid-task stops the next computer action immediately.
  if (!computerUseEnabled && computerActiveSession) computerKillSwitch()
}

function readAttachmentData(file) {
  const full = path.resolve(String(file || ""))
  if (!view.picked.has(full)) throw new Error("This file was not selected in the attachment picker")
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error("Attachment no longer exists")
  const stat = fs.statSync(full)
  if (stat.size > 10 * 1024 * 1024) throw new Error("Attachments must be 10 MB or smaller")
  const ext = path.extname(full).toLowerCase()
  const mimeByExt = { ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".webp":"image/webp", ".gif":"image/gif", ".bmp":"image/bmp", ".txt":"text/plain", ".md":"text/markdown", ".json":"application/json", ".js":"text/javascript", ".ts":"text/typescript", ".py":"text/x-python", ".html":"text/html", ".css":"text/css", ".csv":"text/csv", ".xml":"application/xml", ".pdf":"application/pdf" }
  const mime = mimeByExt[ext] || "application/octet-stream"
  const data = fs.readFileSync(full)
  const base64 = data.toString("base64")
  const isImage = mime.startsWith("image/")
  return { path: full, name: path.basename(full), kind: isImage ? "image" : "file", mime, size: stat.size, base64, dataUrl: isImage ? `data:${mime};base64,${base64}` : undefined, text: mime.startsWith("text/") || mime === "application/json" ? data.toString("utf8") : undefined }
}

function promptAttachments(input = []) {
  const files = []
  const text = []
  const addInlineImage = (mime, data) => {
    if (!/^image\/(png|jpeg|webp|gif|bmp)$/i.test(String(mime || ""))) throw new Error("Unsupported inline image type")
    const base64 = String(data || "")
    if (base64.length > 14 * 1024 * 1024) throw new Error("Inline images must be 10 MB or smaller")
    files.push({ mime, data: base64 })
  }
  for (const file of Array.isArray(input) ? input : []) {
    if (!file) continue
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(file.uri || file.dataUrl || ""))
    if (match && match[1].startsWith("image/")) addInlineImage(match[1], match[2])
    else if ((file.data || file.base64) && String(file.mime || "").startsWith("image/")) addInlineImage(file.mime, file.data || file.base64)
    else {
      let filePath = file.path
      if (!filePath && String(file.uri || "").startsWith("file:")) filePath = require("node:url").fileURLToPath(file.uri)
      if (!filePath || !view.picked.has(path.resolve(filePath))) throw new Error("This file was not selected in the attachment picker")
      const attachment = readAttachmentData(filePath)
      if (attachment.kind === "image") files.push({ mime: attachment.mime, data: attachment.base64 })
      else {
        if (attachment.size > 1024 * 1024) throw new Error("Text attachments must be 1 MB or smaller")
        text.push(`\n\n[Attached file: ${attachment.name}]\n${attachment.text ?? Buffer.from(attachment.base64, "base64").toString("utf8")}`)
      }
    }
  }
  return { files, text: text.join("") }
}

/* Messages sent while a chat was already working (a helper result, a
 * background command or a schedule kept it busy): they wait in the chat's
 * queue instead of failing with "Session is already running", join the run at
 * its next step, and any still waiting run when it ends. */
const busyQueued = new Map() // session id -> Set of pending ids queued here
function queueWhileBusy(id, a) {
  const pendingID = a.pendingID || `busy_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  const att = a.pendingID ? { files: [], text: "" } : promptAttachments(a.files)
  try {
    engine.queuePrompt(id, { id: pendingID, text: String(a.text || "") + att.text, files: att.files })
  } catch {
    return null // the run is ending this very moment: the caller retries as a normal prompt
  }
  if (!a.pendingID) {
    if (!busyQueued.has(id)) busyQueued.set(id, new Set())
    busyQueued.get(id).add(pendingID)
  }
  return { started: true, queued: true, sessionID: id, pendingID }
}
function drainBusyQueue(id) {
  const mine = busyQueued.get(id)
  if (!mine || !mine.size || engine.isBusy(id)) return
  let session
  try { session = engine.getSession(id) } catch { busyQueued.delete(id); return }
  const waiting = (session.pendingPrompts || []).filter((item) => mine.has(item.id))
  for (const pid of [...mine]) if (!waiting.some((item) => item.id === pid)) mine.delete(pid)
  const next = waiting[0]
  if (!next) { busyQueued.delete(id); return }
  mine.delete(next.id)
  Promise.resolve(handlers.prompt({ sessionID: id, pendingID: next.id, text: next.text })).catch(() => {})
}

const handlers = {
  codeTree: async () => { const t = codeFiles.codeTree(view.directory); return { ...t, status: await codeFiles.codeGitStatus(t.root) } },
  codeRead: async (a = {}) => codeFiles.codeRead(view.directory, a),
  codeWrite: async (a = {}) => codeFiles.codeWrite(view.directory, a),
  info: async () => {
    const id = selectedProfileId(); const p = engine.listProfiles().find((x) => x.id === id)
    if (id && id.startsWith("group/")) return { mode: "sdk", model: id, home }
    return { mode: "sdk", model: `${id || ""}/${view.model?.split("/").slice(1).join("/") || p?.model || ""}`, home }
  },
  windowTheme: async (a = {}) => {
    if (!win || win.isDestroyed()) return { applied: false }
    setWindowTheme(win, a)
    return { applied: true }
  },
  trustList: async () => ({ projects: trust.trustedProjects(home) }),
  trustRevoke: async (a = {}) => {
    const directory = safeResolveDirectory(a.directory || a.dir || view.directory)
    return trust.revokeProject(directory, home)
  },
  windowMinimize: async () => {
    if (win && !win.isDestroyed()) win.minimize()
    return { minimized: true }
  },
  windowMaximize: async (a = {}) => {
    if (!win || win.isDestroyed()) return { maximized: false }
    if (a && a.ask) return { maximized: win.isMaximized() } // only asked how it is
    const maximized = !win.isMaximized()
    if (maximized) win.maximize()
    else win.unmaximize()
    return { maximized }
  },
  windowClose: async () => {
    if (win && !win.isDestroyed()) win.close()
    return { closed: true }
  },
  setMode: async ({ mode } = {}) => { if (mode && mode !== "sdk") throw new Error("This build runs the embedded BDCoder SDK engine only."); return { mode: "sdk" } },
  getAllUsage: async (a = {}) => {
    const id = idOf(a)
    const sessions = id ? [engine.getSession(id)] : engine.listSessions({}).map((row) => engine.getSession(row.id))
    const rows = sessions.map((s) => ({ id: s.id, title: s.title, tokens: (Number(s.usage?.totalInput) || 0) + (Number(s.usage?.totalOutput) || 0), inputTokens: Number(s.usage?.totalInput) || 0, outputTokens: Number(s.usage?.totalOutput) || 0, estimatedCost: s.usage?.totalCost !== undefined ? Number(s.usage.totalCost) : null }))
    return { sessions: rows, totalTokens: rows.reduce((n, r) => n + r.tokens, 0), totalCost: rows.reduce((n, r) => n + (r.estimatedCost || 0), 0), unknownCost: rows.some((r) => r.estimatedCost === null), using: id ? { ...sessions[0].usage } : undefined }
  },
  // Tether (VS Code bridge): status for the composer chip, pick the active editor
  phoneRemoteStatus: async () => ({ ...engine.phoneRemote().status(), pairing: engine.phoneRemote().openCode() }),
  phoneRemoteSet: async (a = {}) => (a.on ? engine.phoneRemote().start() : engine.phoneRemote().stop()),
  phoneRemoteCode: async () => engine.phoneRemote().pairCode(),
  phoneRemoteForget: async (a = {}) => engine.phoneRemote().forget(String(a.id || "")),
  tetherStatus: async () => engine.tetherStatus(),
  tetherAttach: async (a = {}) => ({ editor: engine.tetherAttach(String(a.editorId || a.id || "")), status: engine.tetherStatus() }),
  planMode: async (a = {}) => {
    const s = requireSession(idOf(a))
    if (a.on === undefined) return { sessionId: s.id, planMode: s.planMode === true }
    return engine.setPlanMode(s.id, a.on === true, { by: "user" })
  },
  // Composer: vim keys, custom shortcuts (~/.bdcoder/keybindings.json), voice, answer styles
  composerGet: async () => {
    const kb = require("../core/keybindings")
    return { ...kb.loadComposer(engine.home), keybindings: kb.loadKeybindings(engine.home, "app"), voice: require("../core/voice").voiceConfig(engine.home) }
  },
  composerSet: async (a = {}) => {
    const kb = require("../core/keybindings")
    if (a.vim !== undefined) kb.setComposer(engine.home, { vim: a.vim === true })
    if (a.voice && typeof a.voice === "object") require("../core/voice").setVoiceConfig(engine.home, { language: a.voice.language })
    if (a.keybinding && typeof a.keybinding === "object") kb.setKeybinding(engine.home, String(a.keybinding.id || ""), a.keybinding.chord === undefined ? null : a.keybinding.chord, "app")
    if (a.resetKeybindings === true) kb.resetKeybindings(engine.home)
    return { ...kb.loadComposer(engine.home), keybindings: kb.loadKeybindings(engine.home, "app"), voice: require("../core/voice").voiceConfig(engine.home) }
  },
  voiceStatus: async (a = {}) => {
    let profileId = ""
    try { profileId = (idOf(a) && engine.getSession(idOf(a)).profile) || selectedProfileId() || "" } catch {}
    return require("../core/voice").status({ home: engine.home, profileId })
  },
  voiceTranscribe: async (a = {}) => {
    let profileId = ""
    try { profileId = (idOf(a) && engine.getSession(idOf(a)).profile) || selectedProfileId() || "" } catch {}
    return require("../core/voice").transcribe({ home: engine.home, profileId, bytes: a.bytes, mime: String(a.mime || "audio/webm"), language: a.language })
  },
  // the mic's right-click box: your own speech-to-text endpoint (the key is never sent back)
  voiceEndpointGet: async () => require("../core/voice").voiceEndpoint(engine.home),
  voiceEndpointSet: async (a = {}) => require("../core/voice").setVoiceEndpoint(engine.home, { baseURL: a.baseURL, apiKey: a.apiKey, model: a.model }),
  voiceEndpointClear: async () => require("../core/voice").clearVoiceEndpoint(engine.home),
  voiceEndpointKey: async () => require("../core/voice").voiceEndpointKey(engine.home),
  // Settings > Computer Use > Admin helper (Windows: one UAC prompt to turn on or off)
  // Adding a folder: "Do you trust the files in this folder?" (asked once per folder)
  folderTrustStatus: async (a = {}) => {
    const dir = String(a.directory || "")
    if (!dir) return { trusted: false, tools: [] }
    const tools = trust.projectFiles(dir).map((file) => path.relative(dir, file).replace(/\\/g, "/")).slice(0, 12)
    return { trusted: trust.isFolderTrusted(dir, home), tools }
  },
  folderTrustSet: async (a = {}) => { if (!a.directory) throw new Error("No folder given."); return trust.trustFolder(String(a.directory), home) },
  folderTrustSeed: async (a = {}) => trust.seedTrustedFolders(a.directories, home),
  // A copy of the sidebar folder list, so it survives a lost app storage.
  workspaceBackupGet: async () => {
    try { return JSON.parse(fs.readFileSync(path.join(home, "workspaces-backup.json"), "utf8")) } catch { return { workspaces: [] } }
  },
  workspaceBackupSet: async (a = {}) => {
    const list = (Array.isArray(a.workspaces) ? a.workspaces : []).filter((w) => w && typeof w.dir === "string" && w.dir).slice(0, 500).map((w) => ({ dir: w.dir, name: String(w.name || "") }))
    const file = path.join(home, "workspaces-backup.json")
    fs.mkdirSync(home, { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify({ workspaces: list, activeProject: mainView.directory || "", savedAt: new Date().toISOString() }, null, 2))
    fs.renameSync(temp, file)
    return { saved: list.length }
  },
  adminHelperStatus: async () => require("../core/admin-helper").status(),
  adminHelperSet: async (a = {}) => { const h = require("../core/admin-helper"); return a.on ? h.install() : h.remove() },
  stylesList: async (a = {}) => require("../core/styles").listStyles({ home: engine.home, dir: a.directory || view.directory }).map(({ text, file, ...rest }) => ({ ...rest, preview: String(text || "").slice(0, 200) })),
  sessionStyle: async (a = {}) => {
    const s = requireSession(idOf(a))
    if (a.style === undefined) return { sessionId: s.id, style: engine.outputStyleOf(s) }
    return engine.setOutputStyle(s.id, a.style)
  },
  clearSessionRules: async (a = {}) => { const id = idOf(a); if (id) { const s = requireSession(id); s.rules = []; engine.store.save(s) }; return { cleared: true } },
  // notes left by chats this chat moved into their own session
  sideNotes: async (a = {}) => { try { const s = engine.getSession(a.sessionID || a.sessionId); return Array.isArray(s && s.sideNotes) ? s.sideNotes : [] } catch { return [] } },
  // split view: the second chat starts with the folder and model of the first one
  paneOpen: async (a = {}) => {
    if (viewScope.getStore() === paneView && paneView) throw new Error("The second chat cannot open another one.")
    const dir = a.dir ? safeResolveDirectory(a.dir) : mainView.directory
    const page = pane.openTicket({ id: a.id, dir })
    paneView = newView({ directory: dir, model: mainView.model })
    return page
  },
  // a message from one chat of the window to the other
  panePost: async (a = {}) => {
    if (paneView && viewScope.getStore() === paneView) sendMain("vibe:pane", a)
    else pane.current()?.send("vibe:pane", a)
    return { sent: true }
  },
  listSessions: async (a = {}) => engine.listSessions({ dir: a.all ? undefined : (a.directory || a.dir || view.directory) }),
  createSession: async (a = {}) => {
    const directory = safeResolveDirectory(a.directory || a.dir || view.directory)
    await ensureProjectTrust(directory)
    const profile = a.profile || selectedProfileId()
    if (!profile) throw new Error("No provider is configured. Add a provider in Settings → Models first.")
    const s = engine.createSession({ dir: directory, profile, title: a.title })
    view.sessionId = s.id; view.directory = directory; view.picked.clear(); persistUIState()
    emitUI("session.created", s.id, { session: { id: s.id, title: s.title, directory } })
    return s
  },
  // a.tail = N: only the last N user turns ({ data, hasMore, ... }), so a long
  // chat opens at once; without it the whole list as before.
  getMessages: async (a = {}) => { const id = idOf(a); if (view.sessionId !== id) view.picked.clear(); view.sessionId = id; const all = internalMessagesToUI(requireSession(id)); return a.tail ? tailMessages(all, a.tail) : all },
  renameSession: async (a = {}) => { const s = engine.renameSession(idOf(a), a.title || a.name || "New session"); emitUI("session.renamed", s.id, { session: { id: s.id, title: s.title } }); return s },
  deleteSession: async (a = {}) => { const id = idOf(a); engine.removeSession(id); if (view.sessionId === id) view.sessionId = null; view.picked.clear(); emitUI("session.deleted", id, { sessionID: id }); return { deleted: true } },
  // Right-click a chat → Export / Import (core/session-file.js; same files as the CLI).
  exportSessions: async (a = {}) => {
    const ids = (Array.isArray(a.ids) ? a.ids : [a.sessionID]).filter((x) => typeof x === "string" && x).slice(0, 500)
    if (!ids.length) throw new Error("No chat was chosen.")
    const titles = ids.map((id) => engine.getSession(id).title)
    const pick = await dialog.showSaveDialog(win, { title: ids.length > 1 ? `Export ${ids.length} chats` : "Export chat", defaultPath: path.join(app.getPath("documents"), sessionFile.exportName(titles)), filters: [{ name: "BDCoder chat", extensions: ["json"] }] })
    if (pick.canceled || !pick.filePath) return { canceled: true }
    return { count: ids.length, ...sessionFile.writeExport(pick.filePath, sessionFile.exportSessions(engine, ids)) }
  },
  importSessions: async (a = {}) => {
    const pick = await dialog.showOpenDialog(win, { title: "Import chats", properties: ["openFile", "multiSelections"], filters: [{ name: "BDCoder chat", extensions: ["json"] }] })
    if (pick.canceled || !pick.filePaths?.length) return { canceled: true }
    const isDir = (d) => { try { return !!d && fs.statSync(d).isDirectory() } catch { return false } }
    const known = new Set(engine.listProfiles().map((p) => p.id))
    const imported = [], failed = []
    let instead = isDir(a.directory) ? path.resolve(a.directory) : null
    for (const file of pick.filePaths) {
      try {
        for (const entry of sessionFile.readExport(file)) {
          const source = entry.session
          let dir = isDir(source.dir) ? path.resolve(source.dir) : instead
          if (!dir) {
            // Fresh PC: the chat's old folder is not here and no folder is open yet.
            const folder = await dialog.showOpenDialog(win, { title: `Choose a folder for "${String(source.title || "chat").slice(0, 60)}" (its old folder is not on this computer)`, properties: ["openDirectory", "createDirectory"] })
            if (folder.canceled || !folder.filePaths?.[0]) return { canceled: true, imported, failed }
            dir = instead = safeResolveDirectory(folder.filePaths[0])
          }
          // the same provider when it exists here, else the one in use; none yet: chosen when the chat goes on
          const wanted = String(source.profile || "")
          const profile = known.has(wanted) || known.has(wanted.split("/")[0]) ? wanted : (selectedProfileId() || wanted)
          const s = sessionFile.importEntry(engine, entry, { dir, profile })
          imported.push({ id: s.id, title: s.title, directory: s.dir, moved: !isDir(source.dir) })
        }
      } catch (error) { failed.push(`${path.basename(file)}: ${error.message}`) }
    }
    for (const s of imported) emitUI("session.created", s.id, { session: { id: s.id, title: s.title, directory: s.directory } })
    return { imported, failed }
  },
  // without the messages: nobody reads them here, and copying a long chat to the window takes time
  revertSession: async (a = {}) => { const { messages, ...rest } = engine.revertSession(idOf(a), a.messageID || a.messageId); return { ...rest, messageCount: messages.length } },
  undoSession: async (a = {}) => engine.undoSession(idOf(a), a.messageID || a.messageId),
  listSnapshots: async (a = {}) => engine.listSnapshots(idOf(a)),
  listStepSnapshots: async (a = {}) => engine.listStepSnapshots(idOf(a)),
  previewSnapshot: async (a = {}) => engine.previewSnapshot(idOf(a), { turn: a.turn, step: a.step }),
  undoStepSession: async (a = {}) => engine.undoStepSession(idOf(a), a.turn, a.step),
  redoSession: async (a = {}) => engine.redoSession(idOf(a)),
  listRedo: async (a = {}) => engine.listRedo(idOf(a)),
  getTrail: async (a = {}) => engine.getTrail(idOf(a), a.limit),
  prompt: async (a = {}) => {
    const id = idOf(a); requireSession(id)
    if (engine.isBusy(id)) {
      const queued = queueWhileBusy(id, a)
      if (queued) { emitUI("session.execution.started", id, { source: "queued" }); return queued }
      // the run ended between the check and the queue: wait for it to free the chat
      const until = Date.now() + 3000
      while (engine.isBusy(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
      if (engine.isBusy(id)) throw new Error("Session is already running.")
    }
    const session = requireSession(id)
    await ensureProjectTrust(session.dir)
    if (a.pendingID && session.messages.some((message) => message.pendingID === a.pendingID)) {
      emitUI("session.prompts.attached", id, { ids: [a.pendingID] })
      return { attached: true, sessionID: id }
    }
    // The app's own "go on" note never answers for the user: when the agent asked
    // them something, or they stopped it, it waits for their word.
    const agentOnly = a.agentOnly === true
    if (agentOnly && waitsForUser(session)) return { skipped: true, sessionID: id }
    const pending = a.pendingID ? (session.pendingPrompts || []).find((item) => item.id === a.pendingID) : null
    const { files, text: attachmentText } = pending ? { files: pending.files, text: "" } : promptAttachments(a.files)
    view.sessionId = id
    runState.set(id, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null })
    emitUI("session.execution.started", id, {})
    setImmediate(() => {
      ;(async () => { for await (const _ev of vibe.session.prompt(id, String(a.text || "") + attachmentText, { files, thinking: a.thinking, summaryModel: "session", pendingID: a.pendingID, ...(agentOnly ? { agentOnly: true } : {}) })) {} })().catch((e) => {
        const st = runState.get(id); if (st) st.failed = String(e?.message || e)
        flushText(id); flushReasoning(id)
        emitUI("session.execution.failed", id, { error: { message: String(e?.message || e) }, persisted: false })
        runState.delete(id)
      })
    })
    return { started: true, sessionID: id }
  },
  resumeRun: async (a = {}) => {
    const id = idOf(a); requireSession(id); if (engine.isBusy(id)) throw new Error("Session is already running.")
    runState.set(id, { assistantMessageID: `asst_${Date.now().toString(36)}`, ordinal: 0, text: "", reasoningStarted: false, failed: null })
    emitUI("session.execution.started", id, {})
    setImmediate(() => { (async () => { for await (const _ev of vibe.session.resume(id, { summaryModel: "session" })) {} })().catch((e) => { const st = runState.get(id); if (st) st.failed = String(e?.message || e); flushText(id); flushReasoning(id); emitUI("session.execution.failed", id, { error: { message: String(e?.message || e) }, persisted: true }); runState.delete(id) }) })
    return { started: true, sessionID: id }
  },
  queuePrompt: async (a = {}) => {
    const id = idOf(a); requireSession(id)
    const attachments = promptAttachments(a.files)
    return engine.queuePrompt(id, { id: a.id, text: String(a.text || "") + attachments.text, files: attachments.files })
  },
  interrupt: async (a = {}) => { await engine.stop(idOf(a)); return { interrupted: true } },
  compactSession: async (a = {}) => vibe.session.compact(idOf(a), { reason: a.reason === "auto" ? "auto" : "manual", summaryModel: "session" }),
  getCompactionSettings: async () => engine.getCompactionConfig(),
  // config.json check for the app's warning banner (loads, upgrades once, reports problems).
  configCheck: async () => require("../core/config").checkConfig(home),
  setCompactionSettings: async (a = {}) => {
    const source = a.compaction && typeof a.compaction === "object" ? a.compaction : a
    const patch = {}
    if (Object.prototype.hasOwnProperty.call(source, "auto")) patch.auto = !!source.auto
    if (Object.prototype.hasOwnProperty.call(source, "model")) {
      const model = source.model == null || String(source.model).trim() === "" ? null : String(source.model).trim()
      if (model) {
        const available = new Set([
          ...engine.listProfiles().map((profile) => String(profile.id)),
          ...modelRows().map((row) => `${row.providerID}/${row.id}`),
        ])
        if (!available.has(model)) throw new Error(`Summary model "${model}" is not in the configured model catalog.`)
      }
      patch.model = model
    }
    if (Object.prototype.hasOwnProperty.call(source, "buffer")) patch.buffer = source.buffer
    if (Object.prototype.hasOwnProperty.call(source, "softLimit")) patch.softLimit = source.softLimit
    if (Object.prototype.hasOwnProperty.call(source, "percent")) patch.percent = source.percent
    if (Object.prototype.hasOwnProperty.call(source, "maxRuns")) patch.maxRuns = source.maxRuns
    if (Object.prototype.hasOwnProperty.call(source, "background")) patch.background = !!source.background
    if (source.keep && typeof source.keep === "object") patch.keep = { tokens: source.keep.tokens }
    const updated = engine.setCompactionConfig(patch)
    emitUI("compaction.settings.changed", null, { compaction: updated })
    return updated
  },
  listShells: async (a = {}) => engine.listShells(idOf(a)),
  shellOutput: async (a = {}) => engine.shellOutput(a.shellID || a.id, a.max),
  shellInput: async (a = {}) => engine.shellInput(idOf(a), a.shellID || a.shellId || a.id, a.text || "", { newline: a.enter !== false, eof: a.eof === true }),
  backgroundSession: async (a = {}) => engine.backgroundSession(idOf(a)),
  backgroundShell: async (a = {}) => engine.backgroundShell(idOf(a), a.shellID || a.id),
  cancelShell: async (a = {}) => ({ cancelled: engine.cancelShell(idOf(a), a.shellID || a.id) }),
  setPermissions: async (a = {}) => {
    const s = requireSession(idOf(a)); const permissions = Array.isArray(a.permissions) ? a.permissions : []
    s.rules = permissions.map((p) => ({ tool: String(p.action || "*"), pattern: String(p.resource || "*"), action: ["allow", "ask", "deny"].includes(String(p.effect)) ? String(p.effect) : "ask", exact: false }))
    // Full Access: no permission prompt (and so no notification) for this chat.
    // Auto: a fast rule check approves low-risk calls; risky ones still ask.
    engine.setAccessMode(s.id, a.access === "auto" ? "auto" : a.full === true ? "full" : "ask")
    engine.store.save(s)
    // Switching to Full Access also answers this chat's prompts already waiting
    // (never a critical one).
    if (s.fullAccess) {
      for (const [pid, p] of [...engine.pending.entries()]) {
        const owner = p.session?.parentId || p.session?.id
        if (owner === s.id && !p.critical && engine.replyPermission(pid, "once")) emitUI("session.permissions", s.id, { resolved: true, requestID: pid, decision: "once" })
      }
    }; return { updated: s.rules.length }
  },
  listPermissionRequests: async () => [...engine.pending.entries()].map(([id, p]) => ({ id, permissionId: id, sessionID: p.session?.parentId || p.session?.id, subagentSessionID: p.session?.parentId ? p.session.id : undefined, action: p.tool, tool: p.tool, resource: p.subject, resources: p.subject ? [p.subject] : [], neverPersist: !!p.neverPersist, ...(p.remembers ? { remembers: p.remembers } : {}), ...(p.critical ? { critical: true } : {}) })),
  replyPermission: async (a = {}) => { const id = a.requestID || a.permissionId || a.id; const decision = a.decision === "reject" ? "deny" : a.decision; if (!engine.replyPermission(id, decision)) throw new Error("Permission request is no longer pending."); emitUI("session.permissions", a.sessionID, { resolved: true, requestID: id, decision }); return { replied: true } },
  listForms: async (a = {}) => engine.listForms(a.sessionID || a.sessionId || null),
  replyForm: async (a = {}) => {
    const id = String(a.formID || a.formId || a.id || "").trim()
    if (!id) throw new Error("formID is required")
    if (!engine.replyForm(id, a.answer ?? a.answers)) throw new Error("This question is no longer waiting for an answer.")
    return { replied: true }
  },
  cancelForm: async (a = {}) => {
    const id = String(a.formID || a.formId || a.id || "").trim()
    if (!id) throw new Error("formID is required")
    return { cancelled: engine.cancelForm(id, a.message ? String(a.message) : undefined) }
  },

  listModels: async () => modelRows(),
  listAllModels: async () => modelRows(),
  // One disk-backed snapshot for the provider settings page and ChatComposer.
  // Both lists come from the same profile read, so names/models cannot race.
  providerCatalog: async () => providerCatalogData(),
  listModelLimits: async () => modelRows().map((m) => ({ providerID: m.providerID, id: m.id, modelID: m.id, context: m.context, output: m.output, image: m.image })),
  setModel: async (a = {}) => {
    const sid = idOf(a)
    const requestedProviderID = String(a.model?.providerID || a.providerID || a.profile || a.id || "").trim()
    const requestedModelID = String(a.model?.id || a.modelID || a.modelId || "").trim()
    if (!requestedProviderID) throw new Error("Choose a provider before switching models.")

    // The fallback group is one row in the picker: its "provider" is the group
    // namespace and its id is the group id. The session stores group/<id>.
    if (requestedProviderID === "group") {
      const group = groupStore.getGroup(requestedModelID || "fallback", home)
      if (!group.models.length) throw new Error("Fallback model has no models yet. Open Settings → Model settings → Fallback model and add at least one model.")
      const key = `group/${group.id}`
      if (sid) await vibe.session.switchModel(sid, key)
      view.model = key
      persistUIState()
      scheduleProviderRefresh("group-selected")
      return { providerID: "group", id: group.id, selectedModel: key, recoveredStaleProvider: false }
    }

    // Always resolve against a fresh disk-backed catalog. A stale renderer can
    // still submit the old provider ID for one event-loop turn after a rename /
    // delete; do not let that stale identifier poison the session profile.
    const profiles = engine.listProfiles()
    const rows = modelRows(profiles)
    let providerID = requestedProviderID
    let p = profiles.find((item) => item.id === providerID && !item.disabled)
    let modelID = requestedModelID

    let row = p && modelID
      ? rows.find((item) => item.providerID === providerID && item.id === modelID)
      : null

    // The old ID can remain in the renderer/session after a provider was deleted
    // and recreated under a new ID, or after a model was moved to another profile.
    // Resolve only by a unique exact model ID; never guess when several profiles
    // expose the same model.
    if (modelID && (!p || !row)) {
      const candidates = rows.filter((item) => item.id === modelID && !item.isBuiltin)
      const uniqueProviderIDs = [...new Set(candidates.map((item) => item.providerID))]
      if (uniqueProviderIDs.length === 1) {
        const canonicalID = uniqueProviderIDs[0]
        const canonicalProfile = profiles.find((item) => item.id === canonicalID && !item.disabled)
        const canonicalRow = candidates.find((item) => item.providerID === canonicalID)
        if (canonicalProfile && canonicalRow) {
          providerID = canonicalID
          p = canonicalProfile
          row = canonicalRow
        }
      }
    }
    if (!p) {
      view.model = null
      persistUIState()
      throw new Error(`Provider "${requestedProviderID}" no longer exists or is disabled. The provider catalog was refreshed; choose a model from the current list.`)
    }

    modelID = modelID || String(p.model || "")
    row = row || rows.find((item) => item.providerID === providerID && item.id === modelID)
    if (!row) {
      throw new Error(`Model "${modelID || "(missing)"}" is not in the current catalog for provider "${providerID}". Refresh the model list and choose an existing model.`)
    }

    // The session's profile stores the active model too. Keep the root profile
    // metadata (image/context/output limits) consistent with the selected model.
    if (modelID !== p.model || !!p.image !== !!row.image || (row.context && row.context !== p.contextLimit) || (row.output && row.output !== p.maxOutput)) {
      const { hasKey, ...clean } = p
      engine.upsertProfile({
        ...clean,
        model: modelID,
        image: !!row.image,
        ...(row.context ? { contextLimit: row.context } : {}),
        ...(row.output ? { maxOutput: row.output } : {}),
      })
    }
    if (sid) await vibe.session.switchModel(sid, providerID, modelID)
    view.model = `${providerID}/${modelID}`
    persistUIState()
    scheduleProviderRefresh("model-selected")
    return { providerID, id: modelID, selectedModel: view.model, recoveredStaleProvider: providerID !== requestedProviderID }
  },
  providerList: async () => {
    const catalog = providerCatalogData()
    return {
      custom: catalog.custom,
      formats: catalog.formats,
      source: catalog.source,
      changedAt: catalog.changedAt,
    }
  },
  providerSave: async (a = {}) => {
    const name = String(a.name || "Provider").trim(); const id = String(a.id || slug(name)).trim()
    if (!id) throw new Error("Provider ID/name is required")
    if (!a.baseURL) throw new Error("Provider API base URL is required")
    const models = Array.isArray(a.models) ? a.models.filter((m) => m && m.id).map((m) => ({ id: String(m.id), name: String(m.name || m.id), context: Number(m.context) || 0, output: Number(m.output) || 0, image: !!m.image })) : []
    const current = engine.listProfiles().find((p) => p.id === id)
    const isBuiltin = profileStore.BUILTIN.some((p) => p.id === id)
    const storedCustom = readJson(customProfilesFile, [])
    if (isBuiltin && !storedCustom.some((p) => p.id === id)) throw new Error(`Provider ID "${id}" is reserved for a built-in provider`)
    const model = models[0]?.id || String(a.model || current?.model || "")
    if (!model) throw new Error("Add at least one model before saving this provider")
    const headers = providerHeaders(a.headers)
    const extraBody = providerBody(a.body)
    let parsedBase
    try { parsedBase = new URL(String(a.baseURL).trim()) } catch { throw new Error("Provider API base URL is not a valid URL") }
    if (!/^https?:$/.test(parsedBase.protocol)) throw new Error("Provider API base URL must use http or https")
    // https everywhere; plain http only for localhost / private LAN model servers
    profileStore.checkProviderURL(parsedBase.href)
    const profile = { ...(current || {}), id, label: name, name, baseURL: String(a.baseURL).trim(), format: profileFormat(a.apiFormat), model, models, contextLimit: models[0]?.context || Number(a.contextLimit) || 128000, maxOutput: models[0]?.output || Number(a.maxOutput) || 8192, scope: a.scope === "project" ? "project" : "global", disabled: !!a.disabled, noAuth: false, headers, quirks: { ...(current?.quirks || {}), extraBody } }
    // The saved key belongs to its endpoint: a base URL ORIGIN change without a
    // new key clears the old one so it is never sent to the new host.
    const movedOrigin = !a.apiKey && profileStore.originChanged(current, profile.baseURL)
    const result = engine.upsertProfile(profile)
    // A chat provider switched to video / audio leaves the chat model list: say so,
    // so the user adds the video endpoint as a separate provider instead.
    if (a.apiKey) engine.setKey(id, String(a.apiKey))
    if (a.apiKey) scheduleProviderRefresh("provider-key-saved")
    let keyCleared = false
    if (movedOrigin && profileStore.hasKey({ id }, home)) {
      engine.setKey(id, "")
      keyCleared = true
      if (result) result.hints = [...(result.hints || []), "The base URL moved to a different host, so the saved API key was removed. Enter the API key for the new endpoint."]
    }
    const saved = engine.listProfiles().find((p) => p.id === id)
    if (!saved) throw new Error("Provider save did not persist a profile")
    scheduleProviderRefresh("provider-saved")
    return { id, name, warning: result?.hints?.filter(Boolean).join("\n") || "", scope: saved.scope || profile.scope, ...(keyCleared ? { keyCleared: true } : {}) }
  },
  providerRemove: async (a = {}) => { const result = deleteCustomProfile(String(a.id || "")); scheduleProviderRefresh("provider-removed"); return result },
  providerDraftSave: async (a = {}) => saveProviderDraft(a),
  providerDraftLoad: async (a = {}) => ({ draft: loadProviderDraft(providerDraftKey(a.key)) }),
  providerDraftRemove: async (a = {}) => removeProviderDraft(providerDraftKey(a.key)),
  providerDisabled: async (a = {}) => { const p = profileDetails(String(a.id || "")); if (profileStore.BUILTIN.some((b) => b.id === p.id)) throw new Error("Built-in providers cannot be disabled from this screen"); const { hasKey, ...clean } = p; engine.upsertProfile({ ...clean, disabled: !!a.disabled }); if (view.model?.startsWith(p.id + "/") && a.disabled) view.model = null; persistUIState(); scheduleProviderRefresh("provider-toggled"); return { id: p.id, disabled: !!a.disabled } },
  providerKey: async (a = {}) => { const p = profileDetails(String(a.id || "")); return { key: p.noAuth ? "" : profileStore.getKey(p, home) } },
  providerModels: async (a = {}) => {
    const baseURL = String(a.baseURL || "").trim(); if (!baseURL) throw new Error("Provider API base URL is required")
    const format = profileApiFormat(profileFormat(a.apiFormat))
    let key = String(a.apiKey || "")
    let savedHeaders = {}
    let saved = null
    if (a.id) { saved = profileDetails(a.id); savedHeaders = saved.headers || {} }
    const sameEndpoint = saved && String(baseURL).replace(/\/+$/, "") === String(saved.baseURL || "").replace(/\/+$/, "")
    if (!key && saved) {
      if (!sameEndpoint) throw new Error("Enter the API key to test a different base URL. The saved key is only sent to its configured endpoint.")
      key = saved.noAuth ? "" : profileStore.getKey(saved, home)
    }
    const models = await providerMeta.listRemoteModels({ baseURL, apiKey: key, format: listFormat(format), headers: providerHeaders(a.headers || savedHeaders) })
    return { models: models.slice(0, 200), count: models.length }
  },
  providerModel: async (a = {}) => {
    const format = profileApiFormat(profileFormat(a.apiFormat))
    let key = String(a.apiKey || "")
    let savedHeaders = {}
    let saved = null
    if (a.id) { saved = profileDetails(a.id); savedHeaders = saved.headers || {} }
    const sameEndpoint = saved && String(a.baseURL || "").replace(/\/+$/, "") === String(saved.baseURL || "").replace(/\/+$/, "")
    if (!key && saved) {
      if (!sameEndpoint) throw new Error("Enter the API key to test a different base URL. The saved key is only sent to its configured endpoint.")
      key = saved.noAuth ? "" : profileStore.getKey(saved, home)
    }
    const model = await providerMeta.lookupModel({ modelId: a.modelId, baseURL: a.baseURL, apiKey: key, format: listFormat(format), headers: providerHeaders(a.headers || savedHeaders) })
    return { ...model, model: model.found ? { id: a.modelId, context: model.context, output: model.output, image: model.image, source: model.source } : undefined }
  },
  providerMeta: async (a = {}) => providerMeta.lookupModel({ modelId: a.modelId }),

  // ---- fallback model group ----
  fallbackGet: async () => {
    const group = groupStore.getGroup("fallback", home)
    const catalogRows = modelRows().filter((row) => !row.isGroup).map((row) => ({
      key: `${row.providerID}/${row.id}`,
      providerID: row.providerID,
      providerName: row.providerName,
      modelID: row.id,
      name: row.name,
      context: row.context,
      output: row.output,
      image: !!row.image,
    }))
    return { group, catalog: catalogRows }
  },
  fallbackSave: async (a = {}) => {
    const models = (Array.isArray(a.models) ? a.models : [])
      .map((key) => String(key || "").trim())
      .filter(Boolean)
    const saved = groupStore.saveGroup({ id: "fallback", name: "Fallback model", models, cursor: Number(a.cursor) || 0 }, home)
    scheduleProviderRefresh("fallback-saved")
    return saved
  },
  fallbackReset: async () => {
    const saved = groupStore.setCursor("fallback", 0, home)
    scheduleProviderRefresh("fallback-reset")
    return saved
  },

  cwd: async () => view.directory,
  getDirectory: async () => ({ directory: view.directory, name: path.basename(view.directory) }),
  setDirectory: async (a = {}) => { view.directory = safeResolveDirectory(typeof a === "string" ? a : a.directory || a.dir); view.picked.clear(); persistUIState(); try { engine.tether?.addWorkspace(view.directory) } catch {}; return { directory: view.directory, name: path.basename(view.directory) } },
  gitBranch: async (a = {}) => {
    const directory = safeResolveDirectory((a && typeof a === "object" ? a.directory : a) || view.directory)
    try { const { stdout } = await execFileAsync("git", ["branch", "--show-current"], { cwd: directory, windowsHide: true, timeout: 5000 }); if (stdout.trim()) return { branch: stdout.trim() } } catch {}
    // git is not on PATH (or failed): read .git/HEAD of this folder or a parent directly.
    try {
      let dir = directory
      for (let i = 0; i < 40 && dir; i++) {
        const dotGit = path.join(dir, ".git")
        if (fs.existsSync(dotGit)) {
          let gitDir = dotGit
          if (fs.statSync(dotGit).isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8")); if (m) gitDir = path.resolve(dir, m[1].trim()) }
          const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim()
          const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
          return { branch: ref ? ref[1] : null }
        }
        const up = path.dirname(dir)
        if (up === dir) break
        dir = up
      }
    } catch {}
    return { branch: null }
  },
  pickProject: async () => {
    const result = await dialog.showOpenDialog(win, { title: "Choose project folder", properties: ["openDirectory", "createDirectory"] })
    if (result.canceled || !result.filePaths?.[0]) return { canceled: true }
    const directory = safeResolveDirectory(result.filePaths[0]); view.directory = directory; view.picked.clear(); persistUIState()
    return { directory, name: path.basename(directory), branch: null }
  },
  pickAttachments: async () => {
    const result = await dialog.showOpenDialog(win, { title: "Attach files", properties: ["openFile", "multiSelections"] })
    if (result.canceled) return []
    for (const p of result.filePaths || []) view.picked.add(path.resolve(p))
    return result.filePaths || []
  },
  readAttachment: async (a = {}) => readAttachmentData(typeof a === "string" ? a : a.path),
  // Files the user dropped on the composer. The paths come from the preload
  // (webUtils.getPathForFile on a real drop), so a drop counts like a pick.
  dropAttachments: async (a = {}) => {
    const list = Array.isArray(a) ? a : Array.isArray(a.paths) ? a.paths : []
    const out = []
    for (const p of list.slice(0, 20)) {
      const full = path.resolve(String(p || ""))
      try {
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) { out.push({ path: full, name: path.basename(full), error: "Folders cannot be attached; drop files." }); continue }
        view.picked.add(full)
        out.push(readAttachmentData(full))
      } catch (e) {
        view.picked.delete(full)
        out.push({ path: full, name: path.basename(full), error: String((e && e.message) || e) })
      }
    }
    return out
  },
  ensureAgent: async () => ({ agents: [{ id: "vibecoderai", name: "BDCoder AI", enabled: !disabledAgents.has("vibecoderai") }], active: activeAgent }),
  switchAgent: async (a = {}) => { const name = String(a.name || a.id || "BDCoder AI"); if (!name.trim()) throw new Error("Agent name is required"); activeAgent = name; engine.agentName = name; persistUIState(); return { active: name } },
  listAgents: async () => ({ agents: [{ id: "vibecoderai", name: "BDCoder AI", enabled: !disabledAgents.has("vibecoderai") }] }),
  setAgentDisabled: async (a = {}) => { const id = String(a.id || "vibecoderai"); if (a.disabled) disabledAgents.add(id); else disabledAgents.delete(id); return { id, disabled: disabledAgents.has(id) } },
  mcpList: async (a = {}) => mcp.listServers(a.directory || view.directory),
  mcpAdd: async (a = {}) => mcp.addServer({ ...a, directory: a.directory || view.directory }),
  mcpRemove: async (a = {}) => mcp.removeServer({ ...a, directory: a.directory || view.directory }),
  subagentCreate: async (a = {}) => { const id = idOf(a); requireSession(id); if (!subagentsEnabled || !engine.subagentsEnabled) throw new Error("Sub-agents are disabled"); return engine.createSubagent({ sessionId: id, type: a.type || "general", agent: a.agent, task: a.task, name: a.name, maxSteps: a.maxSteps, background: a.background !== false }) },
  subagentList: async (a = {}) => ({ subagents: engine.listSubagents(a.sessionID || a.sessionId || view.sessionId) }),
  subagentStatus: async (a = {}) => engine.subagentStatus(a.id || a.subagentID),
  subagentResult: async (a = {}) => engine.subagentResult(a.id || a.subagentID),
  subagentDetails: async (a = {}) => {
    const details = engine.subagentDetails(a.id || a.subagentID)
    if (!details) throw new Error("Subagent not found")
    return { ...details, messages: internalMessagesToUI(engine.getSession(details.childSessionId)) }
  },
  subagentResume: async (a = {}) => engine.resumeSubagent(a.id || a.subagentID, a.text || a.prompt || "Continue and report the result.", { maxSteps: a.maxSteps }),
  subagentStop: async (a = {}) => ({ stopped: await engine.stopSubagent(a.id || a.subagentID) }),
  // Crew helpers that worked in their own workspace: review, merge or discard.
  crewChanges: async (a = {}) => engine.crewChanges(String(a.id || a.subagentID || ""), { withDiff: a.diff !== false }),
  crewMerge: async (a = {}) => engine.crewMerge(String(a.id || a.subagentID || ""), { only: Array.isArray(a.files) && a.files.length ? a.files.map(String) : undefined }),
  crewDiscard: async (a = {}) => engine.crewDiscard(String(a.id || a.subagentID || "")),
  // Settings → Commands: the slash-command recipes this project can use (read only).
  commandsList: async () => {
    const recipes = require("../core/harness/recipes")
    const list = recipes.listRecipes({ directory: view.directory, home })
    return { folder: path.join(home, "recipes"), projectFolder: path.join(view.directory || "", ".vibe", "recipes"), list: list.map((r) => ({ id: r.id, name: r.name, description: r.description, scope: r.scope, file: r.file, agent: r.agent, model: r.model })) }
  },
  // Settings → Hooks: extensions and the lifecycle hooks each one declares.
  hooksList: async () => {
    const HOOKS = ["onLoad", "onUnload", "onEvent", "beforeAction", "afterAction"]
    let rows = []
    try { engine.extensions.sync(view.directory) } catch {}
    try {
      rows = [...engine.extensions.loaded.values()].map((r) => ({
        id: r.id, file: r.file, scope: r.scope, ok: !!r.ok, error: r.error || "", tools: (r.rawTools || []).length,
        hooks: HOOKS.filter((h) => r.hooks && typeof r.hooks[h] === "function"),
      }))
    } catch {}
    return { folder: path.join(home, "extensions"), list: rows }
  },
  openSettingsFolder: async (a = {}) => {
    const which = a.kind === "hooks" ? "extensions" : "recipes"
    const dir = path.join(home, which)
    fs.mkdirSync(dir, { recursive: true })
    const e = await shell.openPath(dir)
    if (e) throw new Error(e)
    return { path: dir }
  },
  computerUseGet: async () => ({ enabled: computerUseEnabled, supported: process.platform === "win32", killSwitch: "Ctrl+Alt+Esc", logFile: path.join(home, "computer-actions.log") }),
  // Settings → General → Load tools on demand (Index): config.json toolIndex.
  toolIndexGet: async () => ({ ...engine.toolIndexConfig(), last: lastToolIndex }),
  toolIndexSet: async (a = {}) => ({ ...engine.setToolIndexConfig({ enabled: !!a.enabled }), last: lastToolIndex }),
  computerUseSet: async (a = {}) => { applyComputerUse(!!a.enabled); persistUIState(); return { enabled: computerUseEnabled, supported: process.platform === "win32" } },
  // Settings → Browser Use → Search the web: the active backend and its key.
  // Keys go to auth.json encrypted like provider keys; a key is never sent back.
  webSearchStatus: async () => require("../core/tools/websearch").status(home),
  webSearchSet: async (a = {}) => {
    const ws = require("../core/tools/websearch")
    if (a.key != null) {
      const key = String(a.key).trim()
      if (key && !/^[ -~]+$/.test(key)) throw new Error("The key contains invalid characters. Paste the exact key from the search provider.")
      ws.setKey(a.keyFor || a.backend, key, home)
    }
    if (a.backend) ws.setBackend(a.backend, home)
    return ws.status(home)
  },
  // Connectors (GitHub…): sign in through the browser; the engine keeps the account.
  connectorsList: async () => Object.values(engine.connectors || {}).map((c) => c.status()),
  connectorConnect: async (a = {}) => {
    const c = (engine.connectors || {})[String(a.id || "")]
    if (!c) throw new Error("Unknown connector")
    const st = await c.connect()
    // GitHub's own page (code sign-in) or the BDCoder website (one-click sign-in).
    if (st.pending && /^https:\/\/(github\.com|vibecoderai\.onrender\.com)\//.test(st.pending.verificationUri)) { try { await shell.openExternal(st.pending.verificationUri) } catch {} }
    return st
  },
  // Schedules: run a task by itself at a set time (core/schedules.js; the engine runs them).
  schedulesList: async () => ({ schedules: engine.schedulesList(), active: !!(engine.scheduler && engine.scheduler.active) }),
  scheduleSave: async (a = {}) => {
    const input = a.schedule && typeof a.schedule === "object" ? a.schedule : a
    const directory = safeResolveDirectory(input.dir || input.directory || view.directory)
    await ensureProjectTrust(directory)
    const schedule = { ...input, dir: directory }
    let approve = false
    if (String(schedule.kind || "") === "facebook_post" && a.approve === true) {
      // The user confirms the exact post once, in a native dialog the page cannot fake.
      const fb = schedule.facebook || {}
      const images = (Array.isArray(fb.images) ? fb.images : []).filter(Boolean)
      if (!win || win.isDestroyed()) throw new Error("Open the app window to approve the post.")
      const answer = await dialog.showMessageBox(win, {
        type: "question",
        buttons: ["Approve this post", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: "Approve this post",
        message: `Post this on the Facebook Page ${fb.pageName ? `"${fb.pageName}" ` : ""}(${fb.pageId || "?"}) when the schedule runs?`,
        detail: `${String(fb.message || "").slice(0, 3000)}${images.length ? `\n\nImages: ${images.join(", ")}` : ""}\n\nThe scheduled run may post exactly this without asking again. Any change to the text, the Page or the images needs a new approval.`,
      })
      if (answer.response !== 0) return { cancelled: true }
      approve = true
    }
    return engine.scheduleSave(schedule, { approve })
  },
  scheduleDelete: async (a = {}) => engine.scheduleDelete(String(a.id || "")),
  scheduleToggle: async (a = {}) => engine.scheduleToggle(String(a.id || ""), a.enabled !== false),
  scheduleRun: async (a = {}) => engine.scheduleRun(String(a.id || "")),
  scheduleHistory: async (a = {}) => ({ runs: engine.scheduleHistory(String(a.id || "")) }),
  // Folder / image pickers for the schedule form. They never change the open workspace.
  schedulePick: async (a = {}) => {
    if (a.kind === "images") {
      const base = a.dir && fs.existsSync(String(a.dir)) ? path.resolve(String(a.dir)) : view.directory
      const result = await dialog.showOpenDialog(win, { title: "Choose images from the project", defaultPath: base, properties: ["openFile", "multiSelections"], filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "gif", "webp"] }] })
      if (result.canceled) return { canceled: true, files: [] }
      const files = []
      for (const file of result.filePaths || []) {
        const rel = path.relative(base, path.resolve(file))
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`Pick images inside the project folder (${base}).`)
        files.push(rel.replace(/\\/g, "/"))
      }
      return { files }
    }
    const result = await dialog.showOpenDialog(win, { title: "Choose the project folder for this schedule", properties: ["openDirectory"] })
    if (result.canceled || !result.filePaths?.[0]) return { canceled: true }
    const directory = safeResolveDirectory(result.filePaths[0])
    return { directory, name: path.basename(directory) }
  },
  connectorCancel: async (a = {}) => { const c = (engine.connectors || {})[String(a.id || "")]; if (!c) throw new Error("Unknown connector"); return c.cancel() },
  connectorDisconnect: async (a = {}) => { const c = (engine.connectors || {})[String(a.id || "")]; if (!c) throw new Error("Unknown connector"); return c.disconnect() },
  subagentToggle: async (a = {}) => { if (a.enabled !== undefined) subagentsEnabled = !!a.enabled; engine.subagentsEnabled = subagentsEnabled; return { enabled: subagentsEnabled } },
  pluginList: async (a = {}) => plugins.listPlugins(a.directory || view.directory),
  pluginAdd: async (a = {}) => plugins.installPlugin({ ...a, directory: a.directory || view.directory }),
  pluginRemove: async (a = {}) => plugins.removePlugin({ ...a, name: a.name || a.spec, directory: a.directory || view.directory }),
  builtins: async (a = {}) => ({ mcp: catalog.BUILTIN.mcp || [], plugins: catalog.BUILTIN.plugins || [], pluginDirs: plugins.listPlugins(a.directory || view.directory) }),
  installBuiltinPlugin: async (a = {}) => { const item = (catalog.BUILTIN.plugins || []).find((x) => x.id === a.id || x.name === a.id); if (!item) throw new Error(`No built-in plugin named "${a.id}" is shipped in this build`); return plugins.installPlugin({ spec: item.spec, content: item.content, directory: a.directory || view.directory, global: !!a.global }) },
  removeBuiltinPlugin: async (a = {}) => plugins.removePlugin({ name: a.id || a.name, directory: a.directory || view.directory, global: !!a.global }),
  marketplace: async (a = {}) => {
    const directory = a.directory || view.directory
    const builtinItems = [
      ...(catalog.BUILTIN.mcp || []).map((x) => ({ ...x, id: x.id || x.name, title: x.title || x.name, kind: "mcp", custom: false })),
      ...(catalog.BUILTIN.plugins || []).map((x) => ({ ...x, id: x.id || x.name, title: x.title || x.name, kind: "plugin", custom: false })),
      ...(catalog.BUILTIN.skills || []).map((x) => ({ ...x, title: x.title || x.id, kind: "skill", custom: false })),
    ]
    const registries = catalog.listRegistries()
    const external = []; const registryStatus = []
    for (const reg of registries) {
      const fetched = await catalog.fetchRegistry(reg, { force: !!a.refresh })
      registryStatus.push({ id: reg.id, ok: !!fetched.doc, count: fetched.doc ? ["mcp","plugins","skills"].reduce((n,k) => n + (Array.isArray(fetched.doc[k]) ? fetched.doc[k].length : 0), 0) : 0, cached: !!fetched.cached, error: fetched.error || "" })
      const doc = fetched.doc; if (!doc) continue
      for (const kind of ["mcp", "plugins", "skills"]) if (Array.isArray(doc[kind])) external.push(...doc[kind].map((x) => ({ ...x, id: x.id || x.name || x.title, title: x.title || x.name || x.id, kind: kind === "plugins" ? "plugin" : kind === "skills" ? "skill" : "mcp", custom: true, registry: reg })))
    }
    const mcpNames = new Set(mcp.listServers(directory).map((x) => x.name)); const pluginNames = new Set(plugins.listPlugins(directory).map((x) => x.name)); const skillNames = new Set(skills.listSkills(directory).map((x) => x.id))
    let items = [...builtinItems, ...external].map((x) => ({ ...x, installed: x.kind === "mcp" ? mcpNames.has(x.name) : x.kind === "plugin" ? pluginNames.has(x.name || x.id) : skillNames.has(x.id || x.name), scope: (x.kind === "mcp" ? mcp.listServers(directory) : x.kind === "plugin" ? plugins.listPlugins(directory) : skills.listSkills(directory)).find((z) => z.name === x.name || z.id === x.id)?.scope }))
    // Skills installed from a GitHub repo or an external Agent-Skills folder may
    // not exist in a marketplace registry; include them as real installed items.
    for (const skill of skills.listSkills(directory)) {
      if (items.some((item) => item.kind === "skill" && String(item.id || item.name).toLowerCase() === skill.id.toLowerCase())) continue
      items.push({ id: skill.id, name: skill.name, title: skill.name, description: skill.description, kind: "skill", custom: true, installed: true, scope: skill.scope, path: skill.file, source: "local" })
    }
    if (a.kind && a.kind !== "all") items = items.filter((x) => x.kind === a.kind)
    const counts = { all: items.length, mcp: items.filter((x) => x.kind === "mcp").length, plugin: items.filter((x) => x.kind === "plugin").length, skill: items.filter((x) => x.kind === "skill").length, installed: items.filter((x) => x.installed).length }
    return { items, counts, registries, registryStatus }
  },
  // A built-in skill arrives without its text: take it from the shipped catalog
  // (it used to install an empty SKILL.md).
  installSkill: async (a = {}) => {
    const builtin = !a.content && (catalog.BUILTIN.skills || []).find((x) => x.id === a.id)
    const extra = builtin ? { content: builtin.content, title: a.title || builtin.title, description: a.description || builtin.description } : {}
    return skills.installSkillFile({ ...a, ...extra, directory: a.directory || view.directory })
  },
  removeSkill: async (a = {}) => skills.removeSkillFile({ ...a, directory: a.directory || view.directory }),
  installCustomSkill: async (a = {}) => skills.installSkillFile({ ...a, directory: a.directory || view.directory }),
  removeCustomSkill: async (a = {}) => skills.removeSkillFile({ ...a, directory: a.directory || view.directory }),
  importGitHubSkills: async (a = {}) => {
    const directory = a.directory || view.directory
    const result = await skills.importGitHubSkills({ source: a.source, global: !!a.global, directory })
    emitUI("skills.changed", null, { reason: "github-import", count: result.count, scope: a.global ? "global" : "project" })
    return result
  },
  registryAdd: async (a = {}) => catalog.addRegistry(a),
  registryRemove: async (a = {}) => catalog.removeRegistry(a),
  memoryPath: async () => memoriesFile,
  memoryList: async () => ({ path: memoriesFile, entries: readMemory() }),
  memoryAdd: async (a = {}) => { const text = String(a.text || "").trim().slice(0, 2000); if (!text) throw new Error("Memory text is empty"); const entries = readMemory(); if (!entries.some((e) => e.text === text)) entries.push({ id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, text, date: new Date().toISOString().slice(0, 10) }); saveMemory(entries); return { path: memoriesFile, entries: readMemory() } },
  memoryRemove: async (a = {}) => { const entries = readMemory(); const next = entries.filter((e) => e.id !== a.id); saveMemory(next); return { path: memoriesFile, entries: next, removed: entries.length !== next.length } },
  openMemoryFile: async () => { if (!fs.existsSync(memoriesFile)) writeJson(memoriesFile, []); const e = await shell.openPath(memoriesFile); if (e) throw new Error(e); return { path: memoriesFile } },
  todoList: async (a = {}) => { const id = idOf(a); return id ? engine.todoList(id) : { items: [] } },
  todoSave: async (a = {}) => { const id = idOf(a); return id ? engine.todoSave(id, { items: a.items }) : { items: Array.isArray(a.items) ? a.items : [] } },
  cliInfo: async () => ({ installed: true, version: require("../package.json").version, path: path.join(__dirname, "..", "cli", "bdcoder.js"), kind: "vibe" }),
  cliInstallTested: async () => ({ installed: true, message: "The bundled BDCoder CLI is available in this project." }),
  cliUpdateCheck: async () => ({ available: false, checked: true, message: "Automatic CLI updates are not configured in this build." }),
  authStatus: async (a = {}) => bdcoderAccount.status({ fresh: !!a.fresh }),
  authConnect: async () => bdcoderAccount.connect(),
  authDisconnect: async () => bdcoderAccount.disconnect(),
  upgradeInfo: async () => ({ available: false, message: "In-app upgrades are not configured in this build." }),
  startUpgrade: async () => { throw new Error("In-app upgrades are not configured in this build. Install a verified release manually.") },
  ownerScan: async (a = {}) => ({ found: false, text: String(a.text || ""), message: "Owner verification is not configured in this standalone build." }),
  ownerVerify: async () => ({ verified: false, message: "Owner verification is not configured in this standalone build." }),
  notify: async (a = {}) => {
    const openChat = () => {
      try { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } } catch {}
      const id = a.sessionID ? String(a.sessionID) : null
      emitUI("notification.clicked", id, { sessionID: id })
    }
    // Windows: BDCoder's own card in the corner (notice.cjs); the system toast only if it cannot open
    if (a.system !== true && notices().show(a, { onClick: openChat, onFail: () => { handlers.notify({ ...a, system: true }).catch(() => {}) } })) return { notified: true }
    if (!Notification?.isSupported?.()) return { notified: false }
    // silent: Windows plays no system sound; the app plays its own soft chime.
    // Clicking the toast brings BDCoder forward on the chat that asked.
    // timeoutType "default": the toast shows for a few seconds and slides away by
    // itself into the notification centre, so it never sits over the user's work.
    const n = new Notification({ title: String(a.title || "BDCoder AI"), body: String(a.body || a.message || "").slice(0, 240), silent: a.silent !== false, timeoutType: "default" })
    n.on("click", openChat)
    n.show()
    // Some Windows setups keep a banner on screen; take it away after a few
    // seconds in any case (the task bar badge and the chat still show it).
    // keep: true (scheduled runs) leaves it to Windows, so it stays in the notification centre.
    const hideTimer = a.keep === true ? null : setTimeout(() => { try { n.close() } catch {} }, 3000)
    n.on("click", () => clearTimeout(hideTimer))
    n.on("close", () => clearTimeout(hideTimer))
    return { notified: true }
  },
  openExternal: async (a = {}) => { const url = String(a.url || a.href || ""); if (!/^https?:\/\//i.test(url)) throw new Error("Only HTTP(S) URLs can be opened externally"); await shell.openExternal(url); return { opened: true } },
  restartEvents: async () => { emitUI("host.event_stream", null, { status: "connected", attempt: 1 }); return { restarted: true } },
  logError: async (a = {}) => { const file = path.join(home, "app-error.log"); fs.appendFileSync(file, `[${new Date().toISOString()}] renderer: ${String(a.message || a.error || "unknown error").slice(0, 8000)}\n`); return { logged: true } },
  openErrorLog: async () => { const file = path.join(home, "app-error.log"); if (!fs.existsSync(file)) fs.writeFileSync(file, "BDCoder AI error log\n"); const e = await shell.openPath(file); if (e) throw new Error(e); return { path: file } },
  browserCreateTab: async (a = {}) => normalizeResult(await engine.browserCreateTab(a)),
  browserCloseTab: async (a = {}) => normalizeResult(await engine.browserCloseTab(a)),
  browserListTabs: async () => normalizeResult(await engine.browserListTabs()),
  browserCurrent: async (a = {}) => normalizeResult(await engine.browserCurrent(a)),
  browserNavigate: async (a = {}) => normalizeResult(await engine.browserNavigate(a)),
  browserScreenshot: async (a = {}) => normalizeResult(await engine.browserScreenshot(a)),
  browserEvaluate: async (a = {}) => normalizeResult(await engine.browserEvaluate(a)),
  browserSnapshot: async (a = {}) => normalizeResult(await engine.browserSnapshot(a)),
  browserClick: async (a = {}) => normalizeResult(await engine.browserClick(a)),
  browserFill: async (a = {}) => normalizeResult(await engine.browserFill(a)),
  browserPress: async (a = {}) => normalizeResult(await engine.browserPress(a)),
  browserScroll: async (a = {}) => normalizeResult(await engine.browserScroll(a)),
  browserClickAt: async (a = {}) => normalizeResult(await engine.browserClickAt(a)),
  browserType: async (a = {}) => normalizeResult(await engine.browserType(a)),
  // ---- Desktop auto-update status + preferences (read-only / safe) ----
  appUpdateStatus: async () => {
    if (!updater.enabled()) {
      return { enabled: false, version: require("../package.json").version || null, channel: "stable", state: "disabled", payload: null, lastCheckedAt: null, prefs: updater.serializePrefs() }
    }
    return updater.getStatus()
  },
  appUpdateSetPrefs: async (a = {}) => {
    const saved = updater.setPreferences(a)
    persistUIState() // persist the prefs into electron-ui-state.json
    return saved
  },
}

const preloadNames = [
  "info","setMode","windowTheme","windowMinimize","windowMaximize","windowClose","trustList","trustRevoke","getAllUsage","clearSessionRules","planMode","composerGet","composerSet","voiceStatus","voiceTranscribe","voiceEndpointGet","voiceEndpointSet","voiceEndpointClear","voiceEndpointKey","adminHelperStatus","adminHelperSet","folderTrustStatus","folderTrustSet","folderTrustSeed","workspaceBackupGet","workspaceBackupSet","stylesList","sessionStyle","tetherStatus","tetherAttach","phoneRemoteStatus","phoneRemoteSet","phoneRemoteCode","phoneRemoteForget","browserCreateTab","browserCloseTab","browserListTabs","browserCurrent","browserNavigate","browserScreenshot","browserEvaluate","browserSnapshot","browserClick","browserFill","browserPress","browserScroll","browserClickAt","browserType",
  "paneOpen","panePost","listSessions","sideNotes","createSession","getMessages","renameSession","deleteSession","exportSessions","importSessions","revertSession","undoSession","listSnapshots","listStepSnapshots","previewSnapshot","undoStepSession","redoSession","listRedo","getTrail","prompt","queuePrompt","resumeRun","interrupt","compactSession","getCompactionSettings","setCompactionSettings","configCheck",
  "listShells","shellOutput","shellInput","backgroundSession","backgroundShell","cancelShell","setPermissions","listPermissionRequests","replyPermission","listForms","replyForm","cancelForm",
  "listModels","listAllModels","listModelLimits","setModel","providerCatalog","providerList","providerSave","providerRemove","providerDraftSave","providerDraftLoad","providerDraftRemove","providerDisabled","providerKey","providerModels","providerModel","providerMeta","fallbackGet","fallbackSave","fallbackReset",
  "cwd","setDirectory","getDirectory","gitBranch","pickProject","pickAttachments","readAttachment","dropAttachments","ensureAgent","switchAgent","listAgents","setAgentDisabled","mcpList","mcpAdd","mcpRemove","subagentCreate","subagentList","subagentStatus","subagentResult","subagentDetails","subagentResume","subagentStop","crewChanges","crewMerge","crewDiscard","subagentToggle","computerUseGet","computerUseSet","toolIndexGet","toolIndexSet","webSearchStatus","webSearchSet","commandsList","hooksList","openSettingsFolder","connectorsList","connectorConnect","connectorCancel","connectorDisconnect","schedulesList","scheduleSave","scheduleDelete","scheduleToggle","scheduleRun","scheduleHistory","schedulePick",
  "pluginList","pluginAdd","pluginRemove","builtins","installBuiltinPlugin","removeBuiltinPlugin","marketplace","installSkill","removeSkill","installCustomSkill","removeCustomSkill","importGitHubSkills","registryAdd","registryRemove","memoryPath","memoryList","memoryAdd","memoryRemove","openMemoryFile","todoList","todoSave","cliInfo","cliInstallTested","cliUpdateCheck","authStatus","authConnect","authDisconnect","upgradeInfo","startUpgrade","ownerScan","ownerVerify","notify","openExternal","restartEvents","logError","openErrorLog","appUpdateStatus","appUpdateSetPrefs","codeTree","codeRead","codeWrite"
]

function initBackend(targetWin, { port = Number(envGet("SERVE_PORT") || 4096), serve = envGet("SERVE") !== "0" } = {}) {
  backendClosing = false
  win = targetWin
  if (!registered) {
    registered = true
    for (const name of preloadNames) ipcMain.handle(`vibe:${name}`, async (event, arg) => {
      // Every privileged call comes from the app's own top-level document.
      // Webview guests, subframes and future windows are not trusted, except the
      // second chat of the split view (the app's own page, let in by pane.cjs).
      const frameOk = !event?.senderFrame || event.senderFrame === event.sender?.mainFrame
      const fromPane = pane.isPane(event?.sender)
      if (!win || (event?.sender !== win.webContents && !fromPane) || !frameOk) {
        return { ok: false, error: name.startsWith("providerDraft") ? "Untrusted provider draft request" : "Untrusted request" }
      }
      const fn = handlers[name]
      if (!fn) return { ok: false, error: `The operation "${name}" is not implemented in this build.` }
      try {
        if (name.startsWith("providerDraft") && (!win || (event?.sender !== win.webContents && !fromPane) || (event.senderFrame && event.senderFrame !== event.sender.mainFrame))) throw new Error("Untrusted provider draft request")
        return { ok: true, data: await viewScope.run(fromPane ? (paneView || (paneView = newView(mainView))) : mainView, () => fn(arg || {})) }
      }
      catch (e) { return { ok: false, error: String(e?.message || e) } }
    })
  }
  if (!browserResultRegistered) {
    browserResultRegistered = true
    ipcMain.handle("vibe:browserCommandResult", (event, payload = {}) => {
      // Only the trusted app renderer may acknowledge browser-control requests.
      if (!win || event.sender !== win.webContents) throw new Error("Untrusted browser command response")
      const manager = typeof engine._browserManager === "function" ? engine._browserManager() : null
      if (!manager || typeof manager.resolveCommand !== "function") throw new Error("Browser bridge is unavailable")
      return manager.resolveCommand(payload)
    })
  }
  if (!appUpdateRegistered) {
    appUpdateRegistered = true
    // Privileged updater actions (check / download / install) are registered on
    // their own channels so the sender identity can be validated before anything
    // runs. The renderer never chooses the URL or touches electron-updater.
    const requireTrusted = (event) => {
      if (!win || !event || event.sender !== win.webContents) throw new Error("Untrusted updater request")
    }
    ipcMain.handle("vibe:appUpdateCheck", (event, a = {}) => {
      requireTrusted(event)
      return updater.checkForUpdates({ silent: !!a.silent }).then((r) => ({ ok: r.ok, error: r.error || null, alreadyChecking: !!r.alreadyChecking }))
    })
    ipcMain.handle("vibe:appUpdateDownload", (event) => {
      requireTrusted(event)
      return updater.downloadUpdate().then((r) => ({ ok: r.ok, error: r.error || null }))
    })
    ipcMain.handle("vibe:appUpdateInstall", (event) => {
      requireTrusted(event)
      return updater.installUpdate().then((r) => ({ ok: r.ok, busy: !!r.busy, error: r.error || null }))
    })
  }
  if (win && typeof win.on === "function") {
    win.on("focus", () => emitUI("app.focus", null, { focused: true }))
    win.on("blur", () => emitUI("app.focus", null, { focused: false }))
  }
  startProviderWatcher()
  // Computer Use kill switch: a global shortcut, active whenever the app runs.
  if (!computerKillRegistered && process.platform === "win32") {
    try { computerKillRegistered = globalShortcut.register("Control+Alt+Escape", () => computerKillSwitch()) } catch {}
  }
  // Refresh the BDCoder free models now and every 30 minutes while signed in.
  if (!vibecoderSyncOff) vibecoderSyncOff = bdcoderAccount.startAutoSync()
  if (!eventOff) eventOff = engine.on(onEngineEvent)
  // Tether: VS Code finds this app through <home>/ide/<port>.json (BDCODER_TETHER=off disables).
  engine.startTether({ workspaces: [view.directory] }).catch((e) => console.error("[bdcoder] Tether failed to start:", e.message))
  // Phone remote: starts again by itself if the user left it on (Settings → Phone).
  try {
    const remote = engine.phoneRemote()
    remote.defaultModel = () => (view.model && view.model.startsWith("group/") ? view.model : selectedProfileId())
    if (remote.data.on) remote.start().catch((e) => console.error("[bdcoder]", e.message))
  } catch (e) { console.error("[bdcoder] phone remote:", e.message) }
  // Schedules: check every 30 s; runs missed while the app was closed run once now.
  if (envGet("SCHEDULES") !== "0") { try { engine.startScheduler({ defaultProfile: () => view.model && view.model.startsWith("group/") ? view.model : selectedProfileId() }) } catch (e) { console.error("[bdcoder] schedules failed to start:", e.message) } }
  if (serve && !server) {
    try {
      const created = createServer(engine, { token: serverToken || undefined })
      server = created.server; serverToken = created.token
      let tryPort = port
      const listen = (p) => server.listen(p, "127.0.0.1", () => {
        console.log(`[bdcoder] server on http://127.0.0.1:${server.address().port}`)
        // The token is a local credential. Only print it in explicit dev mode.
        if (envGet("LOG_TOKEN") === "1" || process.argv.includes("--dev")) console.log(`[bdcoder] token: ${serverToken}`)
      })
      server.on("error", (e) => {
        if (e.code === "EADDRINUSE" && tryPort < port + 10) { console.log(`[bdcoder] port ${tryPort} busy, trying ${tryPort + 1}...`); listen(++tryPort) }
        else console.error("[bdcoder] server failed:", e.message)
      })
      listen(tryPort)
    } catch (e) { console.error("[bdcoder] server init failed:", e.message) }
  }
}
function shutdownBackend() {
  backendClosing = true
  try { if (computerKillRegistered) globalShortcut.unregister("Control+Alt+Escape") } catch {}
  computerKillRegistered = false
  try { if (engine.computer) { engine.computer.releaseAll().catch(() => {}); setTimeout(() => engine.computer && engine.computer.stop(), 300) } } catch {}
  try { if (computerOverlay && !computerOverlay.isDestroyed()) computerOverlay.destroy() } catch {}
  stopProviderWatcher()
  try { engine.stopScheduler() } catch {}
  try { eventOff?.() } catch {}
  eventOff = null
  if (server) { try { server.close() } catch {}; server = null }
  try { engine.stopTether() } catch {}
  try { if (engine.remote) engine.remote.stop({ remember: false }) } catch {}
  keepAwake(false)
  for (const id of [...engine.pending.keys()]) engine.replyPermission(id, "deny")
  for (const [name, st] of engine.mcp.clients || []) {
    try { st.client?.close?.() } catch {}
    engine.mcp.clients.delete(name)
  }
  win = null
}

const persisted = readJson(uiStateFile, {})
if (persisted.directory && fs.existsSync(persisted.directory)) { try { view.directory = safeResolveDirectory(persisted.directory) } catch {} }
if (typeof persisted.selectedModel === "string") view.model = persisted.selectedModel
if (typeof persisted.activeAgent === "string") { activeAgent = persisted.activeAgent; engine.agentName = activeAgent }
// Restore the desktop auto-update preferences (persisted under BDCODER_HOME, never
// inside the install directory).
if (persisted[updater.PREF_KEY]) updater.deserializePrefs(persisted[updater.PREF_KEY])
// Computer Use: ON unless the user turned it off (a missing key means ON).
applyComputerUse(persisted.computerUse && persisted.computerUse.enabled === false ? false : true)

module.exports = { computerKillSwitch: (source) => computerKillSwitch(source || "tray"), computerSweep, computerState, initBackend, shutdownBackend, getServer: () => server, getToken: () => serverToken, app, engine, vibe }
