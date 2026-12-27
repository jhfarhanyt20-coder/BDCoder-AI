"use strict"
/**
 * The small arrow beside the settings button: there only when a new version is
 * out. One click downloads it (the ring shows how far), installs it and opens
 * the app again. Work that is running is never cut: the install waits for it.
 * Settings > App Updates keeps its own steps.
 */
;(() => {
  const btn = document.getElementById("btn-update")
  const api = window.vibe
  if (!btn || !api || !api.onAppUpdateEvent || window.vcPane) return
  const ring = btn.querySelector("circle")
  const RETRY_MS = 1500
  const TYPING_MS = 8000

  let state = "none" // none, available, ready
  let version = ""
  let manual = false
  let going = false // the user has clicked
  let installing = false
  let percent = 0
  let lastKey = 0

  document.addEventListener("keydown", () => { lastKey = Date.now() }, true)

  function paint(text) {
    btn.hidden = state === "none"
    btn.classList.toggle("going", going)
    ring.style.strokeDashoffset = String(100 - (going ? Math.max(percent, 3) : 0))
    const v = version ? ` to v${version}` : ""
    const label = text || (going ? `Downloading the update… ${percent}%` : manual ? `Get the update${v}` : `Update${v} and restart`)
    btn.title = label
    btn.setAttribute("aria-label", label)
  }

  function fail(message) {
    going = false
    installing = false
    percent = 0
    paint()
    if (typeof showError === "function") showError("The update did not work", message || "Click the arrow to try again.")
  }

  async function install() {
    if (installing) return
    installing = true
    percent = 100
    let quiet = 0
    while (going) {
      // two quiet looks in a row: a queued message may start right after a run
      let busy = true
      try { const s = await api.appUpdateStatus(); busy = !!(s && s.data && s.data.busy) } catch { busy = false }
      quiet = busy || Date.now() - lastKey < TYPING_MS ? 0 : quiet + 1
      if (quiet >= 2) {
        paint("Installing the update…")
        const r = await api.installAppUpdate().catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
        if (r && r.ok) return // the app closes now
        if (!r || !r.busy) return fail(r && r.error)
        quiet = 0
      }
      paint(busy ? "Ready. Installs when the running work is finished." : "Installing in a moment…")
      await new Promise((done) => setTimeout(done, RETRY_MS))
    }
    installing = false
  }

  btn.addEventListener("click", async () => {
    if (going) return
    if (manual) { api.downloadAppUpdate().catch(() => {}); return } // macOS and Linux: opens the release page
    going = true
    if (state === "ready") return install()
    percent = 0
    paint()
    try {
      const r = await api.downloadAppUpdate()
      if (going && (!r || r.ok === false)) fail(r && r.error)
    } catch (e) { if (going) fail(String((e && e.message) || e)) }
  })

  function apply(type, p) {
    p = p || {}
    if (type === "update-available") {
      if (state === "ready" && p.version === version) return
      state = "available"
      version = p.version || version
      manual = !!p.manual
    } else if (type === "download-progress") {
      percent = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)))
      if (state === "none") state = "available"
    } else if (type === "update-downloaded") {
      state = "ready"
      version = p.version || version
      if (going) { percent = 100; paint(); install(); return }
    } else if (type === "update-not-available") {
      if (going) return
      state = "none"
    } else if (type === "error" || type === "update-cancelled") {
      if (going && !installing) return fail(p.message)
      return
    } else return
    if (!installing) paint()
  }

  api.onAppUpdateEvent((ev) => { if (ev && ev.type) apply(ev.type, ev.payload) })
  // the check may have ended before this page was ready
  Promise.resolve(api.appUpdateStatus ? api.appUpdateStatus() : null).then((r) => {
    const s = r && r.data
    if (s && s.state && state === "none") apply(s.state, s.payload)
  }).catch(() => {})
  paint()
})()
