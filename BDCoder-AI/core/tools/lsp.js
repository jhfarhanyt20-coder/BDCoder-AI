"use strict"
/**
 * lsp: Compass code intelligence over the Language Server Protocol.
 *
 * Read-only. Starts the matching language server only when it is installed
 * (typescript-language-server, pyright/pylsp, gopls, rust-analyzer, clangd,
 * csharp-ls), keeps it alive per workspace with an idle timeout, bounds every
 * request with a timeout and clips the results (max items, relative paths, one
 * short code line each). With no server installed it says so and suggests the
 * install command.
 */
const fs = require("fs")
const path = require("path")
const { clip } = require("./common")
const { resolvePath } = require("./fsutil")
const manager = require("../lsp/manager")
const { fromUri } = require("../lsp/client")

const OPS = ["definition", "references", "hover", "document_symbols", "workspace_symbols", "diagnostics"]
const OP_LABELS = {
  definition: "Go to definition", references: "Find references", hover: "Show type info",
  document_symbols: "List symbols in file", workspace_symbols: "Find symbol in project", diagnostics: "Check for problems",
}
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
let REQUEST_TIMEOUT = 15000
const MAX_LINE = 140
const MAX_FILE = 2 * 1024 * 1024

const SYMBOL_KINDS = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type parameter"]
const SEVERITY = ["", "error", "warning", "info", "hint"]

/** "src/a.ts:12:5" -> { file, line, column } (line/column only when present). */
function splitLocation(text) {
  const s = String(text || "").trim()
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(s)
  if (m && m[1] && !/^[a-zA-Z]$/.test(m[1])) return { file: m[1], line: Number(m[2]), column: m[3] ? Number(m[3]) : undefined }
  return { file: s }
}

function rel(cwd, abs) {
  const r = path.relative(cwd, abs)
  return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : abs
}

function lineCache() {
  const files = new Map()
  return (abs, line0) => {
    if (!files.has(abs)) {
      let lines = null
      try { if (fs.statSync(abs).size <= MAX_FILE) lines = fs.readFileSync(abs, "utf8").split(/\r?\n/) } catch {}
      files.set(abs, lines)
    }
    const lines = files.get(abs)
    const t = lines && lines[line0] != null ? lines[line0].trim() : ""
    return t.length > MAX_LINE ? t.slice(0, MAX_LINE - 1) + "…" : t
  }
}

/** Find a whole-word symbol in text; returns 0-based { line, character } or null. */
function findSymbol(text, symbol) {
  const name = String(symbol || "").trim()
  if (!name) return null
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const re = new RegExp(`(^|[^\\w$])(${esc})(?![\\w$])`)
  const lines = text.split(/\r?\n/)
  // Prefer a declaration-looking line, then any use.
  const decl = new RegExp(`\\b(function|class|interface|type|enum|const|let|var|def|func|fn|struct|trait|impl|public|private|protected|static)\\b[^\\n]*?(^|[^\\w$])${esc}(?![\\w$])`)
  for (const pass of [decl, re]) {
    for (let i = 0; i < lines.length; i++) {
      if (!pass.test(lines[i])) continue
      const m = re.exec(lines[i])
      if (m) return { line: i, character: m.index + m[1].length }
    }
  }
  return null
}

function hoverText(h) {
  if (!h || h.contents == null) return ""
  const one = (c) => typeof c === "string" ? c : c && typeof c.value === "string" ? (c.language ? "```" + c.language + "\n" + c.value + "\n```" : c.value) : ""
  const text = Array.isArray(h.contents) ? h.contents.map(one).filter(Boolean).join("\n\n") : one(h.contents)
  return text.trim()
}

/** Location | Location[] | LocationLink[] -> [{ abs, line0, char0 }] */
function locations(res) {
  const list = Array.isArray(res) ? res : res ? [res] : []
  return list.map((l) => {
    const uri = l.targetUri || l.uri
    const range = l.targetSelectionRange || l.targetRange || l.range || { start: { line: 0, character: 0 } }
    return uri ? { abs: fromUri(uri), line0: range.start.line, char0: range.start.character } : null
  }).filter(Boolean)
}

function formatLocations(title, locs, cwd, limit) {
  if (!locs.length) return `${title}: nothing found.`
  const code = lineCache()
  const shown = locs.slice(0, limit)
  const rows = shown.map((l) => `${rel(cwd, l.abs)}:${l.line0 + 1}:${l.char0 + 1}  ${code(l.abs, l.line0)}`)
  const more = locs.length > shown.length ? [`… ${locs.length - shown.length} more not shown (raise limit to see them).`] : []
  return [`${title} (${locs.length}):`, ...rows, ...more].join("\n")
}

