"use strict"
const adapters = {
  "openai-chat": require("./openai-chat"),
  "openai-responses": require("./openai-responses"),
  anthropic: require("./anthropic"),
}
const { repairBaseUrl } = require("./provider-meta")

// OpenAI-compatible gateways validate function names against a restricted
// character set (and commonly a 64-character limit). Keep internal tool names
// unchanged; translate them only at the provider boundary and map returned
// calls back to the registered names before the agent loop sees them.
const validWireName = (name) => /^[A-Za-z0-9_-]{1,64}$/.test(name)
function normalizeToolNames(req) {
  const names = []
  const seen = new Set()
  const add = (name) => {
    if (typeof name !== "string" || !name || seen.has(name)) return
    seen.add(name)
    names.push(name)
  }
  for (const tool of req.tools || []) add(tool && tool.name)
  // Old session history can contain names from tools that are no longer
  // registered (for example, a disconnected MCP server). It must still be
  // serialized with a valid function name on strict providers.
  for (const message of req.messages || []) {
    if (message.role !== "assistant") continue
    for (const part of message.parts || []) if (part.type === "tool_call") add(part.name)
  }

  // Reserve already-valid names first so an invalid name like "a.b" cannot
  // steal the legitimate name "a_b" and create a handler collision.
  const reserved = new Set(names.filter(validWireName))
  const originalToWire = new Map()
  const wireToOriginal = new Map()
  const used = new Set()
  for (const original of names) {
    let candidate
    if (validWireName(original) && !used.has(original)) {
      candidate = original
    } else {
      const base = (original.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "tool")
      candidate = base
      let suffix = 2
      while (used.has(candidate) || (reserved.has(candidate) && candidate !== original)) {
        const tail = `_${suffix++}`
        candidate = base.slice(0, Math.max(1, 64 - tail.length)) + tail
      }
    }
    used.add(candidate)
    originalToWire.set(original, candidate)
    wireToOriginal.set(candidate, original)
  }

  const wireTools = (req.tools || []).map((tool) => ({
    ...tool,
    name: originalToWire.get(tool.name) || tool.name,
  }))
  const wireMessages = (req.messages || []).map((message) => {
    if (message.role !== "assistant") return message
    return {
      ...message,
      parts: (message.parts || []).map((part) =>
        part.type === "tool_call"
          ? { ...part, name: originalToWire.get(part.name) || part.name }
          : part,
      ),
    }
  })
  return { ...req, tools: wireTools, messages: wireMessages, wireToOriginal }
}

/** stream(profile, req) -> async iterable of canonical events:
 *  {type:"text"|"reasoning", delta} | {type:"tool_call", id, name, args} |
 *  {type:"usage", input, output, reasoning, cache:{read,write}} | {type:"finish", reason} */
function runtimeProfiles(profile) {
  const fixed = repairBaseUrl(profile.baseURL, profile.format)
  const first = {
    ...profile,
    baseURL: fixed.url || profile.baseURL,
    format: fixed.engineFormat || profile.format,
  }
  const out = [first]
  // Unknown OpenAI-compatible services commonly expose a dashboard at their
  // origin and the API at /v1. Retry that API base only after the first request
  // positively identifies an HTML/non-API response; normal API errors do not
  // trigger URL guessing.
  if (first.format === "openai-chat" || first.format === "openai-responses") {
    const base = String(first.baseURL || "").replace(/\/+$/, "")
    if (base && !/(?:\/v1|\/openai\/v1|\/api\/v1)$/i.test(base)) out.push({ ...first, baseURL: base + "/v1" })
  }
  return out.filter((candidate, index, list) => list.findIndex((other) => other.baseURL === candidate.baseURL && other.format === candidate.format) === index)
}

function shouldTryChat(error) {
  if (error?.code === "PROVIDER_NON_API_RESPONSE") return true
  if ([404, 405, 501].includes(error?.status)) return true
  return [401, 403].includes(error?.status) && /unauthori[sz]ed[_\s-]*client|client[^\n]{0,40}(?:not allowed|not authori[sz]ed|detected)/i.test(String(error?.body || ""))
}

/** A chat endpoint may refuse a model that exists only on the Responses API. */
function shouldTryResponses(error) {
  const status = Number(error?.status) || 0
  if (![400, 404, 405, 501].includes(status)) return false
  const body = String(error?.body || error?.message || "")
  return /\/v1\/responses\b|\bresponses api\b/i.test(body)
}

