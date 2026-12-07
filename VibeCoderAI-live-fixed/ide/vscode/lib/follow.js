"use strict"
// Follow the agent's files: when BDCoder reads a file it is shown briefly in a
// side editor with the read lines marked; when it edits or writes one, the file
// opens beside the chat and the lines that changed light up, then fade. Always
// a preview tab, always without taking focus from what the user is typing.
// Setting bdcoder.chat.showAgentFiles: "off" | "readsAndEdits" | "edits" (default).
const fs = require("fs")
const path = require("path")

const READ_TOOLS = new Set(["read"])
const EDIT_TOOLS = new Set(["edit", "write", "multiedit"])
const FADE_MS = 4000

/** The file a tool works on, from its arguments. */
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

class FileFollower {
  /** deps: { vscode, sessionId(): string|null, folder(): string|undefined, readFile?(file) } */
  constructor(deps) {
    this.d = deps
    this.vs = deps.vscode
    this.before = new Map() // tool call id -> { file, text }
    this.column = null // the side column we opened, reused so tabs do not pile up
    this.timers = new Set()
    const color = (id, fallback) => (this.vs.ThemeColor ? new this.vs.ThemeColor(id) : fallback)
    this.editDeco = this.vs.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("diffEditor.insertedLineBackground", "rgba(80,160,80,.18)"),
      overviewRulerColor: color("editorOverviewRuler.addedForeground", "rgba(80,160,80,.6)"),
      overviewRulerLane: this.vs.OverviewRulerLane ? this.vs.OverviewRulerLane.Left : undefined,
    })
    this.readDeco = this.vs.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("editor.findRangeHighlightBackground", "rgba(120,120,200,.12)"),
    })
  }
  mode() {
    const v = this.vs.workspace.getConfiguration("bdcoder").get("chat.showAgentFiles", "edits")
    return ["off", "readsAndEdits", "edits"].includes(v) ? v : "edits"
  }
  resolve(file) {
    if (!file) return ""
    return path.isAbsolute(file) ? file : path.resolve(this.d.folder() || process.cwd(), file)
  }
  read(file) {
    try { return this.d.readFile ? this.d.readFile(file) : fs.readFileSync(file, "utf8") } catch { return null }
  }

  /** One engine event (agent.event). Returns a promise for tests. */
  async onEvent(ev) {
    if (!ev || (this.d.sessionId && ev.sessionId !== this.d.sessionId())) return
    const mode = this.mode()
    if (mode === "off") return
    if (ev.type === "tool.start" && EDIT_TOOLS.has(ev.name)) {
      const file = this.resolve(fileOf(ev.args))
      if (file) this.before.set(ev.id, { file, text: this.read(file) })
      return
    }
    if (ev.type === "tool.start" && READ_TOOLS.has(ev.name) && mode === "readsAndEdits") {
      const file = this.resolve(fileOf(ev.args))
      if (!file || this.read(file) === null) return
      const from = Math.max(0, (Number(ev.args && ev.args.offset) || 1) - 1)
      const count = Number(ev.args && ev.args.limit) || 0
      return this.show(file, this.readDeco, from, count ? from + count - 1 : from + 40)
    }
    if (ev.type === "tool.end" && EDIT_TOOLS.has(ev.name)) {
      const was = this.before.get(ev.id)
      this.before.delete(ev.id)
      if (!was || ev.isError) return
      const now = this.read(was.file)
      if (now === null) return
      const ch = changedLines(was.text || "", now)
      if (!ch) return
      return this.show(was.file, this.editDeco, ch.start, ch.end)
    }
  }

  /** Open beside the chat as a preview, keep focus where it is, mark lines, fade the mark. */
  async show(file, deco, start, end) {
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
    try { this.editDeco.dispose(); this.readDeco.dispose() } catch {}
  }
}

module.exports = { FileFollower, changedLines, fileOf, FADE_MS }
