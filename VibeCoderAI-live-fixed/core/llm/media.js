"use strict"
/**
 * Video and audio providers (custom providers with the "video" or "audio" API
 * format). They do not chat; the agent reaches them through the media tools.
 *
 * Video (OpenAI-style, used by Agnes AI, OpenRouter and compatible gateways):
 *   POST {base}/videos               -> a job id
 *   GET  {polling_url | base/videos/{id}} until the job is done
 *   the finished video: a URL in the job, or GET {base}/videos/{id}/content
 * Audio (OpenAI-style, used by OpenAI, OpenRouter, Groq and compatible gateways):
 *   POST {base}/audio/speech          text -> audio bytes
 *   POST {base}/audio/transcriptions  audio file -> text (multipart)
 */
const { authHeaders, PRODUCT_HEADERS } = require("./http")

const MEDIA_FORMATS = ["video", "audio"]
const isMediaFormat = (f) => MEDIA_FORMATS.includes(String(f || ""))

// What a model does, read from its id (or an explicit "kind" on the saved row).
// Switching a provider's format never breaks anything: chat models keep
// chatting (a video/audio provider sends them to /chat/completions), and video /
// audio models stay out of chat wherever they are listed.
const VIDEO_MODEL = /video|sora|(^|[\/_.-])veo([_.-]|\d|$)|kling|seedance|hailuo|(^|[\/_.-])(t2v|i2v|r2v)([_.-]|$)|runway|gen-?4|dream-?machine|(^|[\/_.-])ray-?\d/i
const AUDIO_MODEL = /(^|[\/_.-])tts([_.-]|\d|$)|text-to-speech|speech|whisper|transcri|(^|[\/_.-])stt([_.-]|$)|playai|(^|[\/_.-])aura-|eleven_|elevenlabs|scribe|(^|[\/_.-])music([_.-]|\d|$)/i
function modelKind(id, row) {
  const k = row && typeof row.kind === "string" ? row.kind.toLowerCase() : ""
  if (k === "chat" || k === "video" || k === "audio") return k
  const s = String(id || "")
  if (VIDEO_MODEL.test(s)) return "video"
  if (AUDIO_MODEL.test(s)) return "audio"
  return "chat"
}
const rowOf = (profile, id) => (Array.isArray(profile && profile.models) ? profile.models.find((m) => m && String(m.id) === String(id)) : null) || null
/**
 * What this model does for THIS provider. The provider's API format is the
 * switch: a Video provider's models are video models, an Audio provider's are
 * audio models (an id that is clearly the other media kind keeps that kind), and
 * a chat provider's models are what their ids say. An explicit row "kind" wins.
 */
function effectiveKind(profile, id) {
  const row = rowOf(profile, id)
  const own = modelKind(id, row)
  const k = row && typeof row.kind === "string" ? row.kind.toLowerCase() : ""
  if (k === "chat" || k === "video" || k === "audio") return k
  const f = profile && profile.format
  if (f === "video" || f === "audio") {
    if (own !== "chat") return own
    // a chat-looking id: when the provider lists models that are clearly of this
    // kind, this one is a chat model (hidden here); when none are, the user's own
    // names are trusted and every model is of this kind
    const ids = Array.isArray(profile.models) && profile.models.length ? profile.models.map((m) => m && m.id) : [profile.model]
    const anyOfKind = ids.some((x) => x && modelKind(x, rowOf(profile, x)) === f)
    return anyOfKind ? "chat" : f
  }
  if (f === "anthropic") return "chat"
  return own
}
/** The kind of model the composer lists for this provider: its API format decides. */
const viewKind = (profile) => (isMediaFormat(profile && profile.format) ? profile.format : "chat")
/** Can this model of this provider take part in chat? */
const isChatModel = (profile, id) => effectiveKind(profile, id) === "chat"
/** The format a chat request to this provider uses (video/audio providers speak OpenAI-style chat). */
const chatFormat = (profile) => (isMediaFormat(profile && profile.format) ? "openai-chat" : profile && profile.format)

const DONE = /^(completed?|succeeded|success|done|finished|ready)$/i
const FAILED = /^(failed|failure|error|errored|cancell?ed|expired|rejected|timeout)$/i
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i

const trimBase = (b) => String(b || "").replace(/\/+$/, "")

function headersFor(profile, apiKey, extra = {}) {
  return { ...PRODUCT_HEADERS, ...authHeaders(profile.baseURL, apiKey), ...(profile.headers || {}), ...extra }
}

