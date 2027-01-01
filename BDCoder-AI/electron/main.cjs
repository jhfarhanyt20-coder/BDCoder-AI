"use strict"
const { envGet } = require("../core/env")
/**
 * BDCoder AI - Electron entry (dev mode).
 * Loads renderer/index.html and wires window.vibe (also window.bdcoder) to the BDCoder SDK
 * (in-process engine) + the `bdcoder serve` HTTP/SSE API started in backend.cjs.
 */
const path = require("path")
const { pathToFileURL } = require("node:url")
const { app, BrowserWindow, Menu, Tray, clipboard, shell, nativeImage, session, dialog, protocol } = require("electron")
// BDCoder CLI window (BDCoder AI.exe --cli): its own window, data folder and process; never the desktop app.
if (process.argv.includes("--cli")) { require("./cli-window.cjs").startCliWindow(process.argv); return }
// Window data (settings, sign-in, local storage) lives in <appData>/bdcoder-ai.
// Up to 0.3.35 it was <appData>/vibe-core: on the first start it is copied
// over once (never moved), so nothing is lost (core/home.js).
if (typeof app.setPath === "function" && typeof app.getPath === "function") {
  // BDCODER_USER_DATA (testing only): run a second copy from source with its own
  // window data and lock, next to the installed app, without touching it.
  app.setPath("userData", envGet("USER_DATA") ? path.resolve(envGet("USER_DATA")) : require("../core/home").migrateUserData(app.getPath("appData")).dir)
}
// Previews in the chat (show_visual) live at an address of their own, apart from the app's page.
const visual = require("../core/visual")
if (protocol && protocol.registerSchemesAsPrivileged) protocol.registerSchemesAsPrivileged([{ scheme: visual.SCHEME, privileges: { standard: true, secure: true } }])
const { initBackend, shutdownBackend } = require("./backend.cjs")
const updater = require("./updater.cjs")
const { setWindowTheme } = require("./window-theme.cjs")
const identity = require("./shortcut-identity.cjs")
// Installed Windows app only: one fixed identity, set before any window or
// notification, so the taskbar and Start menu icon never turns blank.
const ownIdentity = process.platform === "win32" && app.isPackaged === true && !envGet("USER_DATA")
if (ownIdentity) identity.applyIdentity(app)
let shellIcon = null
function prepareShellIcon() {
  if (!ownIdentity || shellIcon) return shellIcon
  const source = appIcon()
  if (!source) return null
  shellIcon = identity.stableIcon(source, app.getPath("userData"))
  try {
    identity.repairShortcuts({ shell, exe: process.execPath, icon: shellIcon, places: identity.shortcutPlaces({ appData: app.getPath("appData"), desktop: app.getPath("desktop") }) })
  } catch {}
  return shellIcon
}

const pane = require("./pane.cjs") // split view: the second chat
const { notices } = require("./notice.cjs")
const APP_ENTRY = pathToFileURL(path.join(__dirname, "..", "renderer", "index.html")).href
const WEBVIEW_URL = /^(https?|about|file|data):/i
/** true for a file: URL that names a host (Windows UNC / SMB) - never load it.
 *  file:///C:/... (empty host) is the app itself and stays allowed. */
function isUncFileUrl(url) {
  const raw = String(url || "")
  if (!/^file:/i.test(raw)) return false
  if (/^file:[\\/]{3}[\\/]/i.test(raw)) return true // file:////host/share
  try { return !!new URL(raw).hostname } catch { return true }
}

/* The native menu bar (File/Edit/View/Window) is not wanted - the app has its own
   UI. Copy/paste keeps working through the right-click menu and Ctrl+C/Ctrl+V
   (editable fields handle those in Chromium itself; plain chat selections get a
   Ctrl+C handler in the renderer). On macOS, Cmd+C / Cmd+V / Cmd+Q only work
   through the menu bar, so macOS keeps the standard app, Edit and Window menus. */
if (process.platform === "darwin") Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]))
else Menu.setApplicationMenu(null)

