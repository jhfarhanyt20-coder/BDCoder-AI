"use strict"
// Several chats at once: another chat that waits for the user, or finished, shows it on its row.
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm")
const row = (id, title) => { const cls = new Set(); const when = { textContent: "9:00 PM", dataset: {}, title: "" }; return { dataset: { id }, classList: { contains: (c) => cls.has(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) }, cls, when, querySelector: (s) => (s === ".when" ? when : { textContent: title }) } }
const a = row("a", "Open chat"), b = row("b", "BDPlayer volume"), c = row("c", "Website")
let send, perms = [], forms = []; const told = []
const ctx = { console, setTimeout, Promise, requestAnimationFrame: (f) => f(), MutationObserver: class { observe() {} }, state: { activeSessionID: "a" }, window: {}, document: { querySelectorAll: () => [a, b, c], getElementById: () => ({}) }, notifyAgent: (...x) => told.push(x), vibe: { onEvent: (f) => { send = f }, listPermissionRequests: async () => ({ ok: true, data: perms }), listForms: async () => ({ ok: true, data: forms }) } }
vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "renderer", "chat-marks.js"), "utf8"), ctx)
const settle = () => new Promise((r) => setTimeout(r, 200))
;(async () => {
  await settle()
  perms = [{ id: "1", sessionID: "b", action: "bash", resources: ["npm publish"] }, { id: "2", sessionID: "a", action: "bash" }]
  send({ type: "session.permissions", data: { sessionID: "b" } }); send({ type: "session.permissions", data: { sessionID: "b" } }); await settle()
  assert.ok(b.cls.has("needs-you") && b.when.textContent === "Needs you"); assert.ok(!a.cls.has("needs-you"), "the open chat shows its own card")
  assert.equal(told.length, 1, "told once"); assert.match(told[0][0], /BDPlayer volume: approval needed/); assert.equal(told[0][3], "b", "the notification opens that chat")
  perms = []; send({ type: "session.permissions", data: {} }); await settle()
  assert.ok(!b.cls.has("needs-you") && b.when.textContent === "9:00 PM", "answered: the time is back")
  forms = [{ id: "f", sessionID: "c", questions: [{ question: "Which colour?" }] }]; send({ type: "form.created", data: { sessionID: "c" } }); await settle()
  assert.ok(c.cls.has("needs-you")); assert.match(told[1][1], /Which colour/)
  forms = []; send({ type: "session.execution.succeeded", data: { sessionID: "c" } }); send({ type: "session.execution.succeeded", data: { sessionID: "a" } }); await settle()
  assert.ok(c.cls.has("just-done") && !a.cls.has("just-done"))
  ctx.state.activeSessionID = "c"; ctx.window.vcChatMarks.paint(); assert.ok(!c.cls.has("just-done"), "opened: the mark goes away")
  console.log("PASS several chats at once: waiting and finished chats are marked and told once")
})().catch((e) => { console.error(e); process.exit(1) })
