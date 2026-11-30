"use strict"
/**
 * Media tools: make a video, turn text into speech, turn speech into text.
 * They use the user's custom providers whose API format is "video" or "audio"
 * (Add provider -> API format), and are offered only while one is set up.
 * Each call follows the normal permission mode (it may cost provider credit).
 */
const fs = require("fs")
const path = require("path")
const profiles = require("../llm/profiles")
const media = require("../llm/media")
const { resolvePath } = require("./fsutil")

const modelIds = (p) => (Array.isArray(p.models) && p.models.length ? p.models.map((m) => String(m && m.id)) : [String(p.model || "")]).filter(Boolean)
/** This provider's models of one kind ("video" / "audio"). */
const modelsOfKind = (p, kind) => modelIds(p).filter((id) => media.modelKind(id, (p.models || []).find((m) => m && String(m.id) === id)) === kind)

/**
 * Usable providers for one kind (enabled, with a key or no auth needed): those
 * with that API format, and OpenAI-style chat providers that list a model of
 * that kind (Agnes AI lists its video model next to its chat models).
 */
function providersOf(ctx, format) {
  const engine = ctx && ctx.engine
  const home = engine && engine.home
  let list = []
  try { list = engine.listProfiles() } catch {}
  const usable = (p) => p && !p.disabled && p.format !== "anthropic" && (p.noAuth || profiles.hasKey(p, home))
  const own = list.filter((p) => usable(p) && p.format === format)
  const listed = list.filter((p) => usable(p) && p.format !== format && modelsOfKind(p, format).length)
  return [...own, ...listed]
}

/** "provider/model", a model id, or a provider id -> { profile, model }. */
function choose(ctx, format, wanted) {
  const list = providersOf(ctx, format)
  const kind = format === "video" ? "video" : "audio"
  if (!list.length) throw new Error(`No ${kind} provider is set up. Ask the user to add one: Settings -> Model settings -> Add provider, API format "${kind === "video" ? "Video (/videos)" : "Audio (/audio/speech, /audio/transcriptions)"}". Nothing was done.`)
  const w = String(wanted || "").trim()
  const modelsOf = modelIds
  // the default model: one of this kind, else (for a video/audio provider) its own model
  const defaultOf = (p) => modelsOfKind(p, format)[0] || String(p.model || modelsOf(p)[0] || "")
  if (w) {
    const slash = w.indexOf("/")
    if (slash > 0) {
      const p = list.find((x) => x.id === w.slice(0, slash))
      if (p) return { profile: p, model: w.slice(slash + 1) }
    }
    const byProvider = list.find((p) => p.id === w)
    if (byProvider) return { profile: byProvider, model: defaultOf(byProvider) }
    const byModel = list.find((p) => modelsOf(p).includes(w))
    if (byModel) return { profile: byModel, model: w }
    // an id the list does not show: send it to the first provider as-is
    return { profile: list[0], model: w }
  }
  const p = list[0]
  return { profile: p, model: defaultOf(p) }
}

const keyOf = (ctx, p) => (p.noAuth ? "" : profiles.getKey(p, ctx.engine && ctx.engine.home))
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "media"
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")
const EXT = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/aac": "aac", "audio/flac": "flac", "audio/mp4": "m4a", "audio/webm": "webm" }

function outPath(c, out, folder, name, ext) {
  if (out) return resolvePath(c.cwd, out)
  return path.join(c.cwd, folder, `${slug(name)}-${stamp()}.${ext}`)
}
function save(abs, bytes) {
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, bytes)
}
const rel = (c, abs) => path.relative(c.cwd, abs).replace(/\\/g, "/") || abs
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

