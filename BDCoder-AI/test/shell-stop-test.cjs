"use strict"
// shellStop really ends a background shell, and killing only a program inside it is never reported as "stopped".
const assert = require("node:assert/strict")
const fs = require("fs"), os = require("os"), path = require("path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-stop-"))
process.env.BDCODER_HOME = home
const jobs = require("../core/jobs"), tools = require("../core/tools")
const { stillRunningNote } = require("../core/tools/shell")
const { assess } = require("../core/perm/auto")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

;(async () => {
  // the shell's script starts a child again and again, like a probe loop
  fs.writeFileSync(path.join(home, "child.js"), "require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000)")
  fs.writeFileSync(path.join(home, "loop.js"), "const go = () => require('child_process').spawn(process.execPath, ['child.js'], { stdio: 'ignore' }).on('exit', go); go()")
  const h = jobs.createShell({ command: "node loop.js", cwd: home, sessionID: "ses_stop", home, emit() {} })
  const pidFile = path.join(home, "pid.txt")
  const pid = async (not) => { for (let i = 0; i < 100; i++) { try { const p = Number(fs.readFileSync(pidFile, "utf8")); if (p && p !== not) return p } catch {} await wait(100) } throw new Error("child did not start") }
  const engine = { listShells: (id) => jobs.list(id), cancelShell: (_s, id) => jobs.cancel(id) }
  const c = { engine, session: { id: "ses_stop" } }
  try {
    const first = await pid()
    jobs.background(h.id)
    process.kill(first) // what the model did: only the program inside
    const second = await pid(first)
    const note = stillRunningNote("bash", { command: "Stop-Process -Id 1 -Force" }, engine.listShells("ses_stop"))
    assert.match(note, new RegExp(h.id)); assert.match(note, /still running now[\s\S]*shellStop/)
    assert.equal(stillRunningNote("bash", { command: "npm test" }, engine.listShells("ses_stop")), "")

    const stop = tools.byName("shellStop")
    assert.match(await stop.run({ shellId: h.id }, c), /Stopped .*no longer running/s)
    assert.notEqual((jobs.list("ses_stop").find((s) => s.id === h.id) || {}).status, "running")
    for (let i = 0; i < 30 && alive(second); i++) await wait(100)
    assert.equal(alive(second), false, "the program inside ends too")
    assert.equal(stillRunningNote("bash", { command: "taskkill /F /IM x.exe" }, engine.listShells("ses_stop")), "")
    await assert.rejects(stop.run({ shellId: "sh_nope" }, c), /No shell sh_nope/)

    // a shell that will not end is an error, never a success
    const stuck = { listShells: () => [{ id: "sh_1", status: "running", command: "x" }], cancelShell() {} }
    const realNow = Date.now; let t = realNow()
    Date.now = () => (t += 3000)
    try { await assert.rejects(stop.run({ shellId: "sh_1" }, { engine: stuck, session: { id: "s" } }), /STILL running/) } finally { Date.now = realNow }
    assert.equal(assess({ tool: "bash", subject: "stop sh_ab12", cwd: home }).allow, true)
    console.log("PASS shell stop: the whole shell ends, a kill inside it is not called stopped")
  } finally {
    jobs.cancelAll(); await wait(300)
    try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  }
  process.exit(0)
})().catch((e) => { console.error(e); jobs.cancelAll(); process.exit(1) })
