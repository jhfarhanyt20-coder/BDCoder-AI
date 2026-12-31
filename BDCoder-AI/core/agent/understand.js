"use strict"
/**
 * Understand first, then build.
 *
 * Seen in real chats: the user wanted an .exe and got a .dll; "I never said
 * that" came after hours of work. Voice-typed wishes are long, mixed and full of
 * wrong words, and the agent took the first reading without telling anybody.
 *
 *  - A big or unclear wish gets an agent-only note: say in one line what you
 *    understood before the first change, and ask when two readings would lead to
 *    different results.
 *  - "You understood me wrong" gets a stronger one: stop building on the old
 *    reading.
 *  - When the first file changes and not one word was said, the tool result
 *    reminds the agent to say it now. The work is never blocked.
 *
 * Off with BDCODER_UNDERSTAND_GUARD=off.
 */
const { envGet } = require("../env")
const { editedPaths, needsCheck } = require("./verify-guard")

const LONG_WISH = 110
const EDIT = /^(?:write|edit|multiedit|apply_patch|notebook_edit)$/

function guardOn(env = process.env) {
  return !["off", "0", "false", "no"].includes(String(envGet("UNDERSTAND_GUARD", env) || "").trim().toLowerCase())
}

// "I did not say that", "you did not get it", "I asked for X, why did you give Y"
const WRONG = new RegExp([
  "(?:এটা|এইটা|ওটা|তা|এমন|এরকম)\\s*(?:তো\\s*)?(?:বলি|চাই|বলছি|চাইছি)\\s*(?:নাই|নি|না)(?![\\u0980-\\u09FF])",
  "(?:বুঝো|বোঝো|বুঝ|বোঝ|বুঝতে পার|বুঝছ)(?:ছো|েছো|ো)?\\s*(?:নি|নাই)(?![\\u0980-\\u09FF])",
  "ভুল\\s*(?:বুঝ|বোঝ|বুজ)",
  "(?:চাইছি|চেয়েছি|চেয়েছি|বলছি|বলেছি|বলছিলাম)[\\s\\S]{0,80}(?:দিছো|দিয়েছো|দিয়েছো|দিলে|করছো|করেছো|বানাইছো|বানিয়েছো)\\s*(?:কেন|কিল্লাই)",
  "\\b(?:eta|ota|ata)\\s+(?:to\\s+)?(?:boli|chai|cai)\\s*(?:nai|ni|na)\\b",
  "\\b(?:vul|bhul)\\s*(?:bujh|buj)",
  "\\b(?:bujho|bujo|bujhso|bujso)\\s*(?:nai|ni|na)\\b",
  "\\b(?:that'?s not what i|i (?:did not|didn'?t|never) (?:say|ask|mean|want)|you (?:misunderstood|got (?:it|me) wrong)|not what i (?:asked|meant|wanted))\\b",
].join("|"), "i")

const WISH = /(?:বানা|করো|কর(?:ে)?\s*দা|দাও|দেও|দিও|লাগবে|চাই|যোগ|বদলা|ঠিক কর|করবা|করবে|বসা)|\b(?:banao|banay|koro|kore dao|dao|deo|lagbe|chai|cai|make|build|create|add|change|implement|write|fix|convert|redesign|develop)\b/i

function kindOf(text) {
  const t = String(text || "").replace(/\[Attached file:[\s\S]*$/, "").replace(/```[\s\S]*?(?:```|$)/g, " ").trim()
  if (!t || t.startsWith("#")) return null
  if (t.length <= 600 && WRONG.test(t)) return "wrong"
  return t.length >= LONG_WISH && WISH.test(t) ? "wish" : null
}

const ASK = "ask first: one short question with the readings as options (the question tool when you have it, else as your whole reply)"

function noteFor(kind) {
  if (kind === "wrong") {
    return [
      "# You understood something wrong",
      "The user says your reading was wrong. Do not go on with it and do not defend it.",
      "Read the user's last messages again, in their own words. Then say in one short line, in their language, what they really want and what you will do differently.",
      `If two readings are still possible, ${ASK}. What you built on the wrong reading: say what happens to it.`,
    ].join("\n")
  }
  if (kind === "wish") {
    return [
      "# Understand first",
      "If this message only asks something, just answer it. If it asks for work:",
      "- Before the first change say in one or two short lines, in the user's language, what you understood: what they get in the end (exactly the kind they named: exe, dll, page, script ...), where, and what must stay as it is. Then start at once; do not wait for a yes.",
      `- Only when two readings would give clearly different results and neither the messages nor the project settle it, ${ASK}. Never ask about things you can look up or that have an obvious default.`,
      "- The text may be typed by voice: a word that makes no sense is probably a similar-sounding one. Go by the meaning.",
      "- At the end go through the wishes in the message one by one: each is done, or say that it is not.",
    ].join("\n")
  }
  return null
}

const ownText = (message) => ((message && message.role === "user" && !message.summary && message.parts) || [])
  .filter((p) => p && p.type === "text" && !p.agentOnly && !p.subagentFollowup).map((p) => p.text || "").join("\n")

function createWatch({ enabled = guardOn() } = {}) {
  let open = false // a note was given and nothing was said yet
  return {
    /** Adds the note to the newest user message when it needs one. Returns true when it did. */
    onPrompt(message) {
      if (!enabled) return false
      const kind = kindOf(ownText(message))
      if (!kind || message.parts.some((p) => p && p.understand)) return false
      message.parts.push({ type: "text", text: noteFor(kind), agentOnly: true, understand: kind })
      open = true
      return true
    },
    /** The model said something in this step. */
    said(text) { if (String(text || "").trim().length >= 12) open = false },
    /** Text for the result of the first change made without a word, or "". */
    note(name, args, isError) {
      if (!open || isError || !EDIT.test(String(name || "")) || !editedPaths(name, args).some(needsCheck)) return ""
      open = false
      return "\n(Reminder: you started to change files without telling the user what you understood. Say it now in one short line in their language, together with your next tool call, so they can correct you early. Do not mention this reminder.)"
    },
  }
}

module.exports = { createWatch, kindOf, noteFor, guardOn, LONG_WISH }
