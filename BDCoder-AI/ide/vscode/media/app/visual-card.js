"use strict"
// Live previews in the chat (tool show_visual). The model's HTML runs in a
// closed frame (core/visual.js): it cannot reach the app, files or the network.
// A frame exists only while its card is near the screen, so a long chat with
// many previews stays light.
;(function () {
  const frameUrl = () => window.visualFrameUrl || "bdcoder-visual://frame/" // the VS Code panel and the phone have their own
  const say = (s) => (window.longTextWords ? window.longTextWords(s) : s)
  const MAX = 900
  const cards = new Map() // frame window -> card
  const near = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((list) => { for (const e of list) (e.isIntersecting ? start : stop)(e.target) }, { root: document.getElementById("messages") || document.getElementById("main") || document.getElementById("page"), rootMargin: "700px 0px" })
    : null

  const NAMES = { bg: "--bg-main", panel: "--panel", "panel-2": "--panel-2", text: "--text", muted: "--muted", line: "--border", accent: "--logo-1" }
  function theme() {
    const css = getComputedStyle(document.documentElement)
    const out = { scheme: document.documentElement.dataset.theme === "light" || /^vscode-(high-contrast-)?light$/.test(document.body.dataset.vscodeThemeKind || "") ? "light" : "dark" }
    for (const [k, v] of Object.entries(NAMES)) { const c = css.getPropertyValue(v).trim(); if (c) out[k] = c }
    return out
  }

  function start(card) {
    if (card._frame || card._stuck) return
    const frame = document.createElement("iframe")
    frame.setAttribute("sandbox", "allow-scripts")
    frame.setAttribute("referrerpolicy", "no-referrer")
    frame.title = card.dataset.title || "Preview"
    frame.src = frameUrl()
    card._frame = frame
    card.querySelector(".vis-body").replaceChildren(frame)
    cards.set(frame.contentWindow, card)
    // a script that never ends blocks only its own frame; close it, it would keep the processor busy
    clearTimeout(card._watch)
    card._watch = setTimeout(() => {
      if (card._frame !== frame) return
      stop(card)
      card._stuck = true
      note(card, "it does not answer, so it was stopped")
    }, 8000)
  }
  function stop(card) {
    const frame = card._frame
    clearTimeout(card._watch)
    if (!frame) return
    cards.delete(frame.contentWindow)
    card._frame = null
    frame.remove() // the body keeps its height, so nothing in the chat moves
  }

  function note(card, message) {
    const el = card.querySelector(".vis-note")
    el.hidden = !message
    el.querySelector("span").textContent = message ? `This preview has an error: ${message}` : ""
  }
  /** Puts text in the message box. The user sends it. */
  function fill(text) {
    const input = document.getElementById("input")
    if (!input || !text) return
    input.value = input.value.trim() ? `${input.value.trimEnd()}\n${text}` : text
    input.dispatchEvent(new Event("input"))
    input.focus()
  }

  window.addEventListener("message", (e) => {
    const card = cards.get(e.source)
    const m = e.data
    if (!card || !m || typeof m !== "object" || m.bdVisual !== 1) return
    if (m.hello) e.source.postMessage({ theme: theme(), code: card._code }, "*")
    if (Number.isFinite(m.height)) {
      const body = card.querySelector(".vis-body")
      body.style.height = `${Math.min(MAX, Math.max(40, Math.round(m.height)))}px`
    }
    if (m.ready) clearTimeout(card._watch)
    if (typeof m.error === "string") note(card, m.error.slice(0, 300))
    if (m.wheelUp && window.vibeChatLeave) window.vibeChatLeave()
    // only after the user's own click in this frame
    if (typeof m.ask === "string" && document.activeElement === card._frame && navigator.userActivation?.isActive !== false) fill(m.ask.trim().slice(0, 2000))
  })
  const colours = new MutationObserver(() => { const t = theme(); for (const win of cards.keys()) win.postMessage({ theme: t }, "*") })
  colours.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
  colours.observe(document.body, { attributes: true, attributeFilter: ["data-vscode-theme-kind"] })

  function button(name, label, onclick) {
    const b = document.createElement("button")
    b.type = "button"
    b.className = `vis-btn ${name}`
    b.textContent = label
    b.onclick = onclick
    return b
  }

  function make(title, code) {
    const card = document.createElement("section")
    card.className = "visual-card"
    card.dataset.title = title
    card._code = code
    const head = document.createElement("div")
    head.className = "vis-head"
    const name = document.createElement("span")
    name.className = "vis-title"
    name.textContent = title
    const copy = button("vis-copy", say("Copy code"), async () => {
      try { await navigator.clipboard.writeText(card._code); copy.textContent = say("Copied") } catch { copy.textContent = "Could not copy" }
      setTimeout(() => { copy.textContent = say("Copy code") }, 1400)
    })
    head.append(name, button("vis-again", say("Restart"), () => { stop(card); card._stuck = false; note(card, ""); start(card) }), copy)
    const body = document.createElement("div")
    body.className = "vis-body"
    const err = document.createElement("div")
    err.className = "vis-note"
    err.hidden = true
    err.append(document.createElement("span"), button("vis-fix", "Ask to fix", () => fill(`The preview "${title}" has an error: ${err.textContent.replace(/^This preview has an error: |Ask to fix$/g, "")}. Fix it and show it again.`)))
    card.append(head, body, err)
    return card
  }

  /** A card for a place of its own (VS Code panel, phone). */
  window.makeVisualCard = (input) => {
    const card = make(String((input && input.title) || "Preview").slice(0, 120), String((input && input.code) || ""))
    // starts once it is in the page: near() looks at its place there
    if (near) near.observe(card)
    else requestAnimationFrame(() => start(card))
    return card
  }

  /** The card of a finished show_visual call, right after the steps it belongs to. */
  window.showVisualCard = (row, input) => {
    const code = String((input && input.code) || "")
    if (!row || !code.trim() || (row._visual && row._visual.isConnected)) return
    const card = make(String(input.title || "Preview").slice(0, 120), code)
    row._visual = card
    ;(row.closest(".timeline-group") || row).after(card)
    if (near) near.observe(card)
    else start(card)
  }
})()
