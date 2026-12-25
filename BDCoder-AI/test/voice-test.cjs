"use strict"
// Voice input: speech-to-text through the provider's /audio/transcriptions
// (mocked here), Bangla and English, a clear message when nothing can
// transcribe, the CLI recorder choice and the app wiring (mic only on press).
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const http = require("http")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-voice-"))
process.env.BDCODER_HOME = home
for (const k of ["OPENAI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY"]) delete process.env[k]
const savedPath = process.env.PATH
const profiles = require("../core/llm/profiles")
const voice = require("../core/voice")
const mic = require("../electron/mic-permission.cjs")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")

;(async () => {
  const seen = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on("data", (d) => chunks.push(d))
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("latin1")
      seen.push({ url: req.url, auth: req.headers.authorization, type: req.headers["content-type"], body })
      if (req.url !== "/v1/audio/transcriptions") { res.writeHead(404); res.end("{}"); return }
      const lang = /name="language"\r\n\r\n([a-z]+)/.exec(body)?.[1] || ""
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ text: lang === "bn" ? "আমার ফাইলটা ঠিক করো" : "fix my file" }))
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port
  try {
    // nothing set up: a clear message, never a crash (local tools hidden)
    process.env.PATH = ""
    let st = await voice.status({ home, local: false })
    assert.equal(st.available, false); assert.match(st.message, /speech-to-text/i); assert.match(st.message, /Groq|OpenAI/)
    await assert.rejects(voice.transcribe({ home, bytes: Buffer.from("abc") }), /Voice input needs speech-to-text/)
    await assert.rejects(voice.transcribe({ home, bytes: Buffer.alloc(0) }), /Nothing was recorded/)
    process.env.PATH = savedPath

    // which providers offer speech-to-text
    assert.equal(voice.sttModel({ baseURL: "https://api.openai.com/v1", format: "openai-chat" }), "whisper-1")
    assert.equal(voice.sttModel({ baseURL: "https://api.groq.com/openai/v1", format: "openai-chat" }), "whisper-large-v3-turbo")
    assert.equal(voice.sttModel({ baseURL: "https://api.anthropic.com", format: "anthropic" }), "")
    assert.equal(voice.sttModel({ baseURL: "https://x.example/v1", format: "openai-chat", models: [{ id: "chat-1" }, { id: "whisper-large-v3" }] }), "whisper-large-v3")

    // a provider with whisper (mocked)
    profiles.upsertProfile({ id: "mock-stt", label: "Mock", format: "openai-chat", baseURL: `http://127.0.0.1:${port}/v1`, model: "chat-1", models: [{ id: "chat-1" }, { id: "whisper-1" }] }, home)
    profiles.setKey("mock-stt", "test-key-123", home)
    st = await voice.status({ home, profileId: "mock-stt", local: false })
    assert.equal(st.available, true); assert.equal(st.via, "provider"); assert.equal(st.model, "whisper-1")
    const audio = Buffer.from("RIFF....WAVEfake-audio")
    let r = await voice.transcribe({ home, profileId: "mock-stt", bytes: new Uint8Array(audio), mime: "audio/webm;codecs=opus", language: "en" })
    assert.equal(r.text, "fix my file"); assert.equal(r.via, "provider")
    const last = seen.at(-1)
    assert.equal(last.auth, "Bearer test-key-123")
    assert.match(last.type, /multipart\/form-data/)
    assert.match(last.body, /name="model"\r\n\r\nwhisper-1/)
    assert.match(last.body, /filename="voice\.webm"/)
    r = await voice.transcribe({ home, profileId: "mock-stt", bytes: audio, language: "bn" })
    assert.equal(r.text, "আমার ফাইলটা ঠিক করো", "Bangla comes back as Bangla")
    // auto: no language field; the saved language is used when none is passed
    await voice.transcribe({ home, profileId: "mock-stt", bytes: audio, language: "auto" })
    assert.ok(!/name="language"/.test(seen.at(-1).body))
    voice.setVoiceConfig(home, { language: "bn" })
    r = await voice.transcribe({ home, profileId: "mock-stt", bytes: audio })
    assert.equal(r.text, "আমার ফাইলটা ঠিক করো")
    assert.throws(() => voice.setVoiceConfig(home, { language: "fr" }), /auto, bn or en/)
    assert.equal(voice.voiceConfig(home).language, "bn")

    // a local command (composer.json voice.command) when no provider can
    profiles.setKey("mock-stt", "", home)
    const script = path.join(home, "fake-stt.js")
    fs.writeFileSync(script, "process.stdout.write('local text ' + process.argv[3] + ' ' + require('fs').readFileSync(process.argv[2], 'utf8'))")
    voice.setVoiceConfig(home, { command: `"${process.execPath}" "${script}" {file} {lang}` })
    process.env.PATH = ""
    r = await voice.transcribe({ home, bytes: Buffer.from("hello"), mime: "audio/wav" })
    assert.equal(r.via, "local"); assert.equal(r.text, "local text bn hello")
    process.env.PATH = savedPath

    // CLI recorder: sox first, then ffmpeg per platform, else a clear "install" message
    const f = (have) => (name) => (have.includes(name) ? "/bin/" + name : "")
    assert.equal(voice.recorder("o.wav", { find: f(["rec", "ffmpeg"]) }).tool, "sox")
    assert.deepEqual(voice.recorder("o.wav", { platform: "darwin", find: f(["ffmpeg"]) }).args.slice(3, 7), ["-f", "avfoundation", "-i", ":0"])
    assert.ok(voice.recorder("o.wav", { platform: "linux", find: f(["ffmpeg"]) }).args.includes("pulse"))
    assert.equal(voice.recorder("o.wav", { find: f([]) }), null)
    // sound levels come from the growing wav file: quiet, loud, then nothing new
    {
      const wav = path.join(home, "levels.wav")
      const loud = Buffer.alloc(1600); for (let i = 0; i < 1600; i += 2) loud.writeInt16LE(i % 4 ? 9000 : -9000, i)
      fs.writeFileSync(wav, Buffer.concat([Buffer.alloc(100), Buffer.alloc(1600), loud]))
      const levels = voice.levelReader(wav)
      const [quiet, high] = levels()
      assert.equal(quiet, 0); assert.ok(high > 0.8)
      assert.deepEqual(levels(), [])
      fs.appendFileSync(wav, loud); assert.equal(levels().length, 1)
      assert.deepEqual(voice.levelReader(path.join(home, "none.wav"))(), [])
    }
    // Windows' own recorder: waits until the microphone is on, stops by a file, says why it failed
    {
      const { EventEmitter } = require("node:events")
      const win = require("../core/voice-windows")
      const child = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} })
      const c1 = child(), target = path.join(home, "it's.wav"); let told = ""
      const p1 = win.record(target, { launch: (t) => { told = t; return c1 } })
      c1.stdout.emit("data", "ready\r\n")
      const r1 = await p1
      assert.ok(told.includes("it''s.wav"), "a quote in the folder name is safe")
      setTimeout(() => c1.emit("close", 0), 5)
      await r1.stop()
      assert.ok(fs.existsSync(target + ".stop"))
      const c2 = child(); const p2 = win.record(target, { launch: () => c2 })
      c2.stderr.emit("data", "No microphone was found.\r\n"); c2.emit("close", 2)
      await assert.rejects(p2, /No microphone was found/)
    }
    process.env.PATH = ""
    await assert.rejects(voice.startRecording({ platform: "linux" }), /needs sox or ffmpeg/)
    process.env.PATH = savedPath

    // microphone permission: only audio, only the app's own page
    const win = { webContents: {}, isDestroyed: () => false }
    const entry = "file:///app/renderer/index.html"
    assert.equal(mic.isAppMic(win, win.webContents, "media", entry, ["audio"], entry), true)
    assert.equal(mic.isAppMic(win, win.webContents, "media", entry, ["audio", "video"], entry), false)
    assert.equal(mic.isAppMic(win, {}, "media", entry, ["audio"], entry), false)
    assert.equal(mic.isAppMic(win, win.webContents, "media", "https://evil.example", ["audio"], entry), false)
    assert.equal(mic.isAppMic(win, win.webContents, "notifications", entry, ["audio"], entry), false)

    // wiring: mic button, never auto-sent, CLI /voice
    const html = read("renderer/index.html")
    assert.ok(html.includes('id="btn-voice"') && html.includes('id="voice-language"'))
    const extras = read("renderer/composer-extras.js")
    assert.match(extras, /getUserMedia\(\{ audio: true \}\)/)
    const onstop = extras.slice(extras.indexOf("rec.onstop"), extras.indexOf("rec.start()"))
    assert.match(onstop, /insertText\(/); assert.ok(!/ACT\.send|send\(\)/.test(onstop), "voice text is never sent by itself")
    assert.ok(extras.indexOf("getUserMedia") > extras.indexOf("async function toggleVoice"), "microphone only after the button is pressed")
    assert.match(read("electron/main.cjs"), /mic\.requestHandler\(win, APP_ENTRY, pane\.isPane\)/)
    assert.match(read("cli/chat.js"), /case "voice": \{/)
    console.log("PASS voice: provider transcription (mocked, Bangla + English), local command, clear message when unavailable, CLI recorder, mic permission, wiring")
  } finally { process.env.PATH = savedPath; server.close() }
})().catch((e) => { console.error("FAIL voice\n", e); process.exit(1) })
