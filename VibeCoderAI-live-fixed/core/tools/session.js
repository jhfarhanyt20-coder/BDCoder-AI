"use strict"
/** The new_session tool (offer to move a separate task into its own chat). */

/* ---------- new_session (offer to move a separate task into its own chat) ---------- */
/* The user sees a card with "New session" and "Do it here". Nothing starts
   until the user picks; "New session" opens a new chat in the same folder that
   runs the brief on its own and leaves a note here when it ends. */
const NEW_SESSION_PICK = "New session"
const STAY_HERE_PICK = "Do it here"
const newSession = {
  name: "new_session",
  description:
    "Offer to move a separate task into its own new chat. The user sees a card with two buttons, \"New session\" and \"Do it here\"; nothing starts until they pick. " +
    "Use it when the user's latest message is a new task unrelated to the work in this chat (it builds on nothing done or decided here) while this chat already has a long history, or when the user asks to split work off or start it in a new session. " +
    "Do NOT use it for corrections, follow-ups, questions, the next step of the current work, or anything a few tool calls settle: those stay here. Never use it twice for the same task. " +
    "Call it first, before working on that task. The brief must stand on its own (the new chat sees nothing of this one): the folder or files, what to do, and what done looks like. " +
    "If the user picks \"Do it here\" or closes the card, do the task here. If a new session started, say in one short line that the task moved there and stop working on it here.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short name for the new chat (under 60 characters)" },
      brief: { type: "string", description: "Complete, self-contained instructions for the new chat: the files or area, the task, and what done looks like" },
      reason: { type: "string", description: "One short sentence for the user: why this fits a new session" },
    },
    required: ["title", "brief"],
  },
  perm: (a) => ({ tool: "new_session", subject: String(a && a.title || "") }),
  paths: () => [],
  async run(a, c) {
    if (!c.engine || typeof c.engine.askQuestions !== "function" || typeof c.engine.startSideSession !== "function") throw new Error("New sessions are not available in this context.")
    if (c.session && c.session.parentId) throw new Error("A helper cannot open new sessions; return the work to the main chat instead.")
    const title = String(a.title || "").replace(/\s+/g, " ").trim().slice(0, 80) || "New session"
    const brief = String(a.brief || "").trim()
    if (!brief) throw new Error("brief is required: what the new chat should do and what done looks like.")
    const reason = String(a.reason || "").replace(/\s+/g, " ").trim()
    const answers = await c.engine.askQuestions({
      session: c.session,
      signal: c.signal,
      emit: c.emit,
      questions: [{
        header: "New session?",
        quick: true,
        question: `Start "${title}" in its own new session?` + (reason ? `\n${reason}` : ""),
        options: [
          { label: NEW_SESSION_PICK, description: "Opens a new chat in this folder that works on it by itself" },
          { label: STAY_HERE_PICK, description: "Keep working on it in this chat" },
        ],
      }],
    })
    const pick = answers && Array.isArray(answers[0]) ? String(answers[0][0] || "") : ""
    if (!answers) return "The user closed the card without choosing. Do the task here in this chat."
    if (pick !== NEW_SESSION_PICK) return `The user chose "${pick || STAY_HERE_PICK}". Do the task here in this chat.`
    const started = c.engine.startSideSession({ parentId: c.session.id, title, brief })
    if (c.stats) c.stats.sideSession = started
    return `Started the new session "${started.title}" (id ${started.id}). It works on its own and leaves a note in this chat when it ends. Tell the user in one short line that the task moved there, then stop working on that task here.`
  },
}

module.exports = { newSession, NEW_SESSION_PICK, STAY_HERE_PICK }
