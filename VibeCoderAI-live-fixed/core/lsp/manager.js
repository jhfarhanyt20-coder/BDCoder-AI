"use strict"
/**
 * Compass server manager.
 *
 * Picks the language server for a file type, starts it only when it is
 * installed on this machine, keeps one server per (server, workspace) alive
 * with an idle timeout, and kills every server when the app or CLI exits.
 */
const fs = require("fs")
const path = require("path")
const { LspClient } = require("./client")

const IDLE_MS = 10 * 60 * 1000

/**
 * Known servers, first installed one per language wins.
 * `languages` maps file extensions to LSP language ids.
 */
const TS_LANGS = { ".ts": "typescript", ".tsx": "typescriptreact", ".mts": "typescript", ".cts": "typescript", ".js": "javascript", ".jsx": "javascriptreact", ".mjs": "javascript", ".cjs": "javascript" }
const DEFAULT_SERVERS = [
  { id: "typescript-language-server", command: "typescript-language-server", args: ["--stdio"], language: "JavaScript/TypeScript", languages: TS_LANGS, markers: ["tsconfig.json", "jsconfig.json", "package.json"], install: "npm install -g typescript-language-server typescript" },
  { id: "pyright", command: "pyright-langserver", args: ["--stdio"], language: "Python", languages: { ".py": "python", ".pyi": "python" }, markers: ["pyproject.toml", "pyrightconfig.json", "setup.py", "setup.cfg", "requirements.txt"], install: "npm install -g pyright   (or: pip install python-lsp-server)" },
  { id: "basedpyright", command: "basedpyright-langserver", args: ["--stdio"], language: "Python", languages: { ".py": "python", ".pyi": "python" }, markers: ["pyproject.toml", "pyrightconfig.json", "setup.py"], install: "pip install basedpyright" },
  { id: "pylsp", command: "pylsp", args: [], language: "Python", languages: { ".py": "python" }, markers: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"], install: "pip install python-lsp-server" },
  { id: "gopls", command: "gopls", args: [], language: "Go", languages: { ".go": "go" }, markers: ["go.work", "go.mod"], install: "go install golang.org/x/tools/gopls@latest" },
  { id: "rust-analyzer", command: "rust-analyzer", args: [], language: "Rust", languages: { ".rs": "rust" }, markers: ["Cargo.toml"], install: "rustup component add rust-analyzer" },
  { id: "clangd", command: "clangd", args: [], language: "C/C++", languages: { ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp", ".hpp": "cpp", ".hh": "cpp", ".hxx": "cpp" }, markers: ["compile_commands.json", "compile_flags.txt", ".clangd", "CMakeLists.txt"], install: process.platform === "win32" ? "winget install LLVM.LLVM" : "install clangd (apt install clangd / brew install llvm)" },
  { id: "csharp-ls", command: "csharp-ls", args: [], language: "C#", languages: { ".cs": "csharp" }, markers: ["*.sln", "*.csproj"], install: "dotnet tool install --global csharp-ls" },
]

let servers = DEFAULT_SERVERS
const running = new Map() // key -> { client, def, root, timer }
let exitHooked = false

/** Find a program on PATH (with PATHEXT on Windows). Returns absolute path or "". */
const whichCache = new Map()
function which(cmd) {
  if (!cmd) return ""
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : ""
  if (whichCache.has(cmd)) return whichCache.get(cmd)
  const exts = process.platform === "win32" ? ["", ...String(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase())] : [""]
  let found = ""
  for (const dir of String(process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      if (process.platform === "win32" && ext === "") continue // a bare name on Windows is not runnable
      const file = path.join(dir.replace(/^"|"$/g, ""), cmd + ext)
      try { if (fs.statSync(file).isFile()) { found = file; break } } catch {}
    }
    if (found) break
  }
  whichCache.set(cmd, found)
  return found
}

function extOf(file) { return path.extname(String(file || "")).toLowerCase() }

/** Every server that handles this file type (installed or not). */
function serversFor(file) {
  const ext = extOf(file)
  return servers.filter((s) => s.languages && s.languages[ext])
}

/** Resolve how to run a server definition: { command, args, shell } or null. */
function resolveCommand(def) {
  if (def.node) return { command: process.execPath, args: [def.node, ...(def.args || [])], shell: false, env: { ELECTRON_RUN_AS_NODE: "1" } }
  const exe = which(def.command)
  if (!exe) return null
  return { command: exe, args: def.args || [], shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(exe) }
}

/** The first installed server for this file, or { missing: [defs] }. */
function pick(file) {
  const list = serversFor(file)
  for (const def of list) {
    const run = resolveCommand(def)
    if (run) return { def, run }
  }
  return { missing: list }
}

function hasMarker(dir, markers) {
  for (const m of markers || []) {
    if (m.startsWith("*.")) {
      try { if (fs.readdirSync(dir).some((n) => n.toLowerCase().endsWith(m.slice(1).toLowerCase()))) return true } catch {}
    } else if (fs.existsSync(path.join(dir, m))) return true
  }
  return false
}

/** Workspace folder: nearest folder with a project marker between the file and cwd; else cwd. */
function workspaceRoot(file, cwd, def) {
  const base = path.resolve(cwd || path.dirname(file))
  let dir = path.dirname(path.resolve(file))
  const inside = (d) => { const r = path.relative(base, d); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)) }
  if (!inside(dir)) {
    // outside the workspace: walk up from the file itself
    for (let d = dir; ; d = path.dirname(d)) {
      if (hasMarker(d, def.markers) || fs.existsSync(path.join(d, ".git"))) return d
      if (path.dirname(d) === d) return dir
    }
  }
  for (let d = dir; inside(d); d = path.dirname(d)) {
    if (hasMarker(d, def.markers)) return d
    if (d === base || path.dirname(d) === d) break
  }
  return base
}

function hookExit() {
  if (exitHooked) return
  exitHooked = true
  process.once("exit", () => { for (const r of running.values()) { try { r.client.killNow() } catch {} } running.clear() })
}

function touch(entry) {
  clearTimeout(entry.timer)
  entry.timer = setTimeout(() => stopKey(entry.key), entry.idleMs || IDLE_MS)
  entry.timer.unref?.()
}

function stopKey(key) {
  const r = running.get(key)
  if (!r) return Promise.resolve()
  running.delete(key)
  clearTimeout(r.timer)
  return r.client.stop().catch(() => {})
}

/**
 * Get a ready client for a file. Returns { client, def, root, languageId } or
 * { error, missing } when no server is installed.
 */
async function clientFor(file, { cwd, idleMs, timeout } = {}) {
  const abs = path.resolve(cwd || process.cwd(), file)
  const chosen = pick(abs)
  if (!chosen.def) return { missing: chosen.missing, error: noServerText(abs, chosen.missing) }
  const { def, run } = chosen
  const root = workspaceRoot(abs, cwd, def)
  const key = `${def.id}::${process.platform === "win32" ? root.toLowerCase() : root}`
  let entry = running.get(key)
  if (entry && (entry.client.exited || entry.client.stopped)) { running.delete(key); entry = null }
  if (!entry) {
    hookExit()
    const client = new LspClient({ id: def.id, command: run.command, args: run.args, shell: run.shell, env: run.env, root, initializationOptions: def.initializationOptions })
    entry = { key, client, def, root, idleMs }
    client.onExit = () => { if (running.get(key) === entry) { running.delete(key); clearTimeout(entry.timer) } }
    running.set(key, entry)
    try { await client.start(timeout ? { timeout } : {}) } catch (e) {
      running.delete(key)
      return { error: `Could not start ${def.id}: ${e.message || e}` }
    }
  }
  try { await entry.client.ready } catch (e) { return { error: `Could not start ${def.id}: ${e.message || e}` } }
  touch(entry)
  return { client: entry.client, def, root, languageId: def.languages[extOf(abs)], abs }
}

/** Any running client for this cwd (for a workspace symbol search without a file). */
function runningFor(cwd) {
  const base = path.resolve(cwd || process.cwd())
  for (const r of running.values()) {
    const rel = path.relative(base, r.root)
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)) || r.root === base) return r
  }
  return null
}

