"use strict"
/**
 * Beacon - the agent's web search tool (`websearch`).
 *
 * One query in, a short numbered list out (title, URL, snippet). Backends are
 * pluggable: the keyless default reads DuckDuckGo's HTML page (lite page as a
 * second try); Brave Search, Tavily, Serper and Exa are used when the user picks
 * one and saves its key. Keys live in <BDCODER_HOME>/auth.json under
 * "websearch:<backend>", encrypted exactly like provider keys (DPAPI on
 * Windows) - never in the repository. The picked backend lives in
 * <BDCODER_HOME>/websearch.json.
 *
 * Read-only: allowed by default (core/perm/rules.js).
 */
const fs = require("fs")
const path = require("path")
const { homeDir } = require("../util")

const BACKENDS = Object.freeze({
  duckduckgo: { id: "duckduckgo", label: "DuckDuckGo", needsKey: false, env: "", site: "https://duckduckgo.com" },
  brave: { id: "brave", label: "Brave Search", needsKey: true, env: "BRAVE_SEARCH_API_KEY", site: "https://brave.com/search/api/" },
  tavily: { id: "tavily", label: "Tavily", needsKey: true, env: "TAVILY_API_KEY", site: "https://tavily.com" },
  serper: { id: "serper", label: "Serper", needsKey: true, env: "SERPER_API_KEY", site: "https://serper.dev" },
  exa: { id: "exa", label: "Exa", needsKey: true, env: "EXA_API_KEY", site: "https://exa.ai" },
})
const DEFAULT_BACKEND = "duckduckgo"
const MAX_COUNT = 10
const DEFAULT_COUNT = 5
const DEFAULT_TIMEOUT_MS = 15000
const RECENCY = ["day", "week", "month", "year"]

const BROWSER_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
}

/* ---------- settings + keys ---------- */
const settingsFile = (home) => path.join(home || homeDir(), "websearch.json")
const keyId = (backend) => `websearch:${backend}`

function readJson(f, fallback) {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"))
  } catch {
    return fallback
  }
}

function normBackend(name) {
  const n = String(name == null ? "" : name).trim().toLowerCase().replace(/[\s_-]+/g, "")
  if (n === "ddg" || n === "duckduckgo" || n === "default" || n === "free") return "duckduckgo"
  if (n === "bravesearch") return "brave"
  return BACKENDS[n] ? n : ""
}

function loadSettings(home) {
  const s = readJson(settingsFile(home), {})
  return { backend: normBackend(s && s.backend) || DEFAULT_BACKEND }
}

function setBackend(name, home) {
  const backend = normBackend(name)
  if (!backend) throw new Error(`Unknown search backend "${name}". Choose one of: ${Object.keys(BACKENDS).join(", ")}.`)
  const f = settingsFile(home)
  const cur = readJson(f, {})
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify({ ...(cur && typeof cur === "object" ? cur : {}), backend }, null, 2))
  return backend
}

/** Save (or with an empty key, remove) a backend's key - same encrypted store as provider keys. */
function setKey(name, key, home) {
  const backend = normBackend(name)
  if (!backend || !BACKENDS[backend].needsKey) throw new Error(`"${name}" does not take a key. Keys are for: ${Object.values(BACKENDS).filter((b) => b.needsKey).map((b) => b.id).join(", ")}.`)
  require("../llm/profiles").setKey(keyId(backend), key, home)
  return backend
}

/** The key for a backend: env var first, then the encrypted store; "" when none. */
function getKey(name, home) {
  const backend = normBackend(name)
  const def = BACKENDS[backend]
  if (!def || !def.needsKey) return ""
  if (def.env && process.env[def.env]) return String(process.env[def.env]).trim()
  try {
    return require("../llm/profiles").getKey({ id: keyId(backend) }, home)
  } catch {
    return ""
  }
}

/** Does a key exist? Never decrypts (no process spawn). */
function hasKey(name, home) {
  const backend = normBackend(name)
  const def = BACKENDS[backend]
  if (!def) return false
  if (!def.needsKey) return true
  if (def.env && process.env[def.env]) return true
  const auth = readJson(path.join(home || homeDir(), "auth.json"), {})
  return !!(auth && typeof auth[keyId(backend)] === "string" && auth[keyId(backend)])
}

