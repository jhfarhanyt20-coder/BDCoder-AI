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
  const res = await request(`${base}/videos`, { method: "POST", headers: headersFor(profile, apiKey, json), body: JSON.stringify(body) }, opts.signal)
  if (!res.ok) throw await readError(res)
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

/** Text to speech. Returns { bytes, contentType, format, model }. */
async function speech(profile, apiKey, opts = {}) {
  const base = trimBase(profile.baseURL)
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

module.exports = { MEDIA_FORMATS, isMediaFormat, generateVideo, speech, transcribe, _internal: { jobId, jobStatus, videoUrl } }
