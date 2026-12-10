"use strict"
const { envGet } = require("../env")
/**
 * Index: deferred tool loading.
 *
 * When a run has many tools (built-ins + MCP servers + connectors + browser +
 * computer use), sending every schema on every request wastes context. Past a
 * threshold (config `toolIndex.threshold`, default 30) the large families are
 * "deferred": the model sees one catalog line per tool in the system prompt
 * and loads the full schema with `tool_search` when it needs one. Loaded names
 * stay on the session (`session.loadedTools`), so they survive resume and
 * compaction. Under the threshold nothing changes: same tools, same prompt.
 *
 * Read-only: allowed by default (core/perm/rules.js), in plan mode
 * (core/perm/blueprint.js) and in Auto mode (core/perm/auto.js).
 */

const DEFAULT_THRESHOLD = 30
const NAME = "tool_search"

/** Families that may be deferred. Core tools (files, shell, todo, question, web, plan...) are always sent. */
const DEFERRED_PREFIXES = ["mcp__", "plugin__", "browser.", "browser_", "computer_", "notebook_", "facebook_", "github_", "audio_", "video_"]

function isDeferrable(tool) {
  if (!tool || !tool.name || tool.name === NAME) return false
  if (tool.deferrable === true) return true
  if (tool.deferrable === false) return false
  return DEFERRED_PREFIXES.some((p) => tool.name.startsWith(p))
}

/** Normalized settings: { enabled, threshold }. Env BDCODER_TOOL_INDEX=off (CLI --no-index) turns it off. */
function normalize(raw, env = process.env) {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  const n = Number(value.threshold)
  const off = /^(0|off|false|no)$/i.test(String((env && envGet("TOOL_INDEX", env)) || ""))
  return {
    enabled: off ? false : typeof value.enabled === "boolean" ? value.enabled : true,
    threshold: Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_THRESHOLD,
  }
}

const loadedSet = (session) => new Set(Array.isArray(session && session.loadedTools) ? session.loadedTools.filter((n) => typeof n === "string") : [])

/**
 * Split one run's tool list.
 *   list: every tool the run may call (tool_search included or not)
 *   settings: { enabled, threshold }  (falsy = off)
 * Returns { active, visible, deferred, catalog, total }:
 *   active   - tools to send this step (visible + tool_search when something is deferred)
 *   visible  - non-deferred tools, loaded ones included
 *   deferred - deferrable tools not loaded yet (their calls are refused until loaded)
 *   catalog  - every deferrable tool (stable list for the system prompt, so the prompt cache holds)
 *   total    - model-visible tools in the run (tool_search not counted)
 */
function plan(list, session, settings) {
  const all = (Array.isArray(list) ? list : []).filter((t) => t && t.name)
  const search = all.find((t) => t.name === NAME) || toolSearch
  const others = all.filter((t) => t.name !== NAME && t.modelVisible !== false)
  const total = others.length
  const on = !!(settings && settings.enabled) && total > Number(settings.threshold || DEFAULT_THRESHOLD)
  const catalog = on ? others.filter(isDeferrable) : []
  if (!catalog.length) return { active: others, visible: others, deferred: [], catalog: [], total, on: false, search }
  const loaded = loadedSet(session)
  const deferred = catalog.filter((t) => !loaded.has(t.name))
  const visible = others.filter((t) => !deferred.includes(t))
  return { active: [...visible, search], visible, deferred, catalog, total, on: true, search }
}

const firstLine = (text, max = 110) => {
  const s = String(text || "").replace(/\s+/g, " ").trim()
  const cut = s.split(/(?<=[.!?])\s/)[0] || s
  return cut.length > max ? cut.slice(0, max - 1) + "…" : cut
}

/** The system prompt block that lists deferred tools. "" when nothing is deferred. */
function catalogText(state) {
  if (!state || !state.on || !state.catalog.length) return ""
  return [
    "# More tools (Index)",
    `These ${state.catalog.length} tools are available but their full schemas are not sent until you load them. Call tool_search with keywords (for example "github pull request") or with "select:name1,name2" to load exact tools; loaded tools stay in your tool list for the rest of this chat. Calling one before it is loaded fails.`,
    ...state.catalog.map((t) => `- ${t.name}: ${firstLine(t.description)}`),
  ].join("\n")
}

