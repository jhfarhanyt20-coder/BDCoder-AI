"use strict"
const { envGet } = require("./env")
/**
 * Voice input for the message box: speech -> text, Bangla and English.
 *
 * Where the text comes from, first match wins:
 *  1. composer.json "voice.provider" (a provider id, optional "voice.model")
 *  2. an Audio provider (API format "audio") that lists a transcription model
 *  3. the chat's own provider when it offers speech-to-text through the
 *     OpenAI-style POST {base}/audio/transcriptions (OpenAI, Groq, or a provider
 *     that lists a whisper / transcribe model)
 *  4. a local command: composer.json "voice.command" (with {file} and {lang}),
 *     faster-whisper (whisper-ctranslate2, or Python with faster_whisper) or
 *     whisper.cpp (whisper-cli + a ggml model file; needs ffmpeg)
 * The text is only returned; the caller puts it in the box for review, it is
 * never sent on its own.
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { execFile, spawn } = require("node:child_process")
const profiles = require("./llm/profiles")
const media = require("./llm/media")
const { homeDir } = require("./util")

const LANGUAGES = { auto: "", bn: "bn", en: "en" }
const TRANSCRIBE = /whisper|transcri|scribe|(^|[\/_.-])stt([_.-]|$)/i
const EXT = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/flac": "flac" }
const MAX_BYTES = 25 * 1024 * 1024
const NONE = "Voice input needs speech-to-text. Add an OpenAI or Groq key (they offer whisper), add an Audio provider with a transcription model in Settings → Model settings, or install faster-whisper or whisper.cpp on this computer."

function voiceConfig(home = homeDir()) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, "composer.json"), "utf8").replace(/^﻿/, ""))
    const v = value && typeof value.voice === "object" && value.voice ? value.voice : {}
    return { provider: typeof v.provider === "string" ? v.provider : "", model: typeof v.model === "string" ? v.model : "", language: LANGUAGES[v.language] !== undefined ? v.language : "auto", command: typeof v.command === "string" ? v.command : "", localModel: typeof v.localModel === "string" ? v.localModel : "" }
  } catch { return { provider: "", model: "", language: "auto", command: "", localModel: "" } }
}
function setVoiceConfig(home = homeDir(), patch = {}) {
  const file = path.join(home, "composer.json")
  let value = {}
  try { value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")) || {} } catch {}
  const v = { ...(value.voice && typeof value.voice === "object" ? value.voice : {}) }
  for (const k of ["provider", "model", "language", "command", "localModel"]) if (patch[k] !== undefined) v[k] = String(patch[k] || "")
  if (v.language && LANGUAGES[v.language] === undefined) throw new Error("Voice language must be auto, bn or en.")
  value.voice = v
  fs.mkdirSync(home, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n")
  fs.renameSync(tmp, file)
  return voiceConfig(home)
}

const modelIds = (p) => [...new Set([...(Array.isArray(p.models) ? p.models.map((m) => (m && typeof m === "object" ? m.id : m)) : []), p.model].filter(Boolean).map(String))]
function hostOf(p) { try { return new URL(String(p.baseURL || "")).hostname.toLowerCase() } catch { return "" } }
/** The speech-to-text model this provider offers, or "". */
function sttModel(p) {
  if (!p || p.disabled || p.format === "anthropic" || p.format === "video") return ""
  const listed = modelIds(p).find((id) => TRANSCRIBE.test(id))
  if (listed) return listed
  const host = hostOf(p)
  if (host === "api.openai.com") return "whisper-1"
  if (host === "api.groq.com") return "whisper-large-v3-turbo"
  return ""
}
const usable = (p, home) => { try { return !!p && !p.disabled && (p.noAuth || profiles.hasKey(p, home)) } catch { return false } }

/** Pick the provider that will transcribe, or null. */
function pickProvider({ home = homeDir(), profileId } = {}) {
  const cfg = voiceConfig(home)
  let list = []
  try { list = profiles.listProfiles(home) } catch {}
  if (cfg.provider) {
    const p = list.find((x) => x.id === cfg.provider)
    if (p && usable(p, home)) return { profile: p, model: cfg.model || sttModel(p) || String(p.model || "") }
  }
  const audio = list.find((p) => p.format === "audio" && usable(p, home) && modelIds(p).some((id) => TRANSCRIBE.test(id)))
  if (audio) return { profile: audio, model: modelIds(audio).find((id) => TRANSCRIBE.test(id)) }
  const current = profileId ? list.find((p) => p.id === profileId) : null
  if (current && usable(current, home) && sttModel(current)) return { profile: current, model: sttModel(current) }
  for (const p of list) if (usable(p, home) && sttModel(p)) return { profile: p, model: sttModel(p) }
  return null
}