/** What Settings and `bdcoder search status` show. */
function status(home) {
  const picked = loadSettings(home).backend
  const ready = hasKey(picked, home)
  const active = ready ? picked : DEFAULT_BACKEND
  return {
    picked,
    active,
    activeLabel: BACKENDS[active].label,
    ...(ready ? {} : { note: `${BACKENDS[picked].label} has no key yet, so search uses ${BACKENDS[DEFAULT_BACKEND].label}.` }),
    backends: Object.values(BACKENDS).map((b) => ({ id: b.id, label: b.label, needsKey: b.needsKey, hasKey: hasKey(b.id, home), site: b.site })),
  }
}

/* ---------- text helpers ---------- */
const ENT = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" }
function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => (parseInt(h, 16) > 0x10ffff ? m : String.fromCodePoint(parseInt(h, 16))))
    .replace(/&#0*(\d{1,7});/g, (m, d) => (+d > 0x10ffff ? m : String.fromCodePoint(+d)))
    .replace(/&([a-z]+|#39);/gi, (m, n) => (ENT[n.toLowerCase()] === undefined ? m : ENT[n.toLowerCase()]))
}
const plain = (html) => decode(String(html == null ? "" : html).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim()
const clipText = (s, n = 300) => {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim()
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t
}

/** DuckDuckGo redirect links (//duckduckgo.com/l/?uddg=...) -> the real URL. */
function realUrl(href) {
  let url = decode(String(href || "")).trim()
  try {
    const x = new URL(url, "https://duckduckgo.com")
    if (x.pathname.startsWith("/l/") && x.searchParams.get("uddg")) url = x.searchParams.get("uddg")
    else url = x.href
  } catch {}
  return url
}
const isAd = (url) => /duckduckgo\.com\/y\.js|[?&]ad_provider=|bing\.com\/aclick/i.test(url)

/** html.duckduckgo.com/html result page -> [{title,url,snippet}] */
function parseDdgHtml(html) {
  const out = []
  const blocks = String(html).split(/<div[^>]+class=["'][^"']*\bresult\b[^"']*["'][^>]*>/i).slice(1)
  for (const b of blocks) {
    if (/result--ad\b/.test(b.slice(0, 200))) continue
    const a = /<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(b)
    if (!a) continue
    const href = (/href=["']([^"']+)["']/i.exec(a[0]) || [])[1]
    const url = realUrl(href)
    const title = plain(a[1])
    const sn = /<(?:a|div|td)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(b)
    if (title && url && !isAd(url) && !out.some((r) => r.url === url)) out.push({ title, url, snippet: sn ? plain(sn[1]) : "" })
  }
  return out
}

/** lite.duckduckgo.com/lite result page -> [{title,url,snippet}] */
function parseDdgLite(html) {
  const links = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(html))) {
    if (!/class=['"]result-link['"]/.test(m[1])) continue
    const url = realUrl((/href=['"]([^'"]+)['"]/i.exec(m[1]) || [])[1])
    const title = plain(m[2])
    if (title && url && !isAd(url)) links.push({ title, url })
  }
  const snippets = []
  const sre = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi
  while ((m = sre.exec(html))) snippets.push(plain(m[1]))
  return links.map((l, i) => ({ ...l, snippet: snippets[i] || "" }))
}

/* ---------- network ---------- */
let fetchImpl = null
const doFetch = (...a) => (fetchImpl || globalThis.fetch)(...a)

/** fetch with a hard timeout that also follows the caller's abort signal */
async function timedFetch(url, init, { signal, timeoutMs }) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(new Error("timeout")), timeoutMs || DEFAULT_TIMEOUT_MS)
  const onAbort = () => ctl.abort(signal.reason)
  if (signal) {
    if (signal.aborted) ctl.abort(signal.reason)
    else signal.addEventListener("abort", onAbort, { once: true })
  }
  try {
    return await doFetch(url, { ...init, signal: ctl.signal })
  } catch (e) {
    if (signal && signal.aborted) throw new Error("Search was stopped.")
    if (ctl.signal.aborted) throw new Error(`The search timed out after ${Math.round((timeoutMs || DEFAULT_TIMEOUT_MS) / 1000)} s.`)
    throw e
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener("abort", onAbort)
  }
}

async function readJsonResponse(r, label) {
  if (!r.ok) {
    let detail = ""
    try { detail = clipText(await r.text(), 160) } catch {}
    const hint = r.status === 401 || r.status === 403 ? " The key was refused; check it in Settings → Browser Use." : r.status === 429 ? " The plan's rate limit was reached." : ""
    throw new Error(`${label} answered HTTP ${r.status}.${hint}${detail ? " " + detail : ""}`)
  }
  return r.json()
}

// DuckDuckGo's bot check page (HTTP 202 / anomaly form): never solved or bypassed, only reported.
const HUMAN_CHECK = /anomaly-modal|challenge-form|bots use DuckDuckGo too/i

const fullQuery = (q) => (q.site ? `${q.query} site:${q.site}` : q.query)

const ENGINES = {
  async duckduckgo(q, opt) {
    const df = q.recency ? { day: "d", week: "w", month: "m", year: "y" }[q.recency] : ""
    const params = new URLSearchParams({ q: fullQuery(q) })
    if (df) params.set("df", df)
    let results = []
    let lastErr = null
    let checked = false // DuckDuckGo answered with its human check instead of results
    const page = async (url, parse) => {
      try {
        const r = await timedFetch(url, { headers: BROWSER_HEADERS }, opt)
        const text = r.ok ? await r.text() : ""
        if (r.status === 202 || HUMAN_CHECK.test(text)) checked = true
        else if (r.ok) results = parse(text)
        else lastErr = new Error(`DuckDuckGo answered HTTP ${r.status}.`)
      } catch (e) {
        if (opt.signal && opt.signal.aborted) throw e
        lastErr = e
      }
    }
    await page(`https://html.duckduckgo.com/html/?${params}`, parseDdgHtml)
    if (!results.length) await page(`https://lite.duckduckgo.com/lite/?${params}`, parseDdgLite)
    if (!results.length && checked) {
      const e = new Error(
        "DuckDuckGo did not give results to an automated search right now (it showed a human check). " +
          "Add a key for Brave Search, Tavily, Serper or Exa in Settings → Browser Use (or run: bdcoder search key brave), or try again later.",
      )
      e.code = "EVIBESEARCHCHECK"
      throw e
    }
    if (!results.length && lastErr) throw lastErr
    return results
  },
  async brave(q, opt) {
    const params = new URLSearchParams({ q: fullQuery(q), count: String(q.count) })
    if (q.recency) params.set("freshness", { day: "pd", week: "pw", month: "pm", year: "py" }[q.recency])
    const r = await timedFetch(`https://api.search.brave.com/res/v1/web/search?${params}`, { headers: { accept: "application/json", "x-subscription-token": opt.key } }, opt)
    const j = await readJsonResponse(r, "Brave Search")
    return ((j && j.web && j.web.results) || []).map((x) => ({ title: plain(x.title), url: x.url, snippet: plain(x.description) }))
  },
  async tavily(q, opt) {
    const body = { query: q.query, max_results: q.count, search_depth: "basic" }
    if (q.site) body.include_domains = [q.site]
    if (q.recency) body.time_range = q.recency
    const r = await timedFetch("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${opt.key}` }, body: JSON.stringify(body) }, opt)
    const j = await readJsonResponse(r, "Tavily")
    return ((j && j.results) || []).map((x) => ({ title: plain(x.title), url: x.url, snippet: plain(x.content) }))
  },
  async serper(q, opt) {
    const body = { q: fullQuery(q), num: q.count }
    if (q.recency) body.tbs = `qdr:${{ day: "d", week: "w", month: "m", year: "y" }[q.recency]}`
    const r = await timedFetch("https://google.serper.dev/search", { method: "POST", headers: { "content-type": "application/json", "x-api-key": opt.key }, body: JSON.stringify(body) }, opt)
    const j = await readJsonResponse(r, "Serper")
    return ((j && j.organic) || []).map((x) => ({ title: plain(x.title), url: x.link, snippet: plain(x.snippet) }))
  },
  async exa(q, opt) {
    const body = { query: q.query, numResults: q.count, contents: { text: { maxCharacters: 400 } } }
    if (q.site) body.includeDomains = [q.site]
    if (q.recency) {
      const days = { day: 1, week: 7, month: 31, year: 366 }[q.recency]
      body.startPublishedDate = new Date((opt.now || Date.now()) - days * 86400000).toISOString()
    }
    const r = await timedFetch("https://api.exa.ai/search", { method: "POST", headers: { "content-type": "application/json", "x-api-key": opt.key }, body: JSON.stringify(body) }, opt)
    const j = await readJsonResponse(r, "Exa")
    return ((j && j.results) || []).map((x) => ({ title: plain(x.title || x.url), url: x.url, snippet: plain((x.highlights && x.highlights[0]) || x.summary || x.text) }))
  },
}

/**
 * When the general search is refused: the public search services of four big
 * open sites. They allow programs and need no key, but they are not the whole web.
 */
const OPEN_LABEL = "open sources (Stack Overflow, GitHub, Wikipedia, Hacker News)"
async function openSources(q, opt) {
  const days = { day: 1, week: 7, month: 31, year: 366 }[q.recency] || 0
  const since = days ? Math.floor((opt.now || Date.now()) / 1000) - days * 86400 : 0
  const get = async (url) => {
    const r = await timedFetch(url, { headers: { accept: "application/json", "user-agent": "BDCoder" } }, opt)
    return r.ok ? r.json() : null
  }
  const n = String(q.count)
  const all = {
    "stackoverflow.com": async () => {
      const p = new URLSearchParams({ order: "desc", sort: "relevance", site: "stackoverflow", pagesize: n, q: q.query, ...(since ? { fromdate: String(since) } : {}) })
      const j = await get(`https://api.stackexchange.com/2.3/search/advanced?${p}`)
      return ((j && j.items) || []).map((x) => ({ title: plain(x.title), url: x.link, snippet: `${x.is_answered ? "Answered" : "No answer yet"}, score ${Number(x.score) || 0}. Tags: ${(x.tags || []).join(", ")}` }))
    },
    "github.com": async () => {
      const p = new URLSearchParams({ per_page: n, q: q.query + (since ? ` pushed:>${new Date(since * 1000).toISOString().slice(0, 10)}` : "") })
      const j = await get(`https://api.github.com/search/repositories?${p}`)
      return ((j && j.items) || []).map((x) => ({ title: plain(x.full_name), url: x.html_url, snippet: `${plain(x.description)} (${Number(x.stargazers_count) || 0} stars, updated ${String(x.pushed_at || "").slice(0, 10)})` }))
    },
    "wikipedia.org": async () => {
      if (since) return []
      const lang = /[\u0980-\u09FF]/.test(q.query) ? "bn" : "en"
      const p = new URLSearchParams({ action: "query", list: "search", format: "json", srlimit: n, srsearch: q.query })
      const j = await get(`https://${lang}.wikipedia.org/w/api.php?${p}`)
      return ((j && j.query && j.query.search) || []).map((x) => ({ title: plain(x.title), url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(x.title).replace(/ /g, "_"))}`, snippet: plain(x.snippet) }))
    },
    "news.ycombinator.com": async () => {
      const p = new URLSearchParams({ tags: "story", hitsPerPage: n, query: q.query, ...(since ? { numericFilters: `created_at_i>${since}` } : {}) })
      const j = await get(`https://hn.algolia.com/api/v1/search?${p}`)
      return ((j && j.hits) || []).filter((x) => x.url).map((x) => ({ title: plain(x.title), url: x.url, snippet: `Hacker News, ${String(x.created_at || "").slice(0, 10)}, ${Number(x.points) || 0} points` }))
    },
  }
  const wanted = q.site ? Object.keys(all).filter((s) => q.site === s || q.site.endsWith("." + s)) : Object.keys(all)
  const lists = await Promise.all(wanted.map((s) => all[s]().catch(() => [])))
  if (opt.signal && opt.signal.aborted) throw new Error("Search was stopped.")
  // one of each in turn, so no site takes the whole list
  const out = []
  for (let i = 0; i < q.count; i++) for (const l of lists) if (l[i] && !out.some((r) => r.url === l[i].url)) out.push(l[i])
  return out
}

/** Validate and normalise tool/CLI arguments. */
function normalizeQuery(a = {}) {
  const query = String(a.query == null ? "" : a.query).trim()
  if (!query) throw new Error("Give a search query, for example: websearch { query: \"node 22 release notes\" }. Nothing was searched.")
  const n = Math.floor(Number(a.count))
  const count = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_COUNT) : DEFAULT_COUNT
  let site = String(a.site == null ? "" : a.site).trim()
  if (site) {
    try {
      site = new URL(/^[a-z]+:\/\//i.test(site) ? site : `https://${site}`).hostname
    } catch {
      throw new Error(`"${a.site}" is not a site name. Use a domain such as docs.python.org. Nothing was searched.`)
    }
  }
  const recency = String(a.recency == null ? "" : a.recency).trim().toLowerCase()
  if (recency && !RECENCY.includes(recency)) throw new Error(`recency must be one of ${RECENCY.join(", ")}. Nothing was searched.`)
  return { query, count, site, recency }
}

/**
 * Run one search. Uses the picked backend when it has a key; otherwise (or when
 * the keyed backend fails) DuckDuckGo, with a note saying so.
 * @returns {Promise<{backend:string,label:string,query:object,results:Array,note?:string}>}
 */
async function search(args, { home, signal, timeoutMs, backend: forced, now } = {}) {
  const q = normalizeQuery(args)
  const picked = normBackend(forced) || loadSettings(home).backend
  const opt = { signal, timeoutMs: timeoutMs || DEFAULT_TIMEOUT_MS, now }
  let backend = picked
  let note = ""
  if (BACKENDS[picked].needsKey) {
    opt.key = getKey(picked, home)
    if (!opt.key) {
      backend = DEFAULT_BACKEND
      note = `${BACKENDS[picked].label} has no key, so ${BACKENDS[DEFAULT_BACKEND].label} was used. Add the key in Settings → Browser Use or with: bdcoder search key ${picked}`
    }
  }
  let results
  let label = ""
  const second = async (e) => { // DuckDuckGo refused: a saved key first, then the open sources
    if (signal && signal.aborted) return null
    for (const b of Object.values(BACKENDS)) {
      if (!b.needsKey || b.id === picked || !hasKey(b.id, home)) continue
      try {
        const r = await ENGINES[b.id](q, { ...opt, key: getKey(b.id, home) })
        if (r.length) { backend = b.id; note = `DuckDuckGo gave no results to a program right now, so ${b.label} was used.`; return r }
      } catch {}
    }
    const r = await openSources(q, opt).catch(() => [])
    if (!r.length) return null
    label = OPEN_LABEL
    note = `The general web search is not available right now (${clipText(e.message, 90)}). These results are only from a few open sites, not the whole web. For another page, open its address with webfetch or the browser.`
    return r
  }
  try {
    results = await ENGINES[backend](q, opt)
  } catch (e) {
    results = backend === DEFAULT_BACKEND ? await second(e) : null
    if (!results && (backend === DEFAULT_BACKEND || (signal && signal.aborted))) throw new Error(`Web search failed: ${e.message}${e.code === "EVIBESEARCHCHECK" ? "" : " Try again, or fetch a page directly with webfetch."}`)
    if (!results) {
      note = `${BACKENDS[backend].label} failed (${e.message}), so ${BACKENDS[DEFAULT_BACKEND].label} was used.`
      backend = DEFAULT_BACKEND
      const first = note
      results = await ENGINES[backend](q, opt).catch(async (e2) => {
        const r = await second(e2)
        if (r) return r
        throw new Error(`Web search failed: ${first} ${e2.message}`)
      })
    }
  }
  results = results
    .filter((r) => r && r.url && /^https?:/i.test(r.url))
    .map((r) => ({ title: clipText(r.title, 160) || r.url, url: r.url, snippet: clipText(r.snippet, 300) }))
    .slice(0, q.count)
  return { backend, label: label || BACKENDS[backend].label, query: q, results, ...(note ? { note } : {}) }
}

/** The short numbered list the model reads. */
function format(res) {
  const q = res.query
  const scope = [q.site && `site ${q.site}`, q.recency && `past ${q.recency}`].filter(Boolean).join(", ")
  const head = `Search results for "${q.query}"${scope ? ` (${scope})` : ""} via ${res.label}:`
  const body = res.results.length
    ? res.results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? "\n   " + r.snippet : ""}`).join("\n\n")
    : "No results. Try fewer or different words, or drop the site/recency filter."
  return [head, "", body, ...(res.note ? ["", `Note: ${res.note}`] : [])].join("\n")
}

const websearch = {
  name: "websearch",
  description:
    "Search the web and get a short numbered list of results (title, URL, snippet). Use it to find pages, docs, release notes or current facts; then read a result with webfetch. " +
    `count is at most ${MAX_COUNT} (default ${DEFAULT_COUNT}). Optional site limits results to one domain; optional recency is day, week, month or year.`,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "What to search for" },
      count: { type: "integer", description: `Number of results, 1-${MAX_COUNT} (default ${DEFAULT_COUNT})` },
      site: { type: "string", description: "Only results from this domain, e.g. docs.python.org" },
      recency: { type: "string", enum: RECENCY, description: "Only results from the past day, week, month or year" },
    },
    required: ["query"],
  },
  perm: (a) => ({ tool: "websearch", subject: String((a && a.query) || "") }),
  paths: () => [],
  async run(a, c = {}) {
    return format(await search(a, { home: c.home || (c.engine && c.engine.home) || undefined, signal: c.signal }))
  },
}

module.exports = {
  websearch,
  BACKENDS,
  DEFAULT_BACKEND,
  MAX_COUNT,
  OPEN_LABEL,
  search,
  format,
  status,
  loadSettings,
  setBackend,
  setKey,
  getKey,
  hasKey,
  normBackend,
  normalizeQuery,
  _internal: { parseDdgHtml, parseDdgLite, realUrl, setFetch: (f) => { fetchImpl = f } },
}
