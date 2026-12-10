"use strict"
// Finding and starting a BDCoder engine for VS Code when neither the app nor
// `bdcoder chat` is running. The engine is the same BDCoder CLI (`bdcoder ide host`),
// so sessions, providers, keys, MCP, skills and memory come from the same
// ~/.bdcoder. No vscode API here: everything is injectable and testable.
const fs = require("fs")
const os = require("os")
const path = require("path")
const { spawn } = require("child_process")

const HOST_ARGS = ["ide", "host"]
/** Path rules of the platform being searched (Windows paths stay Windows paths when tested on Linux). */
const pathFor = (platform) => (platform === "win32" ? path.win32 : path.posix)

/** Places the BDCoder app is installed by default, per platform. */
function appCandidates({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const path = pathFor(platform)
  const out = []
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    // bdcoder-ai: since 0.3.36; vibe-core: the folder of older installs (their CLI file is cli/vibe.js).
    for (const folder of ["bdcoder-ai", "vibe-core", "BDCoder AI"]) out.push({ exe: path.join(local, "Programs", folder, "BDCoder AI.exe"), asar: path.join(local, "Programs", folder, "resources", "app.asar"), cli: folder === "vibe-core" ? "vibe.js" : "bdcoder.js" })
    if (env.ProgramFiles) out.push({ exe: path.join(env.ProgramFiles, "BDCoder AI", "BDCoder AI.exe"), asar: path.join(env.ProgramFiles, "BDCoder AI", "resources", "app.asar") })
  } else if (platform === "darwin") {
    for (const root of ["/Applications", path.join(home, "Applications")]) out.push({ exe: path.join(root, "BDCoder AI.app", "Contents", "MacOS", "BDCoder AI"), asar: path.join(root, "BDCoder AI.app", "Contents", "Resources", "app.asar") })
  } else {
    for (const root of ["/opt/BDCoder AI", "/opt/bdcoder-ai", "/usr/lib/bdcoder-ai"]) out.push({ exe: path.join(root, "bdcoder-ai"), asar: path.join(root, "resources", "app.asar") })
  }
  return out
}

