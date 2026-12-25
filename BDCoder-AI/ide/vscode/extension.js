"use strict"
// BDCoder for VS Code: a chat panel that runs on the same BDCoder engine as the
// app and the CLI, plus the Tether editor bridge (selection, diagnostics, the
// diff view for edits). Only the `vscode` API and Node's own modules; protocol
// in ide/PROTOCOL.md.
const vscode = require("vscode")
const fs = require("fs")
const path = require("path")
const { connectClient } = require("./lib/peer")
const { homeDir, findBridges } = require("./lib/locks")
const { findEngine, startEngine, launchApp } = require("./lib/engine")
const { BDCoderClient } = require("./lib/client")
const { ChatPanel, VIEW_ID } = require("./lib/panel")
const { SettingsSync } = require("./lib/sync")
const { FileFollower } = require("./lib/follow")
const trust = require("./lib/trust")

const SCHEME = "bdcoder-tether"
let client = null
let panel = null
let sync = null
let status = null
let retry = null
let watcher = null
let disposed = false
let output = null
const docs = new Map() // uri path -> text (virtual before/after documents)
const diffs = new Map() // diffId -> { resolve, right, left, file }
let current = null // diffId shown most recently
const emitter = new vscode.EventEmitter()

function folders() { return (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath) }
function config() { return vscode.workspace.getConfiguration("bdcoder") }
function home() { return homeDir(config().get("home") || "") }
function log(text) {
  if (output) output.appendLine(String(text).trimEnd())
  // Dev aid: BDCODER_LOG=<file> also writes the log to a file.
  if (process.env.BDCODER_LOG) { try { fs.appendFileSync(process.env.BDCODER_LOG, new Date().toISOString() + " " + String(text).trimEnd() + "\n") } catch {} }
}
const peerNow = () => (client && client.peer) || null

function setStatus() {
  if (!status) return
  const st = client ? client.status() : { connected: false }
  if (st.connected) {
    status.text = "$(plug) BDCoder"
    status.tooltip = `Connected to BDCoder ${st.version || ""}${st.mode === "started" ? " (engine started by VS Code)" : ""}. Click to open the chat.`
  } else {
    status.text = "$(debug-disconnect) BDCoder"
    status.tooltip = "BDCoder is not connected. Click to open the chat; it starts BDCoder's engine when needed."
  }
}

function scheduleConnect(ms = 4000) {
  if (disposed || peerNow() || retry) return
  retry = setTimeout(() => { retry = null; connect().catch(() => scheduleConnect()) }, ms)
}

/** Connect to BDCoder. opts.start lets it start an engine (the chat panel needs one). */
async function connect(opts = {}) {
  if (disposed) return
  const start = !!opts.start && config().get("engine.autoStart", true) !== false
  try {
    await client.connect({ start })
  } catch (e) {
    log("connect: " + e.message)
    setStatus()
    if (opts.start) throw e
  }
  setStatus()
  if (!peerNow()) scheduleConnect()
}

function wire(p) {
  p.on("close", () => {
    for (const [id, d] of diffs) { d.resolve({ accepted: false, reason: "disconnected" }); closeDiffTab(id) }
    setStatus()
    scheduleConnect(1500)
  })
  p.handle("openDiff", (params) => openDiff(params))
  p.handle("closeDiff", (params) => { const d = diffs.get(params.diffId); if (d) { const right = d.right; d.resolve({ accepted: false, reason: "answered in BDCoder" }); closeDiffTab(params.diffId, right) } })
  p.handle("openFile", async (params) => {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(params.file))
    const ed = await vscode.window.showTextDocument(doc, { preview: false })
    if (params.line) {
      const pos = new vscode.Position(Math.max(0, Number(params.line) - 1), 0)
      ed.selection = new vscode.Selection(pos, pos)
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
    }
    return { ok: true }
  })
  p.handle("showMessage", (params) => {
    const text = `BDCoder: ${params.text || ""}`
    if (params.level === "error") vscode.window.showErrorMessage(text)
    else if (params.level === "warning") vscode.window.showWarningMessage(text)
    else vscode.window.showInformationMessage(text)
  })
}

