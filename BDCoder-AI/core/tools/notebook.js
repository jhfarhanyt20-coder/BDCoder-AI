"use strict"
/**
 * Cell - Jupyter notebook (.ipynb) tools.
 *
 *   notebook_read  cells with index, id, type and source; outputs summarized
 *                  (images replaced by a note) so a notebook costs little context.
 *   notebook_edit  replace / insert / delete one cell by index or id. The file
 *                  stays valid nbformat JSON; notebook and cell metadata are kept.
 *                  Same permission path, read guard and undo snapshot as `edit`.
 *   notebook_run   run one cell (with the code cells above it, for their state)
 *                  or all cells on a local Jupyter kernel through
 *                  `jupyter nbconvert --execute`; outputs are written back.
 *
 * No new dependencies: Jupyter is used only when the user has it installed.
 */
const fs = require("fs")
const os = require("os")
const path = require("path")
const crypto = require("crypto")
const { spawn } = require("child_process")
const { resolvePath } = require("./fsutil")
const { fileGuard } = require("./editkit")
const snapshots = require("../store/snapshots")

const CELL_TYPES = ["code", "markdown", "raw"]
const OUTPUT_CHARS = 1500
const OUTPUT_LINES = 30
const DEFAULT_RUN_TIMEOUT_MS = 10 * 60 * 1000

/* ---------- load / save ---------- */
const srcText = (s) => (Array.isArray(s) ? s.join("") : String(s == null ? "" : s))
/** nbformat stores multi-line text as a list of lines that keep their "\n". */
const toLines = (text) => {
  const s = String(text == null ? "" : text)
  if (!s) return []
  return s.match(/[^\n]*\n|[^\n]+$/g) || []
}

