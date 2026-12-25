"use strict"
// Split view: two chats of one window work at the same time, each with its own
// folder, model and message box, against a small local model server.
const { app } = process.versions.electron ? require("electron") : {}
const path = require("node:path"), fs = require("node:fs"), os = require("node:os"), http = require("node:http")
const assert = require("node:assert/strict")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

if (!app) {
  const pane = require("../electron/pane.cjs")
  // a page gets the preload only with the ticket the app just gave out, once
  pane.setEntry("file:///app/renderer/index.html")
  const { url } = pane.openTicket({ id: "s 1", dir: "C:\\a b" })
  const claim = (src, more = {}) => pane.claim({}, { src, ...more }, "p.cjs")
  assert.equal(claim("https://evil.example/?pane=x"), false)
  assert.equal(claim("file:///app/renderer/index.html?pane="), false)
  assert.equal(claim(url.replace("index.html", "other.html")), false)
  assert.equal(claim(url, { partition: "persist:vibecoder-browser" }), false, "never a page of the browser dock")
  const prefs = {}
  assert.equal(pane.claim(prefs, { src: url }, "p.cjs"), true)
  assert.equal(prefs.preload, "p.cjs"); assert.equal(prefs.sandbox, true); assert.equal(prefs.nodeIntegration, false); assert.equal(prefs.webviewTag, false)
  assert.equal(claim(url), false, "a ticket works once")
  // each chat keeps the model it picked, also when both use the same provider
  const { Engine } = require("../core/engine")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-pick-"))
  const engine = new Engine({ home })
  engine.upsertProfile({ id: "two", name: "Two", format: "openai-chat", baseURL: "http://127.0.0.1:9/v1", model: "b", models: [{ id: "a" }, { id: "b" }] })
  const one = engine.createSession({ dir: home, profile: "two" }), two = engine.createSession({ dir: home, profile: "two" })
  engine.switchModel(one.id, "two", "a"); engine.switchModel(two.id, "two", "b")
  const modelOf = (e, id) => e._profileTarget(e._sessionTarget(e.getSession(id))).model
  const again = new Engine({ home })
  assert.deepEqual([modelOf(again, one.id), modelOf(again, two.id)], ["a", "b"])
  engine.upsertProfile({ id: "two", name: "Two", format: "openai-chat", baseURL: "http://127.0.0.1:9/v1", model: "b", models: [{ id: "b" }] })
  assert.equal(modelOf(engine, one.id), "b", "a model that is gone falls back to the provider's own")
  fs.rmSync(home, { recursive: true, force: true })
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log("PASS split view (window part skipped: no display)"); process.exit(0) }
  const env = { ...process.env, BDCODER_SERVE: "0", BDCODER_TETHER: "off", BDCODER_SCHEDULES: "0", BDCODER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "bdc-split-h-")), BDCODER_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "bdc-split-u-")) }
  delete env.ELECTRON_RUN_AS_NODE
  const r = require("node:child_process").spawnSync(require("electron"), [__filename], { env, encoding: "utf8", timeout: 100000 })
  process.stdout.write(r.stdout.split("\n").filter((l) => /PASS|FAIL|^info/.test(l)).join("\n") + "\n")
  for (const d of [env.BDCODER_HOME, env.BDCODER_USER_DATA]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch {} }
  if (r.status !== 0 || !/PASS/.test(r.stdout)) { console.error(r.stdout, r.stderr); process.exit(1) }
  process.exit(0)
} else {
  const { webContents } = require("electron")
  const home = process.env.BDCODER_HOME
  const dirs = ["left-project", "right-project"].map((n) => { const d = path.join(home, n); fs.mkdirSync(d, { recursive: true }); return d })
  // the model server: answers word by word, and counts how many answers run at once
  const asked = []
  let running = 0, most = 0
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (c) => { body += c })
    req.on("end", async () => {
      let q = {}
      try { q = JSON.parse(body) } catch {}
      if (!/chat\/completions/.test(req.url) || !q.stream) { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Title" }, finish_reason: "stop" }], data: [] })) }
      const text = JSON.stringify(q.messages.filter((m) => m.role === "user").at(-1))
      const word = /RIGHT/.test(text) ? "right" : "left"
      asked.push([word, q.model])
      most = Math.max(most, ++running)
      res.setHeader("content-type", "text/event-stream")
      for (let i = 1; i <= 25; i++) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${word}${i} ` } }] })}\n\n`); await wait(80) }
      running--
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 25 } })}\n\ndata: [DONE]\n\n`)
    })
  })
  const fail = (e) => { console.log("FAIL", e && e.stack || e); app.exit(1) }
  process.on("uncaughtException", fail); process.on("unhandledRejection", fail)
  app.on("browser-window-created", (_e, w) => {
    // off the screen, never in the way of the person at the computer
    w.maximize = () => {}; w.show = () => { w.setSkipTaskbar(true); w.showInactive() }; w.focus = () => {}
    w.setBounds({ x: -6000, y: 0, width: Number(process.env.W) || 1366, height: 768 })
  })
  server.listen(0, "127.0.0.1", async () => {
    const { Engine } = require("../core/engine")
    const seed = new Engine({ home })
    const base = { id: "local", name: "Local", format: "openai-chat", baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "test", model: "m1", models: [{ id: "m1", name: "Model one" }, { id: "m2", name: "Model two" }] }
    seed.upsertProfile(base); seed.setKey("local", "test")
    for (const d of dirs) { try { require("../core/harness/trust").setTrust?.(d, true, home) } catch {} }
    const [a, b, c] = [[dirs[0], "Left chat"], [dirs[1], "Right chat"], [dirs[0], "Third chat"]].map(([dir, title]) => { const s = seed.createSession({ dir, profile: "local", title }); s.messages.push({ role: "user", parts: [{ type: "text", text: "Hello " + title }] }, { role: "assistant", parts: [{ type: "text", text: "Hi, " + title }] }); seed.store.save(s); return s })
    require("../electron/main.cjs")
    await app.whenReady()
    const { BrowserWindow } = require("electron")
    const until = async (what, fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn() } catch {} if (v) return v; if (Date.now() > end) throw new Error("waited too long: " + what); await wait(100) } }
    const win = await until("window", () => BrowserWindow.getAllWindows()[0])
    const L = (s) => win.webContents.executeJavaScript(s, true)
    await until("page", () => L(`document.readyState === "complete" && !!window.vcSplit`))
    await L(`localStorage.setItem("vibecoder.workspaces", ${JSON.stringify(JSON.stringify(dirs.map((d) => ({ dir: d, name: path.basename(d) }))))}); localStorage.setItem("vibecoder.activeProject", ${JSON.stringify(dirs[0])}); localStorage.setItem("vibecoder.theme", ${JSON.stringify(process.env.THEME || "jet")}); localStorage.setItem("vibecoder.trustSeeded", "1"); localStorage.setItem("vibecoder.model", "local/m1"); true`)
    win.webContents.reload()
    await wait(1500)
    await until("page again", () => L(`document.readyState === "complete" && !!window.vcSplit && state.sessions.length > 0`))
    const shot = async (name) => { if (process.env.SHOTS) { await wait(400); fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), (await win.webContents.capturePage()).toPNG()) } }
    await L(`window.vcSidebar.openChatIn(${JSON.stringify(dirs[0])}, "${a.id}").then(() => true)`)
    await shot("1-one")

    // the right-click choice opens the second chat, in its own folder
    const before = Date.now()
    await L(`window.vcSplit.open({ id: "${b.id}", dir: ${JSON.stringify(dirs[1])}, title: "Right chat" }).then(() => true)`)
    const guest = await until("second page", () => webContents.getAllWebContents().find((w) => w.getType() === "webview" && /pane=/.test(w.getURL())))
    const R = (s) => guest.executeJavaScript(s, true)
    await until("second chat", () => R(`state.activeSessionID === "${b.id}" && /Hi, Right chat/.test(document.getElementById("messages").textContent)`))
    console.log("info second chat ready after", Date.now() - before, "ms")
    await until("its title", () => L(`document.querySelector("#split-pane .split-title").textContent === "Right chat"`))
    assert.equal(await L("state.activeSessionID"), a.id)
    assert.deepEqual([await L("projectDir"), await R("projectDir")], dirs, "each half has its own folder")
    assert.equal(await L(`vibe.cwd().then((r) => r.data)`), dirs[0]); assert.equal(await R(`vibe.cwd().then((r) => r.data)`), dirs[1])
    assert.equal((await R(`vibe.paneOpen({})`)).ok, false, "a second chat opens no third one")
    const sizes = await L(`["main", "split-pane"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().width))`)
    assert.ok(Math.abs(sizes[0] - sizes[1]) < 12, "equal halves " + sizes)
    assert.ok(await R(`document.documentElement.scrollWidth <= innerWidth`), "nothing sticks out on the right")
    await shot("2-two")

    // both work at the same time, each with its own model of the same provider
    await L(`(state.selectedModel = "local/m1", state.pendingModelPick = "local/m1", document.getElementById("input").value = "LEFT go", true)`)
    await R(`(state.selectedModel = "local/m2", state.pendingModelPick = "local/m2", document.getElementById("input").value = "RIGHT go", true)`)
    L(`send().then(() => true)`).catch(() => {}); R(`send().then(() => true)`).catch(() => {})
    await until("both answers running", async () => (await L("state.running")) && (await R("state.running")) && running === 2)
    await until("text on both sides", async () => /left3 /.test(await L(`document.getElementById("messages").textContent`)) && /right3 /.test(await R(`document.getElementById("messages").textContent`)))
    await shot("3-working")
    assert.ok(await L(`document.querySelector("#split-pane .split-head").classList.contains("is-running")`))
    await until("both done", async () => !(await L("state.running")) && !(await R("state.running")), 20000)
    await wait(600)
    const [lt, rt] = [await L(`document.getElementById("messages").textContent`), await R(`document.getElementById("messages").textContent`)]
    assert.ok(/left25/.test(lt) && !/right\d/.test(lt), "the left chat has only its own answer")
    assert.ok(/right25/.test(rt) && !/left\d/.test(rt), "the right chat has only its own answer")
    assert.equal(most, 2, "both answers ran at once")
    assert.deepEqual(asked.filter((x, i) => asked.findIndex((y) => y[0] === x[0]) === i).sort(), [["left", "m1"], ["right", "m2"]], "each chat used its own model")

    // the half used last gets the chat picked in the list; an open chat is only focused
    await L(`window.vcSplit.focus("right"); openSession("${a.id}"); true`)
    assert.equal(await L("window.vcSplit.side()"), "left"); assert.equal(await L("state.activeSessionID"), a.id)
    await L(`window.vcSplit.focus("right"); window.vcSidebar.openChatIn(${JSON.stringify(dirs[0])}, "${c.id}").then(() => true)`)
    await until("third chat on the right", () => R(`state.activeSessionID === "${c.id}"`))
    assert.equal(await L("state.activeSessionID"), a.id)
    await until("the list marks it", () => L(`!!document.querySelector('li.in-split[data-id="${c.id}"]')`))
    // a real click decides which half has the focus
    const click = async (x, y) => { for (const type of ["mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); await wait(250) }
    const mid = await L(`["main", "split-pane"].map((id) => { const b = document.getElementById(id).getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + 300)] })`)
    await click(...mid[0]); assert.equal(await L("window.vcSplit.side()"), "left", "a click on the left")
    // drag a chat from the list onto the right half
    const drag = (half) => L(`(async () => {
      const li = document.querySelector('li[data-id="${half === "right" ? b.id : a.id}"]') || document.querySelector('li[data-id="${a.id}"]')
      const id = li.dataset.id, dt = new DataTransfer(), ev = (t) => new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt })
      li.dispatchEvent(ev("dragstart")); await new Promise((r) => setTimeout(r, 60))
      const zone = document.querySelector(".split-drop"); if (!zone) return "no zone"
      const h = zone.children[${half === "right" ? 1 : 0}]; h.dispatchEvent(ev("dragover")); h.dispatchEvent(ev("drop"))
      return id + "|" + dt.getData("application/x-bdcoder-chat") + "|" + !!document.querySelector(".split-drop")
    })()`)
    assert.equal(await drag("left"), `${a.id}|${a.id}|false`)
    assert.equal(await L("window.vcSplit.side()"), "left"); assert.equal(await L("state.activeSessionID"), a.id)
    // the open left chat dropped on the right moves there, the left gets the New task screen
    assert.equal((await L(`window.vcSplit.open({ id: "${a.id}", dir: ${JSON.stringify(dirs[0])} }).then(() => state.activeSessionID)`)), null)
    await until("moved", () => R(`state.activeSessionID === "${a.id}"`))
    await L(`window.vcSplit.focus("left"); window.vcSidebar.openChatIn(${JSON.stringify(dirs[0])}, "${b.id}").then(() => true)`)
    await L(`window.vcSplit.focus("right"); window.vcSidebar.openChatIn(${JSON.stringify(dirs[0])}, "${c.id}").then(() => true)`)
    await until("third chat again", () => R(`state.activeSessionID === "${c.id}"`))
    await L(`window.vcSplit.focus("left"); window.vcSidebar.openChatIn(${JSON.stringify(dirs[0])}, "${a.id}").then(() => true)`)
    // the bar between them
    const bar = await L(`(() => { const b = document.querySelector(".split-bar").getBoundingClientRect(); return [Math.round(b.left + 4), 300] })()`)
    win.webContents.sendInputEvent({ type: "mouseDown", x: bar[0], y: bar[1], button: "left", clickCount: 1 })
    for (let i = 1; i <= 5; i++) { win.webContents.sendInputEvent({ type: "mouseMove", x: bar[0] + i * 20, y: 300, button: "left", modifiers: ["leftButtonDown"] }); await wait(30) }
    win.webContents.sendInputEvent({ type: "mouseUp", x: bar[0] + 100, y: 300, button: "left", clickCount: 1 }); await wait(150)
    const [mainW, paneW] = await L(`["main", "split-pane"].map((id) => document.getElementById(id).getBoundingClientRect().width)`)
    // on a small screen each half stops at 320 px, so the border moves less
    assert.ok(mainW - paneW > Math.min(200, mainW + paneW - 640) - 50, "the bar moves the border: " + mainW + " / " + paneW)
    await L(`document.querySelector(".split-bar").dispatchEvent(new MouseEvent("dblclick")); true`)
    // the smallest window still holds both
    win.setSize(980, 700); await wait(500)
    assert.ok(await R(`document.documentElement.scrollWidth <= innerWidth && innerWidth >= 300`), "fits the smallest window")
    await shot("6-small")
    win.setSize(1366, 768); await wait(300)
    if (process.env.SHOTS) for (const m of app.getAppMetrics()) if (m.pid === guest.getOSProcessId() || m.pid === win.webContents.getOSProcessId()) console.log("info", m.pid === guest.getOSProcessId() ? "second" : "first", "page MB", Math.round(m.memory.privateBytes / 1024))
    // the theme follows
    await L(`applyTheme("paper"); true`)
    await until("theme on the right", () => R(`document.documentElement.dataset.theme === "paper"`))
    await shot("4-paper")
    // a message that still waits in the right chat comes over when it closes
    await R(`(queuedPrompts.push({ id: "q1", sid: "${c.id}", text: "later", attachments: [], files: [] }), true)`)
    // closing the left half: the right chat takes its place
    await L(`document.querySelector("#main .split-x").click(); true`)
    await until("one chat again", () => L(`!window.vcSplit.on() && state.activeSessionID === "${c.id}" && !document.getElementById("split-pane")`))
    await until("the second page is gone", () => guest.isDestroyed())
    assert.equal(await L(`queuedPrompts.splice(0).map((q) => q.id).join()`), "q1")
    // and the button brings a new task on the right
    await L(`document.getElementById("btn-split").click(); true`)
    const g2 = await until("new second page", () => webContents.getAllWebContents().find((w) => w.getType() === "webview" && /pane=/.test(w.getURL())))
    await until("New task", () => g2.executeJavaScript(`!!window.vcPane && state.activeSessionID === null && document.getElementById("main").classList.contains("empty")`))
    await until("title", () => L(`document.querySelector("#split-pane .split-title").textContent === "New task"`))
    await wait(500); await shot("5-new")
    await L(`vibe.deleteSession({ sessionID: "${c.id}" }).then(() => true)`)
    const errs = [await L("errorState.full"), await g2.executeJavaScript("errorState.full")]
    assert.deepEqual(errs, ["", ""])
    console.log("PASS split view: two chats at once, own folder and model, focus, theme, close and new task")
    app.exit(0)
  })
}
