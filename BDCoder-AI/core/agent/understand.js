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
 *  - "It still does not work" after a change: the assumed cause was wrong. Seen:
 *    the agent patched again at once, on the next guess. Now it is told to get
 *    evidence first, and reminded when it edits without having looked.
 *  - When the first file changes and not one word was said, the tool result
 *    reminds the agent to say it now. The work is never blocked.
 *
 * Off with BDCODER_UNDERSTAND_GUARD=off.
 */
const { envGet } = require("../env")
const { editedPaths, needsCheck } = require("./verify-guard")
const { reallyRuns } = require("./claim-guard")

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

// "it does not work", "same problem", "hoy nai"
const STILL = new RegExp([
  "হয় ?(?:না|নাই|নি)(?![\\u0980-\\u09FF])", "(?:হচ্ছে|হইতেছে|হইতাছে|চলছে|চলে|খুলছে|আসছে) ?না(?:ই)?(?![\\u0980-\\u09FF])", "কাজ (?:করে|করছে|করতেছে|করতাছে) ?না(?:ই)?(?![\\u0980-\\u09FF])", "একই (?:সমস্যা|প্রব|এরর)", "আগের মত(?:ো|ন)?ই",
  "\\b(?:same (?:prob|issue|error|thing)\\w*|hoy ?(?:na|nai|ni)|hocc?h?e ?na|kaj (?:kore|korche|kortese|korse) ?(?:na|nai)|kaj korena|cholena|chole na)\\b",
  "\\b(?:still (?:not|the same|same|broken|fails?|doesn'?t)|not working|(?:doesn'?t|does not|didn'?t|did not) work)\\b",
].map((s) => s.normalize("NFC")).join("|"), "i")

const WISH = /(?:বানা|করো|কর(?:ে)?\s*দা|দাও|দেও|দিও|লাগবে|চাই|যোগ|বদলা|ঠিক কর|করবা|করবে|বসা)|\b(?:banao|banay|koro|kore dao|dao|deo|lagbe|chai|cai|make|build|create|add|change|implement|write|fix|convert|redesign|develop)\b/i

/** worked: the agent already changed or ran something in this chat. */
function kindOf(text, { worked = false } = {}) {
  const t = String(text || "").replace(/\[Attached file:[\s\S]*$/, "").replace(/```[\s\S]*?(?:```|$)/g, " ").trim()
  if (!t || t.startsWith("#")) return null
  if (t.length <= 600 && WRONG.test(t)) return "wrong"
  if (worked && t.length <= 500 && STILL.test(t.normalize("NFC"))) return "again"
  return t.length >= LONG_WISH && WISH.test(t) ? "wish" : null
}

const ASK = "ask first: one short question with the readings as options (the question tool when you have it, else as your whole reply)"

function noteFor(kind, times = 1) {
  if (kind === "wrong") {
    return [
      "# You understood something wrong",
      "The user says your reading was wrong. Do not go on with it and do not defend it.",
      "Read the user's last messages again, in their own words. Then say in one short line, in their language, what they really want and what you will do differently.",
      `If two readings are still possible, ${ASK}. What you built on the wrong reading: say what happens to it.`,
    ].join("\n")
  }
  if (kind === "again") {
    return [
      "# It still does not work",
      `If the user reports that something you made or fixed fails${times > 1 ? ` (already report number ${times} in this chat)` : ""}, the cause you assumed was probably wrong or not the only one. Do not patch again on the next guess.`,
      "1. Recall what was already tried here and what each result rules out. Do not repeat a fix that failed.",
      "2. Get evidence before the next change: reproduce it, run the program, read its log or output. Nothing shows the cause? Add log lines at the points that tell the possible causes apart.",
      "3. Then change the one thing the evidence points at, and look at the same place again.",
      "Can only the user reproduce it (their game, device, login)? Let the program write what it does to a log file, ask them for one exact action, and read the log yourself afterwards.",
      "Say in one short line, in their language, what you check first.",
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

const EVIDENCE = /^(?:run_tests|http_request|usage_watch|shellOutput|browser[._]|computer_(?:screenshot|zoom|click)|lsp$|design_check)/i
/** Runs something, or reads a log, output or state - not merely the source. */
const looksAt = (name, args) => EVIDENCE.test(name) || ((name === "bash" || name === "shell") && (reallyRuns(args && args.command) || /\blogs?\b|\.log\b|Get-(?:Process|WinEvent|EventLog|NetTCP)/i.test(String((args && args.command) || "")))) || (name === "read" && /\.(?:log|out|err|dmp)$|log[^\\/]*\.txt$/i.test(String((args && args.path) || "")))

function createWatch({ enabled = guardOn() } = {}) {
  let open = false // a note was given and nothing was said yet
  let blind = false // reported as still broken, and nothing was looked at yet
  return {
    /** Adds the note to the newest user message when it needs one. Returns true when it did. */
    onPrompt(message, messages = []) {
      if (!enabled) return false
      const before = messages.filter((m) => m !== message)
      const worked = before.some((m) => m && m.role === "assistant" && (m.parts || []).some((p) => p && p.type === "tool_call" && (EDIT.test(p.name) || p.name === "bash")))
      const kind = kindOf(ownText(message), { worked })
      if (!kind || message.parts.some((p) => p && p.understand)) return false
      message.parts.push({ type: "text", text: noteFor(kind, 1 + before.slice(-400).filter((m) => m && (m.parts || []).some((p) => p && p.understand === "again")).length), agentOnly: true, understand: kind })
      open = kind !== "again"
      // a picture or a pasted output is evidence already
      blind = kind === "again" && !message.parts.some((p) => p && p.type === "image")
      return true
    },
    /** The model said something in this step. */
    said(text) { if (String(text || "").trim().length >= 12) open = false },
    /** Text for the result of the first change made without a word, or "". */
    note(name, args, isError) {
      if (blind && looksAt(String(name || ""), args)) blind = false
      if (blind && !isError && EDIT.test(String(name || "")) && editedPaths(name, args).some(needsCheck)) {
        blind = false
        return "\n(Reminder: the user said it still does not work, and you changed the code again without having run it or read any output. Unless this change only adds logging, check your assumed cause now: run it or read its log. Do not mention this reminder.)"
      }
      if (!open || isError || !EDIT.test(String(name || "")) || !editedPaths(name, args).some(needsCheck)) return ""
      open = false
      return "\n(Reminder: you started to change files without telling the user what you understood. Say it now in one short line in their language, together with your next tool call, so they can correct you early. Do not mention this reminder.)"
    },
  }
}

module.exports = { createWatch, kindOf, noteFor, guardOn, LONG_WISH }
