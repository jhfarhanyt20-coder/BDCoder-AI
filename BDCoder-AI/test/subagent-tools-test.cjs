"use strict"
require("./isolate-home.cjs") // never the real data folder
// A subagent's tool catalog repeats the built-ins. The request must still carry
// each tool name once: some gateways reject "duplicate tool name 'read'".
const assert = require("node:assert/strict")
const path = require("node:path")
const llm = require("../core/llm")
const tools = require("../core/tools")
const { runLoop } = require("../core/agent/loop")

async function main() {
  const session = { id: "dup-tools", dir: path.resolve(__dirname, ".."), messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  let seen = null
  const original = llm.stream
  llm.stream = async function* (_profile, request) {
    seen = request.tools.map((t) => t.name)
    yield { type: "text", delta: "ok" }
    yield { type: "finish", reason: "stop" }
  }
  try {
    await runLoop({
      session, store, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 2, emit() {}, engine: { runs: new Map([[session.id, ctl]]), store },
      // what core/subagents passes: built-ins again (+ selected extras)
      extraTools: () => [...tools.ALL, { name: "mcp__x__y", description: "x", parameters: { type: "object", properties: {} }, perm: () => ({}), paths: () => [], run: async () => "" }],
    })
    assert.ok(seen && seen.length, "request sent")
    const dups = seen.filter((n, i) => seen.indexOf(n) !== i)
    assert.deepEqual(dups, [], "no duplicate tool names in the request")
    assert.ok(seen.includes("read") && seen.includes("mcp__x__y"), "built-ins and extras both present")
    console.log("PASS subagent tools: each tool name is sent once (no 'duplicate tool name' 400)")
  } finally {
    llm.stream = original
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
