"use strict"
// BDCoder Tether for VS Code: connects this window to a running BDCoder (app or
// `vibe chat`) through its local bridge. Only the `vscode` API and Node's own
// modules; protocol in ide/PROTOCOL.md.
const vscode = require("vscode")
const fs = require("fs")
const path = require("path")
const { connectClient } = require("./lib/peer")
const { homeDir, findBridges } = require("./lib/locks")

const SCHEME = "bdcoder-tether"
let peer = null
let bridge = null
let status = null
let retry = null
let watcher = null
let disposed = false
const docs = new Map() // uri path -> text (virtual before/after documents)
const diffs = new Map() // diffId -> { resolve, right, left, file }
let current = null // diffId shown most recently
const emitter = new vscode.EventEmitter()

function folders() { return (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath) }
function home() { return homeDir(vscode.workspace.getConfiguration("bdcoder").get("home") || "") }

function setStatus() {
  if (!status) return
  if (peer) {
    status.text = "$(plug) BDCoder"
    status.tooltip = `Connected to ${bridge && bridge.app || "BDCoder"} (port ${bridge && bridge.port}). Type @selection in BDCoder to use your selection.`
  } else {
    status.text = "$(debug-disconnect) BDCoder"
    status.tooltip = "BDCoder is not running for this folder. Start the BDCoder app or `vibe chat`; this connects by itself."
  }
}

function scheduleConnect(ms = 4000) {
  if (disposed || peer || retry) return
  retry = setTimeout(() => { retry = null; connect().catch(() => scheduleConnect()) }, ms)
}

async function connect() {
  if (peer || disposed) return
  const list = findBridges(home(), folders())
  for (const lock of list) {
    try {
      const p = await connectClient({ port: lock.port, token: lock.token })
      peer = p; bridge = lock
      wire(p)
      await p.request("hello", { editor: "vscode", name: "VS Code", version: vscode.version, workspaceFolders: folders() }, { timeoutMs: 5000 })
      setStatus()
      sendSelection(vscode.window.activeTextEditor, { quiet: true })
      return
    } catch {
      if (peer) { try { peer.close() } catch {} ; peer = null; bridge = null }
    }
  }
  setStatus()
  scheduleConnect()
}

function wire(p) {
  p.on("close", () => {
    if (peer === p) { peer = null; bridge = null }
    for (const [id, d] of diffs) { d.resolve({ accepted: false, reason: "disconnected" }); closeDiffTab(id) }
    setStatus()
    scheduleConnect(1500)
  })
  p.handle("openDiff", (params) => openDiff(params))
  p.handle("closeDiff", (params) => { const d = diffs.get(params.diffId); if (d) { d.resolve({ accepted: false, reason: "answered in BDCoder" }); closeDiffTab(params.diffId) } })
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
  if (!peer || !editor || editor.document.uri.scheme !== "file") return false
  peer.request("selection", selectionParams(editor), { timeoutMs: 5000 }).catch(() => {})
  if (!quiet) vscode.window.setStatusBarMessage("BDCoder: selection sent. Type @selection in BDCoder.", 4000)
  return true
}
let selTimer = null
function onSelection(e) {
  if (!vscode.workspace.getConfiguration("bdcoder").get("shareSelection", true)) return
  clearTimeout(selTimer)
  selTimer = setTimeout(() => sendSelection(e.textEditor, { quiet: true }), 300)
}
let diagTimer = null
const diagQueue = new Set()
function onDiagnostics(e) {
  if (!peer) return
  for (const uri of e.uris) if (uri.scheme === "file") diagQueue.add(uri.toString())
  clearTimeout(diagTimer)
  diagTimer = setTimeout(() => {
    const names = ["error", "warning", "info", "hint"]
    for (const s of diagQueue) {
      const uri = vscode.Uri.parse(s)
      const list = vscode.languages.getDiagnostics(uri).slice(0, 200).map((d) => ({
        range: { start: { line: d.range.start.line, character: d.range.start.character }, end: { line: d.range.end.line, character: d.range.end.character } },
        severity: names[d.severity] || "error", message: d.message, source: d.source,
      }))
      if (peer) peer.notify("diagnostics", { file: uri.fsPath, diagnostics: list })
    }
    diagQueue.clear()
  }, 800)
}

async function openInBDCoder(uri) {
  if (!peer) { await connect(); if (!peer) return vscode.window.showWarningMessage("BDCoder is not running for this folder. Start the BDCoder app or `vibe chat` first.") }
  const editor = vscode.window.activeTextEditor
  const file = uri && uri.fsPath ? uri.fsPath : editor && editor.document.uri.fsPath
  if (!file) return
  const line = editor && editor.document.uri.fsPath === file ? editor.selection.active.line + 1 : undefined
  if (editor && editor.document.uri.fsPath === file) sendSelection(editor, { quiet: true })
  await peer.request("openFile", { file, line }, { timeoutMs: 5000 }).catch(() => {})
  vscode.window.setStatusBarMessage(`BDCoder: mention it as @${vscode.workspace.asRelativePath(file)}${line ? ":" + line : ""}`, 6000)
}

function activate(context) {
  disposed = false
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  status.command = "bdcoder.reconnect"
  status.show()
  setStatus()
  context.subscriptions.push(
    status,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, { onDidChange: emitter.event, provideTextDocumentContent: (uri) => docs.get(uri.path) || "" }),
    vscode.commands.registerCommand("bdcoder.openInBDCoder", openInBDCoder),
    vscode.commands.registerCommand("bdcoder.sendSelection", async () => {
      if (!peer) await connect()
      if (!sendSelection(vscode.window.activeTextEditor)) vscode.window.showWarningMessage(peer ? "BDCoder: open a file and select some code first." : "BDCoder is not running for this folder.")
    }),
    vscode.commands.registerCommand("bdcoder.acceptChange", (uri) => answer(true, uri)),
    vscode.commands.registerCommand("bdcoder.rejectChange", (uri) => answer(false, uri)),
    vscode.commands.registerCommand("bdcoder.reconnect", async () => { if (peer) { peer.close(); peer = null } ; await connect(); vscode.window.setStatusBarMessage(peer ? "BDCoder: connected" : "BDCoder: not found", 3000) }),
    vscode.window.onDidChangeTextEditorSelection(onSelection),
    vscode.window.onDidChangeActiveTextEditor((ed) => sendSelection(ed, { quiet: true })),
    vscode.languages.onDidChangeDiagnostics(onDiagnostics),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (peer) peer.close(); else connect() }),
    { dispose: () => deactivate() },
  )
  // A BDCoder that starts later writes a lock file: connect as soon as it appears.
  try {
    const dir = path.join(home(), "ide")
    fs.mkdirSync(dir, { recursive: true })
    watcher = fs.watch(dir, () => { if (!peer) scheduleConnect(300) })
  } catch {}
  connect().catch(() => scheduleConnect())
}

function deactivate() {
  disposed = true
  clearTimeout(retry); retry = null
  try { watcher && watcher.close() } catch {}
  for (const [, d] of diffs) d.resolve({ accepted: false, reason: "editor closed" })
  if (peer) { try { peer.close(1001, "VS Code closed") } catch {} ; peer = null }
}

module.exports = { activate, deactivate }
