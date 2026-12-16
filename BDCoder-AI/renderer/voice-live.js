/*
 * Live voice text: the words show in the message box while you speak.
 *
 * Speech-to-text APIs (whisper style, ElevenLabs) take a whole file and answer
 * once. So while recording, the audio so far is sent again every ~1.5 s and
 * the answer replaces the "live" part of the box; every ~12 s that part is
 * fixed (a segment) and a new one starts, so each request stays short.
 *
 * This file is the pure part: which text sits where in the box. The region is
 * the span the voice owns, starting where the cursor was. If you type inside
 * it while speaking, the voice stops rewriting the box and the final text is
 * added at the end instead, so nothing you typed is ever overwritten.
 */
;(function (root) {
  function createRegion(box) {
    const value0 = String(box.value || "")
    const at = Math.max(0, Math.min(value0.length, box.selectionStart == null ? value0.length : box.selectionStart))
    const before = value0.slice(0, at)
    const lead = before && !/\s$/.test(before) ? " " : ""
    const segs = []          // [{ text, done }]
    let shown = ""           // what the region holds in the box now
    let detached = false

    const joined = () => segs.map((s) => s.text).filter(Boolean).join(" ")
    const text = () => { const j = joined(); return j ? lead + j : "" }

    function render() {
      if (detached) return false
      const value = String(box.value || "")
      if (value.slice(at, at + shown.length) !== shown) { detached = true; return false }
      const next = text()
      box.value = value.slice(0, at) + next + value.slice(at + shown.length)
      shown = next
      const caret = at + next.length
      try { box.setSelectionRange(caret, caret) } catch {}
      return true
    }

    return {
      /** a new segment starts; returns its index */
      begin() { segs.push({ text: "", done: false }); return segs.length - 1 },
      /** a partial answer for segment i (ignored once the segment is final) */
      partial(i, t) { const s = segs[i]; if (!s || s.done) return false; s.text = String(t || "").trim(); return render() },
      /** the final answer for segment i */
      final(i, t) { const s = segs[i]; if (!s) return false; s.text = String(t || "").trim(); s.done = true; return render() },
      /** all segments final: the text still to add when the box was edited meanwhile */
      leftover() { return detached ? text() : "" },
      isDetached: () => detached,
      text,
    }
  }
  const api = { createRegion, LIVE_MS: 1500, SEGMENT_MS: 12000 }
  if (typeof module !== "undefined" && module.exports) module.exports = api
  else root.VoiceLive = api
})(typeof window !== "undefined" ? window : globalThis)
