"use strict"
/**
 * One fixed Windows identity for the app, and shortcuts that always carry its icon.
 *
 * Why: the taskbar and the Start menu take the icon from the shortcut that has
 * the same identity (AppUserModelID) as the running window. With no identity
 * set, Electron made one up ("electron.app.BDCoder AI") plus a new random toast
 * id on every run, and wrote both into the Start menu shortcut at the first
 * notification, without an icon. So the icon showed at first and turned into a
 * blank page a little later, and Windows kept that blank page in its cache.
 *
 * Now: fixed ids, set before any window or notification; the shortcuts are
 * checked at every start and repaired only when something is missing; the icon
 * file is a copy in the app's data folder, so an update that is replacing the
 * program files can never leave Windows with a missing icon.
 */
const fs = require("node:fs")
const path = require("node:path")
const crypto = require("node:crypto")

const APP_ID = "ai.bdcoder.app"
const TOAST_CLSID = "{6B0C2F0E-5D1B-4C0B-9A57-3E1D8B7F42C6}"
const NAME = "BDCoder AI"

const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase()

/** Call before the first window and the first notification. */
function applyIdentity(app) {
  try { app.setAppUserModelId(APP_ID) } catch {}
  try { app.setToastActivatorCLSID(TOAST_CLSID) } catch {}
}

/** A copy of the icon outside the install folder; a changed icon gets a new name (no stale cache). */
function stableIcon(source, dataDir) {
  try {
    const data = fs.readFileSync(source)
    const file = path.join(dataDir, "icon", `bdcoder-${crypto.createHash("sha256").update(data).digest("hex").slice(0, 8)}.ico`)
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, data)
      fs.renameSync(temp, file)
    }
    return file
  } catch { return source }
}

/** Where our own shortcuts can be. */
function shortcutPlaces({ appData, desktop }) {
  const start = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", `${NAME}.lnk`)
  const pinned = path.join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")
  let pins = []
  try { pins = fs.readdirSync(pinned).filter((n) => /\.lnk$/i.test(n)).map((n) => path.join(pinned, n)) } catch {}
  return { start, others: [...pins, ...(desktop ? [path.join(desktop, `${NAME}.lnk`)] : [])] }
}

/**
 * Give our shortcuts the app's identity and icon. Only shortcuts that open this
 * very program without arguments are touched (never the CLI's, never another
 * app's), and only when something differs. Returns the files it wrote.
 */
function repairShortcuts({ shell, exe, icon, places }) {
  const want = { appUserModelId: APP_ID, toastActivatorClsid: TOAST_CLSID, icon, iconIndex: 0 }
  const wrote = []
  for (const file of [places.start, ...places.others]) {
    try {
      if (!fs.existsSync(file)) {
        // Electron would make this one itself at the first notification, without an icon.
        if (file === places.start && shell.writeShortcutLink(file, "create", { target: exe, description: NAME, ...want })) wrote.push(file)
        continue
      }
      const now = shell.readShortcutLink(file)
      if (!same(now.target, exe) || String(now.args || "").trim()) continue
      if (same(now.appUserModelId, APP_ID) && same(now.toastActivatorClsid, TOAST_CLSID) && same(now.icon, icon) && !now.iconIndex) continue
      if (shell.writeShortcutLink(file, "update", { target: exe, ...want })) wrote.push(file)
    } catch {}
  }
  return wrote
}

/** The window itself also names its icon, so the taskbar never depends on a shortcut alone. */
function identifyWindow(win, { exe, icon }) {
  try { win.setAppDetails({ appId: APP_ID, appIconPath: icon, appIconIndex: 0, relaunchCommand: `"${exe}"`, relaunchDisplayName: NAME }) } catch {}
}

module.exports = { APP_ID, TOAST_CLSID, applyIdentity, stableIcon, shortcutPlaces, repairShortcuts, identifyWindow }