/** Only a URL on the provider's own origin may carry the API key. */
function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin } catch { return false }
}

async function readError(res) {
  let text = ""
  try { text = await res.text() } catch {}
  let msg = text
  try {
    const j = JSON.parse(text)
    msg = (j.error && (j.error.message || j.error)) || j.message || j.detail || text
  } catch {}
  const e = new Error(`HTTP ${res.status}: ${String(typeof msg === "string" ? msg : JSON.stringify(msg)).slice(0, 600)}`)
  e.status = res.status
  e.body = text
  return e
}

async function request(url, init, signal, timeoutMs = 120000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(new Error("timeout")), timeoutMs)
  const onAbort = () => ctl.abort(signal.reason || new Error("Stopped."))
  if (signal) {
    if (signal.aborted) throw new Error("Stopped.")
    signal.addEventListener("abort", onAbort, { once: true })
  }
  try {
    // never follow a redirect blindly: the key must not travel to another host
    const res = await fetch(url, { ...init, signal: ctl.signal, redirect: "manual" })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location")
      if (!loc) throw await readError(res)
      const next = new URL(loc, url).href
      const keep = sameOrigin(next, url)
      const h = { ...(init.headers || {}) }
      if (!keep) for (const k of Object.keys(h)) if (/^(authorization|api-key|x-api-key)$/i.test(k)) delete h[k]
      return await fetch(next, { ...init, headers: h, signal: ctl.signal })
    }
    return res
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener("abort", onAbort)
  }
}

/* ---------------- video ---------------- */

const pick = (...v) => v.find((x) => x != null && x !== "")
const jobOf = (j) => (j && typeof j === "object" ? (j.data && typeof j.data === "object" && !Array.isArray(j.data) ? { ...j.data, ...j } : j) : {})

function jobId(j) {
  const d = jobOf(j)
  return pick(d.id, d.video_id, d.task_id, d.job_id, d.generation_id, d.data && d.data.id)
}
function jobStatus(j) {
  const d = jobOf(j)
  return String(pick(d.status, d.state, d.task_status, d.data && d.data.status, "") || "")
}
/** The first video link anywhere in the job object. */
function videoUrl(j) {
  const seen = new Set()
  const keys = ["url", "video_url", "videoUrl", "download_url", "content_url", "file_url", "uri", "output", "outputs", "result", "results", "video", "videos", "data", "unsigned_urls", "urls"]
  const walk = (v, depth) => {
    if (v == null || depth > 6) return ""
    if (typeof v === "string") return /^https?:\/\//i.test(v) && (VIDEO_EXT.test(v) || depth > 0) ? v : ""
    if (typeof v !== "object" || seen.has(v)) return ""
    seen.add(v)
    if (Array.isArray(v)) {
      for (const x of v) { const u = walk(x, depth + 1); if (u) return u }
      return ""
    }
    for (const k of keys) if (k in v) { const u = walk(v[k], depth + 1); if (u) return u }
    return ""
  }
  // prefer an obvious .mp4 anywhere, then a link under a known key
  const flat = JSON.stringify(j || {}).match(/https?:\/\/[^"\s]+?\.(?:mp4|webm|mov|m4v)(?:\?[^"\s]*)?(?=")/i)
  if (flat) return flat[0].replace(/\\u0026/g, "&").replace(/\\\//g, "/")
  return walk(j, 0)
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms)
  if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("Stopped.")) }, { once: true })
})

/**
 * Create a video and wait for it. Returns { bytes, contentType, id, model, url }.
 * opts: { prompt, model, seconds, size, options (extra body fields), timeoutMs, pollMs, signal, onProgress }
 */
