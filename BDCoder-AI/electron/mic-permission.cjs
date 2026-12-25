"use strict"
/**
 * Microphone for voice input: only the app's own page (and its second chat), only audio, and only
 * when the page asks (the renderer asks after the mic button is pressed).
 * Every other permission request stays denied, as before.
 */
function isAppMic(win, wc, permission, url, mediaTypes, appEntry, alsoApp) {
  if (permission !== "media") return false
  if (!win || win.isDestroyed?.() || (wc !== win.webContents && !(alsoApp && alsoApp(wc)))) return false
  const from = String(url || "")
  if (!appEntry || !(from === appEntry || from.startsWith(appEntry + "#") || from.startsWith(appEntry + "?"))) return false
  const types = Array.isArray(mediaTypes) ? mediaTypes : mediaTypes ? [mediaTypes] : []
  return types.length > 0 && types.every((t) => t === "audio")
}
function requestHandler(win, appEntry, alsoApp) {
  return (wc, permission, callback, details = {}) => callback(isAppMic(win, wc, permission, details.requestingUrl, details.mediaTypes, appEntry, alsoApp))
}
function checkHandler(win, appEntry, alsoApp) {
  return (wc, permission, origin, details = {}) => isAppMic(win, wc, permission, details.requestingUrl || origin, details.mediaType, appEntry, alsoApp)
}
module.exports = { isAppMic, requestHandler, checkHandler }
