"use strict"
/**
 * Several chats work at the same time; only one is open. This file shows, on the
 * other chats' rows, what the user would otherwise miss:
 *   "Needs you"  the chat waits for a permission or an answer (it stood still
 *                before with no sign at all)
 *   a dot        the chat finished since it was last open
 * and sends the usual quiet notification once, which opens that chat.
 */
;(() => {
  if (typeof vibe === "undefined" || typeof vibe.onEvent !== "function") return
  if (window.vcPane) return // the list belongs to the left half
  const waiting = new Map() // chat id -> what it asks
  const finished = new Set()
  const told = new Set()
  const active = () => (typeof state !== "undefined" ? state.activeSessionID : null)
  const rows = () => document.querySelectorAll("#workspace-list li[data-id], #session-list li[data-id], #pinned-list li[data-id]")
  const titleOf = (id) => { for (const li of rows()) if (li.dataset.id === id) return (li.querySelector(".left") || li).textContent.trim(); return "Another chat" }
  const set = (el, cls, on) => { if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on) }

  function paint() {
    const open = active()
    const right = window.vcSplit?.paneId() || null // the split view's second chat is open too
    finished.delete(open)
    finished.delete(right)
    for (const li of rows()) {
      const id = li.dataset.id, asks = waiting.has(id) && id !== open && id !== right
      set(li, "in-split", !!right && id === right)
      set(li, "needs-you", asks)
      set(li, "just-done", !asks && finished.has(id))
      const when = li.querySelector(".when")
      if (!when) continue
      if (asks && when.dataset.was === undefined) { when.dataset.was = when.textContent; when.textContent = "Needs you"; when.title = waiting.get(id) }
      else if (!asks && when.dataset.was !== undefined) { when.textContent = when.dataset.was; delete when.dataset.was; when.title = "" }
    }
  }
  function tell(key, id, title, text) {
    if (told.has(key) || id === active() || id === window.vcSplit?.paneId()) return
    told.add(key)
    if (typeof notifyAgent === "function") notifyAgent(title, text, "question", id)
  }

  let queued = false
  async function refresh() {
    if (queued) return
    queued = true
    await new Promise((r) => setTimeout(r, 120)) // several events at once: one read
    queued = false
    const listOf = (r) => (r && r.ok !== false ? (Array.isArray(r.data) ? r.data : (r.data && r.data.data) || []) : [])
    let perms = [], forms = []
    try { [perms, forms] = (await Promise.all([vibe.listPermissionRequests(), vibe.listForms({})])).map(listOf) } catch { return }
    waiting.clear()
    for (const p of perms) if (p && p.id && p.sessionID) { waiting.set(p.sessionID, "Waits for your permission"); tell("p" + p.id, p.sessionID, `${titleOf(p.sessionID)}: approval needed`, String((Array.isArray(p.resources) ? p.resources.join(", ") : p.resource) || p.action || "").slice(0, 160)) }
    for (const f of forms) if (f && f.id && f.sessionID) { waiting.set(f.sessionID, "Has a question for you"); const q = f.questions && f.questions[0]; tell("f" + f.id, f.sessionID, `${titleOf(f.sessionID)}: a question`, String((q && (q.question || q.text)) || "The agent needs your answer to continue.").slice(0, 160)) }
    paint()
  }

  vibe.onEvent((event) => {
    const type = (event && event.type) || "", id = event && event.data && event.data.sessionID
    if (type === "session.permissions" || /^form\./.test(type)) refresh()
    else if (type === "session.execution.started") { finished.delete(id); refresh() }
    else if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) { if (id && id !== active() && id !== window.vcSplit?.paneId()) finished.add(id); refresh() }
  })
  // the lists are redrawn often, and another chat may be opened
  const again = new MutationObserver(() => requestAnimationFrame(paint))
  for (const el of [document.getElementById("app-sidebar")]) if (el) again.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] })
  window.vcChatMarks = { refresh, paint, waiting, finished }
  refresh()
})()
