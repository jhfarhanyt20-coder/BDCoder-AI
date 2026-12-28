#!/usr/bin/env node
"use strict"
const { envGet } = require("../core/env")
// BDCoder CLI window: piped stdin/stdout act as a terminal of the window's size (cli/host.js).
require("./host").setup()
const path = require("node:path")
const fs = require("node:fs")
const { createBDCoder, connect } = require("../sdk")
const { homeDir } = require("../core/util")
const { createServer } = require("./server")
const { TerminalInput } = require("./input")
const { c, configureTheme } = require("./theme")
const { loadSettings, saveSettings } = require("./settings")
const { runCommand, HELP, formatHelp } = require("./actions")
const { findHost, loopbackUrl } = require("./connection")
const { runEvents, closeEngine, stopSessionWork } = require("./run")
const { normalizeAccess, syncSessionAccess } = require("./access")

const OPTIONS = {
  "-m": "model", "--model": "model", "-C": "dir", "--dir": "dir",
  "-s": "session", "--session": "session", "-a": "agent", "--agent": "agent",
  "--port": "port", "--theme": "theme", "--thinking": "thinking", "--summary-model": "summaryModel",
  "--url": "url", "--token": "token", "--file": "file", "--output": "output",
  "--spec": "spec",
  "--limit": "limit", "--since": "since",
  "--steps": "steps",
  "--access": "access",
  // headless (bdcoder run -p, bdcoder review)
  "-p": "prompt", "--prompt-file": "promptFile", "--max-steps": "steps", "--base": "base", "--pr": "pr",
  // bdcoder schedule add
  "--name": "name", "--kind": "kind", "--prompt": "prompt",
  "--once": "once", "--daily": "daily", "--weekly": "weekly", "--every": "every", "--time": "time",
  "--page": "page", "--page-name": "pageName", "--message": "message", "--image": "image",
}
const SWITCHES = {
  "-y": "yes", "--yes": "yes", "-c": "continue", "--continue": "continue",
  "--json": "json", "-v": "verbose", "--verbose": "verbose", "-q": "quiet", "--quiet": "quiet",
  "-V": "version", "--version": "version", "-h": "help", "--help": "help",
  "--attach": "attach", "--plain": "plain", "--no-color": "plain",
  "--global": "global", "--all": "all", "--reasoning": "reasoning",
  "--approve": "approve", "--wait": "wait",
  "--no-index": "noIndex",
}
function parseArgs(argv) {
  const flags = {}, rest = []
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]
    if (raw === "--") { rest.push(...argv.slice(i + 1)); break }
    const equal = raw.startsWith("--") ? raw.indexOf("=") : -1
    const name = equal >= 0 ? raw.slice(0, equal) : raw
    if (SWITCHES[name]) flags[SWITCHES[name]] = true
    else if (OPTIONS[name]) {
      const value = equal >= 0 ? raw.slice(equal + 1) : argv[++i]
      if (value === undefined || value === "") throw new Error(`${name} needs a value.`)
      const key = OPTIONS[name]
      flags[key] = ["port", "limit", "since", "steps"].includes(key) ? Number(value) : value
      if (["port", "limit", "since", "steps"].includes(key) && (!Number.isInteger(flags[key]) || flags[key] < 0)) throw new Error(`${name} needs a non-negative integer.`)
    } else rest.push(raw)
  }
  if (flags.port > 65535) throw new Error("--port must be 0–65535.")
  if (flags.steps === 0) throw new Error("--steps must be at least 1.")
  if (flags.thinking) flags.thinking = flags.thinking.toLowerCase()
  if (flags.thinking && !["none", "low", "medium", "high"].includes(flags.thinking)) throw new Error("--thinking must be none, low, medium or high.")
  if (flags.access) flags.access = String(flags.access).toLowerCase()
  if (flags.access === "read-only") flags.access = "readonly"
  // readonly (bdcoder run -p / bdcoder review) is per run and never saved.
  if (flags.access && flags.access !== "readonly" && !["ask", "auto", "full"].includes(flags.access)) throw new Error("--access must be ask, auto, full or readonly.")
  return { flags, rest }
}

async function pickProfile(vibe, wanted, { allowUnconfigured = false } = {}) {
  const list = await vibe.profiles.list()
  const value = wanted || envGet("MODEL")
  if (value) return (await vibe.control.call("profiles.resolve", { id: value })).id
  const ready = list.find((p) => !p.disabled && !p.derivedFrom && (p.hasKey || p.noAuth))
  if (ready) return ready.id
  if (allowUnconfigured && list.length) return list.find((p) => !p.disabled)?.id
  throw new Error("No model has an API key yet. Run: bdcoder models, then: bdcoder auth add <profile>")
}