function flattenSymbols(list, abs, depth = 0, out = []) {
  for (const s of list || []) {
    if (s.location) out.push({ name: s.name, kind: s.kind, abs: fromUri(s.location.uri), line0: s.location.range.start.line, container: s.containerName, depth: 0 })
    else {
      const r = s.selectionRange || s.range || { start: { line: 0 } }
      out.push({ name: s.name, kind: s.kind, abs, line0: r.start.line, depth, detail: s.detail })
      if (Array.isArray(s.children)) flattenSymbols(s.children, abs, depth + 1, out)
    }
  }
  return out
}

function formatSymbols(title, syms, cwd, limit, { showFile = false } = {}) {
  if (!syms.length) return `${title}: no symbols found.`
  const shown = syms.slice(0, limit)
  const rows = shown.map((s) => {
    const kind = SYMBOL_KINDS[s.kind] || "symbol"
    const where = showFile ? `${rel(cwd, s.abs)}:${s.line0 + 1}` : `line ${s.line0 + 1}`
    return `${"  ".repeat(Math.min(s.depth || 0, 6))}${kind} ${s.name}${s.container ? `  (in ${s.container})` : ""}  ${where}`
  })
  const more = syms.length > shown.length ? [`… ${syms.length - shown.length} more not shown (raise limit to see them).`] : []
  return [`${title} (${syms.length}):`, ...rows, ...more].join("\n")
}

/** LSP diagnostics -> the same report shape core/tools/diagnostics.js uses. */
function toReport(items, abs, def) {
  return {
    available: true,
    provider: `Compass (${def.id})`,
    diagnostics: (items || []).map((d) => {
      const isTs = /typescript|^ts$/i.test(String(d.source || "")) && /^\d+$/.test(String(d.code ?? ""))
      const code = isTs ? Number(d.code) : 0
      const prefix = !isTs && (d.source || d.code != null) ? `[${[d.source, d.code].filter((x) => x != null && x !== "").join(" ")}] ` : ""
      return { file: abs, line: (d.range?.start?.line ?? -1) + 1, column: (d.range?.start?.character ?? -1) + 1, code, category: SEVERITY[d.severity || 1] || "error", message: prefix + String(d.message || "").trim() }
    }),
  }
}

/** Diagnostics through Compass, or null when no server handles this file (caller falls back). */
async function compassDiagnostics(abs, { cwd, timeout = 10000 } = {}) {
  const picked = manager.pick(abs)
  if (!picked.def) return null
  const got = await manager.clientFor(abs, { cwd })
  if (got.error) return null
  try {
    const uri = got.client.openFile(abs, got.languageId)
    const items = await got.client.fileDiagnostics(uri, timeout)
    return toReport(items, abs, got.def)
  } catch { return null }
}

/** Is a Compass server installed for this file type? (cheap, no process started) */
const hasServerFor = (abs) => !!manager.pick(abs).def

