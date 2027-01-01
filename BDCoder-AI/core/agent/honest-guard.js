"use strict"
/**
 * Three habits found in a long real chat (2027-01-01):
 *
 *  - cause: "I found the real cause" was said for one thing after another
 *    (a capability, a property, encryption, a damaged file, three libraries).
 *    Each was a guess told as a fact. The first time a cause is named the agent
 *    is reminded what makes it a fact; when it names another one, its earlier
 *    causes are put in front of it.
 *  - same words: nearly the same sentence step after step. That is no progress:
 *    say what is new, or try something else.
 *  - foreign words: single Korean, Hindi, Arabic or Chinese words inside a
 *    Bangla or English sentence. A reminder during work; a closing answer is
 *    written again once.
 *
 * All notes are agent-only. Off with BDCODER_HONEST_GUARD=off.
 */
const { envGet } = require("../env")

const guardOn = (env = process.env) => !["off", "0", "false", "no"].includes(String(envGet("HONEST_GUARD", env) || "").trim().toLowerCase())
const nfc = (s) => String(s || "").normalize("NFC")
const prose = (text) => nfc(text).replace(/```[\s\S]*?(?:```|$)/g, "\n")

/* ---- cause ---- */
const CLAIM = new RegExp([
  "(?:মূল|আসল|প্রকৃত|নতুন)\\s+(?:কারণ|সমস্যা|বাগ)(?:টা|টি)?[^।\\n]{0,40}(?:পেয়ে|পেলাম|পাওয়া গেছে|ধরা পড়ে|ধরে ফেলে|পরিষ্কার|ছিল)",
  "(?:মূল|আসল|প্রকৃত)\\s+কারণ(?:টা|টি)?\\s*[:：—]", "কারণ(?:টা|টি)?\\s+(?:এখন\\s+)?(?:পরিষ্কার|পেয়ে গে|পেয়েছি|পেলাম)", "(?:দুটোই|এটাই|সেটাই|ওটাই)[^।\\n]{0,30}কারণ", "কারণ(?:ই)?\\s+ছিল",
  "\\b(?:found|identified|here is|this is|that is|that's) the (?:real |root |actual |true )+(?:cause|problem|issue|bug|reason)\\b", "\\b(?:root|real|actual) cause (?:is|was|found|identified|confirmed)\\b", "\\broot cause\\s*[:—]",
  "\\b(?:asol|mul) karon\\b[^.\\n]{0,40}\\b(?:peyechi|pelam|peye|dhora)",
].map(nfc).join("|"), "i")
const DOUBT = new RegExp(nfc("পেলাম না|পাইনি|পাওয়া যায়নি|খুঁজ|সম্ভব|সম্ভাব্য|সন্দেহ|হতে পারে|মনে হ|আন্দাজ|বাকি|কারণ কী|কারণ কি|কেন |জানা যায়নি") + "|\\b(?:likely|probably|possibl[ey]|might|may be|could be|suspect|guess|not (?:yet )?(?:found|known|proven)|looking for|sombhoboto|mone ho)\\b", "i")

/** The sentences that name a cause as a fact. */
function claims(text) {
  return prose(text).replace(/\*\*/g, "").split(/[।\n]+|[.!?](?=\s|$)/).map((s) => s.trim()).filter((s) => s && CLAIM.test(s) && !DOUBT.test(s))
}

/** The technical names in a sentence: what the cause is about. */
const names = (s) => new Set((nfc(s).match(/[A-Za-z_][\w.$-]{3,}/g) || []).map((w) => w.toLowerCase().replace(/\.(?:so|exe|dll|js|py)$/, "")))
function sameCause(a, b) {
  const x = names(a), y = names(b)
  if (!x.size || !y.size) return nfc(a).slice(0, 60) === nfc(b).slice(0, 60)
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / Math.min(x.size, y.size) >= 0.5
}

/** Different causes named so far, oldest first. */
function causesIn(texts) {
  const found = []
  for (const t of texts) for (const c of claims(t)) if (!found.length || (names(c).size && !found.some((f) => sameCause(f, c)))) found.push(c)
  return found
}

/* ---- foreign words ---- */
const SCRIPTS = { Hindi: /[\u0900-\u0963\u0966-\u097F]+/g, Arabic: /[\u0600-\u06FF]+/g, Korean: /[\uAC00-\uD7AF]+/g, Chinese: /[\u4E00-\u9FFF\u3040-\u30FF]+/g, Russian: /[\u0400-\u04FF]+/g }
const WANTED = /হিন্দি|আরবি|উর্দু|ফারসি|কোরিয়ান|চীনা|চাইনিজ|জাপানি|রাশিয়ান|রুশ|অনুবাদ|ভাষা|কুরআন|কোরআন|হাদিস|দোয়া|দোয়া|\b(?:hindi|arabic|urdu|persian|farsi|korean|chinese|japanese|russian|ukrainian|translat\w*|languages?|locale|i18n|quran|dua)\b/i