/** Right-click: Cut/Copy/Paste inside the composer, Copy for chat selections, Open link for links. */
function attachContextMenu(win) {
  win.webContents.on("context-menu", (_e, params) => {
    const items = []
    if (params.linkURL) {
      if (/^https?:\/\//i.test(params.linkURL)) {
        items.push({ label: "Open link in browser", click: () => shell.openExternal(params.linkURL) })
      }
      items.push({ label: "Copy link address", click: () => clipboard.writeText(params.linkURL) })
    }
    if (params.mediaType === "image" && params.srcURL) {
      items.push({ label: "Copy image address", click: () => clipboard.writeText(params.srcURL) })
    }
    if (params.isEditable) {
      if (items.length) items.push({ type: "separator" })
      items.push(
        { label: "Cut", role: "cut" },
        { label: "Copy", role: "copy" },
        { label: "Paste", role: "paste" },
        { label: "Select all", role: "selectAll" },
      )
    } else if (params.selectionText && params.selectionText.trim()) {
      if (items.length) items.push({ type: "separator" })
      items.push({ label: "Copy", click: () => clipboard.writeText(params.selectionText) })
      items.push({ label: "Select all", click: () => win.webContents.selectAll() })
    }
    if (!items.length) return
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}

function appIcon() {
  // packaged: extraResources copies build/icon.ico into <resources>/; dev: repo build/
  // macOS / Linux cannot load .ico: they use the 512 px PNG (build/icon.png).
  const file = process.platform === "win32" ? "icon.ico" : "icon.png"
  const cands = [path.join(process.resourcesPath || "", "build", file), path.join(__dirname, "..", "build", file), path.join(__dirname, "..", "build", "icon.ico")]
  return cands.find((x) => x && require("fs").existsSync(x))
}

function transparentTitleBarIcon() {
  // A non-empty transparent image prevents Windows from falling back to the
  // executable/Electron icon in the native title bar. Keeping the native frame
  // preserves minimize/maximize/close, snapping and every existing theme.
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAATSURBVDhPYxgFo2AUjAIwYGAAAAQQAAGnRHxjAAAAAElFTkSuQmCC",
  )
}

/* ---------- close to the tray ----------
   The window's close button hides BDCoder AI in the Windows tray (notification
   area) instead of quitting, so a stray click never ends the app or a running
   agent. Click the tray icon to bring the window back; right-click it and choose
   "Quit BDCoder AI" to exit for real. Installing an update and shutting
   Windows down still quit normally (both go through before-quit). */
let quitting = false
let tray = null
let trayHintShown = false
app.on("before-quit", () => { quitting = true })

function showMainWindow() {
  // a "using your computer" look left over from a finished task goes away now
  try { require("./backend.cjs").computerSweep() } catch {}
  // Only ever the app window: "the first window" could be the hidden
  // "BDCoder is using your computer" badge, which then popped up on a tray
  // click long after Computer Use had ended.
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!w) return createWindow()
  if (w.isMinimized()) w.restore()
  if (!w.isVisible()) w.show()
  w.focus()
  return w
}

function quitFromTray() {
  quitting = true
  app.quit()
}

function createTray() {
  if (tray) return tray
  try {
    const file = appIcon()
    let img = file ? nativeImage.createFromPath(file) : null
    if (!img || img.isEmpty()) return null
    if (process.platform === "win32") img = img.resize({ width: 16, height: 16 })
    else img = img.resize({ width: 18, height: 18 }) // macOS menu bar / Linux tray: the 512 px PNG would be huge
    tray = new Tray(img)
    tray.setToolTip("BDCoder AI")
    // Stop Computer Use works even when a program swallows Ctrl+Alt+Esc
    // (a game, a key remapper, a keyboard hook being tested).
    const stopComputer = () => { try { require("./backend.cjs").computerKillSwitch("tray") } catch {} }
    const trayMenu = () => {
      let active = false
      try { active = !!require("./backend.cjs").computerState().active } catch {}
      return Menu.buildFromTemplate([
        { label: "Open BDCoder AI", click: showMainWindow },
        ...(process.platform === "win32" ? [{ label: active ? "Stop Computer Use  (Ctrl+Alt+Esc)" : "Stop Computer Use", click: stopComputer, enabled: active }] : []),
        { type: "separator" },
        { label: "Quit BDCoder AI", click: quitFromTray },
      ])
    }
    tray.setContextMenu(trayMenu())
    // the Stop item is live: rebuilt each time the menu opens
    tray.on("right-click", () => { try { tray.setContextMenu(trayMenu()); tray.popUpContextMenu() } catch {} })
    tray.on("click", showMainWindow)
    tray.on("double-click", showMainWindow)
    require("./tray-look.cjs").follow(tray, img, {
      nativeImage,
      visible: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized(),
      working: () => require("./backend.cjs").engine.runs.size > 0,
    })
  } catch (e) {
    console.error("[bdcoder] tray unavailable:", e && e.message)
    tray = null
  }
  return tray
}

