"use strict"
/**
 * Three habits of weaker models, seen in real chats:
 *
 *  - promise: "Now I am looking at the file." - and the reply ends without any
 *    tool call. Nothing happens and the user waits. The model is asked once per
 *    run to do it now (or to say that it is finished).
 *  - silence: 69 steps in 23 minutes without one word to the user. After many
 *    silent steps, or some minutes, it is reminded to say one short line.
 *  - waiting: "The build runs, I will tell you when it is done." is a good
 *    ending while its background command really runs: no reminder needed, the
 *    result wakes the agent by itself.
 *
 * All notes are agent-only. Off with BDCODER_SPEECH_GUARD=off.
 */
const { envGet } = require("../env")

const SILENT_STEPS = 10
const SILENT_MS = 4 * 60 * 1000

function guardOn(env = process.env) {
  return !["off", "0", "false", "no"].includes(String(envGet("SPEECH_GUARD", env) || "").trim().toLowerCase())
}

/** The last sentence outside code blocks, without markdown signs. */
function lastSentence(text) {
  const plain = String(text || "").replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/[*_`#>]/g, "").trim()
  const all = plain.split(/(?:[.!?।:…]+(?=\s|$)|\n)+/).map((s) => s.trim()).filter(Boolean)
  return { last: all.at(-1) || "", asks: /[?？]\s*$/.test(plain) }
}

// Bangla and Latin-letter Bangla: "I am looking / will look / am building ... now"
const BANGLA_NOW = /(?:দেখছি|করছি|চালাচ্ছি|খুঁজছি|বানাচ্ছি|লিখছি|নিচ্ছি|দিচ্ছি|বসাচ্ছি|পড়ছি|পড়ছি)\s*$/
const BANGLA_NEXT = /(?:এখন|এবার|প্রথমে|এরপর|তারপর)[\s\S]*(?:দেখব|দেখবো|করব|করবো|চালাব|চালাবো|খুঁজব|বানাব|লিখব|পড়ব|দেখি|করি|চালাই)\s*$/
const BANGLISH = /\b(?:ekhon|akhon|akon|ebar|prothome)\b.*\b(?:dekhchi|dekhtesi|korchi|kortesi|dekhbo|korbo|chalacchi|banacchi|khujchi)\s*$/i
const ENGLISH = /^(?:(?:ok(?:ay)?|now|next|first|then|great|good|perfect)[,\s]+)*(?:let me|let's|i'll|i will|i'm going to|i am going to|i'm now|i am now)\b/i
// an offer, a condition, a wait or a goodbye is not a promise
const NOT_NOW = /বল|চাইলে|চান|চাও|হলে|দিলে|পেলে|জানা|যদি|লাগবে|দরকার|অপেক্ষা|আশা|ধন্যবাদ|দুঃখিত|পরে\s|কথা\s|\b(?:if|when|once|after|until|unless|wait|know|happy|glad|remember|keep in mind|here|bolle|chaile|hole|janabo)\b/i

/** Does this reply end by saying what the agent does now, and nothing else? */
function promises(text) {
  const { last, asks } = lastSentence(text)
  if (asks || !last || last.length > 400 || NOT_NOW.test(last)) return false
  return BANGLA_NOW.test(last) || BANGLA_NEXT.test(last) || BANGLISH.test(last) || ENGLISH.test(last)
}

/** "It is still running, I will report when it is done." */
function waits(text) {
  const plain = String(text || "").slice(-600)
  return /শেষ হলে|শেষ হওয়া|নোটিশ এলে|এখন[োও] চলছে|অপেক্ষা করছি|\b(?:still running|is running|in the background|when it (?:is done|finishes|completes)|once it|waiting for)\b/i.test(plain)
}

/**
 * The reply ends by handing over to the user: a question, a choice, a
 * permission, "test it and tell me". The agent stays stopped then; "I will
 * tell you when it is done" is not one.
 */
const ASKS_USER = /(?:^|[\s—(,:*])(?:আমাকে\s+)?(?:বলো|বলুন|বলেন|জানাও|জানান|জানাবেন|জানিও|দেখাও|দেখান|দেখাবেন|পাঠাও|পাঠান|পাঠাবেন|বেছে নাও|বেছে নিন)(?=$|[\s—।,.!*)])|(?:চাইলে|পাঠালে|দিলে|বললে|এই দুটো বললে)\s[^।\n]*(?:করব|করবো|দেব|দেবো|বানাব|বসাব|বসিয়ে|শুরু)|অনুমতি\s+(?:দাও|দিন|দিলে|নিচ্ছি|চাই|লাগবে|ছাড়া)|(?:নির্দেশের|উত্তরের|অনুমতির)\s+অপেক্ষা|\b(?:let me know|tell me|your (?:call|choice|decision|approval|permission|go-ahead)|waiting for (?:you|your)|which (?:one|option|way)\b[^.\n]*\?|(?:should|shall) i\b|do you want|would you like|bolo|bolen|janao|janan|onumoti)\b/iu
function asksUser(text) {
  const plain = String(text || "").replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/[*_`#>]/g, "").trim()
  const end = plain.split(/\n+/).map((s) => s.trim()).filter(Boolean).slice(-2).join("\n").slice(-420)
  return /[?？](?=\s|$)/.test(end) || ASKS_USER.test(end)
}

function createSpeechWatch({ enabled = guardOn(), now = Date.now } = {}) {
  let promised = false
  let asked = 0
  let silent = 0
  let since = now()
  return {
    /** Agent-only note when the reply only announces work, or null. */
    beforeDone(text) {
      if (!enabled || promised || asked >= 3 || !promises(text)) return null
      promised = true // again only after it really did something
      asked++
      return "# You stopped before doing it\nYour last message says what you are doing now, but it called no tool, so nothing happened and the user is waiting. Call the tool now and carry on until the work is done. If everything is finished already, or you need an answer from the user, say that in one short line instead."
    },
    /** Text for the last tool result after a step, or null. */
    afterStep(text) {
      promised = false
      if (String(text || "").trim()) { silent = 0; since = now(); return null }
      silent++
      if (!enabled || (silent < SILENT_STEPS && !(silent >= 3 && now() - since >= SILENT_MS))) return null
      silent = 0
      since = now()
      return "(Reminder: the user has seen no word from you for a while. Together with your next tool call write one short line in the user's language: what you found so far and what you do now. Then carry on. Do not mention this reminder.)"
    },
  }
}

module.exports = { createSpeechWatch, promises, waits, asksUser, guardOn, SILENT_STEPS, SILENT_MS }
