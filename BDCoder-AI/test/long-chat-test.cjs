"use strict"
// Long chats stay light: old tool output is sent shortened, the chat gets a
// checkpoint at the soft limit (once, not at every step), long waits go to the
// background, and a refused web search finds another way.
require("./isolate-home.cjs")
process.env.BDCODER_VERIFY_GUARD = "off"
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const { leanHistory, KEEP_TOKENS, STEP_TOKENS } = require("../core/agent/lean-history")
const compaction = require("../core/agent/compaction")
const config = require("../core/config")
const usage = require("../renderer/usage.js")
const { isLongWait } = require("../core/tools/shell")
const ws = require("../core/tools/websearch")
const llm = require("../core/llm")
const focus = require("../core/agent/focus")
const { runLoop } = require("../core/agent/loop")

const pair = (i, name, output) => [
  { role: "assistant", parts: [{ type: "tool_call", id: "c" + i, name, args: { path: i + ".txt", content: "x".repeat(3000) } }] },
  { role: "user", parts: [{ type: "tool_result", id: "c" + i, name, output }] },
]
const chat = [{ role: "user", parts: [{ type: "text", text: "the wish ".repeat(400) }] }]
for (let i = 0; i < 40; i++) chat.push(...pair(i, i === 1 ? "skill" : "read", `BEGIN${i} ` + "word ".repeat(2000) + `END${i}`))
const before = JSON.stringify(chat)
const lean = leanHistory(chat, { limit: 1e6 })
assert.equal(JSON.stringify(chat), before, "the saved chat is never touched")
assert.equal(lean[0], chat[0], "the user's words stay whole")
assert.match(lean[2].parts[0].output, /^BEGIN0 [\s\S]*left out here; read the file again[\s\S]*END0$/)
assert.ok(lean[2].parts[0].output.length < 1000)
assert.equal(lean[4], chat[4], "a skill's instructions stay whole")
assert.equal(lean[1], chat[1], "calls stay whole")
assert.equal(lean.at(-1), chat.at(-1))
const size = (list) => compaction.messagesTokens ? compaction.messagesTokens(list) : JSON.stringify(list).length
assert.ok(size(lean) < size(chat) * 0.75)
// the start of the request changes only now and then (prompt cache)
let moves = 0, last = ""
for (let n = 3; n <= chat.length; n += 2) { const s = JSON.stringify(leanHistory(chat.slice(0, n), { limit: 1e6 }).slice(0, n - 2)); if (last && !s.startsWith(last.slice(0, -1))) moves++; last = JSON.stringify(leanHistory(chat.slice(0, n), { limit: 1e6 })) }
assert.ok(moves > 0 && moves <= 6, "moves " + moves)
assert.ok(KEEP_TOKENS && STEP_TOKENS)
console.log("PASS old output is sent shortened, in big steps")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-long-"))
assert.equal(config.readConfig(home).compaction.softLimit, 160000)
assert.equal(config.updateCompaction(home, { softLimit: 0 }).softLimit, 0)
assert.equal(config.readConfig(home).compaction.softLimit, 0)
assert.equal(usage.autoCompactAt(1048576), 160000)
// the user's own share of the window; the app's number and the engine's agree
assert.equal(config.updateCompaction(home, { percent: 60 }).percent, 60)
assert.equal(config.updateCompaction(home, { percent: 5 }).percent, 20)
assert.equal(config.updateCompaction(home, { percent: 0 }).percent, 0)
{
  const { needsCompaction } = require("../core/agent/compaction")
  const at = (used, cfg) => needsCompaction({ system: "", messages: [{ role: "user", parts: [{ type: "text", text: "word ".repeat(60000) }] }], toolSpecs: [], lastInput: used, profile: { contextLimit: 200000, maxOutput: 8000 }, config: cfg })
  assert.ok(!at(110000, { percent: 60, softLimit: 160000 }) && at(121000, { percent: 60, softLimit: 160000 }), "at 60% of 200,000")
  assert.ok(!at(121000, { percent: 0, softLimit: 160000 }), "automatic stays as it was")
  assert.equal(usage.autoCompactAt(200000, 160000, 60), 120000)
}
assert.ok(usage.autoCompactAt(1048576, 0) > 800000)
assert.ok(!usage.shouldAutoCompact(300000, 1048576), "opening an old long chat never replaces it")
assert.ok(usage.autoCompactAt(128000) < 128000)

for (const c of ["Start-Sleep -Seconds 90; Get-Content a", "for($i=0;$i -lt 60;$i++){ Start-Sleep 2 }", "until curl x; do sleep 5; done", "sleep 30; ls; sleep 30"]) assert.ok(isLongWait(c), c)
for (const c of ["Start-Sleep 40; ls", "npm test", "Start-Sleep -Milliseconds 500; ls", "node sleepy.js 900"]) assert.ok(!isLongWait(c), c)