// ---- diff view: the agent's proposed edit, answered with Accept / Reject ----
function openDiff({ diffId, file, before = "", after = "", title }) {
  return new Promise((resolve) => {
    const base = encodeURIComponent(diffId) + "/" + path.basename(file)
    const left = vscode.Uri.from({ scheme: SCHEME, path: "/before/" + base })
    const right = vscode.Uri.from({ scheme: SCHEME, path: "/after/" + base })
    docs.set(left.path, String(before)); docs.set(right.path, String(after))
    let settled = false
    const done = (answer) => {
      if (settled) return
      settled = true
      diffs.delete(diffId)
      docs.delete(left.path); docs.delete(right.path)
      if (current === diffId) current = diffs.size ? [...diffs.keys()].pop() : null
      vscode.commands.executeCommand("setContext", "bdcoder.diffOpen", diffs.size > 0)
      resolve(answer)
    }
    diffs.set(diffId, { resolve: done, left, right, file })
    current = diffId
    vscode.commands.executeCommand("setContext", "bdcoder.diffOpen", true)
    vscode.commands.executeCommand("vscode.diff", left, right, title || `BDCoder: ${path.basename(file)}`, { preview: false })
    vscode.window.showInformationMessage(`BDCoder wants to change ${vscode.workspace.asRelativePath(file)}.`, "Accept", "Reject").then((pick) => {
      if (pick === "Accept") { done({ accepted: true }); closeDiffTab(diffId, right) }
      else if (pick === "Reject") { done({ accepted: false }); closeDiffTab(diffId, right) }
    })
  })
}

function diffFor(uri) {
  if (uri && uri.scheme === SCHEME) for (const [id, d] of diffs) if (d.right.path === uri.path || d.left.path === uri.path) return id
  return current
}

function closeDiffTab(diffId, rightUri) {
  const d = diffs.get(diffId)
  const right = rightUri || (d && d.right)
  if (!right || !vscode.window.tabGroups) return
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input
      if (input && input.modified && input.modified.toString() === right.toString()) vscode.window.tabGroups.close(tab).then(undefined, () => {})
    }
  }
}

function answer(accepted, uri) {
  const id = diffFor(uri && uri.scheme ? uri : vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri)
  const d = id && diffs.get(id)
  if (!d) return vscode.window.showInformationMessage("BDCoder: no change is waiting for an answer.")
  const right = d.right
  d.resolve({ accepted })
  closeDiffTab(id, right)
}

// ---- selection / active file / diagnostics -> BDCoder ----
function selectionParams(editor) {
  const doc = editor.document
  const sel = editor.selection
  return {
    file: doc.uri.fsPath,
    languageId: doc.languageId,
    range: { start: { line: sel.start.line, character: sel.start.character }, end: { line: sel.end.line, character: sel.end.character } },
    text: doc.getText(sel),
  }
}
function sendSelection(editor, { quiet = false } = {}) {
  const peer = peerNow()
  if (!peer || !editor || editor.document.uri.scheme !== "file") return false
  peer.request("selection", selectionParams(editor), { timeoutMs: 5000 }).catch(() => {})
  if (!quiet) vscode.window.setStatusBarMessage("BDCoder: selection sent. Type @selection in BDCoder.", 4000)
  return true
}
let selTimer = null
function onSelection(e) {
  if (!config().get("shareSelection", true)) return
  clearTimeout(selTimer)
  selTimer = setTimeout(() => sendSelection(e.textEditor, { quiet: true }), 300)
}
let diagTimer = null
const diagQueue = new Set()
function diagnosticsOf(uri) {
  const names = ["error", "warning", "info", "hint"]
  return vscode.languages.getDiagnostics(uri).slice(0, 200).map((d) => ({
    range: { start: { line: d.range.start.line, character: d.range.start.character }, end: { line: d.range.end.line, character: d.range.end.character } },
    severity: names[d.severity] || "error", message: d.message, source: d.source,
  }))
}
function onDiagnostics(e) {
  if (!peerNow()) return
  for (const uri of e.uris) if (uri.scheme === "file") diagQueue.add(uri.toString())
  clearTimeout(diagTimer)
  diagTimer = setTimeout(() => {
    for (const s of diagQueue) {
      const uri = vscode.Uri.parse(s)
      const peer = peerNow()
      if (peer) peer.notify("diagnostics", { file: uri.fsPath, diagnostics: diagnosticsOf(uri) })
    }
    diagQueue.clear()
  }, 800)
}

