"use strict"
/**
 * Keep the task list alive.
 *
 * The prompt asks for a todowrite list on bigger jobs. Strong models keep it
 * up to date by themselves; weaker ones forget to start it, ignore a new
 * request that arrives mid-run, or finish with items still open. This watch
 * nudges at three moments, each at most once per run:
 *
 *  - start:  after a few real work calls (edits / shell) with no list at all,
 *            a short note asks the model to write one.
 *  - prompt: a new user message arrives while a list is open, so the note asks
 *            the model to add it to the same list (whole list, not a new one).
 *  - done:   the model wants to finish while items are still pending or
 *            in_progress, so it is asked to tick what is done or say what is left.
 *            Not when its reply asks the user something: then it waits.
 *
 * All notes are agent-only. Off with BDCODER_TODO_GUARD=off (VIBE_ also works).
 */
const { envGet } = require("../env")
const { asksUser } = require("./speech-guard")

const WORK_BEFORE_LIST = 2 // even a small job gets a list (the owner's rule)
const WORK_TOOLS = new Set(["write", "edit", "multiedit", "apply_patch", "notebook_edit", "bash", "shell"])

function guardOn(env = process.env) {
  const v = String(envGet("TODO_GUARD", env) || "").trim().toLowerCase()
  return !["off", "0", "false", "no"].includes(v)
}

function openItems(session) {
  const list = Array.isArray(session?.todos) ? session.todos : []
  return list.filter((t) => t && t.content && t.status !== "completed")
}

function listText(items) {
  return items.slice(0, 12).map((t) => `- [${t.status === "in_progress" ? "in progress" : "pending"}] ${String(t.content).slice(0, 120)}`).join("\n")
}

function createTodoWatch({ enabled = guardOn() } = {}) {
  let work = 0
  let wrote = false
  const sent = { start: false, prompt: false, done: false }

  return {
    /** Record one finished tool call of this run. */
    note(name, isError) {
      const n = String(name || "").toLowerCase()
      if (n === "todowrite" || n === "todo_write") { if (!isError) wrote = true; return }
      if (WORK_TOOLS.has(n)) work++
    },
    /** Text to add to this step's last tool result, or null. */
    afterStep(session) {
      if (!enabled || sent.start || wrote || work < WORK_BEFORE_LIST) return null
      if (openItems(session).length) return null
      sent.start = true
      return "(Reminder: this is a multi-step job. Write a task list with todowrite now: the steps in order, the current one in_progress. Keep it updated as you go. Do not mention this reminder.)"
    },
    /** Agent-only text for a user message that arrived mid-run, or null. */
    onNewPrompt(session) {
      if (!enabled || sent.prompt) return null
      const open = openItems(session)
      if (!open.length) return null
      sent.prompt = true
      return `# Task list\nThe user sent a new message while your task list is still open:\n${listText(open)}\nIf the message adds work, add it to this same list with todowrite (send the whole list, finished items stay completed). If it changes the plan, rewrite the list. Then carry on.`
    },
    /** Agent-only note before the model ends the run, or null. */
    beforeDone(session, text = "") {
      if (!enabled || sent.done) return null
      // It asked the user something and stopped: open items wait for that answer.
      if (asksUser(text)) return null
      // A plain question in a chat with an old list is not this run's work.
      if (!wrote && !work) return null
      const open = openItems(session)
      if (!open.length) return null
      sent.done = true
      return `# Task list still open\nYou are about to finish, but these items are not marked completed:\n${listText(open)}\nIf they are done, mark them completed with todowrite (send the whole list). If something is left that you can do without the user, do it now: a list of what is left is no ending. Only what needs the user may stay open; say plainly what you need from them.`
    },
  }
}

module.exports = { createTodoWatch, openItems, guardOn, WORK_BEFORE_LIST }