const video_generate = {
  name: "video_generate",
  description: "Make a video from a text description with the user's video provider (custom provider with the Video API format). It runs as a job and can take minutes; the finished file is saved in the project (videos/ by default). Uses provider credit, so make one video per request unless the user asks for more.",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "What the video shows: subject, action, setting, style, camera." },
      model: { type: "string", description: "Optional: model id or provider/model. Default: the video provider's model." },
      seconds: { type: "number", description: "Optional length in seconds, if the model supports it." },
      size: { type: "string", description: "Optional size such as 1280x720 or 720x1280, if the model supports it." },
      options: { type: "object", description: "Optional extra fields the provider's video API accepts (for example mode, width, height, aspect_ratio, image_url)." },
      out: { type: "string", description: "Optional file path for the video, relative to the project." },
    },
    required: ["prompt"],
  },
  perm: (a) => ({ tool: "video_generate", subject: String(a.model || "video") }),
  paths: (a, c) => (a.out ? [resolvePath(c.cwd, a.out)] : []),
  async run(a, c) {
    const { profile, model } = choose(c, "video", a.model)
    c.emit && c.emit({ type: "notice", text: `Making the video with ${profile.name || profile.id} · ${model || "default model"}. This can take a few minutes.` })
    let last = ""
    const r = await media.generateVideo(profile, keyOf(c, profile), {
      prompt: a.prompt, model, seconds: a.seconds, size: a.size, options: a.options && typeof a.options === "object" ? a.options : undefined, signal: c.signal,
      onProgress: ({ status, progress }) => {
        const line = `${status || "working"}${progress != null ? ` ${progress}%` : ""}`
        if (line !== last && c.emit) { last = line; c.emit({ type: "notice", text: `Video: ${line}` }) }
      },
    })
    const ext = EXT[String(r.contentType).split(";")[0].trim().toLowerCase()] || "mp4"
    const abs = outPath(c, a.out, "videos", a.prompt, ext)
    save(abs, r.bytes)
    return `Video saved: ${rel(c, abs)} (${kb(r.bytes.length)}, ${profile.name || profile.id} · ${r.model || model}${r.id ? `, job ${r.id}` : ""}).`
  },
}

const audio_speech = {
  name: "audio_speech",
  description: "Turn text into spoken audio with the user's audio provider (custom provider with the Audio API format) and save the file in the project (audio/ by default). Uses provider credit.",
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "The words to speak." },
      voice: { type: "string", description: "Optional voice name the provider offers (default: alloy)." },
      model: { type: "string", description: "Optional: model id or provider/model. Default: the audio provider's model." },
      format: { type: "string", enum: ["mp3", "wav", "opus", "aac", "flac", "pcm"], description: "Audio file type (default mp3)." },
      instructions: { type: "string", description: "Optional speaking style (tone, speed, emotion), if the model supports it." },
      out: { type: "string", description: "Optional file path for the audio, relative to the project." },
    },
    required: ["text"],
  },
  perm: (a) => ({ tool: "audio_speech", subject: String(a.model || "speech") }),
  paths: (a, c) => (a.out ? [resolvePath(c.cwd, a.out)] : []),
  async run(a, c) {
    const { profile, model } = choose(c, "audio", a.model)
    const r = await media.speech(profile, keyOf(c, profile), { text: a.text, voice: a.voice, model, format: a.format, instructions: a.instructions, signal: c.signal })
    const ext = r.format === "pcm" ? "pcm" : EXT[String(r.contentType).split(";")[0].trim().toLowerCase()] || r.format || "mp3"
    const abs = outPath(c, a.out, "audio", a.text, ext)
    save(abs, r.bytes)
    return `Audio saved: ${rel(c, abs)} (${kb(r.bytes.length)}, ${profile.name || profile.id} · ${r.model || model}).`
  },
}

const MAX_AUDIO = 50 * 1024 * 1024
const audio_transcribe = {
  name: "audio_transcribe",
  description: "Turn speech in an audio or video file from the project into text with the user's audio provider (custom provider with the Audio API format). Uses provider credit.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The audio file (mp3, wav, m4a, ogg, webm, flac, mp4...)." },
      language: { type: "string", description: "Optional language code such as bn, en, hi." },
      model: { type: "string", description: "Optional: model id or provider/model. Default: the audio provider's model." },
      prompt: { type: "string", description: "Optional words or names that appear in the audio, to help spelling." },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: "audio_transcribe", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const abs = resolvePath(c.cwd, a.path)
    let st
    try { st = fs.statSync(abs) } catch { throw new Error(`File not found: ${a.path}`) }
    if (!st.isFile()) throw new Error(`${a.path} is not a file.`)
    if (st.size > MAX_AUDIO) throw new Error(`${a.path} is ${kb(st.size)}; the limit is 50 MB. Cut it into parts first.`)
    const { profile, model } = choose(c, "audio", a.model)
    const r = await media.transcribe(profile, keyOf(c, profile), { bytes: fs.readFileSync(abs), fileName: path.basename(abs), model, language: a.language, prompt: a.prompt, signal: c.signal })
    const text = String(r.text || "").trim()
    return text ? `Transcript of ${rel(c, abs)} (${profile.name || profile.id} · ${r.model || model}):\n\n${text}` : `The provider found no speech in ${rel(c, abs)}.`
  },
}

const ALL = [video_generate, audio_speech, audio_transcribe]

/** The media tools this engine can offer now (only formats that have a provider). */
function available(engine) {
  const ctx = { engine }
  const out = []
  if (providersOf(ctx, "video").length) out.push(video_generate)
  if (providersOf(ctx, "audio").length) out.push(audio_speech, audio_transcribe)
  return out
}

module.exports = { ALL, available, _internal: { choose, providersOf } }
