"use strict"
const { envGet } = require("../core/env")
/**
 * BDCoder CLI window: the CLI running inside its own app window
 * (electron/cli-window.cjs) instead of a console.
 *
 * Consoles on Windows cannot draw Bangla (no shaping, no Bangla font). In the
 * window the CLI stays the same program; only its two ends change:
 *   - the screen sends each frame (rows of styled text) to the window, which
 *     draws it with the system's Bangla font so conjuncts and vowel signs join;
 *   - the window sends keys and mouse as ordinary terminal input on stdin, so
 *     every shortcut, picker and mouse click works as in a console.
 *
 * BDCODER_HOST=window and an IPC channel (process.send) turn it on; otherwise
 * nothing here runs.
 */
const active = () => envGet("HOST") === "window" && typeof process.send === "function"

let size = { cols: 120, rows: 32 }
function send(msg) {
  try { if (active() && process.connected) process.send(msg) } catch {}
}

/** Make the piped stdin/stdout look like a terminal of the window's size. */
function setup() {
  if (!active()) return false
  const n = (v, d) => { const x = Number(v); return Number.isInteger(x) && x > 0 ? x : d }
  size = { cols: n(envGet("HOST_COLS"), 120), rows: n(envGet("HOST_ROWS"), 32) }
  const out = process.stdout
  for (const [key, value] of Object.entries({ isTTY: true, getColorDepth: () => 24, hasColors: () => true })) {
    try { Object.defineProperty(out, key, { value, configurable: true, writable: true }) } catch {}
  }
  for (const key of ["columns", "rows"]) {
    try { Object.defineProperty(out, key, { get: () => (key === "columns" ? size.cols : size.rows), configurable: true }) } catch {}
  }
  try { Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true }) } catch {}
  process.env.COLORTERM = process.env.COLORTERM || "truecolor"
  process.env.BDCODER_WINDOW_CHROME = "0" // the window has its own frame
  process.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return
    if (msg.t === "resize") {
      const cols = n(msg.cols, size.cols), rows = n(msg.rows, size.rows)
      if (cols === size.cols && rows === size.rows) return
      size = { cols, rows }
      out.emit("resize")
    }
  })
  // The window closed: leave like Ctrl+C would.
  process.on("disconnect", () => process.exit(0))
  return true
}

/**
 * One frame: per row, runs of cells with the same colours, with their start
 * column and width in cells. The window draws each run as one piece of text,
 * so a Bangla word is shaped as a whole and still fits its columns.
 */
function frame(canvas, cursor, palette) {
  const color = (name, fallback) => (palette && palette[name]) || (palette && palette[fallback]) || "#ffffff"
  const rows = []
  for (let y = 0; y < canvas.height; y++) {
    const runs = []
    let run = null
    for (let x = 0; x < canvas.width; x++) {
      const cell = canvas.rows[y][x]
      if (cell.text === "") { if (run) run.w++; continue } // right half of a wide glyph
      const fg = color(cell.fg, "text"), bg = color(cell.bg, "background"), b = cell.bold ? 1 : 0
      if (run && run.fg === fg && run.bg === bg && run.b === b) { run.s += cell.text; run.w++; continue }
      run = { x, w: 1, s: cell.text, fg, bg, b }
      runs.push(run)
    }
    rows.push(runs)
  }
  return { t: "frame", cols: canvas.width, rows: canvas.height, lines: rows, cursor: cursor || null, background: color("background") }
}

module.exports = { active, setup, send, frame }
