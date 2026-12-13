"use strict"
// A long tool call (a big file) shows live while the model is still writing
// it: providers report the growing arguments, the loop turns them into
// throttled "tool.draft" events, and the app/CLI show "file · writing… N lines".
require("./isolate-home.cjs") // never the real data folder
process.env.BDCODER_VERIFY_GUARD = "off"
process.env.BDCODER_TODO_GUARD = "off"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const llm = require("../core/llm")
const { runLoop, draftInfo } = require("../core/agent/loop")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const root = path.join(__dirname, "..")
const read = (p) => fs.readFileSync(path.join(root, p), "utf8")

// 1. What a half-written call says.
{
  assert.deepEqual(draftInfo('{"path":"src/keytrigger.cpp","content":"#include <x>\\nint a;\\nint b'), { path: "src/keytrigger.cpp", lines: 2, chars: 67 })
  assert.equal(draftInfo('{"file_path":"C:\\\\Users\\\\me\\\\a b.py","content":"x').path, "C:\\Users\\me\\a b.py", "escaped Windows paths are decoded")
  assert.deepEqual(draftInfo('{"comm'), { path: "", lines: 0, chars: 6 }, "too early to know the file")
  ok("tool-draft: file and line count from a half-written call")
}

// 2. Providers report the growing arguments.
{
  assert.match(read("core/llm/openai-chat.js"), /type: "tool_progress", id: c\.id, name: c\.name, raw: c\.args/)
  assert.match(read("core/llm/anthropic.js"), /type: "tool_progress", id: b\.id, name: b\.name, raw: b\.json/)
  assert.match(read("core/llm/index.js"), /event\.type === "tool_progress"\) && wireToOriginal/, "renamed tools keep their real name")
  ok("tool-draft: openai-chat and anthropic stream progress for long calls")
}

// 3. In the real loop: progress events become throttled tool.draft events, then the call runs.
async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-draft-"))
  const session = { id: "draft", dir, messages: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  const engine = { runs: new Map([[session.id, ctl]]), store }
  const events = []
  let requests = 0
  const original = llm.stream
  const body = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") + "\n"
  llm.stream = async function* () {
    if (requests++ === 0) {
      let raw = '{"path":"big.txt","content":"'
      for (let i = 0; i < 40; i++) {
        raw += JSON.stringify(`line ${i}\n`).slice(1, -1)
        yield { type: "tool_progress", id: "w1", name: "write", raw }
      }
      yield { type: "tool_call", id: "w1", name: "write", args: { path: "big.txt", content: body } }
    } else yield { type: "text", delta: "Wrote big.txt." }
    yield { type: "finish", reason: "stop" }
  }
  try {
    await runLoop({
      session, store, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 4, engine,
      emit(ev) { events.push(ev) },
    })
  } finally { llm.stream = original }
  const drafts = events.filter((e) => e.type === "tool.draft")
  assert.ok(drafts.length >= 1 && drafts.length < 40, `throttled (${drafts.length} updates for 40 chunks)`)
  assert.equal(drafts[0].id, "w1")
  assert.equal(drafts[0].path, "big.txt")
  const firstStart = events.findIndex((e) => e.type === "tool.start")
  assert.ok(events.indexOf(drafts[0]) < firstStart, "the live row comes before the call runs")
  assert.equal(fs.readFileSync(path.join(dir, "big.txt"), "utf8"), body)
  ok("tool-draft loop: live updates while writing, throttled, then the file is written")

  // 4. The app: the live row is labelled, and becomes the real row (or goes away).
  const live = read("renderer/app/live-events.js")
  const start = live.indexOf("function draftLabel(")
  const end = live.indexOf("/** A run ended:")
  const ctx = vm.createContext({})
  vm.runInContext(live.slice(start, end), ctx)
  assert.equal(ctx.draftLabel({ path: "C:\\x\\keytrigger.cpp", lines: 320, chars: 9000 }), "keytrigger.cpp · writing… 320 lines")
  assert.equal(ctx.draftLabel({ path: "", lines: 0, chars: 3000 }), "writing… 3 KB")
  assert.match(live, /type === "session\.tool\.draft"/)
  assert.match(live, /the live "writing…" row of this call becomes its real row/)
  assert.match(read("electron/backend.cjs"), /case "tool\.draft"[\s\S]{0,300}emitUI\("session\.tool\.draft"/)
  assert.match(read("cli/screen.js"), /ev\.type === "tool\.draft"/, "the CLI screen shows it too")
  assert.match(read("cli/ui.js"), /case "tool\.draft"/, "and the plain CLI output")
  ok("tool-draft: app row label, backend bridge, CLI parity")
  console.log(`tool-draft: ${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