function loadNotebook(abs) {
  if (!/\.ipynb$/i.test(abs)) throw new Error(`${abs} is not a notebook (.ipynb). Use read/edit for other files.`)
  let raw
  try {
    raw = fs.readFileSync(abs, "utf8")
  } catch (e) {
    if (e.code === "ENOENT") throw new Error(`Notebook not found: ${abs}. Nothing was read or changed.`)
    throw e
  }
  let nb
  try {
    nb = JSON.parse(raw.replace(/^﻿/, ""))
  } catch (e) {
    throw new Error(`${abs} is not valid notebook JSON (${e.message}). Nothing was changed.`)
  }
  if (!nb || typeof nb !== "object" || !Array.isArray(nb.cells)) {
    if (nb && Array.isArray(nb.worksheets)) throw new Error(`${abs} uses the old nbformat 3. Open and save it once in Jupyter to upgrade it to nbformat 4.`)
    throw new Error(`${abs} has no "cells" list, so it is not an nbformat 4 notebook. Nothing was changed.`)
  }
  const indentMatch = /^\{\r?\n([ \t]+)"/.exec(raw)
  return { nb, raw, indent: indentMatch ? indentMatch[1] : 1, eol: /\r\n/.test(raw) ? "\r\n" : "\n" }
}

function serialize(doc) {
  let out = JSON.stringify(doc.nb, null, doc.indent) + "\n"
  if (doc.eol === "\r\n") out = out.replace(/\n/g, "\r\n")
  return out
}

/** nbformat >= 4.5 requires a cell id. */
const needsIds = (nb) => (nb.nbformat || 4) > 4 || ((nb.nbformat || 4) === 4 && (nb.nbformat_minor || 0) >= 5)
function newId(nb) {
  const used = new Set(nb.cells.map((c) => c.id))
  let id
  do id = crypto.randomBytes(4).toString("hex")
  while (used.has(id))
  return id
}

function makeCell(nb, type, source, metadata) {
  const cell = { cell_type: type }
  if (needsIds(nb)) cell.id = newId(nb)
  cell.metadata = metadata && typeof metadata === "object" ? metadata : {}
  cell.source = toLines(source)
  if (type === "code") {
    cell.execution_count = null
    cell.outputs = []
  }
  return cell
}

/** Change a cell's type in place, adding/removing the fields nbformat requires. */
function setType(cell, type) {
  if (cell.cell_type === type) return
  cell.cell_type = type
  if (type === "code") {
    if (!("execution_count" in cell)) cell.execution_count = null
    if (!Array.isArray(cell.outputs)) cell.outputs = []
  } else {
    delete cell.execution_count
    delete cell.outputs
    if (type !== "markdown") delete cell.attachments
  }
}

/** index (number) or id (string) -> cell index; throws a clear message. */
function findCell(nb, a, { allowEnd = false } = {}) {
  const n = nb.cells.length
  if (a.cell_id != null && a.cell_id !== "") {
    const i = nb.cells.findIndex((c) => c.id === String(a.cell_id))
    if (i < 0) throw new Error(`No cell with id "${a.cell_id}". Call notebook_read to see the ids. Nothing was changed.`)
    return i
  }
  if (a.index == null || a.index === "") return null
  const i = Number(a.index)
  const max = allowEnd ? n : n - 1
  if (!Number.isInteger(i) || i < 0 || i > max) throw new Error(`Cell index ${a.index} is out of range (0-${max}; the notebook has ${n} cells). Nothing was changed.`)
  return i
}

/* ---------- output summary ---------- */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
function clipOut(text) {
  let s = String(text == null ? "" : text).replace(ANSI, "").replace(/\s+$/, "")
  const lines = s.split(/\r?\n/)
  let note = ""
  if (lines.length > OUTPUT_LINES) {
    s = lines.slice(0, OUTPUT_LINES).join("\n")
    note = ` … (${lines.length - OUTPUT_LINES} more lines)`
  }
  if (s.length > OUTPUT_CHARS) {
    note = ` … (${s.length - OUTPUT_CHARS} more chars)`
    s = s.slice(0, OUTPUT_CHARS)
  }
  return s + note
}

function summarizeOutput(o) {
  if (!o || typeof o !== "object") return ""
  if (o.output_type === "stream") return `[${o.name || "stdout"}] ${clipOut(srcText(o.text))}`
  if (o.output_type === "error") {
    const tb = Array.isArray(o.traceback) ? o.traceback.map((l) => String(l).replace(ANSI, "")) : []
    const where = tb.length > 1 ? `\n${clipOut(tb.slice(-3).join("\n"))}` : ""
    return `[error] ${o.ename || "Error"}: ${o.evalue || ""}${where}`
  }
  const data = o.data || {}
  const parts = []
  const images = Object.keys(data).filter((k) => /^image\//.test(k))
  for (const k of images) parts.push(`[${k} image output omitted]`)
  if (data["text/plain"] != null) parts.push(clipOut(srcText(data["text/plain"])))
  else if (data["text/markdown"] != null) parts.push(clipOut(srcText(data["text/markdown"])))
  else if (data["text/html"] != null && !images.length) parts.push("[HTML output omitted]")
  else if (!images.length && Object.keys(data).length) parts.push(`[${Object.keys(data).join(", ")} output omitted]`)
  const label = o.output_type === "execute_result" ? "[result]" : "[display]"
  return parts.length ? `${label} ${parts.join("\n")}` : ""
}

function describeCell(cell, i, { outputs = "summary" } = {}) {
  const head = [`[${i}] ${cell.cell_type}`]
  if (cell.id) head.push(`id=${cell.id}`)
  if (cell.cell_type === "code" && cell.execution_count != null) head.push(`exec=${cell.execution_count}`)
  const lines = [head.join(" "), srcText(cell.source) || "(empty)"]
  if (cell.cell_type === "code" && Array.isArray(cell.outputs) && cell.outputs.length && outputs !== "none") {
    const outs = cell.outputs.map(summarizeOutput).filter(Boolean)
    if (outs.length) lines.push("--- output ---", ...outs)
  }
  if (cell.cell_type === "markdown" && cell.attachments && Object.keys(cell.attachments).length) lines.push(`[${Object.keys(cell.attachments).length} attachment(s) omitted]`)
  return lines.join("\n")
}

function header(abs, nb) {
  const ks = (nb.metadata && nb.metadata.kernelspec) || {}
  const lang = (nb.metadata && nb.metadata.language_info && nb.metadata.language_info.name) || ks.language || ""
  const kernel = ks.name || ks.display_name || ""
  return `Notebook ${abs} - ${nb.cells.length} cells, nbformat ${nb.nbformat || 4}.${nb.nbformat_minor || 0}${kernel ? `, kernel ${kernel}` : ""}${lang && lang !== kernel ? ` (${lang})` : ""}`
}

/* ---------- notebook_read ---------- */
const notebook_read = {
  name: "notebook_read",
  description:
    "Read a Jupyter notebook (.ipynb): every cell with its index, id, type and source. Outputs are summarized (long text clipped, images replaced by a note) to save context. " +
    "Use offset/limit for big notebooks, outputs:'none' to skip outputs. Read a notebook before notebook_edit.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the .ipynb file" },
      offset: { type: "integer", description: "First cell index to show (default 0)" },
      limit: { type: "integer", description: "How many cells to show (default all)" },
      outputs: { type: "string", enum: ["summary", "none"], description: "summary (default) or none" },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: "read", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c = {}) {
    const abs = resolvePath(c.cwd, a.path)
    const { nb } = loadNotebook(abs)
    fileGuard.noteRead(c, abs)
    const from = Math.max(0, Math.floor(Number(a.offset) || 0))
    const lim = Number(a.limit) > 0 ? Math.floor(Number(a.limit)) : nb.cells.length
    const shown = nb.cells.slice(from, from + lim)
    const parts = [header(abs, nb), ""]
    shown.forEach((cell, k) => parts.push(describeCell(cell, from + k, { outputs: a.outputs }), ""))
    if (!nb.cells.length) parts.push("(no cells)")
    else if (from + shown.length < nb.cells.length || from > 0) parts.push(`(showing cells ${from}-${from + shown.length - 1} of ${nb.cells.length})`)
    return parts.join("\n").replace(/\n+$/, "")
  },
}

