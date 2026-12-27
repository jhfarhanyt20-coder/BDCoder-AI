"use strict"
// The live thought on one line. Used by the app, the VS Code panel and the phone.
;(function () {
  /**
   * The live thought on one line: it fills from the left, and once the line is
   * full it glides left while new words come in on the right. A click on the row
   * opens the whole text below, as before. The line holds only the newest text.
   */
  const THOUGHT_LINE_MAX = 700
  function thoughtLinePush(el, text) {
    const run = el && el.querySelector(".th-line > span")
    if (!run) return
    const s = el._thLine || (el._thLine = { text: "", x: 0, target: 0, dirty: false, raf: 0 })
    s.text += String(text || "").replace(/\s+/g, " ")
    s.dirty = true
    if (s.raf) return
    const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches
    const step = () => {
      s.raf = 0
      if (!run.isConnected || !el.classList.contains("live") || el.classList.contains("open")) return
      if (s.dirty) {
        s.dirty = false
        if (s.text.length > THOUGHT_LINE_MAX * 2) {
          // forget the oldest words, without the visible part moving
          run.textContent = s.text
          const before = run.offsetWidth
          s.text = s.text.slice(-THOUGHT_LINE_MAX)
          run.textContent = s.text
          s.x = Math.max(0, s.x - (before - run.offsetWidth))
        } else run.textContent = s.text
        s.target = Math.max(0, run.offsetWidth - run.parentElement.clientWidth)
      }
      const left = s.target - s.x
      s.x = still || Math.abs(left) < 0.5 ? s.target : s.x + left * 0.12
      run.style.transform = `translateX(${-s.x}px)`
      if (s.x !== s.target || s.dirty) s.raf = requestAnimationFrame(step)
    }
    s.raf = requestAnimationFrame(step)
  }

  /** The parts of the live row: the word with the light over it, and the empty line after it. */
  window.thoughtLineHtml = (word) => `<span class="th-label">${word}<span class="th-shine" aria-hidden="true"><b>${word}</b></span></span>`
  window.thoughtLineRun = '<span class="th-line" aria-hidden="true"><span></span></span>'
  /** Give the whole text each time; only what is new is added. */
  window.thoughtLineSet = (el, text) => {
    const from = el._thSeen || 0
    if (text.length < from) return
    el._thSeen = text.length
    thoughtLinePush(el, text.slice(from))
  }
  window.thoughtLinePush = thoughtLinePush
})()