;(async () => {
  // one request, very many steps, a model with a huge window
  const session = { id: "long", dir: home, messages: [{ role: "user", parts: [{ type: "text", text: "old question" }] }, { role: "assistant", parts: [{ type: "text", text: "old answer" }] }, { role: "user", parts: [{ type: "text", text: "BUILD THE PLAYER" }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  const ctl = { signal: new AbortController().signal }
  const store = { get: () => session, save() {} }
  const original = llm.stream
  let steps = 0, summaries = 0, biggest = 0
  llm.stream = async function* (_p, request) {
    if (!request.tools || !request.tools.length) {
      summaries++
      if (badSummary) throw new Error("model is down")
      yield { type: "text", delta: "## Objective\n- build the player\n\n## Work State\n### Active\n- step\n\n## Next Move\n1. go on" }
    } else {
      steps++
      biggest = Math.max(biggest, compaction.requestTokens("", request.messages, []))
      assert.match(JSON.stringify(request.messages), /BUILD THE PLAYER/, "the current request is always there")
      if (steps < 60) yield { type: "tool_call", id: "w" + steps, name: "write", args: { path: `f${steps}.txt`, content: "text " + steps + " ".repeat(1) + "lorem ipsum ".repeat(1500) } }
      else yield { type: "text", delta: "Done." }
    }
    yield { type: "finish", reason: "stop" }
  }
  let badSummary = false
  const events = []
  const first = { ...session, messages: session.messages.slice(), usage: { ...session.usage } }
  try {
    await runLoop({ session, store, profile: { id: "t", model: "t", contextLimit: 1000000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 80, engine: { runs: new Map([[session.id, ctl]]), store }, compactionConfig: { auto: true, softLimit: 60000, keep: { tokens: 0 } }, emit: (e) => events.push(e) })
    assert.equal(steps, 60)
    assert.ok(biggest < 90000, "the model never gets much more than the limit: " + biggest)
    assert.equal(session.messages.length, 3 + 59 * 2 + 1, "the saved chat is complete")
    assert.equal(session.messages[0].parts[0].text, "old question")
    assert.ok(!events.some((e) => e.type === "compaction.start") && events.some((e) => e.type === "notice"))
    const good = summaries
    // rewind: the summary covers messages that are gone, so it is not used
    assert.ok(focus.view(session).length < session.messages.length)
    const back = { ...session, messages: [...session.messages.slice(0, 5), ...session.messages.slice(-4)] }
    assert.equal(focus.view(back), back.messages)
    // the summary model fails: the run goes on
    badSummary = true; steps = 0
    const second = { ...first, id: "long2" }
    await runLoop({ session: second, store: { get: () => second, save() {} }, profile: { id: "t", model: "t", contextLimit: 1000000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 80, engine: { runs: new Map([[second.id, ctl]]), store }, compactionConfig: { auto: true, softLimit: 60000, keep: { tokens: 0 } }, emit() {} })
    assert.equal(second.messages.at(-1).parts[0].text, "Done.")
    assert.equal(second.focus, undefined)
    summaries = good
  } finally { llm.stream = original }
  assert.equal(steps, 60)
  assert.ok(summaries >= 2 && summaries <= 12, "shortened now and then, not at every step: " + summaries)
  assert.equal(session.messages.at(-1).parts[0].text, "Done.")
  console.log(`PASS a long run is shortened ${summaries} times in 60 steps and keeps the request`)

  // web search
  const answer = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) })
  const asked = []
  ws._internal.setFetch(async (url) => {
    asked.push(new URL(url).hostname)
    if (/duckduckgo/.test(url)) return { ok: true, status: 202, text: async () => "anomaly-modal" }
    if (/stackexchange/.test(url)) return answer({ items: [{ title: "How to &quot;x&quot;", link: "https://stackoverflow.com/q/1", is_answered: true, score: 4, tags: ["a"] }] })
    if (/api\.github/.test(url)) return answer({ items: [{ full_name: "a/b", html_url: "https://github.com/a/b", description: "tool", stargazers_count: 5, pushed_at: "2026-01-02T00:00:00Z" }] })
    if (/wikipedia/.test(url)) throw new Error("down")
    return answer({ hits: [{ title: "News", url: "https://example.com/n", created_at: "2026-01-01T00:00:00Z", points: 3 }] })
  })
  try {
    let r = await ws.search({ query: "x" }, { home })
    assert.deepEqual(r.results.map((x) => x.url), ["https://stackoverflow.com/q/1", "https://github.com/a/b", "https://example.com/n"])
    assert.match(ws.format(r), /open sources[\s\S]*How to "x"[\s\S]*not the whole web/)
    asked.length = 0
    r = await ws.search({ query: "x", site: "github.com" }, { home })
    assert.deepEqual(r.results.map((x) => x.url), ["https://github.com/a/b"])
    assert.ok(!asked.includes("hn.algolia.com"))
    await assert.rejects(ws.search({ query: "x", site: "example.org" }, { home }), /human check/)
  } finally { ws._internal.setFetch(null) }
  console.log("PASS a refused web search uses the open sources and says so")
})().then(() => 0, (e) => { console.error(e); return 1 }).then((code) => { try { fs.rmSync(home, { recursive: true, force: true }) } catch {} process.exit(code) })