/** First `names` entry found on PATH. */
function whichOnPath(names, { env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const path = pathFor(platform)
  const dirs = String(env.PATH || env.Path || "").split(platform === "win32" ? ";" : ":").filter(Boolean)
  for (const dir of dirs) for (const name of names) {
    const file = path.join(dir, name)
    if (exists(file)) return file
  }
  return null
}

/**
 * How to start `bdcoder ide host`. Order: the bdcoder.engine.path setting, `bdcoder`
 * on PATH, then the installed BDCoder app (its own runtime in node mode).
 * Returns { command, args, env, shell, source } or null.
 * `nodePath` runs .js files (VS Code's own runtime with ELECTRON_RUN_AS_NODE).
 */
function findEngine({ setting = "", platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync, nodePath = process.execPath } = {}) {
  const path = pathFor(platform)
  const asNode = { ...env, ELECTRON_RUN_AS_NODE: "1" }
  const viaJs = (file, source) => ({ command: nodePath, args: [file, ...HOST_ARGS], env: asNode, shell: false, source })
  const want = String(setting || "").trim()
  if (want) {
    const full = path.resolve(want)
    if (/\.(c|m)?js$/i.test(want) && exists(full)) return viaJs(full, "setting")
    // New names first; cli/vibe.js and VibeCoderAI-live-fixed are the names before 0.3.36.
    for (const rel of [["cli", "bdcoder.js"], ["cli", "vibe.js"], ["BDCoder-AI", "cli", "bdcoder.js"], ["VibeCoderAI-live-fixed", "cli", "vibe.js"], ["resources", "app.asar", "cli", "bdcoder.js"], ["resources", "app.asar", "cli", "vibe.js"]]) {
      const file = path.join(full, ...rel)
      if (exists(file)) {
        if (rel[0] === "resources") {
          const exe = appCandidates({ platform, env, home }).map((c) => c.exe).find((e) => path.dirname(e) === full && exists(e))
          return exe ? { command: exe, args: [file, ...HOST_ARGS], env: asNode, shell: false, source: "setting" } : viaJs(file, "setting")
        }
        return viaJs(file, "setting")
      }
    }
    if (exists(full) && !/\.(c|m)?js$/i.test(want)) return { command: full, args: HOST_ARGS, env, shell: platform === "win32" && /\.(cmd|bat)$/i.test(full), source: "setting" }
    // A bare command name such as "bdcoder" (or the old "vibe").
    if (!/[\\/]/.test(want)) {
      const found = whichOnPath(platform === "win32" ? [want + ".cmd", want + ".exe", want] : [want], { env, platform, exists })
      if (found) return { command: found, args: HOST_ARGS, env, shell: platform === "win32" && /\.(cmd|bat)$/i.test(found), source: "setting" }
    }
  }
  const onPath = whichOnPath(platform === "win32" ? ["bdcoder.cmd", "bdcoder.exe", "vibe.cmd", "vibe.exe"] : ["bdcoder", "vibe"], { env, platform, exists })
  if (onPath) return { command: onPath, args: HOST_ARGS, env, shell: platform === "win32" && /\.cmd$/i.test(onPath), source: "path" }
  for (const app of appCandidates({ platform, env, home })) {
    if (exists(app.exe) && exists(app.asar)) return { command: app.exe, args: [path.join(app.asar, "cli", app.cli || "bdcoder.js"), ...HOST_ARGS], env: asNode, shell: false, source: "app" }
  }
  return null
}

/**
 * Start the engine and wait for its first JSON line { port, token, pid }.
 * Resolves { child, port, token, pid, version, agent }. Closing the child's
 * stdin (or killing it) stops the engine.
 */
function startEngine(spec, { cwd, timeoutMs = 30000, spawnFn = spawn, onLog = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    if (!spec) return reject(new Error("BDCoder was not found. Install the BDCoder app or the bdcoder CLI, or set bdcoder.engine.path."))
    const args = [...spec.args, ...(cwd ? ["--dir", cwd] : [])]
    let child
    try {
      child = spawnFn(spec.command, spec.shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, { cwd: cwd || undefined, env: spec.env, shell: !!spec.shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    } catch (e) { return reject(e) }
    let buf = "", err = "", done = false
    const finish = (fn, value) => { if (done) return; done = true; clearTimeout(timer); fn(value) }
    const timer = setTimeout(() => { try { child.kill() } catch {} ; finish(reject, new Error("BDCoder did not start in time." + (err ? " " + err.trim().slice(-400) : ""))) }, timeoutMs)
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        try {
          const info = JSON.parse(line)
          if (info && info.port && info.token) return finish(resolve, { child, ...info })
        } catch { onLog(line) }
      }
    })
    child.stderr.on("data", (chunk) => { const t = chunk.toString("utf8"); err = (err + t).slice(-4000); onLog(t) })
    child.on("error", (e) => finish(reject, e))
    child.on("exit", (code) => finish(reject, new Error(`BDCoder stopped (exit ${code}).` + (err ? " " + err.trim().slice(-400) : ""))))
  })
}

/** Open the installed BDCoder desktop app (detached). Returns false when it is not found. */
function launchApp({ platform = process.platform, env = process.env, exists = fs.existsSync, spawnFn = spawn } = {}) {
  const app = appCandidates({ platform, env }).find((c) => exists(c.exe))
  if (!app) return false
  const clean = { ...env }
  delete clean.ELECTRON_RUN_AS_NODE
  spawnFn(app.exe, [], { detached: true, stdio: "ignore", env: clean }).unref()
  return true
}

module.exports = { findEngine, startEngine, launchApp, appCandidates, whichOnPath, HOST_ARGS }
