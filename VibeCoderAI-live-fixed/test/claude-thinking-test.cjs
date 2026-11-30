// Newer Claude models send their thinking empty unless asked for the summary.
// The adapter asks for it (only on those models) and falls back if a gateway
// does not know the option. Older models are sent exactly as before.
const assert = require("assert")
const http = require("http")
const anthropic = require("../core/llm/anthropic")

const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")
const reply = sse([
  { type: "message_start", message: { usage: { input_tokens: 5 } } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Planning the answer." } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hi" } },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
])

;(async () => {
  assert.ok(anthropic.thinksByDefault("claude-opus-5-5"))
  assert.ok(anthropic.thinksByDefault("anthropic/claude-sonnet-5-5"))
  assert.ok(anthropic.thinksByDefault("claude-haiku-5-5"))
  assert.ok(anthropic.thinksByDefault("claude-fable-5-2"))
  assert.ok(!anthropic.thinksByDefault("claude-opus-4-8"))
  assert.ok(!anthropic.thinksByDefault("claude-haiku-4-5"))

  const bodies = []
  let rejectDisplay = false
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      const body = JSON.parse(raw)
      bodies.push(body)
      if (rejectDisplay && body.thinking) {
        res.writeHead(400, { "content-type": "application/json" })
        return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "thinking.display: unknown field" } }))
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.end(reply)
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const baseURL = `http://127.0.0.1:${server.address().port}`
  const run = async (profile) => {
    const out = []
    for await (const ev of anthropic.stream({ profile: { baseURL, ...profile }, apiKey: "test", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] })) out.push(ev)
    return out
  }

  let evs = await run({ model: "claude-opus-5-5", quirks: { reasoningEffort: "high", extraBody: { thinking: { type: "enabled", budget_tokens: 4096 } } } })
  assert.deepStrictEqual(bodies.at(-1).thinking, { type: "adaptive", display: "summarized" })
  assert.deepStrictEqual(bodies.at(-1).output_config, { effort: "high" })
  assert.ok(evs.some((e) => e.type === "reasoning" && e.delta === "Planning the answer."))

  await run({ model: "claude-haiku-4-5" })
  assert.strictEqual(bodies.at(-1).thinking, undefined, "older models unchanged")

  rejectDisplay = true
  const before = bodies.length
  evs = await run({ model: "claude-sonnet-5-5" })
  assert.strictEqual(bodies.length, before + 2, "one retry")
  assert.strictEqual(bodies.at(-1).thinking, undefined, "retry without the option")
  assert.ok(evs.some((e) => e.type === "text"))

  server.close()
  console.log("PASS claude thinking: summary asked on newer models, effort mapped, older models and strict gateways unchanged")
})().catch((e) => { console.error(e); process.exit(1) })

// Same Claude model through an OpenAI-format gateway (OpenRouter style).
;(async () => {
  const chat = require("../core/llm/openai-chat")
  const http = require("http")
  const bodies = []
  let strict = false
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      const body = JSON.parse(raw)
      bodies.push(body)
      if (strict && (body.thinking || body.reasoning)) {
        res.writeHead(400, { "content-type": "application/json" })
        return res.end(JSON.stringify({ error: { message: "Unrecognized request argument supplied: thinking" } }))
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      const chunk = (d) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: d }] })}\n\n`
      res.end(chunk({ reasoning_details: [{ type: "reasoning.summary", summary: "Thinking it over." }] }) + chunk({ content: "Hi" }) + "data: [DONE]\n\n")
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`
  const run = async (model) => {
    const out = []
    for await (const ev of chat.stream({ profile: { id: "gw", baseURL, model }, apiKey: "test", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] })) out.push(ev)
    return out
  }
  let evs = await run("anthropic/claude-opus-5-5")
  assert.deepStrictEqual(bodies.at(-1).reasoning, { enabled: true })
  assert.deepStrictEqual(bodies.at(-1).thinking, { type: "adaptive", display: "summarized" })
  assert.ok(evs.some((e) => e.type === "reasoning" && e.delta === "Thinking it over."))
  await run("gpt-5")
  assert.strictEqual(bodies.at(-1).reasoning, undefined, "other models unchanged")
  strict = true
  const n = bodies.length
  evs = await run("claude-sonnet-5-5")
  assert.strictEqual(bodies.length, n + 2)
  assert.strictEqual(bodies.at(-1).thinking, undefined)
  assert.ok(evs.some((e) => e.type === "text"))
  server.close()
  console.log("PASS claude thinking via OpenAI-format gateways: summary asked, reasoning_details read, strict gateways fall back")
})().catch((e) => { console.error(e); process.exit(1) })
