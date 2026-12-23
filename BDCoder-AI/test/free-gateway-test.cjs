"use strict"
// Free models: the relay is asked first; when its host cannot deliver, the website is.
const assert = require("node:assert/strict")
const { WEBSITE, RELAY, currentBase, fallbackFor, RESTING } = require("../core/llm/free-gateway")
const { postStream } = require("../core/llm/http")
assert.equal(currentBase(WEBSITE + "/v1"), RELAY + "/v1")
assert.equal(currentBase("https://vibecoder-website-production.up.railway.app/v1"), RELAY + "/v1")
assert.equal(currentBase("https://other.example/v1"), "https://other.example/v1")
assert.equal(fallbackFor("https://api.openai.com/v1/chat/completions", "x"), null, "only the relay has a fallback")
assert.equal(fallbackFor(RELAY + "/v1/chat/completions", '{"error":{"code":"daily_limit"}}'), null, "the relay's own answers stand")
assert.equal(fallbackFor(RELAY + ".evil.test/v1", "x"), null)
;(async () => {
  const real = globalThis.fetch
  const run = async (answers) => {
    const asked = []
    globalThis.fetch = async (url) => { asked.push(new URL(url).origin); const a = answers[asked.length - 1]; if (a instanceof Error) throw a; return new Response(a[1], { status: a[0] }) }
    try { return { asked, res: await postStream(RELAY + "/v1/chat/completions", { body: {}, retries: 0 }) } } catch (error) { return { asked, error } }
  }
  for (const bad of [[503, "Sandbox offline"], [409, '{"error":"machine_cooldown"}'], new Error("fetch failed")]) {
    const r = await run([bad, [200, "ok"]])
    assert.deepEqual(r.asked, [RELAY, WEBSITE]); assert.equal(r.res.status, 200)
  }
  const blocked = await run([[503, "Sandbox offline"], [403, "<html>Blocked</html>"]])
  assert.ok(blocked.error.message.includes(RESTING), "a clear reason instead of a web page")
  const limit = await run([[429, '{"error":{"message":"Daily free limit reached","code":"daily_limit"}}']])
  assert.equal(limit.asked.length, 1); assert.equal(limit.error.status, 429)
  globalThis.fetch = real
  console.log("PASS free gateway: relay first, website when the relay sleeps, clear message, limits kept")
})().catch((e) => { console.error(e); process.exit(1) })