/** Close button: hide to the tray. Without a tray icon there is no way back, so quit as before. */
function closeToTray(win) {
  win.on("close", (e) => {
    if (quitting || !createTray()) return
    e.preventDefault()
    win.hide()
    if (!trayHintShown && process.platform === "win32") {
      trayHintShown = true
      // A quiet note like every other BDCoder notification: no Windows sound
      // (the app plays its own soft chime), and it slides away after a few seconds.
      try {
        const { Notification } = require("electron")
        const hint = { title: "BDCoder AI is still running", body: "It is in the tray. Right-click its icon to quit." }
        if (notices().show(hint, { onClick: () => { try { win.show(); win.focus() } catch {} } })) {
          try { win.webContents.send("vibe:event", { type: "notification.chime", data: {} }) } catch {}
        } else if (Notification && typeof Notification.isSupported === "function" && Notification.isSupported()) {
          const n = new Notification({ title: "BDCoder AI is still running", body: "It keeps working in the tray. Right-click the tray icon and choose Quit to exit.", silent: true, timeoutType: "default" })
          n.on("click", () => { try { win.show(); win.focus() } catch {} })
          n.show()
          setTimeout(() => { try { n.close() } catch {} }, 2500)
          try { win.webContents.send("vibe:event", { type: "notification.chime", data: {} }) } catch {}
        } else {
          tray.displayBalloon({ title: "BDCoder AI is still running", content: "It is in the tray. Right-click the icon and choose Quit to exit.", iconType: "info" })
        }
      } catch {}
    }
  })
}

let mainWindow = null
function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    title: "BDCoder AI",
    // The window is frameless (no native title bar to keep clean), so it gets
    // the real app icon: Windows shows this icon in the taskbar and Alt+Tab.
    // (A transparent icon here made the taskbar show a blank white page.)
    icon: appIcon() || undefined,
    backgroundColor: "#0b0d12",
    // Frameless window: the renderer paints the title strip and its
    // minimize/maximize/close buttons in the app's current theme colour.
    frame: false,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true, // the built-in browser dock uses <webview>
    },
  })
  mainWindow = win
  win.on("closed", () => { if (mainWindow === win) mainWindow = null })
  if (prepareShellIcon()) identity.identifyWindow(win, { exe: process.execPath, icon: shellIcon })
  win.setMenuBarVisibility(false)
  // The renderer sends the active app theme after its CSS loads; this first
  // pass avoids a bright Windows-accent title bar while the window starts.
  setWindowTheme(win, { caption: "#0b0d12", text: "#d7dbe2", border: "#26292f", dark: true })
  // Launch fitted to the current display's work area. Maximizing (rather than a
  // fixed pixel size) keeps the app correct for every display scale and size.
  win.once("ready-to-show", () => {
    if (!win.isMaximized()) win.maximize()
    win.show()
    // started minimized or sized by whoever launched it: still open full
    if (!win.isMaximized()) { if (win.isMinimized()) win.restore(); win.maximize() }
  })
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"))
  attachContextMenu(win)
  closeToTray(win)
  pane.setEntry(APP_ENTRY)

  // Markdown links open target=_blank: never spawn an Electron window for them -
  // hand them to the real browser. Same for anything that tries to navigate away
  // from the app page (a prompt-injected <a> must not load remote content here).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {})
    return { action: "deny" }
  })
  const guardAppNavigation = (e, url) => {
    if (url === APP_ENTRY || url.startsWith(APP_ENTRY + "#")) return
    e.preventDefault()
    if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {})
  }
  win.webContents.on("will-navigate", guardAppNavigation)
  win.webContents.on("will-redirect", guardAppNavigation)
  // The browser dock is the only webview in the app. Never let a guest inherit
  // a preload or Node privileges, and keep its permission requests denied.
  // One exception: the second chat of the split view, which is this app's own page.
  win.webContents.on("did-attach-webview", (_e, guest) => pane.attached(guest, {
    host: win.webContents,
    openExternal: (url) => shell.openExternal(url).catch(() => {}),
    onReady: (wc) => attachContextMenu({ webContents: wc }),
  }))
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (pane.claim(webPreferences, params, path.join(__dirname, "preload.cjs"))) return
    delete webPreferences.preload
    delete params.preload
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    const src = String(params.src || "")
    if (src && !WEBVIEW_URL.test(src)) event.preventDefault()
  })
  try {
    const dock = session.fromPartition("persist:vibecoder-browser")
    dock.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    dock.setPermissionCheckHandler(() => false)
    // Denied as before, except the microphone for voice input on the app's own page.
    const mic = require("./mic-permission.cjs")
    win.webContents.session.setPermissionRequestHandler(mic.requestHandler(win, APP_ENTRY, pane.isPane))
    win.webContents.session.setPermissionCheckHandler(mic.checkHandler(win, APP_ENTRY, pane.isPane))
  } catch {}

  // dev mode: open the devtools (F12 toggles them anytime)
  if (process.argv.includes("--dev") || envGet("DEV") === "1") win.webContents.openDevTools({ mode: "detach" })

  // backend needs the window to push engine events
  initBackend(win)

  // Production-only desktop auto-updater: broadcast updater state to the renderer
  // over a secure IPC channel (the renderer never touches electron-updater).
  const offUpdater = updater.onChange((type, payload) => {
    try {
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send("vibe:app-update-event", { type, payload })
      }
    } catch {}
  })
  win.on("closed", () => { try { offUpdater() } catch {} })
  return win
}

