"use strict"
// Beacon (websearch): parsing, backends, keys, fallback, timeout, permission,
// CLI and Settings wiring. The network is always mocked.
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-websearch-"))
process.env.BDCODER_HOME = home
for (const k of ["BRAVE_SEARCH_API_KEY", "TAVILY_API_KEY", "SERPER_API_KEY", "EXA_API_KEY"]) delete process.env[k]

const root = path.join(__dirname, "..")
const ws = require("../core/tools/websearch")
const { setFetch, parseDdgHtml, parseDdgLite } = ws._internal
const src = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n")

const DDG_HTML = `<html><body>
<div class="result results_links results_links_deep result--ad"><div class="links_main"><a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=x">Sponsored thing</a></div></div>
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fen%2Fblog%2Frelease%2Fv22.0.0&amp;rut=abc">Node.js 22 is now available! &amp; more</a></h2>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Node.js <b>22</b> ships require(esm) &#8212; and more.</a>
</div></div>
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
<h2 class="result__title"><a rel="nofollow" class="result__a" href="https://github.com/nodejs/node/releases">Releases · nodejs/node</a></h2>
<a class="result__snippet" href="https://github.com/nodejs/node/releases">Node.js JavaScript runtime.</a>
</div></div>
</body></html>`

const DDG_LITE = `<table><tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa" class='result-link'>Example A</a></td></tr>
<tr><td class='result-snippet'>First <b>snippet</b></td></tr>
<tr><td><a rel="nofollow" href="https://example.org/b" class='result-link'>Example B</a></td></tr>
<tr><td class='result-snippet'>Second snippet</td></tr></table>`

function response(status, body, json) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (json ? JSON.stringify(body) : String(body)),
    json: async () => body,
  }
}
let calls = []
function mock(handler) {
  calls = []
  setFetch(async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  })
}

const tests = []
const test = (name, fn) => tests.push([name, fn])

test("DuckDuckGo HTML page parses (redirects, entities, ads skipped)", () => {
  const r = parseDdgHtml(DDG_HTML)
  assert.equal(r.length, 2)
  assert.equal(r[0].url, "https://nodejs.org/en/blog/release/v22.0.0")
  assert.equal(r[0].title, "Node.js 22 is now available! & more")
  assert.equal(r[0].snippet, "Node.js 22 ships require(esm) — and more.")
  assert.equal(r[1].url, "https://github.com/nodejs/node/releases")
})

test("DuckDuckGo lite page parses", () => {
  const r = parseDdgLite(DDG_LITE)
  assert.deepEqual(r.map((x) => x.url), ["https://example.org/a", "https://example.org/b"])
  assert.equal(r[0].snippet, "First snippet")
})

test("keyless default: DuckDuckGo with site, recency and count", async () => {
  mock(() => response(200, DDG_HTML))
  const res = await ws.search({ query: "node 22", count: 1, site: "https://nodejs.org/x", recency: "week" }, { home })
  assert.equal(res.backend, "duckduckgo")
  assert.equal(res.results.length, 1)
  const u = new URL(calls[0].url)
  assert.equal(u.hostname, "html.duckduckgo.com")
  assert.equal(u.searchParams.get("q"), "node 22 site:nodejs.org")
  assert.equal(u.searchParams.get("df"), "w")
  const text = ws.format(res)
  assert.match(text, /^Search results for "node 22" \(site nodejs\.org, past week\) via DuckDuckGo:/)
  assert.match(text, /\n1\. Node\.js 22 is now available! & more\n   https:\/\/nodejs\.org\/en\/blog\/release\/v22\.0\.0\n   Node\.js 22 ships/)
})

test("empty HTML page falls back to the lite page", async () => {
  mock((url) => (url.includes("html.duckduckgo") ? response(200, "<html>nothing</html>") : response(200, DDG_LITE)))
  const res = await ws.search({ query: "example" }, { home })
  assert.equal(calls.length, 2)
  assert.match(calls[1].url, /lite\.duckduckgo\.com/)
  assert.equal(res.results[0].title, "Example A")
})

test("DuckDuckGo's human check is reported (never bypassed) with what to do", async () => {
  mock(() => response(202, '<form id="challenge-form"><div class="anomaly-modal">bots use DuckDuckGo too</div></form>'))
  await assert.rejects(ws.search({ query: "anything" }, { home }), /DuckDuckGo did not give results to an automated search right now \(it showed a human check\)\. Add a key for Brave Search/)
  assert.equal(calls.filter((c) => /duckduckgo/.test(c.url)).length, 2, "DuckDuckGo: html then lite, nothing more")
  assert.ok(calls.every((c) => !c.init.method || c.init.method === "GET"))
})