/* ---------------- local commands ---------------- */

function which(name) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean)
  const exts = process.platform === "win32" ? ["", ...String(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").map((e) => e.toLowerCase())] : [""]
  for (const dir of dirs) for (const ext of exts) {
    const file = path.join(dir, name + ext)
    try { if (fs.statSync(file).isFile()) return file } catch {}
  }
  return ""
}
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: opts.timeout || 10 * 60 * 1000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } }, (error, stdout, stderr) => {
    if (error) { error.stderr = String(stderr || ""); reject(error) } else resolve(String(stdout || ""))
  })
})
let pythonCache = null
async function pythonWithFasterWhisper() {
  if (pythonCache !== null) return pythonCache
  pythonCache = ""
  for (const py of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
    const file = which(py)
    if (!file) continue
    try { await run(file, ["-c", "import faster_whisper"], { timeout: 15000 }); pythonCache = file; break } catch {}
  }
  return pythonCache
}
function whisperCppModel(home, cfg) {
  const want = cfg.localModel || envGet("WHISPER_MODEL") || ""
  if (want && /\.bin$/i.test(want) && fs.existsSync(want)) return want
  for (const dir of [path.join(home, "whisper"), path.join(os.homedir(), ".cache", "whisper")]) {
    try {
      const hit = fs.readdirSync(dir).filter((n) => /^ggml-.*\.bin$/i.test(n)).sort((a, b) => (/large|medium|small/.test(b) ? 1 : 0) - (/large|medium|small/.test(a) ? 1 : 0))[0]
      if (hit) return path.join(dir, hit)
    } catch {}
  }
  return ""
}
/** What local speech-to-text is installed: { kind, command, ... } or null. */
async function findLocal(home = homeDir()) {
  const cfg = voiceConfig(home)
  if (cfg.command) return { kind: "command", command: cfg.command }
  const ct2 = which("whisper-ctranslate2")
  if (ct2) return { kind: "faster-whisper", command: ct2 }
  const py = await pythonWithFasterWhisper()
  if (py) return { kind: "faster-whisper-python", command: py }
  const cpp = which("whisper-cli") || which("whisper-cpp")
  const model = cpp ? whisperCppModel(home, cfg) : ""
  const ffmpeg = which("ffmpeg")
  if (cpp && model && ffmpeg) return { kind: "whisper.cpp", command: cpp, model, ffmpeg }
  return null
}
function splitCommand(line) {
  const out = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
async function transcribeLocal(local, file, language, home) {
  const cfg = voiceConfig(home)
  const lang = LANGUAGES[language] || ""
  if (local.kind === "command") {
    const parts = splitCommand(local.command).map((p) => p.replace(/\{file\}/g, file).replace(/\{lang\}/g, lang || "auto"))
    if (!parts.length) throw new Error("voice.command is empty.")
    return (await run(parts[0], parts.slice(1))).trim()
  }
  if (local.kind === "faster-whisper") {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-voice-out-"))
    try {
      await run(local.command, [file, "--model", cfg.localModel || "small", "--output_dir", out, "--output_format", "txt", ...(lang ? ["--language", lang] : [])])
      const txt = fs.readdirSync(out).find((n) => n.endsWith(".txt"))
      return txt ? fs.readFileSync(path.join(out, txt), "utf8").trim() : ""
    } finally { fs.rmSync(out, { recursive: true, force: true }) }
  }
  if (local.kind === "faster-whisper-python") {
    const code = "import sys\nfrom faster_whisper import WhisperModel\nm=WhisperModel(sys.argv[2],device='auto',compute_type='int8')\nsegs,_=m.transcribe(sys.argv[1],language=(sys.argv[3] or None))\nprint(''.join(s.text for s in segs).strip())"
    return (await run(local.command, ["-c", code, file, cfg.localModel || "small", lang])).trim()
  }
  if (local.kind === "whisper.cpp") {
    const wav = file.replace(/\.[^.]+$/, "") + ".16k.wav"
    await run(local.ffmpeg, ["-y", "-loglevel", "error", "-i", file, "-ar", "16000", "-ac", "1", wav])
    try {
      const text = await run(local.command, ["-m", local.model, "-f", wav, "-nt", "-np", "-l", lang || "auto"])
      return text.replace(/\[[^\]]*\]/g, "").replace(/\s+\n/g, "\n").trim()
    } finally { fs.rmSync(wav, { force: true }) }
  }
  throw new Error("Unknown local speech-to-text.")
}