/** Stray words in another script, when neither the user nor a tool result brought that script in. */
function foreignWords(text, seen = "") {
  const body = prose(text).replace(/`[^`\n]*`/g, " ").replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'/g, " ")
  if (!/[A-Za-z\u0980-\u09FF]/.test(body) || WANTED.test(nfc(seen))) return []
  const out = []
  for (const re of Object.values(SCRIPTS)) {
    const hit = body.match(re)
    if (hit && !(seen.match(re) || []).length) out.push(...hit)
  }
  // many such words are a wish (a translation, a sample), not a slip
  return out.length <= 12 && out.join("").length <= Math.max(12, body.length * 0.08) ? [...new Set(out)] : []
}

/* ---- same words again ---- */
const wordSet = (s) => new Set((prose(s).toLowerCase().match(/[\p{L}\p{M}\p{N}_.-]{2,}/gu) || []))
function alike(a, b) {
  if (a.size < 6 || b.size < 6) return false
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return both / Math.max(a.size, b.size) >= 0.6
}

function createHonestWatch({ enabled = guardOn(), messages = [] } = {}) {
  const textOf = (m) => ((m && m.parts) || []).filter((p) => p && p.type === "text" && !p.agentOnly).map((p) => p.text || "").join("\n")
  // what was said since the chat's last stretch: an old, closed problem does not count
  let causes = enabled ? causesIn(messages.slice(-160).filter((m) => m.role === "assistant" && !m.summary).map(textOf)) : []
  const seen = () => messages.slice(-80).filter((m) => m.role === "user").flatMap((m) => m.parts || []).filter((p) => p && !p.agentOnly).map((p) => String(p.text || p.output || "").slice(0, 20000)).join("\n")
  let first = false, changed = 0, same = 0, foreign = 0, again = false
  let said = []
  return {
    /** Text for the last tool result after a step that said `text`, or null. */
    afterStep(text) {
      if (!enabled || !String(text || "").trim()) return null
      const notes = []
      const now = claims(text)
      // "that was the cause" without a name is about the one before it
      const fresh = now.find((c) => !causes.length || (names(c).size && !causes.some((k) => sameCause(k, c))))
      if (fresh) {
        causes.push(fresh)
        if (causes.length > 1 && changed < 3) {
          changed++
          notes.push(`(Reminder: this is cause number ${causes.length} you name as found in this chat. Before it you said:\n${causes.slice(-4, -1).map((c) => `- ${c.slice(0, 160)}`).join("\n")}\nIf it is about the same problem, the earlier ones were wrong or only a part: tell the user so in one short line. Call the new one "probably" until a check that could also have shown the opposite confirms it, for example the fault goes away when only this is changed and comes back without it.)`)
        } else if (!first) {
          first = true
          notes.push("(Reminder: you named a cause as found. It is a fact only when you saw it: the fault goes away when exactly this is changed, or a log line says it directly. Until then write \"probably\" and name the line it rests on. Do the check that could prove you wrong next.)")
        }
      }
      const set = wordSet(text)
      const near = said.slice(-6).filter((s) => alike(s, set)).length
      said.push(set)
      if (near >= 2 && same < 3) {
        same++
        said = []
        notes.push("(Reminder: you have said nearly the same thing three times, so the user sees no progress. Say only what is new. If nothing is new, the way you are trying does not work: write down what is ruled out and try a different one.)")
      }
      const words = foreign < 3 ? foreignWords(text, seen()) : []
      if (words.length) { foreign++; notes.push(`(Reminder: your last line had words in another script: ${words.slice(0, 5).join(", ")}. Write only in the user's language, names and code in English.)`) }
      return notes.length ? notes.join("\n\n") : null
    },
    /** A closing answer with stray foreign words: the note for writing it again (once per run), or null. */
    rewrite(text) {
      if (!enabled || again || String(text || "").length > 5000) return null
      const words = foreignWords(text, seen())
      if (!words.length) return null
      again = true
      return `(Your answer was not shown yet, because it has words in another script: ${words.slice(0, 8).join(", ")}. Write the same answer once more, complete, with those words in the user's language. Names and code stay as they are. Do not mention this.)`
    },
    causes: () => causes.slice(),
  }
}

module.exports = { createHonestWatch, claims, causesIn, foreignWords, sameCause, guardOn }
