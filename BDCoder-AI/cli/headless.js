"use strict"
const { envGet } = require("../core/env")
/**
 * Headless BDCoder: `bdcoder run -p "<prompt>"` and `bdcoder review` for CI.
 *
 *   prompt      -p/--prompt, --prompt-file, the words after `run`, or stdin
 *               (`bdcoder run -` or no prompt with piped stdin)
 *   --output    text (human renderer, no color) | json (one result object)
 *               | stream-json (one event per line, then the result line)
 *   --access    ask | auto | full | readonly (Blueprint rules, never edits)
 *   exit codes  0 done, 1 error, 2 a permission was needed and nobody can
 *               answer it here (the run stops instead of waiting)
 *   provider    BDCODER_MODEL, BDCODER_API_KEY, BDCODER_BASE_URL (+ BDCODER_FORMAT) so a
 *               CI job needs no config file. The key itself is never written
 *               anywhere: profiles only name the env var that holds it.
 */
const fs = require("node:fs")
const path = require("node:path")
const { execFile } = require("node:child_process")
const { runEvents, stopSessionWork } = require("./run")
const { syncSessionAccess } = require("./access")

const OUTPUTS = ["text", "json", "stream-json"]
const EXIT = { done: 0, error: 1, needs_permission: 2 }
const ENV_PROFILE = "bdcoder-env"
const MAX_DIFF_CHARS = 200000

/** Is this invocation headless? Normalizes flags (output, access, json) in place. */
function detect(command, flags) {
  if (flags.access === "read-only") flags.access = "readonly"
  const wantsRun = command === "run" && (flags.output !== undefined || flags.prompt !== undefined || flags.promptFile !== undefined || flags.access === "readonly")
  if (command !== "review" && !wantsRun) {
    if (flags.access === "readonly") throw new Error("--access readonly works with bdcoder run -p and bdcoder review.")
    return false
  }
  if (flags.output === undefined) flags.output = command === "review" ? "text" : flags.json ? "stream-json" : "text"
  flags.output = String(flags.output).toLowerCase()
  if (!OUTPUTS.includes(flags.output)) throw new Error("--output must be text, json or stream-json.")
  if (flags.output !== "text") flags.json = true
  else flags.plain = true
  if (command === "review" || flags.access === "readonly") {
    flags.readonly = true
    flags.access = undefined
    flags.yes = false
  }
  flags.headless = true
  return true
}

/** Read all of stdin; fail (never hang) when nothing arrives in time. */
function readStdin(stream = process.stdin, waitMs = Number(envGet("STDIN_WAIT_MS")) > 0 ? Number(envGet("STDIN_WAIT_MS")) : 10000) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let got = false
    const timer = setTimeout(() => {
      if (got) return
      cleanup()
      try { stream.pause?.() } catch {}
      reject(new Error("No prompt: stdin sent nothing. Use -p \"<prompt>\", --prompt-file <file> or pipe the prompt in."))
    }, waitMs)
    const onData = (d) => { got = true; chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d))) }
    const onEnd = () => { cleanup(); resolve(Buffer.concat(chunks).toString("utf8")) }
    const onError = (e) => { cleanup(); reject(e) }
    const cleanup = () => { clearTimeout(timer); stream.off("data", onData); stream.off("end", onEnd); stream.off("error", onError) }
    stream.on("data", onData); stream.once("end", onEnd); stream.once("error", onError)
    stream.resume?.()
  })
}

/** The prompt from --prompt-file, -p/--prompt, the words after `run`, or stdin. */
async function readPrompt(flags, words, dir, { stdin = process.stdin } = {}) {
  const parts = []
  if (flags.promptFile) parts.push(fs.readFileSync(path.resolve(dir, flags.promptFile), "utf8"))
  if (typeof flags.prompt === "string") parts.push(flags.prompt)
  const text = words.join(" ").trim()
  const dash = text === "-"
  if (text && !dash) parts.push(text)
  if (dash || (!parts.length && !stdin.isTTY)) parts.push(await readStdin(stdin))
  const prompt = parts.map((p) => String(p).trim()).filter(Boolean).join("\n\n")
  if (!prompt) throw new Error('No prompt. Use: bdcoder run -p "<prompt>" (or --prompt-file <file>, or pipe it on stdin).')
  return prompt
}

