"use strict"
// Check before done: a run that changed files may not finish until something
// checked them (or the model says plainly what could not be checked).
require("./isolate-home.cjs") // never the real data folder
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vg = require("../core/agent/verify-guard")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }

// 1. Commands that count as a check, and ones that do not.
{
  for (const c of ["npm test", "npm run build", "pytest -q", "node app.js", "python main.py", "cargo test", "go build ./...", "tsc --noEmit", "npx eslint .", ".\\build.bat", "./run.sh", "dotnet build", "curl http://localhost:3000", "make", "flutter analyze"]) assert.ok(vg.isCheckCommand(c), c)
  for (const c of ["ls", "git status", "cat a.js", "Get-ChildItem", "git diff", "echo hi", "mkdir out"]) assert.ok(!vg.isCheckCommand(c), c)
  assert.equal(vg.exitCode("boom\n[exit code 2. Not always an error"), 2)
  assert.equal(vg.exitCode("fine"), null)
  assert.deepEqual(vg.editedPaths("apply_patch", { patch: "*** Begin Patch\n*** Update File: src/a.js\n*** Add File: b.ts\n*** End Patch" }), ["src/a.js", "b.ts"])
  assert.ok(!vg.needsCheck("docs/README.md") && !vg.needsCheck(".vibe-scratch/x.js") && vg.needsCheck("src/a.js"))
  ok("verify-guard: check commands, exit codes, patch paths, docs-only skip")
}

// 2. The watch itself.
{
  const w = vg.createWatch({ enabled: true })
  assert.equal(w.beforeDone(), null, "nothing changed: finish freely")
  w.note("edit", { path: "src/a.js" }, false, "ok")
  const first = w.beforeDone()
  assert.match(first, /^# Check before you finish/)
  assert.match(first, /src\/a\.js/)
  assert.equal(w.beforeDone(), null, "the same changes get one note only (a model that says it cannot check is believed)")
  w.note("edit", { path: "src/b.js" }, false, "ok")
  w.note("bash", { command: "npm test" }, false, "1 failing\n[exit code 1. Not always an error]")
  assert.match(w.beforeDone(), /^# Check failed[\s\S]*npm test[\s\S]*exit code 1/)
  w.note("edit", { path: "src/c.js" }, false, "ok")
  assert.equal(w.beforeDone(), null, `at most ${vg.MAX_NOTES} notes per run`)

  const passed2 = vg.createWatch({ enabled: true })
  passed2.note("write", { path: "a.py" }, false, "ok")
  passed2.note("bash", { command: "ls" }, false, "a.py")
  assert.ok(passed2.beforeDone(), "listing files is not a check")
  const good = vg.createWatch({ enabled: true })
  good.note("write", { path: "a.py" }, false, "ok")
  good.note("bash", { command: "python a.py" }, false, "hello")
  assert.equal(good.beforeDone(), null, "ran it after the change: finish freely")
  const ui = vg.createWatch({ enabled: true })
  ui.note("edit", { path: "index.html" }, false, "ok")
  ui.note("browser_screenshot", {}, false, "shot")
  assert.equal(ui.beforeDone(), null, "a browser look after a UI change counts")
  const bg = vg.createWatch({ enabled: true })
  bg.note("edit", { path: "a.js" }, false, "ok")
  bg.note("bash", { command: "npm run build", background: true }, false, "started")
  assert.equal(bg.beforeDone(), null, "a background build counts; its result comes later")
  const failedEdit = vg.createWatch({ enabled: true })
  failedEdit.note("edit", { path: "a.js" }, true, "old_string not found")
  assert.equal(failedEdit.beforeDone(), null, "a failed edit changed nothing")
  const docs = vg.createWatch({ enabled: true })
  docs.note("write", { path: "NOTES.md" }, false, "ok")
  assert.equal(docs.beforeDone(), null, "docs-only change needs no check")
  const off = vg.createWatch({ enabled: false })
  off.note("edit", { path: "a.js" }, false, "ok")
  assert.equal(off.beforeDone(), null)
  assert.equal(vg.guardOn({ BDCODER_VERIFY_GUARD: "off" }), false)
  assert.equal(vg.guardOn({ VIBE_VERIFY_GUARD: "0" }), false)
  assert.equal(vg.guardOn({}), true)
  ok("verify-guard: one note per set of changes, failed checks, UI looks, background builds, docs and off switch")
}

// 3. In the real loop: write a file, say "done" -> sent back once, runs it, then finishes.
async function loopRun(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-verify-"))
  const session = { id: "verify-" + passed, dir, messages: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  const engine = { runs: new Map([[session.id, ctl]]), store }
  const notices = []
  let requests = 0
  const original = llm.stream
  llm.stream = async function* (_profile, request) {
    const step = requests++
    yield* script(step, request)
    yield { type: "finish", reason: "stop" }
  }
  let done
  try {
    await runLoop({
      session, store, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 8, engine,
      emit(ev) { if (ev.type === "notice") notices.push(ev.text); if (ev.type === "done") done = ev.reason },
    })
  } finally { llm.stream = original }
  return { session, notices, requests, done }
}

async function main() {
  {
    const r = await loopRun(function* (step, request) {
      if (step === 0) yield { type: "tool_call", id: "w1", name: "write", args: { path: "hello.js", content: "console.log('hi from check')\n" } }
      else if (step === 1) yield { type: "text", delta: "Done, I wrote hello.js." }
      else if (step === 2) {
        const note = request.messages[request.messages.length - 1]
        assert.equal(note.role, "user")
        assert.ok(note.parts.some((p) => p.agentOnly && /Check before you finish[\s\S]*hello\.js/.test(p.text)), "the model is told to check, in an agent-only part")
        yield { type: "tool_call", id: "b1", name: "bash", args: { command: "node hello.js" } }
      } else yield { type: "text", delta: "Done. Ran node hello.js: it printed hi from check." }
    })
    assert.equal(r.requests, 4)
    assert.equal(r.done, "stop")
    assert.ok(r.notices.some((t) => /checking its work/.test(t)), "the user sees a short notice")
    const toolOut = r.session.messages.flatMap((m) => m.parts || []).find((p) => p.type === "tool_result" && p.id === "b1")
    assert.match(String(toolOut.output), /hi from check/)
    ok("verify-guard loop: an unchecked change is sent back once, the model runs it, then finishes")
  }
  {
    const r = await loopRun(function* (step) {
      if (step === 0) yield { type: "tool_call", id: "w1", name: "write", args: { path: "driver.c", content: "int main(){return 0;}\n" } }
      else yield { type: "text", delta: "Done. This needs the user's device, so it was not run here." }
    })
    assert.equal(r.requests, 3, "after one note the model's own answer is accepted (no loop)")
    assert.equal(r.done, "stop")
    ok("verify-guard loop: a model that explains why it cannot check is not pushed again")
  }
  {
    const r = await loopRun(function* (step) {
      if (step === 0) yield { type: "tool_call", id: "w1", name: "write", args: { path: "CHANGES.md", content: "notes\n" } }
      else yield { type: "text", delta: "Updated the notes." }
    })
    assert.equal(r.requests, 2, "docs-only: no extra round")
    ok("verify-guard loop: docs-only changes finish without an extra round")
  }
  console.log(`verify-guard: ${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