test("count is capped at 10, bad input is refused clearly", async () => {
  assert.equal(ws.normalizeQuery({ query: "x", count: 50 }).count, 10)
  assert.equal(ws.normalizeQuery({ query: "x" }).count, 5)
  await assert.rejects(ws.search({ query: "  " }, { home }), /Give a search query/)
  await assert.rejects(ws.search({ query: "x", recency: "decade" }, { home }), /recency must be one of day, week, month, year/)
})

test("timeout gives a clear message", async () => {
  setFetch((url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))))
  await assert.rejects(ws.search({ query: "slow" }, { home, timeoutMs: 40 }), /Web search failed: The search timed out after 0 s\./)
})

test("a picked backend without a key uses DuckDuckGo and says so", async () => {
  ws.setBackend("brave", home)
  mock(() => response(200, DDG_HTML))
  const res = await ws.search({ query: "x" }, { home })
  assert.equal(res.backend, "duckduckgo")
  assert.match(res.note, /Brave Search has no key, so DuckDuckGo was used/)
  const st = ws.status(home)
  assert.equal(st.picked, "brave")
  assert.equal(st.active, "duckduckgo")
})

test("keys are saved in the encrypted key store, never in plain text on Windows", () => {
  ws.setKey("brave", "brave-test-key-123", home)
  const auth = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"))
  assert.ok(auth["websearch:brave"], "stored under websearch:brave")
  if (process.platform === "win32") assert.notEqual(auth["websearch:brave"], "brave-test-key-123")
  assert.equal(ws.hasKey("brave", home), true)
  assert.equal(ws.getKey("brave", home), "brave-test-key-123")
  assert.equal(ws.status(home).active, "brave")
  assert.ok(!JSON.stringify(ws.status(home)).includes("brave-test-key-123"), "status never carries the key")
  assert.throws(() => ws.setKey("duckduckgo", "x", home), /does not take a key/)
  assert.throws(() => ws.setBackend("altavista", home), /Unknown search backend/)
})

test("Brave Search request and parsing", async () => {
  mock(() => response(200, { web: { results: [{ title: "<strong>Brave</strong> hit", url: "https://a.example/1", description: "desc &amp; more" }] } }, true))
  const res = await ws.search({ query: "q1", count: 3, recency: "day" }, { home })
  assert.equal(res.backend, "brave")
  const u = new URL(calls[0].url)
  assert.equal(u.hostname, "api.search.brave.com")
  assert.equal(u.searchParams.get("count"), "3")
  assert.equal(u.searchParams.get("freshness"), "pd")
  assert.equal(calls[0].init.headers["x-subscription-token"], "brave-test-key-123")
  assert.deepEqual(res.results[0], { title: "Brave hit", url: "https://a.example/1", snippet: "desc & more" })
})

