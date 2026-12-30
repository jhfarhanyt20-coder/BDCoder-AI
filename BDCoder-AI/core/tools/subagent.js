"use strict"
/** Crew helper tools: subagentResult, subagentStatus, subagentStop. */

// Subagent tools: the parent agent spawns a background subagent and later
// fetches its output. They delegate to the engine's SubAgentManager, so the
// engine must be passed on the tool context (ctx.engine).
const subagentResult = {
  name: "subagentResult",
  description:
    "Fetch a subagent's persisted final output by ID. Foreground calls already return it inline and background calls attach it automatically; use this for explicit recovery, not polling.",
  parameters: {
    type: "object",
    properties: {
      subagentId: { type: "string", description: "The session ID returned by the subagent tool" },
    },
    required: ["subagentId"],
  },
  perm: () => ({ tool: "subagent", subject: "result" }),
  paths: () => [],
  async run(a, c) {
    const engine = c.engine
    if (!engine || typeof engine.subagentResult !== "function") {
      return "Subagents are not available in this context (no engine on the tool context)."
    }
    const r = engine.subagentResult(a.subagentId)
    if (!r) return `No subagent found with id: ${a.subagentId}. Use the id returned by the subagent tool.`
    if (r.status === "running") return `Subagent "${r.id}" is still running. Do not poll; its completion event and clickable row will deliver the result automatically.`
    if (r.status === "error") return `Subagent "${r.id}" failed: ${r.error || "unknown error"}`
    // The agent has read it now: it is not attached again later (that started a
    // second run that repeated the same answer).
    try {
      const child = r.childSessionId && typeof engine.getSession === "function" ? engine.getSession(r.childSessionId) : null
      if (child && !child.subagentResultDeliveredAt) { child.subagentResultDeliveredAt = Date.now(); engine.store.save(child) }
    } catch {}
    return r.result || "(no text produced)"
  },
}

const subagentStatus = {
  name: "subagentStatus",
  description: "Check the status of a spawned subagent (running | done | error) without fetching its full output. Check once when you need to know; do not poll - its result arrives automatically when it finishes.",
  parameters: {
    type: "object",
    properties: {
      subagentId: { type: "string", description: "The session ID returned by the subagent tool" },
    },
    required: ["subagentId"],
  },
  perm: () => ({ tool: "subagent", subject: "status" }),
  paths: () => [],
  async run(a, c) {
    const engine = c.engine
    if (!engine || typeof engine.subagentStatus !== "function") {
      return "Subagents are not available in this context (no engine on the tool context)."
    }
    const r = engine.subagentStatus(a.subagentId)
    if (!r) return `No subagent found with id: ${a.subagentId}. Use the id returned by the subagent tool.`
    const next = r.status === "running"
      ? " Do not poll; its result is delivered automatically when it finishes."
      : r.status === "done" ? " Its output arrives automatically; call subagentResult only if it is missing." : ""
    return `Subagent "${r.id}": ${r.status}${r.error ? " — " + r.error : ""}.${next}`
  },
}

const subagentStop = {
  name: "subagentStop",
  description: "Abort a running subagent so it stops early. Use when the subagent is no longer needed.",
  parameters: {
    type: "object",
    properties: {
      subagentId: { type: "string", description: "The session ID returned by the subagent tool" },
    },
    required: ["subagentId"],
  },
  perm: () => ({ tool: "subagent", subject: "stop" }),
  paths: () => [],
  async run(a, c) {
    const engine = c.engine
    if (!engine || typeof engine.stopSubagent !== "function") {
      throw new Error("Subagents are not available in this context (no engine on the tool context).")
    }
    const ok = engine.stopSubagent(a.subagentId)
    if (!ok) throw new Error(`No running subagent found with id: ${a.subagentId}.${/^sh_/.test(String(a.subagentId)) ? " That is a shell: use shellStop." : ""}`)
    return `Stopped subagent "${a.subagentId}".`
  },
}

module.exports = { subagentResult, subagentStatus, subagentStop }
