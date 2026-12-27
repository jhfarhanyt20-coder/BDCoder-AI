"use strict"
// Selecting chat text with the mouse: dragging past the bottom (or top) of the
// chat scrolls the CHAT, like a normal text view. Without this, Chromium's
// selection auto-scroll moved the whole (overflow:hidden) main pane instead,
// so the conversation slid up over the composer.
;(function () {
  const EDGE = 28 // px from the chat edge where auto-scroll starts
  const MAX_SPEED = 26 // px per frame at full distance
  let dragging = false
  let lastY = 0
  let raf = 0

  function chat() { return document.getElementById("messages") }

  // Panes that must never scroll themselves (they are overflow:hidden layouts).
  function pinLayout() {
    const box = chat()
    for (let el = box && box.parentElement; el; el = el.parentElement) {
      if (el.scrollTop) el.scrollTop = 0
      if (el.scrollLeft) el.scrollLeft = 0
    }
    const root = document.scrollingElement
    if (root && root.scrollTop) root.scrollTop = 0
  }

  function step() {
    raf = 0
    if (!dragging) return
    const box = chat()
    if (!box) return
    const r = box.getBoundingClientRect()
    let dy = 0
    if (lastY > r.bottom - EDGE) dy = Math.min(MAX_SPEED, 4 + (lastY - (r.bottom - EDGE)) / 3)
    else if (lastY < r.top + EDGE) dy = -Math.min(MAX_SPEED, 4 + ((r.top + EDGE) - lastY) / 3)
    if (dy < 0 && window.vibeChatLeave) window.vibeChatLeave() // going up to select counts as scrolling up
    if (dy) box.scrollTop += dy
    pinLayout()
    raf = requestAnimationFrame(step)
  }

  function stop() {
    if (!dragging) return
    dragging = false
    document.body.classList.remove("chat-selecting")
    if (raf) cancelAnimationFrame(raf), (raf = 0)
    pinLayout()
  }

  // Text in the chat is being selected, or stays selected (to copy it). While
  // that is so the chat keeps still: new words neither pull it down nor redraw it.
  function selecting() {
    if (dragging) return true
    const box = chat()
    const s = window.getSelection()
    return !!(box && s && s.rangeCount && !s.isCollapsed && box.contains(s.anchorNode))
  }
  window.vibeChatSelecting = selecting
  const later = new Map() // key -> what to do once nothing is selected any more
  let timer = 0
  window.vibeAfterSelect = (key, fn) => {
    if (!selecting()) { later.delete(key); return fn() }
    later.set(key, fn)
    if (!timer) timer = setInterval(() => {
      if (selecting()) return
      clearInterval(timer)
      timer = 0
      const todo = [...later.values()]
      later.clear()
      for (const run of todo) run()
    }, 200)
  }

  document.addEventListener("mousedown", (e) => {
    const box = chat()
    if (e.button !== 0 || !box || !box.contains(e.target)) return
    if (e.target.closest("button, input, textarea, select, a, [contenteditable='true']")) return
    dragging = true
    lastY = e.clientY
    document.body.classList.add("chat-selecting")
    if (!raf) raf = requestAnimationFrame(step)
  }, true)
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return
    if (!(e.buttons & 1)) return stop()
    lastY = e.clientY
  }, true)
  document.addEventListener("mouseup", stop, true)
  // The window losing focus does not end a drag: the button is still down and
  // the selection keeps growing. Stopping here let it run over the message box.
  // The next move without the button (above) ends it instead.

  // A selection that began in the chat stays in the chat, wherever the mouse goes.
  document.addEventListener("selectionchange", () => {
    const box = chat()
    const s = window.getSelection()
    if (!box || !s || !s.rangeCount || s.isCollapsed || !box.contains(s.anchorNode) || box.contains(s.focusNode)) return
    const below = box.compareDocumentPosition(s.focusNode) & Node.DOCUMENT_POSITION_FOLLOWING
    s.setBaseAndExtent(s.anchorNode, s.anchorOffset, box, below ? box.childNodes.length : 0)
  })
  // Even outside a drag, a layout pane that got scrolled snaps back.
  document.addEventListener("scroll", (e) => {
    const box = chat()
    const t = e.target
    if (!box || t === box || !(t instanceof Element) || !t.contains(box)) return
    pinLayout()
  }, true)
})()