function noServerText(abs, missing) {
  const ext = extOf(abs) || path.basename(abs)
  if (!missing || !missing.length) return `Compass has no language server for ${ext} files.`
  const lang = missing[0].language
  const names = [...new Set(missing.map((d) => d.command))].join(", ")
  return `No ${lang} language server is installed (looked for ${names}). Install one to use Compass, for example:\n  ${missing[0].install}`
}

/** Installed / running state of every known server. */
function status() {
  const seen = new Set()
  const languages = []
  for (const def of servers) {
    const exe = resolveCommand(def)
    languages.push({ id: def.id, language: def.language, installed: !!exe, path: exe ? exe.command : "", install: def.install, first: !seen.has(def.language) })
    seen.add(def.language)
  }
  const now = Date.now()
  const live = [...running.values()].map((r) => ({ id: r.def.id, language: r.def.language, root: r.root, pid: r.client.child?.pid || 0, upSeconds: Math.round((now - r.client.startedAt) / 1000), idleSeconds: Math.round((now - r.client.lastUsed) / 1000) }))
  return { servers: languages, running: live }
}

/** One line for status bars: "Compass: typescript-language-server (app), gopls (api)". */
function statusLine() {
  const live = status().running
  if (!live.length) return "Compass: no language server running"
  return "Compass: " + live.map((r) => `${r.id} (${path.basename(r.root) || r.root})`).join(", ")
}

async function shutdownAll() {
  await Promise.all([...running.keys()].map(stopKey))
}

/** Tests and advanced users: replace the server table. Pass null to restore defaults. */
function configure({ servers: list } = {}) {
  servers = Array.isArray(list) ? list : DEFAULT_SERVERS
  whichCache.clear()
}

module.exports = { clientFor, runningFor, status, statusLine, shutdownAll, configure, pick, serversFor, which, workspaceRoot, noServerText, DEFAULT_SERVERS, IDLE_MS }
