"use strict"
/**
 * CLI access modes, same as the app's composer menu:
 *   ask  - Ask before changes (default)
 *   auto - the engine's rule check runs low-risk steps without a prompt; risky ones ask
 *   full - Full Access: the CLI approves every non-critical prompt
 * Auto lives on the session in the engine (it must judge each call), so the
 * CLI writes it to the session before a run; ask/full keep working as before.
 */
const ACCESS_MODES = ["ask", "auto", "full"]
const ACCESS_LABELS = { ask: "Ask before changes", auto: "Auto", full: "Full Access" }
const ACCESS_SHORT = { ask: "Ask", auto: "Auto", full: "Full" }

function normalizeAccess(value) {
  const v = String(value || "").toLowerCase()
  return ACCESS_MODES.includes(v) ? v : "ask"
}

/** Put Auto on (or take it off) the engine session before a run. */
async function syncSessionAccess(vibe, session, mode) {
  if (!session || !session.id || !vibe?.session?.setAccess) return
  const want = normalizeAccess(mode)
  if (want === "auto") {
    if (session.autoAccess !== true) await vibe.session.setAccess(session.id, "auto")
    session.autoAccess = true
  } else if (session.autoAccess === true) {
    await vibe.session.setAccess(session.id, "ask")
    delete session.autoAccess
  }
}

module.exports = { ACCESS_MODES, ACCESS_LABELS, ACCESS_SHORT, normalizeAccess, syncSessionAccess }
