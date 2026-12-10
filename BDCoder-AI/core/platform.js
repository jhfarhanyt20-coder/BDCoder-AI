"use strict"
/**
 * BDCoder platform helpers: one place that knows how Windows, macOS and Linux
 * differ (shell, process kill, data folders, opening links, fonts, shortcut
 * labels). Windows answers stay exactly what the app used before; macOS and
 * Linux get their own native equivalents.
 *
 * Every helper takes an optional `plat` (and `env`) so tests can ask for any
 * OS from any machine without touching process.platform.
 */
const fs = require("fs")
const os = require("os")
const path = require("path")
const { spawn, spawnSync } = require("child_process")

const current = () => process.platform
const isWindows = (plat = current()) => plat === "win32"
const isMac = (plat = current()) => plat === "darwin"
const isLinux = (plat = current()) => plat === "linux"

/** Short human name for messages: "Windows", "macOS", "Linux" or the raw id. */
function osName(plat = current()) {
  return isWindows(plat) ? "Windows" : isMac(plat) ? "macOS" : isLinux(plat) ? "Linux" : String(plat)
}

/**
 * The shell the agent's commands run in. Windows: PowerShell (unchanged).
 * macOS / Linux: bash when it exists (macOS ships /bin/bash; most Linux too),
 * else the POSIX /bin/sh. `exists` is injectable for tests.
 */
function posixShell({ exists = fs.existsSync, env = process.env } = {}) {
  const fromPath = String(env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "bash"))
  for (const p of ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash", ...fromPath]) {
    try { if (exists(p)) return { command: "bash", path: p, name: "bash" } } catch {}
  }
  return { command: "/bin/sh", path: "/bin/sh", name: "sh" }
}

/** Name of the shell for prompts and docs. */
function shellName(plat = current(), opts) {
  return isWindows(plat) ? "PowerShell" : posixShell(opts).name
}

/**
 * The per-user application data folder (where Electron keeps userData).
 * Windows %APPDATA%, macOS ~/Library/Application Support, Linux
 * $XDG_CONFIG_HOME or ~/.config. The app's own data stays in BDCODER_HOME (~/.bdcoder).
 */
function appDataDir(plat = current(), env = process.env, home = os.homedir()) {
  if (isWindows(plat)) return env.APPDATA || path.win32.join(home, "AppData", "Roaming")
  if (isMac(plat)) return path.posix.join(home, "Library", "Application Support")
  return env.XDG_CONFIG_HOME || path.posix.join(home, ".config")
}

/** argv that opens a URL or file in the default app. */
function openCommand(target, plat = current()) {
  const t = String(target || "")
  if (isWindows(plat)) return { command: "explorer.exe", args: [t] }
  if (isMac(plat)) return { command: "open", args: [t] }
  return { command: "xdg-open", args: [t] }
}

