"use strict"
// A damaged picture, or one the provider refuses, must never block a chat.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const c = require("../core/llm/image-check")
const tools = require("../core/tools")
const shell = require("../core/tools/shell")
const llm = require("../core/llm")
const { runLoop } = require("../core/agent/loop")

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
// what PowerShell 5.1 makes of a PNG that goes through ">"
const BAD = Buffer.from("\ufffe\ufffdPNG\r\n\u001a\r\n\0\0\0\r\nIHDR\0\0\u0005\0", "utf16le").toString("base64")
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]).toString("base64")
assert.equal(c.kindOf(PNG), "image/png")
assert.equal(c.kindOf(JPG), "image/jpeg")
assert.equal(c.kindOf(BAD), null)
assert.equal(c.kindOf(PNG.slice(0, 60)), null, "a PNG that was cut off")
const shot = (data, mime = "image/png") => ({ role: "user", parts: [{ type: "tool_result", id: "r", name: "read", output: "Picture", screenshot: { mime, data, modelVisible: true } }] })
const stuck = [shot(BAD)], before = JSON.stringify(stuck), out = c.clean(stuck)
assert.equal(out[0].parts[0].screenshot.modelVisible, false)
assert.match(out[0].parts[0].output, /left out/)
assert.equal(JSON.stringify(stuck), before, "the saved chat is not changed")
const fine = [shot(PNG)]
assert.equal(c.clean(fine)[0], fine[0], "a good picture is not touched")
assert.equal(c.clean([shot(JPG)])[0].parts[0].screenshot.mime, "image/jpeg", "a JPEG named .png is sent as what it is")
assert.ok(c.isRefusal({ status: 400, body: '{"error":"Invalid image data"}' }))
assert.ok(!c.isRefusal({ status: 400, body: "messages too long" }) && !c.isRefusal({ status: 429, body: "image quota" }))
console.log("PASS damaged pictures are told from good ones and left out of the request")

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-pic-"))
  const original = llm.stream
  try {
    fs.writeFileSync(path.join(dir, "shot.png"), Buffer.from(BAD, "base64"))
    await assert.rejects(async () => tools.byName.get ? tools.byName.get("read").run({ path: "shot.png" }, { cwd: dir }) : tools.byName("read").run({ path: "shot.png" }, { cwd: dir }), /not a readable picture[\s\S]*screencap -p \/sdcard/)
    if (process.platform === "win32") {
      assert.match(shell.binaryNote("adb exec-out screencap -p > shot.png 2>$null", dir), /shot\.png is damaged/)
      assert.equal(shell.binaryNote('cmd.exe /d /s /c "adb exec-out screencap -p > shot.png"', dir), "")
      assert.equal(shell.binaryNote("npm test > out.txt", dir), "")
    }
    const session = { id: "s1", dir, messages: [{ role: "user", parts: [{ type: "text", text: "look" }, { type: "image", mime: "image/png", data: PNG }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
    const ctl = new AbortController(), store = { get: () => session, save() {} }, events = [], asked = []
    const run = () => runLoop({ session, store, profile: { id: "t", model: "t", image: true, contextLimit: 200000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 5, engine: { runs: new Map([[session.id, ctl]]), store }, emit: (e) => events.push(e) })
    llm.stream = async function* (_p, request) {
      const has = request.messages.some((m) => m.parts.some((p) => p.type === "image"))
      asked.push(has)
      if (has) throw Object.assign(new Error("HTTP 400"), { status: 400, body: "could not process image" })
      yield { type: "text", delta: "I go on without it." }
      yield { type: "finish", reason: "stop" }
    }
    await run()
    assert.deepEqual(asked, [true, false], "asked once more, without the picture")
    assert.ok(events.some((e) => e.type === "notice" && /did not accept a picture/.test(e.text)))
    session.messages.push({ role: "user", parts: [{ type: "text", text: "next" }] })
    await run()
    assert.deepEqual(asked, [true, false, false], "the next message does not send it again")
    assert.equal(session.messages[0].parts[1].data, PNG, "it stays in the saved chat")
    // the real answer of a provider that serves a picture model without pictures
    const E404 = '{"error":{"code":404,"message":"No endpoints found that support image input"}}'
    assert.ok(c.isUnsupported({ status: 404, body: E404 }) && c.isUnsupported({ status: 400, body: "This model does not support images" }))
    assert.ok(!c.isUnsupported({ status: 404, body: "model not found" }) && !c.isUnsupported({ status: 400, body: "unsupported image format" }) && !c.isUnsupported({ status: 400, body: "could not process image" }))
    const pic = { id: "s2", dir, messages: [{ role: "user", parts: [{ type: "text", text: "look" }, { type: "image", mime: "image/png", data: PNG }] }], todos: [], turnSeq: 1, usage: { totalInput: 0, totalOutput: 0 } }
    const seen = []
    llm.stream = async function* (p, request) {
      const has = request.messages.some((m) => m.parts.some((x) => x.type === "image"))
      seen.push(p.baseURL + has)
      if (has && p.baseURL === "http://blind/v1") throw Object.assign(new Error("HTTP 404"), { status: 404, body: E404 })
      yield { type: "text", delta: "ok" }
      yield { type: "finish", reason: "stop" }
    }
    const ask = (baseURL) => runLoop({ session: pic, store: { get: () => pic, save() {} }, profile: { id: "t", model: "m", baseURL, image: true, contextLimit: 200000, maxOutput: 8000 }, apiKey: "", signal: ctl.signal, askPermission: async () => true, maxSteps: 5, engine: { home: dir, runs: new Map([[pic.id, ctl]]), store }, emit: (e) => events.push(e) })
    await ask("http://blind/v1")
    pic.messages.push({ role: "user", parts: [{ type: "text", text: "next" }] })
    await ask("http://blind/v1")
    pic.messages.push({ role: "user", parts: [{ type: "text", text: "next" }] })
    await ask("http://sees/v1")
    assert.deepEqual(seen, ["http://blind/v1true", "http://blind/v1false", "http://blind/v1false", "http://sees/v1true"], "learned once; another provider still gets the picture")
    assert.ok(c.isBlind({ baseURL: "http://blind/v1/", model: "M" }, dir) && !c.isBlind({ baseURL: "http://sees/v1", model: "m" }, dir))
    console.log("PASS a provider that takes no pictures is remembered, and the chat goes on")
    const src = fs.readFileSync(path.join(__dirname, "../renderer/app/chat.js"), "utf8")
    assert.match(src, /if \(isRetryPending\(\)\) \{\s*cancelRetry\(\)/, "rewinding stops a pending retry first")
    assert.match(fs.readFileSync(path.join(__dirname, "../renderer/app/live-events.js"), "utf8"), /classList\.remove\("pending-prompt"\)[\s\S]{0,400}attachUserActions\(row/, "a message sent during work gets its rewind button")
    console.log("PASS a refused picture is left out once and for all, and rewinding works during a retry")
  } finally {
    llm.stream = original
    fs.rmSync(dir, { recursive: true, force: true })
  }
})().catch((e) => { console.error(e); process.exit(1) })