/* ---------------- public ---------------- */

/** What voice input would use right now (no recording, no network). */
async function status({ home = homeDir(), profileId, local = true } = {}) {
  const cfg = voiceConfig(home)
  const picked = pickProvider({ home, profileId })
  if (picked) return { available: true, via: "provider", provider: picked.profile.id, model: picked.model, language: cfg.language, message: `Speech-to-text: ${picked.profile.label || picked.profile.id} (${picked.model})` }
  const found = local ? await findLocal(home) : null
  if (found) return { available: true, via: "local", local: found.kind, language: cfg.language, message: `Speech-to-text on this computer: ${found.kind}` }
  return { available: false, via: "none", language: cfg.language, message: NONE }
}

/**
 * Audio bytes -> { text, via, provider, model }. Throws with a clear message
 * when no speech-to-text is set up.
 */
async function transcribe({ home = homeDir(), profileId, bytes, mime = "audio/webm", language, signal } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : bytes instanceof Uint8Array ? Buffer.from(bytes) : Array.isArray(bytes) ? Buffer.from(bytes) : bytes && bytes.buffer ? Buffer.from(bytes.buffer) : null
  if (!buf || !buf.length) throw new Error("Nothing was recorded. Check the microphone and try again.")
  if (buf.length > MAX_BYTES) throw new Error("The recording is too long (over 25 MB). Record a shorter part.")
  const cfg = voiceConfig(home)
  const lang = language !== undefined && LANGUAGES[language] !== undefined ? language : cfg.language
  const ext = EXT[String(mime).split(";")[0].trim().toLowerCase()] || "webm"
  const picked = pickProvider({ home, profileId })
  if (picked) {
    const key = picked.profile.noAuth ? "" : profiles.getKey(picked.profile, home)
    const r = await media.transcribe(picked.profile, key, { bytes: buf, fileName: `voice.${ext}`, model: picked.model, language: LANGUAGES[lang] || undefined, signal })
    return { text: String(r.text || "").trim(), via: "provider", provider: picked.profile.id, model: picked.model }
  }
  const local = await findLocal(home)
  if (!local) throw new Error(NONE)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-voice-"))
  const file = path.join(dir, `voice.${ext}`)
  try {
    fs.writeFileSync(file, buf)
    const text = await transcribeLocal(local, file, lang, home)
    return { text: text.trim(), via: "local", local: local.kind }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

/**
 * CLI: how to record from the default microphone into a wav file, or null.
 * sox ("rec"/"sox -d") is tried first, then ffmpeg with the platform's input.
 */
function recorder(file, { platform = process.platform, find = which } = {}) {
  const rec = find("rec")
  if (rec) return { tool: "sox", command: rec, args: ["-q", "-c", "1", "-r", "16000", file], stop: "signal" }
  const sox = find("sox")
  if (sox) return { tool: "sox", command: sox, args: ["-q", "-d", "-c", "1", "-r", "16000", file], stop: "signal" }
  const ffmpeg = find("ffmpeg")
  if (!ffmpeg) return null
  const input = platform === "win32" ? ["-f", "dshow", "-i", `audio=${envGet("MIC") || "default"}`]
    : platform === "darwin" ? ["-f", "avfoundation", "-i", ":0"]
      : ["-f", "pulse", "-i", "default"]
  return { tool: "ffmpeg", command: ffmpeg, args: ["-y", "-loglevel", "error", ...input, "-ac", "1", "-ar", "16000", "-flush_packets", "1", file], stop: "q" }
}
/** Windows ffmpeg needs a device name: the first audio device dshow lists. */
function windowsMic(ffmpeg) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], { timeout: 10000, windowsHide: true, encoding: "utf8" }, (_e, _out, err) => {
      const m = /"([^"]+)"\s*\(audio\)/.exec(String(err || ""))
      resolve(m ? m[1] : "")
    })
  })
}
/**
 * Loudness of the sound added to a growing wav file since the last call: one
 * number from 0 to 1 per 50 ms (16 kHz mono 16-bit), for the wave on screen.
 */
