"use strict"
// Split view, second chat only: this page is the right half of the window. Runs
// before the first paint. It shows no title bar and no sidebar, and it keeps its
// own open folder and model, so nothing here changes the chat on the left.
;(function () {
  var q
  try { q = new URLSearchParams(location.search) } catch (e) { return }
  if (!q.get("pane")) return
  document.documentElement.classList.add("pane-mode")
  window.vcPane = { id: q.get("id") || "", dir: q.get("dir") || "" }
  // key -> start value (null: starts empty; undefined: starts like the left chat)
  var own = { "vibecoder.activeProject": window.vcPane.dir || null, "vibecoder.model": undefined, "vibecoder.browser": null, "vibe.sidebarHidden": null }
  var has = function (k) { return Object.prototype.hasOwnProperty.call(own, k) }
  var P = Storage.prototype, get = P.getItem, set = P.setItem, del = P.removeItem
  P.getItem = function (k) { return this === localStorage && has(k) && own[k] !== undefined ? own[k] : get.call(this, k) }
  P.setItem = function (k, v) { if (this === localStorage && has(k)) own[k] = String(v); else set.call(this, k, v) }
  P.removeItem = function (k) { if (this === localStorage && has(k)) own[k] = null; else del.call(this, k) }
})()
