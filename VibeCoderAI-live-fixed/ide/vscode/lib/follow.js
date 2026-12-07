"use strict"
// Follow the agent's files. When BDCoder creates or edits a file, an editor
// slides open on the right (ViewColumn.Beside, focus stays where you type) and
// shows the change being written: a new file fills in line by line, an edit
// shows the old text turning into the new one with the changed lines lit.
// When the agent is done with the file the editor closes again by itself
// (or stays, per setting). Reads can be shown too (briefly, read lines marked).
//
// The live view is a read-only document (scheme bdcoder-live) holding the text
// as it is being written; BDCoder itself writes the real file (after an
// approval when one is needed), so nothing here touches the disk.
//   bdcoder.chat.showAgentFiles   "edits" (default) | "readsAndEdits" | "off"
//   bdcoder.chat.agentFilesAfter  "close" (default) | "keep"
const fs = require("fs")
const path = require("path")

const LIVE_SCHEME = "bdcoder-live"
const READ_TOOLS = new Set(["read"])
const EDIT_TOOLS = new Set(["edit", "write", "multiedit"])
const FADE_MS = 4000
const CLOSE_AFTER_MS = 2500
const TYPE_MS = 1400 // how long the "being written" animation takes at most

function fileOf(args) {
  const a = args && typeof args === "object" ? args : {}
  const v = a.path || a.filePath || a.file_path || a.file || ""
  return typeof v === "string" ? v : ""
}

/** The lines of `after` (0-based, inclusive) that differ from `before`; null when nothing changed. */
function changedLines(before, after) {
  const a = String(before == null ? "" : before).replace(/\r\n/g, "\n").split("\n")
  const b = String(after == null ? "" : after).replace(/\r\n/g, "\n").split("\n")
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  if (start === a.length && start === b.length) return null
  let endA = a.length - 1, endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB-- }
  if (endB < start) return { start: Math.max(0, Math.min(start, b.length - 1)), end: Math.max(0, Math.min(start, b.length - 1)), removedOnly: true }
  return { start, end: endB, removedOnly: false }
}

/** The text a tool will produce, worked out from its arguments (like core/tools/files.js). */
function predict(name, args, before) {
  const a = args && typeof args === "object" ? args : {}
  const src = before == null ? "" : String(before)
  const one = (text, oldS, newS, all) => {
    if (typeof oldS !== "string" || typeof newS !== "string" || !oldS) return text
    if (all) return text.split(oldS).join(newS)
    const i = text.indexOf(oldS)
    return i < 0 ? text : text.slice(0, i) + newS + text.slice(i + oldS.length)
  }
  if (name === "write") return typeof a.content === "string" ? a.content : null
  if (name === "edit") return one(src, a.oldString, a.newString, a.replaceAll === true)
  if (name === "multiedit") return (Array.isArray(a.edits) ? a.edits : []).reduce((t, e) => one(t, e && e.oldString, e && e.newString, e && e.replaceAll === true), src)
  return null
}

/** Frames of the "being written" animation: the changed part grows from nothing to the full new text. */
function frames(before, after, count = 12) {
  const b = String(before == null ? "" : before), a = String(after == null ? "" : after)
  let p = 0
  while (p < b.length && p < a.length && b[p] === a[p]) p++
  let s = 0
  while (s < b.length - p && s < a.length - p && b[b.length - 1 - s] === a[a.length - 1 - s]) s++
  const head = a.slice(0, p), tail = a.slice(a.length - s), mid = a.slice(p, a.length - s)
  if (!mid.length) return [a]
  const n = Math.max(1, Math.min(count, mid.length))
  const out = []
  for (let i = 1; i <= n; i++) out.push(head + mid.slice(0, Math.ceil((mid.length * i) / n)) + tail)
  return out
}

