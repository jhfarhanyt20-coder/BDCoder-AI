"use strict"
// The agent does what it announces, says a word during long work, does not
// repeat itself, waits quietly for its own command, and keeps the user's goal
// when a long chat is shortened. Cases taken from real chats.
require("./isolate-home.cjs")
process.env.BDCODER_VERIFY_GUARD = "off"
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const sg = require("../core/agent/speech-guard")
const rg = require("../core/agent/repeat-guard")
const compaction = require("../core/agent/compaction")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

for (const t of ["PDB নেমে গেছে (8.5 MB)। এখন ফাংশনের নাম বের করছি।", "এটা অন্য প্রজেক্ট।\n\nএখন আমি দেখব কোথায় driver বসবে, তারপর করব।", "I found the file. Now let me check the build:", "Akhon ami file ta dekhchi"]) assert.ok(sg.promises(t), t)
for (const t of ["বললে করে দিচ্ছি।", "সব কাজ শেষ, ১১৯টা পরীক্ষা পাস।", "এখন কোনটা করব?", "আপনি চাইলে এখন বসিয়ে দিচ্ছি।", "Let me know if you need more.", "I'll report when the build is done.", "Hi! What can I do for you?", "এখন থেকে বাংলাতেই কথা বলব।", "Done. The build passed.", ""]) assert.ok(!sg.promises(t), t)
assert.ok(sg.waits("বিল্ড চলছে — শেষ হলে রেজাল্ট জানাব।"))
assert.ok(!sg.waits("অ্যাপ চলছে, সব কাজ শেষ।"))

let clock = 0
const w = sg.createSpeechWatch({ enabled: true, now: () => clock })
for (let i = 1; i < sg.SILENT_STEPS; i++) assert.equal(w.afterStep(""), null)
assert.match(w.afterStep(""), /one short line/)
assert.equal(w.afterStep(""), null)
clock += sg.SILENT_MS
assert.equal(w.afterStep(""), null)
assert.match(w.afterStep(""), /one short line/)
clock += sg.SILENT_MS
assert.equal(w.afterStep("found it"), null)
assert.equal(sg.createSpeechWatch({ enabled: false }).beforeDone("Now let me check it"), null)

const a = "আপনার বর্তমান প্রজেক্টে যে args সেট করা হয়, সেখানে driver ইন্টিগ্রেট করতে হবে।", b = "এখন আমি দেখব কোথায় graphics driver ইন্টিগ্রেট করতে হবে।"
const loop = "আমি দেখেছি।\n\n" + (a + " " + b + "\n\n").repeat(4) + a.slice(0, 40)
const cut = rg.sentenceLoop(loop)
assert.ok(cut > 0)
assert.equal(loop.slice(0, cut), "আমি দেখেছি।\n\n" + a + " " + b)
assert.equal(rg.sentenceLoop("```\n" + "the same long line of a log file here\n".repeat(20) + "```\nDone."), -1)
assert.equal(rg.sentenceLoop(Array.from({ length: 12 }, (_, i) => "This is long sentence number " + "abcdefghijkl"[i] + " of the answer.").join(" ")), -1)
assert.equal(rg.sentenceLoop(("| a table row with the same text | yes |\n").repeat(9)), -1)
console.log("PASS promises, silence, waiting and repeated sentences are recognised")

