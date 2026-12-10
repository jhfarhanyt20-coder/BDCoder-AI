"use strict"
// Subagents: each agent gets its own tool list, the parent sees which agents
// exist and when to use them, "fork" passes the conversation, a model can be
// picked per helper, and several helpers in one reply run side by side.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-subsys-"))
process.env.BDCODER_HOME = home
const tools = require("../core/tools")
const { agentCatalog, conversationDigest } = require("../core/subagents")
const agents = require("../core/agents")
const { createVibe } = require("../sdk")

const names = (list) => list.map((t) => t.name)
const fake = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, perm: () => ({}), paths: () => [], run: async () => "" })
const all = [...tools.ALL, fake("mcp__docs__search"), fake("mcp__docs__write"), fake("facebook_create_post")]

// explore: only its own read-only tools, never edit/write/shell
const explore = agents.getAgent("explore", { home, dir: home })
const ex = names(agentCatalog({ definition: explore, type: "general" }, all))
for (const n of ["read", "list", "grep", "glob", "webfetch"]) assert.ok(ex.includes(n), "explore has " + n)
for (const n of ["write", "edit", "multiedit", "apply_patch", "bash", "facebook_create_post"]) assert.ok(!ex.includes(n), "explore never sees " + n)

// general: everything the parent has (MCP, connectors too)
const general = agents.getAgent("general", { home, dir: home })
const gen = names(agentCatalog({ definition: general, type: "general" }, all))
assert.ok(gen.includes("bash") && gen.includes("mcp__docs__search") && gen.includes("facebook_create_post"))

// a user's agent: tools list with a prefix pattern, and an action denied everywhere
const custom = agents.parseAgent((() => {
  const f = path.join(home, "docs-agent.md")
  fs.writeFileSync(f, "---\nname: Docs\nmode: subagent\ntools: read, grep, mcp__docs__*\n---\nAnswer from the docs.")
  return f
})(), "global")
assert.deepEqual(custom.tools, ["read", "grep", "mcp__docs__*"])
assert.deepEqual(names(agentCatalog({ definition: custom, type: "general" }, all)), ["read", "grep", "mcp__docs__search", "mcp__docs__write"])
const noShell = { tools: null, permissions: [{ action: "bash", resource: "**", effect: "deny" }] }
assert.ok(!names(agentCatalog({ definition: noShell, type: "general" }, all)).includes("bash"), "denied everywhere = not offered")
const someShell = { tools: null, permissions: [{ action: "bash", resource: "**", effect: "deny" }, { action: "bash", resource: "git status*", effect: "allow" }] }
assert.ok(names(agentCatalog({ definition: someShell, type: "general" }, all)).includes("bash"), "partly allowed stays")
// legacy types keep their sets
assert.deepEqual(names(agentCatalog({ definition: null, type: "read" }, all)).sort(), ["glob", "grep", "list", "read", "todowrite", "write"])

// looking at a helper (status/result) never asks; starting/stopping still does
const { DEFAULT_RULES, decide } = require("../core/perm/rules")
assert.equal(decide(DEFAULT_RULES, "subagent", "status"), "allow")
assert.equal(decide(DEFAULT_RULES, "subagent", "result"), "allow")
assert.equal(decide(DEFAULT_RULES, "subagent", "explore"), "ask")
assert.equal(decide(DEFAULT_RULES, "subagent", "stop"), "ask")

// fork digest: words only, newest kept, tool output left out
const digest = conversationDigest([
  { role: "user", parts: [{ type: "text", text: "Build a login page" }] },
  { role: "assistant", parts: [{ type: "text", text: "I will use React." }, { type: "tool_call", name: "read" }] },
  { role: "user", parts: [{ type: "tool_result", output: "SECRET FILE BODY" }] },
])
assert.ok(digest.includes("User: Build a login page") && digest.includes("Assistant: I will use React.") && !digest.includes("SECRET FILE BODY"))
const long = conversationDigest(Array.from({ length: 50 }, (_, i) => ({ role: "user", parts: [{ type: "text", text: `message ${i} ` + "x".repeat(400) }] })), 3000)
assert.ok(long.includes("message 49") && !long.includes("message 0 "), "newest kept when long")

;(async () => {
  const vibe = createVibe({ permission: "allow" })
  const engine = vibe.engine
  try {
    // the parent's tool lists the agents and the new options
    const tool = engine.subagentTool(home)
    assert.ok(tool.description.includes("- explore (Scout)") && tool.description.includes("Start several in ONE reply"))
    assert.ok(tool.parameters.properties.context && tool.parameters.properties.model)

    const ready = engine.listProfiles().find((p) => !p.group) || engine.listProfiles()[0]
    const parent = engine.createSession({ dir: home, profile: ready.id })
    parent.messages.push({ role: "user", parts: [{ type: "text", text: "We decided on port 8080." }] })
    engine.store.save(parent)
    // unknown model: clear error, nothing started
    assert.throws(() => engine.subagents.create({ sessionId: parent.id, agent: "explore", task: "x", model: "nope/none", background: true }), /Unknown model "nope\/none"/)
    // fork: the child's first message carries the conversation, then the task
    const r = engine.subagents.create({ sessionId: parent.id, agent: "explore", task: "Check the port", context: "fork", background: true })
    const child = engine.store.get(r.childSessionId)
    assert.equal(child.subagentContext, "fork")
    assert.ok(child.messages[0].parts[0].subagentContext && child.messages[0].parts[0].text.includes("port 8080"))
    assert.equal(child.messages[0].parts[1].text, "Check the port")
    engine.subagents.stop(r.id)
    const plain = engine.subagents.create({ sessionId: parent.id, agent: "explore", task: "Only this", background: true })
    assert.equal(engine.store.get(plain.childSessionId).messages[0].parts.length, 1, "fresh = only the brief")
    engine.subagents.stop(plain.id)

    const loop = fs.readFileSync(path.join(__dirname, "../core/agent/loop.js"), "utf8")
    assert.ok(loop.includes('"diagnostics", "subagent"]'), "several helpers in one reply run side by side")
    assert.ok(loop.includes('typeof toolCatalog === "function" ? toolCatalog()'), "a helper's own tool list replaces the default")
    assert.ok(fs.readFileSync(path.join(__dirname, "../core/subagents/index.js"), "utf8").includes("toolCatalog: extraTools"))
    console.log("PASS subagent system: per-agent tools, agent menu, fork context, per-helper model, parallel helpers")
  } finally {
    await new Promise((r) => setTimeout(r, 200))
    fs.rmSync(home, { recursive: true, force: true })
    process.exit(0)
  }
})().catch((e) => { console.error(e); process.exit(1) })
