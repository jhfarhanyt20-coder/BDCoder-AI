"use strict"
// A provider that drops a reply in the middle does not leave the chat standing
// there: the rest is fetched and joined, for all three formats, over real HTTP.
require("./isolate-home.cjs")
process.env.BDCODER_VERIFY_GUARD = "off"
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http")
const cutoff = require("../core/agent/cutoff")
const { runLoop } = require("../core/agent/loop")

assert.ok(cutoff.isCut("OpenProcess তো হচ্", "stop"), "a Bangla letter left open")
assert.ok(cutoff.isCut("দৈনিক ০০:০০ UTC (", "stop"))
assert.ok(cutoff.isCut("All done.", "length"))
assert.ok(cutoff.isCut("এখন আমি দেখব কোথ", "cut"))
assert.ok(cutoff.isCut("```js\nconst a = 1;", "cut"))
for (const [t, r] of [["চালু থাকায় মুছিনি", "stop"], ["All done.", "cut"], ["সব শেষ।", "cut"], ["Website: https://bdcoderai.onrender.com", "cut"], ["ok 🙂", "cut"], ["sorry :(", "stop"], ["", "length"], ["Hello", "content_filter"]]) assert.ok(!cutoff.isCut(t, r), t + r)
assert.equal(cutoff.joinRest("I will look where the dri", "where the driver goes."), "ver goes.")
assert.equal(cutoff.joinRest("I will look where the dri", "ver goes."), "ver goes.")
assert.equal(cutoff.joinRest("abc", "...def"), "def")

let plan = [], bodies = []
const server = http.createServer((req, res) => {
  let raw = ""
  req.on("data", (c) => (raw += c)).on("end", () => {
    bodies.push(JSON.parse(raw))
    const p = plan.shift() || { status: 500 }
    if (p.status) { res.writeHead(p.status, { "content-type": "application/json" }); return res.end('{"error":{"message":"no"}}') }
    res.writeHead(200, { "content-type": "text/event-stream" })
    for (const e of p.events) res.write(typeof e === "string" ? `data: ${e}\n\n` : `event: ${e.type || "message"}\ndata: ${JSON.stringify(e)}\n\n`)
    if (p.kill) setTimeout(() => res.destroy(), 60)
    else res.end()
  })
})
const t = (content, finish) => ({ choices: [{ delta: { content }, ...(finish ? { finish_reason: finish } : {}) }] })
const at = (text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })
const ae = (r) => ({ type: "message_delta", delta: { stop_reason: r }, usage: { output_tokens: 1 } })
const rt = (delta) => ({ type: "response.output_text.delta", delta })

async function run(format, replies) {
  plan = replies
  bodies = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-cut-"))
  const session = { id: "cut", dir, messages: [{ role: "user", parts: [{ type: "text", text: "go" }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  let live = "", done, starts = 0, error
  const notices = []
  try {
    await runLoop({
      session, store, profile: { id: "t" + Math.random(), format, baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: "m", noAuth: true }, apiKey: "x", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 6, engine: { runs: new Map([[session.id, ctl]]), store },
      emit(e) { if (e.type === "text.delta") live += e.delta; if (e.type === "text.reset") live = ""; if (e.type === "done") done = e.reason; if (e.type === "step.start") starts++; if (e.type === "notice") notices.push(e.text) },
    })
  } catch (e) { error = e }
  fs.rmSync(dir, { recursive: true, force: true })
  const last = session.messages.at(-1)
  return { live, done, starts, error, notices, asked: bodies.length, saved: last.role === "assistant" ? last.parts[0].text : null, session }
}

;(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const whole = "আমি ফাইলটা দেখেছি আর driver এখানে বসবে।"
  const [one, two] = [whole.slice(0, 22), whole.slice(22)]
  const good = (r) => { assert.equal(r.error, undefined); assert.equal(r.saved, whole); assert.equal(r.live, whole); assert.equal(r.starts, 1, "one step, one bubble"); assert.equal(r.asked, 2); assert.match(r.done, /^(stop|end_turn)$/) }

  good(await run("openai-chat", [{ events: [t(one)] }, { events: [t(two), t("", "stop"), "[DONE]"] }]))
  assert.match(JSON.stringify(bodies[1].messages.slice(-2)), /cut off exactly there/)
  good(await run("openai-chat", [{ events: [t(one)], kill: true }, { events: [t(two, "stop")] }]))
  good(await run("openai-chat", [{ events: [t(one, "length")] }, { events: [t(one.slice(-10) + two, "stop")] }]))
  good(await run("anthropic", [{ events: [at(one)] }, { events: [at(two), ae("end_turn"), { type: "message_stop" }] }]))
  good(await run("anthropic", [{ events: [at(one), ae("max_tokens")] }, { events: [at(two), ae("end_turn")] }]))
  good(await run("openai-responses", [{ events: [rt(one)] }, { events: [rt(two), { type: "response.completed", response: { usage: {} } }] }]))
  console.log("PASS the rest of a cut answer is fetched and joined, in every format")

  let r = await run("openai-chat", [{ events: [t("All done.")] }])
  assert.equal(r.asked, 1, "a gateway that never says it is finished: a complete answer stays as it is")
  assert.equal(r.done, "stop")
  r = await run("openai-chat", [{ events: [t("a list without a full stop", "stop"), "[DONE]"] }])
  assert.equal(r.asked, 1)

  r = await run("openai-chat", Array.from({ length: 9 }, (_, i) => ({ events: [t(`part ${i} and `)] })))
  assert.equal(r.asked, cutoff.MAX_PARTS)
  assert.match(r.notices.join(), /cut off several times/)
  r = await run("openai-chat", [{ events: [t(one)] }, { status: 401 }])
  assert.equal(r.error, undefined)
  assert.equal(r.saved, one, "what was there is kept")
  assert.match(r.notices.join(), /could not be fetched/)

  // the rest may also be a tool call
  r = await run("openai-chat", [
    { events: [t(one)] },
    { events: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "glob", arguments: '{"pattern":"*.x"}' } }] }, finish_reason: "tool_calls" }] }] },
    { events: [t("Done.", "stop")] },
  ])
  assert.equal(r.saved, "Done.")
  assert.equal(r.starts, 2)
  // a call cut in the middle never runs
  r = await run("openai-chat", [
    { events: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "write", arguments: '{"path":"a.txt","content":"half' } }] } }] }] },
    { events: [t("Done.", "stop")] },
  ])
  assert.match(JSON.stringify(r.session.messages), /output limit cut the call off/)
  console.log("PASS complete answers stay alone; limits, errors and tool calls behave")
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
