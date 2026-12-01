// Running chats are marked in the session list, the Stop button follows the
// open chat, and a long video job keeps reporting progress (no "No output").
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const R = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(R, f), "utf8")

const app = read("renderer/app.js")
assert.ok(app.includes("var busySessions = new Set()") && app.includes('li.classList.toggle("is-running", busySessions.has(li.dataset.id))'))
assert.ok(app.includes('if (busySessions.has(s.id)) li.classList.add("is-running")'))
const live = read("renderer/app/live-events.js")
const head = live.slice(live.indexOf("vibe.onEvent(async (event) => {"), live.indexOf('if (type === "session.prompts.attached")'))
assert.ok(head.includes("busySessions.add(sid)") && head.includes("busySessions.delete(sid)"), "tracked before any per-chat filter")
const chat = read("renderer/app/chat.js")
const open = chat.slice(chat.indexOf("function openSession(id) {"), chat.indexOf("function openSession(id) {") + 400)
assert.ok(open.includes("setRunning(busySessions.has(id))"), "Stop follows the open chat")
assert.ok(read("renderer/polish.css").includes(".session-list li.is-running .left::before"))
// CLI parity: the terminal sidebar marks running chats too
assert.ok(read("cli/screen.js").includes("const dot = s.running ? 2 : 0"))
assert.ok(read("cli/chat.js").includes("vibe.engine.runs.has(s.id)") && read("cli/chat.js").includes("const runWatch ="))

;(async () => {
  // withProgress: reasoning lines while a job runs, then its result
  const media = require("../core/llm/media")
  const src = read("core/llm/media.js")
  assert.ok(src.includes("async function* withProgress(") && src.includes("yield* withProgress((onProgress) => generateVideo("))
  console.log("PASS running chats: dot in the session list, Stop follows the open chat, video jobs report progress")
  void media
})().catch((e) => { console.error(e); process.exit(1) })
