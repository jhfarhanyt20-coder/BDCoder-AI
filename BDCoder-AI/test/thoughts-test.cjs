"use strict"
// What the model thought stays with the chat, and is never sent back to a provider.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("node:fs"), path = require("node:path")
const thoughts = require("../core/agent/thoughts")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")
const { convertMessages } = require("../electron/messages.cjs")
const { transcript } = require("../core/bridge/agent")

let clock = 1000
const c = thoughts.collect(() => clock)
c.add("first ", false); clock += 2600; c.add("thought", false); c.add("again", true)
const saved = { role: "assistant", parts: [{ type: "text", text: "Words" }, { type: "tool_call", id: "a", name: "read", args: {} }], ...c.fields() }
assert.equal(saved.thoughts[0].ms, 2600)
assert.deepEqual(thoughts.withParts(saved).map((p) => p.type), ["reasoning", "text", "reasoning", "tool_call"])
assert.deepEqual(thoughts.collect().fields(), {}, "no thinking, nothing extra in the file")
const old = { role: "assistant", parts: [{ type: "text", text: "x" }] }
assert.equal(thoughts.withParts(old), old.parts, "a chat from an older version is untouched")
const long = thoughts.collect(); long.add("a".repeat(90000), false)
assert.ok(long.fields().thoughts[0].text.length <= thoughts.MAX + 5)
console.log("PASS thoughts are collected in their place and stay small")

;(async () => {
  const original = llm.stream
  try {
    const session = { id: "s1", dir: process.cwd(), messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
    const ctl = new AbortController(), store = { get: () => session, save() {} }, sent = []
    const run = () => runLoop({ session, store, profile: { id: "t", model: "t", contextLimit: 200000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 5, engine: { runs: new Map([[session.id, ctl]]), store }, emit() {} })
    llm.stream = async function* (_p, request) {
      sent.push(JSON.stringify(require("../core/llm/openai-chat").toWire ? require("../core/llm/openai-chat").toWire(request.system, request.messages) : request.messages.map((m) => m.parts)))
      yield { type: "reasoning", delta: "SECRET-THOUGHT about it" }
      yield { type: "text", delta: "Hello, how can I help you today?" }
      yield { type: "finish", reason: "stop" }
    }
    await run()
    const ui = () => convertMessages(JSON.parse(JSON.stringify(session))).filter((m) => m.type === "assistant")
    assert.deepEqual(ui()[0].content.map((p) => p.type), ["reasoning", "text"], "the app draws the saved thought again")
    assert.equal(ui()[0].content[0].text, "SECRET-THOUGHT about it")
    assert.ok(transcript(session).some((i) => i.kind === "thinking" && /SECRET/.test(i.text)), "VS Code and phone get it too")
    session.messages.push({ role: "user", parts: [{ type: "text", text: "next" }] })
    await run()
    assert.equal(sent.length, 2)
    assert.ok(!sent[1].includes("SECRET-THOUGHT"), "the next request does not carry it")
    console.log("PASS a thought is saved, drawn again everywhere, and not sent to the model")
    const live = fs.readFileSync(path.join(__dirname, "../renderer/app/live-events.js"), "utf8")
    assert.match(live, /session\.reasoning\.delta" && !reasoningEl && data\.delta/, "a chat opened while the model thinks shows the live line")
    console.log("PASS a chat opened in the middle of a thought shows it")
  } finally { llm.stream = original }
})().catch((e) => { console.error(e); process.exit(1) })