async function openInBDCoder(uri) {
  if (!peerNow()) { await connect(); if (!peerNow()) return vscode.window.showWarningMessage("BDCoder is not running for this folder. Open the BDCoder chat, or start the BDCoder app or `bdcoder chat`.") }
  const editor = vscode.window.activeTextEditor
  const file = uri && uri.fsPath ? uri.fsPath : editor && editor.document.uri.fsPath
  if (!file) return
  const line = editor && editor.document.uri.fsPath === file ? editor.selection.active.line + 1 : undefined
  if (editor && editor.document.uri.fsPath === file) sendSelection(editor, { quiet: true })
  await peerNow().request("openFile", { file, line }, { timeoutMs: 5000 }).catch(() => {})
  vscode.window.setStatusBarMessage(`BDCoder: mention it as @${vscode.workspace.asRelativePath(file)}${line ? ":" + line : ""}`, 6000)
}

// ---- chat commands ----
function relFile(editor) { return editor && editor.document.uri.scheme === "file" ? vscode.workspace.asRelativePath(editor.document.uri) : "" }
async function askAboutSelection() {
  const ed = vscode.window.activeTextEditor
  if (!ed || ed.selection.isEmpty) return vscode.window.showInformationMessage("BDCoder: select some code first.")
  sendSelection(ed, { quiet: true })
  const a = ed.selection.start.line + 1, b = ed.selection.end.line + 1
  await panel.ask(`@${relFile(ed)}:${a === b ? a : a + "-" + b} `)
}
async function explainFile(uri) {
  const ed = vscode.window.activeTextEditor
  const rel = uri && uri.fsPath ? vscode.workspace.asRelativePath(uri) : relFile(ed)
  if (!rel) return vscode.window.showInformationMessage("BDCoder: open a file first.")
  await panel.ask(`Explain @${rel}: what it does, its main parts and how it fits in this project.`, { send: true })
}
async function fixDiagnostics() {
  const ed = vscode.window.activeTextEditor
  if (!ed || ed.document.uri.scheme !== "file") return vscode.window.showInformationMessage("BDCoder: open a file with problems first.")
  const list = diagnosticsOf(ed.document.uri)
  if (!list.length) return vscode.window.showInformationMessage("BDCoder: VS Code reports no problems in this file.")
  const peer = peerNow()
  if (peer) peer.notify("diagnostics", { file: ed.document.uri.fsPath, diagnostics: list })
  const lines = list.slice(0, 40).map((d) => `- line ${d.range.start.line + 1}: ${d.severity}: ${d.message}${d.source ? ` (${d.source})` : ""}`).join("\n")
  await panel.ask(`Fix the problems VS Code reports in @${relFile(ed)} (@diagnostics):\n${lines}`, { send: true })
}
async function pickModel() {
  if (!(await panel.ensure())) return
  const m = await client.call("models")
  const items = []
  for (const p of m.providers) {
    items.push({ label: p.label, kind: vscode.QuickPickItemKind.Separator })
    for (const x of p.models) items.push({ label: x.label, description: p.hasKey ? (x.isDefault ? "default" : "") : "no key", key: x.key })
  }
  if (m.fallbacks.length) {
    items.push({ label: "Fallback chain", kind: vscode.QuickPickItemKind.Separator })
    for (const g of m.fallbacks) items.push({ label: g.label, description: g.models.join(" → "), key: g.key })
  }
  const pick = await vscode.window.showQuickPick(items, { placeHolder: "Model for this chat", matchOnDescription: true })
  if (!pick || !pick.key) return
  await panel.setModel(pick.key)
  panel.post("composer", { composer: panel.composerView() })
  vscode.window.setStatusBarMessage(`BDCoder: model ${pick.key}`, 3000)
}
async function pickMode() {
  const modes = [
    { label: "Ask", description: "Ask before every change", mode: "ask" },
    { label: "Auto", description: "Low-risk steps run, risky ones ask", mode: "auto" },
    { label: "Full Access", description: "Every non-critical prompt is approved", mode: "full" },
    { label: "Plan mode", description: "Read and plan only, then Approve & run", mode: "plan" },
  ]
  const pick = await vscode.window.showQuickPick(modes, { placeHolder: "Permission mode for this chat" })
  if (!pick) return
  await panel.setMode(pick.mode)
  panel.post("composer", { composer: panel.composerView() })
}
async function manageKeys() {
  // Keys never go into VS Code settings: they live in BDCoder's own encrypted key store.
  if (!(await panel.ensure())) return
  const m = await client.call("models")
  const pick = await vscode.window.showQuickPick(m.providers.map((p) => ({ label: p.label, description: p.hasKey ? "key saved" : "no key", id: p.provider })), { placeHolder: "Provider whose API key to set (saved in BDCoder's key store, not in VS Code)" })
  if (!pick) return
  const key = await vscode.window.showInputBox({ prompt: `API key for ${pick.label}. It is stored encrypted by BDCoder, never in VS Code settings. Leave empty to remove it.`, password: true, ignoreFocusOut: true })
  if (key === undefined) return
  await client.call("call", { action: "profiles.key", args: { id: pick.id, key } })
  vscode.window.showInformationMessage(key ? `BDCoder: key saved for ${pick.label}.` : `BDCoder: key removed for ${pick.label}.`)
}
/** Open the BDCoder desktop app (for pages that live only there). */
function openApp() {
  try {
    if (!launchApp()) vscode.window.showInformationMessage("BDCoder: open the BDCoder app to change this. It is not installed in the usual place on this computer.")
  } catch (e) { vscode.window.showWarningMessage("BDCoder: could not open the app: " + e.message) }
}

