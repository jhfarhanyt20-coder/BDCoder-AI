"use strict"
// Tether context: turns `@selection`, `@diagnostics` and `@file:line` /
// `@file:start-end` in a prompt into context parts for the model. The parts
// are agentOnly (the chat bubble keeps the user's words). `@file:line` works
// with or without an editor; `@selection` / `@diagnostics` need one attached.
const fs = require("fs")
const path = require("path")
const { isInside } = require("../tools/fsutil")
const { isSecretFile } = require("../harness/guard")

const LINE_REF = /(^|\s)@(?:"([^"]+)"|([^\s"']+?)):(\d+)(?:-(\d+))?(?=$|[\s,.;:!?)\]])/g
const MAX_LINES = 400
const CONTEXT = 5

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

function hasMention(text) {
  const t = String(text || "")
  return /(^|\s)@(selection|diagnostics)\b/.test(t) || new RegExp(LINE_REF.source).test(t)
}

function lineRef(dir, rel, a, b) {
  const file = path.resolve(dir, rel)
  if (!isInside(path.resolve(dir), file) || isSecretFile(file)) return { error: `${rel}: outside the workspace or a secret file` }
  let body
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return { error: `${rel}: not a file` }
    if (st.size > 5 * 1024 * 1024) return { error: `${rel}: larger than 5 MB` }
    body = fs.readFileSync(file, "utf8")
  } catch { return { error: `${rel}: not found` } }
  const lines = body.split(/\r?\n/)
  const start = Math.max(1, Math.min(a, lines.length))
  const end = b ? Math.max(start, Math.min(b, lines.length)) : start
  // One line gets a few lines around it; a range is shown as asked.
  const from = b ? start : Math.max(1, start - CONTEXT)
  const to = Math.min(b ? end : end + CONTEXT, from + MAX_LINES - 1)
  const rows = []
  for (let i = from; i <= to; i++) rows.push(`${String(i).padStart(5)}${i >= start && i <= end ? ">" : " "} ${lines[i - 1]}`)
  return { file, start, end, text: `<file-lines path="${esc(rel)}" lines="${start}${end !== start ? "-" + end : ""}">\n${rows.join("\n")}\n</file-lines>` }
}

/**
 * @param {string} text the prompt
 * @param {{dir:string, tether?:object}} opts tether: a TetherServer (or null)
 * @returns {{parts:Array<{type:"text",text:string,agentOnly:true,tether:true}>, used:string[]}}
 */
function expandMentions(text, { dir, tether } = {}) {
  const t = String(text || "")
  const parts = [], used = []
  const add = (body, kind) => { parts.push({ type: "text", text: body, agentOnly: true, tether: kind }); used.push(kind) }
  if (/(^|\s)@selection\b/.test(t)) {
    const sel = tether && typeof tether.selection === "function" ? tether.selection(dir) : null
    if (sel && sel.text) {
      const r = sel.range
      const lines = r ? `${r.start.line + 1}-${r.end.line + 1}` : ""
      const rel = path.relative(dir, sel.file) || sel.file
      add(`The user's current selection in ${sel.editor || "the editor"} (@selection):\n<editor-selection path="${esc(rel)}"${lines ? ` lines="${lines}"` : ""}${sel.truncated ? ' truncated="true"' : ""}>\n${sel.text}\n</editor-selection>`, "selection")
    } else if (sel && sel.file) {
      const r = sel.range
      add(`@selection: nothing is selected; the cursor is in ${path.relative(dir, sel.file) || sel.file}${r ? ` at line ${r.start.line + 1}` : ""}.`, "selection")
    } else add("@selection: no editor is connected through Tether, so there is no selection to show. Ask the user to select the code or name the file.", "selection")
  }
  if (/(^|\s)@diagnostics\b/.test(t)) {
    const all = tether && typeof tether.diagnosticsFor === "function" ? tether.diagnosticsFor(dir) : {}
    const rows = []
    for (const [file, list] of Object.entries(all)) {
      for (const d of list) rows.push(`${path.relative(dir, file) || file}:${d.range ? d.range.start.line + 1 : "?"} ${d.severity}: ${d.message}${d.source ? ` (${d.source})` : ""}`)
      if (rows.length > 300) break
    }
    add(rows.length ? `Editor diagnostics (@diagnostics):\n${rows.join("\n")}` : "@diagnostics: the editor reports no problems (or no editor is connected).", "diagnostics")
  }
  const seen = new Set()
  const re = new RegExp(LINE_REF.source, "g")
  let m, refs = 0
  while ((m = re.exec(t)) && refs < 16) {
    const rel = m[2] || m[3]
    const a = Number(m[4]), b = m[5] ? Number(m[5]) : 0
    const key = `${rel}:${a}-${b}`
    if (seen.has(key) || !a) continue
    seen.add(key); refs++
    const r = lineRef(dir, rel, a, b)
    add(r.error ? `@${rel}:${a}${b ? "-" + b : ""}: ${r.error}` : r.text, "lines")
  }
  return { parts, used }
}

module.exports = { expandMentions, hasMention, lineRef, LINE_REF }
