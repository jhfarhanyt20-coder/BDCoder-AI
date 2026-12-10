"use strict"
/** Blueprint tools: plan_enter and plan_exit (hard plan mode of a chat). */

/* plan_enter switches the chat into Blueprint mode: the engine then refuses
   every tool that changes something (core/perm/blueprint.js). plan_exit shows
   the finished plan on a one-click card; "Approve & run" turns plan mode off
   and the agent carries out the plan, "Keep planning" keeps it on. */
const APPROVE_PICK = "Approve & run"
const KEEP_PICK = "Keep planning"
const MAX_PLAN = 20000

function rootChat(c) {
  if (!c.engine || typeof c.engine.setPlanMode !== "function") throw new Error("Plan mode is not available in this context.")
  if (c.session && c.session.parentId) throw new Error("A helper cannot switch plan mode; report back to the main chat instead.")
  return c.session
}

const planEnter = {
  name: "plan_enter",
  description:
    "Switch this chat into Blueprint (plan mode) before a large or risky change: from now on only reading, searching, web reads, todowrite, question, playbooks, memory and read-only helpers work; every write, edit, command or app action is refused. " +
    "Use it when the user asks for a plan first, or when a task is big or unclear enough that a wrong start would waste work. Then investigate and call plan_exit with the plan.",
  parameters: {
    type: "object",
    properties: {
      reason: { type: "string", description: "One short sentence for the user: why plan first" },
    },
  },
  perm: (a) => ({ tool: "plan_enter", subject: String((a && a.reason) || "") }),
  paths: () => [],
  run(a, c) {
    const s = rootChat(c)
    if (s.planMode === true) return "Blueprint (plan mode) is already on. Read and plan, then call plan_exit with the plan."
    c.engine.setPlanMode(s.id, true, { by: "agent", reason: String((a && a.reason) || "").slice(0, 200) })
    return "Blueprint (plan mode) is on. Only read-only tools work now. Investigate, then call plan_exit with the complete plan in markdown."
  },
}

const planExit = {
  name: "plan_exit",
  description:
    "Show your finished plan to the user and ask to leave Blueprint (plan mode). The user sees the plan on a card with \"Approve & run\" and \"Keep planning\". " +
    "The plan is markdown: the goal, the files to change and how, the steps in order, and how you will verify the result. Call it once per plan version. " +
    "After \"Approve & run\" plan mode is off: carry out the plan. After \"Keep planning\" or a closed card plan mode stays on: ask what to change or improve the plan, then call plan_exit again.",
  parameters: {
    type: "object",
    properties: {
      plan: { type: "string", description: "The complete plan in markdown" },
      title: { type: "string", description: "Short name of the plan (under 60 characters)" },
    },
    required: ["plan"],
  },
  perm: (a) => ({ tool: "plan_exit", subject: String((a && a.title) || "") }),
  paths: () => [],
  async run(a, c) {
    const s = rootChat(c)
    if (typeof c.engine.askQuestions !== "function") throw new Error("Plan approval is not available in this context.")
    const plan = String((a && a.plan) || "").trim()
    if (!plan) throw new Error("plan is required: the complete plan in markdown.")
    const title = String((a && a.title) || "").replace(/\s+/g, " ").trim().slice(0, 80) || "Plan"
    s.lastPlan = { title, plan: plan.slice(0, MAX_PLAN), at: Date.now() }
    const answers = await c.engine.askQuestions({
      session: s,
      signal: c.signal,
      emit: c.emit,
      questions: [{
        header: "Plan ready",
        quick: true,
        question: `${title}: approve this plan and let the agent carry it out?`,
        detail: plan.slice(0, MAX_PLAN),
        options: [
          { label: APPROVE_PICK, description: "Leave plan mode and do the work" },
          { label: KEEP_PICK, description: "Stay in plan mode and refine the plan" },
        ],
      }],
    })
    if (c.stats) c.stats.plan = { title }
    if (!answers) return "The user closed the plan card. Blueprint (plan mode) stays on: ask what to change, then call plan_exit again."
    const pick = Array.isArray(answers[0]) ? String(answers[0][0] || "") : ""
    if (pick === APPROVE_PICK) {
      c.engine.setPlanMode(s.id, false, { by: "approve" })
      if (c.stats) c.stats.plan.approved = true
      return "The user approved the plan. Blueprint (plan mode) is off. Carry out the plan now, step by step, and verify the result."
    }
    if (pick === KEEP_PICK) return "The user chose \"Keep planning\". Blueprint (plan mode) stays on: ask the user what to change (question), improve the plan, then call plan_exit again."
    return `The user answered "${pick}". Blueprint (plan mode) stays on: take that into account, improve the plan and call plan_exit again.`
  },
}

module.exports = { planEnter, planExit, APPROVE_PICK, KEEP_PICK }
