// ElevenLabs as an audio provider: its own text-to-speech and speech-to-text
// routes, the key in xi-api-key, its model list (model_id), the default voice,
// and the Add provider preset.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const http = require("node:http")
const media = require("../core/llm/media")
const { authHeaders } = require("../core/llm/http")

;(async () => {
  // the key travels in xi-api-key, never as a Bearer token
  const h = authHeaders("https://api.elevenlabs.io/v1", "sk_test")
  assert.equal(h["xi-api-key"], "sk_test")
  assert.equal(h.authorization, undefined)
  assert.equal(authHeaders("https://api.openai.com/v1", "k").authorization, "Bearer k")

  const seen = []
  const server = http.createServer((req, res) => {
    const raw = []
    req.on("data", (c) => raw.push(c))
    req.on("end", () => {
      const body = Buffer.concat(raw)
      seen.push({ method: req.method, url: req.url, type: req.headers["content-type"] || "", body })
      const json = (code, j) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(j)) }
      if (req.url === "/v1/voices") return json(200, { voices: [{ voice_id: "voiceA", name: "Rachel" }, { voice_id: "voiceB" }] })
      if (req.url.startsWith("/v1/text-to-speech/")) { res.writeHead(200, { "content-type": "audio/mpeg" }); return res.end(Buffer.from("ELEVENMP3")) }
      if (req.url === "/v1/speech-to-text") return json(200, { language_code: "ben", text: "কেমন আছেন" })
      if (req.url === "/v1/models") return json(200, [{ model_id: "eleven_multilingual_v2", name: "Eleven Multilingual v2" }, { model_id: "scribe_v1", name: "Scribe v1" }])
      json(404, { detail: "no route " + req.url })
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}/v1`
  const p = { id: "elevenlabs", name: "ElevenLabs", format: "audio", baseURL: base, model: "eleven_multilingual_v2", noAuth: true, quirks: { mediaApi: "elevenlabs" } }

  // speech: the first voice of the account when none is given, model_id + output_format
  let r = await media.speech(p, "k", { text: "ভাই কেমন আছো" })
  assert.equal(r.bytes.toString(), "ELEVENMP3")
  const tts = seen.find((s) => s.url.startsWith("/v1/text-to-speech/"))
  assert.equal(tts.url, "/v1/text-to-speech/voiceA?output_format=mp3_44100_128")
  assert.deepEqual(JSON.parse(tts.body.toString()), { text: "ভাই কেমন আছো", model_id: "eleven_multilingual_v2" })
  // a chosen voice is used as-is (no voice lookup)
  const before = seen.filter((s) => s.url === "/v1/voices").length
  await media.speech(p, "k", { text: "hi", voice: "voiceB" })
  assert.equal(seen.filter((s) => s.url === "/v1/voices").length, before)
  assert.ok(seen.some((s) => s.url.startsWith("/v1/text-to-speech/voiceB")))

  // speech to text: multipart to /speech-to-text with a scribe model
  r = await media.transcribe(p, "k", { bytes: Buffer.from("AUDIO"), fileName: "a.mp3", language: "bn" })
  assert.equal(r.text, "কেমন আছেন")
  const stt = seen.find((s) => s.url === "/v1/speech-to-text")
  assert.match(stt.type, /multipart\/form-data/)
  assert.ok(stt.body.toString().includes("scribe_v1") && stt.body.toString().includes('name="language_code"'))

  // model list: ids come from model_id
  const meta = require("../core/llm/provider-meta")
  const models = await meta.listRemoteModels({ baseURL: base, apiKey: "k", format: "chat" })
  assert.deepEqual(models.map((m) => m.id), ["eleven_multilingual_v2", "scribe_v1"])
  for (const m of models) assert.equal(media.modelKind(m.id), "audio")

  // the model picked in the composer speaks the message
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "vibe-eleven-"))
  const turn = []
  for await (const ev of require("../core/llm").stream(p, { apiKey: "k", cwd: dir, messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }] })) turn.push(ev)
  assert.match(turn.filter((e) => e.type === "text").map((e) => e.delta).join(""), /Audio ready: \[audio\/hello-/)
  fs.rmSync(dir, { recursive: true, force: true })

  // Add provider preset
  const models_js = fs.readFileSync(path.join(__dirname, "..", "renderer/app/models.js"), "utf8")
  assert.ok(models_js.includes('{ name: "ElevenLabs", baseURL: "https://api.elevenlabs.io/v1", apiFormat: "audio"'))

  server.close()
  console.log("PASS ElevenLabs: xi-api-key, text-to-speech with the account's voice, speech-to-text (scribe), model list, composer turn, Add provider preset")
})().catch((e) => { console.error(e); process.exit(1) })
