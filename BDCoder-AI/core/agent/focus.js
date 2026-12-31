"use strict"
/**
 * A very long chat in a model with a very big window: the model gets a summary
 * of the older part plus the newest steps, while the saved chat (what the user
 * sees, searches and rewinds) stays complete. This is not the checkpoint of
 * compaction.js, which replaces old messages when they really cannot fit.
 *
 * session.focus = { from, mark, head }: head is sent in place of
 * session.messages[0..from). `mark` is a fingerprint of the last message that is
 * covered: after a rewind, a checkpoint or any other change of the old part it no
 * longer fits, and the whole chat is sent again.
 */
const crypto = require("crypto")
const compaction = require("./compaction")
const { leanHistory } = require("./lean-history")

const RETRY_STEPS = 25

const markOf = (message) => crypto.createHash("sha1").update(JSON.stringify(message || null)).digest("hex")

function current(session) {
  const f = session && session.focus
  if (!f || !Array.isArray(f.head) || !f.head.length || !(f.from > 0) || !Array.isArray(session.messages) || f.from > session.messages.length) return null
  return markOf(session.messages[f.from - 1]) === f.mark ? f : null
}

/** The messages the model works with. The saved list itself when no summary is in use. */
function view(session) {
  const f = current(session)
  return f ? [...f.head, ...session.messages.slice(f.from)] : session.messages
}

/** Does the model get so much that it should be shortened, although it would still fit? */
function wanted({ session, system, toolSpecs, profile, config }) {
  if (!config || config.auto === false || !(Number(config.softLimit) > 0 || Number(config.percent) > 0)) return false
  const messages = leanHistory(view(session), { limit: profile.contextLimit })
  return compaction.needsCompaction({ system, messages, toolSpecs, lastInput: session.usage && session.usage.lastInput, profile, config })
}

/**
 * Write the summary. Works on a copy; the session gets only the finished result.
 * A poor result (no model summary, nothing saved) changes nothing: there is
 * still room, so the run simply goes on. Returns true when it is in use.
 */
async function shorten({ session, ...options }) {
  const now = view(session)
  const old = current(session)
  const copy = { ...session, messages: now.slice(), usage: { ...(session.usage || {}) }, compactions: 0 }
  const result = await compaction.compact({ ...options, session: copy, reason: "focus", archive: null })
  if (!result.committed || result.summarySource === "fallback" || !(result.after < result.before * 0.7)) return false
  const from = session.messages.length - result.keptNewest
  if (from <= (old ? old.from : 0)) return false
  session.focus = { from, mark: markOf(session.messages[from - 1]), head: copy.messages.slice(0, copy.messages.length - result.keptNewest) }
  if (session.usage) session.usage.lastInput = 0
  return true
}

module.exports = { view, wanted, shorten, RETRY_STEPS }
