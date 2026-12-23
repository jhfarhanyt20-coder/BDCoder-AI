"use strict"
// A message sent while the agent works: it is read soon, handled, and the earlier work goes on.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const llm = require("../core/llm")
const midrun = require("../core/agent/midrun")
const { runLoop } = require("../core/agent/loop")
const { Engine } = require("../core/engine")
const jobs = require("../core/jobs")

const text = (t, extra = {}) => ({ role: "user", parts: [{ type: "text", text: t }], ...extra })
;(async () => {
  // the note names this run's requests only, oldest first
  const history = [text("old finished job", { turn: 1 }), { role: "assistant", parts: [{ type: "text", text: "done" }] }, text("Build the login page", { turn: 2 }), text("make it blue", { turn: 3, pendingID: "a" }), text("what time is it?", { turn: 4, pendingID: "b" })]
  const n = midrun.note(history, 1)
  assert.match(n, /You were working on:\n- Build the login page\n- make it blue\n/)
  assert.doesNotMatch(n, /old finished job|what time/)

  // in the loop: no task list needed, and the second message gets the note as well
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-mid-"))
  fs.writeFileSync(path.join(dir, "a.txt"), "x")
  const session = { id: "ses_1", dir, turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 }, messages: [text("Build the login page", { turn: 1 })], todos: [] }
  const store = { get: () => session, save() {} }
  const engine = { runs: new Map([[session.id, { signal: new AbortController().signal }]]), store }
  const send = (id, t) => Engine.prototype.queuePrompt.call(engine, session.id, { id, text: t })
  const original = llm.stream
  let request = 0
  llm.stream = async function* (_p, req) {
    request++
    if (request > 1) {
      const got = req.messages.filter((m) => m.pendingID)
      assert.equal(got.length, request - 1)
      for (const m of got) assert.match(m.parts[m.parts.length - 1].text, /# New message while you are working[\s\S]*Build the login page/)
    }
    if (request < 3) yield { type: "tool_call", id: "r" + request, name: "read", args: { path: "a.txt" } }
    else yield { type: "text", delta: "Both done." }
    yield { type: "finish", reason: "stop" }
  }
  try {
    await runLoop({ session, store, profile: { id: "t", model: "t" }, apiKey: "", signal: new AbortController().signal, askPermission: async () => true, maxSteps: 6, engine, takePendingPrompts: () => [...(session.pendingPrompts || [])], emit(e) { if (e.type === "tool.start") send("m" + request, "message " + request) } })
  } finally { llm.stream = original }
  assert.equal(request, 3)
  assert.ok(session.messages.filter((m) => m.pendingID).every((m) => m.parts[m.parts.length - 1].agentOnly), "the note is for the agent, never shown")

  // a long command: moved to the background after the grace, but only while the message still waits
  const calls = []
  const run = { signal: new AbortController().signal }
  const e2 = { runs: new Map([["s", run]]), store: { get: () => ({ pendingPrompts: [{ id: "w" }] }) }, listShells: () => [{ id: "fg", status: "running", backgrounded: false }, { id: "server", status: "running", backgrounded: true }], backgroundShell: (_s, id) => calls.push(id) }
  Engine.prototype._readSoon.call(e2, "s", "w", 20)
  Engine.prototype._readSoon.call(e2, "s", "already-read", 20)
  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(calls, ["fg"], "only the command in front, once")
  e2.runs.set("s", { signal: run.signal })
  const timerRun = Engine.prototype._readSoon
  timerRun.call({ ...e2, runs: new Map() }, "s", "w", 5)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(calls.length, 1, "a finished run is left alone")
  assert.equal(typeof jobs.backgroundSession, "function")
  fs.rmSync(dir, { recursive: true, force: true })
  console.log("PASS mid-run messages: every one is framed with the earlier work, long commands step aside so it is read")
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
