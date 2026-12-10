"use strict"
const { envGet } = require("../core/env")
/**
 * BDCoder CLI window: the CLI (cli/bdcoder.js chat) in its own app window.
 *
 *   BDCoder AI.exe --cli [-C <folder>]      (Start menu: "BDCoder CLI")
 *   npm run cli:window                      (from source)
 *
 * Why: Windows consoles cannot draw Bangla. Here the CLI runs as a child
 * process with the same code and settings as in a console (cli/host.js); it
 * sends each screen frame to this window, which draws it with the system's
 * Bangla font (Nirmala UI on Windows, Noto Sans Bengali / Kohinoor Bangla
 * elsewhere) and sends keys and mouse back as terminal input.
 * The CLI draws its own title bar; this window is frameless and only moves,
 * minimizes, maximizes and closes when the CLI asks.
 */
const path = require("node:path")
const os = require("node:os")
const fs = require("node:fs")
const { spawn } = require("node:child_process")
const { app, BrowserWindow, ipcMain, Menu, screen, nativeImage } = require("electron")

const ROOT = path.join(__dirname, "..")
const CLI = path.join(ROOT, "cli", "bdcoder.js")

function iconPath() {
  const file = process.platform === "win32" ? "icon.ico" : "icon.png" // macOS / Linux cannot load .ico
  for (const p of [path.join(process.resourcesPath || "", "build", file), path.join(ROOT, "build", file), path.join(ROOT, "build", "icon.ico")]) {
    try { if (p && fs.existsSync(p)) return p } catch {}
  }
  return undefined
}

/** Arguments after --cli go to `bdcoder chat` (for example -C <folder>). */
function cliArgs(argv) {
  const at = argv.indexOf("--cli")
  const extra = at >= 0 ? argv.slice(at + 1).filter((a) => !/^--(inspect|remote-debugging)/.test(a)) : []
  return ["chat", ...extra]
}

function startCliWindow(argv = process.argv) {
  // Own data folder: never locks or touches the desktop app's window data.
  // <appData>/bdcoder-ai-cli, copied once from the old vibe-core-cli (core/home.js).
  try { app.setPath("userData", require("../core/home").migrateUserData(app.getPath("appData"), { cli: true }).dir) } catch {}
  try { app.setAppUserModelId("BDCoder.CLI") } catch {}
  // macOS needs its app menu for Cmd+Q and the like; the CLI window draws its own keys.
  if (process.platform === "darwin") Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "windowMenu" }]))
  else Menu.setApplicationMenu(null)

  let win = null
  let child = null
  let size = { cols: 120, rows: 32 }
  let dragTimer = null
  let quitting = false
  let lastError = ""

  function startChild() {
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      BDCODER_HOST: "window",
      BDCODER_HOST_COLS: String(size.cols),
      BDCODER_HOST_ROWS: String(size.rows),
      FORCE_COLOR: "3",
    }
    const cwd = envGet("CLI_DIR") && fs.existsSync(envGet("CLI_DIR")) ? envGet("CLI_DIR") : os.homedir()
    child = spawn(process.execPath, [CLI, ...cliArgs(argv)], { cwd, env, stdio: ["pipe", "pipe", "pipe", "ipc"], windowsHide: true })
    child.stdout.on("data", () => {}) // the frames come over IPC; console output is not needed
    child.stderr.on("data", (d) => { lastError = (lastError + String(d)).slice(-4000) })
    child.on("message", (msg) => {
      if (!msg || typeof msg !== "object" || !win || win.isDestroyed()) return
      if (msg.t === "frame") win.webContents.send("cli:frame", msg)
      else if (msg.t === "title") win.setTitle(String(msg.title || "BDCoder CLI"))
      else if (msg.t === "window") windowAction(String(msg.action || ""))
    })
    child.on("exit", (code) => {
      child = null
      if (quitting || !win || win.isDestroyed()) return
      // /exit or Ctrl+C in the CLI closes the window; a crash shows why.
      if (code && lastError.trim()) win.webContents.send("cli:exit", { code, error: lastError.trim().split(/\r?\n/).slice(-12).join("\n") })
      else win.close()
    })
  }

  function windowAction(action) {
    if (!win || win.isDestroyed()) return
    if (action === "min") win.minimize()
    else if (action === "max") { if (win.isMaximized()) win.unmaximize(); else win.maximize() }
    else if (action === "close") win.close()
    else if (action === "drag") startDrag()
  }

  // Move the frameless window with the mouse until the button is released.
  function startDrag() {
    stopDrag()
    if (win.isMaximized()) return
    const start = screen.getCursorScreenPoint()
    const [wx, wy] = win.getPosition()
    dragTimer = setInterval(() => {
      if (!win || win.isDestroyed()) return stopDrag()
      const p = screen.getCursorScreenPoint()
      win.setPosition(wx + p.x - start.x, wy + p.y - start.y)
    }, 12)
    setTimeout(stopDrag, 60000) // never stuck
  }
  function stopDrag() { if (dragTimer) clearInterval(dragTimer); dragTimer = null }

  ipcMain.on("cli:input", (_e, text) => { try { if (child && child.stdin.writable) child.stdin.write(String(text)) } catch {} })
  ipcMain.on("cli:resize", (_e, s) => {
    const cols = Math.max(20, Math.min(1000, Number(s && s.cols) | 0)), rows = Math.max(8, Math.min(500, Number(s && s.rows) | 0))
    if (!cols || !rows) return
    size = { cols, rows }
    if (child && child.connected) child.send({ t: "resize", cols, rows })
    else if (!child) startChild()
  })
  ipcMain.on("cli:dragend", stopDrag)
  ipcMain.on("cli:restart", () => { lastError = ""; if (!child) startChild() })

  app.whenReady().then(() => {
    const icon = iconPath()
    win = new BrowserWindow({
      width: 1180, height: 720, minWidth: 520, minHeight: 320,
      frame: false, backgroundColor: "#141519", title: "BDCoder CLI", show: false,
      icon: icon ? nativeImage.createFromPath(icon) : undefined,
      webPreferences: { preload: path.join(__dirname, "cli-window-preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    })
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    win.webContents.on("will-navigate", (e) => e.preventDefault())
    win.once("ready-to-show", () => win.show())
    win.on("closed", () => { win = null; quitting = true; stopDrag(); try { child && child.kill() } catch {} app.quit() })
    win.loadFile(path.join(ROOT, "renderer", "cli-window.html"))
  })
  app.on("window-all-closed", () => app.quit())
}

module.exports = { startCliWindow, cliArgs }
