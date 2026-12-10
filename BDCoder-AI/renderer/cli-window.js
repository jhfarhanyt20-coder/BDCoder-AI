"use strict"
/**
 * BDCoder CLI window page: draws the CLI's frames and sends keys and mouse back
 * as terminal input (see electron/cli-window.cjs and cli/host.js).
 *
 * Each run of same-coloured cells is drawn as one piece of text, so Bangla is
 * shaped by the system font (conjuncts and vowel signs join). A run never
 * spills past its columns: wider text is narrowed to fit, so the layout stays
 * on the grid.
 */
;(function () {
  const host = window.cliHost
  const canvas = document.getElementById("screen")
  const keys = document.getElementById("keys")
  const ctx = canvas.getContext("2d", { alpha: false })
  const FONT_SIZE = 15
  // Windows fonts first (unchanged), then macOS / Linux monospace and Bangla fonts.
  const FAMILY = '"Cascadia Mono", Consolas, "Nirmala UI", "Segoe UI Emoji", "Segoe UI Symbol", Menlo, "SF Mono", "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Bengali", "Kohinoor Bangla", "Bangla Sangam MN", "Lohit Bengali", "Apple Color Emoji", "Noto Color Emoji", monospace'
  let cellW = 9, cellH = 20, baseline = 15
  let frame = null
  let blinkOn = true

  function measure() {
    ctx.font = `${FONT_SIZE}px ${FAMILY}`
    cellW = ctx.measureText("MMMMMMMMMM").width / 10
    cellH = Math.ceil(FONT_SIZE * 1.42)
    baseline = Math.round(cellH * 0.74)
  }

  function fit() {
    const dpr = window.devicePixelRatio || 1
    const w = window.innerWidth, h = window.innerHeight
    canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr)
    canvas.style.width = w + "px"; canvas.style.height = h + "px"
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    measure()
    // The CLI keeps the last column free: one more than fits keeps it flush.
    host.resize(Math.max(20, Math.floor(w / cellW) + 1), Math.max(8, Math.floor(h / cellH)))
    draw()
  }

  const BLOCKS = /[█▌▐▀▄│─]/
  function drawShape(ch, x, y) {
    const w = cellW, h = cellH, line = 1
    switch (ch) {
      case "█": ctx.fillRect(x, y, w + 0.6, h); return true
      case "▌": ctx.fillRect(x, y, w / 2, h); return true
      case "▐": ctx.fillRect(x + w / 2, y, w / 2 + 0.6, h); return true
      case "▀": ctx.fillRect(x, y, w + 0.6, h / 2); return true
      case "▄": ctx.fillRect(x, y + h / 2, w + 0.6, h / 2); return true
      case "│": ctx.fillRect(Math.round(x + w / 2), y, line, h); return true
      case "─": ctx.fillRect(x, Math.round(y + h / 2), w + 0.6, line); return true
    }
    return false
  }
  /** A run with block/line glyphs: one cell at a time. */
  function drawCells(r, left, top) {
    let col = 0
    for (const ch of Array.from(r.s)) {
      const x = left + col * cellW
      if (!drawShape(ch, x, top) && ch.trim()) ctx.fillText(ch, x, top + baseline, cellW * 1.2)
      col++
    }
  }

  function draw() {
    const w = window.innerWidth, h = window.innerHeight
    ctx.fillStyle = (frame && frame.background) || "#141519"
    ctx.fillRect(0, 0, w, h)
    if (!frame) return
    ctx.textBaseline = "alphabetic"
    for (let y = 0; y < frame.lines.length; y++) {
      const top = y * cellH
      // Backgrounds first, then text: a glyph a little wider than its cells
      // (emoji, Bangla) is never cut off by the next run's background.
      for (const r of frame.lines[y]) {
        ctx.fillStyle = r.bg
        ctx.fillRect(Math.floor(r.x * cellW), top, Math.ceil(r.w * cellW) + 1, cellH)
      }
      // Bangla gets two cells per letter but is often narrower: text that
      // follows in the same sentence moves left into the spare room, so a
      // coloured word does not leave a gap. A column gap (2+ spaces) or a line
      // glyph puts the next text back on the grid.
      let shift = 0
      const cur = frame.cursor && frame.cursor.y === y ? frame.cursor : null
      for (const r of frame.lines[y]) {
        const left = r.x * cellW
        if (cur && cur.x >= r.x && cur.x < r.x + r.w) cursorX = left - shift + textWidthBefore(r, cur.x - r.x)
        if (!r.s.trim()) { if (r.s.length >= 2) shift = 0; continue }
        ctx.font = `${r.b ? "600 " : ""}${FONT_SIZE}px ${FAMILY}`
        ctx.fillStyle = r.fg
        // Block and line glyphs (logo, separators) are drawn as shapes: font
        // glyphs leave gaps between rows and differ from font to font.
        if (BLOCKS.test(r.s)) { shift = 0; drawCells(r, left, top); continue }
        const text = r.s.replace(/\s+$/, "")
        const trailing = r.s.length - text.length
        const used = ctx.measureText(text).width
        const room = (r.w - trailing) * cellW // trailing spaces are one cell each
        if (used > room) ctx.fillText(text, left - shift, top + baseline, Math.max(1, room))
        else ctx.fillText(text, left - shift, top + baseline)
        shift = trailing >= 2 ? 0 : shift + Math.max(0, room - used)
      }
      if (cur && cursorX == null) cursorX = cur.x * cellW - shift
    }
    if (frame.cursor && blinkOn && document.hasFocus()) {
      ctx.fillStyle = "#e8e8ec"
      ctx.fillRect(Math.floor(cursorX != null ? cursorX : frame.cursor.x * cellW), frame.cursor.y * cellH + 3, 2, cellH - 6)
    }
    cursorX = null
  }

  /* Cells per letter, as the CLI counts them (cli/input.js cellWidth in the window). */
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
  const cellsOf = (g) => /\p{Script=Bengali}/u.test(g) || /\p{Extended_Pictographic}/u.test(g) || /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︐-﹯！-｠]/u.test(g) || g.codePointAt(0) >= 0x20000 ? 2 : 1
  /** Drawn width of the run's text up to `cells` cells (for the cursor). */
  function textWidthBefore(r, cells) {
    let used = 0, text = ""
    for (const { segment } of graphemes.segment(r.s)) {
      if (used >= cells) break
      used += cellsOf(segment)
      text += segment
    }
    ctx.font = `${r.b ? "600 " : ""}${FONT_SIZE}px ${FAMILY}`
    const full = r.s.replace(/\s+$/, ""), room = (r.w - (r.s.length - full.length)) * cellW
    const fullWidth = ctx.measureText(full).width
    const scale = fullWidth > room && fullWidth > 0 ? room / fullWidth : 1
    return ctx.measureText(text).width * scale + Math.max(0, cells - used) * cellW
  }
  let cursorX = null

  host.onFrame((msg) => { frame = msg; blinkOn = true; draw() })
  host.onExit((msg) => {
    document.getElementById("crash").style.display = "block"
    document.getElementById("crash-text").textContent = msg && msg.error ? msg.error : "Exit code " + (msg && msg.code)
  })
  document.getElementById("crash-restart").addEventListener("click", () => {
    document.getElementById("crash").style.display = "none"
    host.restart()
  })
  setInterval(() => { blinkOn = !blinkOn; if (frame && frame.cursor) draw() }, 530)

  /* ---------- keyboard ---------- */
  const CSI = "\x1b["
  const mod = (e) => 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0)
  const withMod = (e, plain, final) => (mod(e) > 1 ? `${CSI}1;${mod(e)}${final}` : plain)
  const tilde = (e, n) => (mod(e) > 1 ? `${CSI}${n};${mod(e)}~` : `${CSI}${n}~`)
  const FKEY = { F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS", F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 }

  function special(e) {
    switch (e.key) {
      case "Enter": return e.shiftKey || e.altKey ? "\x1b\r" : "\r"
      case "Backspace": return e.ctrlKey ? "\x17" : e.altKey ? "\x1b\x7f" : "\x7f"
      case "Tab": return e.shiftKey ? `${CSI}Z` : "\t"
      case "Escape": return "\x1b"
      case "ArrowUp": return withMod(e, `${CSI}A`, "A")
      case "ArrowDown": return withMod(e, `${CSI}B`, "B")
      case "ArrowRight": return withMod(e, `${CSI}C`, "C")
      case "ArrowLeft": return withMod(e, `${CSI}D`, "D")
      case "Home": return withMod(e, `${CSI}H`, "H")
      case "End": return withMod(e, `${CSI}F`, "F")
      case "Insert": return tilde(e, 2)
      case "Delete": return tilde(e, 3)
      case "PageUp": return tilde(e, 5)
      case "PageDown": return tilde(e, 6)
    }
    if (FKEY[e.key] != null) return typeof FKEY[e.key] === "number" ? tilde(e, FKEY[e.key]) : FKEY[e.key]
    if (e.ctrlKey && !e.altKey && e.key.length === 1) {
      const k = e.key.toLowerCase()
      if (k === "v") return null // paste event below
      if (k >= "a" && k <= "z") return String.fromCharCode(k.charCodeAt(0) - 96)
      if (k === " " || k === "2") return "\x00"
      if (k === "[") return "\x1b"
      if (k === "\\") return "\x1c"
      if (k === "]") return "\x1d"
    }
    if (e.altKey && !e.ctrlKey && e.key.length === 1) return "\x1b" + e.key
    return null
  }

  keys.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const seq = special(e)
    if (seq != null) { e.preventDefault(); host.input(seq) }
  })
  // Plain typing, Bangla keyboards and IME commit here.
  keys.addEventListener("input", (e) => {
    if (e.isComposing) return
    if (keys.value) { host.input(keys.value.replace(/\r?\n/g, "\r")); keys.value = "" }
  })
  keys.addEventListener("compositionend", () => { if (keys.value) { host.input(keys.value); keys.value = "" } })
  keys.addEventListener("paste", (e) => {
    e.preventDefault()
    const text = (e.clipboardData && e.clipboardData.getData("text/plain")) || ""
    if (text) host.input("\x1b[200~" + text.replace(/\r\n/g, "\n") + "\x1b[201~")
  })
  const focus = () => { if (document.activeElement !== keys) keys.focus() }
  window.addEventListener("focus", () => { focus(); draw() })
  window.addEventListener("blur", draw)

  /* ---------- mouse (SGR, like a terminal) ---------- */
  const cell = (e) => ({ x: Math.max(1, Math.floor(e.clientX / cellW) + 1), y: Math.max(1, Math.floor(e.clientY / cellH) + 1) })
  const mods = (e) => (e.shiftKey ? 4 : 0) + (e.altKey ? 8 : 0) + (e.ctrlKey ? 16 : 0)
  canvas.addEventListener("mousedown", (e) => {
    e.preventDefault(); focus()
    const p = cell(e), b = [0, 1, 2][e.button] ?? 0
    host.input(`${CSI}<${b + mods(e)};${p.x};${p.y}M`)
  })
  window.addEventListener("mouseup", (e) => {
    host.dragEnd()
    const p = cell(e), b = [0, 1, 2][e.button] ?? 0
    host.input(`${CSI}<${b + mods(e)};${p.x};${p.y}m`)
  })
  canvas.addEventListener("contextmenu", (e) => e.preventDefault())
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault()
    const p = cell(e), b = e.deltaY < 0 ? 64 : 65
    const steps = Math.min(5, Math.max(1, Math.round(Math.abs(e.deltaY) / 60)))
    for (let i = 0; i < steps; i++) host.input(`${CSI}<${b + mods(e)};${p.x};${p.y}M`)
  }, { passive: false })

  let resizeTimer = null
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(fit, 30) })
  const ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()
  ready.then(() => { fit(); focus() })
})()