async function generateVideo(profile, apiKey, opts = {}) {
  const base = trimBase(profile.baseURL)
  if (!base) throw new Error("This video provider has no base URL.")
  const model = String(opts.model || profile.model || "")
  if (!opts.prompt || !String(opts.prompt).trim()) throw new Error("Describe the video to make (prompt).")
  const body = { ...((profile.quirks && profile.quirks.extraBody) || {}), ...(opts.options || {}), ...(model ? { model } : {}), prompt: String(opts.prompt) }
  if (opts.seconds != null && body.seconds == null) body.seconds = opts.seconds
  if (opts.size && body.size == null) body.size = opts.size
  const json = { "content-type": "application/json", accept: "application/json" }
  const post = () => request(`${base}/videos`, { method: "POST", headers: headersFor(profile, apiKey, json), body: JSON.stringify(body) }, opts.signal)
  let res = await post()
  // A provider that needs one more field names it in a 400 (Agnes Video 2.5:
  // "mode is required"; text-to-video is "text"). Add it once and retry.
  for (let tries = 0; !res.ok && tries < 2 && (res.status === 400 || res.status === 422); tries++) {
    const err = await readError(res)
    const text = String(err.body || err.message || "")
    if (body.mode == null && /\bmode\b/i.test(text)) body.mode = "text"
    else if (body.seconds == null && /\b(seconds|duration)\b/i.test(text) && /required|missing/i.test(text)) body.seconds = 5
    else throw err
    res = await post()
  }
  // A busy provider (429 / 503 "queue is full"): wait and try again for a while.
  const busyUntil = Date.now() + Math.max(0, Number(opts.busyWaitMs ?? 3 * 60 * 1000))
  while (!res.ok && (res.status === 429 || res.status === 503) && Date.now() < busyUntil) {
    try { await res.text() } catch {}
    if (typeof opts.onProgress === "function") { try { opts.onProgress({ status: "provider busy, waiting to retry" }) } catch {} }
    const after = Number(res.headers.get("retry-after")) || 0
    await sleep(Math.min(30000, Math.max(Number(opts.busyRetryMs) || 10000, after * 1000)), opts.signal)
    res = await post()
  }
  if (!res.ok) {
    const e = await readError(res)
    if (e.status === 429 || e.status === 503) e.message = `The video provider is busy (${e.message}). Try again in a few minutes.`
    throw e
  }
  let job = {}
  try { job = await res.json() } catch {}
  const id = jobId(job)
  const pollMs = Math.max(200, Number(opts.pollMs) || 5000)
  const deadline = Date.now() + Math.max(10000, Number(opts.timeoutMs) || 15 * 60 * 1000)
  const root = (() => { try { return new URL(base).origin } catch { return base } })()
  const polling = job.polling_url ? new URL(job.polling_url, base + "/").href : ""
  const pollUrls = [
    polling,
    id ? `${base}/videos/${encodeURIComponent(id)}` : "",
    // Agnes AI's recommended status route
    id ? `${root}/agnesapi?video_id=${encodeURIComponent(id)}${model ? `&model_name=${encodeURIComponent(model)}` : ""}` : "",
  ].filter(Boolean)
  let url = videoUrl(job)
  let status = jobStatus(job)
  let which = 0
  while (!url && !DONE.test(status)) {
    if (FAILED.test(status)) throw new Error(`The provider says the video failed (${status}).${job.error ? ` ${JSON.stringify(job.error).slice(0, 400)}` : ""}`)
    if (!id && !polling) throw new Error(`The provider did not return a job id or a video. Its answer: ${JSON.stringify(job).slice(0, 400)}`)
    if (Date.now() > deadline) throw new Error(`The video was not ready in time (last status: ${status || "unknown"}). Job id: ${id}.`)
    await sleep(pollMs, opts.signal)
    const r = await request(pollUrls[which], { method: "GET", headers: headersFor(profile, apiKey, { accept: "application/json" }) }, opts.signal)
    if (!r.ok) {
      // this status route is not served here: try the next one
      if ([404, 405].includes(r.status) && which < pollUrls.length - 1) { which++; continue }
      throw await readError(r)
    }
    try { job = await r.json() } catch { job = {} }
    status = jobStatus(job)
    url = videoUrl(job)
    if (typeof opts.onProgress === "function") { try { opts.onProgress({ status, progress: jobOf(job).progress }) } catch {} }
  }
  const target = url || `${base}/videos/${encodeURIComponent(id)}/content`
  // signed links from a CDN get no key; links on the provider's own host do
  const h = sameOrigin(target, base) ? headersFor(profile, apiKey) : { ...PRODUCT_HEADERS }
  const dl = await request(target, { method: "GET", headers: h }, opts.signal, 10 * 60 * 1000)
  if (!dl.ok) throw await readError(dl)
  const bytes = Buffer.from(await dl.arrayBuffer())
  if (!bytes.length) throw new Error("The provider sent an empty video file.")
  return { bytes, contentType: dl.headers.get("content-type") || "video/mp4", id, model, url: target }
}

/* ---------------- audio ---------------- */