async function run(script, { shells = [], todos = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-speech-"))
  const session = { id: "speech", dir, messages: [{ role: "user", parts: [{ type: "text", text: "go" }] }], todos, turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  const engine = { runs: new Map([[session.id, ctl]]), store, listShells: () => shells }
  const original = llm.stream
  let requests = 0, done
  llm.stream = async function* (_p, request) { yield* script(requests++, request); yield { type: "finish", reason: "stop" } }
  try {
    await runLoop({ session, store, profile: { id: "t", model: "t" }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 30, engine, emit(e) { if (e.type === "done") done = e.reason } })
  } finally { llm.stream = original; fs.rmSync(dir, { recursive: true, force: true }) }
  return { session, requests, done, all: JSON.stringify(session.messages) }
}
const say = (delta) => ({ type: "text", delta })
const look = (n) => ({ type: "tool_call", id: "c" + n, name: "glob", args: { pattern: "*." + n } })

;(async () => {
  let r = await run(function* (n) { if (n === 0) yield say("এখন ফাইলটা দেখছি।"); else if (n === 1) yield look(1); else yield say("সব ঠিক আছে।") })
  assert.equal(r.requests, 3)
  assert.match(r.all, /You stopped before doing it/)
  r = await run(function* () { yield say("এখন ফাইলটা দেখছি।") })
  assert.equal(r.requests, 2, "asked once only")

  const todos = [{ content: "Build", status: "in_progress" }]
  const waiting = function* (n) { if (n === 0) yield { type: "tool_call", id: "t", name: "todowrite", args: { todos } }; else yield say("বিল্ড চলছে, শেষ হলে জানাব।") }
  r = await run(waiting, { shells: [{ id: "sh_1", status: "running", backgrounded: true }], todos })
  assert.equal(r.requests, 2, "its own build runs: no reminder")
  r = await run(waiting, { todos })
  assert.equal(r.requests, 3, "nothing runs: reminded of the open list")

  r = await run(function* (n) { if (n === 0) yield say(loop); else yield say("ড্রাইভার Engine.cpp ফাইলে বসবে।") })
  assert.equal(r.requests, 2)
  assert.equal(r.session.messages.at(-1).parts[0].text, "ড্রাইভার Engine.cpp ফাইলে বসবে।")
  r = await run(function* () { yield say(loop) })
  assert.equal(r.done, "loop")
  assert.equal(r.session.messages.at(-1).parts[0].text, "আমি দেখেছি।\n\n" + a + " " + b)

  r = await run(function* (n) { if (n < 12) yield look(n); else yield say("শেষ।") })
  assert.equal((r.all.match(/no word from you for a while/g) || []).length, 1)
  console.log("PASS the loop acts on them, once each")

  // shortening a long chat: the app's own notes never become the user's goal
  const text = (role, t, extra) => ({ role, parts: [{ type: "text", text: t, ...extra }] })
  const messages = [
    text("user", "FIRST GOAL: make the player boot"), text("assistant", "working ".repeat(300)),
    { role: "assistant", parts: [{ type: "tool_call", id: "x", name: "bash", args: {} }] },
    { role: "user", parts: [{ type: "tool_result", id: "x", name: "bash", output: "[Old tool output cleared to save context]", isError: true }] },
    text("user", "LAST WISH: keep houdini"), text("assistant", "more ".repeat(300)),
    text("user", "# Task list still open\nYou are about to finish", { agentOnly: true }), text("assistant", "ok ".repeat(300)),
    text("user", "now"), text("assistant", "fine"),
  ]
  const original = llm.stream
  const sizes = []
  const s1 = { id: "c1", dir: os.tmpdir(), messages: structuredClone(messages), usage: {}, todos: [] }
  try {
    llm.stream = async function* () { throw new Error("down") }
    let out = await compaction.compact({ session: s1, profile: { id: "t", model: "t", contextLimit: 60000, maxOutput: 1000 }, reason: "manual" })
    assert.equal(out.summarized, true)
    const goal = (s) => /## Objective\s+([\s\S]*?)\n## /.exec(s.compactedSummary)[1]
    assert.match(goal(s1), /LAST WISH/)
    assert.match(s1.compactedSummary, /FIRST GOAL/)
    assert.doesNotMatch(s1.compactedSummary, /Task list still open|Old tool output cleared/)

    // a second checkpoint without a new wish keeps the first one's goal
    s1.messages = [s1.messages[0], text("assistant", "step ".repeat(300)), text("user", "[Background shell result: sh_1]", { agentOnly: true }), text("assistant", "step ".repeat(300))]
    out = await compaction.compact({ session: s1, profile: { id: "t", model: "t", contextLimit: 60000, maxOutput: 1000 }, reason: "manual" })
    assert.match(goal(s1), /LAST WISH/)

    // too slow with the whole chat: asked again with a shorter one
    llm.stream = async function* (_p, request) {
      const size = JSON.stringify(request.messages).length
      sizes.push(size)
      if (sizes.length === 1) { await new Promise((_, no) => request.signal.addEventListener("abort", () => no(request.signal.reason))) }
      yield say("## Objective\n- keep houdini\n\n## Work State\n### Active\n- booting\n\n## Next Move\n1. test")
      yield { type: "finish", reason: "stop" }
    }
    const long = { id: "c2", dir: os.tmpdir(), usage: {}, todos: [], messages: [] }
    for (let i = 0; i < 80; i++) long.messages.push(text("user", "wish " + i), text("assistant", ("word" + i + " ").repeat(700)))
    out = await compaction.compact({ session: long, profile: { id: "t", model: "t", contextLimit: 400000, maxOutput: 1000 }, reason: "manual", summaryTimeoutMs: 300 })
    assert.equal(long.messages[0].summarySource, "llm")
    assert.equal(sizes.length, 2)
    assert.ok(sizes[1] < sizes[0] / 2, sizes.join())
  } finally { llm.stream = original }
  console.log("PASS a shortened chat keeps the user's goal")
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
