"use strict"
/** Web tools: webfetch (with the private-address guard). */
const { clip } = require("./common")

/* ---------- webfetch ---------- */
/* Advanced webfetch: converts HTML to Markdown, handles Google search via DuckDuckGo,
   supports format option (text/markdown/html), bounded response (5MB max).
   Based on OpenCode's webfetch implementation. */
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024 // 5MB limit
const DEFAULT_TIMEOUT_MS = 30000

/** "example.com/page" -> "https://example.com/page" (models often omit the scheme). */
function webUrl(raw) {
  const s = String(raw == null ? "" : raw).trim()
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s
  if (/^\/\//.test(s)) return `https:${s}`
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?|#)/.test(s)) return `https://${s}`
  return s
}

const FETCH_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  accept: "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1",
  "accept-language": "en-US,en;q=0.9",
}

const ENTITIES = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'",
  mdash: "—", ndash: "–", hellip: "…", rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", middot: "·", bull: "•",
  times: "×", divide: "÷", laquo: "«", raquo: "»", deg: "°", plusmn: "±", sect: "§", para: "¶",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓", ne: "≠", le: "≤", ge: "≥", half: "½", shy: "",
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => {
      const c = parseInt(h, 16)
      return c > 0x10ffff ? m : String.fromCodePoint(c)
    })
    .replace(/&#0*(\d{1,7});/g, (m, d) => {
      const c = +d
      return c > 0x10ffff ? m : String.fromCodePoint(c)
    })
    .replace(/&([a-z]+|#39);/gi, (m, n) => {
      const v = ENTITIES[n.toLowerCase()]
      return v === undefined ? m : v
    })
}

/** Simple HTML to Markdown converter (lightweight version) */
function htmlToMarkdown(html) {
  let s = String(html)
  // The page title becomes the first heading; the rest of <head> is not content.
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)
  const pageTitle = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : ""
  s = s.replace(/<!--[\s\S]*?-->/g, "")
  s = s.replace(/<head\b[\s\S]*?<\/head>/gi, "")
  s = s.replace(/<title[\s\S]*?<\/title>/gi, "")

  // Remove scripts and styles
  s = s.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
  s = s.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
  s = s.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, "")
  
  // Convert headings
  for (let i = 6; i >= 1; i--) {
    const regex = new RegExp(`<h${i}[^>]*>([\\s\\S]*?)<\\/h${i}>`, "gi")
    const prefix = "#".repeat(i) + " "
    s = s.replace(regex, (match, content) => `\n${prefix}${content.trim()}\n\n`)
  }
  
  // Convert links
  s = s.replace(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (match, href, content) => {
    const text = content.replace(/<[^>]+>/g, "").trim()
    return `[${text}](${href})`
  })
  
  // Convert images
  s = s.replace(/<img\s+[^>]*src="([^"]+)"[^>]*(?:alt="([^"]*)")?[^>]*\/?>/gi, (match, src, alt) => {
    return `![${alt || ""}](${src})`
  })
  
  // Convert bold and italic
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
  s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
  s = s.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*")
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, "```\n$1\n```")
  
  // Convert lists
  s = s.replace(/<li\b[^>]*>/gi, "\n- ")
  s = s.replace(/<\/(ul|ol)>/gi, "\n")
  
  // Convert blockquotes
  s = s.replace(/<blockquote[^>]*>/gi, "\n> ")
  s = s.replace(/<\/blockquote>/gi, "\n")
  
  // Convert paragraphs and breaks
  s = s.replace(/<br\s*\/?>/gi, "\n")
  s = s.replace(/<\/(p|div|section|article|header|footer|main|nav|aside|details|summary|table|dl|fieldset|form|address)>/gi, "\n\n")
  
  // Remove remaining tags
  s = s.replace(/<[^>]+>/g, "")
  
  // Decode entities
  s = decodeEntities(s)
  
  // Clean up whitespace
  s = s.replace(/[ \t]+/g, " ")
  s = s.replace(/\n{3,}/g, "\n\n")
  s = s.trim()

  if (pageTitle && !s.startsWith(`# ${pageTitle}`)) s = `# ${pageTitle}\n\n${s}`
  return s
}

/** Extract plain text from HTML (fallback) */
function extractTextFromHTML(html) {
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = t ? decodeEntities(t[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : ""
  let s = String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<title[\s\S]*?<\/title>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|ul|ol|tr|h[1-6]|section|article|blockquote|pre|table|dd|dt|figcaption)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, " ")
  s = decodeEntities(s)
  const body = s
    .split(/\n+/)
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
  return (title ? title + "\n\n" : "") + body
}

