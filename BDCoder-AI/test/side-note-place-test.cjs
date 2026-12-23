"use strict"
// Notes from split-off chats sit where they came and scroll up; new work there
// brings them back to the bottom, and the engine reports every later run.
const { app, BrowserWindow } = process.versions.electron ? require("electron") : {}
const path = require("node:path"), fs = require("node:fs"), os = require("node:os")
const assert = require("node:assert/strict")
if (!app) {
  const { Engine } = require("../core/engine")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-side-"))
  const engine = new Engine({ home })
  const seen = []
  const profile = engine.listProfiles().find((p) => !p.group).id
  const parent = engine.createSession({ dir: home, profile, title: "Main" }), child = engine.createSession({ dir: home, profile, title: "Build it" })
  child.sideOf = { id: parent.id, title: "Main" }
  engine.store.save(child)
  engine.on((e) => { if (e.sessionId === parent.id) seen.push(e) })
  const run = (text, reason = "stop") => { engine._emit(child.id, { type: "tool.start", id: "t" }); engine._emit(child.id, { type: "text.delta", delta: text }); engine._emit(child.id, { type: "done", reason }) }
  run("Build done"); run("Tests pass")
  engine._emit(parent.id, { type: "text.delta", delta: "x" })
  assert.deepEqual(seen.filter((e) => e.type.startsWith("side.")).map((e) => [e.type, e.summary]), [["side.working", undefined], ["side.finished", "Build done"], ["side.working", undefined], ["side.finished", "Tests pass"]])
  const notes = engine.getSession(parent.id).sideNotes
  assert.equal(notes.length, 1, "one note per chat, the latest"); assert.equal(notes[0].summary, "Tests pass"); assert.ok(notes[0].at > 0)
  fs.rmSync(home, { recursive: true, force: true })
  // the window half needs a screen; build servers for Linux have none
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log("PASS side notes: every later run reported (window part skipped: no display)"); process.exit(0) }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const r = require("node:child_process").spawnSync(require("electron"), [__filename], { env, encoding: "utf8", timeout: 60000 })
  process.stdout.write(r.stdout.split("\n").filter((l) => /PASS|FAIL/.test(l)).join("\n") + "\n")
  if (r.status !== 0 || !/PASS/.test(r.stdout)) { console.error(r.stdout, r.stderr); process.exit(1) }
  process.exit(0)
} else {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-side-ui-"))
  app.setPath("userData", ud)
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1366, height: 768, webPreferences: { offscreen: true, backgroundThrottling: false } })
    await win.loadFile(path.join(__dirname, "..", "renderer", "index.html"))
    const js = (s) => win.webContents.executeJavaScript(s)
    await js(`(() => {
      window.T = 1000000
      window.hist = [
        { type: "user", content: { text: "first" }, metadata: { displayText: "Start the two jobs" }, sentAt: T + 10 },
        { type: "assistant", content: [{ type: "text", text: "Both jobs are running in their own chats." }], sentAt: T + 20 },
        { type: "assistant", content: [{ type: "text", text: "Meanwhile I fixed the script." }], sentAt: T + 40 },
        { type: "user", content: { text: "next" }, metadata: { displayText: "Now check the page" }, sentAt: T + 60 },
        { type: "assistant", content: [{ type: "text", text: "The page is fine." }], sentAt: T + 70 },
      ]
      window.more = false
      vibe.getMessages = async () => ({ ok: true, data: { data: hist, hasMore: more } })
      vibe.sideNotes = async () => ({ ok: true, data: [{ id: "a", title: "Build", summary: "Built", status: "ok", at: T + 30 }, { id: "b", title: "Docs", summary: "Written", status: "ok", at: T + 50 }] })
      state.activeSessionID = "p"; setMainEmpty(false)
      window.order = () => [...document.getElementById("messages").children].map((e) => e.classList.contains("side-note") ? e.dataset.child + ":" + e.dataset.state : e.classList.contains("history-more") ? "more" : e.classList.contains("user") ? "U" : "A")
    })()`)
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const draw = async () => { await js(`renderSessionHistory("p").then(() => true)`); await wait(450); return js("order()") }
    const want = ["U", "A", "a:ok", "A", "b:ok", "U", "A"]
    assert.deepEqual(await draw(), want, "each note sits where it came")
    assert.deepEqual(await draw(), want, "and stays there after the next redraw")
    // work starts again in chat a: back to the bottom, once
    await js(`window.vcSidebar.onSideEvent({ type: "side.working", sessionID: "p", data: { childId: "a", title: "Build" } }); true`)
    assert.deepEqual(await js("order()"), ["U", "A", "A", "b:ok", "U", "A", "a:working"])
    await js(`window.vcSidebar.onSideEvent({ type: "side.finished", sessionID: "p", data: { childId: "a", title: "Build", status: "ok", summary: "Built again", again: true } }); true`)
    assert.deepEqual(await js("order()"), ["U", "A", "A", "b:ok", "U", "A", "a:ok"])
    // the chat goes on: the note moves up with the rest
    await js(`hist.push({ type: "user", content: { text: "x" }, metadata: { displayText: "Thanks, go on" }, sentAt: Date.now() + 5000 }, { type: "assistant", content: [{ type: "text", text: "Done." }], sentAt: Date.now() + 6000 }); true`)
    assert.deepEqual(await draw(), ["U", "A", "A", "b:ok", "U", "A", "a:ok", "U", "A"])
    if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, (await win.webContents.capturePage()).toPNG())
    // notes of earlier messages wait until those are shown
    await js(`hist.splice(0, 3); more = true; true`)
    assert.deepEqual(await draw(), ["more", "U", "A", "a:ok", "U", "A"])
    console.log("PASS side notes: placed by time, scroll up, return with new work, every later run reported")
    app.exit(0)
  }).catch((e) => { console.log("FAIL", e.stack); app.exit(1) })
}