const AUDIO_TYPES = { mp3: "audio/mpeg", wav: "audio/wav", opus: "audio/ogg", ogg: "audio/ogg", aac: "audio/aac", flac: "audio/flac", pcm: "audio/L16", m4a: "audio/mp4", webm: "audio/webm" }

/* ElevenLabs: its own routes, the key in xi-api-key (set by authHeaders). */
const isElevenLabs = (base) => { try { const h = new URL(base).hostname.toLowerCase(); return h === "elevenlabs.io" || h.endsWith(".elevenlabs.io") } catch { return false } }
const ELEVEN_FORMATS = { mp3: "mp3_44100_128", pcm: "pcm_24000", opus: "opus_48000_128", wav: "wav_44100", ulaw: "ulaw_8000" }

/** The voice to speak with: the one asked for, else the account's first voice. */
async function elevenVoice(profile, apiKey, base, wanted, signal) {
  if (wanted && wanted !== "alloy") return String(wanted)
  const res = await request(`${base}/voices`, { method: "GET", headers: headersFor(profile, apiKey, { accept: "application/json" }) }, signal)
  if (!res.ok) throw await readError(res)
  const j = await res.json().catch(() => ({}))
  const v = (Array.isArray(j.voices) ? j.voices : [])[0]
  if (!v || !v.voice_id) throw new Error("This ElevenLabs account has no voices yet. Add a voice in ElevenLabs, or give a voice id.")
  return String(v.voice_id)
}

async function elevenSpeech(profile, apiKey, base, opts) {
  const model = String(opts.model || profile.model || "")
  const format = String(opts.format || "mp3").toLowerCase()
  const voice = await elevenVoice(profile, apiKey, base, opts.voice, opts.signal)
  const body = { ...((profile.quirks && profile.quirks.extraBody) || {}), ...(opts.options || {}), text: String(opts.text), ...(model ? { model_id: model } : {}) }
  const q = `?output_format=${encodeURIComponent(ELEVEN_FORMATS[format] || ELEVEN_FORMATS.mp3)}`
  const res = await request(`${base}/text-to-speech/${encodeURIComponent(voice)}${q}`, { method: "POST", headers: headersFor(profile, apiKey, { "content-type": "application/json", accept: "audio/*" }), body: JSON.stringify(body) }, opts.signal, 5 * 60 * 1000)
  if (!res.ok) throw await readError(res)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length) throw new Error("ElevenLabs sent an empty audio file.")
  const fmt = ELEVEN_FORMATS[format] ? format : "mp3"
  return { bytes, contentType: res.headers.get("content-type") || AUDIO_TYPES[fmt] || "audio/mpeg", format: fmt, model, voice }
}

async function elevenTranscribe(profile, apiKey, base, opts) {
  const model = String(opts.model || profile.model || "")
  const form = new FormData()
  const name = opts.fileName || "audio.mp3"
  const ext = String(name.split(".").pop() || "").toLowerCase()
  form.append("file", new Blob([opts.bytes], { type: AUDIO_TYPES[ext] || "application/octet-stream" }), name)
  // ElevenLabs speech-to-text models are "scribe"; a text-to-speech model id cannot transcribe
  form.append("model_id", /scribe/i.test(model) ? model : "scribe_v1")
  if (opts.language) form.append("language_code", String(opts.language))
  for (const [k, v] of Object.entries(opts.options || {})) form.append(k, typeof v === "string" ? v : JSON.stringify(v))
  const res = await request(`${base}/speech-to-text`, { method: "POST", headers: headersFor(profile, apiKey), body: form }, opts.signal, 10 * 60 * 1000)
  if (!res.ok) throw await readError(res)
  const j = await res.json().catch(() => ({}))
  return { text: String(j.text || ""), raw: j, model: /scribe/i.test(model) ? model : "scribe_v1" }
}

