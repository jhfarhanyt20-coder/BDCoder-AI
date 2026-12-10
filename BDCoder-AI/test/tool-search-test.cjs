"use strict"
require("./isolate-home.cjs") // never the real data folder
// Index: deferred tool loading with tool_search.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const llm = require("../core/llm")
const tools = require("../core/tools")
const toolindex = require("../core/tools/toolindex")
const { runLoop } = require("../core/agent/loop")
const { agentCatalog } = require("../core/subagents")
const config = require("../core/config")
const blueprint = require("../core/perm/blueprint")
const auto = require("../core/perm/auto")
const rules = require("../core/perm/rules")

const mcpTool = (name, description) => ({
  name, description, parameters: { type: "object", properties: { text: { type: "string" } } },
  perm: () => ({ tool: name, subject: "" }), paths: () => [], run: async (a) => `ran ${name} ${a.text || ""}`.trim(),
})
const MCP = [
  mcpTool("mcp__notes__ping", "Ping the notes server. Answers pong."),
  mcpTool("mcp__notes__create_note", "Create a note in the notes app."),
  mcpTool("mcp__notes__search_notes", "Search notes by text."),
]
const ON = { enabled: true, threshold: 30 }

async function main() {
  // ---- registry + permissions ----
  assert.ok(tools.byName("tool_search"), "tool_search is registered in core/tools ALL")
  assert.equal(tools.specs().some((s) => s.name === "tool_search"), false, "tool_search is not sent while nothing is deferred")
  assert.ok(blueprint.READ_TOOLS.has("tool_search"), "allowed in plan mode")
  assert.equal(blueprint.refusal("tool_search", { query: "x" }), "")
  assert.equal(auto.assess({ tool: "tool_search", subject: "github", cwd: process.cwd() }).allow, true, "Auto mode lets it run")
  assert.equal(rules.decide(rules.DEFAULT_RULES, "tool_search", "github"), "allow", "allowed by default")

  // ---- settings ----
  assert.deepEqual(toolindex.normalize(undefined, {}), { enabled: true, threshold: 30 }, "on by default, threshold 30")
  assert.deepEqual(toolindex.normalize({ enabled: false, threshold: 50 }, {}), { enabled: false, threshold: 50 })
  assert.equal(toolindex.normalize({ enabled: true }, { BDCODER_TOOL_INDEX: "off" }).enabled, false, "CLI --no-index env turns it off")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-index-"))
  try {
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ compaction: { auto: false }, other: 1 }))
    const saved = config.updateToolIndex(home, { enabled: false, threshold: 12 })
    assert.deepEqual(saved, { enabled: false, threshold: 12 })
    const doc = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
    assert.equal(doc.compaction.auto, false, "other settings are kept")
    assert.equal(doc.other, 1, "unknown keys are kept")
    assert.equal(config.toolIndexConfig(home).threshold, 12)
    assert.throws(() => config.updateToolIndex(home, { threshold: 0 }), /threshold/)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }

  // ---- threshold ----
  const few = tools.ALL.filter((t) => !t.name.startsWith("browser.")).slice(0, 20)
  const under = toolindex.plan([...few, ...MCP], {}, ON)
  assert.equal(under.on, false, "under the threshold nothing is deferred")
  assert.equal(under.deferred.length, 0)
  assert.equal(toolindex.catalogText(under), "")
  const big = [...tools.ALL, ...MCP]
  const over = toolindex.plan(big, {}, ON)
  assert.equal(over.on, true, "past the threshold the large families are deferred")
  assert.ok(over.deferred.some((t) => t.name === "mcp__notes__ping"))
  assert.ok(over.deferred.some((t) => t.name.startsWith("browser.")), "browser tools are deferred")
  assert.ok(over.deferred.some((t) => t.name === "notebook_read"), "notebook tools are deferred")
  for (const core of ["read", "write", "edit", "bash", "todowrite", "question", "webfetch", "websearch", "new_session", "plan_enter"]) {
    assert.ok(over.visible.some((t) => t.name === core), `${core} is always sent`)
  }
  assert.equal(over.active[over.active.length - 1].name, "tool_search", "tool_search is sent while tools are deferred")
  assert.equal(toolindex.plan(big, {}, { enabled: false, threshold: 30 }).on, false, "the setting turns it off")
  assert.equal(over.total, big.filter((t) => t.name !== "tool_search" && t.modelVisible !== false).length)

  // ---- catalog text ----
  const text = toolindex.catalogText(over)
  assert.match(text, /^# More tools \(Index\)/)
  assert.match(text, /- mcp__notes__ping: Ping the notes server\./)
  assert.match(text, /select:name1,name2/)
  assert.equal(text.includes("- read:"), false, "core tools are not in the catalog")

  // ---- search / select ----
  const catalog = over.catalog
  assert.deepEqual(toolindex.search("select:mcp__notes__ping,nope", catalog).tools.map((t) => t.name), ["mcp__notes__ping"])
  assert.deepEqual(toolindex.search("select:mcp__notes__ping,nope", catalog).missing, ["nope"])
  assert.equal(toolindex.search("notes search", catalog).tools[0].name, "mcp__notes__search_notes", "keywords rank name matches first")
  assert.equal(toolindex.search("", catalog).tools.length, 0)
  assert.ok(toolindex.search("browser", catalog, 3).tools.length <= 3, "max_results caps the list")

  // ---- loop: unloaded call, load, call, persistence ----
  const session = { id: "index-test", dir: path.resolve(__dirname, ".."), messages: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
  let durable = null
  const store = { get: () => session, save(value) { durable = JSON.parse(JSON.stringify(value)) } }
  const ctl = { signal: new AbortController().signal }
  const engine = { runs: new Map([[session.id, ctl]]), store, toolIndexConfig: () => ON }
  const requests = []
  const events = []
  const original = llm.stream
  try {
    llm.stream = async function* (_profile, request) {
      requests.push(request)
      const n = requests.length
      if (n === 1) yield { type: "tool_call", id: "c1", name: "mcp__notes__ping", args: { text: "hi" } }
      else if (n === 2) yield { type: "tool_call", id: "c2", name: "tool_search", args: { query: "select:mcp__notes__ping" } }
      else if (n === 3) yield { type: "tool_call", id: "c3", name: "mcp__notes__ping", args: { text: "hi" } }
      else yield { type: "text", delta: "done" }
      yield { type: "finish", reason: n < 4 ? "tool_calls" : "stop" }
    }
    await runLoop({
      session, store, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 6, engine, extraTools: () => MCP, emit: (e) => events.push(e),
    })
    const names = (r) => r.tools.map((t) => t.name)
    assert.equal(names(requests[0]).includes("mcp__notes__ping"), false, "a deferred tool's schema is not sent")
    assert.ok(names(requests[0]).includes("tool_search"))
    assert.match(requests[0].system, /- mcp__notes__ping: /, "the catalog is in the system prompt")
    const results = session.messages.filter((m) => m.role === "user").flatMap((m) => m.parts).filter((p) => p.type === "tool_result")
    const first = results.find((r) => r.id === "c1")
    assert.equal(first.isError, true)
    assert.equal(first.output.startsWith(toolindex.notLoadedMessage("mcp__notes__ping")), true, "unloaded call gets a clear message, not a provider error")
    const loadResult = results.find((r) => r.id === "c2")
    assert.match(loadResult.output, /Loaded 1 tool: mcp__notes__ping/)
    assert.match(loadResult.output, /"parameters"/, "the full schema is returned")
    assert.ok(names(requests[2]).includes("mcp__notes__ping"), "a loaded tool is sent in later requests")
    assert.equal(requests[2].system, requests[0].system, "the system prompt stays the same (prompt cache holds)")
    assert.equal(results.find((r) => r.id === "c3").output, "ran mcp__notes__ping hi")
    assert.deepEqual(durable.loadedTools, ["mcp__notes__ping"], "the loaded set is saved on the session")
    const status = events.filter((e) => e.type === "tools.index")
    assert.ok(status.length >= 1)
    assert.match(status[0].text, /^\d+ tools, \d+ deferred$/)
    assert.ok(events.some((e) => e.type === "tools.loaded" && e.names.includes("mcp__notes__ping")))

    // resume: a fresh copy from disk still has the tool loaded, and compaction does not drop it
    const resumed = { ...JSON.parse(JSON.stringify(durable)), messages: [] }
    requests.length = 0
    llm.stream = async function* (_profile, request) { requests.push(request); yield { type: "text", delta: "ok" }; yield { type: "finish", reason: "stop" } }
    await runLoop({
      session: resumed, store: { get: () => resumed, save() {} }, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 2, engine: { ...engine, runs: new Map() }, extraTools: () => MCP, emit() {},
    })
    assert.ok(requests[0].tools.some((t) => t.name === "mcp__notes__ping"), "loaded tools survive resume")

    // under the threshold / setting off: the request is exactly today's tool list
    for (const eng of [{ ...engine, toolIndexConfig: () => ({ enabled: true, threshold: 1000 }) }, { ...engine, toolIndexConfig: () => ({ enabled: false, threshold: 30 }) }, { runs: new Map(), store }]) {
      requests.length = 0
      const plain = { id: "plain", dir: session.dir, messages: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
      await runLoop({
        session: plain, store: { get: () => plain, save() {} }, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
        askPermission: async () => true, maxSteps: 2, engine: eng, extraTools: () => MCP, emit() {},
      })
      assert.deepEqual(requests[0].tools, tools.specs([...tools.ALL, ...MCP]), "unchanged tool list when Index is not active")
      assert.equal(requests[0].system.includes("More tools (Index)"), false)
    }

    // ---- subagents: their own list decides ----
    const all = [...tools.ALL, ...MCP]
    const reader = agentCatalog({ type: "read" }, all)
    assert.equal(toolindex.plan(reader, {}, ON).on, false, "a small helper list is sent whole")
    const general = agentCatalog({ type: "general" }, all)
    const helperPlan = toolindex.plan(general, {}, ON)
    assert.equal(helperPlan.on, true, "a general helper with many tools defers like the main agent")
    assert.ok(helperPlan.active.some((t) => t.name === "tool_search"))
    const child = { id: "child", dir: session.dir, messages: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
    requests.length = 0
    llm.stream = async function* (_profile, request) {
      requests.push(request)
      if (requests.length === 1) yield { type: "tool_call", id: "s1", name: "tool_search", args: { query: "notes create" } }
      else yield { type: "text", delta: "ok" }
      yield { type: "finish", reason: requests.length === 1 ? "tool_calls" : "stop" }
    }
    await runLoop({
      session: child, store: { get: () => child, save() {} }, profile: { id: "test", model: "test" }, apiKey: "", signal: ctl.signal,
      askPermission: async () => true, maxSteps: 3, engine: { ...engine, runs: new Map() }, toolCatalog: () => general.filter((t) => t.name !== "tool_search"), emit() {},
    })
    assert.ok(child.loadedTools.includes("mcp__notes__create_note"), "the helper keeps its own loaded set")
    assert.ok(requests[1].tools.some((t) => t.name === "mcp__notes__create_note"))
    assert.equal(session.loadedTools.includes("mcp__notes__create_note"), false, "the parent's set is untouched")
  } finally {
    llm.stream = original
  }
  console.log("tool-search-test: ok")
}

main().catch((error) => { console.error(error); process.exit(1) })
