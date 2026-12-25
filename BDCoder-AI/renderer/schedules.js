"use strict"
/**
 * Schedules page: run a task (or a Facebook post) by itself at a set time.
 * The left-bar "Schedules" button opens it in the hub (like Connectors), with
 * its own Back button. The engine keeps and runs the schedules
 * (core/schedules.js); this page lists, adds, edits and starts them.
 */
;(function () {
  const $ = (id) => document.getElementById(id)
  const unwrap = (r) => (r && typeof r === "object" && "ok" in r ? (r.ok ? r.data : Promise.reject(new Error(r.error || "Failed"))) : r)
  const api = (name, arg) => Promise.resolve(window.vibe && typeof window.vibe[name] === "function" ? window.vibe[name](arg) : Promise.reject(new Error("Schedules need the BDCoder app."))).then(unwrap)
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n }
  const KIND_LABEL = { task: "Task", facebook_post: "Facebook post", youtube_upload: "YouTube upload" }
  const KIND_ICON = { task: "clock", facebook_post: "users", youtube_upload: "camera" }
  const STATUS_LABEL = { ok: "Done", failed: "Failed", skipped: "Skipped" }
  const YOUTUBE_SOON = "Connect YouTube first (coming soon)."

  let list = []
  let editing = null // the schedule being edited (null = new)
  let kind = "task"
  let images = []
  const extraDirs = new Set()
  const openHistory = new Set()

  const pad = (n) => String(n).padStart(2, "0")
  function whenAt(t) {
    if (t == null || t === "") return "—"
    const d = new Date(typeof t === "number" ? t : Date.parse(t))
    if (isNaN(d)) return "—"
    const now = new Date()
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate())
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const diff = Math.round((day - today) / 86400000)
    const clock = `${d.getHours()}:${pad(d.getMinutes())}`
    if (diff === 0) return `Today ${clock}`
    if (diff === 1) return `Tomorrow ${clock}`
    if (diff === -1) return `Yesterday ${clock}`
    return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${clock}`
  }
  const baseName = (dir) => String(dir || "").split(/[\\/]/).filter(Boolean).pop() || String(dir || "")

  function showError(msg) { const e = $("sc-error"); if (!e) return; e.textContent = msg || ""; e.hidden = !msg }
  function formError(msg) { const e = $("sc-form-error"); e.textContent = msg || ""; e.hidden = !msg }

  /* ---------------- list ---------------- */
  async function load() {
    try {
      const data = await api("schedulesList")
      list = Array.isArray(data && data.schedules) ? data.schedules : []
      showError("")
    } catch (e) { showError(String((e && e.message) || e)) }
    render()
    paintMarks()
  }

  /* ---------------- sidebar marks ---------------- */
  // Without these nobody can tell a schedule is set: the Schedules button shows
  // how many are on (and a pulsing dot while one runs), and every workspace
  // with a schedule gets a small clock with its next run.
  const dirKey = (d) => String(d || "").replace(/[\\/]+$/, "").toLowerCase()
  function paintMarks() {
    const on = list.filter((s) => s.enabled)
    const running = list.some((s) => s.running)
    const btn = $("btn-schedules")
    if (btn) {
      let count = btn.querySelector(".sc-count")
      if (!count) { count = el("span", "sc-count"); btn.appendChild(count) }
      count.textContent = on.length ? String(on.length) : ""
      count.hidden = !on.length
      btn.classList.toggle("sc-running", running)
      const next = on.filter((s) => s.nextRunAt != null).sort((a, b) => a.nextRunAt - b.nextRunAt)[0]
      btn.title = running ? "A schedule is running now"
        : next ? `${on.length} schedule${on.length === 1 ? "" : "s"} on · next: ${next.name}, ${whenAt(next.nextRunAt)}`
        : "Run tasks by themselves at set times"
    }
    const byDir = new Map()
    for (const s of on) {
      const k = dirKey(s.dir)
      const prev = byDir.get(k)
      if (!prev || (s.nextRunAt != null && (prev.nextRunAt == null || s.nextRunAt < prev.nextRunAt))) byDir.set(k, s)
    }
    const markRow = (host, dir) => {
      if (!host) return
      let m = host.querySelector(":scope > .sc-mark")
      const s = byDir.get(dirKey(dir))
      if (!s) { if (m) m.remove(); return }
      if (!m) { m = el("span", "sc-mark", "⏰"); const acts = host.querySelector(":scope > .ws-acts"); host.insertBefore(m, acts || null) }
      m.title = `Schedule: ${s.name}, next ${whenAt(s.nextRunAt)}`
    }
    marking = true
    try {
      for (const li of document.querySelectorAll("#workspace-list > li[data-dir]")) markRow(li, li.dataset.dir)
      const head = $("workspace-name")
      if (head && typeof projectDir !== "undefined") markRow(head, projectDir)
    } finally { marking = false }
  }
  let marking = false
  function watchMarks() {
    // The workspace list is rebuilt often: put the clocks back each time.
    const again = () => { if (!marking) paintMarks() }
    for (const id of ["workspace-list", "workspace-name"]) {
      const n = $(id)
      if (n && typeof MutationObserver === "function") new MutationObserver(again).observe(n, { childList: true, characterData: true, subtree: id === "workspace-name" })
    }
  }

  /* ---------------- notifications ---------------- */
  // A scheduled run happens while nobody watches: say when it starts and when
  // it ends, and keep the toast in the notification centre (not closed after 3 s).
  function tell(title, body, sid, chime = true) {
    if (window.vcPane) return // the left half tells it
    try {
      if (typeof notificationsEnabled === "function" && !notificationsEnabled()) return
      const away = typeof appIsInBackground === "function" ? appIsInBackground() : true
      if (away && window.vibe && typeof window.vibe.notify === "function") Promise.resolve(window.vibe.notify({ title, body: body || "", sessionID: sid || null, silent: true, keep: true })).catch(() => {})
      if (chime && typeof playChime === "function") playChime()
    } catch {}
  }

  function badge(text, tone) { const b = el("span", "cn-badge" + (tone ? " " + tone : ""), text); return b }

  function render() {
    const box = $("sc-list")
    if (!box) return
    box.replaceChildren(...list.map(card))
    $("sc-empty").hidden = list.length > 0 || !$("sc-form").hidden
    if (window.VcIcons) box.querySelectorAll(".cn-logo[data-vc-icon]").forEach((n) => window.VcIcons.set(n, n.dataset.vcIcon))
  }

  function card(s) {
    const c = el("div", "cn-card sc-card" + (s.enabled ? "" : " off"))
    c.dataset.id = s.id
    const head = el("div", "cn-head")
    const logo = el("span", "cn-logo")
    logo.dataset.vcIcon = KIND_ICON[s.kind] || "clock"
    logo.setAttribute("aria-hidden", "true")
    const titles = el("div", "cn-titles")
    titles.append(el("div", "cn-name", s.name), el("div", "cn-sub", `${KIND_LABEL[s.kind] || s.kind} · ${s.whenText || ""}`))
    const tog = el("div", "toggle" + (s.enabled ? " on" : ""))
    tog.setAttribute("role", "switch")
    tog.setAttribute("tabindex", "0")
    tog.setAttribute("aria-checked", String(!!s.enabled))
    tog.title = s.enabled ? "On: runs at its time" : "Off: does not run by itself"
    const flip = async () => {
      tog.classList.add("busy")
      try { await api("scheduleToggle", { id: s.id, enabled: !s.enabled }); await load() }
      catch (e) { showError(String((e && e.message) || e)); tog.classList.remove("busy") }
    }
    tog.addEventListener("click", flip)
    tog.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); flip() } })
    head.append(logo, titles, tog)
    c.append(head)

    const badges = el("div", "sc-badges")
    if (s.running) badges.append(badge("Running"))
    if (s.needsAnswer) badges.append(badge("Needs your answer", "warn"))
    if (s.kind === "facebook_post" && !(s.facebook && s.facebook.approvedHash)) badges.append(badge("Not approved", "bad"))
    if (s.kind === "youtube_upload") badges.append(badge("Coming soon", "muted"))
    if (!s.enabled) badges.append(badge("Off", "muted"))
    if (badges.childElementCount) c.append(badges)

    const meta = el("div", "sc-meta")
    const next = el("div")
    next.append(el("div", "sc-meta-k", "Next run"), el("div", "sc-meta-v", s.enabled ? whenAt(s.nextRunAt) : "—"))
    const last = el("div")
    const lr = s.lastRun
    const lastV = el("div", "sc-meta-v" + (lr ? ` sc-status-${lr.status}` : ""), lr ? `${STATUS_LABEL[lr.status] || lr.status}${lr.late ? " (late)" : ""} · ${whenAt(lr.at)}` : "Not run yet")
    last.append(el("div", "sc-meta-k", "Last run"), lastV)
    meta.append(next, last)
    c.append(meta)
    if (lr && lr.summary) c.append(el("div", "sc-summary", lr.summary))
    if (s.kind === "youtube_upload") c.append(el("div", "sc-summary", s.notReady || YOUTUBE_SOON))
    c.append(el("div", "sc-summary", baseName(s.dir)))

    const acts = el("div", "cn-actions")
    const run = el("button", "save-btn", "Run now")
    run.type = "button"
    run.disabled = !!s.running || s.runnable === false
    if (s.runnable === false) run.title = s.notReady || YOUTUBE_SOON
    run.addEventListener("click", async () => {
      run.disabled = true
      run.textContent = "Starting…"
      try { await api("scheduleRun", { id: s.id }); setTimeout(load, 600) }
      catch (e) { showError(String((e && e.message) || e)); run.disabled = false; run.textContent = "Run now" }
    })
    const edit = el("button", "save-btn", "Edit")
    edit.type = "button"
    edit.addEventListener("click", () => openForm(s))
    const hist = el("button", "save-btn", openHistory.has(s.id) ? "Hide history" : "History")
    hist.type = "button"
    const del = el("button", "save-btn", "Delete")
    del.type = "button"
    del.addEventListener("click", async () => {
      const ok = typeof showConfirm === "function"
        ? await showConfirm(`Delete the schedule "${s.name}"? Its chats stay; it will not run again.`, "Delete schedule", "Delete")
        : false
      if (!ok) return
      try { await api("scheduleDelete", { id: s.id }); openHistory.delete(s.id); await load() } catch (e) { showError(String((e && e.message) || e)) }
    })
    acts.append(run, edit, hist, del)
    c.append(acts)

    const histBox = el("div", "sc-history")
    histBox.hidden = !openHistory.has(s.id)
    if (!histBox.hidden) fillHistory(s, histBox)
    hist.addEventListener("click", () => {
      if (openHistory.has(s.id)) { openHistory.delete(s.id); histBox.hidden = true; hist.textContent = "History"; return }
      openHistory.add(s.id); histBox.hidden = false; hist.textContent = "Hide history"
      fillHistory(s, histBox)
    })
    c.append(histBox)
    return c
  }

  async function fillHistory(s, box) {
    let runs = Array.isArray(s.runs) ? s.runs : []
    try { const data = await api("scheduleHistory", { id: s.id }); if (Array.isArray(data && data.runs)) runs = data.runs } catch {}
    if (!runs.length) { box.replaceChildren(el("div", "sc-history-empty", "No runs yet.")); return }
    box.replaceChildren(...runs.slice(0, 20).map((r) => {
      const b = el("button", "sc-run")
      b.type = "button"
      b.append(el("span", `sc-run-when sc-status-${r.status}`, `${STATUS_LABEL[r.status] || r.status}${r.late ? " (late)" : ""} · ${whenAt(r.at)}`), el("span", "sc-run-text", r.summary || ""))
      if (r.sessionId) { b.title = "Open this run's chat"; b.addEventListener("click", () => openChat(s.dir, r.sessionId)) }
      else b.disabled = true
      return b
    }))
  }

  async function openChat(dir, sid) {
    if (window.VibeHub) window.VibeHub.back()
    try {
      if (dir && typeof addWorkspace === "function" && (typeof projectDir === "undefined" || projectDir !== dir)) await addWorkspace({ directory: dir, name: baseName(dir) })
    } catch {}
    if (typeof openSession === "function") openSession(sid)
  }

  /* ---------------- form ---------------- */
  function modelRows() {
    const models = typeof state !== "undefined" && Array.isArray(state.models) ? state.models : []
    const custom = new Map(((typeof providerState !== "undefined" && providerState && providerState.list) || []).map((p) => [p.id, p]))
    // The composer's model list: the same rows the model picker offers.
    return models.filter((m) => {
      const cp = custom.get(m.providerID)
      if (cp) return !cp.disabled && (cp.models || []).some((x) => String(x.id) === String(m.id))
      return !!m.isBuiltin && !!m.hasKey
    })
  }
  function fillModels(selected) {
    const sel = $("sc-model")
    const opts = [el("option", null, "Default model (picked in the chat)")]
    opts[0].value = ""
    const custom = new Map(((typeof providerState !== "undefined" && providerState && providerState.list) || []).map((p) => [p.id, p]))
    let found = !selected
    for (const m of modelRows()) {
      const key = `${m.providerID}/${m.id}`
      const provider = m.providerID === "group" ? "Fallback model" : ((custom.get(m.providerID) || {}).name || m.providerID)
      const label = typeof modelDisplayLabel === "function" ? modelDisplayLabel(key) : m.id
      const o = el("option", null, m.providerID === "group" ? provider : `${label} · ${provider}`)
      o.value = key
      if (key === selected) found = true
      opts.push(o)
    }
    if (!found) { const o = el("option", null, `${selected} (not in the list now)`); o.value = selected; opts.push(o) }
    sel.replaceChildren(...opts)
    sel.value = selected || ""
  }
  function fillDirs(selected) {
    const sel = $("sc-dir")
    const dirs = []
    const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d) }
    add(selected)
    try { if (typeof projectDir !== "undefined") add(projectDir) } catch {}
    try { if (typeof workspaces !== "undefined" && Array.isArray(workspaces)) for (const w of workspaces) add(w.dir) } catch {}
    for (const d of extraDirs) add(d)
    if (!dirs.length) { const o = el("option", null, "Choose a folder…"); o.value = ""; sel.replaceChildren(o); return }
    sel.replaceChildren(...dirs.map((d) => { const o = el("option", null, `${baseName(d)} — ${d}`); o.value = d; return o }))
    sel.value = selected || dirs[0]
  }
  function setKind(k) {
    kind = k
    document.querySelectorAll("#sc-kinds .sc-kind").forEach((b) => {
      const on = b.dataset.kind === k
      b.classList.toggle("active", on)
      b.setAttribute("aria-checked", String(on))
    })
    document.querySelectorAll("#sc-form .sc-kind-fields").forEach((f) => { f.hidden = f.dataset.for !== k })
    const save = $("sc-save")
    save.disabled = k === "youtube_upload"
    save.title = k === "youtube_upload" ? YOUTUBE_SOON : ""
    save.textContent = k === "facebook_post" ? "Approve this post and save" : "Save"
    formError("")
  }
  function setWhen(type) {
    $("sc-when").value = type
    $("sc-time").hidden = !(type === "daily" || type === "weekly")
    $("sc-at").hidden = type !== "once"
    $("sc-hours-wrap").hidden = type !== "interval"
    $("sc-days").hidden = type !== "weekly"
  }
  function setDays(days) {
    const set = new Set(days || [])
    document.querySelectorAll("#sc-days .sc-day").forEach((b) => b.classList.toggle("active", set.has(Number(b.dataset.day))))
  }
  function pickedDays() { return [...document.querySelectorAll("#sc-days .sc-day.active")].map((b) => Number(b.dataset.day)) }
  function localInput(t) {
    const d = new Date(t)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  function renderImages() {
    $("sc-fb-images").textContent = images.length ? images.join(", ") : "No images"
    $("sc-fb-clear").hidden = !images.length
  }

  function openForm(s) {
    editing = s || null
    const f = $("sc-form")
    $("sc-form-title").textContent = s ? `Edit "${s.name}"` : "New schedule"
    $("sc-name").value = s ? s.name : ""
    fillDirs(s ? s.dir : "")
    fillModels(s ? s.model : "")
    $("sc-access").value = s ? s.access : "ask"
    const w = (s && s.when) || { type: "daily", time: "09:00" }
    setWhen(w.type)
    $("sc-time").value = w.time || "09:00"
    setDays(w.type === "weekly" ? w.days : [1, 2, 3, 4, 5])
    $("sc-at").value = w.type === "once" && w.at ? localInput(Date.parse(w.at)) : localInput(Date.now() + 3600000)
    $("sc-hours").value = w.type === "interval" ? String(w.hours) : "3"
    $("sc-prompt").value = s && s.kind === "task" ? s.prompt || "" : ""
    const fb = (s && s.facebook) || {}
    $("sc-fb-page").value = fb.pageId || ""
    $("sc-fb-page-name").value = fb.pageName || ""
    $("sc-fb-message").value = fb.message || ""
    images = Array.isArray(fb.images) ? fb.images.slice() : []
    renderImages()
    const yt = (s && s.youtube) || {}
    $("sc-yt-title").value = yt.title || ""
    $("sc-yt-description").value = yt.description || ""
    $("sc-yt-video").value = yt.video || ""
    // The kind of a saved schedule stays; a new one starts as a task.
    document.querySelectorAll("#sc-kinds .sc-kind").forEach((b) => { b.disabled = !!s && b.dataset.kind !== s.kind })
    setKind(s ? s.kind : "task")
    f.hidden = false
    $("sc-top").hidden = true
    $("sc-empty").hidden = true
    if (typeof loadModels === "function" && !modelRows().length) loadModels().then(() => fillModels($("sc-model").value)).catch(() => {})
    $("sc-name").focus()
  }
  function closeForm() {
    editing = null
    $("sc-form").hidden = true
    $("sc-top").hidden = false
    formError("")
    render()
  }

  function collect() {
    const type = $("sc-when").value
    const when = { type }
    if (type === "daily" || type === "weekly") when.time = $("sc-time").value
    if (type === "weekly") when.days = pickedDays()
    if (type === "once") { const t = Date.parse($("sc-at").value); when.at = Number.isFinite(t) ? new Date(t).toISOString() : "" }
    if (type === "interval") {
      when.hours = Number($("sc-hours").value)
      // Keep the rhythm of an edited interval; a new one starts counting now.
      if (editing && editing.when && editing.when.type === "interval") when.startAt = editing.when.startAt
    }
    const s = { kind, name: $("sc-name").value.trim(), dir: $("sc-dir").value, model: $("sc-model").value, access: $("sc-access").value, when }
    // A one-time schedule that already ran turns itself off; giving it a new time turns it on again.
    if (editing) { s.id = editing.id; s.enabled = editing.enabled !== false || (type === "once" && !!editing.lastRun) }
    if (kind === "task") s.prompt = $("sc-prompt").value
    if (kind === "facebook_post") s.facebook = { pageId: $("sc-fb-page").value.trim(), pageName: $("sc-fb-page-name").value.trim(), message: $("sc-fb-message").value, images: images.slice() }
    if (kind === "youtube_upload") s.youtube = { title: $("sc-yt-title").value, description: $("sc-yt-description").value, video: $("sc-yt-video").value }
    return s
  }

  async function save(e) {
    if (e) e.preventDefault()
    if (kind === "youtube_upload") return formError(YOUTUBE_SOON)
    const s = collect()
    if (!s.name) return formError("Give the schedule a name.")
    if (!s.dir) return formError("Choose a project folder.")
    if (s.when.type === "weekly" && !s.when.days.length) return formError("Pick at least one day.")
    const b = $("sc-save")
    b.disabled = true
    try {
      const res = await api("scheduleSave", { schedule: s, approve: kind === "facebook_post" })
      if (res && res.cancelled) { formError("Not saved: the post was not approved."); return }
      closeForm()
      await load()
    } catch (err) { formError(String((err && err.message) || err)) }
    finally { b.disabled = kind === "youtube_upload" }
  }

  /* ---------------- events ---------------- */
  function pageVisible() {
    const page = document.querySelector('#settings-content .s-page[data-page="schedules"]')
    const s = $("settings")
    return !!page && !page.hidden && !!s && !s.hidden
  }
  function onEvent(ev) {
    const type = ev && ev.type
    if (typeof type !== "string" || !type.startsWith("schedule.")) return
    const d = ev.data || ev
    const sid = d.sessionID || ev.sessionID || null
    if (type === "schedule.started") {
      tell(`⏰ Schedule started: ${d.name || ""}`, d.late ? "It was missed while BDCoder was closed, so it runs now." : "Working in its own chat. You get a note when it is done.", sid, false)
      try { if (typeof projectDir !== "undefined" && projectDir && d.directory === projectDir && typeof refreshSessions === "function") refreshSessions() } catch {}
    } else if (type === "schedule.waiting") {
      tell(`Schedule "${d.name || ""}" needs your answer`, "Open its chat to answer and let it go on.", sid)
    } else if (type === "schedule.finished") {
      const ok = d.status === "ok"
      const title = ok ? `Schedule done: ${d.name || ""}` : d.status === "skipped" ? `Schedule skipped: ${d.name || ""}` : `Schedule failed: ${d.name || ""}`
      tell((ok ? "✅ " : "⚠ ") + title, d.summary || "", sid)
      try { if (typeof projectDir !== "undefined" && projectDir && typeof refreshSessions === "function") refreshSessions() } catch {}
    }
    if ($("sc-form").hidden) load()
    else { list = list.map((s) => s.id === d.scheduleId ? { ...s, running: type === "schedule.started" } : s); paintMarks() }
  }

  function start() {
    if (!$("sc-list")) return
    const nav = document.querySelector('.settings-nav .nav-item[data-page="schedules"]')
    if (nav) nav.addEventListener("click", () => { if ($("sc-form").hidden) load() })
    $("sc-new").addEventListener("click", () => openForm(null))
    $("sc-cancel").addEventListener("click", closeForm)
    $("sc-form").addEventListener("submit", save)
    document.querySelectorAll("#sc-kinds .sc-kind").forEach((b) => b.addEventListener("click", () => { if (!b.disabled) setKind(b.dataset.kind) }))
    document.querySelectorAll("#sc-days .sc-day").forEach((b) => b.addEventListener("click", () => b.classList.toggle("active")))
    $("sc-when").addEventListener("change", () => setWhen($("sc-when").value))
    $("sc-dir-pick").addEventListener("click", async () => {
      try {
        const r = await api("schedulePick", { kind: "folder" })
        if (r && r.directory) { extraDirs.add(r.directory); fillDirs(r.directory) }
      } catch (e) { formError(String((e && e.message) || e)) }
    })
    $("sc-fb-add").addEventListener("click", async () => {
      try {
        const r = await api("schedulePick", { kind: "images", dir: $("sc-dir").value })
        for (const f of (r && r.files) || []) if (!images.includes(f)) images.push(f)
        renderImages()
      } catch (e) { formError(String((e && e.message) || e)) }
    })
    $("sc-fb-clear").addEventListener("click", () => { images = []; renderImages() })
    // Images belong to one project: a new folder starts with none.
    $("sc-dir").addEventListener("change", () => { if (images.length) { images = []; renderImages() } })
    if (window.vibe && typeof window.vibe.onEvent === "function") window.vibe.onEvent(onEvent)
    // Keep the list and the sidebar marks fresh: schedules can be added from the
    // CLI or another window, and "Today/Tomorrow" changes at midnight.
    watchMarks()
    load()
    setInterval(() => { if ($("sc-form").hidden) load() }, 20000)
    window.addEventListener("focus", () => { if ($("sc-form").hidden) load() })
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start)
  else start()
})()