/** Guess a wire format from the base URL or key when BDCODER_FORMAT is not set. */
function guessFormat(baseURL, key) {
  if (/anthropic/i.test(String(baseURL || "")) || /^sk-ant-/.test(String(key || ""))) return "anthropic"
  return "openai-chat"
}

/**
 * Provider from env vars (CI): BDCODER_BASE_URL makes a "bdcoder-env" profile that
 * reads its key from BDCODER_API_KEY; BDCODER_API_KEY alone feeds the key env var of
 * the profile BDCODER_MODEL/--model names (or anthropic/openai by key shape).
 * Returns the profile id to use, or null when no env provider is set.
 */
async function applyEnvProvider(vibe, flags, env = process.env) {
  const key = String(envGet("API_KEY", env) || "").trim()
  const base = String(envGet("BASE_URL", env) || "").trim()
  const wanted = String(flags.model || envGet("MODEL", env) || "").trim()
  if (!key && !base) return null
  // The profile names BDCODER_API_KEY; a key given under the old name VIBE_API_KEY is handed over.
  if (key && !env.BDCODER_API_KEY) env.BDCODER_API_KEY = key
  if (base) {
    if (!wanted) throw new Error("BDCODER_BASE_URL needs a model: set BDCODER_MODEL or --model.")
    const format = String(envGet("FORMAT", env) || "").trim().toLowerCase() || guessFormat(base, key)
    const profile = {
      id: ENV_PROFILE, name: ENV_PROFILE, label: "From env (BDCODER_BASE_URL)", format, baseURL: base, model: wanted,
      contextLimit: Number(envGet("CONTEXT_LIMIT", env)) > 0 ? Number(envGet("CONTEXT_LIMIT", env)) : 128000,
      apiKeyEnv: "BDCODER_API_KEY",
      ...(key ? {} : { noAuth: true }),
    }
    await vibe.control.call("profiles.save", { profile })
    flags.model = ENV_PROFILE
    return ENV_PROFILE
  }
  const target = wanted || (/^sk-ant-/.test(key) ? "anthropic" : "openai")
  const list = await vibe.profiles.list()
  let id
  try { id = (await vibe.control.call("profiles.resolve", { id: target })).id } catch (error) {
    // "anthropic/<any model>": a model the catalog does not list yet still works
    // on that provider's endpoint, through an env profile (no key on disk).
    const slash = target.indexOf("/")
    const parent = slash > 0 && list.find((p) => p.id === target.slice(0, slash) && !p.disabled && p.baseURL && p.format)
    if (!parent) throw error
    const { id: _id, name: _n, label: _l, models: _m, apiKeyEnv: _k, noAuth: _a, derivedFrom: _d, hasKey: _h, ...rest } = parent
    await vibe.control.call("profiles.save", { profile: { ...rest, id: ENV_PROFILE, name: ENV_PROFILE, label: `From env (${parent.id})`, model: target.slice(slash + 1), apiKeyEnv: "BDCODER_API_KEY" } })
    flags.model = ENV_PROFILE
    return ENV_PROFILE
  }
  const providerId = String(id).split("/")[0]
  const profile = list.find((p) => p.id === id) || list.find((p) => p.id === providerId)
  const envName = profile && profile.apiKeyEnv
  if (!envName || !/^[A-Z0-9_]*(?:KEY|TOKEN|SECRET)$/.test(envName)) throw new Error(`BDCODER_API_KEY cannot be used for "${id}": set BDCODER_BASE_URL too, or use a provider with an API key env var.`)
  if (vibe.mode && vibe.mode !== "inproc") throw new Error("BDCODER_API_KEY works with the built-in engine, not with --attach.")
  if (!env[envName]) env[envName] = key
  flags.model = id
  return id
}

/**
 * Run one prompt with no person to answer. Never waits on a prompt: a needed
 * permission is denied, the run stops and the result says needs_permission.
 * output: "text" | "json" | "stream-json" | "none" (caller prints).
 */
