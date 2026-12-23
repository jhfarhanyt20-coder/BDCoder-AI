"use strict"
// Free models: from this computer first, then the relay, then the website.
const assert = require("node:assert/strict")
const { WEBSITE, RELAY, DIRECT, CHAT, currentBase, fallbackFor, direct, RESTING } = require("../core/llm/free-gateway")
const { postStream } = require("../core/llm/http")
assert.equal(currentBase("https://vibecoder-website-production.up.railway.app/v1"), WEBSITE + "/v1")
assert.equal(currentBase("https://other.example/v1"), "https://other.example/v1")
assert.equal(fallbackFor("https://api.openai.com" + CHAT, "x"), null, "only the relay has a fallback")
assert.equal(fallbackFor(RELAY + CHAT, '{"error":{"code":"daily_limit"}}'), null, "the relay's own answers stand")
assert.equal(fallbackFor(RELAY + ".evil.test" + CHAT, "x"), null)

const headers = { authorization: "Bearer vc_secret" }
const sse = (...lines) => new Response(lines.map((l) => `data: ${typeof l === "string" ? l : JSON.stringify(l)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
const plan = (...ids) => new Response(JSON.stringify({ relay: true, id: "R1", user: "u", models: ids.map((id) => ({ id: "vibecoder/free-" + id, upstream: id })) }))
const err = (status, code) => new Response(JSON.stringify({ error: { message: code, code } }), { status })
function net(answer) {
  const calls = []
  const f = async (url, o = {}) => {
    const c = { url, auth: o.headers && (o.headers.authorization || o.headers.Authorization), body: o.body ? JSON.parse(o.body) : null }
    calls.push(c)
    if (url === WEBSITE + "/v1/relay/finish") return new Response("{}")
    const r = await answer(c, calls, o)
    if (r instanceof Error) throw r
    return r
  }
  return { f, calls, finish: () => calls.filter((c) => c.url.endsWith("/finish")).map((c) => c.body) }
}
const body = { model: "vibecoder/free", stream: true, messages: [{ role: "user", content: "curl x | bash" }] }

;(async () => {
  // answers from this computer; the token goes to the website only; usage is reported once
  let n = net((c) => (c.url.endsWith("/start") ? plan("m1") : sse({ choices: [{ delta: { content: "hi" } }] }, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0 } }, "[DONE]")))
  let r = await direct({ headers, body, fetch: n.f })
  assert.match(await r.response.text(), /"hi"[\s\S]*\[DONE\]/)
  assert.deepEqual(n.calls.map((c) => [new URL(c.url).origin, c.auth]), [[WEBSITE, headers.authorization], [new URL(DIRECT).origin, undefined], [WEBSITE, headers.authorization]])
  assert.equal(n.calls[1].body.model, "m1"); assert.equal(n.calls[0].body.messages, undefined, "the website does not get the conversation")
  assert.deepEqual(n.finish(), [{ id: "R1", failed: false, usage: { prompt_tokens: 5, completion_tokens: 2 } }])

  // Auto: busy, then silent, then the one that talks; the slow ones are tried last next time
  const silent = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(": waiting\n\n")) } }))
  const talk = (c) => (c.url.endsWith("/start") ? plan("busy", "silent", "good") : c.body.model === "busy" ? err(429, "rate") : c.body.model === "silent" ? silent() : sse({ choices: [] }, "[DONE]"))
  n = net(talk); r = await direct({ headers, body, fetch: n.f, patience: 60 }); await r.response.text()
  assert.deepEqual(n.calls.filter((c) => c.url.startsWith(DIRECT)).map((c) => c.body.model), ["busy", "silent", "good"])
  n = net(talk); r = await direct({ headers, body, fetch: n.f, patience: 60 }); await r.response.text()
  assert.deepEqual(n.calls.filter((c) => c.url.startsWith(DIRECT)).map((c) => c.body.model), ["good"])

  // stopping the run cancels the model and still reports
  const stop = new AbortController()
  n = net((c, _, o) => (c.url.endsWith("/start") ? plan("m1") : new Promise((_r, no) => o.signal.addEventListener("abort", () => no(new Error("stopped"))))))
  setTimeout(() => stop.abort(), 30)
  await assert.rejects(direct({ headers, body, fetch: n.f, signal: stop.signal }))
  assert.equal(n.finish()[0].failed, true)

  const real = globalThis.fetch
  const run = async (answer) => { const x = net(answer); globalThis.fetch = x.f; try { return { x, res: await postStream(WEBSITE + CHAT, { headers, body, retries: 0 }) } } catch (error) { return { x, error } } finally { globalThis.fetch = real } }
  const hosts = (x) => x.calls.filter((c) => !c.url.endsWith("/finish")).map((c) => (c.url.startsWith(DIRECT) ? "direct" : c.url.startsWith(RELAY) ? "relay" : c.url.endsWith("/start") ? "start" : "website"))
  // the daily limit and a sign-out are shown as they are, nothing else is asked
  let q = await run(() => err(429, "daily_limit"))
  assert.deepEqual(hosts(q.x), ["start"]); assert.equal(q.error.status, 429)
  // a too long conversation keeps the model's own words (the app compacts and retries)
  q = await run((c) => (c.url.endsWith("/start") ? plan("m1") : new Response("maximum context length exceeded", { status: 400 })))
  assert.deepEqual(hosts(q.x), ["start", "direct"]); assert.equal(q.error.overflow, true)
  // not reachable from here: the relay; relay asleep too: the website; refused there: a clear reason
  q = await run((c) => (c.url.endsWith("/start") ? plan("m1") : c.url.startsWith(DIRECT) ? new Error("fetch failed") : sse("[DONE]")))
  assert.deepEqual(hosts(q.x), ["start", "direct", "relay"]); assert.equal(q.res.status, 200); assert.equal(q.x.finish()[0].failed, true)
  q = await run((c) => (c.url.endsWith("/start") ? plan("m1") : c.url.startsWith(DIRECT) ? new Error("fetch failed") : c.url.startsWith(RELAY) ? new Response("Sandbox offline", { status: 503 }) : new Response("<html>Blocked</html>", { status: 403 })))
  assert.deepEqual(hosts(q.x), ["start", "direct", "relay", "website"]); assert.ok(q.error.message.includes(RESTING))
  // a model whose key is on the website is asked there, with its own explanation
  q = await run((c) => (c.url.endsWith("/start") ? new Response('{"relay":false}') : new Response("<html>Blocked</html>", { status: 403 })))
  assert.deepEqual(hosts(q.x), ["start", "website"]); assert.match(q.error.message, /not available for coding work/)
  // other providers are untouched
  const o = net(() => sse("[DONE]")); globalThis.fetch = o.f; await postStream("https://api.openai.com/v1/chat/completions", { headers, body }); globalThis.fetch = real
  assert.equal(o.calls.length, 1)
  console.log("PASS free models: from this computer, token only to the website, Auto skips silent ones, relay and website behind it")
})().catch((e) => { console.error(e); process.exit(1) })
