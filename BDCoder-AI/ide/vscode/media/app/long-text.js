"use strict"
// Long text stays folded in the chat: a long message of yours, and a long block
// in the answer that is there to be copied (code, a prompt, commands). A few
// lines show, "Show more" opens all of it and "Show less" folds it again. Only
// the view changes: the model, Copy and Edit always use the whole text.
;(function () {
  const MESSAGE_LINES = 14 // a message longer than this folds
  const CODE_LINES = 20
  const say = (s) => (window.longTextWords ? window.longTextWords(s) : s) // the phone has its own language
  const opened = new Set() // texts opened by hand stay open when the chat is redrawn

  /** Lines as they appear in a bubble: a long line wraps to several. */
  const shownLines = (text, width) => String(text).split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / width)), 0)
  const lineCount = (text) => String(text).replace(/\n+$/, "").split("\n").length
  const countLabel = (text) => { const n = lineCount(text); return n > 1 ? say("{0} lines").replace("{0}", n) : say("{0} characters").replace("{0}", String(text).length.toLocaleString("en-US")) }

  function toggle(box, body, text, name) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "lt-toggle"
    const paint = () => {
      const open = opened.has(text)
      box.classList.toggle("folded", !open)
      btn.textContent = say(open ? "Show less" : "Show more")
      btn.setAttribute("aria-expanded", String(open))
      btn.setAttribute("aria-label", `${btn.textContent} of this ${name}`)
      if (!open) body.scrollTop = 0
    }
    btn.addEventListener("click", (e) => {
      e.stopPropagation()
      if (opened.has(text)) opened.delete(text)
      else opened.add(text)
      paint()
      // folded from far down: bring the start of the box back into view
      const chat = box.closest("#messages, #main, #page")
      if (!opened.has(text) && chat && box.getBoundingClientRect().top < chat.getBoundingClientRect().top) box.scrollIntoView({ block: "start" })
    })
    paint()
    return btn
  }

  /** Your own message. */
  function foldMessage(bubble, text) {
    const full = String(text || "")
    if (!bubble || shownLines(full, 70) <= MESSAGE_LINES) return false
    const body = document.createElement("div")
    body.className = "lt-body"
    body.textContent = full
    const bar = document.createElement("div")
    bar.className = "lt-bar"
    const count = document.createElement("span")
    count.className = "lt-count"
    count.textContent = countLabel(full)
    bubble.replaceChildren(body, bar)
    bubble.classList.add("long-text")
    bar.append(toggle(bubble, body, full, "message"), count)
    return true
  }

  /** Long blocks in an answer. Call it after the Copy buttons are in place. */
  function foldCode(root) {
    if (!root || !(root.classList?.contains("bubble") || root.closest?.(".bubble"))) return
    for (const pre of root.querySelectorAll("pre")) {
      if (pre.closest(".lt-code")) continue
      const code = pre.querySelector("code")
      const text = (code || pre).textContent || ""
      if (lineCount(text) <= CODE_LINES) continue
      const box = document.createElement("div")
      box.className = "lt-code"
      const head = document.createElement("div")
      head.className = "lt-head"
      const lang = document.createElement("span")
      lang.textContent = (/\blanguage-([\w+#.-]+)/.exec(code?.className || "") || [])[1] || "text"
      const count = document.createElement("span")
      count.className = "lt-count"
      count.textContent = countLabel(text)
      head.append(lang, count)
      const copy = pre.querySelector(":scope > .code-copy")
      if (copy) head.append(copy)
      pre.replaceWith(box)
      const bar = document.createElement("div")
      bar.className = "lt-bar"
      box.append(head, pre, bar)
      bar.append(toggle(box, pre, text, "block"))
    }
  }

  /** Long blocks that already sit in a box of their own (.code: VS Code panel, phone). */
  function foldBoxes(root) {
    for (const box of root.querySelectorAll(".code:not(.lt-code)")) {
      const pre = box.querySelector("pre")
      const text = (pre && pre.textContent) || ""
      if (lineCount(text) <= CODE_LINES) continue
      const bar = document.createElement("div")
      bar.className = "lt-bar"
      const count = document.createElement("span")
      count.className = "lt-count"
      count.textContent = countLabel(text)
      box.classList.add("lt-code")
      box.append(bar)
      bar.append(toggle(box, pre, text, "block"), count)
    }
  }

  window.foldLongBoxes = foldBoxes
  window.foldLongMessage = foldMessage
  window.foldLongCode = foldCode
})()