/** Text to speech. Returns { bytes, contentType, format, model }. */
async function speech(profile, apiKey, opts = {}) {
  const base = trimBase(profile.baseURL)
  if (isElevenLabs(base) || (profile.quirks && profile.quirks.mediaApi === "elevenlabs")) {
    if (!opts.text || !String(opts.text).trim()) throw new Error("Give the text to speak.")
    return elevenSpeech(profile, apiKey, base, opts)
  }
  const model = String(opts.model || profile.model || "")
  if (!opts.text || !String(opts.text).trim()) throw new Error("Give the text to speak.")
  const format = String(opts.format || "mp3").toLowerCase()
  const body = { ...((profile.quirks && profile.quirks.extraBody) || {}), ...(opts.options || {}), ...(model ? { model } : {}), input: String(opts.text), voice: opts.voice || "alloy", response_format: format }
  if (opts.instructions) body.instructions = String(opts.instructions)
  if (opts.speed != null) body.speed = Number(opts.speed)
  const res = await request(`${base}/audio/speech`, { method: "POST", headers: headersFor(profile, apiKey, { "content-type": "application/json" }), body: JSON.stringify(body) }, opts.signal, 5 * 60 * 1000)
  if (!res.ok) throw await readError(res)
  const type = res.headers.get("content-type") || ""
  let bytes
  if (/json/i.test(type)) {
    // a few gateways answer JSON with base64 audio
    const j = await res.json()
    const b64 = pick(j.audio, j.data && (j.data.audio || (Array.isArray(j.data) && j.data[0] && j.data[0].b64_json)), j.b64_json, j.audio_base64)
    if (!b64) throw new Error(`The provider answered without audio: ${JSON.stringify(j).slice(0, 300)}`)
    bytes = Buffer.from(String(b64).replace(/^data:[^,]+,/, ""), "base64")
  } else bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length) throw new Error("The provider sent an empty audio file.")
  return { bytes, contentType: type && !/json/i.test(type) ? type : AUDIO_TYPES[format] || "audio/mpeg", format, model }
}

/** Speech to text. Returns { text, raw, model }. */
async function transcribe(profile, apiKey, opts = {}) {
  const base = trimBase(profile.baseURL)
  if (isElevenLabs(base) || (profile.quirks && profile.quirks.mediaApi === "elevenlabs")) {
    if (!opts.bytes || !opts.bytes.length) throw new Error("Give an audio file to transcribe.")
    return elevenTranscribe(profile, apiKey, base, opts)
  }
  const model = String(opts.model || profile.model || "")
  if (!opts.bytes || !opts.bytes.length) throw new Error("Give an audio file to transcribe.")
  const form = new FormData()
  const name = opts.fileName || "audio.mp3"
  const ext = String(name.split(".").pop() || "").toLowerCase()
  form.append("file", new Blob([opts.bytes], { type: AUDIO_TYPES[ext] || "application/octet-stream" }), name)
  if (model) form.append("model", model)
  if (opts.language) form.append("language", String(opts.language))
  if (opts.prompt) form.append("prompt", String(opts.prompt))
  form.append("response_format", opts.responseFormat || "json")
  for (const [k, v] of Object.entries(opts.options || {})) form.append(k, typeof v === "string" ? v : JSON.stringify(v))
  // the form sets its own multipart content-type
  const res = await request(`${base}/audio/transcriptions`, { method: "POST", headers: headersFor(profile, apiKey), body: form }, opts.signal, 10 * 60 * 1000)
  if (!res.ok) throw await readError(res)
  const text = await res.text()
  try {
    const j = JSON.parse(text)
    return { text: String(pick(j.text, j.transcript, j.data && j.data.text, "") || ""), raw: j, model }
  } catch {
    return { text, raw: text, model }
  }
}

/* ---------------- a media model picked in the composer ---------------- */

const fs = require("fs")
const path = require("path")
const TRANSCRIBE_MODEL = /whisper|transcri|scribe|(^|[\/_.-])stt([_.-]|$)/i
const AUDIO_FILE = /[^\s"'`<>|]+\.(?:mp3|wav|m4a|ogg|oga|opus|webm|flac|aac|mp4|mpeg|mpga)\b/gi
const FILE_EXT = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/aac": "aac", "audio/flac": "flac", "audio/mp4": "m4a" }
const fileSlug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "media"
const fileStamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** The text of the newest user message. */
function lastUserText(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role !== "user") continue
    const t = (m.parts || []).filter((p) => p && p.type === "text" && p.text).map((p) => p.text).join("\n").trim()
    if (t) return t
  }
  return ""
}

function saveInProject(cwd, folder, name, ext, bytes) {
  const dir = path.join(cwd, folder)
  fs.mkdirSync(dir, { recursive: true })
  const abs = path.join(dir, `${fileSlug(name)}-${fileStamp()}.${ext}`)
  fs.writeFileSync(abs, bytes)
  return { abs, rel: path.relative(cwd, abs).replace(/\\/g, "/") }
}

