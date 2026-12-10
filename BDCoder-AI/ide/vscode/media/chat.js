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
  let historyRows = []
  const saved = vscode.getState() || {}
  if (saved.draft) setTimeout(() => { $("input").value = saved.draft }, 0)

  const post = (type, data = {}) => vscode.postMessage({ type, ...data })
  const remember = () => vscode.setState({ draft: $("input").value })
  // A few panel-only glyphs drawn in the same 24x24, 1.7-stroke style as the app's set.
  const EXTRA = {
    send: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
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
  const cache = []
  const STATE_MARK = { running: "●", done: "✓", error: "✕", stopped: "■" }
  function itemHtml(it, i) {
    if (it.kind === "user") return `<div class="msg user"><div class="bubble">${esc(it.text)}</div></div>`
    if (it.kind === "assistant") return it.text ? `<div class="msg assistant"><div class="bubble md">${md(it.text)}</div></div>` : ""
    if (it.kind === "thinking") {
      // Live: a compact box with the newest 3 lines rising and fading at the top.
      // Done: one line "Thought for Ns" that opens on click (like the app).
      const open = R.thoughtOpen(it)
      const secs = it.live ? Math.max(0, Math.round((Date.now() - (it.startedAt || Date.now())) / 1000)) : 0
      return `<div class="thought${it.live ? " live" : ""}${open ? " open" : ""}" data-i="${i}"><div class="thought-head" data-think="${i}"><span class="th-label">${esc(R.thoughtLabel(it))}</span><span class="th-dur" data-since="${it.live ? it.startedAt || "" : ""}">${it.live ? secs + "s" : ""}</span><span class="th-chev">▸</span></div><div class="th-body">${esc(it.text)}</div></div>`
    }
    if (it.kind === "notice") return `<div class="msg notice">${esc(it.text)}</div>`
    if (it.kind === "error") return `<div class="msg error">${esc(it.text)}</div>`
    if (it.kind === "tool") {
      // The app's step row: rail icon, plain name, what it works on · duration, ✓ / ✕.
      const label = R.rowLabel(it.name, it.args)
      const subj = R.rowSubtitle(it.name, it.args, composer.folder, it.durationMs)
      const cls = it.status === "running" ? "running" : it.status === "error" ? "failed" : "done"
      const open = it.open === undefined ? composer.showDetails && it.status !== "running" : it.open
      const ic = icon(window.VcIcons ? window.VcIcons.toolIcon(it.name) : "tool") || "🔧"
      const mark = it.status === "running" ? "●" : it.status === "error" ? "✕" : it.status === "stopped" ? "■" : "✓"
      return `<div class="act tool ${cls}${open ? " open" : ""}${/^(bash|shell)$/.test(it.name) ? " shell" : ""}" data-i="${i}"><div class="act-head" data-acti="${i}"><span class="act-ic has-vc-icon">${ic}</span><span class="act-title">${esc(label)}</span><span class="act-sub" title="${esc(subj)}">${esc(subj)}</span>${it.autoApproved ? `<span class="act-auto">auto-approved</span>` : ""}<span class="act-state">${esc(mark)}</span></div>${it.output ? `<pre class="act-body">${esc(it.output)}</pre>` : ""}</div>`
    }
    return ""
  }
  const groupView = new Map() // first item index -> { collapsed, showAll }
  function blockHtml(b) {
    if (b.kind === "single") return itemHtml(state.items[b.index], b.index)
    const key = b.indexes[0]
    const gv = groupView.get(key) || {}
    const hidden = b.indexes.length - 6
    const trim = hidden > 2 && !gv.showAll
    const rows = b.indexes.map((i, n) => (trim && n < hidden ? "" : itemHtml(state.items[i], i))).join("")
    return `<div class="used-group timeline-group steps-visible${b.running ? " is-running" : ""}${b.failed ? " has-failed" : ""}${gv.collapsed ? " collapsed" : ""}" data-group="${key}"><button type="button" class="used-head" data-grouphead="${key}" aria-expanded="${!gv.collapsed}"><span class="used-n">${b.steps} step${b.steps === 1 ? "" : "s"}</span><span class="used-names">${esc(b.labels.join(" · "))}</span><span class="used-chev">▾</span></button>${trim && !gv.collapsed ? `<button type="button" class="steps-more" data-showall="${key}">Show ${hidden} earlier step${hidden === 1 ? "" : "s"}</button>` : ""}<div class="used-list">${rows}</div></div>`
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
      if (cache[b] === html && list.children[b]) continue
      cache[b] = html
      const wrap = document.createElement("div")
      wrap.className = "item"
      wrap.innerHTML = html
      if (list.children[b]) list.replaceChild(wrap, list.children[b])
      else list.appendChild(wrap)
    }
    while (list.children.length > blocks.length) list.removeChild(list.lastChild)
    cache.length = blocks.length
    // The live thinking box always shows its newest lines.
    for (const b of list.querySelectorAll(".thought.live .th-body")) b.scrollTop = b.scrollHeight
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
    send.innerHTML = state.busy && !$("input").value.trim() ? `${icon("stop") || "■"}<span>Stop</span>` : `${icon("send") || ""}<span>Send</span>`
    send.classList.toggle("stop", state.busy && !$("input").value.trim())
    $("queued").classList.toggle("hidden", !state.queued.length)
    $("queued").textContent = state.queued.length ? `Waiting to send: ${state.queued.map((q) => q.text.slice(0, 40)).join(" · ")}` : ""
    $("title").textContent = state.title || "New chat"
    $("chips").innerHTML = files.map((f, i) => `<span class="chip">${esc(f.name)}<button data-unattach="${i}" title="Remove">×</button></span>`).join("")
    const mic = $("mic")
    mic.classList.toggle("recording", voice === "recording")
    mic.classList.toggle("working", voice === "working")
    mic.title = voice === "recording" ? "Stop and turn speech into text" : voice === "working" ? "Turning speech into text…" : "Voice input: speak, then check the text in the box"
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
    $("ctxCost").textContent = c.cost == null ? "–" : "≈ $" + Number(c.cost).toFixed(4)
  }

  function renderPickers() {
    const m = $("model")
    const opts = [`<option value="">Model: default</option>`]
    for (const p of info.models.providers || []) {
      opts.push(`<optgroup label="${esc(p.label)}${p.hasKey ? "" : " (no key)"}">${p.models.map((x) => `<option value="${esc(x.key)}">${esc(x.label)}</option>`).join("")}</optgroup>`)
    }
    if ((info.models.fallbacks || []).length) opts.push(`<optgroup label="Fallback chain">${info.models.fallbacks.map((g) => `<option value="${esc(g.key)}">${esc(g.label)} (${g.models.length})</option>`).join("")}</optgroup>`)
    m.innerHTML = opts.join("")
    m.value = composer.model || ""
    if (m.value !== (composer.model || "") && composer.model) { m.insertAdjacentHTML("beforeend", `<option value="${esc(composer.model)}">${esc(composer.model)}</option>`); m.value = composer.model }
    $("mode").value = composer.mode
    const th = $("thinking")
    th.innerHTML = [`<option value="">Thinking: default</option>`, ...(info.thinking || []).map((t) => `<option value="${esc(t)}">Thinking: ${esc(t)}</option>`)].join("")
    th.value = composer.thinking || ""
    const st = $("style")
    const styles = info.styles && info.styles.length ? info.styles : [{ id: "default", name: "Default" }]
    st.innerHTML = styles.map((s) => `<option value="${esc(s.id)}">Style: ${esc(s.name)}</option>`).join("")
    st.value = composer.style || "default"
    $("input").placeholder = composer.sendWith === "ctrlEnter" ? "Ask BDCoder… (@ for files, Ctrl+Enter to send)" : "Ask BDCoder… (@ for files, Enter to send)"
  }
  // The folder's chats, like the app's sidebar list: title, time, a dot while running.
  function renderHistory() {
    $("historyList").innerHTML = historyRows === null ? `<div class="empty">Loading…</div>` : historyRows.length
      ? `<ul class="session-list">${historyRows.map((r) => `<li class="${r.busy ? "is-running" : ""}${r.id === state.sessionId ? " active" : ""}" data-open="${esc(r.id)}" title="${esc(r.title)}"><span class="left"></span><span class="t">${esc(r.title)}</span><span class="when">${esc(when(r.updated))}</span><button class="row-del" data-del="${esc(r.id)}" data-title="${esc(r.title)}" title="Delete this chat">${icon("trash") || "🗑"}</button></li>`).join("")}</ul>`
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
    if (!state.busy) { state.items.push({ kind: "user", text: text + (files.length ? `\n[${files.map((f) => f.name).join(", ")}]` : "") }); state.busy = true }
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
    if (it.kind === "thinking" && it.live) return // the live box stays compact; it folds by itself when thinking ends
    const el = document.querySelector(`[data-i="${i}"]`)
    const now = el ? el.classList.contains("open") : false
    it.open = !now
    cache.length = 0
    schedule()
  }

  document.addEventListener("click", (e) => {
    if ($("settingsView").contains(e.target)) return
    const gh = e.target.closest("[data-grouphead], [data-showall]")
    if (gh) {
      const key = Number(gh.dataset.grouphead !== undefined ? gh.dataset.grouphead : gh.dataset.showall)
      const gv = groupView.get(key) || {}
      if (gh.dataset.showall !== undefined) gv.showAll = true
      else gv.collapsed = !gv.collapsed
      groupView.set(key, gv)
      cache.length = 0
      return schedule()
    }
    const head = e.target.closest("[data-think], [data-acti]")
    if (head && !e.target.closest("a, button")) return toggleItem(Number(head.dataset.think !== undefined ? head.dataset.think : head.dataset.acti))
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
    if (d.perm) { post("permission", { permissionId: d.perm, decision: d.decision }); state.permissions = state.permissions.filter((p) => p.permissionId !== d.perm); return schedule() }
    if (d.quick !== undefined && d.form) { post("answer", { formId: d.form, answer: { [d.key]: d.quick } }); state.forms = state.forms.filter((f) => f.id !== d.form); return schedule() }
    if (d.submit) { formAnswer(d.submit); state.forms = state.forms.filter((f) => f.id !== d.submit); return schedule() }
    if (d.dismiss) { post("dismiss", { formId: d.dismiss }); state.forms = state.forms.filter((f) => f.id !== d.dismiss); return schedule() }
    if (d.unattach !== undefined) { files.splice(Number(d.unattach), 1); return renderComposerState() }
    if (d.act === "connect") return post("connect")
    if (d.act === "settings") { show("settings"); return window.BDSettings && window.BDSettings.open(null) }
    switch (t.id) {
      case "ctx": $("ctxMenu").classList.toggle("hidden"); return renderCtx()
      case "send": return state.busy && !$("input").value.trim() ? post("stop") : send()
      case "newChat": case "historyNew": show("chat"); return post("newChat")
      case "historyBtn": case "recentAll": return view === "history" ? show("chat") : openHistory()
      case "attachSel": return post("attachSelection")
      case "attachFile": return post("attachFile")
      case "mention": return post("mention")
      case "bgJobBtn": $("bgJobPanel").classList.toggle("hidden"); return renderShells()
      case "bgJobClose": $("bgJobPanel").classList.add("hidden"); return
      case "bgJobStopAll": return post("shellStopAll")
      case "mic":
        if (voice === "working") return
        if (voice === "recording") { voice = "working"; renderComposerState(); return post("voice", { action: "stop" }) }
        voice = "working"; renderComposerState(); return post("voice", { action: "start" })
      case "settingsBtn": if (view === "settings") return show("chat"); show("settings"); return window.BDSettings && window.BDSettings.open(null)
      case "backBtn": return show("chat")
    }
  })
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
  $("model").addEventListener("change", (e) => { composer.model = e.target.value; post("setModel", { key: e.target.value }) })
  $("mode").addEventListener("change", (e) => { composer.mode = e.target.value; post("setMode", { mode: e.target.value }) })
  $("thinking").addEventListener("change", (e) => { composer.thinking = e.target.value; post("setThinking", { level: e.target.value }) })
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
      case "composer": composer = { ...composer, ...m.composer }; renderPickers(); cache.length = 0; schedule(); break
      case "session":
        state = R.stateFromSession(m.session); cache.length = 0; groupView.clear(); $("items").innerHTML = ""
        if (m.session.access || m.session.planMode !== undefined) composer.mode = m.session.planMode ? "plan" : m.session.access || "ask"
        if (m.session.style) composer.style = m.session.style
        if (m.session.model !== undefined) composer.model = m.session.model
        ctx = m.session.context || null; renderCtx()
        renderPickers(); renderChat(); $("main").scrollTop = $("main").scrollHeight
        if (view === "history") renderHistory()
        renderRecent()
        break
      case "blank": ctx = null; renderCtx(); state = R.emptyState(null); cache.length = 0; groupView.clear(); $("items").innerHTML = ""; renderChat(); renderRecent(); post("history"); break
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
      case "voice":
        voice = m.state || "idle"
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
  for (const [id, name] of [["newChat", "newTask"], ["historyBtn", "list"], ["settingsBtn", "gear"], ["mention", "at"], ["attachSel", "scan"], ["attachFile", "paperclip"], ["historyNew", "newTask"]]) {
    const el = $(id)
    const svg = icon(name)
    if (el && svg) { const keep = el.dataset.label; el.innerHTML = svg + (keep ? `<span>${esc(keep)}</span>` : "") }
  }
  if (document.body.dataset.mode === "settings") { show("settings"); if (window.BDSettings) window.BDSettings.open(document.body.dataset.page || null) }
  else show("chat")
  renderStatus()
  renderChat()
  post("ready")
})()
