// BDCoder Settings (webview side): the app's left navigation and pages, drawn
// from the page model the extension sends (lib/settings-pages.js). Works in the
// narrow chat panel (list, then page) and in an editor tab (nav on the left).
;(function () {
  "use strict"
  const vscode = window.__bdVsCode || (window.__bdVsCode = acquireVsCodeApi())
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  const post = (type, data = {}) => vscode.postMessage({ type, ...data })
  const $ = (id) => document.getElementById(id)
  let nav = []
  let current = null
  let model = null
  let toastTimer = null

  function navHtml() {
    return nav.map((g) => `<div class="nav-group">${esc(g.group)}</div>${g.pages.map((p) => `<button class="nav-item${p.id === current ? " active" : ""}" data-spage="${esc(p.id)}"><span class="ic">${esc(p.icon)}</span> ${esc(p.title)}</button>`).join("")}`).join("")
  }
  function rowHtml(r, ci, ri) {
    const id = `r${ci}_${ri}`
    const left = (r.label || r.desc) ? `<div class="s-text">${r.label ? `<div class="s-label">${esc(r.label)}</div>` : ""}${r.desc ? `<div class="s-desc">${esc(r.desc)}</div>` : ""}</div>` : ""
    switch (r.kind) {
      case "toggle": return `<div class="s-row">${left}<button class="switch${r.value ? " on" : ""}" role="switch" aria-checked="${r.value}" data-set="${esc(r.setting)}" data-bool="${!r.value}" title="${esc(r.label)}"><span></span></button></div>`
      case "select": return `<div class="s-row">${left}<select data-set="${esc(r.setting || "")}" ${r.disabled ? "disabled" : ""}>${r.options.map((o) => `<option value="${esc(o.value)}"${String(o.value) === r.value ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select></div>`
      case "number": return `<div class="s-row">${left}<input type="number" data-set="${esc(r.setting)}" data-num="1" value="${esc(r.value)}"${r.min !== undefined ? ` min="${r.min}"` : ""}${r.max !== undefined ? ` max="${r.max}"` : ""}></div>`
      case "text": return `<div class="s-row">${left}<input type="text" data-set="${esc(r.setting)}" value="${esc(r.value)}" placeholder="${esc(r.placeholder || "")}"></div>`
      case "secret": return `<div class="s-row col">${left}<div class="s-inline"><input type="password" id="${id}" placeholder="${esc(r.placeholder || "")}" autocomplete="off"><button class="btn" data-secret="${id}" data-action="${esc(r.action)}" data-args="${esc(JSON.stringify(r.args || {}))}">${esc(r.button || "Save")}</button>${r.remove ? `<button class="btn secondary" data-remove="1" data-action="${esc(r.action)}" data-args="${esc(JSON.stringify(r.args || {}))}">${esc(r.remove)}</button>` : ""}</div></div>`
      case "button": return `<div class="s-row">${left || `<div class="s-text"></div>`}<button class="btn secondary" data-action="${esc(r.action)}" data-args="${esc(JSON.stringify(r.args || {}))}">${esc(r.button)}</button></div>`
      case "note": return `<div class="s-row">${r.text ? `<div class="s-text"><div class="s-desc pre">${esc(r.text)}</div></div>` : `<div class="s-text"></div>`}${r.badge ? `<span class="s-badge">${esc(r.badge)}</span>` : ""}${r.button ? `<button class="btn secondary" data-action="${esc(r.action)}" data-args="{}">${esc(r.button)}</button>` : ""}</div>`
      case "qr": return `<div class="s-row s-qr"><img src="${esc(r.src)}" width="196" height="196" alt="QR code to connect a phone"><div class="s-text"><div class="s-label">${esc(r.code)}</div><div class="s-desc">${esc(r.text)}</div></div></div>`
      case "kbd": return `<div class="s-row">${left}<kbd>${esc(r.keys)}</kbd></div>`
      case "stats": return `<div class="s-stats">${r.items.map((x) => `<div class="s-stat"><div class="v">${esc(x.value)}</div><div class="l">${esc(x.label)}</div></div>`).join("")}</div>`
      case "add": return `<div class="s-row"><div class="s-inline grow"><input type="text" id="${id}" placeholder="${esc(r.placeholder || "")}"><button class="btn" data-add="${id}" data-action="${esc(r.action)}" data-field="${esc(r.field)}">${esc(r.button)}</button></div></div>`
      case "form": return `<form class="s-form" data-form="${esc(r.action)}">${r.fields.map((f) => f.checkbox
        ? `<label class="s-check"><input type="checkbox" name="${esc(f.key)}"> ${esc(f.label)}</label>`
        : f.options ? `<label>${esc(f.label)}<select name="${esc(f.key)}">${f.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select></label>`
        : `<label${f.showIf ? ` data-showif="${esc(JSON.stringify(f.showIf))}"` : ""}>${esc(f.label)}<input type="text" name="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}"></label>`).join("")}<button class="btn" type="submit">${esc(r.button)}</button></form>`
      case "list": return r.items.length ? `<div class="s-list">${r.items.map((it) => `<div class="s-item"><div class="s-text"><div class="s-label">${esc(it.title)}</div>${it.sub ? `<div class="s-desc">${esc(it.sub)}</div>` : ""}</div>${it.badge ? `<span class="s-badge">${esc(it.badge)}</span>` : ""}${it.toggle ? `<button class="switch${it.toggle.value ? " on" : ""}" role="switch" aria-checked="${it.toggle.value}" data-action="${esc(it.toggle.action)}" data-args="${esc(JSON.stringify({ ...it.toggle.args, enabled: !it.toggle.value }))}"><span></span></button>` : ""}${(it.actions || []).map((a) => `<button class="btn secondary" data-action="${esc(a.action)}" data-args="${esc(JSON.stringify(a.args || {}))}">${esc(a.label)}</button>`).join("")}</div>`).join("")}</div>` : `<div class="s-empty">${esc(r.empty || "Nothing here yet.")}</div>`
    }
    return ""
  }
  function pageHtml(p) {
    if (!p) return `<div class="s-empty">Loading…</div>`
    return `<button class="icon-btn s-back" data-sback>← Settings</button><h1 class="s-title">${esc(p.title)}${p.badge ? ` <span class="s-badge">${esc(p.badge)}</span>` : ""}</h1>${p.subtitle ? `<p class="s-sub">${esc(p.subtitle)}</p>` : ""}${p.error ? `<div class="banner error">${esc(p.error)}</div>` : ""}${(p.cards || []).map((c, ci) => `<section class="s-card">${c.title ? `<h2>${esc(c.title)}</h2>` : ""}${c.desc ? `<p class="s-desc">${esc(c.desc)}</p>` : ""}${c.rows.map((r, ri) => rowHtml(r, ci, ri)).join("")}</section>`).join("")}<div class="s-foot"><button class="link" data-svscode>Open in VS Code Settings</button></div>`
  }
  function render() {
    const root = $("settingsView")
    if (!root) return
    $("snav").innerHTML = navHtml()
    $("spage").innerHTML = pageHtml(model)
    root.classList.toggle("has-page", !!current)
    for (const form of root.querySelectorAll("form[data-form]")) syncForm(form)
  }
  function syncForm(form) {
    const type = form.querySelector('select[name="type"]')
    for (const el of form.querySelectorAll("[data-showif]")) {
      const cond = JSON.parse(el.dataset.showif)
      el.classList.toggle("hidden", !!type && cond.type !== undefined && type.value !== cond.type)
    }
  }
  /** Show a page; no page = the navigation list (narrow panel) or General (wide). */
  function open(page) {
    const wide = document.body.dataset.mode === "settings"
    current = page || (wide ? current || "general" : null)
    model = null
    render()
    if (!nav.length) post("settings.nav", { page: current })
    else if (current) post("settings.open", { page: current })
  }
  function toast(text, bad) {
    const t = $("stoast")
    if (!t) return
    t.textContent = text
    t.classList.toggle("error", !!bad)
    t.classList.remove("hidden")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => t.classList.add("hidden"), 3000)
  }

  document.addEventListener("click", (e) => {
    const root = $("settingsView")
    if (!root || !root.contains(e.target)) return
    const t = e.target.closest("button")
    if (!t) return
    const d = t.dataset
    if (d.spage) return open(d.spage)
    if (d.sback !== undefined) { current = null; model = null; return render() }
    if (d.svscode !== undefined) return post("settings.vscode")
    if (d.set && d.bool !== undefined) return post("settings.set", { page: current, setting: d.set, value: d.bool === "true" })
    if (d.secret) { const v = $(d.secret).value; if (!v.trim()) return toast("Paste the key first.", true); $(d.secret).value = ""; return post("settings.action", { page: current, action: d.action, args: JSON.parse(d.args || "{}"), value: v }) }
    if (d.remove) return post("settings.action", { page: current, action: d.action, args: JSON.parse(d.args || "{}"), remove: true })
    if (d.add) { const el = $(d.add); if (!el.value.trim()) return; const v = el.value; el.value = ""; return post("settings.action", { page: current, action: d.action, fields: { [d.field]: v } }) }
    if (d.action) return post("settings.action", { page: current, action: d.action, args: JSON.parse(d.args || "{}") })
  })
  document.addEventListener("change", (e) => {
    const el = e.target
    const root = $("settingsView")
    if (!root || !root.contains(el)) return
    const form = el.closest("form[data-form]")
    if (form) return syncForm(form)
    if (!el.dataset || !el.dataset.set) return
    let value = el.value
    if (el.dataset.num) { value = Number(value); if (!Number.isInteger(value)) return toast("Use a whole number.", true) }
    post("settings.set", { page: current, setting: el.dataset.set, value })
  })
  document.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-form]")
    if (!form) return
    e.preventDefault()
    const fields = {}
    for (const el of form.elements) if (el.name) fields[el.name] = el.type === "checkbox" ? el.checked : el.value
    post("settings.action", { page: current, action: form.dataset.form, fields })
  })
  window.addEventListener("message", (e) => {
    const m = e.data || {}
    if (m.type === "settings.nav") { nav = m.nav || []; render() }
    else if (m.type === "settings.page") { if (m.page && (m.page.id === current || !current)) { current = m.page.id; model = m.page; render() } }
    else if (m.type === "settings.toast") toast(m.text)
    else if (m.type === "settings.error") toast(m.text, true)
    else if (m.type === "settings.show") open(m.page)
  })
  window.BDSettings = { open, get current() { return current } }
})()
