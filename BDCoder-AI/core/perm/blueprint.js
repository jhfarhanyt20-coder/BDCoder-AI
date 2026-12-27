"use strict"
/**
 * Blueprint: the hard plan mode of a chat.
 *
 * While a chat is in Blueprint mode the agent may only look: read files,
 * search, fetch web pages, read the browser, keep its task list, ask the user,
 * load playbooks, save memory and start read-only helpers. Every tool that
 * changes something (write, edit, shell, browser actions, computer actions,
 * connectors that post...) is refused by the engine before any permission
 * prompt, so no access mode or saved approval can let it through.
 *
 * The agent leaves Blueprint mode only through plan_exit: the user sees the
 * plan and picks "Approve & run" (or turns the chip off themselves).
 */

/** Tools that only read, by name. Everything else is refused in Blueprint mode. */
const READ_TOOLS = new Set([
  "read", "list", "grep", "glob", "diagnostics",
  "webfetch", "websearch", "notebook_read", "lsp", "tool_search",
  "todowrite", "question", "skill", "playbook", "memory",
  "subagentResult", "subagentStatus", "subagentStop",
  "shellList", "shellOutput",
  "plan_enter", "plan_exit",
  "bdcoder_help", "vibecoder_help", "design_guide", "show_visual", "diagnose_guide", "usage_watch",
  "crewChanges",
  "browser.current", "browser.tabs.list", "browser.snapshot", "browser.screenshot", "browser.wait",
  "computer_screenshot", "computer_windows", "computer_zoom", "computer_wait", "computer_done",
])

/** Helper kinds (the subagent tool's `type`) that never change anything. */
const READ_ONLY_TYPES = new Set(["read", "web"])

/** Does this agent definition only read? (its tool list, or deny rules for edit, write and shell) */
function agentIsReadOnly(def) {
  if (!def || typeof def !== "object") return false
  if (Array.isArray(def.tools) && def.tools.length) return def.tools.every((t) => READ_TOOLS.has(String(t)))
  const rules = Array.isArray(def.permissions) ? def.permissions : Array.isArray(def.rules) ? def.rules : []
  // Two shapes: agent files ({action: tool, resource, effect}) and engine rules ({tool, pattern, action}).
  const denies = (tool) => rules.some((r) => {
    if (!r) return false
    const everything = (v) => /^\*\*?$/.test(String(v ?? ""))
    if (r.effect !== undefined) return r.action === tool && r.effect === "deny" && everything(r.resource)
    return r.tool === tool && r.action === "deny" && everything(r.pattern)
  })
  return denies("edit") && denies("write") && denies("bash")
}

/**
 * Why `tool` may not run in Blueprint mode, or "" when it may.
 * `getAgent(id)` resolves a helper's definition for the subagent tool.
 */
function refusal(toolName, args = {}, { getAgent } = {}) {
  const name = String(toolName || "")
  if (READ_TOOLS.has(name)) return ""
  if (name === "subagent") {
    const a = args && typeof args === "object" ? args : {}
    if (a.agent) {
      let def = null
      try { def = typeof getAgent === "function" ? getAgent(String(a.agent)) : null } catch {}
      if (agentIsReadOnly(def)) return ""
    } else if (READ_ONLY_TYPES.has(String(a.type || ""))) return ""
    return "Blueprint (plan mode) is on: only read-only helpers may start now (for example agent: \"explore\"). Finish the plan and call plan_exit; the user approves it before anything changes."
  }
  return `Blueprint (plan mode) is on: "${name}" can change things, so it is not run. Nothing was changed. Keep reading and planning, then call plan_exit with the full plan; the user approves it before any change is made.`
}

/** The system note the agent sees while Blueprint mode is on. */
const SYSTEM_NOTE = [
  "# Blueprint (plan mode) is ON",
  "This chat is in plan mode. You may only read and research: read, list, grep, glob, diagnostics, webfetch, browser reads, todowrite, question, playbooks, memory, and read-only helpers (agent: \"explore\").",
  "Every tool that writes, edits, runs commands or acts on an app is refused until the user approves your plan.",
  "Work like this: understand the request, inspect the relevant code, ask the user (question) when a real decision is theirs, then call plan_exit once with the complete plan in markdown: goal, the files to change and how, the order of steps, and how you will verify it.",
  "If the user picks \"Keep planning\", ask or adjust and call plan_exit again with the improved plan. After \"Approve & run\" plan mode is off: carry out the plan.",
].join("\n")

module.exports = { READ_TOOLS, agentIsReadOnly, refusal, SYSTEM_NOTE }