/**
 * VS Code turns an extension off in Restricted Mode unless it says it can wait
 * (package.json capabilities). BDCoder waits: its icon and a page that says why
 * are there, and everything else starts once the folder is trusted.
 */
function activate(context) {
  disposed = false
  let locked = null // { view, release } while the waiting page is shown
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(VIEW_ID, {
    resolveWebviewView(view) {
      if (panel) return panel.resolveWebviewView(view)
      locked = { view, release: trust.showLocked(vscode, view, context.extensionUri) }
      view.onDidDispose && view.onDidDispose(() => { if (locked && locked.view === view) locked = null })
    },
  }, { webviewOptions: { retainContextWhenHidden: true } }))
  if (vscode.workspace.isTrusted !== false) return start(context)

  const ask = () => vscode.window.showInformationMessage(trust.TEXT, "Trust…").then((pick) => { if (pick) return trust.manageTrust(vscode) })
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  item.text = "$(shield) BDCoder"
  item.tooltip = trust.TEXT
  item.command = "bdcoder.openChat"
  item.show()
  const pkg = JSON.parse(fs.readFileSync(path.join(context.extensionUri.fsPath, "package.json"), "utf8"))
  const waiting = [item, ...pkg.contributes.commands.map(({ command }) => vscode.commands.registerCommand(command,
    command === "bdcoder.openChat" ? () => vscode.commands.executeCommand("workbench.view.extension.bdcoder") : ask))]
  const end = () => { for (const d of waiting.splice(0)) d.dispose() }
  context.subscriptions.push({ dispose: end }, vscode.workspace.onDidGrantWorkspaceTrust(() => {
    if (panel || disposed) return
    end()
    start(context)
    if (locked) { const { view, release } = locked; locked = null; release(); panel.resolveWebviewView(view) }
  }))
  return { get client() { return client }, get panel() { return panel }, get sync() { return sync } }
}

