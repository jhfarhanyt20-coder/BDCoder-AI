"use strict"
/**
 * Split view: two chats side by side in one window, both working on their own.
 *
 * The right half is this same page again (electron/pane.cjs). The page on the left
 * owns the sidebar, the title bar and the split; the two halves talk through
 * vibe.panePost / vibe.onPane. The half used last has the focus: a chat picked in
 * the sidebar, or New task, opens there. A chat is never open in both halves.
 */
;(() => {
  if (typeof vibe === "undefined" || typeof vibe.panePost !== "function") return
  const $ = (id) => document.getElementById(id)
  const post = (m) => Promise.resolve(vibe.panePost(m)).catch(() => {})
  const pause = (ms) => new Promise((r) => setTimeout(r, ms))
  const nameOf = (dir) => String(dir || "").split(/[\\/]/).filter(Boolean).pop() || ""
  // what this half has open now
  const mine = () => {
    const id = state.activeSessionID || ""
    const s = id && state.sessions.find((x) => x.id === id)
    return { id, title: (s && s.title) || (id ? "New session" : "New task"), dir: projectDir || "", running: !!state.running }
  }

  // Settings are shared by both halves: follow what the other one changed.
  window.addEventListener("storage", (e) => {
    try {
      if (e.key === THEME_KEY) applyTheme(e.newValue, false)
      else if (e.key === FONT_KEY) applyFontScale(e.newValue, false)
      else if (e.key === CHAT_FONT_KEY) applyChatFontScale(e.newValue, false)
      else if (e.key === WS_KEY && e.newValue) { workspaces = JSON.parse(e.newValue); renderWorkspaces() }
    } catch {}
  })

  /* ================= the right half ================= */
  if (window.vcPane) {
    const pane = window.vcPane
    pane.post = post
    // these belong to the window: the left page opens them
    pane.settings = () => { setTimeout(() => post({ type: "settings", page: document.querySelector(".settings-nav .nav-item.active")?.dataset.page || "" }), 0) }
    pane.browser = (url) => post({ type: "browser", url: url || "" })
    const openChat = (id, dir) => (window.vcSidebar ? window.vcSidebar.openChatIn(dir, id) : openSession(id))
    vibe.onPane(async (m) => {
      if (m.type === "open") await openChat(m.id, m.dir)
      else if (m.type === "new") {
        const ws = m.dir && m.dir !== projectDir && workspaces.find((w) => w.dir === m.dir)
        if (ws) await selectWorkspace(ws)
        await newTask()
      } else if (m.type === "closing") {
        saveComposerDraft()
        post({ type: "bye", queue: queuedPrompts.splice(0) })
      }
      if (m.type === "open" || m.type === "new" || m.type === "focus") $("input")?.focus()
      tell()
    })
    let last = ""
    const tell = () => { const now = JSON.stringify(mine()); if (now !== last) { last = now; post({ type: "state", ...JSON.parse(now) }) } }
    const focused = () => post({ type: "focus" })
    window.addEventListener("focus", focused)
    document.addEventListener("pointerdown", focused, true)
    document.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = String(e.key).toLowerCase()
      const panel = e.shiftKey && { l: "toggle", e: "files", g: "changes" }[key]
      if (panel) { e.preventDefault(); e.stopPropagation(); post({ type: "panel", name: panel }) }
      else if (!e.shiftKey && key === "\\") { e.preventDefault(); post({ type: "toggle" }) }
    }, true)
    Promise.resolve(window.vcProjectReady).then(async () => {
      if (pane.id) await openChat(pane.id, pane.dir)
      $("input")?.focus()
      post({ type: "ready" })
      tell()
      setInterval(tell, 400)
    })
    return
  }

  /* ================= the left half: owns the split ================= */
  const RATIO_KEY = "vibecoder.splitRatio"
  const main = $("main"), shell = main && main.closest(".shell")
  if (!main || !shell) return
  let box = null, bar = null, webview = null, leftHead = null, rightHead = null
  let other = null // the right chat: { id, title, dir, running }
  let side = "left", ready = false, waiting = null, timer = null, bye = null
  let ratio = Number(localStorage.getItem(RATIO_KEY)) || 0.5
  const on = () => !!box

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n }
  function head(onClose, tip) {
    const h = el("div", "split-head")
    const dot = el("span", "split-dot"), title = el("span", "split-title"), dir = el("span", "split-dir")
    const x = el("button", "split-x")
    x.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
    x.type = "button"; x.title = tip; x.setAttribute("aria-label", tip)
    x.onclick = (e) => { e.stopPropagation(); onClose() }
    h.append(dot, title, dir, x)
    h.fill = (s, active) => {
      if (title.textContent !== s.title) title.textContent = title.title = s.title
      const folder = nameOf(s.dir)
      if (dir.textContent !== folder) { dir.textContent = folder; dir.title = s.dir }
      h.classList.toggle("is-running", !!s.running)
      h.classList.toggle("on", active)
    }
    return h
  }
  function paint() {
    if (!on()) return
    leftHead.fill(mine(), side === "left")
    rightHead.fill(other, side === "right")
    main.classList.toggle("split-on", side === "left")
    box.classList.toggle("split-on", side === "right")
  }
  function focusSide(s, andType) {
    if (!on()) return
    side = s
    if (andType) { if (s === "right") { webview.focus(); post({ type: "focus" }) } else { window.focus(); $("input")?.focus() } }
    paint()
  }
  function setRatio(r) {
    const w = main.getBoundingClientRect().width + (box ? box.getBoundingClientRect().width : 0)
    const least = w > 0 ? Math.min(0.5, 320 / w) : 0.3
    ratio = Math.min(1 - least, Math.max(least, r))
    shell.style.setProperty("--split-left", String(ratio))
    shell.style.setProperty("--split-right", String(1 - ratio))
  }
  function toPane(m) { if (ready) post(m); else waiting = m }

  /** The left half goes to the empty New task screen (its chat keeps working). */
  function blankLeft() {
    if (state.subagentView) leaveSubagentView(false)
    switchComposerDraft(null)
    state.activeSessionID = null
    if (state.running) setRunning(false)
    $("messages").innerHTML = ""
    resetCompactionUi()
    resetUsage()
    setMainEmpty(true)
    renderSessions()
  }

  async function open(chat = {}) {
    if (chat.id && chat.id === state.activeSessionID) blankLeft() // the chat moves to the right
    if (on()) {
      if (chat.id && chat.id !== other.id) toPane({ type: "open", id: chat.id, dir: chat.dir })
      return focusSide("right", true)
    }
    await window.vibeSidePanel?.closeAll?.()
    const page = await vibe.paneOpen({ id: chat.id || "", dir: chat.dir || projectDir || "" })
    if (!page || page.ok === false) { showError("The second chat did not open", page?.error || "Unknown error", { key: "split" }); return }
    other = { id: chat.id || "", title: chat.title || (chat.id ? "Opening…" : "New task"), dir: chat.dir || projectDir || "", running: false }
    ready = false; waiting = null
    box = el("section", "split-pane"); box.id = "split-pane"; box.setAttribute("aria-label", "Second chat")
    bar = el("div", "split-bar"); bar.setAttribute("role", "separator"); bar.setAttribute("aria-orientation", "vertical"); bar.title = "Drag to resize. Double-click: equal halves."
    leftHead = head(closeLeft, "Close this chat's side")
    rightHead = head(() => close(), "Close this chat's side")
    webview = document.createElement("webview")
    webview.className = "split-view"
    webview.setAttribute("src", page.data.url)
    webview.addEventListener("focus", () => focusSide("right"))
    webview.addEventListener("render-process-gone", () => { drop(); showError("The second chat closed", "Its page stopped working. The chat itself is safe: open it again from the list.", { key: "split" }) })
    box.append(rightHead, webview)
    main.prepend(leftHead)
    main.after(bar, box)
    shell.classList.add("split")
    setRatio(ratio)
    dragBar()
    timer = setInterval(paint, 400)
    $("btn-split")?.classList.add("on")
    focusSide("right")
    marks()
  }

  /** Takes the right half away. */
  function drop() {
    if (!on()) return
    clearInterval(timer)
    for (const n of [box, bar, leftHead]) n.remove()
    box = bar = webview = leftHead = rightHead = null
    other = null
    side = "left"; ready = false
    shell.classList.remove("split")
    main.classList.remove("split-on")
    document.body.classList.remove("side-pane")
    $("btn-split")?.classList.remove("on")
    marks()
  }
  async function close() {
    if (!on()) return
    if (ready) {
      // messages typed there that still wait for their turn come over
      const got = new Promise((r) => { bye = r })
      post({ type: "closing" })
      const queue = await Promise.race([got, pause(500)])
      bye = null
      if (Array.isArray(queue)) queuedPrompts.push(...queue)
    }
    drop()
    $("input")?.focus()
  }
  async function closeLeft() {
    const next = other
    await close()
    if (next && next.id) await window.vcSidebar.openChatIn(next.dir, next.id)
    else blankLeft()
  }
  const toggle = () => (on() ? close() : open())

  /** A chat was picked in the list. true: it is handled here, not on the left. */
  function route(id, dir) {
    if (!on() || !id) return false
    if (id === other.id) { focusSide("right", true); return true }
    if (side !== "right") return false
    if (id === state.activeSessionID) { focusSide("left", true); return true }
    if (!dir) dir = window.vcSidebar?.chatInfo?.(id)?.dir || projectDir || ""
    toPane({ type: "open", id, dir })
    webview.focus()
    return true
  }
  function routeNew() {
    if (!on() || side !== "right") return false
    toPane({ type: "new", dir: projectDir || "" })
    webview.focus()
    return true
  }
  const marks = () => { try { window.vcChatMarks?.paint() } catch {} }

  vibe.onPane(async (m) => {
    if (!on()) return
    if (m.type === "ready") { ready = true; if (waiting) { post(waiting); waiting = null } if (side === "right") webview.focus() }
    else if (m.type === "state") {
      const was = other.id
      other = { id: m.id, title: m.title, dir: m.dir, running: m.running }
      paint()
      if (was !== m.id) marks()
    } else if (m.type === "focus") focusSide("right")
    else if (m.type === "bye") bye?.(m.queue)
    else if (m.type === "gone") drop()
    else if (m.type === "toggle") toggle()
    else if (m.type === "sidebar") applySidebarHidden(!sidebarIsHidden())
    else if (m.type === "browser") openBrowser(m.url || undefined, { newTab: !!m.url })
    else if (m.type === "panel") { if (m.name === "toggle") window.vibeSidePanel?.toggle(); else window.vibeSidePanel?.open(m.name) }
    else if (m.type === "settings") {
      window.focus()
      openSettings()
      if (m.page) document.querySelector(`.settings-nav .nav-item[data-page="${CSS.escape(m.page)}"]`)?.click()
    }
  })
  vibe.onEvent((event) => {
    if (!on()) return
    const type = event?.type, sid = event?.data?.sessionID
    if (type === "session.deleted" && sid && sid === other.id) drop()
    // Computer Use makes the window narrow: only the chat that uses it stays
    else if (type === "computer.active") document.body.classList.toggle("side-pane", event.data.active === true && sid === other.id)
  })

  main.addEventListener("pointerdown", () => { if (side !== "left") focusSide("left") }, true)
  main.addEventListener("focusin", () => { if (side !== "left") focusSide("left") })
  $("btn-split")?.addEventListener("click", toggle)
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "\\") { e.preventDefault(); toggle() }
  })
  window.addEventListener("resize", () => { if (on()) setRatio(ratio) })

  function dragBar() {
    bar.addEventListener("pointerdown", (e) => {
      e.preventDefault()
      bar.setPointerCapture(e.pointerId)
      shell.classList.add("split-moving")
      const from = main.getBoundingClientRect().left
      const width = box.getBoundingClientRect().right - from
      const move = (ev) => setRatio((ev.clientX - from) / width)
      const up = () => {
        shell.classList.remove("split-moving")
        bar.removeEventListener("pointermove", move)
        try { localStorage.setItem(RATIO_KEY, String(ratio)) } catch {}
      }
      bar.addEventListener("pointermove", move)
      bar.addEventListener("lostpointercapture", up, { once: true })
    })
    bar.addEventListener("dblclick", () => { setRatio(0.5); try { localStorage.setItem(RATIO_KEY, "0.5") } catch {} })
  }

  /* ---- drag a chat from the list onto the left or the right half ---- */
  const rowAt = (t) => { const li = t?.closest?.("#workspace-list li[data-id], #pinned-list li[data-id]"); return li && !li.classList.contains("sg-head") ? li : null }
  let zone = null
  document.addEventListener("pointerdown", (e) => { const li = rowAt(e.target); if (li && !e.target.closest("button")) li.draggable = true }, true)
  document.addEventListener("dragstart", (e) => {
    const li = rowAt(e.target)
    if (!li) return
    const id = li.dataset.id
    e.dataTransfer.setData("application/x-bdcoder-chat", id)
    e.dataTransfer.effectAllowed = "move"
    setTimeout(() => showZone(id), 0)
  })
  document.addEventListener("dragend", hideZone)
  function hideZone() { if (zone) { zone.remove(); zone = null } }
  function showZone(id) {
    hideZone()
    const a = main.getBoundingClientRect(), b = (box || main).getBoundingClientRect()
    zone = el("div", "split-drop")
    Object.assign(zone.style, { left: a.left + "px", top: a.top + "px", width: b.right - a.left + "px", height: a.height + "px" })
    const halves = { left: el("div", "split-drop-half", "Open here"), right: el("div", "split-drop-half", on() ? "Open here" : "Open side by side") }
    const cut = on() ? a.width + 4 : a.width / 2
    halves.left.style.width = cut + "px"
    for (const [name, n] of Object.entries(halves)) {
      n.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; n.classList.add("over") })
      n.addEventListener("dragleave", () => n.classList.remove("over"))
      n.addEventListener("drop", (e) => {
        e.preventDefault()
        e.stopPropagation()
        hideZone()
        const chat = window.vcSidebar.chatInfo(id)
        if (name === "right") return void open(chat)
        focusSide("left", true)
        window.vcSidebar.openChatIn(chat.dir, id)
      })
    }
    zone.append(halves.left, halves.right)
    document.body.appendChild(zone)
  }

  window.vcSplit = { on, open, close, toggle, route, routeNew, focus: focusSide, other: () => other, side: () => side, paneId: () => (other ? other.id : null) }
})()
