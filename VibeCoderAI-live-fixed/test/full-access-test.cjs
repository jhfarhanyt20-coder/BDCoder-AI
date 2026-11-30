// Full Access on a chat: no permission prompt for any non-critical request,
// including forced asks (commands with $( ) blocks) and tools outside the five
// basic actions. Critical prompts, deny rules and Ask mode are unchanged.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { Engine } = require("../core/engine")

;(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-full-"))
  const engine = new Engine({ home })
  const signal = new AbortController().signal
  const asked = []
  const emit = (ev) => { if (ev.type === "permission.ask") asked.push(ev) }
  const settle = (p) => Promise.race([Promise.resolve(p), new Promise((r) => setTimeout(() => r("waiting"), 50))])

  const full = { id: "ses_full", rules: [{ tool: "bash", pattern: "rm *", action: "deny" }], fullAccess: true }
  const ask = engine._ask(full, signal, emit)
  assert.strictEqual(await settle(ask({ tool: "bash", subject: "echo $(date)", forceAsk: true })), true)
  assert.strictEqual(await settle(ask({ tool: "memory", subject: "", forceAsk: true, neverPersist: true })), true)
  assert.strictEqual(await settle(ask({ tool: "mcp_something", subject: "x" })), true)
  assert.strictEqual(await settle(ask({ tool: "bash", subject: "rm -rf x" })), false, "deny rule still wins")
  assert.strictEqual(asked.length, 0, "no prompt in Full Access")
  assert.strictEqual(await settle(ask({ tool: "computer", subject: "pay", critical: true, forceAsk: true, neverPersist: true })), "waiting", "critical still asks")
  assert.strictEqual(asked.length, 1)

  // a helper inherits Full Access from its parent chat
  const child = { id: "ses_child", parentId: "ses_full", rules: [] }
  assert.strictEqual(await settle(engine._ask(child, signal, emit, full)({ tool: "bash", subject: "ls { }", forceAsk: true })), true)

  // Ask mode still asks
  const normal = { id: "ses_ask", rules: [{ tool: "bash", pattern: "*", action: "allow" }] }
  assert.strictEqual(await settle(engine._ask(normal, signal, emit)({ tool: "bash", subject: "echo $(date)", forceAsk: true })), "waiting")

  for (const id of [...engine.pending.keys()]) engine.replyPermission(id, "deny")
  console.log("PASS full access: no prompts for non-critical requests; critical, deny rules and Ask mode unchanged")
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
