"use strict"
/**
 * Split view: the second chat of the window.
 *
 * It is the app's own page again, in a <webview> beside the first chat, so both
 * chats work on their own. Only a page the app asked for (openTicket) gets the
 * preload, once, and only in the app's own session: a web page in the browser
 * dock can never become a pane.
 */
const crypto = require("node:crypto")

let entry = ""
let ticket = ""
let attaching = false
let pane = null // webContents of the second chat
const listeners = new Set()

const alive = () => !!pane && !(pane.isDestroyed && pane.isDestroyed())
const current = () => (alive() ? pane : null)
const isPane = (wc) => !!wc && wc === current()
const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
const tell = () => { for (const fn of listeners) { try { fn(current()) } catch {} } }

/** The address of a new second chat. Good for one page. */
function openTicket({ id = "", dir = "" } = {}) {
  if (!entry) throw new Error("The split view needs the app window.")
  ticket = crypto.randomBytes(16).toString("hex")
  const q = new URLSearchParams({ pane: ticket })
  if (id) q.set("id", String(id))
  if (dir) q.set("dir", String(dir))
  return { url: `${entry}?${q}` }
}

/** will-attach-webview: true when this webview is the second chat (preferences are set here). */
function claim(webPreferences, params, preload) {
  const src = String((params && params.src) || "")
  if (!ticket || (params && params.partition) || !(src === `${entry}?pane=${ticket}` || src.startsWith(`${entry}?pane=${ticket}&`))) return false
  ticket = ""
  attaching = true
  Object.assign(webPreferences, { preload, nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false })
  return true
}

/** did-attach-webview: takes the page that claim() let in. */
function attached(guest, { host, openExternal, onReady } = {}) {
  if (!attaching || !guest || (host && guest.session !== host.session)) return false
  attaching = false
  pane = guest
  guest.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) openExternal(url); return { action: "deny" } })
  const stay = (e, url) => { if (url === guest.getURL()) return; e.preventDefault(); if (/^https?:/i.test(url)) openExternal(url) }
  guest.on("will-navigate", stay)
  guest.on("will-redirect", stay)
  guest.once("destroyed", () => { if (pane === guest) { pane = null; tell() } })
  if (onReady) onReady(guest)
  tell()
  return true
}

module.exports = { setEntry: (url) => { entry = url }, openTicket, claim, attached, current, isPane, onChange }
