"use strict"
/**
 * What was already read is not forgotten.
 *
 * Seen in a real chat: make_ext4fs crashed, and the reason ("empty dirs crash
 * make_ext4fs") stood in a script the agent had read twice hours before. It
 * searched old logs instead, dropped the test and never said so. Weaker models
 * do not connect a failure with something far back in a long chat, so this does:
 *
 *  - noteFor(): a command failed. Comments in files the agent read here, and
 *    the user's own words, that name the failing program together with a reason
 *    or a rule are added to the result, with their place. Nothing is guessed:
 *    only written notes are quoted, and not again for a while. Good results and the
 *    agent's own earlier guesses are never touched.
 *  - createAttemptWatch(): a test run that broke and never ran through gave no
 *    answer. When the final reply is silent about it, the agent is asked once
 *    to finish it or to say it.
 *
 * Off with BDCODER_RECALL=off.
 */
const { envGet } = require("../env")
const { exitCode } = require("./verify-guard")

const MARK = "(Already read in this chat"
const MAX_LINES = 3
const REPEAT_AFTER = 60 // messages
const MAX_SCAN = 6_000_000 // characters of old results looked at, newest first

function recallOn(env = process.env) {
  return !["off", "0", "false", "no"].includes(String(envGet("RECALL", env) || "").trim().toLowerCase())
}

const CRASH = /\bSIG(?:SEGV|ABRT|BUS|ILL)\b|segmentation fault|access violation|core dumped|Traceback \(most recent call last\)|\bpanicked at\b|Unhandled exception/i
const shell = (name) => name === "bash" || name === "shell"

/** Did this command break? A search that found nothing did not. */
function broke(output, isError) {
  const text = String(output || "")
  if (/^(?:Not run:|Interrupted|The user denied|Permission denied:|Stopped)/.test(text) || /found nothing|no match/i.test(text.slice(-300))) return false
  const code = exitCode(text)
  return !!isError || (code != null && code !== 0) || CRASH.test(text)
}

// Programs everybody runs: their name says nothing about this failure.
const COMMON = new Set("python python3 py node npm npx pnpm yarn bun git gh cmd powershell pwsh bash sh cd ls dir echo cat type copy move del rm cp mv mkdir set-location write-output write-host get-content get-childitem select-string select-object where-object foreach-object start-sleep start-process stop-process test-path copy-item remove-item move-item new-item set-content out-file explorer taskkill findstr grep sed awk head tail timeout sleep curl test tests main index app run build start setup install script temp tmp output".split(" "))
const FILE = /([A-Za-z_][\w+-]{2,}(?:\.[\w+-]+)*)\.(?:exe|py|js|cjs|mjs|ts|ps1|bat|cmd|sh|jar)\b/g

