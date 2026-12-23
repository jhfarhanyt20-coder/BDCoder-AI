"use strict"
/**
 * Where the free "BDCoder AI" models are reached. In order:
 *   DIRECT   this computer talks to the free models itself. The website only checks
 *            the sign-in and counts the request; the app token never goes further.
 *   RELAY    a small server that does the same for people who cannot reach DIRECT
 *            (blocked or too many requests from their address). It may be asleep.
 *   WEBSITE  answers too, but its host refuses prompts with shell commands.
 */
const WEBSITE = "https://bdcoderai.onrender.com"
const RELAY = "https://8790-agrftlnzlkdm3yn2ea2bxnev6u.instabox.tech"
const DIRECT = "https://ai-gateway.kilo.ai/api/v1"
const CHAT = "/v1/chat/completions"
// Up to 0.3.44: a Railway host that is gone; never send the user's token there.
const OLD_HOST = /^https:\/\/vibecoder-website-production\.up\.railway\.app(\/|$)/i
const PATIENCE_MS = 9000 // Auto moves on when a model says nothing for this long
const RESTING = "The free models cannot be reached right now. Try again in a few minutes, or choose another provider in the model list."
const NOT_FOR_CODING = "This free model is not available for coding work right now. Choose Auto or another free model."

/** A saved free-model address -> the one to use now. */
const currentBase = (baseURL) => (OLD_HOST.test(String(baseURL || "")) ? WEBSITE + "/v1" : baseURL)
const isFree = (url) => String(url) === WEBSITE + CHAT

/** Our own servers' answers are JSON errors with a code; anything else came from a host in between. */
function ownAnswer(body) {
  try { return typeof JSON.parse(body).error.code === "string" } catch { return false }
}
/** After the relay's host could not deliver: the website, or null. */
function fallbackFor(url, body) {
  if (String(url) !== RELAY + CHAT || (body !== undefined && ownAnswer(body))) return null
  return WEBSITE + CHAT
}

const slow = new Map() // model -> until when Auto tries it last

/** Reads until the first real piece, so a silent model can still be replaced. */
async function begin(stream, giveUp) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const held = []
  let seen = ""
  const stop = new Promise((_, reject) => giveUp.addEventListener("abort", () => reject(new Error("silent")), { once: true }))
  stop.catch(() => {})
  try {
    while (!/^data:/m.test(seen)) {
      const { value, done } = await Promise.race([reader.read(), stop])
      if (done) break
      held.push(value)
      seen += decoder.decode(value, { stream: true })
    }
  } catch (e) {
    reader.cancel().catch(() => {})
    throw e
  }
  return { reader, held }
}

/** The stream as it came, watching for the usage line; `end(usage)` runs once, also when it is cancelled. */
function watched({ reader, held }, end) {
  const decoder = new TextDecoder()
  let rest = ""
  let usage = null
  let over = false
  const finish = () => { if (!over) { over = true; end(usage) } }
  const look = (chunk) => {
    rest += decoder.decode(chunk, { stream: true })
    const lines = rest.split("\n")
    rest = lines.pop()
    for (const line of lines) if (line.startsWith("data:") && line.includes('"usage"')) try { usage = JSON.parse(line.slice(5)).usage || usage } catch {}
  }
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = held.length ? { value: held.shift(), done: false } : await reader.read()
        if (done) { finish(); return controller.close() }
        look(value)
        controller.enqueue(value)
      } catch (e) { finish(); controller.error(e) }
    },
    cancel(reason) { finish(); return reader.cancel(reason) },
  })
}

/**
 * One free-model request from this computer.
 * Returns { response } when a model answers, { status, body, headers } for an answer that must
 * be shown (signed out, daily limit, conversation too long), null: try the relay, or
 * undefined: only the website can answer for this model.
 */
async function direct({ headers = {}, body, signal, fetch: fetcher = globalThis.fetch, patience = PATIENCE_MS }) {
  const authorization = headers.authorization || headers.Authorization
  if (!authorization || !body || !body.stream) return null
  const ask = (path, data) => fetcher(WEBSITE + path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization }, body: JSON.stringify(data), signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal && path.endsWith("start") ? [signal] : [])]), redirect: "error" })
  let plan
  try {
    const start = await ask("/v1/relay/start", { model: String(body.model || "") })
    if (!start.ok) {
      const text = await start.text()
      return ownAnswer(text) ? { status: start.status, body: text, headers: start.headers } : null
    }
    plan = await start.json()
  } catch (e) {
    if (signal && signal.aborted) throw e
    return null
  }
  if (plan.relay === false) return undefined
  if (!Array.isArray(plan.models) || !plan.models.length) return null
  const report = (failed, usage) => { ask("/v1/relay/finish", { id: plan.id, failed, ...(usage ? { usage: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens } } : {}) }).catch(() => {}) }

  const now = Date.now()
  const late = (m) => (slow.get(m.upstream) || 0) > now
  const auto = plan.models.length > 1
  const models = auto ? [...plan.models.filter((m) => !late(m)), ...plan.models.filter(late)] : plan.models
  for (const model of models) {
    const waiting = new AbortController()
    const timer = setTimeout(() => waiting.abort(), auto ? patience : 120000)
    try {
      // Only the conversation goes there: no app token, no name, no e-mail.
      const res = await fetcher(DIRECT + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ ...body, model: model.upstream, user: plan.user }),
        signal: AbortSignal.any([waiting.signal, ...(signal ? [signal] : [])]),
        redirect: "error",
      })
      if (res.ok && res.body) {
        const started = await begin(res.body, waiting.signal)
        return { response: new Response(watched(started, (usage) => report(false, usage)), { status: 200, headers: { "content-type": res.headers.get("content-type") || "text/event-stream" } }) }
      }
      const text = await res.text().catch(() => "")
      if (res.status === 429) slow.set(model.upstream, Date.now() + 60000)
      const gone = res.status === 400 && /model[^.]{0,60}(not found|not exist|does not exist|unknown|invalid|unavailable|deprecated|no longer)/i.test(text)
      if ((res.status === 400 && !gone) || res.status === 413) {
        report(true)
        return { status: res.status, body: text, headers: res.headers }
      }
    } catch (e) {
      if (signal && signal.aborted) { report(true); throw e }
      if (waiting.signal.aborted) slow.set(model.upstream, Date.now() + 10 * 60000)
    } finally {
      clearTimeout(timer)
    }
  }
  report(true)
  return null
}

module.exports = { WEBSITE, RELAY, DIRECT, CHAT, currentBase, isFree, fallbackFor, ownAnswer, direct, RESTING, NOT_FOR_CODING }