async function runPrompt({ vibe, session, prompt, flags, output, files }) {
  if (vibe.engine) vibe.engine.oneShot = true // ends with its answer: long waits stay in the foreground (core/tools/shell.js)
  const needed = []
  const errors = []
  let all = "", segment = "", doneReason = null, stopping = null
  const sink = { write() { return true } }
  const out = output === "stream-json" || output === "text" ? process.stdout : sink
  const planBefore = flags.readonly ? (await vibe.session.planMode(session.id))?.planMode === true : false
  if (flags.readonly && !planBefore) await vibe.session.planMode(session.id, true)
  await syncSessionAccess(vibe, session, flags.readonly ? "ask" : flags.accessMode)
  const renderOpts = {
    out,
    headless: true,
    onNeedPermission: (ev) => {
      needed.push({ tool: ev.tool || "", subject: String(ev.subject || "").slice(0, 500), critical: ev.critical === true })
      if (!stopping) stopping = stopSessionWork(vibe, session.id).catch(() => {})
    },
    onRaw: (ev) => {
      if (ev.subagentId) return
      if (ev.type === "text.delta") { const d = String(ev.delta || ""); all += d; segment += d }
      else if (ev.type === "tool.start") segment = ""
      else if (ev.type === "error") errors.push(String(ev.message || ev.error || "error"))
      else if (ev.type === "done") doneReason = ev.reason || doneReason
    },
  }
  let renderer
  const interrupt = () => { stopSessionWork(vibe, session.id).catch(() => {}) }
  process.on("SIGINT", interrupt)
  try {
    const iterable = vibe.session.prompt(session.id, prompt, { files, reasoningEffort: flags.thinking, summaryModel: flags.summaryModel, maxSteps: flags.steps })
    renderer = await runEvents(vibe, iterable, { flags: { ...flags, json: output !== "text", plain: true }, sessionId: session.id, renderOpts })
    if (stopping) await stopping
    if (renderer.state.failed || renderer.state.interrupted) await stopSessionWork(vibe, session.id).catch(() => {})
  } finally {
    process.off("SIGINT", interrupt)
    if (flags.readonly && !planBefore) await vibe.session.planMode(session.id, false).catch(() => {})
  }
  const status = needed.length ? "needs_permission"
    : renderer.state.failed ? "error"
      : renderer.state.interrupted ? "interrupted" : "done"
  const exitCode = status === "interrupted" ? 130 : EXIT[status]
  return {
    type: "result", status, exitCode, sessionId: session.id,
    text: (segment.trim() || all.trim()),
    reason: doneReason, steps: renderer.state.steps,
    usage: { ...renderer.state.totals },
    ...(needed.length ? { permissions: needed } : {}),
    ...(errors.length ? { error: errors.at(-1) } : {}),
  }
}

/** `bdcoder run` headless: prints per --output and sets the exit code. */
async function runHeadless({ vibe, flags, dir, stored, words, selectSession }) {
  await applyEnvProvider(vibe, flags)
  const prompt = await readPrompt(flags, words, dir)
  const session = await selectSession(vibe, dir, flags, stored)
  const { expandFileMentions } = require("./attachments")
  const expanded = expandFileMentions(prompt, session.dir)
  for (const miss of expanded.missing) process.stderr.write(`Not attached: ${miss}\n`)
  const result = await runPrompt({ vibe, session, prompt: expanded.text, files: expanded.files, flags, output: flags.output })
  if (flags.output === "json" || flags.output === "stream-json") process.stdout.write(JSON.stringify(result) + "\n")
  else {
    if (result.status === "needs_permission") process.stderr.write(`Stopped: ${result.permissions.map((p) => p.tool).join(", ")} needs permission. Use --access auto|full, or run it in a terminal.\n`)
    if (result.error) process.stderr.write(`Error: ${result.error}\n`)
    if (!flags.quiet) process.stderr.write(`session ${result.sessionId}\n`)
  }
  process.exitCode = result.exitCode
  return result
}

/* ---- bdcoder review ------------------------------------------------------- */