/** The command without inline code and long texts: names in there were not run. */
const bare = (command) => String(command || "")
  .replace(/@(["'])\r?\n[\s\S]*?\n\1@/g, " ")
  .replace(/<<-?\s*["']?(\w+)["']?[\s\S]*?\n\1/g, " ")
  .replace(/\s-(?:c|e|m)\s+(?:"(?:[^"\\`]|[\\`][\s\S])*"|'[^']*')/g, " ")

/** Names of the programs and scripts a failure is about. */
function namesIn(command, output) {
  const out = new Set()
  const add = (name) => { const n = String(name).toLowerCase(); if (n.length >= 4 && !COMMON.has(n)) out.add(n) }
  // the end of the output is where it broke, the start where the program was named
  const text = String(output || "")
  const run = bare(command)
  if (/^\s*(?:cd [^;&]*[;&]+\s*)?(?:git|gh)\s/i.test(run)) return []
  for (const m of run.matchAll(FILE)) add(m[1])
  const printed = new Set([...(text.slice(0, 1500) + "\n" + text.slice(-1500)).matchAll(FILE)].map((m) => m[1]))
  if (printed.size <= 3) printed.forEach(add) // more is a file list, not the program that broke
  for (const part of run.split(/&&|\|\||[;\n|]/)) {
    const m = part.trim().match(/^(?:&\s*)?["']?(?:[^\s"']*[\\/])?([A-Za-z][\w+-]*)(?:\.exe)?["']?(?:\s|$)/)
    // a plain word may be prose or a variable; make_ext4fs or adb-sync is a name
    if (m && /[_\d-]/.test(m[1])) add(m[1])
  }
  return [...out].slice(0, 12)
}

const REASON = "\\b(?:crash\\w*|segfault\\w*|hangs?|fails?|breaks?|bug|workaround|must(?: not)?|needs?|requires?|only works?|does(?:n'?t| not)|can(?:not|'t)|chokes?|rejects?|refuses?)\\b|ক্র্যাশ|হ্যাং|না হলে|নাহলে|লাগবে|যাবে না|কাজ করে না"
const COMMENT = /^\s*(?:\d+[\t |:]+)?\s*(?:#(?!include|define|if|endif|else|pragma|!)|\/\/|\/\*|\*\s|--\s|;|REM\b|::|<!--)\s*(.+)$/i
const DOC = /\.(?:md|markdown|txt|rst|adoc)$/i
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const tidy = (s) => s.replace(/\s+/g, " ").replace(/^[\s\-=*#/]+|[\s\-=*#/]+$/g, "").trim()

/** Written notes about these names in the chat so far, newest first. */
function find(messages, names, { skip = "" } = {}) {
  if (!names.length) return []
  const name = `(?<![\\w-])(?:${names.map(escape).join("|")})(?:\\.\\w+)?(?![\\w-])`
  const named = new RegExp(name, "i")
  // the reason must stand next to the name, not somewhere in the same long line
  const about = new RegExp(`${name}[^.;]{0,40}?(?:${REASON})|(?:${REASON})[^.;]{0,40}?${name}`, "i")
  const paths = new Map()
  for (const m of messages) for (const p of (m && m.parts) || []) if (p && p.type === "tool_call") paths.set(p.id, p)
  const seen = new Set(), found = []
  // said a short while ago: once is enough. Far back it is forgotten again.
  const told = messages.slice(-REPEAT_AFTER).flatMap((m) => ((m && m.parts) || []).filter((p) => p && typeof p.output === "string" && p.output.includes(MARK)).map((p) => p.output.slice(p.output.lastIndexOf(MARK)))).join("\n")
  let left = MAX_SCAN
  for (let i = messages.length - 1; i >= 0 && left > 0 && found.length < MAX_LINES; i--) {
    const message = messages[i]
    if (!message || message.role !== "user" || message.summary) continue
    for (const p of message.parts || []) {
      if (!p) continue
      const words = p.type === "text" && !p.agentOnly && !p.subagentFollowup && !/^\[Background shell/.test(p.text || "")
      const call = p.type === "tool_result" && !p.isError ? paths.get(p.id) : null
      if (!words && !(call && (p.name === "read" || p.name === "grep" || shell(p.name)))) continue
      const text = String((words ? p.text : p.output) || "")
      left -= text.length
      if (!named.test(text)) continue
      const file = call && call.args ? String(call.args.path || call.args.file_path || "") : ""
      const lines = (words ? text.replace(/\[Attached file:[\s\S]*$/, "") : text).split(/\r?\n/)
      for (const raw of lines) {
        if (found.length >= MAX_LINES) break
        if (raw.length > 600 || !about.test(raw)) continue
        const m = raw.match(COMMENT)
        const body = words || (DOC.test(file) && p.name === "read") ? raw.replace(/^\s*\d+\t/, "") : m && m[1]
        const line = body ? tidy(body).slice(0, 260) : ""
        // a bare name with a rule word is not a note yet; an error text is not one either
        if (line.split(" ").length < 4 || seen.has(line) || told.includes(line) || skip.includes(line)) continue
        seen.add(line)
        const number = (raw.match(/^\s*(\d+)[\t |:]/) || [])[1]
        found.push({ line, where: words ? "the user said" : file ? file + (number ? `:${number}` : "") : "an earlier command's output" })
      }
    }
  }
  return found
}

/** Text for the result of a command that broke, or "". */
function noteFor({ name, args, output, isError, messages, enabled = recallOn() }) {
  if (!enabled || !shell(String(name || "")) || !broke(output, isError)) return ""
  const command = String((args && args.command) || "")
  const found = find(messages || [], namesIn(command, output), { skip: `${command}\n${output}` })
  if (!found.length) return ""
  return `\n${MARK}, may be the reason:\n${found.map((f) => `- ${f.where}: "${f.line}"`).join("\n")}\nCheck whether it applies here before you look elsewhere. Do not mention this note.)`
}

const TRIAL = /\b(?:tests?|testing|experiments?|verif\w+|tr(?:y|ial)|compar\w+|reproduc\w+|bisect\w*|bench\w*|boot)\b/i
const RUNS = /\b(?:python3?|py|node|npm|npx|pytest|cargo|go|dotnet|java|make|cmake)\b\s+\S|\.(?:exe|ps1|bat|cmd|sh)\b/i
const SAID = /(?:হয়নি|হয় ?নি|হয় ?নাই|পারিনি|পারি ?নাই|ব্যর্থ|ফেল|ক্র্যাশ|এরর|বাকি|আটকে|সমস্যা)|\b(?:fail\w*|crash\w*|error|broke|could ?n[o']t|did ?n[o']t|not (?:run|finish\w*|work\w*|tested)|unfinished|still open|hoyni|hoy ?nai|parini|baki)\b/i

/** What a command runs: its scripts, without the folder. */
const keysOf = (command) => [...String(command || "").matchAll(FILE)].map((m) => m[0].toLowerCase())

function createAttemptWatch({ enabled = recallOn() } = {}) {
  const open = new Map() // script -> what the attempt was for
  let noted = false
  return {
    note(name, args, isError, output) {
      if (!enabled || !shell(String(name || "")) || (args && args.background)) return
      const command = String((args && args.command) || ""), keys = keysOf(command)
      if (!RUNS.test(command) || !keys.length) return
      if (!broke(output, isError)) { for (const k of keys) open.delete(k); return }
      const what = String((args && args.description) || "")
      if (CRASH.test(String(output || "")) && TRIAL.test(`${what} ${command}`)) open.set(keys[keys.length - 1], what || command.slice(0, 120))
    },
    beforeDone(text) {
      if (!enabled || noted || !open.size || SAID.test(String(text || "").normalize("NFC"))) return null
      noted = true
      const list = [...open.values()].slice(-3).map((w) => `"${w.slice(0, 120)}"`).join(", ")
      return [
        "# A test broke and gave no answer",
        `This was started in this run, crashed, and never ran through: ${list}. Your answer does not say so.`,
        "If the task still needs its result, find out why it broke and run it again.",
        "If not, add one short line in the user's language: what was not tested, and why it does not matter or what stays open. Do not repeat the rest.",
      ].join("\n")
    },
  }
}

module.exports = { noteFor, find, namesIn, broke, createAttemptWatch, recallOn, MARK }