// Models that already proved they only exist on /responses skip the chat
// attempt next time (AgentRouter's gpt-5.6-sol and similar routers).
const responsesOnlyModels = new Set()
const modelKey = (profile) => `${profile.id || ""}/${profile.baseURL || ""}/${profile.model || ""}`

function stream(profile, req) {
  const media = require("./media")
  // A chat model of a video/audio provider still chats (OpenAI-style chat);
  // only a real video/audio model is refused.
  if (profile && media.isMediaFormat(profile.format) && media.isChatModel(profile, profile.model)) profile = { ...profile, format: "openai-chat" }
  // A video / audio model picked in the composer: the message is the prompt,
  // the file is made and saved, and the reply says where it is.
  if (profile && profile.format !== "anthropic" && !media.isChatModel(profile, profile.model) && req && req.cwd) return media.chatStream(profile, req)
  if (profile && (profile.format === "video" || profile.format === "audio")) {
    const kind = media.modelKind(profile.model) === "audio" || (profile.format === "audio" && media.modelKind(profile.model) !== "video") ? "audio" : "video"
    const e = new Error(`${profile.name || profile.id || "This provider"} is a ${kind} provider: it makes ${kind === "video" ? "videos" : "speech and transcripts"} and cannot chat. Pick a chat model for the conversation; the agent uses this provider through its ${kind === "video" ? "video_generate" : "audio_speech / audio_transcribe"} tool${kind === "video" ? "" : "s"}.`)
    e.code = "MEDIA_PROVIDER_NOT_CHAT"
    throw e
  }
  if (!profile || typeof profile !== "object" || !profile.format) {
    throw new Error(`Invalid model profile: missing format (expected openai-chat | openai-responses | anthropic)`)
  }
  if (!adapters[profile.format]) throw new Error(`Unknown format "${profile.format}" (use openai-chat | openai-responses | anthropic)`)

  const normalized = normalizeToolNames(req || {})
  const { wireToOriginal, ...wireReq } = normalized
  const remapEvents = async function* (iterable) {
    for await (const event of iterable) {
      if (event && (event.type === "tool_call" || event.type === "tool_progress") && wireToOriginal.has(event.name)) {
        yield { ...event, name: wireToOriginal.get(event.name) }
      } else yield event
    }
  }

  const runOne = async function* (candidate) {
    const adapter = adapters[candidate.format]
    if (candidate.format === "openai-responses") {
      // Some hosts (Groq, DeepSeek, ...) speak only /chat/completions: a 404 on
      // /responses falls back to chat using the SAME normalized tool-name map.
      try {
        yield* adapter.stream({ ...wireReq, profile: candidate })
      } catch (e) {
        if (shouldTryChat(e)) yield* adapters["openai-chat"].stream({ ...wireReq, profile: candidate })
        else throw e
      }
      return
    }
    if (candidate.format === "openai-chat") {
      // The reverse case: a router that exposes one model only on /responses
      // answers /chat/completions with a 400 telling us so (AgentRouter's
      // gpt-5.6-sol). Retry through the Responses adapter once, then remember it.
      const key = modelKey(candidate)
      if (responsesOnlyModels.has(key)) {
        yield* adapters["openai-responses"].stream({ ...wireReq, profile: candidate })
        return
      }
      try {
        yield* adapter.stream({ ...wireReq, profile: candidate })
      } catch (e) {
        if (!shouldTryResponses(e)) throw e
        yield* adapters["openai-responses"].stream({ ...wireReq, profile: candidate })
        responsesOnlyModels.add(key)
      }
      return
    }
    yield* adapter.stream({ ...wireReq, profile: candidate })
  }

  const robust = async function* () {
    const candidates = runtimeProfiles(profile)
    let lastError = null
    for (let i = 0; i < candidates.length; i++) {
      let emitted = false
      try {
        for await (const event of runOne(candidates[i])) {
          emitted = true
          yield event
        }
        return
      } catch (error) {
        lastError = error
        const canRepair = !emitted && error?.code === "PROVIDER_NON_API_RESPONSE" && i + 1 < candidates.length
        if (!canRepair) throw error
      }
    }
    if (lastError) throw lastError
  }
  return remapEvents(robust())
}
module.exports = { stream, adapters, normalizeToolNames, runtimeProfiles, shouldTryChat, shouldTryResponses, ...require("./http"), ...require("./sse") }
