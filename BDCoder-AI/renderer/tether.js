"use strict"
// Tether chip in the composer: "VS Code connected" while an editor is attached
// to this app through the local bridge (core/bridge). Read-only status.
;(function () {
  const chip = () => document.getElementById("tether-chip")
  function apply(status) {
    const el = chip()
    if (!el) return
    const label = status && status.label
    el.hidden = !label
    if (label) {
      el.textContent = label
      const eds = (status.editors || []).map((e) => `${e.name}${e.active ? " (active)" : ""}`).join(", ")
      el.title = `Tether: ${eds}. Type @selection to send the editor's selection; edits can be accepted in the editor's diff view.`
    }
  }
  async function refresh() {
    try { if (window.vibe && typeof window.vibe.tetherStatus === "function") apply(await window.vibe.tetherStatus()) } catch {}
  }
  function start() {
    refresh()
    if (window.vibe && typeof window.vibe.onEvent === "function") {
      window.vibe.onEvent((ev) => {
        if (ev && ev.type === "tether.status") apply((ev.data && ev.data.status) || ev.status)
      })
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start)
  else start()
})()