test("a failing keyed backend falls back to DuckDuckGo with a note", async () => {
  mock((url) => (url.includes("brave.com") ? response(401, "bad key") : response(200, DDG_HTML)))
  const res = await ws.search({ query: "q" }, { home })
  assert.equal(res.backend, "duckduckgo")
  assert.match(res.note, /Brave Search failed \(Brave Search answered HTTP 401\. The key was refused/)
})

test("Tavily, Serper and Exa requests (keys from env vars)", async () => {
  process.env.TAVILY_API_KEY = "tv-key"
  process.env.SERPER_API_KEY = "sp-key"
  process.env.EXA_API_KEY = "ex-key"
  try {
    mock(() => response(200, { results: [{ title: "T", url: "https://t.example", content: "tav" }] }, true))
    let res = await ws.search({ query: "a", count: 2, site: "t.example", recency: "month" }, { home, backend: "tavily" })
    let body = JSON.parse(calls[0].init.body)
    assert.equal(calls[0].url, "https://api.tavily.com/search")
    assert.equal(calls[0].init.headers.authorization, "Bearer tv-key")
    assert.deepEqual([body.query, body.max_results, body.include_domains[0], body.time_range], ["a", 2, "t.example", "month"])
    assert.equal(res.results[0].snippet, "tav")

    mock(() => response(200, { organic: [{ title: "S", link: "https://s.example", snippet: "ser" }] }, true))
    res = await ws.search({ query: "b", site: "s.example", recency: "year" }, { home, backend: "serper" })
    body = JSON.parse(calls[0].init.body)
    assert.equal(calls[0].init.headers["x-api-key"], "sp-key")
    assert.deepEqual([body.q, body.num, body.tbs], ["b site:s.example", 5, "qdr:y"])
    assert.equal(res.results[0].url, "https://s.example")

    mock(() => response(200, { results: [{ title: "E", url: "https://e.example", highlights: ["hl"] }] }, true))
    res = await ws.search({ query: "c", recency: "day" }, { home, backend: "exa", now: Date.UTC(2026, 0, 2) })
    body = JSON.parse(calls[0].init.body)
    assert.equal(calls[0].init.headers["x-api-key"], "ex-key")
    assert.equal(body.startPublishedDate, "2026-01-01T00:00:00.000Z")
    assert.equal(res.results[0].snippet, "hl")
  } finally {
    delete process.env.TAVILY_API_KEY
    delete process.env.SERPER_API_KEY
    delete process.env.EXA_API_KEY
  }
})

test("tool is registered, read-only and allowed by default", async () => {
  const tools = require("../core/tools")
  const t = tools.byName("websearch")
  assert.ok(t, "websearch in ALL")
  assert.deepEqual(t.parameters.required, ["query"])
  assert.ok(tools.specs().some((s) => s.name === "websearch"))
  assert.ok(tools.byName("webfetch"), "webfetch is still there")
  const { DEFAULT_RULES, decide } = require("../core/perm/rules")
  const perm = t.perm({ query: "how to rm -rf / safely" })
  assert.equal(perm.tool, "websearch")
  assert.equal(decide(DEFAULT_RULES, perm.tool, perm.subject), "allow")
  // backward compatible: webfetch still answers Google search URLs from DuckDuckGo
  assert.match(src("core/tools/web.js"), /async function trySearchFetch\(u, ctl\)/)
  ws.setBackend("duckduckgo", home)
  mock(() => response(200, DDG_HTML))
  const out = await t.run({ query: "node" }, { cwd: home })
  assert.match(out, /via DuckDuckGo/)
  assert.match(src("core/agents/index.js"), /"webfetch", "websearch", "notebook_read"/)
})

test("engine asks nothing for websearch", async () => {
  const { createVibe } = require("../sdk")
  const engine = createVibe({ permission: "ask" }).engine
  const p = engine.listProfiles()[0]
  const s = engine.createSession({ dir: home, profile: p.id })
  const ask = engine._ask(s, new AbortController().signal, () => {})
  assert.equal(await ask({ tool: "websearch", subject: "anything" }), true)
  assert.equal(engine.pending.size, 0)
})

test("CLI: bdcoder search, backend and status", async () => {
  const { runCommand, HELP, COMMANDS } = require("../cli/actions")
  assert.ok(COMMANDS.includes("search"))
  assert.match(HELP, /bdcoder search "<query>"/)
  let text = ""
  const out = { write: (s) => (text += s) }
  ws.setBackend("duckduckgo", home)
  mock(() => response(200, DDG_HTML))
  await runCommand({ vibe: {}, flags: {}, dir: home, home, out }, ["search", "node", "22", "--count", "1", "--site=nodejs.org"])
  assert.match(text, /Search results for "node 22" \(site nodejs\.org\) via DuckDuckGo/)
  assert.equal(new URL(calls[0].url).searchParams.get("q"), "node 22 site:nodejs.org")
  text = ""
  await runCommand({ vibe: {}, flags: {}, dir: home, home, out }, ["search", "backend", "tavily"])
  assert.equal(ws.loadSettings(home).backend, "tavily")
  assert.match(text, /Web search: DuckDuckGo \(picked Tavily, which has no key yet\)/)
  text = ""
  await runCommand({ vibe: {}, flags: { json: true }, dir: home, home, out }, ["search", "status"])
  assert.equal(JSON.parse(text).picked, "tavily")
  await runCommand({ vibe: {}, flags: {}, dir: home, home, out }, ["search", "key", "rm", "brave"])
  assert.equal(ws.hasKey("brave", home), false)
  await assert.rejects(runCommand({ vibe: {}, flags: {}, dir: home, home, out }, ["search", "key", "duckduckgo"]), /usage: bdcoder search key/)
})

test("Settings → Browser Use shows the active backend and takes a key", () => {
  const html = src("renderer/index.html")
  for (const id of ["websearch-active", "websearch-backend", "websearch-key", "btn-websearch-save", "btn-websearch-remove", "websearch-note"]) assert.ok(html.includes(`id="${id}"`), id)
  assert.ok(!html.includes("There is no separate search tool"), "old text replaced")
  assert.ok(/id="websearch-key" type="password"/.test(html), "key field is a password field")
  const features = src("renderer/app/features.js")
  assert.match(features, /async function loadWebSearch\(\)/)
  assert.match(features, /void loadWebSearch\(\)\.catch/)
  assert.match(src("electron/preload.cjs"), /webSearchStatus: call\("webSearchStatus"\),\n  webSearchSet: call\("webSearchSet"\),/)
  const backend = src("electron/backend.cjs")
  assert.match(backend, /"webSearchStatus","webSearchSet"/)
  assert.match(backend, /webSearchSet: async \(a = \{\}\) => \{/)
})

;(async () => {
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      await fn()
    } catch (e) {
      failed++
      console.error(`FAIL websearch: ${name}\n`, e)
    }
  }
  setFetch(null)
  if (failed) process.exit(1)
  console.log(`PASS websearch: ${tests.length} checks (DuckDuckGo html/lite, Brave, Tavily, Serper, Exa, keys, fallback, timeout, permission, CLI, Settings)`)
  process.exit(0)
})()
