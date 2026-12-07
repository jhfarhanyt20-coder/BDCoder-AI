// BDCoder chat panel (webview side). Talks to the extension with postMessage;
// the extension talks to the BDCoder engine. Rendering and the event reducer
// live in lib/render.js (window.BDRender).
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
  const saved = vscode.getState() || {}
  if (saved.draft) setTimeout(() => { $("input").value = saved.draft }, 0)

  const post = (type, data = {}) => vscode.postMessage({ type, ...data })
  const remember = () => vscode.setState({ draft: $("input").value })

  // ---------- rendering ----------
  const cache = []
  function itemHtml(it, i) {
    if (it.kind === "user") return `<div class="msg user">${esc(it.text)}</div>`
    if (it.kind === "assistant") return `<div class="msg assistant">${R.markdown(it.text)}</div>`
    if (it.kind === "thinking") return composer.showThinking ? `<details class="msg thinking"${it.open ? " open" : ""} data-i="${i}"><summary>Thinking</summary><div class="body">${esc(it.text)}</div></details>` : ""
    if (it.kind === "notice") return `<div class="msg notice">${esc(it.text)}</div>`
    if (it.kind === "error") return `<div class="msg error">${esc(it.text)}</div>`
    if (it.kind === "tool") {
      const label = R.toolLabel(it.name, it.args)
      const subj = R.toolSubject(it.name, it.args)
      const st = { running: "running…", done: it.autoApproved ? "auto-approved" : "", error: "failed", stopped: "stopped" }[it.status] || ""
      const open = it.open === undefined ? composer.showDetails && it.status !== "running" : it.open
      return `<details class="tool ${esc(it.status)}"${open ? " open" : ""} data-i="${i}"><summary><span class="chev">›</span><span class="name">${esc(label)}</span><span class="subj" title="${esc(subj)}">${esc(subj)}</span><span class="state">${esc(st)}</span></summary>${it.output ? `<pre>${esc(it.output)}</pre>` : ""}</details>`
    }
    return ""
  }
  function renderChat() {
    const box = $("main")
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60
    $("welcome").classList.toggle("hidden", state.items.length > 0 || state.permissions.length > 0 || state.forms.length > 0)
    const list = $("items")
    for (let i = 0; i < state.items.length; i++) {
      const html = itemHtml(state.items[i], i)
      if (cache[i] === html && list.children[i]) continue
      cache[i] = html
      const wrap = document.createElement("div")
      wrap.className = "item"
      wrap.innerHTML = html
      if (list.children[i]) list.replaceChild(wrap, list.children[i])
      else list.appendChild(wrap)
    }
    while (list.children.length > state.items.length) { list.removeChild(list.lastChild); cache.length = state.items.length }
    renderCards()
    renderTodos()
    renderComposerState()
    if (stick) box.scrollTop = box.scrollHeight
  }
  function renderCards() {
    const out = []
    for (const p of state.permissions) {
      const v = p.view
      out.push(`<div class="card${v.critical ? " critical" : ""}"><div class="head">${esc(v.title)}</div>${v.subject ? `<div class="subject">${esc(v.subject)}</div>` : ""}${v.editorDiff ? `<div class="hint">The change is open in the diff view: Accept or Reject there, or answer here.</div>` : ""}${v.critical ? `<div class="hint">This step needs your click every time.</div>` : ""}<div class="btns">${v.buttons.map((b, n) => `<button class="btn${b.id === "deny" ? " secondary" : n ? " secondary" : ""}" data-perm="${esc(p.permissionId)}" data-decision="${b.id}">${esc(b.label)}</button>`).join("")}</div></div>`)
    }
    for (const f of state.forms) {
      const fields = f.fields.map((fl) => {
        const detail = fl.detail ? `<div class="plan msg assistant">${R.markdown(fl.detail)}</div>` : ""
        if (fl.quick || (f.kind !== "question" && fl.options.length)) {
          return `<div class="field" data-key="${esc(fl.key)}">${fl.description ? `<div class="q">${esc(fl.description)}</div>` : ""}${detail}<div class="btns">${fl.options.map((o, n) => `<button class="btn${n ? " secondary" : ""}" data-form="${esc(f.id)}" data-key="${esc(fl.key)}" data-quick="${esc(o.value)}">${esc(o.label)}</button>`).join("")}</div></div>`
        }
        const type = fl.multi ? "checkbox" : "radio"
        return `<div class="field" data-key="${esc(fl.key)}"><div class="q"><b>${esc(fl.title)}</b> ${esc(fl.description)}</div>${detail}${fl.options.map((o) => `<label class="opt"><input type="${type}" name="${esc(f.id + fl.key)}" value="${esc(o.value)}"><span>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</span></label>`).join("")}${fl.custom ? `<input type="text" placeholder="Or type your own answer" data-custom="${esc(fl.key)}">` : ""}</div>`
      }).join("")
      const needsSubmit = f.fields.some((fl) => !(fl.quick || (f.kind !== "question" && fl.options.length)))
      const head = f.kind === "plan" ? "Plan ready" : f.kind === "offer" ? "Start a new chat?" : f.title
      out.push(`<div class="card" data-formcard="${esc(f.id)}"><div class="head">${esc(head)}</div>${fields}<div class="btns">${needsSubmit ? `<button class="btn" data-submit="${esc(f.id)}">Send answer</button>` : ""}<button class="btn secondary" data-dismiss="${esc(f.id)}">Close</button></div></div>`)
    }
    $("cards").innerHTML = out.join("")
  }
  function renderTodos() {
    const box = $("todos")
    box.classList.toggle("hidden", !state.todos.length)
    box.innerHTML = state.todos.map((t) => `<div class="row ${esc(t.status)}"><span>${esc(t.mark)}</span><span>${esc(t.text)}</span></div>`).join("")
  }
  function renderComposerState() {
    const send = $("send")
    send.textContent = state.busy ? "Stop" : "Send"
    send.classList.toggle("stop", state.busy)
    $("queued").classList.toggle("hidden", !state.queued.length)
    $("queued").textContent = state.queued.length ? `Waiting to send: ${state.queued.map((q) => q.text.slice(0, 40)).join(" · ")}` : ""
    $("title").textContent = state.title || "New chat"
    $("chips").innerHTML = files.map((f, i) => `<span class="chip">${esc(f.name)}<button data-unattach="${i}" title="Remove">×</button></span>`).join("")
  }
  function renderStatus() {
    $("dot").classList.toggle("off", !status.connected)
    $("dot").title = status.connected ? `Connected to BDCoder ${status.version || ""} (${status.mode === "started" ? "engine started by VS Code" : "the app or vibe chat"})` : "Not connected"
    const b = $("banner")
    if (status.connected && status.agent) { b.classList.add("hidden"); return }
    b.classList.remove("hidden")
    b.classList.toggle("error", !!status.error)
    const text = status.connecting ? "Connecting to BDCoder…" : status.error || (status.connected ? "This BDCoder is too old to run chats from VS Code. Update the app, or close it so VS Code starts its own engine." : "BDCoder is not connected.")
    b.innerHTML = `<div>${esc(text)}</div>${status.connecting ? "" : `<div class="actions"><button class="btn" data-act="connect">Connect</button><button class="btn secondary" data-act="settings">Settings</button></div>`}`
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
  function renderHistory(rows) {
    $("historyList").innerHTML = rows.length ? rows.map((r) => `<button class="row" data-open="${esc(r.id)}"><span class="t">${esc(r.title)}</span>${r.busy ? `<span class="when">working</span>` : ""}<span class="when">${esc(when(r.updated))}</span></button>`).join("") : `<div class="empty">No chats in this folder yet.</div>`
  }
  function when(t) {
    if (!t) return ""
    const d = Date.now() - t
    if (d < 60e3) return "now"
    if (d < 3600e3) return Math.round(d / 60e3) + " min"
    if (d < 86400e3) return Math.round(d / 3600e3) + " h"
    return new Date(t).toLocaleDateString()
  }
  function show(which) {
    view = which
    $("history").classList.toggle("hidden", which !== "history")
    $("main").classList.toggle("hidden", which !== "chat")
    $("settingsView").classList.toggle("hidden", which !== "settings")
    for (const id of ["composer", "todos"]) $(id).classList.toggle("off-view", which === "settings")
    $("settingsBtn").classList.toggle("active", which === "settings")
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
    schedule()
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

  document.addEventListener("click", (e) => {
    const t = e.target.closest("button, a, summary")
    if (!t) return
    const d = t.dataset
    if (t.tagName === "SUMMARY") {
      const det = t.parentElement
      const i = Number(det.dataset.i)
      if (state.items[i]) setTimeout(() => { state.items[i].open = det.open; cache[i] = null }, 0)
      return
    }
    if (t.tagName === "A" && d.href) { e.preventDefault(); return post("openLink", { href: d.href }) }
    if (d.copy !== undefined) { const code = t.closest(".code").querySelector("code").textContent; post("copy", { text: code }); t.textContent = "Copied"; setTimeout(() => { t.textContent = "Copy" }, 1200); return }
    if (d.perm) { post("permission", { permissionId: d.perm, decision: d.decision }); state.permissions = state.permissions.filter((p) => p.permissionId !== d.perm); return schedule() }
    if (d.quick !== undefined && d.form) { post("answer", { formId: d.form, answer: { [d.key]: d.quick } }); state.forms = state.forms.filter((f) => f.id !== d.form); return schedule() }
    if (d.submit) { formAnswer(d.submit); state.forms = state.forms.filter((f) => f.id !== d.submit); return schedule() }
    if (d.dismiss) { post("dismiss", { formId: d.dismiss }); state.forms = state.forms.filter((f) => f.id !== d.dismiss); return schedule() }
    if (d.unattach !== undefined) { files.splice(Number(d.unattach), 1); return renderComposerState() }
    if (d.open) { show("chat"); return post("openSession", { id: d.open }) }
    if (d.act === "connect") return post("connect")
    if (d.act === "settings") { show("settings"); return window.BDSettings && window.BDSettings.open(null) }
    switch (t.id) {
      case "send": return state.busy && !$("input").value.trim() ? post("stop") : send()
      case "newChat": show("chat"); return post("newChat")
      case "historyBtn": show(view === "history" ? "chat" : "history"); if (view === "history") post("history"); return
      case "attachSel": return post("attachSelection")
      case "attachFile": return post("attachFile")
      case "mention": return post("mention")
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
  function onMessage(m) {
    switch (m.type) {
      case "status": status = m.status || {}; renderStatus(); break
      case "info": info = { ...info, ...m.info }; renderPickers(); break
      case "composer": composer = { ...composer, ...m.composer }; renderPickers(); cache.length = 0; schedule(); break
      case "session": state = R.stateFromSession(m.session); cache.length = 0; $("items").innerHTML = ""; if (m.session.access || m.session.planMode !== undefined) { composer.mode = m.session.planMode ? "plan" : m.session.access || "ask"; } if (m.session.style) composer.style = m.session.style; if (m.session.model !== undefined) composer.model = m.session.model; renderPickers(); renderChat(); $("main").scrollTop = $("main").scrollHeight; break
      case "blank": state = R.emptyState(null); cache.length = 0; $("items").innerHTML = ""; renderChat(); break
      case "event": R.applyEvent(state, m.event); if (m.event.type === "plan.mode") { composer.mode = m.event.on ? "plan" : (composer.mode === "plan" ? "ask" : composer.mode); renderPickers() } schedule(); break
      case "history": renderHistory(m.rows || []); break
      case "insert": { const el = $("input"); const at = el.selectionStart; const before = el.value.slice(0, at), after = el.value.slice(el.selectionEnd); const add = m.replaceAt && before.endsWith("@") ? m.text.replace(/^@/, "") : m.text; el.value = before + add + (after.startsWith(" ") ? "" : " ") + after; el.focus(); remember(); break }
      case "attach": files.push(...(m.files || [])); renderComposerState(); break
      case "titled": state.title = m.title || state.title; renderComposerState(); break
      case "showSettings": show("settings"); if (window.BDSettings) window.BDSettings.open(m.page || null); break
      case "focus": $("input").focus(); break
      case "prefill": $("input").value = m.text || ""; $("input").focus(); if (m.send) send(); break
      case "error": state.items.push({ kind: "error", text: m.text }); schedule(); break
    }
  }
  if (document.body.dataset.mode === "settings") { show("settings"); if (window.BDSettings) window.BDSettings.open(document.body.dataset.page || null) }
  else show("chat")
  renderStatus()
  renderChat()
  post("ready")
})()