/** DuckDuckGo lite result page -> "1. title / url / snippet" lines. */
function ddgResults(html) {
  const links = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(html))) {
    if (!/class=['"]result-link['"]/.test(m[1])) continue
    let url = (/href=['"]([^'"]+)['"]/i.exec(m[1]) || [])[1] || ""
    url = url.replace(/&amp;/g, "&")
    try {
      const x = new URL(url, "https://duckduckgo.com")
      if (x.pathname.startsWith("/l/")) url = x.searchParams.get("uddg") || url
    } catch {}
    const title = decodeEntities(m[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim()
    if (title && url) links.push({ title, url })
  }
  const snippets = []
  const sre = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi
  while ((m = sre.exec(html))) snippets.push(decodeEntities(m[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim())
  return links
    .slice(0, 10)
    .map((l, i) => `${i + 1}. ${l.title}\n   ${l.url}${snippets[i] ? "\n   " + snippets[i] : ""}`)
    .join("\n\n")
}

/** Google blocks datacenter/CLI traffic (429 "unusual traffic") for /search.
 *  A Google search URL therefore gets answered from DuckDuckGo's lite endpoint,
 *  so `webfetch https://www.google.com/search?q=...` really returns results. */
async function trySearchFetch(u, ctl) {
  const isGoogle = /(^|\.)google\.[a-z.]{2,}$/.test(u.hostname) && /^\/(search|webhp)/i.test(u.pathname)
  if (!isGoogle) return ""
  const q = u.searchParams.get("q") || u.searchParams.get("query") || ""
  if (!q) return ""
  const r = await fetch("https://lite.duckduckgo.com/lite/?q=" + encodeURIComponent(q), { signal: ctl.signal, headers: FETCH_HEADERS })
  if (!r.ok) return ""
  const html = Buffer.from(await r.arrayBuffer()).toString("utf8")
  const out = ddgResults(html)
  return out ? `Search results for "${q}" (via DuckDuckGo):\n\n${out}` : ""
}

/** Check if URL is a private/internal address */
const PRIVATE_V4 = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/
function isPrivateAddr(ip) {
  const a = String(ip).toLowerCase().replace(/^\[|\]$/g, "")
  if (a.startsWith("::ffff:")) return isPrivateAddr(mappedV4(a))
  if (a === "::1" || a === "::" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a)) return true
  return PRIVATE_V4.test(a)
}
/** localhost / *.localhost / a loopback IP written in the URL itself. */
function isExplicitLocalHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "")
  if (h === "localhost" || h.endsWith(".localhost")) return true
  if (!require("net").isIP(h)) return false
  if (/^127\./.test(h) || h === "::1") return true
  return /^::ffff:/.test(h) && /^127\./.test(mappedV4(h))
}
/** `::ffff:127.0.0.1` / `::ffff:7f00:1` (how the URL parser writes it) -> `127.0.0.1`. */
function mappedV4(a) {
  const rest = a.slice(7)
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
  if (!hex) return rest
  const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}
const privateHostError = (what, host) => {
  const e = new Error(`${what} a private network address (${host}) was blocked`)
  e.code = "EVIBEPRIVATE"
  return e
}
async function assertPublicHost(host, what = "Redirect to") {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, "")
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) throw new Error(`${what} a private host (${host}) was blocked`)
  if (require("net").isIP(h)) {
    if (isPrivateAddr(h)) throw privateHostError(what, host)
    return
  }
  let addrs
  try {
    addrs = await require("dns").promises.lookup(h, { all: true })
  } catch {
    return // cannot resolve: the request itself fails with a clear error
  }
  if (addrs.some((x) => isPrivateAddr(x.address))) throw privateHostError(what, host)
}

/**
 * One GET over node:http(s) whose DNS answer is checked inside the socket's
 * own lookup: the address we validated is the address we connect to, so a
 * DNS-rebinding host cannot pass the check with a public IP and then connect
 * to 127.0.0.1. Returns a small fetch-like response.
 */
