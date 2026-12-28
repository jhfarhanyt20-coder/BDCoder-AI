"use strict"
// A stand-in computer for checking the phone app: the real engine and phone
// remote, three projects and a model that answers from a script. No network,
// no keys, own temporary folder. `node mobile/check/pc.cjs [host for the phone]`
const fs = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")
const root = path.join(__dirname, "..", "..")
const seenAs = process.argv[2] || "127.0.0.1"
const base = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-phone-check-"))
process.env.BDCODER_HOME = path.join(base, "home")
process.env.BDCODER_TETHER = "off"
fs.mkdirSync(process.env.BDCODER_HOME)
const dirs = ["shop", "school", "blog"].map((n) => { const d = path.join(base, n); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "index.html"), `<h1>${n}</h1>`); return d })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const model = http.createServer((req, res) => {
  let body = ""
  req.on("data", (c) => (body += c))
  req.on("end", async () => {
    const messages = JSON.parse(body).messages
    res.writeHead(200, { "content-type": "text/event-stream" })
    const say = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
    const end = (why) => res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: why }], usage: { prompt_tokens: 900, completion_tokens: 80 } })}\n\ndata: [DONE]\n\n`)
    const call = (name, args) => { say({ tool_calls: [{ index: 0, id: "c" + Date.now(), function: { name, arguments: JSON.stringify(args) } }] }); end("tool_calls") }
    for (const w of "দোকানের পাতাটা আগে দেখি, তারপর দামের ঘরটা ঠিক করি। ".split(" ")) { say({ reasoning_content: w + " " }); await wait(200) }
    const after = messages.length - messages.findLastIndex((m) => m.role === "user")
    if (after === 1) return call("read", { path: "index.html" })
    if (after === 5) return call("show_visual", { title: "দামের ঘরের নমুনা", code: '<style>.p{padding:18px;border-radius:14px;background:var(--panel);display:flex;justify-content:space-between;align-items:center}.p b{font-size:22px;color:var(--accent)}</style><div class="p"><span>জুতা</span><b id="t"></b></div><p><button onclick="askChat(\'এই নমুনাটা রাখো\')">এটা রাখো</button></p><script>document.getElementById("t").textContent="৳ "+(1200).toLocaleString("bn")</script>' })
    if (after < 5) return call("bash", { command: "npm publish --dry-run" })
    for (const w of "ঠিক করে দিয়েছি। **দামের ঘর** এখন ঠিক জায়গায় আছে।\n\n- মোবাইলে মাপ ঠিক হয়েছে\n- বোতামের রং বদলেছে\n\n```css\n.price { font-size: 18px; }\n```\n".split(/(?<= )/)) { say({ content: w }); await wait(50) }
    end("stop")
  })
})
model.listen(0, "127.0.0.1", async () => {
  const at = `http://127.0.0.1:${model.address().port}`
  fs.writeFileSync(path.join(process.env.BDCODER_HOME, "profiles.json"), JSON.stringify([{ id: "mock", name: "BDCoder AI", format: "openai-chat", baseURL: at, model: "agnes-2.5-flash", models: [{ id: "agnes-2.5-flash" }, { id: "qwen-3-coder" }], noAuth: true }]))
  fs.writeFileSync(path.join(process.env.BDCODER_HOME, "workspaces-backup.json"), JSON.stringify({ workspaces: dirs.map((dir, i) => ({ dir, name: ["Dokan Website", "School App", "Blog"][i] })) }))
  const engine = require(path.join(root, "sdk")).createVibe({ permission: "ask" }).engine
  const { RemoteServer } = require(path.join(root, "core/remote/server"))
  engine.remote = new RemoteServer(engine, { name: "Farhan-PC" })
  engine.createSession({ dir: dirs[0], profile: "mock", title: "হোম পেজের ব্যানার বদলানো" })
  await engine.remote.start()
  // GET /code: a pairing link for the phone. GET /work: work starts here, not on the phone.
  http.createServer((req, res) => {
    if (req.url === "/code") return res.end(engine.remote.pairCode().link.replace(/a=[^&]*/, "a=" + encodeURIComponent(seenAs)))
    if (req.url === "/work") {
      const s = engine.createSession({ dir: dirs[1], profile: "mock", title: "রেজাল্টের পাতা" })
      ;(async () => { for await (const _ of engine.prompt(s.id, "রেজাল্টের পাতা ঠিক করো")) void _ })().catch(() => {})
      return res.end(s.id)
    }
    res.end(JSON.stringify({ phones: engine.remote.status().devices, busy: engine.runs.size, chats: engine.listSessions().length }))
  }).listen(41950, "127.0.0.1", () => console.log("ready"))
})
