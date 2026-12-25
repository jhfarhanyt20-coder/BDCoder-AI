"use strict"
// Three fixes: a long chat opens with only its last turns ("Show earlier"
// brings more), each chat keeps its own unsent draft, and voice text shows in
// the box while you speak.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const root = path.join(__dirname, "..")
const read = (p) => fs.readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n")
let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }

// 1. Long chats: only the last turns are sent and drawn.
{
  const { tailMessages } = require("../electron/messages.cjs")
  const all = []
  for (let t = 0; t < 50; t++) {
    all.push({ id: `msg-${t * 3}`, type: "user" })
    all.push({ id: `msg-${t * 3 + 1}`, type: "assistant" }, { id: `sh-${t}`, type: "shell" })
  }
  const page = tailMessages(all, 10)
  assert.equal(page.hasMore, true)
  assert.equal(page.data.length, 30, "10 turns with their rows")
  assert.equal(page.data[0].id, "msg-120", "cut at a user turn; ids unchanged")
  assert.equal(page.turns, 50)
  const everything = tailMessages(all, 999)
  assert.equal(everything.hasMore, false)
  assert.equal(everything.data.length, all.length)
  assert.deepEqual(tailMessages([], 5).data, [])
  const backend = read("electron/backend.cjs")
  assert.match(backend, /return a\.tail \? tailMessages\(all, a\.tail\) : all/, "old callers still get the whole list")
  const chat = read("renderer/app/chat.js")
  assert.match(chat, /vibe\.getMessages\(\{ sessionID, limit: 200, tail: turns \}\)/)
  assert.match(chat, /if \(page\.hasMore\) \$\("messages"\)\.prepend\(earlierHistoryButton\(sessionID, turns\)\)/)
  assert.match(chat, /historyTurns\.set\(sessionID, turns \+ HISTORY_MORE_TURNS\)/)
  assert.match(chat, /const at = msgs\.findIndex\(\(m\) => m\.id === known\)[\s\S]{0,200}from = Math\.max\(from, at \+ 1\)/, "editing a message still finds the right one when only the end is shown")
  ok("long chats: last 10 turns first, Show earlier adds 20, ids and edits stay right")
}

// 2. Each chat keeps its own draft.
{
  const chat = read("renderer/app/chat.js")
  const start = chat.indexOf("/* ---------- composer drafts: one per chat")
  const end = chat.indexOf('window.addEventListener("pagehide", saveComposerDraft)')
  assert.ok(start > 0 && end > start)
  const store = new Map([["vibecoder.composerDraft", JSON.stringify({ text: "old shared draft", start: 0, end: 0 })]])
  const box = { value: "", selectionStart: 0, selectionEnd: 0, style: {}, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b } }
  const send = { disabled: true }
  const ctx = vm.createContext({
    state: { activeSessionID: null, running: false },
    $: (id) => (id === "input" ? box : id === "btn-send" ? send : null),
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    JSON, Object, Date, Array,
  })
  vm.runInContext(chat.slice(start, end), ctx)
  assert.equal(box.value, "old shared draft", "the old single draft moves to the New task screen once")
  assert.equal(store.has("vibecoder.composerDraft"), false)
  const open = (id) => { vm.runInContext(`switchComposerDraft(${JSON.stringify(id)}); state.activeSessionID = ${JSON.stringify(id)}`, ctx) }
  open("A")
  assert.equal(box.value, "", "chat A has no draft")
  box.value = "half a question for A"
  vm.runInContext("saveComposerDraft()", ctx)
  open("B")
  assert.equal(box.value, "", "chat B does not show A's text")
  box.value = "note for B"
  open("A")
  assert.equal(box.value, "half a question for A", "A gets its own text back")
  open("B")
  assert.equal(box.value, "note for B")
  open(null)
  assert.equal(box.value, "old shared draft", "New task screen keeps its own text")
  vm.runInContext("forgetComposerDraft('B')", ctx)
  open("B")
  assert.equal(box.value, "", "a deleted chat's draft is gone")
  assert.match(chat, /function openSession\(id\) \{\n  if \(window\.vcSplit\?\.route\(id\)\) return[^\n]*\n  if \(state\.subagentView\) leaveSubagentView\(false\)\n  switchComposerDraft\(id\)\n  state\.activeSessionID = id/)
  assert.match(chat, /forgetComposerDraft\(null\) \/\/ the New task text is being sent/)
  const app = read("renderer/app.js")
  assert.match(app, /switchComposerDraft\(s\.id \?\? s\.sessionID\)\n  state\.activeSessionID = s\.id \?\? s\.sessionID/, "a new chat starts with an empty box")
  assert.match(app, /forgetComposerDraft\(s\.id\)/)
  ok("drafts: each chat keeps its own unsent text; New task and deleted chats handled")
}

// 3. Voice: words in the box while speaking.
{
  const VL = require("../renderer/voice-live.js")
  const box = { value: "Fix the", selectionStart: 7, selectionEnd: 7, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b } }
  const r = VL.createRegion(box)
  const s0 = r.begin()
  r.partial(s0, "login")
  assert.equal(box.value, "Fix the login")
  r.partial(s0, "login page")
  assert.equal(box.value, "Fix the login page", "a newer partial replaces the older one")
  r.final(s0, "login page button")
  assert.equal(r.partial(s0, "late partial"), false, "a late partial never undoes the final text")
  assert.equal(box.value, "Fix the login page button")
  const s1 = r.begin()
  r.partial(s1, "and the signup")
  assert.equal(box.value, "Fix the login page button and the signup", "segments join in order")
  assert.equal(box.selectionStart, box.value.length, "the cursor follows the words")

  const typed = { value: "", selectionStart: 0, selectionEnd: 0, setSelectionRange() {} }
  const r2 = VL.createRegion(typed)
  const a = r2.begin()
  r2.partial(a, "hello")
  typed.value = "hel!lo"                          // the user typed inside the voice text
  assert.equal(r2.final(a, "hello world"), false, "never overwrites what you typed")
  assert.equal(typed.value, "hel!lo")
  assert.equal(r2.leftover(), "hello world", "the final text is added at the end instead")

  const extras = read("renderer/composer-extras.js")
  assert.match(extras, /if \(live\) ticker = setInterval\(tick, VL\.LIVE_MS\)/)
  assert.match(extras, /if \(s\.rotate && !stopping\) startSegment\(\)/, "segments rotate without a gap")
  assert.match(extras, /localStorage\.getItem\(VOICE_LIVE_KEY\) !== "0"/, "live text is on by default")
  assert.match(extras, /mic\?\.addEventListener\("contextmenu", openFromRight\)/)
  assert.match(extras, /mic\?\.addEventListener\("mouseup", \(e\) => \{ if \(e\.button === 2\) openFromRight\(e\) \}\)/, "right-click opens the mic box even when only the button release arrives")
  const html = read("renderer/index.html")
  assert.match(html, /<script src="voice-live\.js"><\/script>\n\s*<script src="composer-extras\.js"><\/script>/)
  assert.match(html, /id="vp-live" type="checkbox"/, "the mic box can turn it off")
  ok("voice: live words while speaking, final text fixes it, never overwrites typing, can be turned off")
}
console.log(`open-draft-voice: ${passed} passed`)
