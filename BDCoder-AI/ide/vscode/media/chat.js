// BDCoder chat panel (webview side). Talks to the extension with postMessage;
// the extension talks to the BDCoder engine. The look follows the desktop app:
// the same message bubbles, "Thinking" box, activity rows (.act) and line icons
// (media/app/icons.js) and the same safe markdown (media/app/markdown.js).
// The event reducer lives in lib/render.js (window.BDRender).
;(function () {
  "use strict"
  const vscode = window.__bdVsCode || (window.__bdVsCode = acquireVsCodeApi())
  const R = window.BDRender
  const $ = (id) => document.getElementById(id)
  const esc = R.escapeHtml

  let state = R.emptyState(null)
  let info = { models: { providers: [], fallbacks: [] }, styles: [], thinking: ["none", "low", "medium", "high"], settings: {} }
  let status = { connected: false }
  let composer = { model: "", mode: "ask", thinking: "", style: "default", sendWith: "enter", showThinking: false, showDetails: false }
  let files = [] // { name, mime, data }
  let view = "chat"
  let voice = "idle" // idle | recording | working
  let voiceRun = 0 // the current recording; words from an older one are dropped
  let voiceFrom = 0
  let historyRows = []
  let rewound = null // the message a rewind is putting back into the box
  let changes = null // what the agent changed last: { step, turn, redo }
  let rwItem = -1
  const saved = vscode.getState() || {}
  if (saved.draft) setTimeout(() => { $("input").value = saved.draft }, 0)

  const post = (type, data = {}) => vscode.postMessage({ type, ...data })
  const remember = () => vscode.setState({ draft: $("input").value })
  // A few panel-only glyphs drawn in the same 24x24, 1.7-stroke style as the app's set.
  const EXTRA = {
    send: '<path d="M12 19V5.5M6 11.5l6-6 6 6"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
    chevron: '<path d="m7 10 5 5 5-5"/>',
    check: '<path d="m5.5 12.5 4.2 4.2 8.8-9.2"/>',
    close: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5v-1a2.5 2.5 0 0 0-2.5-2.5H7A2.5 2.5 0 0 0 4.5 7.5v6A2.5 2.5 0 0 0 7 16h1.5"/>',
    rewind: '<path d="M4.5 5v5h5"/><path d="M5 9.8A7.5 7.5 0 1 1 5.2 15"/>',
    exportFile: '<path d="M12 14.5V4M8 8l4-4 4 4M5 14.5v3A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-3"/>',
    importFile: '<path d="M12 4v10.5M8 10.5l4 4 4-4M5 14.5v3A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-3"/>',
    paperclip: '<path d="M20 11.5 12.2 19.3a5 5 0 0 1-7-7L13 4.4a3.3 3.3 0 0 1 4.7 4.7L10 16.8a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
    at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.3a2.7 2.7 0 0 0 5.4 0V12a8.9 8.9 0 1 0-3.5 7.1"/>',
  }
  const icon = (name) => {
    if (EXTRA[name]) return `<svg class="vc-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTRA[name]}</svg>`
    try { const n = window.VcIcons && window.VcIcons.svg(name); return n ? n.outerHTML : "" } catch { return "" }
  }

  /** The app's markdown (marked + DOMPurify), with a Copy bar on code blocks. */
  function md(text) {
    if (!window.renderMarkdown) return R.markdown(text)
    const box = document.createElement("div")
    const out = window.renderMarkdown(text)
    if (out instanceof window.Node) box.appendChild(out)
    else box.innerHTML = out
    for (const pre of box.querySelectorAll("pre")) {
      const code = pre.querySelector("code")
      const lang = (code && (/language-([\w+#.-]+)/.exec(code.className) || [])[1]) || "code"
      const wrap = document.createElement("div")
      wrap.className = "code"
      wrap.innerHTML = `<div class="code-bar"><span>${esc(lang)}</span><button class="copy" data-copy>Copy</button></div>`
      pre.replaceWith(wrap)
      wrap.appendChild(pre)
    }
    for (const a of box.querySelectorAll("a[href]")) { a.dataset.href = a.getAttribute("href"); a.setAttribute("href", "#") }
    return box.innerHTML
  }

  // ---------- transcript (the app's markup) ----------
  const visuals = new Map() // call id -> live preview card (kept, so it does not start again)
  const STATE_MARK = { running: "●", done: "✓", error: "✕", stopped: "■" }
  function itemHtml(it, i) {
    if (it.kind === "user") {
      const pics = (it.images || []).map((p, n) => `<button class="pic" type="button" data-pic="${i}:${n}" title="Click to enlarge"><img alt="Picture ${n + 1}" src="data:${esc(p.mime)};base64,${esc(p.data)}"></button>`).join("")
      const more = it.imagesLeftOut ? `<span class="pics-more">${it.imagesLeftOut} older picture${it.imagesLeftOut === 1 ? "" : "s"} not shown</span>` : ""
      return `<div class="msg user">${pics || more ? `<div class="pics">${pics}${more}</div>` : ""}${it.text ? `<div class="bubble">${esc(it.text)}</div>` : ""}<div class="msg-meta">${it.text ? `<button class="meta-btn" type="button" data-copyitem="${i}" title="Copy">${icon("copy")}</button>` : ""}<button class="meta-btn" type="button" data-rewind="${i}" title="Rewind to here" aria-haspopup="menu">${icon("rewind")}</button></div></div>`
    }
    if (it.kind === "assistant") return it.text ? `<div class="msg assistant"${state.busy && it === state.current ? " data-writing" : ""}><div class="bubble md">${md(it.text)}</div><div class="msg-meta"><button class="meta-btn" type="button" data-copyitem="${i}" title="Copy">${icon("copy")}</button></div></div>` : ""
    if (it.kind === "thinking") {
      // Live: one line whose words glide left (renderer/thought-line.js); the
      // text goes in after drawing. Done: "Thought for Ns". A click opens either.
      const open = R.thoughtOpen(it)
      const secs = it.live ? Math.max(0, Math.round((Date.now() - (it.startedAt || Date.now())) / 1000)) : 0
      return `<div class="thought${it.live ? " live" : ""}${open ? " open" : ""}" data-i="${i}"><div class="thought-head" data-think="${i}">${it.live ? window.thoughtLineHtml(esc(R.thoughtLabel(it))) : `<span class="th-label">${esc(R.thoughtLabel(it))}</span>`}<span class="th-dur" data-since="${it.live ? it.startedAt || "" : ""}">${it.live ? secs + "s" : ""}</span>${it.live ? window.thoughtLineRun : ""}<span class="th-chev">▸</span></div><div class="th-body">${it.live ? "" : esc(it.text)}</div></div>`
    }
    if (it.kind === "compaction") return `<div class="ctxd-card${it.live ? " running" : ""}${it.open ? " open" : ""}"><button type="button" class="ctxd-head" data-compacted="${i}" aria-expanded="${!!it.open}"><span class="ctxd-title">${esc(it.text)}</span></button>${it.open && it.summary ? `<div class="ctxd-sum md">${md(it.summary)}</div>` : ""}</div>`
    if (it.kind === "notice") return `<div class="msg notice">${esc(it.text)}</div>`
    if (it.kind === "error") return `<div class="msg error">${esc(it.text)}</div>`
    if (it.kind === "tool") {
      // The app's step row: plain name, what it works on, its time; only trouble gets a mark.
      const label = R.rowLabel(it.name, it.args)
      const p = R.rowParts(it, composer.folder)
      const cls = it.status === "running" ? "running" : it.status === "error" ? "failed" : "done"
      const open = it.open === undefined ? composer.showDetails && it.status !== "running" : it.open
      const mark = it.status === "running" ? "●" : p.exit !== null ? `Exit ${p.exit}` : it.status === "error" ? "Failed" : it.status === "stopped" ? "Stopped" : ""
      return `<div class="act tool ${cls}${p.exit !== null ? " has-exit" : ""}${open ? " open" : ""}${/^(bash|shell)$/.test(it.name) ? " shell" : ""}" data-i="${i}"><div class="act-head" data-acti="${i}"><span class="act-title">${esc(label)}</span><span class="act-sub" title="${esc(p.full)}">${p.dim ? `<span class="act-dim">${esc(p.dim)}</span>` : ""}${esc(p.main)}${p.tail ? `<span class="act-dim">${esc(p.tail)}</span>` : ""}</span>${p.time ? `<span class="act-time">${esc(p.time)}</span>` : ""}${it.autoApproved ? `<span class="act-auto">auto-approved</span>` : ""}${mark ? `<span class="act-state">${esc(mark)}</span>` : ""}</div>${p.command ? `<pre class="act-body">${esc(p.command)}</pre>` : ""}${it.output && !(it.name === "show_visual" && it.status !== "error") ? `<pre class="act-body">${esc(it.output)}</pre>` : ""}</div>`
    }
    return ""
  }
  const groupView = new Map() // first item index -> { collapsed, showAll }
  function blockHtml(b) {
    if (b.kind === "visual") return `<div class="visual-place" data-visual="${esc(state.items[b.index].id || b.index)}"></div>`
    if (b.kind === "single") return itemHtml(state.items[b.index], b.index)
    const key = b.indexes[0]
    const gv = groupView.get(key) || {}
    const hidden = b.indexes.length - 6
    const trim = hidden > 2 && !gv.showAll
    const rows = b.indexes.map((i, n) => (trim && n < hidden ? "" : itemHtml(state.items[i], i))).join("")
    return `<div class="used-group timeline-group steps-visible${b.running ? " is-running" : ""}${b.failed ? " has-failed" : ""}${gv.collapsed ? " collapsed" : ""}${b.tools < 2 ? " solo" : ""}" data-group="${key}"><button type="button" class="used-head" data-grouphead="${key}" aria-expanded="${!gv.collapsed}"><span class="used-names">${b.words.map(([verb, what]) => `<span class="used-part">${esc(verb)} <b>${esc(what)}</b></span>`).join("")}</span><span class="used-chev">▾</span></button>${trim && !gv.collapsed ? `<button type="button" class="steps-more" data-showall="${key}">Show ${hidden} earlier step${hidden === 1 ? "" : "s"}</button>` : ""}<div class="used-list">${rows}</div></div>`
  }
  /** What a block needs beyond its markup: a live preview, and folding of long text (renderer/long-text.js). */
  function finish(wrap, it) {
    if (!it) return
    if (it.name === "show_visual") {
      const key = it.id || it
      if (!visuals.has(key)) visuals.set(key, window.makeVisualCard(it.args))
      wrap.firstElementChild.append(visuals.get(key))
    } else if (it.kind === "user" && it.text) window.foldLongMessage(wrap.querySelector(".bubble"), it.text)
    else if (it.kind === "assistant" && !wrap.querySelector("[data-writing]")) window.foldLongBoxes(wrap)
  }
  function renderChat() {
    const box = $("main")
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80
    document.body.classList.toggle("agent-running", !!state.busy)
    $("welcome").classList.toggle("hidden", state.items.length > 0 || state.permissions.length > 0 || state.forms.length > 0)
    const list = $("items")
    // The app's timeline: runs of steps sit in one "N steps" group with a rail.
    const blocks = R.timelineBlocks(state.items, state.busy)
    for (let b = 0; b < blocks.length; b++) {
      const html = blockHtml(blocks[b])
      if (list.children[b] && list.children[b]._html === html) continue
      const wrap = document.createElement("div")
      wrap.className = "item"
      wrap._html = html
      wrap.innerHTML = html
      finish(wrap, state.items[blocks[b].index])
      if (list.children[b]) list.replaceChild(wrap, list.children[b])
      else list.appendChild(wrap)
    }
    while (list.children.length > blocks.length) list.removeChild(list.lastChild)
    for (const el of list.querySelectorAll(".thought.live")) {
      const it = state.items[Number(el.dataset.i)]
      if (!it) continue
      window.thoughtLineSet(el, it.text)
      const body = el.querySelector(".th-body")
      const follow = body.scrollHeight - body.scrollTop - body.clientHeight < 24
      if (body.textContent.length !== it.text.length) body.append(it.text.slice(body.textContent.length))
      if (follow) body.scrollTop = body.scrollHeight
    }
    // Working dots while the agent has not answered yet (the app's waiting bubble).
    const last = state.items[state.items.length - 1]
    $("working").classList.toggle("hidden", !(state.busy && (!last || last.kind === "user" || last.kind === "notice")))
    renderCards()
    renderTodos()
    renderComposerState()
    if (stick) box.scrollTop = box.scrollHeight
  }
  // Live "Thinking 7s" counter, without re-rendering the row.
  setInterval(() => {
    for (const d of document.querySelectorAll(".thought.live .th-dur[data-since]")) {
      const since = Number(d.dataset.since)
      if (since) d.textContent = Math.max(0, Math.round((Date.now() - since) / 1000)) + "s"
    }
  }, 1000)

  function renderCards() {
    const out = []
    for (const p of state.permissions) {
      const v = p.view
      out.push(`<div class="perm-card${v.critical ? " critical" : ""}"><div class="perm-head"><span class="perm-ic">${icon(v.tool === "bash" || v.tool === "shell" ? "terminal" : v.tool === "browser" ? "globe" : /edit|write|patch/.test(v.tool) ? "pencil" : "lock")}</span><span>${esc(v.title)}</span></div>${v.subject ? `<pre class="perm-subject">${esc(v.subject)}</pre>` : ""}${v.editorDiff ? `<div class="hint">The change is open in the diff view: Accept or Reject there, or answer here.</div>` : ""}${v.critical ? `<div class="hint">This step needs your click every time.</div>` : ""}<div class="btns">${v.buttons.map((b, n) => `<button class="btn${n ? " secondary" : ""}" data-perm="${esc(p.permissionId)}" data-decision="${b.id}">${esc(b.label)}</button>`).join("")}</div></div>`)
    }
    for (const f of state.forms) {
      const fields = f.fields.map((fl) => {
        const detail = fl.detail ? `<div class="plan-body md">${md(fl.detail)}</div>` : ""
        if (fl.quick || (f.kind !== "question" && fl.options.length)) {
          return `<div class="field" data-key="${esc(fl.key)}">${fl.description && f.kind === "question" ? `<div class="q">${esc(fl.description)}</div>` : ""}${detail}<div class="btns">${fl.options.map((o, n) => `<button class="btn${n ? " secondary" : ""}" data-form="${esc(f.id)}" data-key="${esc(fl.key)}" data-quick="${esc(o.value)}">${esc(o.label)}</button>`).join("")}</div></div>`
        }
        const type = fl.multi ? "checkbox" : "radio"
        return `<div class="field" data-key="${esc(fl.key)}"><div class="q">${fl.title ? `<b>${esc(fl.title)}</b> ` : ""}${esc(fl.description)}</div>${detail}${fl.options.map((o) => `<label class="opt"><input type="${type}" name="${esc(f.id + fl.key)}" value="${esc(o.value)}"><span>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</span></label>`).join("")}${fl.custom ? `<input type="text" class="custom" placeholder="Or type your own answer" data-custom="${esc(fl.key)}">` : ""}</div>`
      }).join("")
      const needsSubmit = f.fields.some((fl) => !(fl.quick || (f.kind !== "question" && fl.options.length)))
      const head = f.kind === "plan" ? "Plan ready" : f.kind === "offer" ? "Start a new chat?" : f.title
      const ic = f.kind === "plan" ? "list" : f.kind === "offer" ? "plus" : "spark"
      out.push(`<div class="q-card ${esc(f.kind)}" data-formcard="${esc(f.id)}"><div class="perm-head"><span class="perm-ic">${icon(ic)}</span><span>${esc(head)}</span></div>${fields}<div class="btns">${needsSubmit ? `<button class="btn" data-submit="${esc(f.id)}">Send answer</button>` : ""}<button class="btn secondary" data-dismiss="${esc(f.id)}">Close</button></div></div>`)
    }
    $("cards").innerHTML = out.join("")
  }
  function renderTodos() {
    const box = $("todos")
    box.classList.toggle("hidden", !state.todos.length)
    const done = state.todos.filter((t) => t.status === "completed").length
    box.innerHTML = state.todos.length ? `<div class="todo-head">Tasks ${done}/${state.todos.length}</div>` + state.todos.map((t) => `<div class="todo-item ${esc(t.status)}${t.status === "in_progress" ? " active" : ""}"><span class="tk-box">${t.status === "completed" ? "✓" : ""}</span><span>${esc(t.text)}</span></div>`).join("") : ""
  }
  function renderComposerState() {
    const send = $("send")
    const empty = !$("input").value.trim() && !files.length
    const stop = state.busy && empty
    if (send.dataset.show !== (stop ? "stop" : "send")) { send.dataset.show = stop ? "stop" : "send"; send.innerHTML = icon(send.dataset.show); send.title = stop ? "Stop" : "Send"; send.setAttribute("aria-label", send.title) }
    send.classList.toggle("stop", stop)
    send.classList.toggle("empty", empty && !stop)
    send.setAttribute("aria-disabled", String(empty && !stop))
    grow()
    $("queued").classList.toggle("hidden", !state.queued.length)
    $("queued").textContent = state.queued.length ? `Waiting to send: ${state.queued.map((q) => q.text.slice(0, 40)).join(" · ")}` : ""
    $("title").textContent = state.title || "New chat"
    $("chips").innerHTML = files.map((f, i) => `<span class="chip pic-chip"><button class="chip-pic" type="button" data-chippic="${i}" title="${esc(f.name)}: click to enlarge"><img alt="${esc(f.name)}" src="data:${esc(f.mime)};base64,${esc(f.data)}"></button><button class="chip-x" type="button" data-unattach="${i}" title="Remove">×</button></span>`).join("")
    const mic = $("mic")
    mic.classList.toggle("hidden", voice === "recording")
    $("voiceBar").classList.toggle("hidden", voice !== "recording")
    mic.classList.toggle("working", voice === "working" || voice === "starting")
    mic.title = voice === "starting" ? "Turning the microphone on…" : voice === "working" ? "Turning speech into text…" : "Voice input: speak, then check the text in the box"
  }
  function renderStatus() {
    $("dot").classList.toggle("off", !status.connected)
    $("dot").title = status.connected ? `Connected to BDCoder ${status.version || ""} (${status.mode === "started" ? "engine started by VS Code" : "the app or bdcoder chat"})` : "Not connected"
    const b = $("banner")
    if (status.connected && status.agent) { b.classList.add("hidden"); return }
    b.classList.remove("hidden")
    b.classList.toggle("error", !!status.error)
    const text = status.connecting ? "Connecting to BDCoder…" : status.error || (status.connected ? "This BDCoder is too old to run chats from VS Code. Update the app, or close it so VS Code starts its own engine." : "BDCoder is not connected.")
    b.innerHTML = `<div>${esc(text)}</div>${status.connecting ? "" : `<div class="actions"><button class="btn" data-act="connect">Connect</button><button class="btn secondary" data-act="settings">Settings</button></div>`}`
  }
  /* ---- context ring: the app's ring, fed by the engine (context.usage) ---- */
  let ctx = null
  let compactAt = null // picked here; the engine's value counts otherwise
  const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("en-US")
  const short = (n) => { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "k" : String(Math.round(n)) }
  function renderCtx() {
    const btn = $("ctx")
    if (!btn) return
    const c = ctx || {}
    const used = Number(c.used) || 0, limit = Number(c.limit) || 0
    const ratio = limit ? Math.min(1, used / limit) : 0
    btn.classList.remove("ok", "warn", "crit", "unknown")
    btn.classList.add(limit ? (c.level || "ok") : "unknown")
    const C = 2 * Math.PI * 9
    $("ctxArc").style.strokeDasharray = (ratio * C) + " " + C
    $("ctxPct").textContent = limit ? (c.pct != null ? c.pct : Math.round(ratio * 100)) + "%" : used ? short(used) : "–"
    btn.title = limit ? "Context: " + fmt(used) + " / " + fmt(limit) + " tokens (" + Math.round(ratio * 100) + "%)" : used ? "Context: " + fmt(used) + " tokens (window size unknown for this model)" : "Context window usage"
    const l = c.last || {}
    $("ctxUsed").textContent = used ? fmt(used) + (limit ? " (" + Math.round(ratio * 100) + "%)" : "") : "–"
    $("ctxLimit").textContent = limit ? fmt(limit) + " tokens" : "unknown"
    $("ctxLeft").textContent = limit ? fmt(Math.max(0, limit - used)) : "–"
    $("ctxIn").textContent = fmt(l.input); $("ctxOut").textContent = fmt(l.output); $("ctxRea").textContent = fmt(l.reasoning); $("ctxCr").textContent = fmt(l.cacheRead)
    $("ctxTotal").textContent = fmt((Number(c.totalInput) || 0) + (Number(c.totalOutput) || 0))
    const at = compactAt != null ? compactAt : c.compact && c.compact.auto ? c.compact.percent : null
    for (const b of document.querySelectorAll("#ctxAt button")) b.setAttribute("aria-pressed", String(at != null && Number(b.dataset.at) === at))
    $("ctxCost").textContent = c.cost == null ? "–" : "≈ $" + Number(c.cost).toFixed(4)
  }

  /* ---- the line under the box: mode, and one menu for model, thinking and style ---- */
  const MODES = [["ask", "Ask", "Asks before every change"], ["auto", "Auto", "Small steps run, risky ones ask"], ["full", "Full Access", "Works without asking"], ["plan", "Plan mode", "Reads and plans, changes nothing"]]
  const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : ""
  function modelRows() {
    const rows = [{ key: "", label: "Default model", group: "" }]
    const list = info.models.providers || []
    // providers that are ready to use come first
    for (const p of [...list.filter((p) => p.hasKey), ...list.filter((p) => !p.hasKey)]) for (const x of p.models) rows.push({ key: x.key, label: x.label, group: p.label + (p.hasKey ? "" : " · no key") })
    for (const g of info.models.fallbacks || []) rows.push({ key: g.key, label: `${g.label} (${g.models.length})`, group: "Fallback chain" })
    if (composer.model && !rows.some((r) => r.key === composer.model)) rows.splice(1, 0, { key: composer.model, label: composer.model, group: "" })
    return rows
  }
  function renderModelList() {
    const rows = modelRows()
    $("modelFind").classList.toggle("hidden", rows.length < 9)
    const want = $("modelFind").value.trim().toLowerCase()
    let group = null
    $("modelList").innerHTML = rows.filter((r) => !want || (r.label + " " + r.group).toLowerCase().includes(want)).map((r) => {
      const head = r.group !== group && r.group ? `<div class="menu-head">${esc(r.group)}</div>` : ""
      group = r.group
      const on = r.key === (composer.model || "")
      return `${head}<button class="menu-item${on ? " on" : ""}" type="button" role="menuitemradio" aria-checked="${on}" data-model="${esc(r.key)}"><span class="mi-text">${esc(r.label)}</span>${on ? icon("check") : ""}</button>`
    }).join("") || `<div class="menu-empty">No model with that name</div>`
  }
  function renderPickers() {
    const chosen = modelRows().find((r) => r.key === (composer.model || ""))
    const full = String((chosen && chosen.label) || composer.model || "Default model")
    // the last part is the model's name, but "free" or "auto" alone says nothing
    const parts = full.split("/"), name = parts.slice(/^(free|auto|latest|default|fast|pro|mini|base)$/i.test(parts[parts.length - 1]) ? -2 : -1).join("/")
    $("model").title = `Model: ${chosen && chosen.group ? chosen.group + " · " : ""}${full}${composer.thinking ? `\nThinking: ${cap(composer.thinking)}` : ""}`
    $("model").innerHTML = `<span class="pick-text">${esc(name)}</span>${composer.thinking ? `<span class="pick-dim">${esc(cap(composer.thinking))}</span>` : ""}${icon("chevron")}`
    const mode = MODES.find((x) => x[0] === composer.mode) || MODES[0]
    $("mode").innerHTML = `<span class="pick-text">${mode[1]}</span>${icon("chevron")}`
    $("mode").classList.toggle("strong", mode[0] === "full" || mode[0] === "plan")
    $("modeMenu").innerHTML = MODES.map(([id, label, note]) => `<button class="menu-item two${id === mode[0] ? " on" : ""}" type="button" role="menuitemradio" aria-checked="${id === mode[0]}" data-mode="${id}"><span class="mi-text">${label}<small>${note}</small></span>${id === mode[0] ? icon("check") : ""}</button>`).join("")
    renderModelList()
    const th = $("thinking")
    th.innerHTML = [`<option value="">Default</option>`, ...(info.thinking || []).map((t) => `<option value="${esc(t)}">${esc(cap(t))}</option>`)].join("")
    th.value = composer.thinking || ""
    const st = $("style")
    const styles = info.styles && info.styles.length ? info.styles : [{ id: "default", name: "Default" }]
    st.innerHTML = styles.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")
    st.value = composer.style || "default"
    $("input").placeholder = composer.sendWith === "ctrlEnter" ? "Ask BDCoder… (Ctrl+Enter to send)" : "Ask BDCoder…"
  }
  /** The box grows with the text, up to a third of the panel. */
  function grow() {
    const el = $("input")
    if (el.dataset.at === el.value && el.dataset.w === String(el.clientWidth)) return
    el.dataset.at = el.value; el.dataset.w = String(el.clientWidth)
    el.style.height = "auto"
    el.style.height = Math.min(el.scrollHeight, Math.max(120, Math.round(window.innerHeight * .34))) + "px"
  }
  const MENUS = { plus: "plusMenu", mode: "modeMenu", model: "modelMenu", ctx: "ctxMenu" }
  function closeMenus(except) {
    for (const id of [...Object.values(MENUS), "rwMenu"]) if (id !== except) $(id).classList.add("hidden")
    for (const [b, id] of Object.entries(MENUS)) $(b).setAttribute("aria-expanded", String(!$(id).classList.contains("hidden")))
  }
  function toggleMenu(btn) {
    const id = MENUS[btn], menu = $(id)
    const open = menu.classList.contains("hidden")
    closeMenus()
    if (!open) return
    menu.classList.remove("hidden")
    $(btn).setAttribute("aria-expanded", "true")
    if (id === "ctxMenu") return renderCtx()
    if (id === "modelMenu") { $("modelFind").value = ""; renderModelList(); const on = $("modelList").querySelector(".on"); if (on) on.scrollIntoView({ block: "nearest" }) }
    const first = menu.querySelector("input:not(.hidden)") || menu.querySelector(".menu-item.on") || menu.querySelector(".menu-item")
    if (first) first.focus()
  }

  /* ---- Rewind to here: under each of your messages ---- */
  function renderRewind() {
    const users = state.items.map((x, i) => (x.kind === "user" ? i : -1)).filter((i) => i >= 0)
    const off = state.busy ? " disabled" : ""
    const row = (act, label, note, disabled) => `<button class="menu-item two" type="button" role="menuitem" data-rw="${act}"${disabled ? " disabled" : ""}><span class="mi-text">${label}<small>${note}</small></span></button>`
    let html = row("here", "Rewind to here", state.busy ? "Stop the agent first" : "Takes this message and all after it out of the chat", off)
    if (users[users.length - 1] === rwItem && changes) {
      html += `<div class="menu-head">Code changes</div>` +
        row("step", "Undo latest step", "Restore files from that step", off || !changes.step) +
        row("turn", "Undo latest turn", "Restore files changed in the latest turn", off || !changes.turn) +
        row("redo", "Redo", "Bring back what was undone", off || !changes.redo)
    }
    $("rwMenu").innerHTML = html
  }
  function openRewind(btn, i) {
    const same = rwItem === i && !$("rwMenu").classList.contains("hidden")
    closeMenus()
    if (same) return
    rwItem = i; changes = null
    renderRewind()
    const menu = $("rwMenu"), r = btn.getBoundingClientRect()
    menu.classList.remove("hidden")
    menu.style.right = Math.max(8, window.innerWidth - r.right) + "px"
    // above the button when there is no room below
    const below = window.innerHeight - r.bottom > 260
    menu.style.top = below ? r.bottom + 4 + "px" : "auto"
    menu.style.bottom = below ? "auto" : window.innerHeight - r.top + 4 + "px"
    post("changes")
  }
  function rewindTo(i) {
    const it = state.items[i]
    if (!it || state.busy) return
    rewound = { text: it.text, images: (it.images || []).map((p, n) => ({ name: `picture ${n + 1}`, mime: p.mime, data: p.data })) }
    post("rewind", { messageId: it.id, text: it.text, fromEnd: state.items.slice(i + 1).filter((x) => x.kind === "user").length })
  }

  /* ---- a picture, large ---- */
  function showPicture(p) {
    if (!p) return
    $("viewerImg").src = `data:${p.mime};base64,${p.data}`
    $("viewer").classList.remove("hidden")
    $("viewerClose").focus()
  }
  function closePicture() { $("viewer").classList.add("hidden"); $("viewerImg").removeAttribute("src"); $("input").focus() }

  /* ---- voice: a sound wave and Stop while listening ---- */
  const bars = [...$("wave").children]
  let heard = []
  setInterval(() => {
    if (voice !== "recording") return
    const s = Math.floor((Date.now() - voiceFrom) / 1000)
    $("voiceTime").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0")
    if (!heard.length) return
    if (heard.length > 12) heard.splice(0, heard.length - 6) // never lag behind the voice
    for (let i = 0; i < bars.length - 1; i++) bars[i].style.height = bars[i + 1].style.height
    bars[bars.length - 1].style.height = Math.round(3 + 15 * heard.shift()) + "px"
  }, 50)
  function voiceStart() {
    voice = "starting"; voiceRun++; heard = []
    for (const b of bars) b.style.height = ""
    renderComposerState()
    post("voice", { action: "start", run: voiceRun })
  }
  function voiceStop() {
    if (voice !== "recording") return
    voice = "working"; renderComposerState()
    post("voice", { action: "stop", run: voiceRun })
  }
  /** Sending or leaving the chat ends listening; those words are not added later. */
  function voiceDrop() {
    if (voice === "idle") return
    if (voice !== "working") post("voice", { action: "cancel", run: voiceRun })
    voice = "idle"; voiceRun++
  }
  // The folder's chats, like the app's sidebar list: title, time, a dot while running.
  function renderHistory() {
    $("historyList").innerHTML = historyRows === null ? `<div class="empty">Loading…</div>` : historyRows.length
      ? `<ul class="session-list">${historyRows.map((r) => `<li class="${r.busy ? "is-running" : ""}${r.id === state.sessionId ? " active" : ""}" data-open="${esc(r.id)}" title="${esc(r.title)}"><span class="left"></span><span class="t">${esc(r.title)}</span><span class="when">${esc(when(r.updated))}</span><button class="row-del row-export" data-export="${esc(r.id)}" data-title="${esc(r.title)}" title="Export this chat to a file">${icon("exportFile")}</button><button class="row-del" data-del="${esc(r.id)}" data-title="${esc(r.title)}" title="Delete this chat">${icon("trash") || "🗑"}</button></li>`).join("")}</ul>`
      : `<div class="empty">No chats in this folder yet. Start one with New chat.</div>`
  }
  // No chat open: the folder's recent chats right on the welcome screen (like the app's sidebar).
  function renderRecent() {
    const box = $("recent")
    const rows = (historyRows || []).slice(0, 8)
    box.classList.toggle("hidden", !rows.length || !!state.sessionId)
    box.innerHTML = rows.length ? `<div class="recent-head"><span>Recent chats</span>${(historyRows || []).length > rows.length ? `<button class="link" id="recentAll">All chats</button>` : ""}</div><ul class="session-list">${rows.map((r) => `<li class="${r.busy ? "is-running" : ""}" data-open="${esc(r.id)}" title="${esc(r.title)}"><span class="left"></span><span class="t">${esc(r.title)}</span><span class="when">${esc(when(r.updated))}</span><button class="row-del" data-del="${esc(r.id)}" data-title="${esc(r.title)}" title="Delete this chat">${icon("trash") || "🗑"}</button></li>`).join("")}</ul>` : ""
  }
  // Running commands: the app's chip right above the composer ("1 shell" / "2 shells"),
  // opening upward into one terminal card per command.
  let shells = []
  const svg16 = (paths) => `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
  function elapsed(t) { const s = Math.max(0, Math.round((Date.now() - (Number(t) || Date.now())) / 1000)); return s < 60 ? s + "s" : Math.floor(s / 60) + "m " + (s % 60) + "s" }
  function renderShells() {
    const chip = $("bgJob")
    chip.classList.toggle("hidden", !shells.length)
    if (!shells.length) { $("bgJobPanel").classList.add("hidden"); return }
    $("bgJobText").textContent = `${shells.length} shell${shells.length > 1 ? "s" : ""}`
    $("bgJobBtn").title = shells.map((s) => s.command).join("\n")
    $("bgJobHead").textContent = shells.length > 1 ? `Running commands · ${shells.length}` : "Running command"
    if ($("bgJobPanel").classList.contains("hidden")) return
    const list = $("bgJobList")
    // Same commands as on screen: update output and time in place, so a button
    // under the mouse is never replaced in the middle of a click.
    const sig = shells.map((s) => [s.id, s.backgrounded, s.writable, s.waiting].join(":")).join("|")
    if (list.dataset.sig === sig) {
      for (const s of shells) {
        const card = list.querySelector(`[data-card="${CSS.escape(s.id)}"]`)
        const out = card && card.querySelector(".bji-output")
        if (out && out.textContent !== s.output.slice(-4000)) { const end = out.scrollHeight - out.scrollTop - out.clientHeight < 20; out.textContent = s.output.slice(-4000); if (end) out.scrollTop = out.scrollHeight }
        else if (card && !out && s.output) renderShellsFull(list, sig)
      }
      return
    }
    renderShellsFull(list, sig)
  }
  function renderShellsFull(list, sig) {
    list.dataset.sig = sig
    const keep = {}
    for (const inp of list.querySelectorAll("[data-shell-input]")) keep[inp.dataset.shellInput] = inp.value
    list.innerHTML = shells.map((s) => `<div class="bg-job-item bji-card" data-card="${esc(s.id)}" data-kind="${s.backgrounded ? "background" : "shell"}"><div class="bji-top"><span class="bji-dot"></span><span class="bji-title" title="${esc(s.description || s.command)}">${esc(s.command)}</span><span class="bji-time" data-since="${esc(s.started)}">${esc(elapsed(s.started))}${s.waiting ? " · waiting for input" : ""}</span><span class="bji-acts">${s.backgrounded ? "" : `<button class="bji-icon" data-shell-bg="${esc(s.id)}" title="Move to the background: it keeps running">${svg16('<path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/>')}</button>`}<button class="bji-icon bg-job-stop" data-shell-stop="${esc(s.id)}" title="Stop this command (the agent keeps running)">${svg16('<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>')}</button></span></div><div class="bji-term"><div class="bji-command"><span class="bji-prompt">$</span><span class="bji-command-text">${esc(s.command)}</span></div>${s.output ? `<pre class="bji-output">${esc(s.output.slice(-4000))}</pre>` : ""}${s.writable ? `<div class="bji-input-row"><input class="bji-input" data-shell-input="${esc(s.id)}" placeholder="${esc(s.prompt || "Type an answer for the command (never a password)")}"><button class="bji-icon" data-shell-send="${esc(s.id)}" title="Send">${svg16('<path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"/>')}</button></div>` : ""}</div></div>`).join("")
    for (const inp of list.querySelectorAll("[data-shell-input]")) if (keep[inp.dataset.shellInput]) inp.value = keep[inp.dataset.shellInput]
    for (const out of list.querySelectorAll(".bji-output")) out.scrollTop = out.scrollHeight
  }
  setInterval(() => { for (const t of document.querySelectorAll(".bji-time[data-since]")) t.textContent = elapsed(t.dataset.since) + (t.textContent.includes("waiting") ? " · waiting for input" : "") }, 1000)
  function when(t) {
    if (!t) return ""
    const d = Date.now() - t
    if (d < 60e3) return "now"
    if (d < 3600e3) return Math.round(d / 60e3) + "m"
    if (d < 86400e3) return Math.round(d / 3600e3) + "h"
    if (d < 7 * 86400e3) return Math.round(d / 86400e3) + "d"
    return new Date(t).toLocaleDateString()
  }
  function show(which) {
    view = which
    $("history").classList.toggle("hidden", which !== "history")
    $("main").classList.toggle("hidden", which !== "chat")
    $("settingsView").classList.toggle("hidden", which !== "settings")
    for (const id of ["composer", "todos"]) $(id).classList.toggle("off-view", which === "settings")
    $("settingsBtn").classList.toggle("active", which === "settings")
    $("historyBtn").classList.toggle("active", which === "history")
  }
  function openHistory() {
    show("history")
    historyRows = historyRows && historyRows.length ? historyRows : null
    renderHistory()
    post("history")
  }
  let raf = 0
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; try { renderChat() } catch (err) { post("log", { text: "render: " + (err && err.stack || err) }) } }) }

  // ---------- actions ----------
  function send() {
    if (state.busy && !$("input").value.trim()) return post("stop")
    const text = $("input").value
    if (!text.trim() && !files.length) return
    voiceDrop()
    closeMenus()
    if (!state.busy) { state.items.push({ kind: "user", text, images: files.filter((f) => f.data).map((f) => ({ mime: f.mime, data: f.data })) }); state.busy = true }
    post("send", { text, files: files.filter((f) => f.data), thinking: composer.thinking })
    $("input").value = ""
    files = []
    remember()
    const box = $("main")
    schedule()
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight })
  }
  function formAnswer(id) {
    const card = document.querySelector(`[data-formcard="${CSS.escape(id)}"]`)
    const f = state.forms.find((x) => x.id === id)
    if (!card || !f) return
    const answer = {}
    for (const fl of f.fields) {
      const picked = [...card.querySelectorAll(`input[name="${CSS.escape(id + fl.key)}"]:checked`)].map((x) => x.value)
      const custom = card.querySelector(`[data-custom="${CSS.escape(fl.key)}"]`)
      if (custom && custom.value.trim()) picked.push(custom.value.trim())
      answer[fl.key] = fl.multi ? picked : picked[0] || ""
    }
    post("answer", { formId: id, answer })
  }
  function toggleItem(i) {
    const it = state.items[i]
    if (!it) return
    const el = document.querySelector(`[data-i="${i}"]`)
    const now = el ? el.classList.contains("open") : false
    it.open = !now
    schedule()
  }

  document.addEventListener("click", (e) => {
    if ($("settingsView").contains(e.target)) return
    if ($("viewer").contains(e.target)) { if (e.target !== $("viewerImg")) closePicture(); return }
    if (!e.target.closest(".menu, .ctx-menu, [aria-haspopup], #ctx")) closeMenus()
    const pic = e.target.closest("[data-pic], [data-chippic]")
    if (pic) {
      if (pic.dataset.chippic !== undefined) return showPicture(files[Number(pic.dataset.chippic)])
      const [i, n] = pic.dataset.pic.split(":").map(Number)
      return showPicture(state.items[i] && state.items[i].images[n])
    }
    const gh = e.target.closest("[data-grouphead], [data-showall]")
    if (gh) {
      const key = Number(gh.dataset.grouphead !== undefined ? gh.dataset.grouphead : gh.dataset.showall)
      const gv = groupView.get(key) || {}
      if (gh.dataset.showall !== undefined) gv.showAll = true
      else gv.collapsed = !gv.collapsed
      groupView.set(key, gv)
      return schedule()
    }
    const folded = e.target.closest("[data-compacted]")
    if (folded) return toggleItem(Number(folded.dataset.compacted))
    const head = e.target.closest("[data-think], [data-acti]")
    if (head && !e.target.closest("a, button")) return toggleItem(Number(head.dataset.think !== undefined ? head.dataset.think : head.dataset.acti))
    const out = e.target.closest("[data-export]")
    if (out) return post("exportSession", { id: out.dataset.export, title: out.dataset.title })
    const del = e.target.closest("[data-del]")
    if (del) { e.stopPropagation(); return post("deleteSession", { id: del.dataset.del, title: del.dataset.title }) }
    const job = e.target.closest("[data-shell-stop], [data-shell-bg], [data-shell-send]")
    if (job) {
      const d = job.dataset
      if (d.shellStop) return post("shellStop", { id: d.shellStop })
      if (d.shellBg) return post("shellBackground", { id: d.shellBg })
      if (d.shellSend) { const inp = document.querySelector(`[data-shell-input="${CSS.escape(d.shellSend)}"]`); const v = inp ? inp.value : ""; if (inp) inp.value = ""; return post("shellInput", { id: d.shellSend, text: v }) }
    }
    const row = e.target.closest("li[data-open]")
    if (row) { show("chat"); return post("openSession", { id: row.dataset.open }) }
    const t = e.target.closest("button, a")
    if (!t) return
    const d = t.dataset
    if (t.tagName === "A") { e.preventDefault(); if (d.href) post("openLink", { href: d.href }); return }
    if (d.copy !== undefined) { const code = t.closest(".code").querySelector("code, pre"); post("copy", { text: code.textContent }); t.textContent = "Copied"; setTimeout(() => { t.textContent = "Copy" }, 1200); return }
    if (d.copyitem !== undefined) { const it = state.items[Number(d.copyitem)]; if (it) post("copy", { text: it.text }); t.innerHTML = icon("check"); setTimeout(() => { t.innerHTML = icon("copy") }, 1200); return }
    if (d.rewind !== undefined) return openRewind(t, Number(d.rewind))
    if (d.rw) { closeMenus(); return d.rw === "here" ? rewindTo(rwItem) : post("undoFiles", { kind: d.rw }) }
    if (d.model !== undefined) { composer.model = d.model; closeMenus(); renderPickers(); $("input").focus(); return post("setModel", { key: d.model }) }
    if (d.mode) { composer.mode = d.mode; closeMenus(); renderPickers(); $("input").focus(); return post("setMode", { mode: d.mode }) }
    if (d.perm) { post("permission", { permissionId: d.perm, decision: d.decision }); state.permissions = state.permissions.filter((p) => p.permissionId !== d.perm); return schedule() }
    if (d.quick !== undefined && d.form) { post("answer", { formId: d.form, answer: { [d.key]: d.quick } }); state.forms = state.forms.filter((f) => f.id !== d.form); return schedule() }
    if (d.submit) { formAnswer(d.submit); state.forms = state.forms.filter((f) => f.id !== d.submit); return schedule() }
    if (d.dismiss) { post("dismiss", { formId: d.dismiss }); state.forms = state.forms.filter((f) => f.id !== d.dismiss); return schedule() }
    if (d.unattach !== undefined) { files.splice(Number(d.unattach), 1); return renderComposerState() }
    if (d.at !== undefined) { compactAt = Number(d.at); renderCtx(); return post("setCompactAt", { percent: compactAt }) }
    if (d.act === "connect") return post("connect")
    if (d.act === "settings") { show("settings"); return window.BDSettings && window.BDSettings.open(null) }
    switch (t.id) {
      case "ctx": case "plus": case "mode": case "model": return toggleMenu(t.id)
      case "send": return send()
      case "importBtn": return post("importSessions")
      case "newChat": case "historyNew": show("chat"); return post("newChat")
      case "historyBtn": case "recentAll": return view === "history" ? show("chat") : openHistory()
      case "attachSel": closeMenus(); return post("attachSelection")
      case "attachFile": closeMenus(); return post("attachFile")
      case "mention": closeMenus(); return post("mention")
      case "bgJobBtn": $("bgJobPanel").classList.toggle("hidden"); return renderShells()
      case "bgJobClose": $("bgJobPanel").classList.add("hidden"); return
      case "bgJobStopAll": return post("shellStopAll")
      case "mic": return voice === "idle" ? voiceStart() : undefined
      case "micStop": return voiceStop()
      case "settingsBtn": if (view === "settings") return show("chat"); show("settings"); return window.BDSettings && window.BDSettings.open(null)
      case "backBtn": return show("chat")
    }
  })
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("viewer").classList.contains("hidden")) return closePicture()
      const open = [...document.querySelectorAll(".menu:not(.hidden), .ctx-menu:not(.hidden)")].length
      if (open) { closeMenus(); $("input").focus() }
      return
    }
    // arrows move inside an open menu
    const menu = e.target.closest && e.target.closest(".menu")
    if (!menu || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.target.tagName === "SELECT") return
    const rows = [...menu.querySelectorAll("input:not(.hidden), .menu-item:not(:disabled)")]
    const at = rows.indexOf(document.activeElement)
    const next = rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]
    if (next) { e.preventDefault(); next.focus() }
  })
  $("modelFind").addEventListener("input", renderModelList)
  $("modelFind").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const first = $("modelList").querySelector(".menu-item"); if (first) first.click() } })
  window.addEventListener("resize", () => { closeMenus(); grow() })
  $("main").addEventListener("scroll", () => $("rwMenu").classList.add("hidden"), { passive: true })
  $("input").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return
    const mod = e.ctrlKey || e.metaKey
    if (composer.sendWith === "ctrlEnter" ? mod : !e.shiftKey && !mod) { e.preventDefault(); send() }
  })
  $("input").addEventListener("input", (e) => {
    remember()
    renderComposerState()
    // "@" typed at a word start opens the file picker.
    if (e.inputType === "insertText" && e.data === "@") {
      const v = $("input").value, at = $("input").selectionStart
      if (at === 1 || /\s/.test(v[at - 2] || "")) post("mention", { typed: true })
    }
  })
  $("thinking").addEventListener("change", (e) => { composer.thinking = e.target.value; renderPickers(); post("setThinking", { level: e.target.value }) })
  $("style").addEventListener("change", (e) => { composer.style = e.target.value; post("setStyle", { style: e.target.value }) })
  $("input").addEventListener("paste", (e) => {
    for (const it of e.clipboardData ? e.clipboardData.items : []) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile(); const r = new FileReader()
        r.onload = () => { files.push({ name: f.name || "pasted image", mime: f.type, data: String(r.result).split(",")[1] }); renderComposerState() }
        r.readAsDataURL(f); e.preventDefault()
      }
    }
  })

  // ---------- messages from the extension ----------
  // Errors in the page are reported to the extension's "BDCoder" output channel.
  window.addEventListener("error", (e) => post("log", { text: String(e.message) + " @" + (e.lineno || "") }))
  window.addEventListener("message", (e) => {
    const m = e.data || {}
    try { onMessage(m) } catch (err) { post("log", { text: `${m.type}: ${err && err.stack || err}` }) }
  })
  function insertText(text, replaceAt) {
    const el = $("input")
    const at = el.selectionStart
    const before = el.value.slice(0, at), after = el.value.slice(el.selectionEnd)
    const add = replaceAt && before.endsWith("@") ? text.replace(/^@/, "") : text
    const pad = before && !/\s$/.test(before) && !replaceAt ? " " : ""
    el.value = before + pad + add + (after.startsWith(" ") ? "" : " ") + after
    el.focus()
    remember()
    renderComposerState()
  }
  function onMessage(m) {
    switch (m.type) {
      case "status": { const was = status.connected && status.agent; status = m.status || {}; renderStatus(); if (!was && status.connected && status.agent && !state.sessionId) post("history"); break }
      case "info": info = { ...info, ...m.info }; renderPickers(); break
      case "visualFrame": window.visualFrameUrl = m.url; break
      case "composer": composer = { ...composer, ...m.composer }; renderPickers(); schedule(); break
      case "session":
        closeMenus()
        if (m.session.id !== state.sessionId) voiceDrop()
        state = R.stateFromSession(m.session); visuals.clear(); groupView.clear(); $("items").innerHTML = ""
        if (m.session.access || m.session.planMode !== undefined) composer.mode = m.session.planMode ? "plan" : m.session.access || "ask"
        if (m.session.style) composer.style = m.session.style
        if (m.session.model !== undefined) composer.model = m.session.model
        ctx = m.session.context || null; renderCtx()
        renderPickers(); renderChat(); $("main").scrollTop = $("main").scrollHeight
        if (view === "history") renderHistory()
        renderRecent()
        break
      case "blank": voiceDrop(); ctx = null; renderCtx(); state = R.emptyState(null); visuals.clear(); groupView.clear(); $("items").innerHTML = ""; renderChat(); renderRecent(); post("history"); break
      case "event":
        if (m.event && m.event.sessionId && state.sessionId && m.event.sessionId !== state.sessionId) break
        if (m.event.type === "context.usage") { ctx = m.event; renderCtx(); break }
        R.applyEvent(state, m.event)
        if (m.event.type === "plan.mode") { composer.mode = m.event.on ? "plan" : (composer.mode === "plan" ? "ask" : composer.mode); renderPickers() }
        schedule(); break
      case "sessionId": state.sessionId = m.id; break
      case "shells": shells = m.list || []; renderShells(); break
      case "history": historyRows = m.rows || []; renderHistory(); renderRecent(); break
      case "insert": insertText(m.text, m.replaceAt); break
      case "attach": files.push(...(m.files || [])); renderComposerState(); break
      case "titled": state.title = m.title || state.title; renderComposerState(); break
      case "rewound":
        if (rewound) { $("input").value = rewound.text; files = rewound.images; rewound = null; remember(); renderComposerState(); $("input").focus() }
        break
      case "changes": changes = m.changes; if (!$("rwMenu").classList.contains("hidden")) renderRewind(); break
      case "showChat": show("chat"); break
      case "voiceLevels": if (voice === "recording") heard.push(...(m.levels || [])); break
      case "voice":
        if (m.run !== undefined && m.run !== voiceRun) break // sent or cancelled meanwhile
        voice = m.state || "idle"
        if (voice === "recording") voiceFrom = Date.now()
        if (m.text) insertText(m.text)
        if (m.error) { state.items.push({ kind: "error", text: m.error }); schedule() }
        renderComposerState(); break
      case "showSettings": show("settings"); if (window.BDSettings) window.BDSettings.open(m.page || null); break
      case "focus": $("input").focus(); break
      case "prefill": $("input").value = m.text || ""; $("input").focus(); renderComposerState(); if (m.send) send(); break
      case "error": state.items.push({ kind: "error", text: m.text }); schedule(); break
    }
  }
  // The app's line icons on the toolbar buttons.
  for (const [id, name] of [["newChat", "newTask"], ["historyBtn", "list"], ["settingsBtn", "gear"], ["historyNew", "newTask"], ["importBtn", "importFile"], ["plus", "plus"], ["mic", "mic"], ["viewerClose", "close"]]) {
    const el = $(id)
    const svg = icon(name)
    if (el && svg) { const keep = el.dataset.label; el.innerHTML = svg + (keep ? `<span>${esc(keep)}</span>` : "") }
  }
  for (const [id, name] of [["attachFile", "paperclip"], ["attachSel", "scan"], ["mention", "at"]]) $(id).querySelector(".mi-ic").innerHTML = icon(name)
  renderPickers()
  if (document.body.dataset.mode === "settings") { show("settings"); if (window.BDSettings) window.BDSettings.open(document.body.dataset.page || null) }
  else show("chat")
  renderStatus()
  renderChat()
  post("ready")
})()