function pinnedGet(url, { signal, headers, allowPrivate }) {
  const mod = url.protocol === "https:" ? require("https") : require("http")
  const lookup = (hostname, options, cb) => {
    if (typeof options === "function") { cb = options; options = {} }
    const opts = options || {}
    require("dns").lookup(hostname, { all: true, family: opts.family || 0, ...(opts.hints ? { hints: opts.hints } : {}) }, (err, addrs) => {
      if (err) return cb(err)
      const list = Array.isArray(addrs) ? addrs : []
      if (!list.length) {
        const e = new Error(`getaddrinfo ENOTFOUND ${hostname}`)
        e.code = "ENOTFOUND"
        return cb(e)
      }
      if (!allowPrivate && list.some((x) => isPrivateAddr(x.address))) return cb(privateHostError("Request to", hostname))
      if (opts.all) return cb(null, list)
      cb(null, list[0].address, list[0].family)
    })
  }
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method: "GET", headers: { ...headers, "accept-encoding": "gzip, deflate, br" }, lookup, signal }, (res) => {
      const zlib = require("zlib")
      const enc = String(res.headers["content-encoding"] || "").trim().toLowerCase()
      let stream = res
      if (enc === "gzip" || enc === "x-gzip") stream = res.pipe(zlib.createGunzip())
      else if (enc === "deflate") stream = res.pipe(zlib.createInflate())
      else if (enc === "br") stream = res.pipe(zlib.createBrotliDecompress())
      if (stream !== res) res.on("error", (e) => stream.destroy(e))
      resolve({
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: {
          get: (name) => {
            const v = res.headers[String(name).toLowerCase()]
            return v == null ? null : Array.isArray(v) ? v.join(", ") : String(v)
          },
        },
        body: {
          [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
          cancel: async () => {
            res.destroy()
            if (stream !== res) stream.destroy()
          },
        },
      })
    })
    req.on("error", reject)
    req.end()
  })
}

const webfetch = {
  name: "webfetch",
  description: "Fetch content from an HTTP or HTTPS URL. Returns markdown by default, or 'text'/'html' format. Supports Google search via DuckDuckGo. Max 5MB response.",
  parameters: { 
    type: "object", 
    properties: { 
      url: { type: "string", description: "HTTP or HTTPS URL to fetch" },
      format: { type: "string", enum: ["markdown", "text", "html"], description: "Response format (default: markdown)" },
      timeout: { type: "integer", description: "Timeout in milliseconds (default: 30000, max: 120000)" }
    }, 
    required: ["url"] 
  },
  perm: (a) => {
    let host = ""
    let local = false
    try {
      const u = new URL(webUrl(a.url))
      host = u.host
      local = isExplicitLocalHost(u.hostname)
    } catch {}
    // A localhost / loopback target is allowed only after the user clicks it:
    // critical (Full Access does not auto-approve it), forced, never saved.
    return { tool: "webfetch", subject: host, ...(local ? { forceAsk: true, critical: true, neverPersist: true } : {}) }
  },
  paths: () => [],
  async run(a, c) {
    let u
    try { u = new URL(webUrl(a.url)) } catch { throw new Error(`"${a.url}" is not a valid web address. Give a full URL such as https://example.com/page. Nothing was fetched.`) }
    if (!/^https?:$/.test(u.protocol)) throw new Error("Only http/https URLs are allowed")
    const format = a.format || "markdown"
    const timeout = Math.min(a.timeout || DEFAULT_TIMEOUT_MS, 120000)
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), timeout)
    const onAbort = () => ctl.abort()
    if (c.signal) c.signal.addEventListener("abort", onAbort, { once: true })
    
    try {
      // Try Google search via DuckDuckGo first
      try {
        const search = await trySearchFetch(u, ctl)
        if (search) return `HTTP 200\n${clip(search)}`
      } catch (e) {
        if (ctl.signal.aborted) throw e
      }
      
      // Follow redirects manually. Every hop - the first one too - must reach a
      // public address. The one exception is the explicit localhost/loopback
      // URL the user approved (perm() made that a critical prompt), and only
      // for that same host. The DNS answer is checked inside the connection's
      // own lookup (pinnedGet), so a rebinding DNS name cannot switch to a
      // private address between the check and the connect.
      const approvedLocal = isExplicitLocalHost(u.hostname)
      let cur = u
      let res
      for (let hop = 0; ; hop++) {
        const allowPrivate = approvedLocal && cur.host === u.host
        if (!allowPrivate) await assertPublicHost(cur.hostname, hop === 0 ? "Request to" : "Redirect to")
        try {
          res = await pinnedGet(cur, { signal: ctl.signal, headers: FETCH_HEADERS, allowPrivate })
        } catch (e) {
          if (ctl.signal.aborted) throw new Error(`${cur.host} did not answer within ${Math.round(timeout / 1000)} s. Nothing was fetched; try again or raise timeout.`)
          if (e && e.code === "EVIBEPRIVATE") throw new Error(e.message)
          const code = (e && (e.code || (e.cause && (e.cause.code || e.cause.name)))) || ""
          const why = code === "ENOTFOUND" ? "the address does not exist (DNS lookup failed)" : code === "ECONNREFUSED" ? "the server refused the connection" : /CERT|SSL|TLS/i.test(code) ? "its HTTPS certificate is not valid" : code === "ECONNRESET" ? "the connection was reset" : (e && e.message) || "network error"
          throw new Error(`Could not reach ${cur.host}: ${why}${code ? ` (${code})` : ""}. Nothing was fetched; check the URL or try another source.`)
        }
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null
        if (!loc) break
        try { await res.body.cancel() } catch {}
        if (hop >= 5) throw new Error("Too many redirects")
        const next = new URL(loc, cur)
        if (!/^https?:$/.test(next.protocol)) throw new Error("Redirect to a non-http URL was blocked")
        cur = next
      }
      
      // Read response body with size limit
      const CAP = MAX_RESPONSE_BYTES
      const chunks = []
      let got = 0
      let cut = false
      if (res.body) {
        for await (const ch of res.body) {
          got += ch.length
          chunks.push(Buffer.from(ch))
          if (got > CAP) {
            cut = true
            try { await res.body.cancel() } catch {}
            break
          }
        }
      }
      let text = Buffer.concat(chunks).subarray(0, CAP).toString("utf8") + (cut ? `\n\n[response truncated at ${CAP} bytes]` : "")
      // The site turned a plain fetch away (403 / 401 / 429 / 503 or a bot
      // check): read it the way a person would, in the built-in browser.
      if (blockedFetch(res.status, text)) {
        const viaBrowser = await readInBrowser(c, cur.href, res.status)
        if (viaBrowser) return viaBrowser
        return `HTTP ${res.status}: ${cur.host} blocks plain fetching (bots). Open it in the built-in browser instead (browser.tabs.open with this URL, then browser.snapshot to read it), or use another source. What the server sent:\n${clip(htmlToMarkdown(text)).slice(0, 1500)}`
      }
      
      // Convert based on format
      const ct = res.headers.get("content-type") || ""
      if (format === "html") {
        return `HTTP ${res.status}\n${clip(text)}`
      } else if (format === "text" || !/html/i.test(ct)) {
        const converted = format === "text" ? extractTextFromHTML(text) : htmlToMarkdown(text)
        return `HTTP ${res.status}\n${clip(converted)}`
      } else {
        const converted = htmlToMarkdown(text)
        return `HTTP ${res.status}\n${clip(converted)}`
      }
    } finally {
      clearTimeout(t)
      if (c.signal) c.signal.removeEventListener("abort", onAbort)
    }
  },
}