async function selectSession(vibe, dir, flags, stored) {
  let session
  if (flags.session) session = await vibe.session.get(flags.session)
  else if (flags.continue) {
    const rows = await vibe.session.list({ dir })
    if (rows.length) session = await vibe.session.get(rows[0].id)
  }
  if (session) {
    if (flags.model) session = await vibe.session.switchModel(session.id, await pickProfile(vibe, flags.model))
    if (flags.agent) await vibe.control.call("agents.select", { sessionId: session.id, id: flags.agent })
    return vibe.session.get(session.id)
  }
  let model = flags.model || envGet("MODEL") || stored.model
  if (model && !flags.model && !envGet("MODEL")) {
    try { model = await pickProfile(vibe, model) } catch { model = null }
  }
  const profile = await pickProfile(vibe, model, { allowUnconfigured: true })
  let agent = flags.agent || stored.agent || "build"
  if (!flags.agent && agent !== "build") {
    try { await vibe.control.call("agents.show", { id: agent, directory: dir }) } catch { agent = "build" }
  }
  // Reuse this folder's newest empty chat instead of adding another empty
  // "New session" to the list (in the app's sidebar too) on every start.
  try {
    const rows = await vibe.session.list({ dir })
    const empty = rows.find((s) => !s.parentId && s.kind !== "subagent" && Number(s.messages) === 0 && (!s.title || s.title === "New session"))
    if (empty) {
      let reused = await vibe.session.get(empty.id)
      if (reused.profile !== profile) reused = await vibe.session.switchModel(reused.id, profile)
      if (reused.agent && reused.agent !== agent) await vibe.control.call("agents.select", { sessionId: reused.id, id: agent })
      return vibe.session.get(reused.id)
    }
  } catch {}
  return vibe.session.create({ dir, profile, agent })
}

