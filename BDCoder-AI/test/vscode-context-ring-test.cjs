"use strict"
// The VS Code panel shows the app's context ring: the engine measures how full
// the chat's context window is (latest step's tokens against the model's
// window) and sends it with the chat and after every step.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-ring-"))
process.env.BDCODER_HOME = home
const { createVibe } = require("../sdk")
const { contextUsage } = require("../core/bridge/agent")
const root = path.join(__dirname, "..")

;(async () => {
  const engine = createVibe({ permission: "allow" }).engine
  try {
    const p = engine.listProfiles().find((x) => Number(x.contextLimit) > 0)
    assert.ok(p, "a profile with a context window")
    const s = engine.createSession({ dir: home, profile: p.id })
    // empty chat: nothing used yet, the window is known
    let c = contextUsage(engine, s.id)
    assert.equal(c.used, 0)
    assert.equal(c.limit, Number(p.contextLimit))
    assert.equal(c.level, "ok")

    // a step that read 30% of the window
    const input = Math.round(Number(p.contextLimit) * 0.28)
    s.messages.push({ role: "user", parts: [{ type: "text", text: "hi" }] })
    s.messages.push({ role: "assistant", parts: [{ type: "text", text: "hello" }], usage: { input, output: Math.round(Number(p.contextLimit) * 0.02), reasoning: 0, cache: { read: 0, write: 0 } }, model: { providerID: p.id, id: p.model } })
    s.usage = { ...(s.usage || {}), totalInput: input, totalOutput: 10, totalCost: 0.0123 }
    engine.store.save(s)
    c = contextUsage(engine, s.id)
    assert.ok(c.used >= input && c.pct >= 28 && c.pct <= 31, `pct ${c.pct}`)
    assert.equal(c.level, "ok")
    assert.equal(c.cost, 0.0123)
    assert.equal(c.last.input, input)

    // near full: warn, then crit
    s.messages.push({ role: "assistant", parts: [{ type: "text", text: "x" }], usage: { input: Math.round(Number(p.contextLimit) * 0.75), output: 0 } })
    engine.store.save(s)
    assert.equal(contextUsage(engine, s.id).level, "warn")
    s.messages.push({ role: "assistant", parts: [{ type: "text", text: "y" }], usage: { input: Math.round(Number(p.contextLimit) * 0.95), output: 0 } })
    engine.store.save(s)
    assert.equal(contextUsage(engine, s.id).level, "crit")
    // a summary checkpoint starts a fresh window
    s.messages.push({ role: "user", summary: true, parts: [{ type: "text", text: "summary" }] })
    engine.store.save(s)
    assert.equal(contextUsage(engine, s.id).used, 0)

    // the share of the window at which it is compacted travels along, and the panel can change it
    assert.deepEqual(contextUsage(engine, s.id).compact, { auto: true, percent: 0, softLimit: 160000 })
    require(path.join(root, "core/bridge/settings.js")).writeSetting({ home, engine }, "compaction.percent", 70)
    assert.equal(contextUsage(engine, s.id).compact.percent, 70)
    assert.match(fs.readFileSync(path.join(root, "ide/vscode/lib/panel.js"), "utf8"), /id="ctxAt"[\s\S]*case "setCompactAt"[^\n]*compaction\.percent/)

    // wiring: open/model carry it, every step pushes it, the panel draws it
    const agent = fs.readFileSync(path.join(root, "core/bridge/agent.js"), "utf8")
    assert.ok(agent.includes("context: contextUsage(engine, s),"), "opening a chat sends the ring")
    assert.ok(/ev\.type === "usage" \|\| ev\.type === "done" \|\| ev\.type === "compaction\.end"[\s\S]{0,160}type: "context\.usage"/.test(agent), "every step and the run end push it")
    const html = fs.readFileSync(path.join(root, "ide/vscode/lib/panel.js"), "utf8")
    assert.ok(html.includes('id="ctx"') && html.includes('id="ctxArc"') && html.includes('id="ctxMenu"'))
    const chat = fs.readFileSync(path.join(root, "ide/vscode/media/chat.js"), "utf8")
    assert.ok(chat.includes('m.event.type === "context.usage"') && chat.includes("function renderCtx()"))
    assert.ok(fs.readFileSync(path.join(root, "ide/vscode/media/chat.css"), "utf8").includes(".ctx-btn.crit .ctx-arc"))
    console.log("PASS VS Code context ring: measured like the app, sent with the chat and after every step, drawn in the panel")
  } finally {
    await new Promise((r) => setTimeout(r, 100))
    fs.rmSync(home, { recursive: true, force: true })
    process.exit(0)
  }
})().catch((e) => { console.error(e); process.exit(1) })
