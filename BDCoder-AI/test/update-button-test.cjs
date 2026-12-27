// The update arrow: hidden without an update, one click downloads and installs, running work is never cut.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const code = fs.readFileSync(path.join(__dirname, "..", "renderer", "update-button.js"), "utf8")

function open({ status = { state: "idle" }, install = async () => ({ ok: true }), download = async () => ({ ok: true }) } = {}) {
  const calls = []
  const errors = []
  let click, event
  const box = { busy: false, now: 100000, keys: null }
  const classes = new Set()
  const ring = { style: {} }
  const btn = {
    hidden: true, title: "", classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    setAttribute() {}, querySelector: () => ring, addEventListener: (_n, f) => { click = f },
  }
  const vibe = {
    onAppUpdateEvent: (f) => { event = f },
    appUpdateStatus: async () => ({ ok: true, data: { ...status, busy: box.busy } }),
    downloadAppUpdate: async () => { calls.push("download"); return download() },
    installAppUpdate: async () => { calls.push("install"); return install() },
  }
  const window = { vibe }
  vm.runInNewContext(code, {
    window, showError: (_t, d) => errors.push(d), Date: { now: () => box.now },
    document: { getElementById: () => btn, addEventListener: (_n, f) => { box.keys = f } },
    setTimeout: (f) => { box.now += 1500; setImmediate(f) },
  })
  return { btn, ring, classes, calls, errors, box, click: () => click(), send: (type, payload) => event({ type, payload }) }
}
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

async function main() {
  let a = open(); await settle()
  assert.equal(a.btn.hidden, true, "nothing without an update")
  a.send("checking"); a.send("error", { message: "offline" })
  assert.equal(a.btn.hidden, true); assert.equal(a.errors.length, 0, "a quiet check stays quiet")
  a.send("update-available", { version: "9.9.9" })
  assert.equal(a.btn.hidden, false); assert.match(a.btn.title, /9\.9\.9 and restart/)
  a.send("download-progress", { percent: 40 }); await settle()
  assert.deepEqual(a.calls, [], "nothing is installed before the click")
  a.click(); a.click(); a.send("download-progress", { percent: 60 })
  assert.equal(a.ring.style.strokeDashoffset, "40"); assert.ok(a.classes.has("going"))
  a.box.busy = true
  a.send("update-downloaded", { version: "9.9.9" }); await settle()
  assert.deepEqual(a.calls, ["download"], "running work is not cut")
  assert.match(a.btn.title, /when the running work is finished/)
  a.box.busy = false; await settle()
  assert.deepEqual(a.calls, ["download", "install"], "installs by itself afterwards, once")

  a = open({ status: { state: "update-downloaded", payload: { version: "2.0.0" } } }); await settle()
  assert.equal(a.btn.hidden, false, "found before the page was ready")
  a.box.keys(); a.click(); await settle(3)
  assert.deepEqual(a.calls, [], "waits while the user types")
  await settle(30)
  assert.deepEqual(a.calls, ["install"], "already downloaded: only installs")

  a = open({ download: async () => ({ ok: false, error: "no net" }) }); await settle()
  a.send("update-available", { version: "2.0.0" }); a.click()
  a.send("error", { message: "no net" }); await settle()
  assert.deepEqual(a.errors, ["no net"], "one message for one failure")
  assert.ok(!a.classes.has("going") && !a.btn.hidden, "the arrow is there to try again")

  a = open(); await settle()
  a.send("update-available", { version: "2.0.0", manual: true }); a.click(); await settle()
  assert.deepEqual(a.calls, ["download"]); assert.ok(!a.classes.has("going"))
  console.log("PASS update arrow: hidden without an update, one click, waits for running work")
}
main().catch((e) => { console.error(e); process.exit(1) })
