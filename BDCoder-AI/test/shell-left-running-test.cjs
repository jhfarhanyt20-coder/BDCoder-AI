"use strict"
// A command that leaves a server behind (adb start-server) ends anyway: its shell
// is never "running" for ever, it can be stopped, and the server goes on.
// And an answer is not cut in two when the model thinks after its first letter.
const assert = require("node:assert/strict")
const fs = require("fs"), http = require("http"), os = require("os"), path = require("path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-left-"))
process.env.BDCODER_HOME = home
const jobs = require("../core/jobs"), tools = require("../core/tools")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const pids = []
const pidOf = async (name) => { for (let i = 0; i < 150; i++) { try { const p = Number(fs.readFileSync(path.join(home, name), "utf8")); if (p) { pids.push(p); return p } } catch {} await wait(100) } throw new Error("the server did not start") }

async function shells() {
  // the server keeps the command's own output open, as adb does
  fs.writeFileSync(path.join(home, "server.js"), "require('fs').writeFileSync(process.argv[2], String(process.pid)); const every = Number(process.argv[3]); setInterval(() => { if (every) console.log('tick') }, every || 1000)")
  fs.writeFileSync(path.join(home, "start.js"), "require('child_process').spawn(process.execPath, ['server.js', process.argv[2], process.argv[3] || '0'], { stdio: 'inherit', detached: true }).unref(); console.log('daemon started'); setTimeout(() => process.exit(0), 500)")

  const quiet = jobs.createShell({ command: "node start.js quiet.txt", cwd: home, sessionID: "ses_left", emit() {} })
  const chatty = jobs.createShell({ command: "node start.js chatty.txt 200", cwd: home, sessionID: "ses_left", emit() {} })
  const [server, talker] = [await pidOf("quiet.txt"), await pidOf("chatty.txt")]
  const info = await Promise.race([quiet.done, wait(25000).then(() => { throw new Error("the shell never ended") })])
  assert.equal(info.status, "completed")
  assert.equal(info.leftRunning, true)
  assert.match(jobs.output(quiet.id), /daemon started[\s\S]*still runs on its own/)
  assert.ok(alive(server), "the server itself is left alone")

  // it still writes: shown live as before, and shellStop ends the shell
  assert.equal(jobs.get(chatty.id).status, "running")
  const engine = { listShells: (id) => jobs.list(id), cancelShell: (_s, id) => jobs.cancel(id) }
  const said = await tools.byName("shellStop").run({ shellId: chatty.id }, { engine, session: { id: "ses_left" } })
  assert.match(said, /the shell has ended[\s\S]*still runs/)
  assert.equal(jobs.get(chatty.id).status, "cancelled")
  const size = jobs.output(chatty.id).length
  await wait(700)
  assert.equal(jobs.output(chatty.id).length, size)
  assert.ok(alive(talker), "a server that goes on writing is not broken by it")

  const plain = await jobs.createShell({ command: "node -v", cwd: home, sessionID: "ses_left", emit() {} }).done
  assert.equal(plain.leftRunning, undefined)
  console.log("PASS a command that leaves a server behind ends, and can be stopped")
}

async function answer() {
  const server = http.createServer((req, res) => {
    req.resume().on("end", async () => {
      res.writeHead(200, { "content-type": "text/event-stream" })
      const say = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      say({ content: "H" }); await wait(900); say({ reasoning_content: "let me think" }); await wait(600)
      say({ content: "oudini stays, " }); say({ content: "and I go on looking." }); await wait(20)
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`)
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  fs.writeFileSync(path.join(home, "profiles.json"), JSON.stringify([{ id: "mock", name: "Mock", format: "openai-chat", baseURL: `http://127.0.0.1:${server.address().port}`, model: "one", noAuth: true }]))
  const engine = require("../sdk").createVibe({ permission: "ask" }).engine
  const s = engine.createSession({ dir: home, profile: "mock", title: "x" })
  const seen = []
  for await (const ev of engine.prompt(s.id, "hi")) if (ev.type === "text.delta" || ev.type === "reasoning.delta") seen.push([ev.type, ev.delta])
  server.close()
  const firstText = seen.findIndex((e) => e[0] === "text.delta")
  assert.ok(firstText > seen.findLastIndex((e) => e[0] === "reasoning.delta"), "the thinking stands before the whole answer: " + JSON.stringify(seen))
  assert.equal(seen.filter((e) => e[0] === "text.delta").map((e) => e[1]).join(""), "Houdini stays, and I go on looking.")
  console.log("PASS an answer is not cut after its first letter")
}

;(async () => { await shells(); await answer() })().then(() => 0, (e) => { console.error(e); return 1 }).then(async (code) => {
  for (const p of pids) try { process.kill(p) } catch {}
  jobs.cancelAll(); await wait(300)
  try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  process.exit(code)
})
