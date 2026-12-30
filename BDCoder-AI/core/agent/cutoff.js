"use strict"
/**
 * Free and routed providers often drop a reply in the middle: the connection
 * just closes, or the output limit is reached. That used to count as "finished",
 * so the chat stood still in mid-sentence. The loop now asks for the rest and
 * joins it to what is already on the screen.
 */
const MAX_PARTS = 4
const JOIN_HOLD = 80 // characters of the next part looked at for an overlap
const NOTE = "(The connection dropped and your reply was cut off exactly there. Go on from the very next character, in the middle of the word if needed. Do not repeat anything, do not start again and do not mention this. If the reply was already complete, call the next tool or answer with just a full stop.)"

const openFence = (t) => (t.match(/^\s*```/gm) || []).length % 2 === 1

/** Certainly not an end: a joined Bangla letter is open, or a bracket/comma just came. */
function brokenOff(text) {
  const t = String(text || "").trimEnd()
  return /\u09CD$/.test(t) || (/[,([{]$/.test(t) && !/[:;]-?[([{]$/.test(t))
}

/** No closing sign at all: enough only when the provider never said "finished" either. */
function looksOpen(text) {
  const t = String(text || "").trimEnd()
  if (!t) return false
  if (brokenOff(t) || openFence(t)) return true
  return /[\p{L}\p{M}\p{N},\-–—=+/\\]$/u.test(t) && !/https?:\/\/\S+$/.test(t)
}

/** Must the rest of this reply be fetched? `reason`: length, cut (closed without an ending) or stop. */
function isCut(text, reason) {
  if (!String(text || "").trim()) return false
  if (reason === "length" || reason === "max_tokens") return true
  if (reason === "cut") return looksOpen(text)
  return reason === "stop" && brokenOff(text)
}

/** `next` without the words it repeats from the end of `before`. */
function joinRest(before, next) {
  const s = String(next || "").replace(/^\s*(?:\.{3}|…)\s*/, "")
  const max = Math.min(before.length, s.length)
  for (let k = max; k >= 8; k--) if (before.endsWith(s.slice(0, k))) return s.slice(k)
  return s
}

module.exports = { isCut, looksOpen, brokenOff, joinRest, NOTE, MAX_PARTS, JOIN_HOLD }
