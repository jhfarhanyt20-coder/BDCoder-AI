"use strict"
// A site that turns a plain fetch away (403 and friends) is read in the
// built-in browser instead, like a person would; without a browser the
// answer says how.
const assert = require("node:assert/strict")
const http = require("node:http")
const { webfetch, _internal } = require("../core/tools/web")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }

{
  const { blockedFetch } = _internal
  for (const s of [401, 403, 429, 503]) assert.equal(blockedFetch(s, ""), true, `${s} counts as blocked`)
  assert.equal(blockedFetch(200, "<html><head><title>Just a moment...</title>"), true, "a bot-check page counts as blocked")
  assert.equal(blockedFetch(200, "<html><head><title>FPS guide</title>"), false)
  assert.equal(blockedFetch(404, ""), false, "not found is not blocked")
  ok("webfetch: knows a blocked fetch (403/401/429/503, bot check) from a normal page")
}

async function main() {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === "/fine" ? 200 : 403, { "content-type": "text/html" })
    res.end(req.url === "/fine" ? "<html><head><title>ok</title></head><body><p>plain page</p></body></html>" : "<html><head><title>Access denied</title></head><body>blocked</body></html>")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const calls = []
    const engine = {
      browserCreateTab: async ({ url }) => { calls.push(["open", url]); return { ok: true, data: { tabID: "t1", url, title: "How to enable high FPS" } } },
      browserWait: async () => { calls.push(["wait"]); return { ok: true } },
      browserEvaluate: async () => ({ ok: true, data: { result: "How to enable high FPS on BlueStacks 5\nOpen Settings > Performance" } }),
      browserSnapshot: async () => ({ ok: true, data: { snapshot: "unused" } }),
    }
    let out = await webfetch.run({ url: base + "/support" }, { engine })
    assert.match(out, /HTTP 403 for a plain fetch \(the site blocks bots\), so it was opened in the built-in browser/)
    assert.match(out, /Open Settings > Performance/, "the page text comes from the browser")
    assert.deepEqual(calls[0], ["open", base + "/support"])
    // no browser here (plain CLI): the answer says what to do
    out = await webfetch.run({ url: base + "/support" }, {})
    assert.match(out, /blocks plain fetching \(bots\)\. Open it in the built-in browser instead \(browser\.tabs\.open/)
    // a normal page is fetched as before, the browser is not touched
    calls.length = 0
    out = await webfetch.run({ url: base + "/fine" }, { engine })
    assert.match(out, /^HTTP 200/)
    assert.equal(calls.length, 0)
    ok("webfetch: a 403 page is read in the built-in browser; plain pages unchanged; clear advice without a browser")
  } finally { server.close() }
  console.log(`webfetch-browser: ${passed} passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