/* ---------- production guards ---------- */
// One instance only: two apps (or app + `bdcoder serve`) share ~/.bdcoder/sessions and
// their in-memory stores would silently overwrite each other's writes.
// The installed app and the dev app (npm run app) share this lock on purpose.
// The one started second used to vanish silently while the other window jumped
// to the front, which looked like "the other app keeps opening". It now says why.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.whenReady().then(() => {
    try {
      dialog.showMessageBoxSync({
        type: "info",
        title: "BDCoder AI is already open",
        message: "BDCoder AI is already open",
        detail: app.isPackaged
          ? "Another BDCoder AI window is running (maybe the dev version started with npm run app). Both use the same chats, so only one can run at a time. Close the other one first, then open this again."
          : "The installed BDCoder AI app is running. The dev version (npm run app) uses the same chats, so only one can run at a time. Close the installed app first, then start the dev version again.",
        buttons: ["OK"],
      })
    } catch {}
    app.quit()
  })
} else {
  app.on("second-instance", () => {
    // the window may be hidden in the tray: bring it back
    if (app.isReady()) showMainWindow()
  })

  // A crash must say so in the log instead of vanishing (the renderer logs via IPC).
  const crashLog = (what) => (e) => {
    try {
      const file = require("path").join(require("../core/util").homeDir(), "app-error.log")
      require("fs").appendFileSync(file, `[${new Date().toISOString()}] main ${what}: ${e && e.stack ? e.stack : e}\n\n`)
    } catch {}
    console.error(`[bdcoder] uncaught ${what}:`, e)
  }
  process.on("uncaughtException", crashLog("uncaughtException"))
  process.on("unhandledRejection", crashLog("unhandledRejection"))
}

app.whenReady().then(() => {
  if (!gotLock) return // the copy started second only shows its notice and quits
  // Guest pages in the browser dock are isolated: no popups and no navigation
  // outside normal web/about/file/data URLs.
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() !== "webview") return
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    const guard = (event, url) => { if (!WEBVIEW_URL.test(url)) event.preventDefault() }
    contents.on("will-navigate", guard)
    contents.on("will-redirect", guard)
  })
  // Provide the updater with a live "is any agent work active?" check so it can
  // refuse to install a restart while a run is in flight. The engine is owned by
  // backend.cjs, so ask it for the live engine each time (never cache a copy).
  updater.setBusyProvider(() => {
    try {
      const backend = require("./backend.cjs")
      const engine = backend.engine
      if (engine && typeof engine.runs === "object" && engine.runs) return engine.runs.size > 0
    } catch {}
    return false
  })
  // Production-only: start the stable-channel auto-updater and one quiet check
  // on startup. Dev mode never checks (enabled() is false there).
  if (updater.enabled()) {
    updater.startPeriodicCheck()
    setTimeout(() => updater.checkForUpdates({ silent: true }).catch(() => {}), 4000)
  }

  // file://HOST/... is a UNC path on Windows: loading it (a model-written
  // <img src="//host/x.png"> on this file:// page resolves to file://host/...)
  // makes Windows try SMB and leak the user's NTLM hash. Cancel every file:
  // request that names a host; the app's own file:///C:/... loads stay allowed.
  const blockUncFileRequests = (ses) => {
    try {
      ses.webRequest.onBeforeRequest({ urls: ["file://*/*"] }, (details, callback) => {
        callback({ cancel: isUncFileUrl(details.url) })
      })
    } catch {}
  }
  blockUncFileRequests(session.defaultSession)
  try { blockUncFileRequests(session.fromPartition("persist:vibecoder-browser")) } catch {}

  try {
    session.defaultSession.protocol.handle(visual.SCHEME, (request) => request.url === visual.FRAME_URL
      ? new Response(visual.framePage(), { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": visual.CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" } })
      : new Response("", { status: 404 }))
  } catch (e) { console.error("[bdcoder] previews are off:", e && e.message) }

  createWindow()
  createTray()
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showMainWindow()
  })
})

app.on("window-all-closed", () => {
  shutdownBackend()
  if (process.platform !== "darwin") app.quit()
})