class FileFollower {
  /** deps: { vscode, sessionId(): string|null, folder(): string|undefined, readFile?(file), sleep?(ms) } */
  constructor(deps) {
    this.d = deps
    this.vs = deps.vscode
    this.sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.live = new Map() // live uri path -> text
    this.byCall = new Map() // tool call id -> { file, before, uri, editor, done }
    this.column = null
    this.timers = new Set()
    const vs = this.vs
    this.changes = new vs.EventEmitter()
    this.provider = vs.workspace.registerTextDocumentContentProvider(LIVE_SCHEME, { onDidChange: this.changes.event, provideTextDocumentContent: (uri) => this.live.get(uri.path) || "" })
    const color = (id, fallback) => (vs.ThemeColor ? new vs.ThemeColor(id) : fallback)
    this.editDeco = vs.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("diffEditor.insertedLineBackground", "rgba(80,160,80,.18)"),
      overviewRulerColor: color("editorOverviewRuler.addedForeground", "rgba(80,160,80,.6)"),
      overviewRulerLane: vs.OverviewRulerLane ? vs.OverviewRulerLane.Left : undefined,
    })
    this.readDeco = vs.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: color("editor.findRangeHighlightBackground", "rgba(120,120,200,.12)") })
  }
  cfg() { return this.vs.workspace.getConfiguration("bdcoder") }
  mode() { const v = this.cfg().get("chat.showAgentFiles", "edits"); return ["off", "readsAndEdits", "edits"].includes(v) ? v : "edits" }
  after() { return this.cfg().get("chat.agentFilesAfter", "close") === "keep" ? "keep" : "close" }
  resolve(file) { return file ? (path.isAbsolute(file) ? file : path.resolve(this.d.folder() || process.cwd(), file)) : "" }
  read(file) { try { return this.d.readFile ? this.d.readFile(file) : fs.readFileSync(file, "utf8") } catch { return null } }
  liveUri(file, id) {
    // The file name (and so the language colours) of the real file; the id keeps two edits apart.
    return this.vs.Uri.from({ scheme: LIVE_SCHEME, path: `/${encodeURIComponent(String(id || "x"))}/${path.basename(file)}`, query: file })
  }
  setLive(uri, text) { this.live.set(uri.path, text); this.changes.fire(uri) }

  async onEvent(ev) {
    if (!ev || (this.d.sessionId && ev.sessionId !== this.d.sessionId())) return
    const mode = this.mode()
    if (mode === "off") return
    if (ev.type === "tool.start" && EDIT_TOOLS.has(ev.name)) return this.startEdit(ev)
    if (ev.type === "tool.end" && EDIT_TOOLS.has(ev.name)) return this.endEdit(ev)
    if (ev.type === "tool.start" && READ_TOOLS.has(ev.name) && mode === "readsAndEdits") {
      const file = this.resolve(fileOf(ev.args))
      if (!file || this.read(file) === null) return
      const from = Math.max(0, (Number(ev.args && ev.args.offset) || 1) - 1)
      const count = Number(ev.args && ev.args.limit) || 0
      return this.showReal(file, this.readDeco, from, count ? from + count - 1 : from + 40)
    }
  }

  /** Open the live editor on the right and write the new text into it, a bit at a time. */
  async startEdit(ev) {
    const file = this.resolve(fileOf(ev.args))
    if (!file) return
    const before = this.read(file)
    const target = predict(ev.name, ev.args, before)
    const entry = { file, before, uri: this.liveUri(file, ev.id), editor: null, done: false }
    this.byCall.set(ev.id, entry)
    if (target === null) return { file, live: false }
    this.setLive(entry.uri, before || "")
    entry.editor = await this.open(entry.uri)
    const steps = frames(before || "", target)
    const pause = Math.max(16, Math.floor(TYPE_MS / steps.length))
    for (const text of steps) {
      if (entry.done) break
      this.setLive(entry.uri, text)
      this.mark(entry, before || "", text, false)
      await this.sleep(pause)
    }
    return { file, live: true, frames: steps.length }
  }

  /** The tool finished: show the file as written, then close the live editor (or keep it). */
  async endEdit(ev) {
    const entry = this.byCall.get(ev.id)
    if (!entry) return
    this.byCall.delete(ev.id)
    entry.done = true
    const now = this.read(entry.file)
    if (!ev.isError && now !== null) {
      this.setLive(entry.uri, now)
      if (!entry.editor) entry.editor = await this.open(entry.uri)
      this.mark(entry, entry.before || "", now, true)
    }
    if (this.after() === "close" || ev.isError) {
      const t = setTimeout(() => { this.timers.delete(t); this.close(entry.uri) }, ev.isError ? 600 : CLOSE_AFTER_MS)
      this.timers.add(t)
    }
    return { file: entry.file, closed: this.after() === "close" || !!ev.isError }
  }

  mark(entry, before, text, fade) {
    const ed = entry.editor
    if (!ed) return
    const ch = changedLines(before, text)
    const vs = this.vs
    const ranges = ch ? [new vs.Range(new vs.Position(ch.start, 0), new vs.Position(ch.end, 0))] : []
    try {
      ed.setDecorations(this.editDeco, ranges)
      if (ranges.length) ed.revealRange(ranges[0], vs.TextEditorRevealType ? vs.TextEditorRevealType.InCenterIfOutsideViewport : 2)
    } catch {}
    if (fade && ranges.length) {
      const t = setTimeout(() => { this.timers.delete(t); try { ed.setDecorations(this.editDeco, []) } catch {} }, FADE_MS)
      this.timers.add(t)
    }
  }

  async open(uri) {
    const vs = this.vs
    const doc = await vs.workspace.openTextDocument(uri)
    const column = this.column || (vs.ViewColumn ? vs.ViewColumn.Beside : 2)
    const editor = await vs.window.showTextDocument(doc, { viewColumn: column, preview: true, preserveFocus: true })
    if (editor && editor.viewColumn) this.column = editor.viewColumn
    return editor
  }

  close(uri) {
    this.live.delete(uri.path)
    const tg = this.vs.window.tabGroups
    if (!tg) return
    for (const group of tg.all) for (const tab of group.tabs) {
      const input = tab.input
      if (input && input.uri && input.uri.toString() === uri.toString()) tg.close(tab, true).then(undefined, () => {})
    }
    if (!this.live.size) this.column = null
  }

  /** A read: the real file, beside, as a preview, with the read lines marked. */
  async showReal(file, deco, start, end) {
    const vs = this.vs
    const doc = await vs.workspace.openTextDocument(vs.Uri.file(file))
    const last = Math.max(0, (doc.lineCount || 1) - 1)
    const a = Math.min(start, last), b = Math.min(Math.max(end, start), last)
    const column = this.column || (vs.ViewColumn ? vs.ViewColumn.Beside : 2)
    const editor = await vs.window.showTextDocument(doc, { viewColumn: column, preview: true, preserveFocus: true })
    if (editor && editor.viewColumn) this.column = editor.viewColumn
    const range = new vs.Range(new vs.Position(a, 0), new vs.Position(b, 0))
    editor.revealRange(range, vs.TextEditorRevealType ? vs.TextEditorRevealType.InCenterIfOutsideViewport : 2)
    editor.setDecorations(deco, [range])
    const t = setTimeout(() => { this.timers.delete(t); try { editor.setDecorations(deco, []) } catch {} }, FADE_MS)
    this.timers.add(t)
    return { file, start: a, end: b }
  }

  dispose() {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    try { this.editDeco.dispose(); this.readDeco.dispose(); this.provider.dispose() } catch {}
  }
}

module.exports = { FileFollower, changedLines, fileOf, predict, frames, LIVE_SCHEME, FADE_MS, CLOSE_AFTER_MS }
