// Video and audio providers: the "video" and "audio" API formats, the media
// client (job + polling + download, speech, transcription), the agent tools,
// and that such providers never take part in chat.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const http = require("node:http")
const media = require("../core/llm/media")
const tools = require("../core/tools/media")
const llm = require("../core/llm")

;(async () => {
  const seen = []
  let videoPolls = 0
  const server = http.createServer((req, res) => {
    const raw = []
    req.on("data", (c) => raw.push(c))
    req.on("end", () => {
      const body = Buffer.concat(raw)
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || "", type: req.headers["content-type"] || "", body })
      const json = (code, j) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(j)) }
      // OpenAI / OpenRouter style video job
      if (req.method === "POST" && req.url === "/v1/videos") {
        const j = JSON.parse(body.toString())
        if (j.model === "agnes-video") return json(200, { data: { task_id: "ag1", status: "queued" } })
        return json(200, { id: "vid1", status: "queued" })
      }
      if (req.url === "/v1/videos/vid1") { videoPolls++; return json(200, { id: "vid1", status: videoPolls < 2 ? "in_progress" : "completed", progress: videoPolls * 50 }) }
      if (req.url === "/v1/videos/vid1/content") { res.writeHead(200, { "content-type": "video/mp4" }); return res.end(Buffer.from("MP4DATA")) }
      // Agnes style: the legacy route is missing, the recommended one answers
      if (req.url === "/v1/videos/ag1") return json(404, { error: { message: "not found" } })
      if (req.url.startsWith("/agnesapi?video_id=ag1")) return json(200, { data: { status: "success", video_url: `http://127.0.0.1:${server.address().port}/files/ag1.mp4` } })
      if (req.url === "/files/ag1.mp4") { res.writeHead(200, { "content-type": "video/mp4" }); return res.end(Buffer.from("AGNESMP4")) }
      if (req.url === "/v1/audio/speech") { res.writeHead(200, { "content-type": "audio/mpeg" }); return res.end(Buffer.from("MP3DATA")) }
      if (req.url === "/v1/audio/transcriptions") return json(200, { text: "আসসালামু আলাইকুম" })
      json(404, { error: { message: "no route " + req.url } })
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}/v1`
  const videoP = { id: "vidprov", name: "Video Gate", format: "video", baseURL: base, model: "sora-like", noAuth: true }
  const audioP = { id: "audprov", name: "Audio Gate", format: "audio", baseURL: base, model: "tts-1", models: [{ id: "tts-1" }, { id: "whisper-1" }], noAuth: true }

  // 1. video job: create, poll until done, download from /content
  let r = await media.generateVideo(videoP, "k1", { prompt: "a red ball", seconds: 4, pollMs: 200 })
  assert.equal(r.bytes.toString(), "MP4DATA")
  const create = seen.find((s) => s.url === "/v1/videos" && s.method === "POST")
  assert.deepEqual(JSON.parse(create.body.toString()), { model: "sora-like", prompt: "a red ball", seconds: 4 })
  assert.equal(create.auth, "Bearer k1")

  // 2. Agnes style: id under data.task_id, legacy route 404 -> /agnesapi, video_url link
  r = await media.generateVideo({ ...videoP, model: "agnes-video" }, "k1", { prompt: "a cat", pollMs: 200 })
  assert.equal(r.bytes.toString(), "AGNESMP4")
  assert.ok(seen.some((s) => s.url.startsWith("/agnesapi?video_id=ag1&model_name=agnes-video")))

  // 3. speech + transcription
  r = await media.speech(audioP, "k2", { text: "hello", voice: "nova" })
  assert.equal(r.bytes.toString(), "MP3DATA")
  const sp = seen.find((s) => s.url === "/v1/audio/speech")
  assert.deepEqual(JSON.parse(sp.body.toString()), { model: "tts-1", input: "hello", voice: "nova", response_format: "mp3" })
  r = await media.transcribe(audioP, "k2", { bytes: Buffer.from("AUDIO"), fileName: "a.mp3", model: "whisper-1", language: "bn" })
  assert.equal(r.text, "আসসালামু আলাইকুম")
  const tr = seen.find((s) => s.url === "/v1/audio/transcriptions")
  assert.match(tr.type, /multipart\/form-data/)
  assert.ok(tr.body.toString().includes("whisper-1") && tr.body.toString().includes('name="language"'))

  // 4. agent tools: offered only with a provider, save into the project
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-media-"))
  const engineWith = (list) => ({ home: dir, listProfiles: () => list })
  assert.deepEqual(tools.available(engineWith([])).map((t) => t.name), [])
  assert.deepEqual(tools.available(engineWith([videoP, audioP])).map((t) => t.name), ["video_generate", "audio_speech", "audio_transcribe"])
  assert.deepEqual(tools.available(engineWith([{ ...videoP, disabled: true }])).map((t) => t.name), [])
  const ctx = { cwd: dir, engine: engineWith([videoP, audioP]), emit: () => {} }
  const byName = (n) => tools.ALL.find((t) => t.name === n)
  videoPolls = 0
  let out = await byName("video_generate").run({ prompt: "Sunset over the river", out: "clips/sun.mp4", options: { aspect_ratio: "16:9" } }, ctx)
  assert.match(out, /Video saved: clips\/sun\.mp4/)
  assert.equal(fs.readFileSync(path.join(dir, "clips/sun.mp4"), "utf8"), "MP4DATA")
  out = await byName("audio_speech").run({ text: "ভাই কেমন আছো", model: "audprov/tts-1" }, ctx)
  const saved = out.match(/Audio saved: (\S+)/)[1]
  assert.ok(saved.startsWith("audio/") && saved.endsWith(".mp3"), saved)
  fs.writeFileSync(path.join(dir, "voice.mp3"), "AUDIO")
  out = await byName("audio_transcribe").run({ path: "voice.mp3", model: "whisper-1" }, ctx)
  assert.match(out, /আসসালামু আলাইকুম/)
  await assert.rejects(() => byName("video_generate").run({ prompt: "x" }, { cwd: dir, engine: engineWith([]), emit: () => {} }), /No video provider is set up/)
  assert.equal(byName("video_generate").perm({ model: "m" }).tool, "video_generate")

  // 5. a video / audio model never chats; without a project folder it is refused
  assert.throws(() => llm.stream(videoP, { messages: [] }), /video provider: it makes videos and cannot chat/)
  assert.throws(() => llm.stream(audioP, { messages: [] }), /audio provider/)

  // 5b. model kinds, read from the id
  assert.equal(media.modelKind("agnes-video-2.5-flash"), "video")
  assert.equal(media.modelKind("agnes-3.0-flash"), "chat")
  assert.equal(media.modelKind("gpt-4o-mini-tts"), "audio")
  assert.equal(media.modelKind("whisper-1"), "audio")
  assert.equal(media.modelKind("claude-opus-5-5"), "chat")
  assert.equal(media.modelKind("my-model", { kind: "video" }), "video", "an explicit kind wins")

  // 5c. switching a chat provider to Video keeps its chat models chatting (OpenAI-style chat)
  const switched = { ...videoP, model: "agnes-3.0-flash", models: [{ id: "agnes-3.0-flash" }, { id: "agnes-video-2.5-flash" }] }
  assert.ok(media.isChatModel(switched, "agnes-3.0-flash") && !media.isChatModel(switched, "agnes-video-2.5-flash"))
  const chatSeen = []
  const chatServer = http.createServer((req, res) => {
    chatSeen.push(req.url)
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hi" } }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise((r2) => chatServer.listen(0, "127.0.0.1", r2))
  const chatEvents = []
  for await (const ev of llm.stream({ ...switched, baseURL: `http://127.0.0.1:${chatServer.address().port}/v1` }, { apiKey: "k", messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }] })) chatEvents.push(ev)
  chatServer.close()
  assert.ok(chatSeen.includes("/v1/chat/completions"), "chat model of a video provider uses /chat/completions")
  assert.ok(chatEvents.some((e) => e.type === "text" && e.delta === "hi"))

  // 5d. a video model picked in the composer: the message is the prompt, the file is saved
  const turnDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-media-turn-"))
  videoPolls = 0
  const turn = []
  const chatProv = { id: "agnes", name: "Agnes", format: "openai-chat", baseURL: base, model: "sora-like", models: [{ id: "agnes-3.0-flash" }, { id: "sora-like" }], noAuth: true }
  for await (const ev of llm.stream(chatProv, { apiKey: "k", cwd: turnDir, messages: [{ role: "user", parts: [{ type: "text", text: "A boat on the Padma" }] }] })) turn.push(ev)
  const reply = turn.filter((e) => e.type === "text").map((e) => e.delta).join("")
  assert.match(reply, /Video ready: \[videos\/a-boat-on-the-padma-[\d-]+\.mp4\]/)
  assert.equal(fs.readdirSync(path.join(turnDir, "videos")).length, 1)
  assert.equal(turn.at(-1).type, "finish")
  // speech model in the composer
  const speechTurn = []
  for await (const ev of llm.stream(audioP, { apiKey: "k", cwd: turnDir, messages: [{ role: "user", parts: [{ type: "text", text: "Hello brother" }] }] })) speechTurn.push(ev)
  assert.match(speechTurn.filter((e) => e.type === "text").map((e) => e.delta).join(""), /Audio ready: \[audio\/hello-brother-/)
  // transcription model in the composer: names a file of the project
  fs.writeFileSync(path.join(turnDir, "clip.mp3"), "AUDIO")
  const sttTurn = []
  for await (const ev of llm.stream({ ...audioP, model: "whisper-1" }, { apiKey: "k", cwd: turnDir, messages: [{ role: "user", parts: [{ type: "text", text: "লিখে দাও clip.mp3" }] }] })) sttTurn.push(ev)
  assert.match(sttTurn.filter((e) => e.type === "text").map((e) => e.delta).join(""), /আসসালামু আলাইকুম/)
  fs.rmSync(turnDir, { recursive: true, force: true })

  // 5e. tools also find a video model listed inside a chat provider
  const listedCtx = { cwd: dir, engine: engineWith([chatProv]), emit: () => {} }
  assert.deepEqual(tools.available(listedCtx.engine).map((t) => t.name), ["video_generate"])
  assert.equal(tools._internal.choose(listedCtx, "video").model, "sora-like")

  // 6. pickers and saving: app, CLI and control API know the two formats
  const R = path.join(__dirname, "..")
  const html = fs.readFileSync(path.join(R, "renderer/index.html"), "utf8")
  assert.ok(html.includes('<option value="video">Video (/videos)</option>') && html.includes('<option value="audio">'))
  const backend = fs.readFileSync(path.join(R, "electron/backend.cjs"), "utf8")
  assert.ok(backend.includes('if (fmt === "video" || fmt === "audio") return fmt'))
  assert.ok(backend.includes('name: String(m.name || m.id) + (kind === "chat" ? "" : ` · ${kind}`)'), "app picker marks video / audio models")
  const { modelChoices } = require("../cli/actions")
  const choices = modelChoices([{ id: "chatp", format: "openai-chat", model: "m1" }, { ...switched, models: [{ id: "agnes-3.0-flash" }, { id: "agnes-video-2.5-flash" }] }])
  assert.deepEqual(choices.map((x) => x.label), ["m1", "agnes-3.0-flash", "agnes-video-2.5-flash · video"], "CLI lists every model, video/audio marked")
  // one provider with chat, video and audio models: whatever its API format,
  // each model picks its own endpoint
  const mixed = { id: "mix", models: [{ id: "agnes-3.0-flash" }, { id: "agnes-video-2.5-flash" }, { id: "gpt-4o-mini-tts" }] }
  const kinds = (format) => mixed.models.map((m) => media.effectiveKind({ ...mixed, format }, m.id))
  for (const f of ["openai-chat", "openai-responses", "video", "audio"]) assert.deepEqual(kinds(f), ["chat", "video", "audio"], f)
  assert.deepEqual(kinds("anthropic"), ["chat", "chat", "chat"], "Anthropic providers are chat only")
  // a Video provider whose model names say nothing: all of them are video models
  assert.equal(media.effectiveKind({ format: "video", models: [{ id: "my-model" }] }, "my-model"), "video")
  // its chat models still chat when the Fallback model uses them
  assert.ok(media.isChatModel(switched, "agnes-3.0-flash"))
  assert.ok(true)
  assert.ok(!backend.includes('if (kind !== mediaModels.viewKind(p)) continue'), "app picker lists every model")
  // the Fallback model never runs a video / audio model
  const engineSrc0 = fs.readFileSync(path.join(R, "core/engine.js"), "utf8")
  assert.ok(engineSrc0.includes('if (profile && !require("./llm/media").isChatModel(profile, profile.model)) profile = null'))
  const control = fs.readFileSync(path.join(R, "core/control.js"), "utf8")
  assert.ok(control.includes('"anthropic", "video", "audio"].includes(p.format)'))
  const engineSrc = fs.readFileSync(path.join(R, "core/engine.js"), "utf8")
  assert.ok(engineSrc.includes('require("./tools/media").available(this)'))

  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
  console.log("PASS media providers: video and audio formats, job polling (OpenAI/OpenRouter and Agnes), speech, transcription, agent tools, never used for chat")
})().catch((e) => { console.error(e); process.exit(1) })

// A new chat never starts with the bare provider id "group" (Fallback model row first).
{
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "electron/backend.cjs"), "utf8")
  require("node:assert/strict").ok(src.includes('return first.providerID === "group" ? `group/${first.id}` : first.providerID'))
}
