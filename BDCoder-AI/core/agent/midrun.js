"use strict"
/**
 * A user message that arrives while the agent is working.
 *
 * It reaches the model at the next safe point (after the running tool). Strong
 * models then do both jobs by themselves; weaker ones drop the first job, or
 * read the message and say nothing about it. So every such message carries a
 * short agent-only note: what the run was doing, how to treat the new message,
 * and to go on with the first job afterwards.
 */
const MAX_TASK = 600

const plain = (m) => (m.parts || []).filter((p) => p.type === "text" && !p.agentOnly && p.text).map((p) => p.text).join("\n").replace(/\s+/g, " ").trim()
const short = (s) => (s.length > MAX_TASK ? s.slice(0, MAX_TASK) + "…" : s)

/** The requests of this run, oldest first: the one that started it and earlier mid-run ones. */
function runRequests(messages, from = 0) {
  return messages.slice(Math.max(0, from)).filter((m) => m.role === "user" && m.turn && plain(m)).map(plain)
}

/** Index of the message that started this run (the newest user prompt that was not a mid-run one). */
function runStart(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user" && messages[i].turn && !messages[i].pendingID) return i
  return 0
}

function note(messages, count = 1) {
  const earlier = runRequests(messages.slice(0, messages.length - count), runStart(messages.slice(0, messages.length - count)))
  const work = earlier.length ? `You were working on:\n${earlier.slice(-4).map((t) => `- ${short(t)}`).join("\n")}\n` : ""
  return `# New message while you are working
The user sent the message${count > 1 ? "s" : ""} above during your work. ${work}Do both; do not drop the earlier work and do not start it over:
- First say in one short line, in the user's language, that you saw it and what you will do with it.
- A question: answer it briefly now, then go on with the work.
- A correction or detail about the current work: apply it from here on.
- More work: do it after the step you are on (or first, if it is urgent or the current work depends on it).
- "Stop", "wait" or "forget that": stop that part at once.
- If a command was moved to the background so you could read this, its result comes to you by itself; do not run it again.
At the end, your answer covers the earlier request and the new one. Do not mention this note.`
}

module.exports = { note, runRequests, runStart }