/**
 * Wait for a long job while reporting where it is. Jobs can take minutes (a
 * video render in a busy queue); without these lines the chat showed "No output
 * for 2 minutes". Yields reasoning lines (shown in the thinking box, and every
 * one counts as activity) at least every `everyMs`, then returns the result.
 */
async function* withProgress(start, label, everyMs = 10000) {
  let status = "", progress = null, done = false, result, error
  const job = start(({ status: s, progress: p }) => { status = s || status; progress = p == null ? progress : p })
  job.then((r) => { result = r; done = true }, (e) => { error = e; done = true })
  const t0 = Date.now()
  let last = ""
  yield { type: "reasoning", delta: `${label}\n` }
  while (!done) {
    await Promise.race([job.catch(() => {}), new Promise((r) => setTimeout(r, everyMs))])
    if (done) break
    const secs = Math.round((Date.now() - t0) / 1000)
    const line = `${status ? status.replace(/_/g, " ") : "working"}${progress != null ? ` ${progress}%` : ""} · ${secs} s`
    if (line !== last) { last = line; yield { type: "reasoning", delta: `${line}\n` } }
  }
  if (error) throw error
  return result
}

/**
 * Stream events for one composer turn with a video or audio model: the message
 * is the prompt (or, for a transcription model, names the audio file).
 */
async function* chatStream(profile, req) {
  const kind = effectiveKind(profile, profile.model)
  const text = lastUserText(req.messages)
  const label = `${profile.name || profile.id} · ${profile.model}`
  if (!text) {
    yield { type: "text", delta: `${label} needs a description: write what to make.` }
    yield { type: "finish", reason: "stop" }
    return
  }
  if (kind === "video") {
    yield { type: "notice", text: `Making the video with ${label}. This can take a few minutes.` }
    const r = yield* withProgress((onProgress) => generateVideo(profile, req.apiKey, { prompt: text, signal: req.signal, onProgress }),
      `Making the video with ${label}. A video usually takes 1 to 10 minutes.`)
    const ext = FILE_EXT[String(r.contentType).split(";")[0].trim().toLowerCase()] || "mp4"
    const out = saveInProject(req.cwd, "videos", text, ext, r.bytes)
    yield { type: "text", delta: `Video ready: [${out.rel}](${out.rel}) (${size(r.bytes.length)}, ${label}${r.id ? `, job ${r.id}` : ""}).` }
  } else if (TRANSCRIBE_MODEL.test(String(profile.model || ""))) {
    const names = [...new Set(text.match(AUDIO_FILE) || [])]
    const file = names.map((n) => path.resolve(req.cwd, n)).find((abs) => { try { return fs.statSync(abs).isFile() } catch { return false } })
    if (!file) {
      yield { type: "text", delta: `${label} turns speech into text. Write the audio file's name from this project (for example voice.mp3), and I will transcribe it.` }
      yield { type: "finish", reason: "stop" }
      return
    }
    const bytes = fs.readFileSync(file)
    if (bytes.length > 50 * 1024 * 1024) throw new Error(`${path.basename(file)} is ${size(bytes.length)}; the limit is 50 MB.`)
    yield { type: "notice", text: `Transcribing ${path.basename(file)} with ${label}.` }
    const r = yield* withProgress(() => transcribe(profile, req.apiKey, { bytes, fileName: path.basename(file), signal: req.signal }),
      `Transcribing ${path.basename(file)} with ${label}.`)
    yield { type: "text", delta: String(r.text || "").trim() || `No speech was found in ${path.basename(file)}.` }
  } else {
    yield { type: "notice", text: `Making the speech with ${label}.` }
    const r = yield* withProgress(() => speech(profile, req.apiKey, { text, signal: req.signal }), `Making the speech with ${label}.`)
    const ext = r.format === "pcm" ? "pcm" : FILE_EXT[String(r.contentType).split(";")[0].trim().toLowerCase()] || r.format || "mp3"
    const out = saveInProject(req.cwd, "audio", text, ext, r.bytes)
    yield { type: "text", delta: `Audio ready: [${out.rel}](${out.rel}) (${size(r.bytes.length)}, ${label}).` }
  }
  yield { type: "finish", reason: "stop" }
}

module.exports = { MEDIA_FORMATS, isMediaFormat, modelKind, effectiveKind, viewKind, isChatModel, chatFormat, chatStream, generateVideo, speech, transcribe, _internal: { jobId, jobStatus, videoUrl } }
