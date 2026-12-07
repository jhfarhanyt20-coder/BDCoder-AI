"use strict"
/**
 * Repeat guard: some models fall into a loop and write the same few words
 * again and again ("Writing. Now. Go. Emit. OK." thousands of times) until the
 * output budget runs out. That text is useless, fills the chat, and — when it is
 * saved — is sent back to the model on every later step, which makes the next
 * reply loop too.
 *
 * `loopStart(text)` finds where such a loop tail begins (or -1). A window of
 * WINDOW words that uses at most MAX_DISTINCT different words is a loop; normal
 * prose, lists and code never get that repetitive over that many words.
 */
const WINDOW = 120
const MAX_DISTINCT = 8
const STEP = 40

function words(text) {
  const out = []
  const re = /\S+/g
  let m
  while ((m = re.exec(text))) out.push({ w: m[0].toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""), at: m.index })
  return out.filter((x) => x.w)
}

const repetitive = (list) => list.length >= WINDOW && new Set(list.map((x) => x.w)).size <= MAX_DISTINCT

/** Index in `text` where a looping tail starts, or -1 when the end is not a loop. */
function loopStart(text) {
  const s = String(text || "")
  if (s.length < 400) return -1
  const ws = words(s)
  if (ws.length < WINDOW || !repetitive(ws.slice(-WINDOW))) return -1
  // walk back while the window stays repetitive: that is where the loop began
  let start = ws.length - WINDOW
  while (start - STEP >= 0 && repetitive(ws.slice(start - STEP, start - STEP + WINDOW))) start -= STEP
  return ws[start].at
}

/** Index where the FIRST word loop in the text starts, or -1. */
function firstLoop(text) {
  const s = String(text || "")
  if (s.length < 400) return -1
  const ws = words(s)
  for (let i = 0; i + WINDOW <= ws.length; i += STEP) if (repetitive(ws.slice(i, i + WINDOW))) return ws[i].at
  return -1
}

/** The text cut where it first fell into a word loop (with a short note), or unchanged. */
function clipLoop(text, note = "\n\n[The model repeated itself here; the rest was cut.]") {
  const at = firstLoop(text)
  if (at < 0) return text
  return String(text).slice(0, at).trimEnd() + note
}

/**
 * Live check while text streams in. Returns true once the tail has become a
 * loop; checks at most every `every` characters so it stays cheap.
 */
function createWatch({ every = 1200 } = {}) {
  let checkedAt = 0
  return (text) => {
    if (text.length - checkedAt < every) return false
    checkedAt = text.length
    return loopStart(text.slice(-20000)) >= 0
  }
}

module.exports = { loopStart, firstLoop, clipLoop, createWatch, WINDOW, MAX_DISTINCT }