/** Open a URL in the default browser; never throws. Only http(s) links. */
function openExternal(url, { plat = current(), run = spawn } = {}) {
  if (!/^https?:\/\//i.test(String(url || ""))) return false
  try {
    const { command, args } = openCommand(url, plat)
    const child = run(command, args, { detached: true, stdio: "ignore", windowsHide: true })
    if (child && typeof child.on === "function") child.on("error", () => {})
    if (child && typeof child.unref === "function") child.unref()
    return true
  } catch { return false }
}

/** argv that kills a process tree by pid (Windows), or null to use signals. */
function killTreeCommand(pid, plat = current()) {
  if (!pid) return null
  return isWindows(plat) ? { command: "taskkill", args: ["/PID", String(pid), "/T", "/F"] } : null
}

/**
 * Kill a process and its children. Windows: taskkill /T /F (unchanged).
 * POSIX: SIGKILL the process group (when the child was started detached),
 * falling back to the single process.
 */
function killTree(pid, { plat = current(), group = true, signal = "SIGKILL" } = {}) {
  if (!pid) return false
  try {
    const cmd = killTreeCommand(pid, plat)
    if (cmd) { spawn(cmd.command, cmd.args, { stdio: "ignore", windowsHide: true }).on("error", () => {}); return true }
    if (group) { try { process.kill(-pid, signal); return true } catch {} }
    process.kill(pid, signal)
    return true
  } catch { return false }
}

/** Find a program on PATH (like `where` on Windows / `which` elsewhere). */
function findExecutable(name, { plat = current(), env = process.env, exists = fs.existsSync } = {}) {
  const n = String(name || "")
  if (!n) return null
  const exts = isWindows(plat) ? ["", ...String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""]
  const sep = isWindows(plat) ? ";" : ":"
  const join = isWindows(plat) ? path.win32.join : path.posix.join
  for (const dir of String(env.PATH || env.Path || "").split(sep).filter(Boolean)) {
    for (const ext of exts) {
      if (isWindows(plat) && ext === "" && !/\.[a-z0-9]+$/i.test(n)) continue
      const p = join(dir, n + ext)
      try { if (exists(p)) return p } catch {}
    }
  }
  return null
}

/**
 * How to run an npm-style program: Windows needs `cmd.exe /d /s /c` for the
 * .cmd shims (npm, npx, pnpm, yarn); macOS / Linux run them directly.
 */
function npmSpawn(cmd, args = [], plat = current(), env = process.env) {
  if (isWindows(plat) && /^(npm|npx|pnpm|yarn)$/i.test(String(cmd))) return { command: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", cmd, ...args] }
  return { command: cmd, args }
}

/** Path comparison key: Windows and default macOS file systems ignore case. */
function pathKey(p, plat = current()) {
  const r = isWindows(plat) ? path.win32.resolve(String(p || "")) : path.posix.resolve(String(p || ""))
  return isWindows(plat) || isMac(plat) ? r.toLowerCase() : r
}

/** The null device for config values such as core.hooksPath. */
const nullDevice = (plat = current()) => (isWindows(plat) ? "NUL" : "/dev/null")

/** Python launcher names, most likely first. */
const pythonCommands = (plat = current()) => (isWindows(plat) ? ["python", "py"] : ["python3", "python"])

/**
 * Font stacks with Bangla shaping on every OS. Windows keeps its fonts first
 * (Nirmala UI); macOS has Bangla Sangam MN / Kohinoor Bangla; Linux uses
 * Noto Sans Bengali or Lohit Bengali.
 */
const BANGLA_FONTS = ['"Nirmala UI"', '"Noto Sans Bengali"', '"Kohinoor Bangla"', '"Bangla Sangam MN"', '"Lohit Bengali"', '"Mukti"']
function monoFontStack() {
  return ['"Cascadia Mono"', "Consolas", "Menlo", '"SF Mono"', '"DejaVu Sans Mono"', '"Liberation Mono"', ...BANGLA_FONTS, '"Segoe UI Emoji"', '"Apple Color Emoji"', '"Noto Color Emoji"', '"Segoe UI Symbol"', "monospace"].join(", ")
}
function uiFontStack() {
  return ['"Segoe UI"', "-apple-system", "BlinkMacSystemFont", "system-ui", "Ubuntu", '"Noto Sans"', ...BANGLA_FONTS, "sans-serif"].join(", ")
}

/** "Ctrl" on Windows / Linux, "Cmd" on macOS: for shortcut labels. */
const modKey = (plat = current()) => (isMac(plat) ? "Cmd" : "Ctrl")
/** Turn "Ctrl+K" into the OS label ("Cmd+K" on macOS). */
const shortcutLabel = (s, plat = current()) => (isMac(plat) ? String(s).replace(/\bCtrl\b/g, "Cmd") : String(s))

/** Computer Use (Windows UI Automation) only exists on Windows. */
const computerUseSupported = (plat = current()) => isWindows(plat)
const COMPUTER_USE_NOTE = "Computer Use works on Windows only. On macOS and Linux its tools are not offered."

/** Whether a command is available (spawnSync probe; for diagnostics). */
function hasCommand(name, plat = current()) {
  try {
    const r = isWindows(plat) ? spawnSync("where", [name], { windowsHide: true, timeout: 5000, stdio: "ignore" }) : spawnSync("/bin/sh", ["-c", `command -v "${String(name).replace(/["\\$`]/g, "")}"`], { timeout: 5000, stdio: "ignore" })
    return r.status === 0
  } catch { return false }
}

module.exports = {
  isWindows, isMac, isLinux, osName,
  posixShell, shellName, appDataDir,
  openCommand, openExternal,
  killTreeCommand, killTree,
  findExecutable, hasCommand, npmSpawn,
  pathKey, nullDevice, pythonCommands,
  BANGLA_FONTS, monoFontStack, uiFontStack,
  modKey, shortcutLabel,
  computerUseSupported, COMPUTER_USE_NOTE,
}