/* ---------- notebook_edit ---------- */
function applyNotebookEdit(nb, a) {
  const action = String(a.action || "replace").toLowerCase()
  if (!["replace", "insert", "delete"].includes(action)) throw new Error(`action must be replace, insert or delete (got "${a.action}"). Nothing was changed.`)
  const type = a.cell_type == null || a.cell_type === "" ? "" : String(a.cell_type).toLowerCase()
  if (type && !CELL_TYPES.includes(type)) throw new Error(`cell_type must be code, markdown or raw. Nothing was changed.`)
  if (action === "insert") {
    let at
    if (a.cell_id != null && a.cell_id !== "") at = findCell(nb, a) + 1 // after that cell
    else at = findCell(nb, a, { allowEnd: true })
    if (at == null) at = nb.cells.length
    const cell = makeCell(nb, type || "code", a.source, a.metadata)
    nb.cells.splice(at, 0, cell)
    return { index: at, cell, summary: `Inserted ${cell.cell_type} cell at index ${at}${cell.id ? ` (id ${cell.id})` : ""}` }
  }
  const i = findCell(nb, a)
  if (i == null) throw new Error(`Say which cell to ${action}: give index or cell_id. Nothing was changed.`)
  if (action === "delete") {
    const [gone] = nb.cells.splice(i, 1)
    return { index: i, cell: gone, summary: `Deleted ${gone.cell_type} cell ${i}${gone.id ? ` (id ${gone.id})` : ""}; ${nb.cells.length} cells left` }
  }
  if (a.source == null && !type) throw new Error("replace needs source (and/or cell_type). Nothing was changed.")
  const cell = nb.cells[i]
  if (type) setType(cell, type)
  if (a.source != null) {
    cell.source = toLines(a.source)
    // old outputs no longer match the new code
    if (cell.cell_type === "code") {
      cell.outputs = []
      cell.execution_count = null
    }
  }
  if (needsIds(nb) && !cell.id) cell.id = newId(nb)
  return { index: i, cell, summary: `Replaced cell ${i}${cell.id ? ` (id ${cell.id})` : ""} (${cell.cell_type})` }
}

