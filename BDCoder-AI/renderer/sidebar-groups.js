"use strict"
/* Sidebar folder groups.
 * Each workspace is a small header; its chats sit right under it (the open
 * folder uses the normal chat list, other opened folders show their newest
 * chats). Pinned chats live in their own block on top. The old blocks and ids
 * stay, so every older code path keeps working. */
;(() => {
  const PIN_KEY = "vibe.pinnedChats"
  const OPEN_KEY = "vibe.sidebarGroups"
  const PREVIEW = 5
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
  const when = (s) => (typeof relDay === "function" ? relDay(s?.time?.updated ?? s?.time?.created ?? s?.updatedAt ?? s?.createdAt) : "")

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
  function afterWorkspaces() {
    if (blockRef && !blockRef.isConnected) parkBlock()
    const ul = $("workspace-list")
    const block = $("project-block")
    if (!ul) return
    ul.classList.add("sg-groups")
    if (block) block.classList.add("sg-grouped")
    ul.querySelectorAll(":scope > li.sg-host").forEach((li) => {
      // keep the real chat list alive: lift it out before the hosts are rebuilt
      if (block && li.contains(block)) ul.parentNode.insertBefore(block, ul.nextSibling)
      li.remove()
    })
    for (const li of [...ul.querySelectorAll(":scope > li[data-dir]")]) {
      const dir = li.dataset.dir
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
        const chats = all.filter((s) => sameDir(dirOf(s), dir) && !isPinned(s.id)).slice(0, PREVIEW)
        for (const s of chats) list.appendChild(chatRow(s, dir))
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
  // parent chat id -> Map(child id -> { title, text, done }): drawn again after
  // the chat is redrawn (history load, end of a run), so the note never vanishes
  const notes = new Map()
  function remember(parentId, childId, title, text, done) {
    if (!parentId || !childId) return
    if (!notes.has(parentId)) notes.set(parentId, new Map())
    const prev = notes.get(parentId).get(childId)
    if (prev && prev.done && !done) return
    notes.get(parentId).set(childId, { title, text, done })
  }
  async function loadNotes(parentId) {
    if (!parentId || !window.vibe || typeof vibe.sideNotes !== "function") return
    try {
      const res = await vibe.sideNotes({ sessionID: parentId })
      const list = res && res.ok !== false ? (Array.isArray(res) ? res : Array.isArray(res.data) ? res.data : []) : []
      for (const n of list) remember(parentId, n.id, n.title || "", n.summary || "", n.status === "failed" ? "failed" : "ok")
    } catch {}
    drawNotes()
  }
  function drawNotes() {
    const sid = typeof state !== "undefined" ? state.activeSessionID : null
    const m = sid && notes.get(sid)
    if (!m) return
    for (const [childId, n] of m) sideCard(sid, childId, n.title, n.text, n.done, true)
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
        if (m && [...m.keys()].some((id) => !host.querySelector(`.side-note[data-child="${CSS.escape(id)}"]`))) drawNotes()
      }, 300)
    }).observe(host, { childList: true })
  }
  function sideCard(parentId, childId, title, text, done, redraw) {
    if (!redraw) remember(parentId, childId, title, text, done)
    if (typeof state === "undefined" || state.activeSessionID !== parentId) return
    const host = $("messages")
    if (!host) return
    let card = host.querySelector(`.side-note[data-child="${CSS.escape(childId)}"]`)
    if (card && redraw && card.dataset.state === String(done || "")) return
    if (!card) {
      card = document.createElement("div")
      card.className = "side-note"
      card.dataset.child = childId
      host.appendChild(card)
    }
    card.classList.toggle("is-done", !!done)
    card.dataset.state = String(done || "")
    card.innerHTML = ""
    const ic = document.createElement("span")
    ic.className = "side-note-ic"
    ic.textContent = done === "failed" ? "⚠" : done ? "✓" : "↗"
    const body = document.createElement("div")
    body.className = "side-note-body"
    const head = document.createElement("strong")
    head.textContent = done ? `${done === "failed" ? "New session stopped" : "New session finished"}: ${title}` : `Moved to a new session: ${title}`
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
    } else if (type === "side.finished") {
      const failed = d.status === "failed"
      sideCard(sid, d.childId, d.title || "", d.summary || "", failed ? "failed" : "ok")
      try {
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
      item(isPinned(id) ? "Unpin" : "Pin", () => { const s = all.find((x) => x.id === id) || { id, title: chatInfo(id).title }; clearPicked(); togglePin(s) })
    } else {
      item("Clear selection", clearPicked)
    }
    item(n > 1 ? `Delete ${n} chats` : "Delete", deletePicked, "danger")
    document.body.appendChild(menu)
    const r = menu.getBoundingClientRect()
    menu.style.left = Math.min(x, window.innerWidth - r.width - 8) + "px"
    menu.style.top = Math.min(y, window.innerHeight - r.height - 8) + "px"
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
    if (!li) return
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

  window.vcSidebar = { picked: () => [...picked], deletePicked, clearPicked, beforeWorkspaces, afterWorkspaces, afterSessions, markActive, paintBusy, openChatIn, togglePin, refreshAll, pins: () => pins.slice() }
  window.addEventListener("focus", refreshAll)
  watchMessages()
  // the lists were drawn before this file loaded
  afterWorkspaces()
  afterSessions()
})()
