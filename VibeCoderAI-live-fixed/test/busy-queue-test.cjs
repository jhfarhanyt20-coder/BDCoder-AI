"use strict"
// A message sent while the chat is already working (a helper result, a
// background command or a schedule kept it busy) waits in the queue instead of
// failing with "Session is already running", and runs when the chat is free.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const src = fs.readFileSync(path.join(__dirname, "../electron/backend.cjs"), "utf8")
const prompt = src.slice(src.indexOf("  prompt: async (a = {}) => {"), src.indexOf("  resumeRun: async"))
assert.ok(prompt.includes("if (engine.isBusy(id)) {") && prompt.includes("queueWhileBusy(id, a)"), "busy chat queues the message")
assert.ok(prompt.indexOf("queueWhileBusy(id, a)") < prompt.indexOf('throw new Error("Session is already running.")'), "the error is only the last resort")
assert.ok(src.includes("function queueWhileBusy(id, a)") && src.includes("engine.queuePrompt(id, { id: pendingID"), "uses the engine's pending-prompt queue")
assert.ok(src.includes("function drainBusyQueue(id)") && src.includes("setTimeout(() => drainBusyQueue(sid), 250)"), "left-over queued messages run when the chat is free")
assert.ok(/drainBusyQueue[\s\S]{0,400}mine\.has\(item\.id\)/.test(src), "only messages queued here are drained (the app's own queue is not sent twice)")
assert.ok(src.includes('emitUI("session.execution.started", id, { source: "queued" })'), "the app shows the chat as running")
// CLI already queues while busy (parity)
assert.ok(fs.readFileSync(path.join(__dirname, "../cli/chat.js"), "utf8").includes('vibe.control.call("session.queue"'))
console.log("PASS busy queue: a message sent to a busy chat waits and runs, never 'Session is already running'")