const notebook_edit = {
  name: "notebook_edit",
  description:
    "Change one cell of a Jupyter notebook (.ipynb): action replace (new source and/or cell_type), insert (a new cell at index, or after cell_id; default at the end) or delete. " +
    "Pick the cell by index or cell_id from notebook_read. The file stays valid nbformat JSON and notebook/cell metadata is kept. Replacing a code cell clears its old outputs.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the .ipynb file" },
      action: { type: "string", enum: ["replace", "insert", "delete"], description: "Default replace" },
      index: { type: "integer", description: "Cell index (0-based). For insert: the position of the new cell" },
      cell_id: { type: "string", description: "Cell id instead of index. For insert: the new cell goes after it" },
      source: { type: "string", description: "The cell's full new source" },
      cell_type: { type: "string", enum: CELL_TYPES, description: "code, markdown or raw (insert default: code)" },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: "edit", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c = {}) {
    const abs = resolvePath(c.cwd, a.path)
    const doc = loadNotebook(abs)
    try {
      fileGuard.beforeModify(c, abs)
    } catch (e) {
      throw new Error(String(e.message).replace("Call the read tool on it first.", "Call notebook_read on it first.") + " Nothing was changed.")
    }
    const res = applyNotebookEdit(doc.nb, a)
    const out = serialize(doc)
    fs.writeFileSync(abs, out, "utf8")
    fileGuard.afterWrite(c, abs)
    if (c.stats) Object.assign(c.stats, { file: abs })
    return `${res.summary} in ${abs}.`
  },
}