const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** Rank tools for a query: "select:a,b" = exact names; otherwise keyword score on name and description. */
function search(query, candidates, max = 5) {
  const list = Array.isArray(candidates) ? candidates : []
  const q = String(query || "").trim()
  if (/^select:/i.test(q)) {
    const names = q.slice(7).split(",").map((s) => s.trim()).filter(Boolean)
    const found = names.map((n) => list.find((t) => t.name === n) || list.find((t) => t.name.toLowerCase() === n.toLowerCase())).filter(Boolean)
    return { tools: [...new Set(found)], missing: names.filter((n) => !list.some((t) => t.name.toLowerCase() === n.toLowerCase())) }
  }
  const terms = words(q)
  if (!terms.length) return { tools: [], missing: [] }
  const scored = list.map((t) => {
    const nameWords = words(t.name)
    const desc = String(t.description || "").toLowerCase()
    let score = 0
    for (const term of terms) {
      if (nameWords.includes(term)) score += 4
      else if (t.name.toLowerCase().includes(term)) score += 2
      if (desc.includes(term)) score += 1
    }
    return { t, score }
  }).filter((x) => x.score > 0)
  scored.sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name))
  return { tools: scored.slice(0, Math.max(1, Math.min(20, Math.floor(Number(max) || 5)))).map((x) => x.t), missing: [] }
}

/** Mark names loaded on the session (kept in order, no duplicates). Returns the new names. */
function markLoaded(session, names) {
  if (!session) return []
  const have = loadedSet(session)
  const added = names.filter((n) => !have.has(n))
  if (added.length) session.loadedTools = [...have, ...added]
  return added
}

const toolSearch = {
  name: NAME,
  description:
    "Load tools listed under \"More tools\" in the system prompt. Pass keywords to find tools by purpose, or \"select:name1,name2\" for exact names. Returns their full schemas and keeps them in your tool list for the rest of this chat.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Keywords (e.g. \"github issue\") or select:name1,name2 for exact tool names" },
      max_results: { type: "integer", description: "Most tools to return for a keyword search (default 5, at most 20)" },
    },
    required: ["query"],
  },
  // Sent to the model only while some tools are deferred (core/agent/loop.js adds it).
  modelVisible: false,
  perm: (a) => ({ tool: NAME, subject: String((a && a.query) || "") }),
  paths: () => [],
  run: async (a, ctx) => {
    const index = ctx && ctx.toolIndex
    const catalog = index && typeof index.catalog === "function" ? index.catalog() : []
    if (!catalog.length) return "No tools are deferred in this chat: every available tool is already in your tool list."
    const { tools: found, missing } = search(a && a.query, catalog, a && a.max_results)
    if (!found.length) {
      return `No deferred tool matched "${String((a && a.query) || "")}".${missing.length ? ` Unknown: ${missing.join(", ")}.` : ""} Check the names under "More tools" in the system prompt, or try other keywords.`
    }
    const added = markLoaded(ctx.session, found.map((t) => t.name))
    if (added.length && ctx.emit) ctx.emit({ type: "tools.loaded", names: added })
    const body = found.map((t) => `<tool name="${t.name}">\n${JSON.stringify({ description: t.description, parameters: t.parameters })}\n</tool>`).join("\n")
    return `Loaded ${found.length} tool${found.length === 1 ? "" : "s"}: ${found.map((t) => t.name).join(", ")}. They are now in your tool list; call them directly.${missing.length ? `\nNot found: ${missing.join(", ")}.` : ""}\n${body}`
  },
}

/** The refusal for a deferred tool called before tool_search loaded it. */
const notLoadedMessage = (name) => `${name} is not loaded yet. Load it first with tool_search (query "select:${name}"), then call it again.`

module.exports = { tool_search: toolSearch, DEFAULT_THRESHOLD, DEFERRED_PREFIXES, isDeferrable, normalize, plan, catalogText, search, markLoaded, loadedSet, notLoadedMessage }
