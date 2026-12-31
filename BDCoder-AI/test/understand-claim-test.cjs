"use strict"
// The agent says what it understood before it builds, asks when the wish has two
// meanings, and does not promise that something works when nobody has seen it work.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const u = require("../core/agent/understand")
const c = require("../core/agent/claim-guard")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

for (const t of ["ভাই আমি EXe চাইছি। তুমি DLL দিছো কেন?", "আরে ভাই আমিও এটা বলি নাই", "ধরো মিয়া তুমি বোঝো নাই।", "tumi bujonai", "eta to boli nai", "That's not what I asked for"]) assert.equal(u.kindOf(t), "wrong", t)
for (const t of ["hi", "ঠিক আছে", "দেখছি, হয় না বুঝছো? একটু log দেখো", "why is it slow?", "# Task list"]) assert.equal(u.kindOf(t), null, t)
const wish = "ভাই একটা অ্যাপ বানাও যেটাতে উপরে একটা বাটন থাকবে, বাটনে ক্লিক করলে লিস্ট আসবে, আর লিস্ট থেকে সিলেক্ট করলে ওইটা চালু হয়ে যাবে, আর সেটিং সেভ থাকবে"
assert.equal(u.kindOf(wish), "wish")

for (const t of ["এবার কাজ করবে।", "সমস্যা ঠিক হয়ে গেছে।", "Ebar kaj korbe", "It should work now", "The bug is fixed.", "ঠিক করে দিয়েছি"]) assert.ok(c.promises(t), t)
for (const t of ["এটা কাজ করবে না", "ফাইলটা দেখলাম", "eta kaj korbe na", "```\nis fixed\n```"]) assert.ok(!c.promises(t), t)
for (const t of ["exe চালিয়ে দেখিনি", "গেমে টেস্ট করিনি", "ami run korini", "I have not tested it", "It is untested"]) assert.ok(c.admits(t), t)
assert.ok(!c.admits("drag code kokhono run hoyni, ekhon thik"))
for (const x of ["npm test", "python app.py", "& \"C:\\x\\app.exe\"", ".\\app.exe", "Start-Process app.exe", "g++ -o a.exe a.cpp & a.exe"]) assert.ok(c.reallyRuns(x), x)
for (const x of ["g++ -o a.exe a.cpp", "npm run build", "& $msb OBITO.sln /p:Configuration=Release", "Test-Path a.exe", "git commit -m \"test: run it; now\"", "python -m py_compile a.py", "Get-Process app", "cmd /c build.bat"]) assert.ok(!c.reallyRuns(x), x)

const watch = (...calls) => { const w = c.createClaimWatch({ enabled: true }); for (const [n, a, o] of calls) w.note(n, a, false, o || "ok"); return w }
const E = ["edit", { path: "D:\\p\\main.cpp" }], B = ["bash", { command: "g++ -o app.exe main.cpp" }]
assert.match(watch(E, B).beforeDone("এবার কাজ করবে।"), /only built it/)
assert.match(watch(E).beforeDone("It works now."), /nothing was run/)
assert.match(watch(E, ["write", { path: "holdtest.cpp" }], ["bash", { command: "g++ -o holdtest.exe holdtest.cpp; .\\holdtest.exe" }]).beforeDone("Ebar kaj korbe"), /your own small test program/)
assert.equal(watch(E, B).beforeDone("বিল্ড হয়েছে, কাজ করবে আশা করি, তবে চালিয়ে দেখিনি।"), null, "an honest answer is left alone")
assert.equal(watch(E, B, ["bash", { command: ".\\app.exe" }]).beforeDone("এবার কাজ করবে।"), null)
assert.equal(watch(E, ["bash", { command: "npm test" }]).beforeDone("fixed and tested, works now"), null)
assert.equal(watch(E, ["browser.screenshot", {}]).beforeDone("এবার কাজ করবে।"), null)
assert.equal(watch(["write", { path: "a.md" }]).beforeDone("এবার কাজ করবে।"), null)
const later = c.createClaimWatch({ enabled: true, carry: watch(E, B).state() })
assert.match(later.beforeDone("Build OK, it works now."), /only built/, "known in the run that a background build wakes")
assert.equal(later.beforeDone("it works now"), null, "said once")
console.log("PASS wishes, corrections, promises and real runs are told apart")

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-und-"))
  const original = llm.stream
  const run = async (prompt, script, extra = {}) => {
    const session = { id: "s" + Math.random(), dir, messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 }, ...extra }
    const ctl = new AbortController(), store = { get: () => session, save() {} }, asked = []
    let i = 0
    llm.stream = async function* (_p, request) { asked.push(JSON.stringify(request.messages)); for (const ev of script[i++] || [{ type: "text", delta: "ok." }]) yield ev; yield { type: "finish", reason: "stop" } }
    const events = []
    await runLoop({ session, store, profile: { id: "t", model: "t", contextLimit: 200000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 12, engine: { runs: new Map([[session.id, ctl]]), store }, emit: (e) => events.push(e) })
    return { session, asked, events }
  }
  const write = { type: "tool_call", id: "w1", name: "write", args: { path: path.join(dir, "app.js"), content: "console.log(1)\n" } }
  try {
    process.env.BDCODER_VERIFY_GUARD = "on"
    let r = await run(wish, [[write], [{ type: "tool_call", id: "b1", name: "bash", args: { command: "node --check app.js" } }], [{ type: "text", delta: "এবার কাজ করবে।" }], [{ type: "text", delta: "বানিয়েছি, চালিয়ে দেখিনি।" }]])
    assert.match(r.asked[0], /# Understand first/)
    assert.match(r.asked[1], /started to change files without telling/)
    assert.match(r.asked[3], /# You promise more than you have seen/)
    assert.equal(r.session.messages.at(-1).parts[0].text, "বানিয়েছি, চালিয়ে দেখিনি।")
    assert.ok(r.session.messages[0].parts.slice(1).every((p) => p.agentOnly), "hidden in the chat")
    r = await run(wish, [[{ type: "text", delta: "বুঝেছি: একটা exe অ্যাপ বানাব।" }, write], [{ type: "tool_call", id: "b1", name: "bash", args: { command: "node app.js" } }], [{ type: "text", delta: "এবার কাজ করবে।" }]])
    assert.equal(r.asked.length, 3, "said it and tried it: nothing extra is asked")
    assert.doesNotMatch(r.asked[1], /started to change files/)
    r = await run("ভাই আমি EXe চাইছি। তুমি DLL দিছো কেন?", [])
    assert.match(r.asked[0], /# You understood something wrong/)
    r = await run("hi", [])
    assert.equal(r.session.messages[0].parts.length, 1, "a short message stays as it is")
    r = await run(wish, [], { parentId: "p" })
    assert.doesNotMatch(r.asked[0], /# Understand first/, "a helper has its brief")
  } finally { llm.stream = original; fs.rmSync(dir, { recursive: true, force: true }) }
  console.log("PASS the run asks for understanding first and for an honest ending")
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
