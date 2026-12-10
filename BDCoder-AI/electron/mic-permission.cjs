"use strict"
/**
 * Microphone for voice input: only the app's own page, only audio, and only
 * when the page asks (the renderer asks after the mic button is pressed).
 * Every other permission request stays denied, as before.
 */
function isAppMic(win, wc, permission, url, mediaTypes, appEntry) {
  if (permission !== "media") return false
  if (!win || win.isDestroyed?.() || wc !== win.webContents) return false
  const from = String(url || "")
  if (!appEntry || !(from === appEntry || from.startsWith(appEntry + "#") || from.startsWith(appEntry + "?"))) return false
  const types = Array.isArray(mediaTypes) ? mediaTypes : mediaTypes ? [mediaTypes] : []
  return types.length > 0 && types.every((t) => t === "audio")
}
function requestHandler(win, appEntry) {
  return (wc, permission, callback, details = {}) => callback(isAppMic(win, wc, permission, details.requestingUrl, details.mediaTypes, appEntry))
}
function checkHandler(win, appEntry) {
  return (wc, permission, origin, details = {}) => isAppMic(win, wc, permission, details.requestingUrl || origin, details.mediaType, appEntry)
}
module.exports = { isAppMic, requestHandler, checkHandler }
