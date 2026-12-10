/**
 * Vim keys for the message box (desktop composer and CLI composer).
 *
 * Pure text logic, no DOM and no terminal: the host passes the current text and
 * cursor with each key and writes back what this returns. Works as a plain
 * browser script (window.VibeVim) and as a CommonJS module.
 *
 * Modes: "insert" (typing goes to the host as usual), "normal" and "visual".
 * The box starts in insert mode so it behaves like a normal box until Esc.
 */
;(function (root, factory) {
  const api = factory()
  if (typeof module === "object" && module.exports) module.exports = api
  else root.VibeVim = api
})(typeof self !== "undefined" ? self : this, function () {
  "use strict"

  const segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null
  const WORD = /[\p{L}\p{N}\p{M}_]/u
  const SPACE = /\s/

  /** Start of the grapheme after index i (Bangla vowel signs stay with their letter). */
  function nextG(text, i) {
    if (i >= text.length) return text.length
    if (!segmenter) return i + 1
    const lineStart = text.lastIndexOf("\n", i - 1) + 1
    let end = text.indexOf("\n", i)
    if (end < 0) end = text.length
    if (text[i] === "\n") return i + 1
    for (const s of segmenter.segment(text.slice(lineStart, end))) {
      const a = lineStart + s.index, b = a + s.segment.length
      if (i >= a && i < b) return b
    }
    return i + 1
  }
  function prevG(text, i) {
    if (i <= 0) return 0
    if (!segmenter) return i - 1
    if (text[i - 1] === "\n") return i - 1
    const lineStart = text.lastIndexOf("\n", i - 2) + 1
    let last = lineStart
    for (const s of segmenter.segment(text.slice(lineStart, i))) last = lineStart + s.index
    return last
  }
  const lineStartOf = (text, i) => text.lastIndexOf("\n", i - 1) + 1
  function lineEndOf(text, i) { const n = text.indexOf("\n", i); return n < 0 ? text.length : n }
  const kind = (ch) => ch === undefined ? -1 : ch === "\n" ? 0 : SPACE.test(ch) ? 0 : WORD.test(ch) ? 1 : 2

  /** In normal mode the cursor sits on a character, never after the line's end. */
  function clampNormal(text, i) {
    i = Math.max(0, Math.min(text.length, i))
    const start = lineStartOf(text, i), end = lineEndOf(text, i)
    if (end > start && i >= end) return prevG(text, end)
    return i
  }

  function wordForward(text, i) {
    const n = text.length
    if (i >= n) return n
    const k = kind(text[i])
    if (k > 0) while (i < n && kind(text[i]) === k) i++
    while (i < n && kind(text[i]) === 0) i++
    return i
  }
  function wordEnd(text, i) {
    const n = text.length
    if (i >= n - 1) return Math.max(0, n - 1)
    i++
    while (i < n && kind(text[i]) === 0) i++
    const k = kind(text[i])
    while (i + 1 < n && kind(text[i + 1]) === k) i++
    return Math.min(i, n - 1)
  }
  function wordBack(text, i) {
    if (i <= 0) return 0
    i--
    while (i > 0 && kind(text[i]) === 0) i--
    const k = kind(text[i])
    while (i > 0 && kind(text[i - 1]) === k) i--
    return i
  }
  function lineMove(text, i, delta, want) {
    const col = want !== undefined ? want : i - lineStartOf(text, i)
    let start = lineStartOf(text, i)
    for (let s = 0; s < Math.abs(delta); s++) {
      if (delta > 0) { const end = lineEndOf(text, start); if (end >= text.length) break; start = end + 1 }
      else { if (start === 0) break; start = lineStartOf(text, start - 1) }
    }
    const end = lineEndOf(text, start)
    return Math.min(start + col, end)
  }

  function create(options = {}) {
    return {
      mode: options.mode === "normal" ? "normal" : "insert",
      text: "", cursor: 0, anchor: 0,
      pending: "", count: "",
      keys: [], register: { text: "", lines: false },
      undo: [], redo: [], lastChange: null, insertFrom: null, insertKeys: null,
      want: undefined, replaying: false,
    }
  }

  function snapshot(s) {
    s.undo.push({ text: s.text, cursor: s.cursor })
    if (s.undo.length > 200) s.undo.shift()
    s.redo = []
  }
  function enterInsert(s, cursor, before) {
    s.insertFrom = before || { text: s.text, cursor: s.cursor }
    s.insertKeys = s.keys.slice()
    s.cursor = cursor
    s.insertBase = s.text
    s.mode = "insert"
  }
  /** c / cc / visual c: the text is already cut; undo goes back to before the cut. */
  function changeInsert(s, at, keys) {
    const before = s.undo.pop()
    s.count = ""; s.pending = ""
    enterInsert(s, at, before)
    s.insertKeys = keys; s.keys = []
    return result(s)
  }
  function leaveInsert(s) {
    const from = s.insertFrom
    if (from && from.text !== s.text) {
      s.undo.push(from); if (s.undo.length > 200) s.undo.shift(); s.redo = []
      if (!s.replaying) {
        const a = typeof s.insertBase === "string" ? s.insertBase : from.text, b = s.text
        let p = 0
        while (p < a.length && p < b.length && a[p] === b[p]) p++
        let q = 0
        while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++
        s.lastChange = { keys: s.insertKeys || ["i"], insert: b.slice(p, b.length - q) }
      }
    }
    s.insertFrom = null
    s.insertKeys = null
    s.insertBase = null
    s.mode = "normal"
    s.cursor = clampNormal(s.text, s.cursor > lineStartOf(s.text, s.cursor) ? prevG(s.text, s.cursor) : s.cursor)
  }
  function removeRange(s, a, b, lines) {
    if (b <= a) return
    s.register = { text: s.text.slice(a, b), lines: !!lines }
    s.text = s.text.slice(0, a) + s.text.slice(b)
    s.cursor = a
  }
  function lineRange(text, i, count) {
    const start = lineStartOf(text, i)
    let end = start
    for (let n = 0; n < count; n++) { end = lineEndOf(text, end); if (n < count - 1 && end < text.length) end++ ; else break }
    let a = start, b = end
    if (b < text.length) b++ // take the newline after the last line
    else if (a > 0) a-- // last line: take the newline before it
    return { a, b, start, end }
  }

  /** Where a motion key moves the cursor, or null when the key is not a motion. */
  function motion(s, key, count) {
    const t = s.text
    let i = s.cursor
    switch (key) {
      case "h": case "ArrowLeft": { const st = lineStartOf(t, i); for (let n = 0; n < count && i > st; n++) i = prevG(t, i); return i }
      case "l": case "ArrowRight": { const end = lineEndOf(t, i); for (let n = 0; n < count && nextG(t, i) < end + (s.mode === "visual" ? 1 : 0); n++) i = nextG(t, i); return i }
      case "j": case "ArrowDown": return lineMove(t, i, count, s.want)
      case "k": case "ArrowUp": return lineMove(t, i, -count, s.want)
      case "w": for (let n = 0; n < count; n++) i = wordForward(t, i); return i
      case "b": for (let n = 0; n < count; n++) i = wordBack(t, i); return i
      case "e": for (let n = 0; n < count; n++) i = wordEnd(t, i); return i
      case "0": case "Home": return lineStartOf(t, i)
      case "$": case "End": return Math.max(lineStartOf(t, i), lineEndOf(t, i) - (s.mode === "visual" ? 0 : 1))
      case "G": {
        if (!s.count) return lineStartOf(t, t.length)
        return lineMove(t, 0, count - 1, 0)
      }
      default: return null
    }
  }

  function result(s, extra = {}) {
    const sel = s.mode === "visual" ? [Math.min(s.anchor, s.cursor), nextG(s.text, Math.max(s.anchor, s.cursor))] : null
    return { handled: true, text: s.text, cursor: s.cursor, mode: s.mode, selection: sel, ...extra }
  }
  function done(s, changed) {
    if (changed && !s.replaying) s.lastChange = { keys: s.keys.slice() }
    s.keys = []; s.count = ""; s.pending = ""
  }

  /** Normalise a key event ({ key, ctrl, shift, alt, meta }) to one name. */
  function name(k) {
    const key = String(k && k.key || "")
    if (k && k.ctrl && key.toLowerCase() === "r") return "C-r"
    if (key === "Esc") return "Escape"
    if (key === "Return") return "Enter"
    return key
  }

  /**
   * Handle one key. buf = { text, cursor }. Returns { handled, text, cursor,
   * mode, selection, send }. handled:false means "let the host type it".
   */
  function handle(s, event, buf) {
    if (buf) {
      if (typeof buf.text === "string" && buf.text !== s.text) { s.text = buf.text }
      if (Number.isInteger(buf.cursor) && s.mode !== "visual") s.cursor = Math.max(0, Math.min(s.text.length, buf.cursor))
    }
    const key = name(event)
    if (s.mode === "insert") {
      if (key === "Escape" || (event && event.ctrl && key === "[")) { leaveInsert(s); s.keys = []; return result(s) }
      return { handled: false, mode: s.mode }
    }
    if (event && (event.alt || event.meta)) return { handled: false, mode: s.mode }
    if (event && event.ctrl && key !== "C-r") return { handled: false, mode: s.mode }
    if (key === "Enter") { if (event && event.shift) return { handled: false, mode: s.mode }; return result(s, { send: true }) }
    if (key === "Escape") {
      if (s.mode === "visual") s.mode = "normal"
      s.keys = []; s.count = ""; s.pending = ""
      s.cursor = clampNormal(s.text, s.cursor)
      return result(s)
    }
    if (key.length > 1 && !/^(Arrow|Home|End|Backspace|Delete|C-r)/.test(key)) return { handled: false, mode: s.mode }
    s.keys.push(key)

    // count
    if (/^[1-9]$/.test(key) || (key === "0" && s.count)) { s.count += key; return result(s) }
    const count = Math.max(1, Math.min(9999, Number(s.count) || 1))

    // g prefix
    if (s.pending === "g" || s.pending.endsWith("g")) {
      const op = s.pending.slice(0, -1)
      s.pending = op
      if (key === "g") {
        const target = s.count ? lineMove(s.text, 0, count - 1, 0) : 0
        if (op) return operate(s, op, Math.min(s.cursor, target), Math.max(s.cursor, target), true)
        s.cursor = target; s.want = undefined
        if (s.mode === "normal") s.cursor = clampNormal(s.text, s.cursor)
        done(s, false); return result(s)
      }
      done(s, false); return result(s)
    }
    if (key === "g") { s.pending += "g"; return result(s) }

    // visual mode
    if (s.mode === "visual") {
      const m = motion(s, key, count)
      if (m !== null) {
        if (key === "j" || key === "k" || key === "ArrowDown" || key === "ArrowUp") { if (s.want === undefined) s.want = s.cursor - lineStartOf(s.text, s.cursor) } else s.want = undefined
        s.cursor = Math.min(m, Math.max(0, s.text.length - 1)); s.count = ""; s.keys = []; return result(s)
      }
      const a = Math.min(s.anchor, s.cursor), b = nextG(s.text, Math.max(s.anchor, s.cursor))
      if (key === "d" || key === "x" || key === "Delete") { snapshot(s); removeRange(s, a, b, false); s.mode = "normal"; s.cursor = clampNormal(s.text, a); s.keys = []; s.count = ""; return result(s) }
      if (key === "y") { s.register = { text: s.text.slice(a, b), lines: false }; s.mode = "normal"; s.cursor = a; s.keys = []; s.count = ""; return result(s) }
      if (key === "c" || key === "s") { snapshot(s); removeRange(s, a, b, false); return changeInsert(s, a, null) }
      if (key === "v") { s.mode = "normal"; s.keys = []; s.count = ""; return result(s) }
      s.keys = []; s.count = ""; return result(s)
    }

    // operators waiting for a motion
    if (s.pending === "d" || s.pending === "c" || s.pending === "y") {
      const op = s.pending
      if (key === op) { // dd, cc, yy
        const r = lineRange(s.text, s.cursor, count)
        if (op === "y") { s.register = { text: s.text.slice(r.start, r.end) + "\n", lines: true }; done(s, false); return result(s) }
        snapshot(s)
        if (op === "d") {
          s.register = { text: s.text.slice(r.start, r.end) + "\n", lines: true }
          s.text = s.text.slice(0, r.a) + s.text.slice(r.b)
          s.cursor = clampNormal(s.text, Math.min(r.a === r.start ? r.a : r.a + 1, s.text.length))
          s.cursor = lineStartOf(s.text, s.cursor)
          done(s, true); return result(s)
        }
        s.register = { text: s.text.slice(r.start, r.end) + "\n", lines: true }
        s.text = s.text.slice(0, r.start) + s.text.slice(r.end)
        return changeInsert(s, r.start, s.keys.slice())
      }
      let target
      let inclusive = key === "e" || key === "$" || key === "End"
      if (op === "c" && key === "w" && kind(s.text[s.cursor]) > 0) { // cw changes to the end of the word
        target = s.cursor
        for (let n = 0; n < count; n++) target = n === 0 && kind(s.text[target + 1]) !== kind(s.text[target]) ? target : wordEnd(s.text, target)
        inclusive = true
      } else {
        target = motion(s, key, count)
        if (key === "$" || key === "End") target = lineEndOf(s.text, s.cursor) - 1
        if (key === "w" && target !== null) { const end = lineEndOf(s.text, s.cursor); if (target > end) target = end }
      }
      if (target === null || target === undefined) { done(s, false); return result(s) }
      // up/down and G work on whole lines (dj, dk, dG, yj)
      if (["j", "k", "G", "ArrowDown", "ArrowUp"].includes(key)) return operate(s, op, Math.min(s.cursor, target), Math.max(s.cursor, target), true)
      let a = Math.min(s.cursor, target), b = Math.max(s.cursor, target)
      if (inclusive) b = nextG(s.text, b)
      return operate(s, op, a, b, false)
    }

    const m = motion(s, key, count)
    if (m !== null) {
      if (key === "j" || key === "k" || key === "ArrowDown" || key === "ArrowUp") { if (s.want === undefined) s.want = s.cursor - lineStartOf(s.text, s.cursor) } else s.want = undefined
      s.cursor = clampNormal(s.text, m)
      done(s, false); return result(s)
    }
    s.want = undefined

    switch (key) {
      case "d": case "c": case "y": s.pending = key; return result(s)
      case "x": case "Delete": {
        if (lineEndOf(s.text, s.cursor) === s.cursor) { done(s, false); return result(s) }
        snapshot(s)
        let b = s.cursor
        const end = lineEndOf(s.text, s.cursor)
        for (let n = 0; n < count && b < end; n++) b = nextG(s.text, b)
        removeRange(s, s.cursor, b, false)
        s.cursor = clampNormal(s.text, s.cursor)
        done(s, true); return result(s)
      }
      case "D": {
        snapshot(s)
        removeRange(s, s.cursor, lineEndOf(s.text, s.cursor), false)
        s.cursor = clampNormal(s.text, s.cursor)
        done(s, true); return result(s)
      }
      case "p": case "P": {
        const reg = s.register
        if (!reg.text) { done(s, false); return result(s) }
        snapshot(s)
        let at
        if (reg.lines) {
          const body = reg.text.endsWith("\n") ? reg.text.slice(0, -1) : reg.text
          if (key === "p") {
            const end = lineEndOf(s.text, s.cursor)
            s.text = s.text.slice(0, end) + "\n" + body + s.text.slice(end)
            at = end + 1
          } else {
            const start = lineStartOf(s.text, s.cursor)
            s.text = s.text.slice(0, start) + body + "\n" + s.text.slice(start)
            at = start
          }
          s.cursor = at
        } else {
          const piece = reg.text.repeat(count)
          at = key === "p" && s.text.length && s.text[s.cursor] !== "\n" ? nextG(s.text, s.cursor) : s.cursor
          s.text = s.text.slice(0, at) + piece + s.text.slice(at)
          s.cursor = clampNormal(s.text, at + piece.length - 1)
        }
        done(s, true); return result(s)
      }
      case "u": {
        for (let n = 0; n < count && s.undo.length; n++) { const prev = s.undo.pop(); s.redo.push({ text: s.text, cursor: s.cursor }); s.text = prev.text; s.cursor = prev.cursor }
        s.cursor = clampNormal(s.text, s.cursor)
        done(s, false); return result(s)
      }
      case "C-r": {
        for (let n = 0; n < count && s.redo.length; n++) { const next = s.redo.pop(); s.undo.push({ text: s.text, cursor: s.cursor }); s.text = next.text; s.cursor = next.cursor }
        s.cursor = clampNormal(s.text, s.cursor)
        done(s, false); return result(s)
      }
      case "i": { const k = s.keys.slice(); s.count = ""; enterInsert(s, s.cursor); s.insertKeys = k; s.keys = []; return result(s) }
      case "a": { const k = s.keys.slice(); s.count = ""; enterInsert(s, lineEndOf(s.text, s.cursor) === s.cursor ? s.cursor : nextG(s.text, s.cursor)); s.insertKeys = k; s.keys = []; return result(s) }
      case "A": { const k = s.keys.slice(); s.count = ""; enterInsert(s, lineEndOf(s.text, s.cursor)); s.insertKeys = k; s.keys = []; return result(s) }
      case "I": {
        const k = s.keys.slice(); s.count = ""
        let i = lineStartOf(s.text, s.cursor); const end = lineEndOf(s.text, s.cursor)
        while (i < end && SPACE.test(s.text[i])) i++
        enterInsert(s, i); s.insertKeys = k; s.keys = []; return result(s)
      }
      case "o": case "O": {
        const k = s.keys.slice(); s.count = ""
        const before = { text: s.text, cursor: s.cursor }
        let at
        if (key === "o") { const end = lineEndOf(s.text, s.cursor); s.text = s.text.slice(0, end) + "\n" + s.text.slice(end); at = end + 1 }
        else { const start = lineStartOf(s.text, s.cursor); s.text = s.text.slice(0, start) + "\n" + s.text.slice(start); at = start }
        enterInsert(s, at, before); s.insertKeys = k; s.keys = []
        return result(s)
      }
      case "v": s.mode = "visual"; s.anchor = s.cursor; s.keys = []; s.count = ""; return result(s)
      case ".": {
        const last = s.lastChange
        s.keys = []; s.count = ""
        if (!last) return result(s)
        replay(s, last, count > 1 && !last.insert ? count : 1)
        return result(s)
      }
      default:
        done(s, false); return result(s)
    }
  }

  function operate(s, op, a, b, lines) {
    if (lines) {
      const start = lineStartOf(s.text, a)
      let end = lineEndOf(s.text, b)
      const text = s.text.slice(start, end) + "\n"
      if (op === "y") { s.register = { text, lines: true }; s.cursor = start; done(s, false); return result(s) }
      snapshot(s)
      let ra = start, rb = end < s.text.length ? end + 1 : end
      if (rb === s.text.length && ra > 0 && end === s.text.length) ra--
      s.register = { text, lines: true }
      s.text = s.text.slice(0, ra) + s.text.slice(rb)
      s.cursor = lineStartOf(s.text, Math.min(ra, s.text.length))
      if (op === "c") return changeInsert(s, s.cursor, s.keys.slice())
      done(s, true); return result(s)
    }
    if (op === "y") { s.register = { text: s.text.slice(a, b), lines: false }; s.cursor = a; done(s, false); return result(s) }
    snapshot(s)
    removeRange(s, a, b, false)
    if (op === "c") return changeInsert(s, a, s.keys.slice())
    s.cursor = clampNormal(s.text, a)
    done(s, true); return result(s)
  }

  /** `.`: run the last change again (with the same typed text for i/a/o/c). */
  function replay(s, last, times) {
    s.replaying = true
    try {
      for (let t = 0; t < times; t++) {
        for (const k of last.keys) handle(s, { key: k === "C-r" ? "r" : k, ctrl: k === "C-r" })
        if (s.mode === "insert") {
          const text = last.insert || ""
          s.text = s.text.slice(0, s.cursor) + text + s.text.slice(s.cursor)
          s.cursor += text.length
          leaveInsert(s)
        }
      }
    } finally { s.replaying = false; s.keys = []; s.count = ""; s.pending = "" }
  }

  /** Feed a string of keys (tests and simple macros): "dw", "3x", "ihello<Esc>". */
  function feed(s, keys, buf) {
    let r = { text: buf ? buf.text : s.text, cursor: buf ? buf.cursor : s.cursor, mode: s.mode }
    const parts = String(keys).match(/<[^>]+>|[\s\S]/gu) || []
    let text = r.text, cursor = r.cursor
    for (const part of parts) {
      const ev = part === "<Esc>" ? { key: "Escape" } : part === "<CR>" ? { key: "Enter" } : part === "<C-r>" ? { key: "r", ctrl: true } : { key: part }
      const out = handle(s, ev, { text, cursor })
      if (out.handled) { text = out.text; cursor = out.cursor; if (out.send) r.send = true }
      else if (s.mode === "insert" && part.length === 1 || s.mode === "insert" && !part.startsWith("<")) { text = text.slice(0, cursor) + part + text.slice(cursor); cursor += part.length; s.text = text; s.cursor = cursor }
    }
    return { ...r, text, cursor, mode: s.mode }
  }

  const BADGE = { insert: "INSERT", normal: "NORMAL", visual: "VISUAL" }
  return { create, handle, feed, BADGE, _internal: { wordForward, wordBack, wordEnd, nextG, prevG, clampNormal } }
})
