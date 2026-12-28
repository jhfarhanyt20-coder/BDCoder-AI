"use strict"
/**
 * BDCoder Remote: the phone's screens. It opens straight in the chat that is
 * working (else the last one); every other chat is one tap away in the list at the left.
 * The chat itself is drawn from the same event code as BDCoder's VS Code panel
 * (lib/render.js), so a chat looks and reads the same everywhere.
 */
;(function () {
  const $ = (id) => document.getElementById(id)
  const R = window.BDRender, L = window.BDLink, esc = R.escapeHtml

  // ---------- the phone itself (MainActivity.kt); a plain browser gets stand-ins for tests ----------
  // The phone hands out its key once, to this page. A live preview runs in a
  // frame of its own, sees the same BDNative object, and can do nothing without the key.
  const N = window.BDNative ? (() => {
    const phone = window.BDNative, key = phone.key()
    return Object.fromEntries(["get", "set", "deviceName", "version", "scan", "discover", "listen", "stopListening", "working", "notify", "openUrl", "leave"].map((n) => [n, (...a) => phone[n](key, ...a)]))
  })() : {
    get: (k) => localStorage.getItem("bd." + k), set: (k, v) => localStorage.setItem("bd." + k, v), deviceName: () => "Test phone", version: () => "dev",
    scan: () => window.onNative("scan", { error: "none" }), discover() {}, listen: () => window.onNative("voice", { state: "none" }), stopListening() {}, working() {}, notify() {}, openUrl() {}, leave() {},
  }
  const readStore = (k, fallback) => { try { return JSON.parse(N.get(k)) ?? fallback } catch { return fallback } }
  const writeStore = (k, v) => N.set(k, JSON.stringify(v))

  let lang = readStore("lang", /^bn/i.test(navigator.language) ? "bn" : "en")
  window.phoneLang = () => lang
  const t = (s, ...a) => ((lang === "bn" && window.WORDS_BN[s]) || s).replace(/\{(\d)\}/g, (_m, i) => a[i])

  const EXTRA = {
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>', send: '<path d="M12 19V5M6 11l6-6 6 6"/>', stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
    back: '<path d="M15 5l-7 7 7 7"/>', list: '<path d="M4 7h16M4 12h16M4 17h10"/>', edit: '<path d="M12.5 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5.5"/><path d="m10 14 .6-2.8L17.8 4a1.55 1.55 0 0 1 2.2 2.2l-7.2 7.2z"/>', menu: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>', plus: '<path d="M12 5v14M5 12h14"/>', image: '<rect x="4" y="5" width="16" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17 4.5-4 3 2.5L16 12l4 4"/>',
    scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>', down: '<path d="m7 10 5 5 5-5"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', folder: '<path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l2 2.5h7A1.5 1.5 0 0 1 20 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/>', keyboard: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M7 10.5h.01M11 10.5h.01M15 10.5h.01M8 14h8"/>', computer: '<rect x="3.5" y="5" width="17" height="11" rx="1.8"/><path d="M9 20h6M12 16v4"/>',
  }
  const icon = (name) => (EXTRA[name]
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTRA[name]}</svg>`
    : (() => { const el = document.createElement("span"); return window.VcIcons && window.VcIcons.set(el, name) ? el.innerHTML : "" })())

  function md(text) {
    const box = document.createElement("div")
    const out = window.renderMarkdown ? window.renderMarkdown(text) : esc(text)
    if (typeof out === "string") box.innerHTML = out
    else box.appendChild(out)
    // pictures from the web would tell their server about this phone: a link instead
    for (const img of box.querySelectorAll("img")) if (!/^data:/.test(img.src)) img.replaceWith(document.createTextNode(img.alt || t("Picture")))
    for (const pre of box.querySelectorAll("pre")) {
      const wrap = document.createElement("div")
      wrap.className = "code"
      wrap.innerHTML = `<button type="button" class="copy" data-copy>${esc(t("Copy"))}</button>`
      pre.replaceWith(wrap)
      wrap.appendChild(pre)
    }
    for (const table of box.querySelectorAll("table")) { const w = document.createElement("div"); w.className = "wide"; table.replaceWith(w); w.appendChild(table) }
    for (const a of box.querySelectorAll("a[href]")) { a.dataset.url = a.getAttribute("href"); a.setAttribute("href", "#") }
    return box.innerHTML
  }

  function ago(at) {
    if (!at) return ""
    const min = Math.floor((Date.now() - at) / 60000)
    if (min < 1) return t("just now")
    if (min < 60) return t("{0} min ago", min)
    const d = new Date(at), day = new Date(); day.setHours(0, 0, 0, 0)
    if (d >= day) return t("{0} h ago", Math.floor(min / 60))
    if (d >= day - 86400000) return t("Yesterday")
    return d.toLocaleDateString(lang === "bn" ? "bn-BD" : undefined, { day: "numeric", month: "short" })
  }

  // ---------- connection ----------
  let computers = readStore("computers", [])
  let pc = computers.find((c) => c.id === readStore("active", "")) || computers[0] || null
  let link = null, dialing = 0, tries = 0, retry = null, online = "off" // off | connecting | on | away
  let found = new Map()
  const saveComputers = () => { writeStore("computers", computers); writeStore("active", pc ? pc.id : "") }
  const ask = (method, params, opts) => (link ? link.request(method, params, opts) : Promise.reject(new Error(t("Not connected"))))

  function setOnline(v) { online = v; paintLine(); paintSide() }
  function paintLine() {
    const el = $("line")
    el.hidden = online === "on" || !pc || view.name === "connect"
    el.textContent = online === "away" ? t("Computer not found. Trying again…") : t("Connecting…")
    document.body.classList.toggle("offline", online !== "on")
  }

  async function dial() {
    if (!pc || (link && online === "on")) return
    clearTimeout(retry)
    const turn = ++dialing, target = pc
    if (online !== "away") setOnline("connecting")
    if (tries) N.discover()
    try {
      const got = await L.connectAny(target.addresses, target.port, target.device, L.unb64(target.key))
      if (turn !== dialing || pc !== target) return got.close()
      link = got
      tries = 0
      const used = /\/\/([^:/]+)/.exec(got.url)[1]
      target.addresses = [used, ...target.addresses.filter((a) => a !== used)].slice(0, 6)
      if (got.info && got.info.name) target.name = got.info.name
      saveComputers()
      link.onNotify = onNews
      link.onClose = () => { if (link !== got) return; link = null; setOnline("connecting"); dial() }
      setOnline("on")
      refresh()
    } catch (e) {
      if (turn !== dialing) return
      if (e.code === "unknown") {
        computers = computers.filter((c) => c !== target)
        pc = computers[0] || null
        saveComputers()
        go({ name: "connect", error: t("This phone was removed on the computer. Connect it again.") }, true)
        return
      }
      tries++
      setOnline("away")
      if (view.name === "home") paint()
      retry = setTimeout(dial, Math.min(8000, 800 * tries))
    }
  }
  function hangUp() { dialing++; clearTimeout(retry); const l = link; link = null; if (l) l.close() }

  function reason(e) {
    if (e.code === "unknown" || e.message === "refused") return t("The code is wrong or too old. Press New code on the computer.")
    if (e.code === "version") return t("BDCoder on the computer and this app do not match. Update both.")
    return t("The computer could not be reached. Are both on the same Wi-Fi?")
  }
  async function pair(p) {
    view.busy = true; view.error = ""; paint()
    try {
      const l = await L.connectAny(p.addresses, p.port, "pair", await L.codeSecret(p.code))
      const got = await l.request("remote.pair", { name: N.deviceName() })
      l.close()
      const addresses = [/\/\/([^:/]+)/.exec(l.url)[1], ...p.addresses]
      hangUp()
      pc = { id: got.computer.id, name: got.computer.name, addresses: [...new Set(addresses)], port: p.port, device: got.device, key: got.key }
      computers = [pc, ...computers.filter((c) => c.id !== pc.id)]
      saveComputers()
      tree = null
      online = "off"; tries = 0
      go({ name: "home" }, true)
      dial()
    } catch (e) { view.busy = false; view.error = reason(e); paint() }
  }

  // ---------- screens ----------
  let view = { name: "start" }, stack = []
  let tree = null, models = null // tree: every project with its chats, in the order of the computer
  let chat = null // the open chat: BDRender state + { dir, profile, access, more, last }

  function go(next, reset) {
    closeSheet(); closeSide()
    if (reset) stack = []
    else if (view.name !== "start") stack.push({ ...view, scroll: $("page").scrollTop })
    if (view.name === "chat" && chat) leaveChat()
    view = next
    if (view.name === "chat" && view.id && pc) writeStore("last." + pc.id, view.id)
    show()
  }
  function back() {
    if (!$("sheet").hidden) return closeSheet()
    if (sideOpen()) return closeSide()
    if (listening) return stopVoice()
    if (!stack.length) return N.leave()
    if (view.name === "chat") leaveChat()
    view = stack.pop()
    show()
  }
  function show() {
    document.body.dataset.view = view.name
    $("compose").hidden = view.name !== "chat"
    $("page").replaceChildren()
    $("cards").replaceChildren()
    paint()
    refresh()
    $("page").scrollTop = view.scroll || 0
    if (view.name === "connect") lookAround()
  }
  async function refresh() {
    paintLine()
    if (online !== "on") return
    const here = view
    try {
      if (here.name === "chat") { loadTree().catch(() => {}); return await loadChat() }
      if (here.name === "home") { await loadTree(); if (view === here) openFirst() }
    } catch (e) { if (view === here && link) toast(e.message) }
  }
  function paint() { paintTop(); (({ connect: paintConnect, home: paintHome, chat: paintChat })[view.name] || (() => {}))() }

  function paintTop() {
    const list = `<button type="button" class="round" data-do="side" aria-label="${esc(t("All chats"))}">${icon("list")}${[...busyChats.keys()].some((id) => id !== view.id) ? '<i class="mark"></i>' : ""}</button>`
    const backBtn = view.name !== "connect" ? list : stack.length ? `<button type="button" class="round" data-do="back" aria-label="${esc(t("Back"))}">${icon("back")}</button>` : ""
    let title = "", sub = "", side = ""
    if (view.name === "connect") { title = "BDCoder Remote"; side = `<button type="button" class="chip" data-do="lang">${lang === "bn" ? "English" : "বাংলা"}</button>` }
    if (view.name === "home") title = pc ? pc.name : "BDCoder"
    if (view.name === "chat") { title = chat && chat.title && chat.title !== "New session" ? chat.title : t("New chat"); sub = esc(view.project || ""); side = `<button type="button" class="round" data-do="new" aria-label="${esc(t("New chat"))}">${icon("edit")}</button>` }
    const tag = view.name === "chat" && view.id ? 'button type="button" data-do="rename"' : "div"
    const html = `${backBtn}<${tag} class="titles"><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ""}</${tag.split(" ")[0]}>${side}`
    if ($("top").dataset.html !== html) { $("top").dataset.html = html; $("top").innerHTML = html }
  }
  const empty = (a, b) => `<div class="empty"><b>${esc(a)}</b><span>${esc(b)}</span></div>`
  const skeleton = '<div class="row ghost"></div><div class="row ghost"></div><div class="row ghost"></div>'

  function paintConnect() {
    const near = [...found.values()]
    const typed = view.typing
    $("page").innerHTML = `<div class="hello">
      <img src="logo.png" width="68" height="68" alt="">
      <h2>${esc(t("Connect your computer"))}</h2><p>${esc(t("Work in BDCoder on your computer, from this phone."))}</p>
      ${view.error ? `<p class="bad" role="alert">${esc(view.error)}</p>` : ""}
      ${typed ? `<form id="code-form">
        ${typed.fixed ? `<p class="picked">${icon("computer")} ${esc(typed.name)}</p>` : `<label>${esc(t("Address"))}<input id="code-address" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="192.168.0.103:41934" value="${esc(typed.address || "")}"></label>`}
        <label>${esc(t("Code"))}<input id="code-code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX" maxlength="14" value="${esc(typed.code || "")}"></label>
        <button class="big" type="submit" ${view.busy ? "disabled" : ""}>${esc(view.busy ? t("Connecting…") : t("Connect"))}</button>
        <button class="big plain" type="button" data-do="untype">${esc(t("Cancel"))}</button></form>`
      : `<ol><li>${esc(t("On the computer, open BDCoder → Settings → Phone and turn it on."))}</li><li>${esc(t("Keep the phone and the computer on the same Wi-Fi."))}</li><li>${esc(t("Scan the code shown there."))}</li></ol>
        <button class="big" type="button" data-do="scan" ${view.busy ? "disabled" : ""}>${icon("scan")}${esc(view.busy ? t("Connecting…") : t("Scan the code"))}</button>
        <button class="big plain" type="button" data-do="type">${icon("keyboard")}${esc(t("Type the code"))}</button>
        <h3>${esc(t("Computers on this Wi-Fi"))}</h3>
        ${near.length ? near.map((c) => `<button class="row" type="button" data-near="${esc(c.id)}"><span class="ic">${icon("computer")}</span><span class="grow"><b>${esc(c.name)}</b><small>${esc(c.address)}</small></span></button>`).join("") : `<p class="quiet">${esc(view.looked ? t("No computer found. Is Phone turned on in BDCoder's Settings?") : t("Looking for computers…"))}</p>`}`}
    </div>`
  }
  let lookTimer = null
  function lookAround() {
    clearInterval(lookTimer)
    N.discover()
    let n = 0
    lookTimer = setInterval(() => {
      if (view.name !== "connect") return clearInterval(lookTimer)
      N.discover()
      if (++n === 2 && !found.size && !view.typing) { view.looked = true; paint() }
    }, 3000)
  }
  function paintHome() {
    $("page").innerHTML = tree && !tree.length ? empty(t("No projects yet"), t("Open a folder in BDCoder on the computer first."))
      : online === "away" ? empty(t("Computer not found. Trying again…"), t("Check that BDCoder is open and both are on the same Wi-Fi.")) : skeleton
  }

  // ---------- all chats: the list at the left, like on the computer ----------
  const FEW = 5
  const unfolded = new Set() // projects whose chats are all shown
  let wantLive = false, soon = null
  const sideOpen = () => $("side").classList.contains("open")
  const projectOf = (dir) => (tree || []).find((p) => p.dir === dir)
  const nameOf = (c) => (c.title === "New session" ? t("New chat") : c.title)
  function openChat(p, id) { go({ name: "chat", id, dir: p.dir, project: p.name }, true); $("input").value = readStore("draft." + id, ""); grow() }
  function newChat(p) { go({ name: "chat", id: null, dir: p.dir, project: p.name }, true); $("input").value = readStore("draft.new", ""); grow() }

  async function loadTree() {
    const from = link
    const list = await ask("remote.projects")
    const chats = await Promise.all(list.map((p) => (p.chats ? ask("remote.chats", { dir: p.dir }).catch(() => []) : [])))
    if (from !== link) return
    tree = list.map((p, i) => ({ dir: p.dir, name: p.name, list: chats[i] }))
    // what runs on the computer right now, also what was started there
    busyChats = new Map(tree.flatMap((p) => p.list.filter((c) => c.busy).map((c) => [c.id, c.title === "New session" ? "" : c.title])))
    paintWorking()
    paintSide()
    if (wantLive) { wantLive = false; const live = newest((c) => c.busy); if (live && view.name === "chat" && view.id !== live[1].id) openChat(...idOf(live)) }
  }
  function treeSoon() { clearTimeout(soon); soon = setTimeout(() => { if (online === "on") loadTree().catch(() => {}) }, 400) }
  const newest = (is) => tree.flatMap((p) => p.list.filter(is).map((c) => [p, c])).sort((x, y) => y[1].updated - x[1].updated)[0]
  const idOf = ([p, c]) => [p, c.id]
  /** Where the app opens: the chat that is working, else the last one used here, else the newest. */
  function openFirst() {
    const last = readStore("last." + pc.id, "")
    const at = newest((c) => c.busy) || newest((c) => c.id === last) || newest(() => true)
    if (at) openChat(...idOf(at))
    else if (tree.length) newChat(tree[0])
    else paint()
  }

  function openSide() { $("input").blur(); paintSide(); $("side").classList.add("open"); $("side").inert = false; $("shade").hidden = false; $("side").querySelector(".on")?.scrollIntoView({ block: "center" }); if (online === "on") loadTree().catch(() => {}) }
  function closeSide() { $("side").classList.remove("open"); $("side").inert = true; $("shade").hidden = $("sheet").hidden }
  function paintSide() {
    const row = (c) => `<button type="button" class="chat-row${c.id === view.id ? " on" : ""}" data-chat="${esc(c.id)}"><span class="grow">${esc(nameOf(c))}</span>${busyChats.has(c.id) ? `<i class="mark" role="img" aria-label="${esc(t("Working"))}"></i>` : `<small>${esc(ago(c.updated))}</small>`}</button>`
    const html = `<div class="side-top"><div class="titles"><h1>${esc(pc ? pc.name : "BDCoder")}</h1><p><span class="dot ${online}"></span>${esc(online === "on" ? t("Connected") : t("Not connected"))}</p></div><button type="button" class="round" data-do="menu" aria-label="${esc(t("Menu"))}">${icon("menu")}</button></div><div class="side-list">` + (tree || []).map((p, i) => {
      // folded: the newest few, and always what works or is open
      const seen = unfolded.has(p.dir) ? p.list : p.list.filter((c, n) => n < FEW || busyChats.has(c.id) || c.id === view.id)
      return `<div class="proj"><b>${esc(p.name)}</b><button type="button" class="round" data-newin="${i}" aria-label="${esc(t("New chat"))}">${icon("plus")}</button></div>${seen.map(row).join("") || `<p class="none">${esc(t("No chats yet"))}</p>`}${seen.length < p.list.length ? `<button type="button" class="chat-row more" data-all="${i}">${esc(t("Show all {0}", p.list.length))}</button>` : ""}`
    }).join("") + "</div>"
    const el = $("side")
    if (el.dataset.html === html) return
    const top = el.querySelector(".side-list")?.scrollTop || 0
    el.dataset.html = html
    el.innerHTML = html
    el.querySelector(".side-list").scrollTop = top
  }
  // a finger to the right opens the list, to the left closes it
  let touch = null
  document.addEventListener("touchstart", (e) => {
    const p = e.touches[0]
    let wide = false // code and tables scroll sideways themselves
    for (let el = e.target; el && el !== document.body && !wide; el = el.parentElement) wide = el.scrollWidth > el.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(el).overflowX)
    touch = e.touches.length === 1 && !wide && $("sheet").hidden ? { x: p.clientX, y: p.clientY } : null
  }, { passive: true })
  document.addEventListener("touchend", (e) => {
    if (!touch) return
    const p = e.changedTouches[0], dx = p.clientX - touch.x, dy = Math.abs(p.clientY - touch.y)
    touch = null
    if (Math.abs(dx) < 70 || dy > 45 || !window.getSelection().isCollapsed) return
    if (dx > 0 && !sideOpen() && view.name !== "connect") openSide()
    else if (dx < 0 && sideOpen()) closeSide()
  }, { passive: true })

  // ---------- one chat ----------
  let painting = 0
  const visuals = new Map() // call id -> live preview card
  const opened = new Set() // groups the user folded open

  function leaveChat() { if (chat && link && chat.sessionId) link.request("agent.unwatch", { sessionId: chat.sessionId }).catch(() => {}); saveDraft(); chat = null; visuals.clear(); opened.clear(); paintWorking() }
  function takeChat(s) {
    const old = chat && chat.sessionId === s.id ? chat : null
    const st = R.stateFromSession(s)
    if (s.live) {
      if (s.live.thinking) { const th = { kind: "thinking", text: s.live.thinking, live: !s.live.text, startedAt: Date.now() }; st.items.push(th); if (th.live) st.thinking = th }
      if (s.live.text) { st.current = { kind: "assistant", text: s.live.text }; st.items.push(st.current) }
    }
    chat = Object.assign(st, { dir: s.dir, more: s.more || 0, last: old ? old.last : 60 })
  }
  async function loadChat() {
    const here = view
    if (!here.id) { paintChat(); return }
    const s = await ask("agent.open", { sessionId: here.id, last: (chat && chat.last) || 60 })
    if (view !== here) return
    const first = !chat || chat.sessionId !== s.id
    const page = $("page"), fromEnd = page.scrollHeight - page.scrollTop
    takeChat(s)
    paint()
    if (first) { $("input").value = readStore("draft." + here.id, ""); grow(); page.scrollTop = page.scrollHeight }
    else if (here.keepPlace) { here.keepPlace = false; page.scrollTop = page.scrollHeight - fromEnd }
  }
  function saveDraft() { if (view.name === "chat") writeStore("draft." + (view.id || "new"), $("input").value) }

  function stepHtml(it, i) {
    if (it.kind === "thinking") return `<div class="step think"><button type="button" data-open="${i}"><span class="s-name">${esc(it.secs ? t("Thought for {0}s", it.secs) : t("Thought"))}</span></button>${it.open ? `<div class="s-more">${esc(it.text)}</div>` : ""}</div>`
    const sub = R.rowSubtitle(it.name, it.args, chat.dir, it.durationMs)
    return `<div class="step ${esc(it.status)}"><button type="button" data-open="${i}"><span class="s-ic">${icon(window.VcIcons ? window.VcIcons.toolIcon(it.name) : "tool")}</span><span class="s-name">${esc(R.rowLabel(it.name, it.args))}</span><span class="s-sub">${esc(sub)}</span><span class="s-mark">${it.status === "running" ? "" : it.status === "error" ? "✕" : it.status === "stopped" ? "■" : "✓"}</span></button>${it.open ? `<div class="s-more mono">${esc(it.output || JSON.stringify(it.args, null, 1))}</div>` : ""}</div>`
  }
  function blockHtml(b) {
    if (b.kind === "group") {
      const rows = b.indexes.map((i) => [chat.items[i], i])
      const live = rows.find(([it]) => it.kind === "thinking" && it.live)
      if (rows.length === 1) return live ? liveThought(live[0], live[1]) : stepHtml(rows[0][0], rows[0][1])
      const key = rows[0][1] + chat.more, open = opened.has(key)
      // while it works the last few steps stay in sight; afterwards one line
      const seen = open ? rows : b.running ? rows.slice(-3) : []
      return `<div class="group${b.running ? " running" : ""}"><button type="button" class="g-head" data-group="${key}"><span>${esc(t("{0} steps", b.steps))} · ${esc(b.labels.slice(0, 4).join(" · "))}</span>${icon("down")}</button>${seen.map(([it, i]) => (it.live ? liveThought(it, i) : stepHtml(it, i))).join("")}</div>`
    }
    const it = chat.items[b.index]
    if (b.kind === "visual") return `<div data-visual="${esc(it.id)}"></div>`
    if (it.kind === "user") return `<div class="me">${(it.images || []).map((p) => `<img alt="${esc(t("Picture"))}" src="data:${esc(p.mime)};base64,${esc(p.data)}">`).join("")}${it.imagesLeftOut ? `<small>${esc(t("Picture"))} ×${it.imagesLeftOut}</small>` : ""}${it.text ? `<div>${esc(it.text)}</div>` : ""}</div>`
    if (it.kind === "assistant") return it.text ? `<div class="md"${chat.busy && it === chat.current ? " data-writing" : ""}>${md(it.text)}</div>` : ""
    return `<div class="note ${esc(it.kind)}">${esc(it.text)}</div>`
  }
  /** One line whose words glide left (lib/thought-line.js); the text goes in after drawing. */
  const liveThought = (it, i) => `<div class="thought live" data-i="${i}"><div class="thought-head">${window.thoughtLineHtml(esc(t("Thinking")))}${window.thoughtLineRun}</div></div>`
  /** What a block needs beyond its markup: a live preview, and folding of long text. */
  function finish(el, it) {
    if (!it) return
    if (it.name === "show_visual") {
      if (!visuals.has(it.id)) visuals.set(it.id, window.makeVisualCard(it.args))
      el.firstElementChild.append(visuals.get(it.id))
    } else if (it.kind === "user" && it.text) window.foldLongMessage(el.querySelector(".me > div"), it.text)
    else if (it.kind === "assistant" && !el.querySelector("[data-writing]")) window.foldLongBoxes(el)
  }

  function schedule() { if (painting) return; painting = setTimeout(() => { painting = 0; if (view.name === "chat") paintChat() }, 90) }
  function paintChat() {
    paintTop(); paintComposer(); paintWorking()
    const page = $("page")
    if (!view.id) { page.innerHTML = empty(t("What should BDCoder do?"), t("Type or speak")); return }
    if (!chat) { page.innerHTML = skeleton; return }
    const picking = !window.getSelection().isCollapsed && page.contains(window.getSelection().anchorNode)
    const stick = !picking && page.scrollHeight - page.scrollTop - page.clientHeight < 90
    let list = $("items")
    if (!list) { page.innerHTML = '<div id="older"></div><div id="items"></div><div id="todos"></div><div id="wait" hidden><i></i><i></i><i></i></div>'; list = $("items") }
    const older = chat.more ? `<button class="big plain" type="button" data-do="older">${esc(t("Show older messages"))}</button>` : chat.items.length ? "" : empty(t("What should BDCoder do?"), t("Type or speak"))
    if ($("older").innerHTML !== older) $("older").innerHTML = older
    const blocks = R.timelineBlocks(chat.items, chat.busy)
    blocks.forEach((b, i) => {
      const html = blockHtml(b)
      if (list.children[i] && list.children[i]._html === html) return
      const el = document.createElement("div")
      el.className = "item"
      el._html = html
      el.innerHTML = html
      finish(el, chat.items[b.index])
      if (list.children[i]) list.replaceChild(el, list.children[i])
      else list.appendChild(el)
    })
    while (list.children.length > blocks.length) list.lastChild.remove()
    for (const el of list.querySelectorAll(".thought.live")) { const it = chat.items[Number(el.dataset.i)]; if (it) window.thoughtLineSet(el, it.text) }
    const done = chat.todos.filter((x) => x.status === "completed").length
    $("todos").innerHTML = chat.todos.length && (chat.busy || done < chat.todos.length) ? `<div class="todo"><b>${esc(t("Tasks {0}/{1}", done, chat.todos.length))}</b>${chat.todos.map((x) => `<span class="${esc(x.status)}">${esc(x.mark)} ${esc(x.text)}</span>`).join("")}</div>` : ""
    const last = chat.items[chat.items.length - 1]
    $("wait").hidden = !(chat.busy && !chat.permissions.length && !chat.forms.length && (!last || last.kind !== "assistant") && !(last && last.live))
    paintCards()
    if (stick) page.scrollTop = page.scrollHeight
  }
  function paintCards() {
    const html = chat.permissions.map((p) => {
      const names = { once: t("Allow"), deny: t("Reject") }
      return `<div class="card${p.view.critical ? " critical" : ""}"><b>${esc(t(p.view.title))}</b><pre>${esc(p.view.subject)}</pre><div class="btns">${p.view.buttons.map((b) => `<button type="button" class="${b.id === "once" ? "main" : ""}" data-perm="${esc(p.permissionId)}" data-say="${esc(b.id)}">${esc(b.id === "always" ? b.label.replace("Always allow", t("Always allow")) : names[b.id] || b.label)}</button>`).join("")}</div></div>`
    }).join("") + chat.forms.map((f) => `<form class="card" data-form="${esc(f.id)}"><b>${esc(f.title)}</b>${f.fields.map((fl) => `<fieldset data-key="${esc(fl.key)}" data-multi="${fl.multi ? 1 : ""}"><legend>${esc([fl.title !== f.title ? fl.title : "", fl.description].filter(Boolean).join(": "))}</legend>${fl.detail ? `<div class="md">${md(fl.detail)}</div>` : ""}${fl.options.map((o, i) => `<label class="opt"><input type="${fl.multi ? "checkbox" : "radio"}" name="${esc(f.id + fl.key)}" value="${esc(o.value)}"${!i && !fl.multi ? " checked" : ""}><span><b>${esc(o.label)}</b>${o.description ? `<small>${esc(o.description)}</small>` : ""}</span></label>`).join("")}${fl.custom ? `<input class="own" placeholder="${esc(t("Your own answer"))}">` : ""}</fieldset>`).join("")}<div class="btns"><button type="submit" class="main">${esc(t("Send answer"))}</button><button type="button" data-skip="${esc(f.id)}">${esc(t("Skip"))}</button></div></form>`).join("")
    if ($("cards").dataset.html !== html || !$("cards").firstChild !== !html) { $("cards").dataset.html = html; $("cards").innerHTML = html }
  }
  function modelName(key) {
    const p = String(key || "")
    if (!p) return t("Model")
    if (p.startsWith("group:") || p.startsWith("group/")) { const g = models && models.fallbacks.find((x) => x.key.slice(6) === p.slice(6)); return g ? g.label : p.slice(6) }
    const slash = p.indexOf("/")
    if (slash > 0) return p.slice(slash + 1).split("/").pop()
    const own = models && models.providers.find((x) => x.provider === p)
    const def = own && (own.models.find((m) => m.isDefault) || own.models[0])
    return def ? def.label.split("/").pop() : p
  }
  function paintComposer() {
    const words = $("input").value.trim() || pics.length
    const stop = !!(chat && chat.busy && !words)
    const send = $("send")
    if (send.dataset.show !== String(stop)) { send.dataset.show = String(stop); send.innerHTML = icon(stop ? "stop" : "send"); send.setAttribute("aria-label", stop ? t("Stop") : t("Send")) }
    send.classList.toggle("stop", stop)
    send.classList.toggle("dim", !stop && !words)
    $("input").placeholder = chat && chat.busy ? t("Write while it works…") : t("Type or speak")
    const m = `<span>${esc(modelName(chat ? chat.profile : view.profile || (models && models.current)))}</span>${icon("down")}`
    if ($("model").dataset.html !== m) { $("model").dataset.html = m; $("model").innerHTML = m }
    $("mode").textContent = R.modeLabel(chat ? chat.access : view.access || "auto", chat && chat.planMode)
    const q = chat ? chat.queued : []
    $("queued").hidden = !q.length
    $("queued").textContent = q.length ? t("Waiting: {0}", q.map((x) => x.text.slice(0, 50)).join(" · ")) : ""
    $("pics").innerHTML = pics.map((p, i) => `<button type="button" data-unpic="${i}"><img alt="${esc(t("Picture"))}" src="data:${p.mime};base64,${p.data}"><i>✕</i></button>`).join("")
  }
  /** While a chat works the phone keeps listening in the background (with a quiet notification). */
  let busyChats = new Map(), told = ""
  function paintWorking() {
    if (chat && chat.sessionId) { if (chat.busy) busyChats.set(chat.sessionId, chat.title === "New session" ? "" : chat.title); else busyChats.delete(chat.sessionId) }
    const now = busyChats.size ? [...busyChats.values()].pop() || t("New chat") : ""
    if (view.name === "chat") paintTop()
    if (now !== told) { told = now; N.working(!!now, t("BDCoder is working"), now) }
  }

  // ---------- news from the computer ----------
  function onNews(method, p) {
    if (method === "remote.news") {
      if (p.what === "started") busyChats.set(p.sessionId, p.title)
      if (p.what === "done") busyChats.delete(p.sessionId)
      paintWorking()
      const say = { done: p.reason === "error" ? t("Stopped with an error") : p.reason === "interrupted" ? "" : t("Done"), permission: t("Needs your permission"), question: t("Has a question for you") }[p.what]
      if (say && (document.hidden || view.id !== p.sessionId)) N.notify(p.title === "New session" ? t("New chat") : p.title, say, JSON.stringify({ id: p.sessionId, dir: p.dir }))
      if (view.name === "home") refresh()
      else treeSoon()
      return
    }
    if (method !== "agent.event" || !chat || p.sessionId !== chat.sessionId) return
    if (p.type === "prompt.sent") { chat.items.push({ kind: "user", text: p.text }); chat.busy = true }
    else if (p.type === "remote.changed") { if (p.title) chat.title = p.title; if (p.profile) chat.profile = p.profile }
    else R.applyEvent(chat, p)
    schedule()
    // the saved chat is the truth: title, pictures and anything typed elsewhere
    if (p.type === "done") setTimeout(() => { if (view.name === "chat" && view.id === p.sessionId) refresh() }, 500)
  }

  // ---------- sending ----------
  let pics = [], sending = false
  async function send() {
    const text = $("input").value.trim()
    if (chat && chat.busy && !text && !pics.length) return ask("agent.stop", { sessionId: chat.sessionId }).catch((e) => toast(e.message))
    if ((!text && !pics.length) || sending) return
    if (listening) stopVoice()
    sending = true
    const files = pics, here = view
    try {
      if (!here.id) {
        const s = await ask("agent.create", { dir: here.dir, profile: here.profile, access: here.access })
        if (view !== here) return
        here.id = s.id
        writeStore("draft.new", "")
        writeStore("last." + pc.id, s.id)
        takeChat(s)
        treeSoon()
      }
      await ask("agent.prompt", { sessionId: here.id, text, files })
      $("input").value = ""
      pics = []
      saveDraft(); grow()
      if (view === here) { paintChat(); $("page").scrollTop = $("page").scrollHeight }
    } catch (e) { toast(e.message) }
    sending = false
  }
  function grow() { const el = $("input"); el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 160) + "px"; paintComposer() }
  /** Pictures are made smaller on the phone, so they arrive fast. */
  async function addPictures(list) {
    for (const f of [...list].slice(0, 6 - pics.length)) {
      try {
        const bmp = await createImageBitmap(f)
        const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
        const c = document.createElement("canvas")
        c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
        c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height)
        pics.push({ mime: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1] })
      } catch { toast(f.name) }
    }
    paintComposer()
  }

  // ---------- voice ----------
  let listening = false, before = "", voiceLang = readStore("voice", "bn-BD")
  function startVoice() { before = $("input").value.trim(); listening = true; paintVoice(t("Listening…")); N.listen(voiceLang) }
  function stopVoice() { listening = false; N.stopListening(); paintVoice("") }
  function paintVoice(text) {
    $("voice").hidden = !listening
    $("voice-text").textContent = text
    $("voice-lang").textContent = voiceLang.startsWith("bn") ? "বাংলা" : "English"
    $("mic").classList.toggle("on", listening)
  }
  function onVoice(v) {
    if (v.state === "level") { $("voice-dot").style.transform = `scale(${1 + Math.max(0, Math.min(10, v.level)) / 8})`; return }
    if (v.text) { $("input").value = [before, v.text].filter(Boolean).join(" "); grow() }
    if (v.state === "partial") return
    if (v.state === "final") { listening = false; paintVoice(""); saveDraft(); return }
    if (!listening) return
    listening = false
    paintVoice("")
    toast({ denied: t("The microphone is not allowed. Turn it on in the phone's app settings."), none: t("Voice typing is not available on this phone. Use the keyboard's own microphone.") }[v.state] || t("Nothing was heard. Try again."))
  }

  // ---------- sheets ----------
  function sheet(html) { closeSide(); $("sheet").innerHTML = `<i class="grip"></i>${html}`; $("sheet").hidden = $("shade").hidden = false }
  function closeSheet() { $("sheet").hidden = true; $("shade").hidden = !sideOpen() }
  async function modelSheet() {
    try { models = await ask("agent.models") } catch (e) { return toast(e.message) }
    const now = chat ? chat.profile : view.profile || models.current
    sheet(`<h2>${esc(t("Model"))}</h2><input id="find" placeholder="${esc(t("Search models"))}" autocomplete="off"><div id="found"></div>`)
    const list = () => {
      const q = $("find").value.trim().toLowerCase()
      const row = (key, label, on) => `<button class="pick${on ? " on" : ""}" type="button" data-model="${esc(key)}"><span>${esc(label)}</span>${on ? icon("check") : ""}</button>`
      const groups = models.providers.filter((p) => p.hasKey).map((p) => [p.label, p.models.filter((m) => (p.label + " " + m.label).toLowerCase().includes(q)).map((m) => row(m.key, m.label, m.key === now || (now === p.provider && m.isDefault)))])
      groups.unshift([t("Fallback groups"), models.fallbacks.filter((g) => g.label.toLowerCase().includes(q)).map((g) => row(g.key, g.label, String(now).slice(6) === g.key.slice(6) && /^group/.test(now)))])
      $("found").innerHTML = groups.filter((g) => g[1].length).map((g) => `<h3>${esc(g[0])}</h3>${g[1].join("")}`).join("") || `<p class="quiet">${esc(t("No model found"))}</p>`
    }
    $("find").addEventListener("input", list)
    list()
  }
  function modeSheet() {
    const now = chat ? chat.access : view.access || "auto"
    sheet(`<h2>${esc(t("Permission mode"))}</h2>` + [["ask", "Ask", "Asks before every change and command"], ["auto", "Auto", "Small steps run by themselves, risky ones ask"], ["full", "Full Access", "Runs everything without asking"]]
      .map(([id, a, b]) => `<button class="pick${id === now ? " on" : ""}" type="button" data-mode="${id}"><span>${esc(t(a))}<small>${esc(t(b))}</small></span>${id === now ? icon("check") : ""}</button>`).join(""))
  }
  function renameSheet() {
    if (chat) sheet(`<h2>${esc(t("Rename"))}</h2><form id="rename"><input id="new-name" value="${esc(chat.title)}" maxlength="120"><button class="big" type="submit">${esc(t("Save"))}</button></form>`)
  }
  function menuSheet() {
    sheet(`<h2>${esc(t("Computer"))}</h2>` + computers.map((c) => `<button class="pick${c === pc ? " on" : ""}" type="button" data-pc="${esc(c.id)}"><span>${esc(c.name)}<small>${esc(c.addresses[0])}</small></span>${c === pc ? icon("check") : ""}</button>`).join("") +
      `<button class="pick" type="button" data-do="add">${esc(t("Add a computer"))}</button><button class="pick" type="button" data-do="lang"><span>${esc(t("Language"))}<small>${lang === "bn" ? "বাংলা → English" : "English → বাংলা"}</small></span></button><button class="pick bad" type="button" data-do="forget">${esc(t("Remove this computer"))}</button><p class="quiet">BDCoder Remote ${esc(N.version())}</p>`)
  }
  let toastTimer = null
  function toast(text) {
    document.querySelector(".toast")?.remove()
    const el = document.createElement("div")
    el.className = "toast"; el.setAttribute("role", "status"); el.textContent = text
    document.body.appendChild(el)
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.remove(), 3200)
  }
  function confirmPair(p) {
    sheet(`<h2>${esc(t("Connect to {0}?", p.name))}</h2><p>${esc(t("Only do this if you opened this code yourself on your computer."))}</p><button class="big" type="button" id="yes-pair">${esc(t("Connect"))}</button><button class="big plain" type="button" data-do="close">${esc(t("Cancel"))}</button>`)
    $("yes-pair").addEventListener("click", () => { closeSheet(); if (view.name !== "connect") go({ name: "connect" }); pair(p) })
  }

  // ---------- taps ----------
  const ACT = {
    back, menu: menuSheet, rename: renameSheet, side: openSide, close: closeSheet, scan: () => N.scan(),
    type: () => { view.typing = {}; view.error = ""; paint() }, untype: () => { view.typing = null; view.error = ""; paint() },
    lang: () => { lang = lang === "bn" ? "en" : "bn"; writeStore("lang", lang); document.documentElement.lang = lang; closeSheet(); $("send").dataset.show = ""; labels(); if ($("items")) $("items").textContent = ""; visuals.clear(); paintLine(); paint() },
    new: () => { const p = projectOf(view.dir) || (tree && tree[0]); if (p) newChat(p) },
    older: () => { chat.last += 100; view.keepPlace = true; refresh() },
    add: () => go({ name: "connect" }),
    forget: () => { hangUp(); computers = computers.filter((c) => c !== pc); pc = computers[0] || null; tree = null; busyChats.clear(); paintWorking(); saveComputers(); online = "off"; go({ name: pc ? "home" : "connect" }, true); dial() },
  }
  document.addEventListener("click", (e) => {
    if (e.target.id === "shade") return $("sheet").hidden ? closeSide() : closeSheet()
    const el = e.target.closest("button, a[data-url]")
    if (!el) return
    const d = el.dataset
    if (d.url !== undefined) { e.preventDefault(); if (/^https?:/i.test(d.url)) N.openUrl(d.url); return }
    if (d.do) return ACT[d.do] && ACT[d.do]()
    if (d.newin !== undefined) return newChat(tree[d.newin])
    if (d.all !== undefined) { unfolded.add(tree[d.all].dir); return paintSide() }
    if (d.chat) { const p = tree.find((x) => x.list.some((c) => c.id === d.chat)); return p && d.chat !== view.id ? openChat(p, d.chat) : closeSide() }
    if (d.near) { const c = found.get(d.near); view.typing = { fixed: true, name: c.name, address: `${c.address}:${c.port}` }; view.error = ""; paint(); $("code-code").focus(); return }
    if (d.open !== undefined) { const it = chat.items[d.open]; it.open = !it.open; return paintChat() }
    if (d.group !== undefined) { const k = Number(d.group); opened.has(k) ? opened.delete(k) : opened.add(k); return paintChat() }
    if (d.copy !== undefined) { const text = el.parentElement.querySelector("pre").innerText; navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast(t("Copied")), () => {}) : 0; return }
    if (d.unpic !== undefined) { pics.splice(Number(d.unpic), 1); return paintComposer() }
    if (d.perm) { chat.permissions = chat.permissions.filter((p) => p.permissionId !== d.perm); paintChat(); return ask("agent.permission", { permissionId: d.perm, decision: d.say }).catch((x) => toast(x.message)) }
    if (d.skip) { chat.forms = chat.forms.filter((f) => f.id !== d.skip); paintChat(); return ask("agent.dismiss", { formId: d.skip }).catch((x) => toast(x.message)) }
    if (d.model) {
      closeSheet()
      if (!chat) { view.profile = d.model; return paintComposer() }
      return ask("agent.model", { sessionId: chat.sessionId, profile: d.model }).then((r) => { if (chat) { chat.profile = r.profile; paintComposer() } }).catch((x) => toast(x.message))
    }
    if (d.mode) {
      closeSheet()
      if (!chat) { view.access = d.mode; return paintComposer() }
      return ask("agent.mode", { sessionId: chat.sessionId, access: d.mode }).then((r) => { if (chat) { chat.access = r.access; paintComposer() } }).catch((x) => toast(x.message))
    }
    if (d.pc) { closeSheet(); const next = computers.find((c) => c.id === d.pc); if (next === pc) return; hangUp(); pc = next; tree = null; models = null; busyChats.clear(); paintWorking(); saveComputers(); online = "off"; tries = 0; go({ name: "home" }, true); return dial() }
    if (el.id === "send") return send()
    if (el.id === "model") return modelSheet()
    if (el.id === "mode") return modeSheet()
    if (el.id === "mic") return listening ? stopVoice() : startVoice()
    if (el.id === "voice-lang") { voiceLang = voiceLang.startsWith("bn") ? "en-US" : "bn-BD"; writeStore("voice", voiceLang); N.stopListening(); return startVoice() }
    if (el.id === "add-pic") return $("file").click()
  })
  document.addEventListener("submit", (e) => {
    e.preventDefault()
    const f = e.target
    if (f.id === "code-form") {
      const address = view.typing.fixed ? view.typing.address : $("code-address").value.trim()
      const code = $("code-code").value
      const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(address)
      Object.assign(view.typing, { address, code })
      if (!m || code.replace(/[^0-9a-z]/gi, "").length !== 10) { view.error = t("The code is wrong or too old. Press New code on the computer."); return paint() }
      return pair({ addresses: [m[1]], port: Number(m[2]) || 41934, code })
    }
    if (f.id === "rename") { const title = $("new-name").value.trim(); closeSheet(); if (title && chat) { chat.title = title; paintTop(); ask("agent.rename", { sessionId: chat.sessionId, title }).catch((x) => toast(x.message)) } return }
    if (f.dataset.form) {
      const answer = {}
      for (const set of f.querySelectorAll("fieldset")) {
        const picked = [...set.querySelectorAll("input:checked")].map((x) => x.value), own = set.querySelector(".own")
        const multi = !!set.dataset.multi
        if (own && own.value.trim()) { if (multi) picked.push(own.value.trim()); else picked.splice(0, 9, own.value.trim()) }
        answer[set.dataset.key] = multi ? picked : picked[0] || ""
      }
      chat.forms = chat.forms.filter((x) => x.id !== f.dataset.form)
      paintChat()
      ask("agent.answer", { formId: f.dataset.form, answer }).catch((x) => toast(x.message))
    }
  })
  $("input").addEventListener("input", grow)
  $("input").addEventListener("change", saveDraft)
  $("file").addEventListener("change", () => { addPictures($("file").files); $("file").value = "" })
  let hiddenAt = 0
  document.addEventListener("visibilitychange", () => { if (document.hidden) hiddenAt = Date.now(); else if (view.name === "chat" && Date.now() - hiddenAt > 600000 && !(chat && chat.busy) && !$("input").value.trim() && !pics.length) { wantLive = true }
    if (!document.hidden) { tries = 0; if (online !== "on") dial(); else refresh() } else saveDraft() })
  window.addEventListener("online", () => { tries = 0; dial() })

  /** Calls from the phone (MainActivity.kt). */
  window.onNative = (what, v) => {
    if (what === "back") back()
    else if (what === "voice") onVoice(v)
    else if (what === "scan" || what === "link") {
      if (v.error) { if (v.error !== "cancelled") { view.typing = {}; view.error = t("Scanning did not work here. Type the code instead."); paint() } return }
      const p = L.readLink(v.text)
      if (!p) { if (view.name === "connect") { view.error = t("This is not a BDCoder code."); paint() } return }
      what === "scan" ? pair(p) : confirmPair(p)
    } else if (what === "found") {
      if (!v || v.bdcoder !== 1 || typeof v.id !== "string" || !(v.port > 0)) return
      const known = computers.find((c) => c.id === v.id)
      if (known && (known.addresses[0] !== v.address || known.port !== v.port)) {
        known.addresses = [v.address, ...known.addresses.filter((a) => a !== v.address)].slice(0, 6)
        known.port = v.port
        saveComputers()
        if (known === pc && online !== "on") { tries = 0; dial() }
      }
      const isNew = !found.has(v.id)
      found.set(v.id, { id: v.id, name: String(v.name || "BDCoder").slice(0, 60), address: v.address, port: v.port })
      if (isNew && view.name === "connect" && !view.typing) paint()
    } else if (what === "open") {
      let at = null
      try { at = JSON.parse(v.data) } catch {}
      if (at && at.id && pc && view.id !== at.id) go({ name: "chat", id: at.id, dir: at.dir, project: String(at.dir || "").split(/[\\/]/).pop() }, false)
    } else if (what === "resume") { if (online !== "on") { tries = 0; dial() } }
  }

  function labels() {
    $("mic").innerHTML = icon("mic"); $("mic").setAttribute("aria-label", t("Speak"))
    $("add-pic").innerHTML = icon("image"); $("add-pic").setAttribute("aria-label", t("Add a picture"))
    $("input").setAttribute("aria-label", t("Type or speak"))
  }
  document.documentElement.lang = lang
  labels()
  view = { name: pc ? "home" : "connect" }
  show()
  dial()
  // learn the model names early, so the chip never shows a bare id
  const early = setInterval(() => { if (online !== "on") return; clearInterval(early); ask("agent.models").then((m) => { models = m; if (view.name === "chat") paintComposer() }).catch(() => {}) }, 700)
})()
