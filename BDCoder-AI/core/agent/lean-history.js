"use strict"
/**
 * Every step sends the whole chat again. Measured in real chats: 100,000 to
 * 370,000 tokens per step, most of it old command output and files that nobody
 * needs any more. That is slow, eats free limits and confuses weaker models.
 *
 * Only the request is shortened, never the saved chat: long tool results (and
 * the app's own notes) that are far back keep their start and end. The newest
 * ones, the user's words, the answers and the calls stay complete. (Calls are
 * left alone on purpose: a model that sees shortened file contents in its own
 * calls starts to write files like that.)
 *
 * The border moves in big steps, because each move changes the start of the
 * request and so breaks the provider's prompt cache once.
 */
const { estimateTokens } = require("../util")

const KEEP_TOKENS = 24000
const STEP_TOKENS = 24000
const MIN_CHARS = 1200
const HEAD = 400
const TAIL = 300
// Instructions and answers the agent works by: always whole.
const WHOLE = /^(?:skill|playbook|recipe|design_guide|diagnose_guide|bdcoder_help|question|todowrite|memory|tool_search|plan_enter|plan_exit|subagent\w*|task|crew\w*)$/i

const isNote = (p) => p.type === "text" && p.agentOnly && /^\[(?:Background shell|Live terminal)/.test(String(p.text || ""))
const bodyOf = (p) => String((p.type === "tool_result" ? p.output : p.text) || "")

function shorten(body, name) {
  const again = name === "read" ? "read the file again if you need it" : "run it again or read its log if you need all of it"
  return `${body.slice(0, HEAD)}\n[… ${body.length - HEAD - TAIL} characters of this older output are left out here; ${again} …]\n${body.slice(-TAIL)}`
}

/** The messages to send. Returns the same array when nothing is far enough back. */
function leanHistory(messages, { limit = 0 } = {}) {
  if (!Array.isArray(messages)) return messages
  const share = Number(limit) > 0 ? Math.floor(Number(limit) * 0.25) : Infinity
  const keep = Math.min(KEEP_TOKENS, share)
  const step = Math.min(STEP_TOKENS, share)
  const found = []
  let total = 0
  messages.forEach((m, i) => {
    if (!m || m.role !== "user" || m.summary || !Array.isArray(m.parts)) return
    m.parts.forEach((p, j) => {
      if (!p || !(p.type === "tool_result" ? !WHOLE.test(String(p.name || "")) : isNote(p))) return
      const body = bodyOf(p)
      total += estimateTokens(body)
      if (body.length >= MIN_CHARS) found.push({ i, j, end: total })
    })
  })
  const cut = Math.floor((total - keep) / step) * step
  if (cut <= 0) return messages
  const out = messages.slice()
  for (const f of found) {
    if (f.end > cut) break
    if (out[f.i] === messages[f.i]) out[f.i] = { ...messages[f.i], parts: messages[f.i].parts.slice() }
    const p = messages[f.i].parts[f.j]
    out[f.i].parts[f.j] = p.type === "tool_result" ? { ...p, output: shorten(bodyOf(p), p.name) } : { ...p, text: shorten(bodyOf(p)) }
  }
  return out
}

module.exports = { leanHistory, KEEP_TOKENS, STEP_TOKENS, MIN_CHARS }