function exec(cmd, args, cwd, { maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer, windowsHide: true, env: { ...process.env, GIT_PAGER: "cat", PAGER: "cat", GH_PAGER: "cat" } }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || error.message || "").trim().split(/\r?\n/).slice(-3).join(" ")
        return reject(new Error(`${cmd} ${args.join(" ")} failed: ${message}`))
      }
      resolve(String(stdout))
    })
  })
}

const SAFE_REF = /^[\w./@^~{}-]+$/

/** The diff to review: a PR (gh), --base <ref>...HEAD, CI's base branch, or the working tree. */
async function readDiff(dir, { base, pr } = {}, env = process.env) {
  if (pr !== undefined && pr !== null && pr !== "") {
    if (!/^\d+$/.test(String(pr))) throw new Error("--pr needs a pull request number.")
    const diff = await exec("gh", ["pr", "diff", String(pr), "--color=never"], dir)
    return { diff, base: `PR #${pr}` }
  }
  await exec("git", ["rev-parse", "--is-inside-work-tree"], dir).catch(() => { throw new Error(`Not a git repository: ${dir}`) })
  const candidates = base ? [base] : [
    env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : null,
    "origin/HEAD", "origin/main", "origin/master",
  ].filter(Boolean)
  for (const ref of candidates) {
    if (!SAFE_REF.test(ref) || ref.startsWith("-")) throw new Error(`Not a valid git ref: ${ref}`)
    const ok = await exec("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"], dir).then(() => true, () => false)
    if (!ok) {
      if (base) throw new Error(`Unknown base ref: ${ref}`)
      continue
    }
    const diff = await exec("git", ["diff", "--no-color", "--no-ext-diff", `${ref}...HEAD`], dir)
    return { diff, base: ref }
  }
  const diff = await exec("git", ["diff", "--no-color", "--no-ext-diff", "HEAD"], dir)
  return { diff, base: "HEAD (uncommitted changes)" }
}

/** Files and the added line numbers of a unified diff (to check findings point at the change). */
function diffFiles(diff) {
  const files = new Map()
  let current = null, line = 0
  for (const raw of String(diff).split(/\r?\n/)) {
    const file = /^\+\+\+ (?:b\/)?(.+)$/.exec(raw)
    if (file) { current = file[1] === "/dev/null" ? null : file[1].trim(); if (current && !files.has(current)) files.set(current, new Set()); continue }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) { line = Number(hunk[1]); continue }
    if (!current || raw.startsWith("---")) continue
    if (raw.startsWith("+")) { files.get(current).add(line); line++ }
    else if (raw.startsWith(" ")) line++
  }
  return files
}

function reviewPrompt({ diff, base, truncated }) {
  return [
    "You are reviewing a code change. Read-only mode is on: you cannot edit files or run commands, and you must not try.",
    "Find REAL bugs introduced or exposed by this change: wrong logic, crashes, broken edge cases, security problems, data loss, races, broken compatibility. Skip style, naming, formatting and taste. Fewer, certain findings beat many guesses.",
    "You may read files in the repository (read, grep, glob, list) to confirm a finding. Do not call plan_exit or question; nobody is here to answer.",
    "When done, reply with ONLY one fenced ```json block, nothing else, in this shape:",
    '{"summary": "<one or two sentences>", "findings": [{"file": "<path as in the diff>", "line": <line number in the new file>, "severity": "high|medium|low", "title": "<short claim>", "why": "<the concrete input or state that goes wrong, and what happens>"}]}',
    "Use an empty findings list when nothing is wrong.",
    "",
    `Base: ${base}${truncated ? " (the diff was cut to fit; review what is shown)" : ""}`,
    "```diff",
    diff,
    "```",
  ].join("\n")
}

const SEVERITY = { critical: "high", blocker: "high", high: "high", major: "high", medium: "medium", moderate: "medium", normal: "medium", low: "low", minor: "low", nit: "low", info: "low" }