async function runOp(a, c = {}) {
  const cwd = c.cwd || process.cwd()
  const op = String(a.operation || a.op || "").toLowerCase().replace(/[-\s]/g, "_")
  if (!OPS.includes(op)) return `Unknown operation "${a.operation || ""}". Use one of: ${OPS.join(", ")}.`
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(a.limit) || DEFAULT_LIMIT))
  const loc = splitLocation(a.file || a.path || "")
  let line = a.line != null ? Number(a.line) : loc.line
  let column = a.column != null ? Number(a.column) : loc.column
  const symbol = a.symbol || (op === "workspace_symbols" ? a.query : "")

  // workspace symbol search: any file picks the server; else a running one; else guess from the project.
  if (op === "workspace_symbols") {
    const query = String(a.query || a.symbol || "")
    let got
    if (loc.file) got = await manager.clientFor(resolvePath(cwd, loc.file), { cwd })
    else {
      const live = manager.runningFor(cwd)
      if (live) got = { client: live.client, def: live.def, root: live.root }
      else {
        const guess = guessProjectFile(cwd)
        if (!guess) return "Give a file (any source file of the project) so Compass knows which language server to use."
        got = await manager.clientFor(guess, { cwd })
      }
    }
    if (got.error) return got.error
    const res = await got.client.request("workspace/symbol", { query }, REQUEST_TIMEOUT)
    const syms = flattenSymbols(Array.isArray(res) ? res : [], "")
    return clip(formatSymbols(`Symbols matching "${query}" (${got.def.id})`, syms, cwd, limit, { showFile: true }))
  }

  if (!loc.file) return "Give a file (path, or path:line:column)."
  const abs = resolvePath(cwd, loc.file)
  if (!fs.existsSync(abs)) return `File not found: ${rel(cwd, abs)}`
  const got = await manager.clientFor(abs, { cwd })
  if (got.error) return got.error
  const { client, def, languageId } = got
  const uri = client.openFile(abs, languageId)
  const textDocument = { uri }

  if (op === "document_symbols") {
    const res = await client.request("textDocument/documentSymbol", { textDocument }, REQUEST_TIMEOUT)
    return clip(formatSymbols(`Symbols in ${rel(cwd, abs)}`, flattenSymbols(res, abs), cwd, limit))
  }
  if (op === "diagnostics") {
    const items = await client.fileDiagnostics(uri, 10000)
    const report = toReport(items, abs, def)
    const { format } = require("./diagnostics")
    const rows = report.diagnostics.slice(0, limit)
    return clip(format({ ...report, diagnostics: rows, truncated: report.diagnostics.length > rows.length }, rel(cwd, abs)).split(abs).join(rel(cwd, abs)))
  }

  // position-based operations
  let position
  if (line > 0) position = { line: line - 1, character: Math.max(0, (column || 1) - 1) }
  else if (symbol) {
    position = findSymbol(fs.readFileSync(abs, "utf8"), symbol)
    if (!position) return `"${symbol}" was not found in ${rel(cwd, abs)}. Give line and column instead.`
  } else return `Give line and column (1-based) or a symbol name for ${op}.`
  const at = `${rel(cwd, abs)}:${position.line + 1}:${position.character + 1}`

  if (op === "definition") {
    const res = await client.request("textDocument/definition", { textDocument, position }, REQUEST_TIMEOUT)
    return clip(formatLocations(`Definition of ${symbol ? `"${symbol}"` : at}`, locations(res), cwd, limit))
  }
  if (op === "references") {
    const res = await client.request("textDocument/references", { textDocument, position, context: { includeDeclaration: a.includeDeclaration !== false } }, REQUEST_TIMEOUT)
    return clip(formatLocations(`References to ${symbol ? `"${symbol}"` : at}`, locations(res), cwd, limit))
  }
  // hover
  const res = await client.request("textDocument/hover", { textDocument, position }, REQUEST_TIMEOUT)
  const text = hoverText(res)
  return text ? clip(`${at}\n${text}`, 6000) : `No type information at ${at}.`
}

/** A source file of the project for picking a server when only a query is given. */
function guessProjectFile(cwd) {
  const probes = [["tsconfig.json", ".ts"], ["package.json", ".js"], ["pyproject.toml", ".py"], ["go.mod", ".go"], ["Cargo.toml", ".rs"], ["CMakeLists.txt", ".cpp"]]
  for (const [marker, ext] of probes) if (fs.existsSync(path.join(cwd, marker))) return path.join(cwd, `__compass__${ext}`)
  return ""
}

const lsp = {
  name: "lsp",
  description:
    "Compass: code intelligence from a real language server (read-only). Operations: definition (go to definition), references (find all references), " +
    "hover (type and docs), document_symbols (outline of a file), workspace_symbols (find a symbol by name in the project), diagnostics (errors and warnings). " +
    "Give file plus line and column (1-based), or file plus a symbol name. Works for JS/TS, Python, Go, Rust, C/C++ and C# when the matching server is installed; " +
    "if none is installed it says which one to install. Prefer this over grep for finding where something is defined or used.",
  parameters: {
    type: "object",
    properties: {
      operation: { type: "string", enum: OPS, description: "What to look up" },
      file: { type: "string", description: "Source file (also accepts path:line:column)" },
      line: { type: "integer", description: "1-based line" },
      column: { type: "integer", description: "1-based column" },
      symbol: { type: "string", description: "Symbol name, instead of line/column (first declaration in the file is used)" },
      query: { type: "string", description: "Search text for workspace_symbols" },
      limit: { type: "integer", description: `Max results (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})` },
    },
    required: ["operation"],
  },
  perm: (a, c) => ({ tool: "lsp", subject: `${a.operation || ""} ${a.file ? resolvePath(c.cwd, splitLocation(a.file).file) : a.query || a.symbol || ""}`.trim() }),
  paths: (a, c) => (a.file ? [resolvePath(c.cwd, splitLocation(a.file).file)] : []),
  async run(a, c = {}) {
    try { return await runOp(a, c) } catch (e) {
      return `Compass could not finish ${a.operation || "the request"}: ${e && e.message ? e.message : e}`
    }
  },
}

module.exports = { lsp, runOp, compassDiagnostics, hasServerFor, splitLocation, findSymbol, OPS, OP_LABELS, toReport, _internal: { setRequestTimeout: (ms) => { REQUEST_TIMEOUT = ms > 0 ? ms : 15000 } } }