function start(context) {
  output = vscode.window.createOutputChannel("BDCoder")
  client = new BDCoderClient({
    connectClient, findBridges, findEngine: () => findEngine({ setting: config().get("engine.path") || "", env: config().get("home") ? { ...process.env, BDCODER_HOME: home(), VIBE_HOME: home() } : process.env }),
    startEngine: (spec, opts) => startEngine(spec, { ...opts, onLog: (t) => log(t) }),
    folders, home,
    hello: () => ({ editor: "vscode", name: "VS Code", version: vscode.version, workspaceFolders: folders() }),
    allowStart: () => config().get("engine.autoStart", true) !== false,
  })
  client.on("peer", (p) => wire(p))
  client.on("connected", () => { setStatus(); sendSelection(vscode.window.activeTextEditor, { quiet: true }) })
  client.on("disconnected", () => setStatus())
  sync = new SettingsSync({ vscode, client, memento: context.globalState, log })
  // Files the agent reads or changes open beside the chat (setting bdcoder.chat.showAgentFiles).
  const follower = new FileFollower({ vscode, sessionId: () => panel && panel.sessionId, folder: () => panel && panel.folder() })
  client.on("event", (ev) => { follower.onEvent(ev).catch((e) => log("follow: " + e.message)) })
  context.subscriptions.push({ dispose: () => follower.dispose() })
  panel = new ChatPanel({
    vscode, client, extensionUri: context.extensionUri, folders, log, sync, openApp,
    extensionVersion: (context.extension && context.extension.packageJSON && context.extension.packageJSON.version) || "",
    connect: (o) => connect(o), sendSelection: (ed) => sendSelection(ed, { quiet: true }),
  })

  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  status.command = "bdcoder.openChat"
  status.show()
  setStatus()
  context.subscriptions.push(
    status, output,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, { onDidChange: emitter.event, provideTextDocumentContent: (uri) => docs.get(uri.path) || "" }),
    vscode.commands.registerCommand("bdcoder.openInBDCoder", openInBDCoder),
    vscode.commands.registerCommand("bdcoder.sendSelection", async () => {
      if (!peerNow()) await connect()
      if (!sendSelection(vscode.window.activeTextEditor)) vscode.window.showWarningMessage(peerNow() ? "BDCoder: open a file and select some code first." : "BDCoder is not running for this folder.")
    }),
    vscode.commands.registerCommand("bdcoder.acceptChange", (uri) => answer(true, uri)),
    vscode.commands.registerCommand("bdcoder.rejectChange", (uri) => answer(false, uri)),
    vscode.commands.registerCommand("bdcoder.reconnect", async () => { client.disconnect(); await connect({ start: true }).catch((e) => vscode.window.showWarningMessage("BDCoder: " + e.message)); vscode.window.setStatusBarMessage(peerNow() ? "BDCoder: connected" : "BDCoder: not found", 3000) }),
    vscode.commands.registerCommand("bdcoder.newChat", async () => { panel.reveal(); await panel.newChat() }),
    vscode.commands.registerCommand("bdcoder.openChat", () => panel.reveal()),
    vscode.commands.registerCommand("bdcoder.exportChat", () => panel.exportChat().catch((e) => vscode.window.showWarningMessage("BDCoder: " + e.message))),
    vscode.commands.registerCommand("bdcoder.importChats", () => panel.importChats().catch((e) => vscode.window.showWarningMessage("BDCoder: " + e.message))),
    vscode.commands.registerCommand("bdcoder.askAboutSelection", askAboutSelection),
    vscode.commands.registerCommand("bdcoder.explainFile", explainFile),
    vscode.commands.registerCommand("bdcoder.fixDiagnostics", fixDiagnostics),
    vscode.commands.registerCommand("bdcoder.switchModel", pickModel),
    vscode.commands.registerCommand("bdcoder.switchMode", pickMode),
    vscode.commands.registerCommand("bdcoder.manageKeys", manageKeys),
    vscode.commands.registerCommand("bdcoder.openSettings", (page) => panel.openSettingsEditor(typeof page === "string" ? page : undefined)),
    vscode.commands.registerCommand("bdcoder.openVsCodeSettings", () => vscode.commands.executeCommand("workbench.action.openSettings", "@ext:jhfarhanyt20-coder.bdcoder-tether")),
    vscode.commands.registerCommand("bdcoder.manageMcp", () => panel.openSettingsEditor("mcp")),
    vscode.commands.registerCommand("bdcoder.openMemory", () => panel.openSettingsEditor("memory")),
    vscode.commands.registerCommand("bdcoder.manageSkills", () => panel.openSettingsEditor("skills")),
    vscode.window.onDidChangeTextEditorSelection(onSelection),
    vscode.window.onDidChangeActiveTextEditor((ed) => sendSelection(ed, { quiet: true })),
    vscode.languages.onDidChangeDiagnostics(onDiagnostics),
    vscode.workspace.onDidChangeConfiguration((e) => {
      sync.onDidChange(e).catch(() => {})
      if (e.affectsConfiguration("bdcoder")) panel.post("composer", { composer: panel.composerView() })
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (peerNow()) client.disconnect(); connect() }),
    { dispose: () => deactivate() },
  )
  // A BDCoder that starts later writes a lock file: connect as soon as it appears.
  try {
    const dir = path.join(home(), "ide")
    fs.mkdirSync(dir, { recursive: true })
    watcher = fs.watch(dir, () => { if (!peerNow()) scheduleConnect(300) })
  } catch {}
  connect().catch(() => scheduleConnect())
  // For other extensions and dev checks: the connection and the chat view.
  return { client, panel, sync }
}

function deactivate() {
  disposed = true
  clearTimeout(retry); retry = null
  try { watcher && watcher.close() } catch {}
  for (const [, d] of diffs) d.resolve({ accepted: false, reason: "editor closed" })
  if (client) { try { client.dispose() } catch {} }
  client = panel = sync = null
}

module.exports = { activate, deactivate }
