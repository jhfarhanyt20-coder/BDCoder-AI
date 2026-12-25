"use strict"
/* Sidebar folder groups.
 * Each workspace is a small header; its chats sit right under it (the open
 * folder uses the normal chat list, other opened folders show their newest
 * chats). Pinned chats live in their own block on top. The old blocks and ids
 * stay, so every older code path keeps working. */
;(() => {
  const PIN_KEY = "vibe.pinnedChats"
  const OPEN_KEY = "vibe.sidebarGroups"
  const PREVIEW = 4
  const moreOpen = new Set() // folders whose whole chat list is shown
  const $ = (id) => document.getElementById(id)
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v } catch { return d } }
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }

  let pins = (load(PIN_KEY, []) || []).filter((p) => p && p.id)
  let groups = load(OPEN_KEY, {}) || {} // dir -> true (open) / false (closed)
  let all = [] // every chat of every folder (for previews and pinned titles)
  let allLoaded = false
  let allTimer = null

  const curDir = () => (typeof projectDir !== "undefined" ? projectDir : null)
  const wsList = () => (typeof workspaces !== "undefined" && Array.isArray(workspaces) ? workspaces : [])
  const dirOf = (s) => s?.location?.directory ?? s?.directory ?? s?.dir ?? null
  const sameDir = (a, b) => !!a && !!b && String(a).replace(/[\\/]+$/, "").toLowerCase() === String(b).replace(/[\\/]+$/, "").toLowerCase()
  const isPinned = (id) => pins.some((p) => p.id === id)
  const isOpen = (dir) => (dir in groups ? !!groups[dir] : sameDir(dir, curDir()))
  const busy = (id) => typeof busySessions !== "undefined" && busySessions.has(id)
  const when = (s) => (typeof relDay === "function" ? relDay(typeof chatTime === "function" ? chatTime(s) : (s?.time?.updated ?? s?.time?.created ?? s?.updatedAt ?? s?.createdAt)) : "")

  function setOpen(dir, open) {
    groups[dir] = !!open
    save(OPEN_KEY, groups)
  }

  async function loadAll() {
    try {
      const res = await vibe.listSessions({ all: true })
      if (!res || !res.ok) return
      const d = res.data
      const list = Array.isArray(d) ? d : (Array.isArray(d?.sessions) ? d.sessions : [])
      const stamp = (s) => Number(s.time?.updated ?? s.time?.created ?? s.updatedAt ?? s.createdAt ?? 0)
      all = [...list].sort((a, b) => stamp(b) - stamp(a))
      allLoaded = true
      // pinned chats follow renames and disappear with deleted chats
      let changed = false
      pins = pins.filter((p) => {
        const s = all.find((x) => x.id === p.id)
        if (!s) { changed = true; return false }
        if (s.title && s.title !== p.title) { p.title = s.title; changed = true }
        const dir = dirOf(s)
        if (dir && dir !== p.dir) { p.dir = dir; changed = true }
        return true
      })
      if (changed) save(PIN_KEY, pins)
      paint()
    } catch {}
  }
  function refreshAll() {
    if (allTimer) return
    allTimer = setTimeout(() => { allTimer = null; loadAll() }, 250)
  }

  /** Switch to the chat's folder if needed, then open the chat. */
  async function openChatIn(dir, id) {
    if (window.vcSplit?.route(id, dir)) return // the right half of the split view shows it
    if (dir && !sameDir(dir, curDir())) {
      const ws = wsList().find((w) => sameDir(w.dir, dir))
      if (ws && typeof selectWorkspace === "function") await selectWorkspace(ws)
    }
    if (typeof openSession === "function") openSession(id)
    markActive(id)
  }

  function togglePin(s) {
    if (isPinned(s.id)) pins = pins.filter((p) => p.id !== s.id)
    else pins.unshift({ id: s.id, dir: dirOf(s) || curDir(), title: s.title || "" })
    save(PIN_KEY, pins)
    if (typeof renderSessions === "function") renderSessions()
    else paint()
  }

  function chatRow(s, dir, extraClass) {
    const li = document.createElement("li")
    li.className = "sg-chat" + (extraClass ? " " + extraClass : "")
    li.dataset.id = s.id
    const left = document.createElement("span")
    left.className = "left"
    left.textContent = s.title || String(s.id).slice(0, 8)
    left.title = dir || ""
    const w = document.createElement("span")
    w.className = "when"
    w.textContent = when(s)
    const acts = document.createElement("span")
    acts.className = "ws-acts"
    const pin = document.createElement("button")
    pin.className = "sg-pin"
    pin.textContent = isPinned(s.id) ? "✕" : "📌"
    pin.title = isPinned(s.id) ? "Unpin" : "Pin"
    if (isPinned(s.id)) pin.dataset.unpin = "1"
    if (window.VcIcons) window.VcIcons.set(pin, isPinned(s.id) ? "trash" : "pin")
    pin.onclick = (e) => { e.stopPropagation(); togglePin(s) }
    acts.append(pin)
    li.append(left, w, acts)
    li.classList.toggle("is-running", busy(s.id))
    if (typeof state !== "undefined" && state.activeSessionID === s.id) li.classList.add("active")
    li.onclick = () => openChatIn(dir, s.id)
    return li
  }

  /* ---- pinned block on top of the workspace list ---- */
  function paintPins() {
    let block = $("pinned-block")
    const list = $("workspace-list")
    if (!list) return
    const section = list.previousElementSibling && list.previousElementSibling.classList.contains("side-section") ? list.previousElementSibling : list
    if (!block) {
      block = document.createElement("div")
      block.id = "pinned-block"
      block.className = "sg-pinned"
      block.innerHTML = `<div class="side-section"><span class="side-section-title">Pinned</span></div><ul class="session-list sg-list" id="pinned-list"></ul>`
      section.parentNode.insertBefore(block, section)
    }
    const ul = $("pinned-list")
    ul.innerHTML = ""
    for (const p of pins) {
      const s = all.find((x) => x.id === p.id) || (typeof state !== "undefined" && state.sessions.find((x) => x.id === p.id)) || { id: p.id, title: p.title }
      ul.appendChild(chatRow(s, dirOf(s) || p.dir, "sg-pinned-chat"))
    }
    block.hidden = pins.length === 0
  }

  /* ---- folder groups ---- */
  // The real chat list block (#project-block). Kept by reference so a rebuild
  // of the workspace list can never throw it away.
  const blockRef = $("project-block")
  function parkBlock() {
    const ul = $("workspace-list")
    if (!blockRef || !ul || !ul.parentNode) return
    if (blockRef.parentNode !== ul.parentNode || blockRef.previousElementSibling !== ul) ul.parentNode.insertBefore(blockRef, ul.nextSibling)
  }
  function beforeWorkspaces() { parkBlock() }
  /* ---- Filter (▽): folder order and hiding empty folders ---- */
  const VIEW_KEY = "vibecoder.sidebarView"
  let view = load(VIEW_KEY, { sort: "added", hideEmpty: false })
  const chatsIn = (dir) => all.filter((s) => sameDir(dirOf(s), dir))
  const lastUse = (dir) => chatsIn(dir).reduce((m, s) => Math.max(m, Number(s.time?.updated ?? s.time?.created ?? s.updatedAt ?? s.createdAt ?? 0)), 0)
  function arrangeFolders(ul) {
    const heads = [...ul.querySelectorAll(":scope > li[data-dir]")]
    if (view.sort === "recent" && allLoaded) heads.sort((a, b) => lastUse(b.dataset.dir) - lastUse(a.dataset.dir))
    else if (view.sort === "name") heads.sort((a, b) => (a.querySelector(".ws-name")?.textContent || a.dataset.dir).localeCompare(b.querySelector(".ws-name")?.textContent || b.dataset.dir, undefined, { sensitivity: "base" }))
    for (const li of heads) {
      ul.appendChild(li)
      // the open folder always shows, even when it has no chats yet
      li.classList.toggle("sg-filtered", !!view.hideEmpty && allLoaded && !sameDir(li.dataset.dir, curDir()) && !chatsIn(li.dataset.dir).length)
    }
  }
  function closeViewMenu() {
    const m = $("sg-view-menu"); if (m) m.remove()
    $("btn-ws-filter")?.setAttribute("aria-expanded", "false")
  }
  function openViewMenu(btn) {
    closeSearch()
    if ($("sg-view-menu")) return closeViewMenu()
    const m = document.createElement("div")
    m.id = "sg-view-menu"
    m.className = "sg-view-menu"
    m.setAttribute("role", "menu")
    const item = (label, on, act) => {
      const b = document.createElement("button")
      b.type = "button"
      b.className = "sg-view-item" + (on ? " on" : "")
      b.setAttribute("role", "menuitemradio")
      b.setAttribute("aria-checked", on ? "true" : "false")
      b.innerHTML = '<span class="sg-view-tick">' + (on ? "✓" : "") + "</span>"
      b.appendChild(document.createTextNode(label))
      b.onclick = (e) => { e.stopPropagation(); act(); save(VIEW_KEY, view); closeViewMenu(); afterWorkspaces() }
      return b
    }
    const title = (t) => { const d = document.createElement("div"); d.className = "sg-view-title"; d.textContent = t; return d }
    m.append(title("Sort folders"),
      item("Order added", view.sort === "added", () => { view.sort = "added" }),
      item("Most recent chat first", view.sort === "recent", () => { view.sort = "recent" }),
      item("Name A–Z", view.sort === "name", () => { view.sort = "name" }),
      title("Show"),
      item("Hide folders with no chats", !!view.hideEmpty, () => { view.hideEmpty = !view.hideEmpty }))
    const sec = btn.closest(".side-section")
    sec.after(m)
    btn.setAttribute("aria-expanded", "true")
  }

  /* ---- Search (⌕): every chat and folder, click to open ---- */
  function closeSearch() {
    const box = $("sg-search"); if (box) box.remove()
    $("btn-ws-search")?.setAttribute("aria-expanded", "false")
  }
  function openSearch(btn) {
    closeViewMenu()
    if ($("sg-search")) return closeSearch()
    if (!allLoaded) loadAll()
    const box = document.createElement("div")
    box.id = "sg-search"
    box.className = "sg-search"
    const input = document.createElement("input")
    input.type = "search"
    input.className = "sg-search-input"
    input.placeholder = "Search chats and folders"
    input.setAttribute("aria-label", "Search chats and folders")
    const results = document.createElement("ul")
    results.className = "sg-search-results"
    box.append(input, results)
    const nameOf = (dir) => (wsList().find((w) => sameDir(w.dir, dir))?.name) || String(dir || "").split(/[\\/]/).filter(Boolean).pop() || ""
    const row = (main, sub, act) => {
      const li = document.createElement("li")
      li.className = "sg-search-row"
      li.tabIndex = 0
      const a = document.createElement("span"); a.className = "sg-search-main"; a.textContent = main
      const b = document.createElement("span"); b.className = "sg-search-sub"; b.textContent = sub
      li.append(a, b)
      li.onclick = () => { closeSearch(); act() }
      li.onkeydown = (e) => { if (e.key === "Enter") li.onclick() }
      return li
    }
    const show = () => {
      const q = input.value.trim().toLowerCase()
      results.textContent = ""
      if (!q) return
      const folders = wsList().filter((w) => String(w.name || "").toLowerCase().includes(q) || String(w.dir || "").toLowerCase().includes(q)).slice(0, 5)
      for (const w of folders) results.appendChild(row(w.name || w.dir, "Folder", () => { if (typeof selectWorkspace === "function") selectWorkspace(w) }))
      const chats = all.filter((s) => String(s.title || "").toLowerCase().includes(q)).slice(0, 25)
      for (const s of chats) results.appendChild(row(s.title || "New session", [nameOf(dirOf(s)), when(s)].filter(Boolean).join(" · "), () => openChatIn(dirOf(s), s.id)))
      if (!folders.length && !chats.length) {
        const none = document.createElement("li"); none.className = "sg-search-none"; none.textContent = allLoaded ? "Nothing found" : "Loading chats…"; results.appendChild(none)
      }
    }
    input.addEventListener("input", show)
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); closeSearch(); btn.focus() }
      if (e.key === "ArrowDown") { e.preventDefault(); results.querySelector(".sg-search-row")?.focus() }
    })
    results.addEventListener("keydown", (e) => {
      const rows = [...results.querySelectorAll(".sg-search-row")]
      const i = rows.indexOf(document.activeElement)
      if (e.key === "ArrowDown" && i >= 0 && rows[i + 1]) { e.preventDefault(); rows[i + 1].focus() }
      if (e.key === "ArrowUp" && i >= 0) { e.preventDefault(); (rows[i - 1] || input).focus() }
      if (e.key === "Escape") { closeSearch(); btn.focus() }
    })
    btn.closest(".side-section").after(box)
    btn.setAttribute("aria-expanded", "true")
    input.focus()
  }
  $("btn-ws-filter")?.addEventListener("click", (e) => { e.stopPropagation(); openViewMenu(e.currentTarget) })
  $("btn-ws-search")?.addEventListener("click", (e) => { e.stopPropagation(); openSearch(e.currentTarget) })
  document.addEventListener("click", (e) => { if (!e.target.closest("#sg-view-menu, #btn-ws-filter")) closeViewMenu() })

  function afterWorkspaces() {
    if (blockRef && !blockRef.isConnected) parkBlock()
    const ul = $("workspace-list")
    const block = $("project-block")
    if (!ul) return
    arrangeFolders(ul)
    ul.classList.add("sg-groups")
    if (block) block.classList.add("sg-grouped")
    ul.querySelectorAll(":scope > li.sg-host").forEach((li) => {
      // keep the real chat list alive: lift it out before the hosts are rebuilt
      if (block && li.contains(block)) ul.parentNode.insertBefore(block, ul.nextSibling)
      li.remove()
    })
    for (const li of [...ul.querySelectorAll(":scope > li[data-dir]")]) {
      const dir = li.dataset.dir
      if (li.classList.contains("sg-filtered")) continue
      const open = isOpen(dir)
      li.classList.add("sg-head")
      li.classList.toggle("sg-open", open)
      li.setAttribute("aria-expanded", open ? "true" : "false")
      let caret = li.querySelector(":scope > .sg-caret")
      if (!caret) {
        caret = document.createElement("button")
        caret.type = "button"
        caret.className = "sg-caret"
        li.insertBefore(caret, li.firstChild)
      }
      caret.textContent = "›"
      caret.title = open ? "Hide chats" : "Show chats"
      caret.onclick = (e) => {
        e.stopPropagation()
        setOpen(dir, !isOpen(dir))
        afterWorkspaces()
      }
      // a folder that gets opened always shows its chats again
      const pick = li.onclick
      if (pick && !li.dataset.sgWrapped) {
        li.dataset.sgWrapped = "1"
        li.onclick = (e) => { setOpen(dir, true); return pick.call(li, e) }
      }
      if (!open) continue
      const host = document.createElement("li")
      host.className = "sg-host"
      host.dataset.for = dir
      if (sameDir(dir, curDir()) && block) {
        host.appendChild(block)
      } else {
        const list = document.createElement("ul")
        list.className = "session-list sg-list"
        const every = all.filter((s) => sameDir(dirOf(s), dir) && !isPinned(s.id) && !(typeof isEmptyChat === "function" && isEmptyChat(s)))
        const chats = moreOpen.has(dir) ? every : every.slice(0, PREVIEW)
        for (const s of chats) list.appendChild(chatRow(s, dir))
        if (every.length > chats.length) {
          const more = document.createElement("li")
          more.className = "sg-more"
          const b = document.createElement("button")
          b.type = "button"
          b.className = "show-more"
          b.textContent = "Show more"
          b.onclick = (e) => { e.stopPropagation(); moreOpen.add(dir); afterWorkspaces() }
          more.appendChild(b)
          list.appendChild(more)
        }
        if (!chats.length) {
          const none = document.createElement("li")
          none.className = "sg-none"
          none.textContent = allLoaded ? "No chats yet" : "Loading…"
          list.appendChild(none)
        }
        host.appendChild(list)
      }
      li.after(host)
    }
    // the open folder is folded: its chat list stays in the page, just unseen
    if (block) block.classList.toggle("sg-off", !(block.parentElement && block.parentElement.classList.contains("sg-host")))
    paintPins()
    if (!allLoaded) refreshAll()
  }

  /* ---- the open folder's own chat list ---- */
  function afterSessions() {
    const ul = $("session-list")
    if (ul) {
      for (const li of ul.children) {
        const id = li.dataset.id
        if (!id) continue
        li.classList.toggle("sg-hidden-pin", isPinned(id))
        const acts = li.querySelector(".ws-acts")
        if (acts && !acts.querySelector(".sg-pin")) {
          const s = (typeof state !== "undefined" && state.sessions.find((x) => x.id === id)) || { id }
          const pin = document.createElement("button")
          pin.className = "sg-pin"
          pin.textContent = "📌"
          pin.title = "Pin"
          if (window.VcIcons) window.VcIcons.set(pin, "pin")
          pin.onclick = (e) => { e.stopPropagation(); togglePin(s) }
          acts.insertBefore(pin, acts.firstChild)
        }
      }
    }
    refreshAll()
    paintPins()
  }

  function markActive(id) {
    loadNotes(id)
    document.querySelectorAll(".sg-list > li.sg-chat").forEach((li) => li.classList.toggle("active", li.dataset.id === id))
  }
  function paintBusy() {
    document.querySelectorAll(".sg-list > li.sg-chat").forEach((li) => li.classList.toggle("is-running", busy(li.dataset.id)))
  }
  function paint() {
    afterWorkspaces()
    paintBusy()
  }

  /* ---- chats moved into their own new session (the agent's offer card) ---- */
  // parent chat id -> Map(child id -> { title, text, done, at }): drawn again after
  // the chat is redrawn (history load, end of a run), so the note never vanishes.
  // A note belongs to the moment it came (at): it scrolls up with the chat, and
  // only new work in that other chat brings it back to the bottom.
  const notes = new Map()
  function remember(parentId, childId, title, text, done, at) {
    if (!parentId || !childId) return
    if (!notes.has(parentId)) notes.set(parentId, new Map())
    const prev = notes.get(parentId).get(childId)
    if (prev && (prev.at || 0) > at) return
    notes.get(parentId).set(childId, { title, text, done, at })
  }
  async function readNotes(parentId) {
    if (!parentId || !window.vibe || typeof vibe.sideNotes !== "function") return
    try {
      const res = await vibe.sideNotes({ sessionID: parentId })
      const list = res && res.ok !== false ? (Array.isArray(res) ? res : Array.isArray(res.data) ? res.data : []) : []
      for (const n of list) remember(parentId, n.id, n.title || "", n.summary || "", n.status === "failed" ? "failed" : "ok", Number(n.at) || 0)
    } catch {}
  }
  async function loadNotes(parentId) {
    await readNotes(parentId)
    drawNotes()
  }
  // The first message that came after the note; null = the note is the newest.
  // undefined = it belongs to earlier messages that are not shown yet.
  function placeFor(host, at) {
    const dated = [...host.children].filter((el) => Number(el.dataset.when) > 0 && !el.classList.contains("side-note"))
    const next = dated.find((el) => Number(el.dataset.when) > at) || null
    if (next && next === dated[0] && host.querySelector(":scope > .history-more")) return undefined
    return next
  }
  function drawNotes() {
    const sid = typeof state !== "undefined" ? state.activeSessionID : null
    const m = sid && notes.get(sid)
    if (!m) return
    for (const [childId, n] of [...m].sort((a, b) => a[1].at - b[1].at)) sideCard(sid, childId, n.title, n.text, n.done, true, n.at)
  }
  let noteTimer = null
  function watchMessages() {
    const host = $("messages")
    if (!host || typeof MutationObserver !== "function") return
    new MutationObserver(() => {
      if (noteTimer) return
      noteTimer = setTimeout(() => {
        noteTimer = null
        const sid = typeof state !== "undefined" ? state.activeSessionID : null
        const m = sid && notes.get(sid)
        if (m && [...m].some(([id, n]) => !host.querySelector(`.side-note[data-child="${CSS.escape(id)}"]`) && placeFor(host, n.at) !== undefined)) drawNotes()
      }, 300)
    }).observe(host, { childList: true })
  }
  function sideCard(parentId, childId, title, text, done, redraw, at = Date.now()) {
    if (!redraw) remember(parentId, childId, title, text, done, at)
    if (typeof state === "undefined" || state.activeSessionID !== parentId) return
    const host = $("messages")
    if (!host) return
    let card = host.querySelector(`.side-note[data-child="${CSS.escape(childId)}"]`)
    if (card && redraw && card.dataset.state === String(done || "")) return
    if (!card) {
      card = document.createElement("div")
      card.className = "side-note"
      card.dataset.child = childId
      const next = redraw ? placeFor(host, at) : null
      if (next === undefined) return
      host.insertBefore(card, next)
    } else if (!redraw && card !== host.lastElementChild) host.appendChild(card) // news: back to the bottom
    const finished = done === "ok" || done === "failed"
    card.classList.toggle("is-done", finished)
    card.dataset.state = String(done || "")
    card.innerHTML = ""
    const ic = document.createElement("span")
    ic.className = "side-note-ic"
    ic.textContent = done === "failed" ? "⚠" : finished ? "✓" : "↗"
    const body = document.createElement("div")
    body.className = "side-note-body"
    const head = document.createElement("strong")
    head.textContent = done === "working" ? `Working again: ${title}` : done ? `${done === "failed" ? "New session stopped" : "New session finished"}: ${title}` : `Moved to a new session: ${title}`
    const sub = document.createElement("span")
    sub.textContent = String(text || "").replace(/```[a-z]*|[*`#>]+/gi, " ").replace(/\s+/g, " ").trim()
    body.append(head, sub)
    const open = document.createElement("button")
    open.type = "button"
    open.className = "side-note-open"
    open.textContent = "Open"
    open.onclick = () => openChatIn(curDir(), childId)
    card.append(ic, body, open)
    if (!redraw) { try { card.scrollIntoView({ block: "nearest" }) } catch {} }
  }
  function onSideEvent(ev) {
    const type = ev && ev.type
    if (typeof type !== "string" || !type.startsWith("side.")) return
    const d = ev.data || ev
    const sid = ev.sessionID || d.sessionID || null
    if (type === "side.created") {
      sideCard(sid, d.childId, d.title || "", "It works on its own. You get a note here when it is done.", false)
    } else if (type === "side.working") {
      sideCard(sid, d.childId, d.title || "", "New work is running in that chat.", "working")
    } else if (type === "side.finished") {
      const failed = d.status === "failed"
      sideCard(sid, d.childId, d.title || "", d.summary || "", failed ? "failed" : "ok", false, Number(d.at) || Date.now())
      // later runs already announce themselves as that chat's own finished work
      if (!d.again && !window.vcPane) try {
        const away = typeof appIsInBackground === "function" ? appIsInBackground() : true
        const on = typeof notificationsEnabled !== "function" || notificationsEnabled()
        if (on && away && window.vibe && typeof window.vibe.notify === "function") Promise.resolve(window.vibe.notify({ title: (failed ? "⚠ New session stopped: " : "✅ New session finished: ") + (d.title || ""), body: d.summary || "", sessionID: d.childId || null, silent: true, keep: true })).catch(() => {})
        if (on && typeof playChime === "function") playChime()
      } catch {}
    }
    try { if (typeof refreshSessions === "function") refreshSessions() } catch {}
    refreshAll()
  }
  if (window.vibe && typeof window.vibe.onEvent === "function") window.vibe.onEvent(onSideEvent)

  /* ---- pick several chats (Ctrl/Shift + click) and delete them together ---- */
  const picked = new Set()
  let lastPicked = null
  const chatRows = () => [...document.querySelectorAll("#pinned-list > li[data-id], #workspace-list li[data-id]:not(.sg-head)")].filter((li) => li.offsetParent !== null)
  function paintPicked() {
    for (const li of document.querySelectorAll("li[data-id]")) li.classList.toggle("sg-picked", picked.has(li.dataset.id))
    let bar = $("sg-pickbar")
    if (!picked.size) { if (bar) bar.hidden = true; return }
    if (!bar) {
      bar = document.createElement("div")
      bar.id = "sg-pickbar"
      bar.className = "sg-pickbar"
      bar.innerHTML = '<span class="sg-pick-n"></span><button type="button" class="sg-pick-del">Delete</button><button type="button" class="sg-pick-clear">Cancel</button>'
      bar.querySelector(".sg-pick-del").onclick = () => deletePicked()
      bar.querySelector(".sg-pick-clear").onclick = () => clearPicked()
      const list = $("workspace-list")
      if (list && list.parentNode) list.parentNode.insertBefore(bar, ($("pinned-block") || list.previousElementSibling || list))
    }
    bar.hidden = false
    bar.querySelector(".sg-pick-n").textContent = `${picked.size} chat${picked.size > 1 ? "s" : ""} selected`
  }
  function clearPicked() { picked.clear(); lastPicked = null; paintPicked(); closeMenu() }
  function chatInfo(id) {
    const s = all.find((x) => x.id === id) || (typeof state !== "undefined" && state.sessions.find((x) => x.id === id)) || { id }
    return { id, title: s.title || String(id).slice(0, 8), dir: dirOf(s) || curDir() }
  }
  async function deletePicked() {
    closeMenu()
    const ids = [...picked]
    if (!ids.length) return
    const names = ids.slice(0, 5).map((id) => `• ${chatInfo(id).title}`).join("\n") + (ids.length > 5 ? `\n… and ${ids.length - 5} more` : "")
    const ok = typeof showConfirm === "function"
      ? await showConfirm(`Delete ${ids.length} chat${ids.length > 1 ? "s" : ""}? They are removed for good.\n\n${names}`, "Delete chats", "Delete")
      : confirm(`Delete ${ids.length} chats?`)
    if (!ok) return
    const failed = []
    for (const id of ids) {
      const info = chatInfo(id)
      try {
        const r = await vibe.deleteSession({ sessionID: id, directory: info.dir })
        if (!r || r.ok === false) failed.push(info.title)
        else {
          pins = pins.filter((x) => x.id !== id)
          if (typeof state !== "undefined") {
            state.sessions = state.sessions.filter((x) => x.id !== id)
            if (typeof forgetComposerDraft === "function") forgetComposerDraft(id)
            if (state.activeSessionID === id) {
              if (typeof switchComposerDraft === "function") switchComposerDraft(null)
              state.activeSessionID = null
              const m = $("messages"); if (m) m.innerHTML = ""
              if (typeof resetUsage === "function") resetUsage()
              if (typeof setMainEmpty === "function") setMainEmpty(true)
            }
          }
        }
      } catch { failed.push(info.title) }
    }
    save(PIN_KEY, pins)
    picked.clear()
    lastPicked = null
    paintPicked()
    if (typeof refreshSessions === "function") await refreshSessions()
    await loadAll()
    if (failed.length && typeof showError === "function") showError("Some chats were not deleted", failed.join(" · "), { key: "sessions" })
  }

  /* ---- export / import (right-click) ---- */
  const tell = (title, text) => { if (typeof showConfirm === "function") return showConfirm(text, title, "OK"); alert(text) }
  const fail = (title, text) => { if (typeof showError === "function") showError(title, text, { key: "sessions" }); else alert(title + "\n" + text) }
  async function exportChats(ids) {
    closeMenu()
    if (!ids.length) return
    const r = await vibe.exportSessions({ ids })
    if (!r || r.ok === false) return fail("The chat was not exported", (r && r.error) || "Unknown error")
    clearPicked()
    if (r.data && r.data.canceled) return
    if (typeof hideError === "function") hideError("sessions")
    void tell(ids.length > 1 ? "Chats exported" : "Chat exported", `Saved to:\n${r.data.file}\n\nKeep this file on another drive. Later, right-click the chat list and choose Import chat.`)
  }
  async function importChats() {
    closeMenu()
    const r = await vibe.importSessions({ directory: curDir() || undefined })
    if (!r || r.ok === false) return fail("The chat was not imported", (r && r.error) || "Unknown error")
    const { imported = [], failed = [] } = r.data || {}
    if (failed.length) fail(imported.length ? "Some files were not imported" : "The chat was not imported", failed.join(" · "))
    else if (typeof hideError === "function") hideError("sessions")
    if (!imported.length) return
    // the folder may be new in this app: put it in the list (asks for trust once), then open the chat
    const first = imported[0]
    for (const dir of [...new Set(imported.map((x) => x.directory))].reverse()) {
      if (!wsList().some((w) => sameDir(w.dir, dir)) && typeof addWorkspace === "function") await addWorkspace({ directory: dir, name: dir.split(/[\\/]/).filter(Boolean).pop() || dir })
    }
    if (typeof refreshSessions === "function") await refreshSessions()
    await loadAll()
    setOpen(first.directory, true)
    afterWorkspaces()
    if (wsList().some((w) => sameDir(w.dir, first.directory))) await openChatIn(first.directory, first.id)
  }

  let menu = null
  function closeMenu() { if (menu) { menu.remove(); menu = null } }
  function openMenu(x, y, id) {
    closeMenu()
    if (!picked.has(id)) { picked.clear(); picked.add(id); lastPicked = id; paintPicked() }
    menu = document.createElement("div")
    menu.className = "sg-menu"
    const item = (label, fn, cls) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; if (cls) b.className = cls; b.onclick = (e) => { e.stopPropagation(); fn() }; menu.appendChild(b) }
    const n = picked.size
    if (n === 1) {
      item("Open", () => { const info = chatInfo(id); clearPicked(); openChatIn(info.dir, id) })
      if (window.vcSplit) item("Open side by side", () => { const info = chatInfo(id); clearPicked(); window.vcSplit.open(info) })
      item(isPinned(id) ? "Unpin" : "Pin", () => { const s = all.find((x) => x.id === id) || { id, title: chatInfo(id).title }; clearPicked(); togglePin(s) })
    } else {
      item("Clear selection", clearPicked)
    }
    item(n > 1 ? `Export ${n} chats…` : "Export chat…", () => exportChats([...picked]))
    item("Import chat…", importChats)
    item(n > 1 ? `Delete ${n} chats` : "Delete", deletePicked, "danger")
    placeMenu(x, y)
  }
  function placeMenu(x, y) {
    document.body.appendChild(menu)
    const r = menu.getBoundingClientRect()
    menu.style.left = Math.min(x, window.innerWidth - r.width - 8) + "px"
    menu.style.top = Math.min(y, window.innerHeight - r.height - 8) + "px"
  }
  /** Right-click on a free spot of the sidebar: only Import. */
  function openFreeMenu(x, y) {
    clearPicked()
    menu = document.createElement("div")
    menu.className = "sg-menu"
    const b = document.createElement("button")
    b.type = "button"
    b.textContent = "Import chat…"
    b.onclick = (e) => { e.stopPropagation(); importChats() }
    menu.appendChild(b)
    placeMenu(x, y)
  }

  const rowOf = (target) => {
    const li = target && target.closest ? target.closest("li[data-id]") : null
    if (!li || li.classList.contains("sg-head")) return null
    if (!li.closest("#workspace-list, #pinned-list")) return null
    if (target.closest(".ws-acts")) return null
    return li
  }
  document.addEventListener("click", (e) => {
    if (menu && !menu.contains(e.target)) closeMenu()
    const li = rowOf(e.target)
    if (!li) return
    const id = li.dataset.id
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation()
      if (picked.has(id)) picked.delete(id); else picked.add(id)
      lastPicked = id
      paintPicked()
    } else if (e.shiftKey && lastPicked) {
      e.preventDefault(); e.stopImmediatePropagation()
      const rows = chatRows().map((r) => r.dataset.id)
      const a = rows.indexOf(lastPicked), b = rows.indexOf(id)
      if (a >= 0 && b >= 0) for (const x of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) picked.add(x)
      paintPicked()
    } else if (picked.size) {
      clearPicked()
    }
  }, true)
  document.addEventListener("contextmenu", (e) => {
    const li = rowOf(e.target)
    if (!li) {
      const side = e.target.closest && e.target.closest("#app-sidebar")
      if (!side || e.target.closest("input, textarea")) return
      e.preventDefault()
      openFreeMenu(e.clientX, e.clientY)
      return
    }
    e.preventDefault()
    openMenu(e.clientX, e.clientY, li.dataset.id)
  })
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (picked.size || menu)) clearPicked()
    if (e.key === "Delete" && picked.size && !/^(input|textarea)$/i.test((document.activeElement || {}).tagName || "") && !(document.activeElement || {}).isContentEditable) { e.preventDefault(); deletePicked() }
  })
  // rows are redrawn often: keep the marks
  const reMark = new MutationObserver(() => { if (picked.size) for (const li of document.querySelectorAll("li[data-id]")) li.classList.toggle("sg-picked", picked.has(li.dataset.id)) })
  for (const id of ["workspace-list"]) { const n = $(id); if (n) reMark.observe(n, { childList: true, subtree: true }) }

  window.vcSidebar = { picked: () => [...picked], deletePicked, clearPicked, beforeWorkspaces, afterWorkspaces, afterSessions, markActive, readNotes, drawNotes, onSideEvent, paintBusy, openChatIn, chatInfo, togglePin, refreshAll, pins: () => pins.slice() }
  window.addEventListener("focus", refreshAll)
  watchMessages()
  // the lists were drawn before this file loaded
  afterWorkspaces()
  afterSessions()
})()