/** A plain fetch was turned away: forbidden, rate-limited or a bot-check page. */
function blockedFetch(status, body) {
  if ([401, 403, 429, 503].includes(status)) return true
  return status >= 200 && status < 300 && /<title>\s*(just a moment|attention required|access denied|verify you are human)/i.test(String(body || "").slice(0, 4000))
}

/** Open the page in the built-in browser and read its text (desktop app, or an attached browser). */
async function readInBrowser(c, url, status) {
  const eng = c && (c.engine || c.vibe)
  if (!eng || typeof eng.browserCreateTab !== "function") return null
  try {
    const tab = await eng.browserCreateTab({ url })
    if (!tab || !tab.ok || !tab.data) return null
    const tabID = tab.data.tabID
    if (typeof eng.browserWait === "function") await eng.browserWait({ tabID, networkIdle: true, timeoutMs: 15000 }).catch(() => {})
    let text = ""
    if (typeof eng.browserEvaluate === "function") {
      const r = await eng.browserEvaluate({ tabID, script: "document.body ? document.body.innerText : ''" }).catch(() => null)
      if (r && r.ok && r.data && typeof r.data.result === "string") text = r.data.result
    }
    let title = tab.data.title || "", finalUrl = tab.data.url || url
    if (!text.trim() && typeof eng.browserSnapshot === "function") {
      const snap = await eng.browserSnapshot({ tabID, depth: 8 }).catch(() => null)
      if (snap && snap.ok && snap.data) { text = String(snap.data.snapshot || ""); title = snap.data.title || title; finalUrl = snap.data.url || finalUrl }
    }
    if (!text.trim()) return null
    return `HTTP ${status} for a plain fetch (the site blocks bots), so it was opened in the built-in browser and read there (tab ${tabID}; the user can see it).\nTitle: ${title || "(untitled)"}\nURL: ${finalUrl}\n\n${clip(text.replace(/\n{3,}/g, "\n\n"))}`
  } catch { return null }
}

module.exports = { webfetch, isPrivateAddr, _internal: { blockedFetch, readInBrowser } }