function levelReader(file) {
  let at = 100 // past the wav header (even, so samples stay aligned)
  return () => {
    const out = []
    let fd = null
    try {
      fd = fs.openSync(file, "r")
      const have = fs.fstatSync(fd).size - at
      const take = Math.min(64000, have - (have % 1600))
      if (take <= 0) return out
      const buf = Buffer.alloc(take)
      fs.readSync(fd, buf, 0, take, at)
      at += take
      for (let i = 0; i < take; i += 1600) {
        let sum = 0
        for (let j = i; j < i + 1600; j += 2) { const v = buf.readInt16LE(j) / 32768; sum += v * v }
        out.push(Math.min(1, Math.round(Math.sqrt(sum / 800) * 600) / 100))
      }
    } catch {} finally { if (fd !== null) try { fs.closeSync(fd) } catch {} }
    return out
  }
}
/**
 * Start recording; returns { stop(): Promise<Buffer>, levels(), tool } or throws
 * when nothing can record. Windows needs no extra program (voice-windows.js).
 */
async function startRecording({ platform = process.platform } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-rec-"))
  const file = path.join(dir, "voice.wav")
  const plan = recorder(file, { platform })
  if (!plan && platform === "win32") {
    const clean = () => fs.rmSync(dir, { recursive: true, force: true })
    let rec
    try { rec = await require("./voice-windows").record(file) } catch (error) { clean(); throw error }
    return {
      tool: "Windows",
      levels: levelReader(file),
      async stop() {
        await rec.stop()
        try {
          const bytes = fs.readFileSync(file)
          if (bytes.length <= 44) throw new Error("empty")
          return bytes
        } catch { throw new Error("Nothing was recorded. Check the microphone in Windows Settings > Privacy > Microphone.") }
        finally { clean() }
      },
    }
  }
  if (!plan) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error("/voice needs sox or ffmpeg to record from the microphone. Install one of them (for example: winget install ffmpeg, brew install sox, or apt install sox), or use the mic button in the desktop app.") }
  if (plan.tool === "ffmpeg" && platform === "win32" && !envGet("MIC")) {
    const mic = await windowsMic(plan.command)
    if (!mic) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error("ffmpeg found no microphone. Set BDCODER_MIC to the device name from: ffmpeg -list_devices true -f dshow -i dummy") }
    plan.args[plan.args.indexOf("audio=default")] = `audio=${mic}`
  }
  const child = spawn(plan.command, plan.args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true })
  let stderr = ""
  child.stderr.on("data", (d) => { stderr += d; if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  const exited = new Promise((resolve) => child.on("close", resolve))
  child.on("error", () => {})
  return {
    tool: plan.tool,
    levels: levelReader(file),
    async stop() {
      if (plan.stop === "q") { try { child.stdin.write("q") ; child.stdin.end() } catch {} }
      else try { child.kill("SIGINT") } catch {}
      const timer = setTimeout(() => { try { child.kill() } catch {} }, 4000)
      await exited
      clearTimeout(timer)
      try {
        const bytes = fs.readFileSync(file)
        if (!bytes.length) throw new Error("empty")
        return bytes
      } catch { throw new Error("Nothing was recorded." + (stderr.trim() ? " " + stderr.trim().split("\n").pop() : "")) }
      finally { fs.rmSync(dir, { recursive: true, force: true }) }
    },
  }
}

/* ---- your own speech-to-text endpoint (set from the mic's right-click) ----
 * Any OpenAI-style server works: POST {base}/audio/transcriptions with a
 * whisper-type model (OpenAI, Groq, a local whisper server, a gateway).
 * It is saved as a normal Audio provider, so the key sits in the encrypted
 * key store like every other key, and the voice config points at it. */
const VOICE_PROFILE = "voice-whisper"

/** "https://host/v1/audio/transcriptions" or ".../v1/" -> "https://host/v1" */
function cleanVoiceURL(value) {
  let s = String(value || "").trim()
  if (!s) throw new Error("Enter the base URL of the speech-to-text API, for example https://api.groq.com/openai/v1")
  if (!/^[a-z]+:\/\//i.test(s)) s = "https://" + s
  s = s.replace(/\/+$/, "").replace(/\/audio\/transcriptions$/i, "").replace(/\/+$/, "")
  const url = profiles.checkProviderURL ? profiles.checkProviderURL(s) : new URL(s)
  return String(url.href || s).replace(/\/+$/, "")
}

/** What the mic's settings box shows. The key itself is never returned. */
function voiceEndpoint(home = homeDir()) {
  const cfg = voiceConfig(home)
  let p = null
  try { p = profiles.listProfiles(home).find((x) => x.id === VOICE_PROFILE) || null } catch {}
  let hasKey = false
  try { hasKey = !!p && profiles.hasKey(p, home) } catch {}
  return { active: cfg.provider === VOICE_PROFILE && !!p, baseURL: p ? String(p.baseURL || "") : "", model: p ? String(cfg.model || p.model || "") : "", hasKey, maskedKey: hasKey ? "••••••••" : "", language: cfg.language }
}
/** The saved key itself, for the eye button (same as a provider's key in Model settings). */
function voiceEndpointKey(home = homeDir()) {
  let p = null
  try { p = profiles.listProfiles(home).find((x) => x.id === VOICE_PROFILE) || null } catch {}
  if (!p || p.noAuth) return { key: "" }
  try { return { key: profiles.getKey(p, home) || "" } } catch { return { key: "" } }
}

/** Save the endpoint and use it for voice. An empty key keeps the saved one. */
function setVoiceEndpoint(home = homeDir(), { baseURL, apiKey, model } = {}) {
  const base = cleanVoiceURL(baseURL)
  const m = String(model || "").trim()
  if (!m) throw new Error("Enter the model name, for example whisper-large-v3-turbo or whisper-1")
  if (m.length > 200 || /[\s\0]/.test(m)) throw new Error("The model name looks wrong (no spaces, at most 200 characters).")
  const key = String(apiKey == null ? "" : apiKey).trim().replace(/^bearer\s+/i, "")
  // a saved key belongs to its server: moving to another server drops it
  let prev = null
  try { prev = profiles.listProfiles(home).find((x) => x.id === VOICE_PROFILE) || null } catch {}
  const moved = !!prev && profiles.originChanged(prev, base)
  // a local server (localhost / LAN) may need no key at all
  const local = (() => { try { return profiles.isPrivateHost(new URL(base).hostname) } catch { return false } })()
  const keptKey = !!prev && !moved && !prev.noAuth && (() => { try { return profiles.hasKey(prev, home) } catch { return false } })()
  // check everything before writing anything
  if (!key && !keptKey && !local) throw new Error("Enter the API key for this speech-to-text server.")
  if (moved && !key) profiles.setKey(VOICE_PROFILE, "", home)
  profiles.upsertProfile({ id: VOICE_PROFILE, name: "Voice (speech-to-text)", format: "audio", baseURL: base, model: m, models: [m], noAuth: false }, home)
  if (key) profiles.setKey(VOICE_PROFILE, key, home)
  const p = profiles.listProfiles(home).find((x) => x.id === VOICE_PROFILE)
  if (p && local && !profiles.hasKey(p, home)) profiles.upsertProfile({ id: VOICE_PROFILE, noAuth: true }, home)
  setVoiceConfig(home, { provider: VOICE_PROFILE, model: m })
  return voiceEndpoint(home)
}

/** Back to automatic: the chat's provider, an Audio provider or a local whisper. */
function clearVoiceEndpoint(home = homeDir()) {
  if (voiceConfig(home).provider === VOICE_PROFILE) setVoiceConfig(home, { provider: "", model: "" })
  return voiceEndpoint(home)
}

module.exports = { VOICE_PROFILE, cleanVoiceURL, voiceEndpoint, voiceEndpointKey, setVoiceEndpoint, clearVoiceEndpoint, LANGUAGES, NONE, voiceConfig, setVoiceConfig, sttModel, pickProvider, findLocal, status, transcribe, recorder, startRecording, levelReader, which, _internal: { splitCommand, transcribeLocal } }