async function main(argv = process.argv.slice(2)) {
  const { flags, rest } = parseArgs(argv)
  // `bdcoder -p "<prompt>"` / `bdcoder --prompt-file f` is `bdcoder run` without the word.
  if (!rest.length && (flags.prompt !== undefined || flags.promptFile !== undefined)) rest.unshift("run")
  const command = rest[0]
  // Index off for this run: every tool schema is sent (config: toolIndex.enabled).
  if (flags.noIndex) process.env.BDCODER_TOOL_INDEX = "off"
  const headless = require("./headless").detect(command, flags)
  if (flags.version) return console.log(require("../package.json").version)
  if (flags.help || command === "help" || !command && !process.stdin.isTTY) return console.log(formatHelp(HELP, { color: !!process.stdout.isTTY && !flags.json }))
  const dir = path.resolve(flags.dir || process.cwd())
  if (!fs.statSync(dir).isDirectory()) throw new Error(`Not a directory: ${dir}`)
  const stored = loadSettings()
  if (flags.access && command === "schedule") {
    flags.scheduleAccess = flags.access
    flags.access = undefined
    if (flags.yes === undefined) flags.yes = stored.access === "full"
  } else if (flags.access) {
    saveSettings({ access: flags.access })
    flags.yes = flags.access === "full"
  } else if (flags.yes === undefined) flags.yes = stored.access === "full"
  // Auto is judged per call by the engine; --yes still means Full Access.
  flags.accessMode = flags.yes ? "full" : normalizeAccess(flags.access || stored.access)
  flags.thinking = flags.thinking || stored.thinking || undefined
  configureTheme(flags.theme || stored.theme, { color: !flags.json && !flags.plain })
  let vibe, connection
  if (flags.attach || command === "attach" || flags.url) {
    connection = flags.url ? { url: loopbackUrl(flags.url), token: flags.token || envGet("TOKEN") } : await findHost()
    if (!connection.token) throw new Error("A local host token is required. Use bdcoder attach or set BDCODER_TOKEN for --url.")
    vibe = connect(connection)
  } else vibe = createBDCoder({ permission: "ask", computerUse: stored.computerUse !== false && process.platform === "win32" })
  const info = await vibe.control.call("info", { directory: dir })
  const home = info.home || homeDir()
  // `bdcoder ide host`: a headless engine for an editor (the VS Code extension
  // starts it when neither the app nor `bdcoder chat` runs). It opens only the
  // Tether bridge, prints one JSON line { port, token, pid, version } and
  // exits when the editor closes its stdin.
  if (command === "ide" && rest[1] === "host") {
    if (!vibe.engine) throw new Error("bdcoder ide host starts its own engine. Do not combine it with --attach.")
    const status = await vibe.engine.startTether({ workspaces: [dir] })
    if (!status.running) throw new Error("Tether is turned off (BDCODER_TETHER=off).")
    const tether = vibe.engine.tether
    process.stdout.write(JSON.stringify({ port: tether.port, token: tether.token, pid: process.pid, version: require("../package.json").version, agent: !!tether.agent }) + "\n")
    const stop = () => { try { vibe.engine.stopTether() } catch {} ; closeEngine(vibe); process.exit(0) }
    process.stdin.on("end", stop)
    process.stdin.on("close", stop)
    process.stdin.resume()
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    return new Promise(() => {})
  }
  // `bdcoder remote`: this computer's projects on the user's phone (same Wi-Fi) until Ctrl+C.
  if (command === "remote" && !rest[1] && vibe.engine) {
    const remote = vibe.engine.phoneRemote()
    remote.defaultModel = () => stored.model || (vibe.engine.listProfiles().find((p) => !p.disabled && p.hasKey !== false) || {}).id
    const status = await remote.start({ remember: false })
    const pair = remote.pairCode()
    if (flags.json) console.log(JSON.stringify({ port: status.port, addresses: status.addresses, code: pair.code, link: pair.link, until: pair.until }))
    else {
      console.log(require("../core/remote/qr").text(pair.link))
      console.log("Get the BDCoder Remote app for Android at https://bdcoderai.onrender.com/download/bdcoder-remote")
      console.log(`Open the BDCoder Remote app on your phone and scan this, or type the code: ${pair.code}`)
      console.log(`Address: ${status.addresses[0] || "no network found"}:${status.port}. The code works once, for 5 minutes. Keep this open; Ctrl+C ends it.`)
      vibe.engine.on((ev) => { if (ev.type === "remote.status") console.log("Phones connected: " + (ev.status.devices.filter((d) => d.online).map((d) => d.name).join(", ") || "none")) })
    }
    try { vibe.engine.startScheduler?.() } catch {}
    const stop = () => { remote.stop({ remember: false }); closeEngine(vibe); process.exit(0) }
    process.on("SIGINT", stop)
    process.on("SIGTERM", stop)
    setInterval(() => {}, 1 << 30)
    return new Promise(() => {})
  }
  if (command === "serve") {
    if (!vibe.engine) throw new Error("bdcoder serve starts a standalone engine. Do not combine it with --attach.")
    const { server, token } = createServer(vibe.engine)
    // Schedules run while bdcoder serve is up (the desktop app runs them too; a lock keeps one run).
    try { vibe.engine.startScheduler?.() } catch {}
    server.on("error", (error) => { console.error(`Server error: ${error.message}`); process.exitCode = 1; closeEngine(vibe) })
    server.listen(flags.port ?? 4096, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}`
      if (flags.json) console.log(JSON.stringify({ url, version: require("../package.json").version, discoverable: true }))
      else { console.log(`bdcoder serve on ${url}`); console.log(`token: ${token}`) }
    })
    return
  }
  if (command === "attach" && !process.stdin.isTTY) {
    console.log(JSON.stringify({ mode: "remote", url: connection.url, version: info.version, browser: info.browser }, null, 2))
    return
  }
  const interactive = !command || command === "chat" || command === "attach"
  if (interactive && (!process.stdin.isTTY || flags.json)) throw new Error('bdcoder chat needs a terminal. Use bdcoder run "<prompt>" --json for scripts.')
  let input = null
  if (process.stdin.isTTY && !flags.json && !headless) input = new TerminalInput({ fullScreen: interactive && !flags.plain && process.env.TERM !== "dumb" })
  try {
    if (interactive) {
      const session = await selectSession(vibe, dir, flags, stored)
      // Schedules run while the chat is open (a lock keeps the desktop app from running one twice).
      if (vibe.engine) { try { vibe.engine.startScheduler?.() } catch {} }
      return await require("./chat").runChat({ vibe, dir: session.dir, session, flags, input, home, stored, connection })
    }
    if (headless) {
      const run = require("./headless")
      if (command === "review") return await run.review({ vibe, flags, dir, stored, selectSession })
      return await run.runHeadless({ vibe, flags, dir, stored, words: rest.slice(1), selectSession })
    }
    if (command === "run" || command === "resume") {
      const { expandFileMentions } = require("./chat")
      const prompt = command === "run" ? rest.slice(1).join(" ").trim() : null
      if (command === "run" && !prompt) throw new Error('usage: bdcoder run "<prompt>"')
      if (command === "resume" && !rest[1] && !flags.session) throw new Error("usage: bdcoder resume <session>")
      // CI: BDCODER_API_KEY / BDCODER_BASE_URL pick the provider with no config file.
      if (command === "run") await require("./headless").applyEnvProvider(vibe, flags)
      const session = command === "resume"
        ? await vibe.session.get(rest[1] || flags.session)
        : await selectSession(vibe, dir, flags, stored)
      let iterable
      await syncSessionAccess(vibe, session, flags.accessMode)
      if (command === "run") {
        const expanded = expandFileMentions(prompt, session.dir)
        for (const miss of expanded.missing) console.error(c.yellow(`Not attached: ${miss}`))
        iterable = vibe.session.prompt(session.id, expanded.text, { files: expanded.files, reasoningEffort: flags.thinking, summaryModel: flags.summaryModel, maxSteps: flags.steps })
      } else iterable = vibe.session.resume(session.id, { reasoningEffort: flags.thinking, summaryModel: flags.summaryModel, maxSteps: flags.steps })
      const interrupt = () => { input?.cancel(); stopSessionWork(vibe, session.id).catch(() => {}) }
      if (input) input.on("SIGINT", interrupt)
      else process.on("SIGINT", interrupt)
      try {
        const renderer = await runEvents(vibe, iterable, { rl: input, flags, sessionId: session.id })
        if (renderer.state.failed || renderer.state.interrupted) await stopSessionWork(vibe, session.id)
        if (!flags.json && !flags.quiet) console.log(c.dim(`session ${session.id}`))
        process.exitCode = renderer.state.interrupted ? 130 : renderer.state.failed ? 1 : 0
      } finally {
        if (input) input.off("SIGINT", interrupt)
        else process.off("SIGINT", interrupt)
      }
      return
    }
    if (command === "crew" && ["start", "resume"].includes(rest[1]) && vibe.mode === "inproc") {
      let member
      const parent = rest[1] === "resume"
        ? (await vibe.control.call("crew.show", { id: rest[2] })).sessionId
        : flags.session
      if (!parent) throw new Error("Use --session <id> when starting Crew.")
      async function* startCrew() {
        member = rest[1] === "start"
          ? await vibe.control.call("crew.start", { sessionId: parent, agent: rest[2], task: rest.slice(3).join(" "), background: true, maxSteps: flags.steps })
          : await vibe.control.call("crew.resume", { id: rest[2], text: rest.slice(3).join(" "), maxSteps: flags.steps })
        yield { type: "crew.created", crew: member, sessionId: parent }
      }
      const interrupt = () => stopSessionWork(vibe, parent).catch(() => {})
      if (input) input.on("SIGINT", interrupt); else process.on("SIGINT", interrupt)
      try {
        const renderer = await runEvents(vibe, startCrew(), { rl: input, flags: { ...flags, controlOnly: true }, sessionId: parent })
        const result = await vibe.control.call("crew.show", { id: member.id })
        if (flags.json) console.log(JSON.stringify({ type: "crew.completed", crew: result }))
        else console.log(c.text(result.result || result.error || result.status))
        process.exitCode = result.status === "error" || renderer.state.failed ? 1 : renderer.state.interrupted ? 130 : 0
      } finally {
        if (input) input.off("SIGINT", interrupt); else process.off("SIGINT", interrupt)
      }
      return
    }
    if (!await runCommand({ vibe, flags, dir, home, input }, rest)) throw new Error(`Unknown command "${command}". Run: bdcoder help`)
  } finally {
    input?.close()
    closeEngine(vibe)
  }
}

/** Run the CLI with process.argv (bdcoder, and the old name vibe through cli/vibe.js). */
function run() {
  return main().catch((error) => {
    const argv = process.argv
    const out = argv.find((a, i) => a.startsWith("--output=") || argv[i - 1] === "--output")
    const json = argv.includes("--json") || /^(?:--output=)?(?:json|stream-json)$/i.test(String(out || ""))
    if (json) process.stdout.write(JSON.stringify({ type: "error", message: error.message }) + "\n")
    else console.error("Error: " + error.message)
    process.exitCode = 1
  })
}

if (require.main === module) run()
module.exports = { parseArgs, pickProfile, runEvents, selectSession, main, run, HELP }
