"use strict"
// A command breaks: what the agent already read about that program comes back with
// the error. A quiet shell shows the log its script writes. A crashed test is not
// passed over in silence.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const r = require("../core/agent/recall")
const shell = require("../core/tools/shell")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

const call = (id, name, args) => ({ role: "assistant", parts: [{ type: "tool_call", id, name, args }] })
const result = (id, name, output, isError = false) => ({ role: "user", parts: [{ type: "tool_result", id, name, output, isError }] })
const NOTE = "77\t# ---- 3b. empty dirs crash make_ext4fs: add a tiny placeholder ----"
const read = [call("a", "read", { path: "tools/patch_tree.py" }), result("a", "read", `76\timport os\n${NOTE}\n78\tempty = []`)]
const crash = "Running: D:\\x\\make_ext4fs.exe -b 4096 out.img\nRecieved SIGSEGV (11) signal\n[exit code 1. Not always an error]"
const ask = (messages, output = crash, command = "python rebuild_test.py tree3", isError = false) => r.noteFor({ name: "bash", args: { command }, output, isError, messages, enabled: true })

assert.match(ask(read), /patch_tree\.py:77: "3b\. empty dirs crash make_ext4fs: add a tiny placeholder"/)
assert.equal(ask(read, "Running: make_ext4fs.exe\nok"), "", "a good result is left alone")
assert.equal(ask([...read, result("z", "bash", crash + ask(read))]), "", "not said twice in a row")
assert.equal(ask([call("a", "read", { path: "a.py" }), result("a", "read", "3\tcrash = make_ext4fs(tree)")]), "", "code is not a note")
assert.equal(ask([{ role: "assistant", parts: [{ type: "text", text: "make_ext4fs crash korche SELinux er jonno" }] }]), "", "the agent's own guess is not quoted")
assert.match(ask([{ role: "user", parts: [{ type: "text", text: "মনে রেখো, make_ext4fs খালি ফোল্ডার থাকলে ক্র্যাশ করে" }] }]), /the user said: "মনে রেখো/)
assert.equal(ask([call("a", "read", { path: "app.cpp" }), result("a", "read", "9\t// aimdrag must never pass the limit")], "[exit code 1. x]", 'git commit -m "aimdrag.py must work"'), "", "names in a commit message were not run")
assert.equal(ask(read, crash + '\n[the last search found nothing: exit code 1 means "no match" here]', "Select-String x make_ext4fs.log"), "")
assert.equal(r.noteFor({ name: "bash", args: { command: "x" }, output: crash, messages: read, enabled: false }), "")

let w = r.createAttemptWatch({ enabled: true })
const T = { command: "python rebuild_test.py tree3", description: "Experiment A: rebuild stock tree" }
w.note("bash", T, false, crash)
assert.equal(w.beforeDone("stock রিবিল্ড ক্র্যাশ করেছে, পরীক্ষা হয়নি।"), null, "it was said")
assert.match(w.beforeDone("কাজ শেষ, সব দেখলাম।"), /Experiment A: rebuild stock tree/)
assert.equal(w.beforeDone("কাজ শেষ।"), null, "asked once")
w = r.createAttemptWatch({ enabled: true })
w.note("bash", T, false, crash); w.note("bash", T, false, "size 2641915904")
assert.equal(w.beforeDone("কাজ শেষ।"), null, "it ran through later")
console.log("PASS only written notes about the broken program come back")

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-recall-"))
const started = Date.now()
fs.writeFileSync(path.join(dir, "boot.log"), Buffer.from("\ufeffinit: starting\r\ninit: boot completed\r\n", "utf16le"))
const job = { command: "powershell -File boot.ps1 -Log boot.log", cwd: dir, started }
assert.match(shell.quietNote(job, ""), /the script writes to .*boot\.log[\s\S]*boot completed/)
assert.equal(shell.quietNote(job, "own output"), "", "a shell that prints needs no help")
assert.equal(shell.quietNote({ ...job, started: started + 60000 }, ""), "", "an old log is not this run's log")
assert.equal(shell.quietNote({ ...job, command: "x -Log ..\\other.log" }, ""), "", "nothing outside the work folder")
console.log("PASS a quiet shell shows the log its script writes")

;(async () => {
  const original = llm.stream
  try {
    fs.writeFileSync(path.join(dir, "rebuild_test.cjs"), 'console.log("Running: make_ext4fs.exe -b 4096"); console.log("Recieved SIGSEGV (11) signal"); process.exit(11)\n')
    const session = { id: "s1", dir, messages: [...read, { role: "user", parts: [{ type: "text", text: "test it" }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
    const ctl = new AbortController(), store = { get: () => session, save() {} }, asked = [], events = []
    const script = [[{ type: "tool_call", id: "b1", name: "bash", args: { command: "node rebuild_test.cjs", description: "Experiment A" } }], [{ type: "text", delta: "All done here." }], [{ type: "text", delta: "The stock rebuild crashed, so that is still open." }]]
    let i = 0
    llm.stream = async function* (_p, request) { asked.push(JSON.stringify(request.messages)); for (const ev of script[i++] || [{ type: "text", delta: "ok." }]) yield ev; yield { type: "finish", reason: "stop" } }
    await runLoop({ session, store, profile: { id: "t", model: "t", contextLimit: 200000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 8, engine: { runs: new Map([[session.id, ctl]]), store }, emit: (e) => events.push(e) })
    assert.match(asked[1], /Already read in this chat[\s\S]*empty dirs crash make_ext4fs/)
    assert.match(asked[2], /# A test broke and gave no answer/)
    assert.equal(asked.length, 3)
    assert.match(session.messages.at(-1).parts[0].text, /still open/)
    assert.ok(events.some((e) => e.type === "notice" && /crashed and gave no answer/.test(e.text)))

    const { Engine } = require("../core/engine")
    const s = { id: "s2", dir, messages: read.slice(), pendingShellResults: [{ id: "sh_1", command: "powershell -File boot.ps1 -Log boot.log", status: "completed", exit: 0, output: "", started }, { id: "sh_2", command: "make_ext4fs.exe out.img", status: "failed", exit: 11, output: "SIGSEGV", started }] }
    const parts = Engine.prototype._takeShellResultParts.call({}, s)
    assert.match(parts[0].text, /boot completed/)
    assert.ok(!/Already read/.test(parts[0].text))
    assert.match(parts[1].text, /empty dirs crash make_ext4fs/)
    console.log("PASS both reach the model, in a run and from a background shell")
  } finally {
    llm.stream = original
    fs.rmSync(dir, { recursive: true, force: true })
  }
})().catch((e) => { console.error(e); process.exit(1) })
