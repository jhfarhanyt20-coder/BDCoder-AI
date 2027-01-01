"use strict"
/**
 * What the model thought in one step, kept with the chat so it is still there
 * after the chat is drawn again. It lives beside the message's parts
 * (`message.thoughts`), never in them: nothing here is sent to a provider.
 */
const MAX = 20000 // characters per step; a longer thought keeps its start and its end

function shorten(text, max = MAX) {
  if (text.length <= max) return text
  return `${text.slice(0, Math.floor(max * 0.6))}\n…\n${text.slice(-Math.floor(max * 0.4))}`
}

/** Collects one step's thinking. A thought that comes after words of the answer is its own. */
function collect(now = Date.now) {
  const list = []
  let open = null
  return {
    add(delta, afterText) {
      if (!delta) return
      if (open && !!afterText !== !!open.after) open = null
      if (!open) list.push(open = { text: "", at: now(), ms: 0, ...(afterText ? { after: true } : {}) })
      open.text += delta
      open.ms = now() - open.at
    },
    /** As fields for the saved message: nothing when the model did not think. */
    fields() {
      const thoughts = list.filter((t) => t.text.trim()).map((t) => ({ ...t, text: shorten(t.text) }))
      return thoughts.length ? { thoughts } : {}
    },
  }
}

/** The saved thoughts of a message, before its words or after them. */
function of(message, after) {
  return (Array.isArray(message?.thoughts) ? message.thoughts : []).filter((t) => t && typeof t.text === "string" && t.text.trim() && !!t.after === !!after)
}

/** The message's parts with its thoughts put back where they were (for the screen only). */
function withParts(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : []
  const row = (t) => ({ type: "reasoning", text: t.text, at: Number(t.at) || 0, ms: Number(t.ms) || 0 })
  const before = of(message, false).map(row), later = of(message, true).map(row)
  if (!before.length && !later.length) return parts
  let words = -1
  parts.forEach((p, i) => { if (p && p.type === "text") words = i })
  return [...before, ...parts.slice(0, words + 1), ...later, ...parts.slice(words + 1)]
}

module.exports = { collect, withParts, shorten, MAX }
