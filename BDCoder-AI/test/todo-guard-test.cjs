"use strict"
// Keep the task list alive: a multi-step run writes a list, a request that
// arrives mid-run is added to it, and the run does not end with items open.
require("./isolate-home.cjs") // never the real data folder
process.env.BDCODER_VERIFY_GUARD = "off" // this test is about the list only
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const tg = require("../core/agent/todo-guard")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }

// 1. The watch itself.
{
  const s = { todos: [] }
  const w = tg.createTodoWatch({ enabled: true })
  for (let i = 0; i < tg.WORK_BEFORE_LIST - 1; i++) w.note("bash", false)
  assert.equal(w.afterStep(s), null, "a short job needs no list")
  w.note("edit", false)
  assert.match(w.afterStep(s), /todowrite/)
  assert.equal(w.afterStep(s), null, "the start reminder comes once")

  const listed = tg.createTodoWatch({ enabled: true })
  for (let i = 0; i < 6; i++) listed.note("bash", false)
  listed.note("todowrite", false)
  assert.equal(listed.afterStep(s), null, "a model that already wrote a list is left alone")

  const open = { todos: [{ content: "Build UI", status: "completed" }, { content: "Add keybind box", status: "in_progress" }] }
  const p = tg.createTodoWatch({ enabled: true })
  assert.match(p.onNewPrompt(open), /# Task list[\s\S]*Add keybind box/)
  assert.doesNotMatch(p.onNewPrompt(open) || "", /Build UI/, "only once per run")
  assert.equal(tg.createTodoWatch({ enabled: true }).onNewPrompt({ todos: [] }), null, "no list: nothing to add to")

  const d = tg.createTodoWatch({ enabled: true })
  assert.equal(d.beforeDone(open), null, "a plain question in a chat with an old list is not nagged")
  d.note("edit", false)
  const note = d.beforeDone(open)
  assert.match(note, /^# Task list still open[\s\S]*\[in progress\] Add keybind box/)
  assert.doesNotMatch(note, /Build UI/, "finished items are not listed")
  assert.equal(d.beforeDone(open), null, "once per run: a model that says what is left is believed")
  // the agent asked the user something: open items wait for the answer (owner's chats, 2027-01-01)
  const asks = tg.createTodoWatch({ enabled: true })
  asks.note("edit", false)
  for (const t of ["বলো কোন পথে এগোব — কোনো ফাইল এখনো বদলাইনি।", "করব? নাকি অন্য পথ দেখবে (যেমন আগের exe)?", "টেস্ট করে জানাও — ধরে কিনা।", "অনুমতি দাও, নামাই।", "Should I go on with the second one?", "Tell me which one you want."]) assert.equal(asks.beforeDone(open, t), null, t)
  for (const t of ["বিল্ড চলছে — শেষ হলে রেজাল্ট জানাব।", "এখন শুধু build verify বাকি।", "The page is built."]) { const w2 = tg.createTodoWatch({ enabled: true }); w2.note("edit", false); assert.ok(w2.beforeDone(open, t), t) }
  const done = tg.createTodoWatch({ enabled: true })
  done.note("todowrite", false)
  assert.equal(done.beforeDone({ todos: [{ content: "a", status: "completed" }] }), null)

  const off = tg.createTodoWatch({ enabled: false })
  for (let i = 0; i < 9; i++) off.note("bash", false)
  assert.equal(off.afterStep(s), null)
  assert.equal(off.beforeDone(open), null)
  assert.equal(tg.guardOn({ BDCODER_TODO_GUARD: "off" }), false)
  assert.equal(tg.guardOn({ VIBE_TODO_GUARD: "no" }), false)
  assert.equal(tg.guardOn({}), true)
  ok("todo-guard: start reminder, mid-run request, open items at the end, once each, off switch")
}

async function loopRun(script, { todos = [], prompts = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-todo-"))
  const session = { id: "todo-" + passed, dir, messages: [], todos, turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  const engine = { runs: new Map([[session.id, ctl]]), store }
  const notices = []
  let requests = 0
  const original = llm.stream
  llm.stream = async function* (_profile, request) {
    const step = requests++
    yield* script(step, request, session)
    yield { type: "finish", reason: "stop" }
  }
  let done
  try {
    await runLoop({
      session, store, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 12, engine,
      takePendingPrompts: () => (prompts[requests] ? [prompts[requests]] : []),
      emit(ev) { if (ev.type === "notice") notices.push(ev.text); if (ev.type === "done") done = ev.reason },
    })
  } finally { llm.stream = original }
  return { session, notices, requests, done }
}

const lastUser = (request) => request.messages[request.messages.length - 1]
const allText = (msg) => (msg.parts || []).map((p) => p.text || p.output || "").join("\n")

async function main() {
  // 2. Work without a list -> reminder; list left open at the end -> sent back once to tick it off.
  {
    const r = await loopRun(function* (step, request) {
      const W = tg.WORK_BEFORE_LIST
      if (step < W) yield { type: "tool_call", id: "b" + step, name: "bash", args: { command: "echo step" + step } }
      else if (step === W) {
        assert.match(allText(lastUser(request)), /Write a task list with todowrite/, `after ${W} work calls the model is reminded`)
        yield { type: "tool_call", id: "t1", name: "todowrite", args: { todos: [{ content: "Write UI", status: "completed" }, { content: "Test build", status: "in_progress" }] } }
      } else if (step === W + 1) yield { type: "text", delta: "All done." }
      else if (step === W + 2) {
        const note = lastUser(request)
        assert.ok(note.parts.some((p) => p.agentOnly && /Task list still open[\s\S]*Test build/.test(p.text)), "open items are named in an agent-only note")
        yield { type: "tool_call", id: "t2", name: "todowrite", args: { todos: [{ content: "Write UI", status: "completed" }, { content: "Test build", status: "completed" }] } }
      } else yield { type: "text", delta: "All done, both steps finished." }
    })
    assert.equal(r.requests, tg.WORK_BEFORE_LIST + 4)
    assert.equal(r.done, "stop")
    assert.ok(r.session.todos.every((t) => t.status === "completed"), "the list ends fully ticked")
    assert.ok(r.notices.some((t) => /task list/.test(t)), "the user sees a short notice")
    ok("todo-guard loop: work without a list gets a reminder, open items are ticked off before finishing")
  }
  // 3. A message that arrives mid-run while the list is open is added to it.
  {
    const r = await loopRun(function* (step, request) {
      if (step === 0) yield { type: "tool_call", id: "e0", name: "bash", args: { command: "echo working" } }
      else if (step === 1) {
        const msg = lastUser(request)
        assert.match(allText(msg), /also add a dark theme/)
        assert.ok(msg.parts.some((p) => p.agentOnly && /# Task list[\s\S]*Fix login/.test(p.text)), "the new request comes with the open list")
        yield { type: "tool_call", id: "t1", name: "todowrite", args: { todos: [{ content: "Fix login", status: "completed" }, { content: "Add dark theme", status: "completed" }] } }
      } else yield { type: "text", delta: "Fixed login and added the dark theme." }
    }, { todos: [{ content: "Fix login", status: "in_progress" }], prompts: { 1: { id: "p1", text: "also add a dark theme" } } })
    assert.equal(r.done, "stop")
    assert.deepEqual(r.session.todos.map((t) => t.content), ["Fix login", "Add dark theme"])
    ok("todo-guard loop: a mid-run request is added to the open list")
  }
  console.log(`todo-guard: ${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