/* ---------- notebook_run ---------- */
/** spawn -> {code, stdout, stderr}; rejects with code ENOENT when the program is missing. */
function defaultRunner(cmd, args, { signal, timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true, signal })
    } catch (e) {
      return reject(e)
    }
    let stdout = "", stderr = ""
    const cap = (s, d) => (s.length > 200000 ? s : s + d)
    child.stdout.on("data", (d) => (stdout = cap(stdout, String(d))))
    child.stderr.on("data", (d) => (stderr = cap(stderr, String(d))))
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on("error", (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}
let runner = defaultRunner

const NOT_INSTALLED =
  "Jupyter is not installed (no `jupyter` command was found), so the notebook was not run and nothing was changed. " +
  "Install it with `pip install jupyter` (or `pip install nbconvert ipykernel`), then try again. notebook_read and notebook_edit work without it."

/** Execute `input` into `outDir/outName` with nbconvert; tries `jupyter`, then `python -m jupyter`. */
async function nbconvertExecute(input, outDir, outName, { signal, timeoutMs, cwd }) {
  const secs = Math.max(30, Math.round(timeoutMs / 1000))
  const args = ["nbconvert", "--to", "notebook", "--execute", `--ExecutePreprocessor.timeout=${secs}`, "--output", outName, "--output-dir", outDir, input]
  const tries = [["jupyter", args], [process.platform === "win32" ? "python" : "python3", ["-m", "jupyter", ...args]]]
  let missing = 0
  for (const [cmd, argv] of tries) {
    let r
    try {
      r = await runner(cmd, argv, { signal, timeoutMs, cwd })
    } catch (e) {
      if (e && e.code === "ENOENT") {
        missing++
        continue
      }
      throw e
    }
    // `python -m jupyter` with no jupyter installed: "No module named jupyter"
    if (r.code !== 0 && /No module named jupyter|is not a Jupyter command|No module named ['"]?nbconvert/i.test(r.stderr)) {
      missing++
      continue
    }
    return r
  }
  const e = new Error(NOT_INSTALLED)
  e.code = "EVIBENOJUPYTER"
  e.missing = missing
  throw e
}

const notebook_run = {
  name: "notebook_run",
  description:
    "Run a Jupyter notebook on the local Jupyter kernel (needs `jupyter` installed). Give index or cell_id to run one cell - the code cells above it run first so its variables exist - or all:true to run every cell. " +
    "The new outputs are written back into the notebook and returned (summarized).",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the .ipynb file" },
      index: { type: "integer", description: "Run this cell (0-based)" },
      cell_id: { type: "string", description: "Run the cell with this id" },
      all: { type: "boolean", description: "Run all cells" },
      timeout: { type: "integer", description: "Timeout in milliseconds (default 600000)" },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: "bash", subject: `jupyter nbconvert --execute ${resolvePath(c.cwd, a.path)}` }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c = {}) {
    const abs = resolvePath(c.cwd, a.path)
    const doc = loadNotebook(abs)
    const nb = doc.nb
    const target = a.all === true ? null : findCell(nb, a)
    if (target == null && a.all !== true) throw new Error("Say what to run: index or cell_id for one cell, or all:true. Nothing was run.")
    if (target != null && nb.cells[target].cell_type !== "code") throw new Error(`Cell ${target} is a ${nb.cells[target].cell_type} cell; only code cells run. Nothing was run.`)
    const timeoutMs = Math.min(Math.max(Number(a.timeout) || DEFAULT_RUN_TIMEOUT_MS, 1000), 60 * 60 * 1000)

    // Run a temporary copy: the user's file is touched only once, with the outputs.
    const picks = nb.cells.map((cell, i) => i).filter((i) => nb.cells[i].cell_type === "code" && (target == null || i <= target))
    const tmpNb = { ...nb, cells: picks.map((i) => ({ ...nb.cells[i], outputs: [], execution_count: null })) }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-nb-"))
    try {
      const input = path.join(dir, "input.ipynb")
      fs.writeFileSync(input, JSON.stringify(tmpNb, null, 1))
      const r = await nbconvertExecute(input, dir, "output.ipynb", { signal: c.signal, timeoutMs, cwd: path.dirname(abs) })
      const outFile = path.join(dir, "output.ipynb")
      let ran = null
      try {
        ran = JSON.parse(fs.readFileSync(outFile, "utf8"))
      } catch {}
      if (!ran || !Array.isArray(ran.cells)) {
        const err = clipOut(String(r.stderr || r.stdout || "").trim()) || `exit code ${r.code}`
        throw new Error(`Jupyter could not run the notebook; nothing was changed.\n${err}`)
      }
      // Copy outputs back by position. On an error nbconvert stops but still
      // writes the notebook with the error output (allow-errors is off, so the
      // exit code is non-zero): keep those outputs, they explain the failure.
      // A fresh read: the user may have edited while the kernel ran.
      const fresh = loadNotebook(abs)
      if (fresh.nb.cells.length !== nb.cells.length) throw new Error("The notebook changed while it ran (cell count differs), so the outputs were not written. Run it again.")
      snapshots.capture(c, abs)
      picks.forEach((i, k) => {
        const got = ran.cells[k]
        if (!got || fresh.nb.cells[i].cell_type !== "code") return
        if (target != null && i !== target) return // only the asked cell gets new outputs
        fresh.nb.cells[i].outputs = Array.isArray(got.outputs) ? got.outputs : []
        fresh.nb.cells[i].execution_count = got.execution_count == null ? null : got.execution_count
      })
      fs.writeFileSync(abs, serialize(fresh), "utf8")
      fileGuard.afterWrite(c, abs)
      const shown = target == null ? picks : [target]
      const lines = [`Ran ${target == null ? `all ${picks.length} code cells` : `cell ${target}${picks.length > 1 ? ` (after the ${picks.length - 1} code cells above it)` : ""}`} of ${abs}${r.code === 0 ? "" : " - it stopped on an error"}.`, ""]
      for (const i of shown) {
        const cell = fresh.nb.cells[i]
        const outs = (cell.outputs || []).map(summarizeOutput).filter(Boolean)
        lines.push(`[${i}]${cell.execution_count != null ? ` exec=${cell.execution_count}` : ""}${outs.length ? "\n" + outs.join("\n") : " (no output)"}`)
      }
      return lines.join("\n")
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {}
    }
  },
}

module.exports = {
  notebook_read,
  notebook_edit,
  notebook_run,
  _internal: { loadNotebook, serialize, applyNotebookEdit, summarizeOutput, describeCell, toLines, NOT_INSTALLED, setRunner: (fn) => { runner = fn || defaultRunner } },
}