/** Pull the findings JSON out of the agent's answer. Tolerates prose around it. */
function parseFindings(text) {
  const raw = String(text || "")
  const blocks = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])
  const first = raw.indexOf("{"), last = raw.lastIndexOf("}")
  if (first >= 0 && last > first) blocks.push(raw.slice(first, last + 1))
  for (const block of blocks.reverse()) {
    let data
    try { data = JSON.parse(block.trim()) } catch { continue }
    if (Array.isArray(data)) data = { findings: data }
    if (!data || typeof data !== "object" || !Array.isArray(data.findings)) continue
    const findings = data.findings.filter((f) => f && typeof f === "object" && String(f.file || "").trim()).map((f) => {
      const line = Number.parseInt(f.line, 10)
      return {
        file: String(f.file).trim().replace(/^[ab]\//, ""),
        line: Number.isInteger(line) && line > 0 ? line : null,
        severity: SEVERITY[String(f.severity || "").toLowerCase()] || "medium",
        title: String(f.title || f.summary || "").trim().slice(0, 200),
        why: String(f.why || f.reason || f.description || "").trim().slice(0, 4000),
      }
    })
    const order = { high: 0, medium: 1, low: 2 }
    findings.sort((a, b) => order[a.severity] - order[b.severity])
    return { ok: true, summary: String(data.summary || "").trim(), findings }
  }
  return { ok: false, summary: "", findings: [] }
}

function formatReview(review) {
  const lines = []
  const n = review.findings.length
  lines.push(`BDCoder review — ${review.base}: ${n ? `${n} finding${n === 1 ? "" : "s"}` : "no findings"}`)
  if (review.summary) lines.push(review.summary)
  for (const f of review.findings) {
    lines.push("")
    lines.push(`[${f.severity}] ${f.file}${f.line ? `:${f.line}` : ""}${f.title ? ` — ${f.title}` : ""}`)
    if (f.why) lines.push(...f.why.split(/\r?\n/).map((l) => "    " + l))
  }
  if (!review.parsed && review.status === "done") lines.push("", "(the agent's answer had no findings JSON; raw answer follows)", review.text || "")
  return lines.join("\n")
}

/** `bdcoder review [--base <ref>] [--pr <n>] [--output text|json|stream-json]` */
async function review({ vibe, flags, dir, stored, selectSession }) {
  await applyEnvProvider(vibe, flags)
  let { diff, base } = await readDiff(dir, { base: flags.base, pr: flags.pr })
  const files = [...diffFiles(diff).keys()]
  if (!diff.trim()) {
    const empty = { type: "review", base, status: "done", exitCode: 0, files: [], summary: "No changes to review.", findings: [], parsed: true }
    process.stdout.write(flags.output === "text" ? formatReview(empty) + "\n" : JSON.stringify(empty) + "\n")
    process.exitCode = 0
    return empty
  }
  const truncated = diff.length > MAX_DIFF_CHARS
  if (truncated) diff = diff.slice(0, MAX_DIFF_CHARS)
  const session = await selectSession(vibe, dir, flags, stored)
  try { await vibe.session.rename?.(session.id, `Review: ${base}`) } catch {}
  const result = await runPrompt({ vibe, session, prompt: reviewPrompt({ diff, base, truncated }), flags: { ...flags, readonly: true, yes: false }, output: flags.output === "stream-json" ? "stream-json" : "none" })
  const parsed = parseFindings(result.text)
  const status = result.status === "done" && !parsed.ok && !result.text ? "error" : result.status
  const out = {
    type: "review", base, status, exitCode: status === "done" ? 0 : (EXIT[status] ?? result.exitCode),
    sessionId: result.sessionId, files, truncated,
    summary: parsed.summary, findings: parsed.findings, parsed: parsed.ok,
    usage: result.usage,
    ...(parsed.ok ? {} : { text: result.text }),
    ...(result.permissions ? { permissions: result.permissions } : {}),
    ...(result.error ? { error: result.error } : status === "error" && result.status === "done" ? { error: "The model gave no answer." } : {}),
  }
  if (flags.output === "text") {
    process.stdout.write(formatReview(out) + "\n")
    if (out.error) process.stderr.write(`Error: ${out.error}\n`)
  } else process.stdout.write(JSON.stringify(out) + "\n")
  process.exitCode = out.exitCode
  return out
}

module.exports = { OUTPUTS, ENV_PROFILE, detect, readStdin, readPrompt, applyEnvProvider, guessFormat, runPrompt, runHeadless, readDiff, diffFiles, reviewPrompt, parseFindings, formatReview, review }
