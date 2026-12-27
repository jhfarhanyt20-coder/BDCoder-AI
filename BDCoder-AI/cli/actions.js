"use strict"
const { effectiveKind } = require("../core/llm/media")
const fs = require("node:fs")
const path = require("node:path")
const { c, table, clip, tokens, money, when } = require("./ui")
const { THEMES, configureTheme, safeText, providerName } = require("./theme")
const settings = require("./settings")
const { publicData } = require("../core/control")

const COMMANDS = ["help", "chat", "run", "review", "resume", "serve", "attach", "trust", "models", "provider", "fallback", "profile", "auth", "sessions", "session", "compact", "undo", "redo", "steps", "diff", "usage", "skills", "playbooks", "agents", "recipes", "mcp", "plugins", "extensions", "tools", "doctor", "memory", "config", "access", "admin-helper", "computer", "search", "lsp", "ide", "remote", "connectors", "schedule", "permissions", "locks", "forms", "crew", "shells", "shell", "trail", "todos", "browser", "marketplace", "registry", "theme", "init", "completion"]
const HELP = `bdcoder - BDCoder coding agent CLI (the old command name vibe still works)

  bdcoder / bdcoder chat          interactive agent, pickers and multiline composer
  bdcoder run "<prompt>"          run a task; stream tools, Crew and shell results
  bdcoder run -p "<prompt>"       headless (CI): --output text|json|stream-json, --prompt-file,
                               stdin, --access readonly, --max-steps; exit 0 done, 1 error,
                               2 needs permission (never waits); env BDCODER_API_KEY/BDCODER_MODEL/BDCODER_BASE_URL
  bdcoder review [--base <ref>] [--pr <n>]  read-only bug review of a diff (text or --output json)
  bdcoder resume <session>        continue the same interrupted turn
  bdcoder attach                  use a running desktop/serve engine (real browser)
  bdcoder serve [--port 4096]      authenticated local HTTP + SSE host

  bdcoder models / provider       catalog, guided add/remove, key test and models
  bdcoder fallback                ordered failover chain (add/remove/use/set/clear)
  bdcoder trust [dir]             approve or review project extensions/plugins/MCP
                               subcommands: list, revoke [dir]
  bdcoder profile / auth          advanced profile JSON and secure key commands
  bdcoder sessions / session      list, show, rename, export/import, remove
  bdcoder skills / playbooks      list/show/install/remove, GitHub import
  bdcoder agents                 list/show/install/remove agent definitions
  bdcoder recipes                list/show/install/remove prompt templates
  bdcoder mcp                    list/add/remove/status/resources/read/auth
  bdcoder plugins / extensions   list/install/reload/remove reviewed local JS
  bdcoder tools                  built-in, Crew, extension and MCP tools
  bdcoder marketplace / registry  catalogs and reviewed installs
  bdcoder memory / todos / trail  persistent notes, plan and audit log
  bdcoder permissions / locks    scoped rules and pending requests
  bdcoder crew / shell / shells  details, resume/stop, live output/input
  bdcoder undo / redo / steps     turn and step Rewind; bdcoder diff for previews
  bdcoder compact / config       context summaries and settings
  bdcoder usage                  tokens, reasoning, cache and cost
  bdcoder theme [name]            terminal colors
  bdcoder computer [on|off]      Computer Use: screen, mouse, keyboard (default on)
  bdcoder search "<query>"       web search: --count <n> --site <domain> --recency day|week|month|year
                               subcommands: status, backend <name>, key <name>, key rm <name>
  bdcoder lsp <op> <file>:<line>:<col>  Compass code intelligence: definition, references,
                               hover, document_symbols, diagnostics, workspace_symbols <query>
                               (or --symbol style: bdcoder lsp references src/a.ts myFunc); bdcoder lsp status
  bdcoder ide [attach <editor>]   Tether: editors (VS Code) connected to BDCoder; attach picks the
                               one used for @selection and diff-view approvals (/ide in chat)
  bdcoder ide host               headless engine for the VS Code extension (Tether only; it
                               prints {port, token} and exits when the editor closes it)
  bdcoder remote                 use this computer's projects from your phone on the same Wi-Fi:
                               shows a QR code for the BDCoder Remote app and stays open
                               subcommands: phones, remove <phone>
  bdcoder connectors [github|facebook connect|status|disconnect]  sign in for the agent
  bdcoder schedule               run a task by itself at a set time (list/add/edit/
                               show/history/run/enable/disable/remove)
  bdcoder doctor                 paths, keys, counts and host diagnostics
  bdcoder init / completion      safe scaffolding and shell completions

Options
  -C, --dir <folder>   -s, --session <id>   -c, --continue
  -m, --model <profile or provider/model>  (or group:fallback)  -a, --agent <id>
  --attach            --url <loopback URL>  (token from $BDCODER_TOKEN)
  --yes               approve prompts, never bypass Guardrails/Locks
  --access ask|auto|full  save the CLI's permission mode (auto: safe steps run, risky ones ask)
  --no-index          send every tool schema this run (Index off; saved: bdcoder config set toolIndex.enabled false)
  --json              NDJSON runs or JSON inspection; no ANSI
  --theme <name>      --plain    --reasoning    --thinking <none|low|medium|high>
  --verbose           --quiet    --all    --global    --file <path>
  --limit <n>         --steps <n>    --output <new file>     --version

Examples
  bdcoder chat -C C:\\Projects\\my-app
  bdcoder run "Review @src/app.js" --agent explore
  bdcoder skills install review --file PLAYBOOK.md
  bdcoder mcp add local-tools local -- node server.js
  bdcoder shell output <shell-id> --session <session-id>
  bdcoder config set compaction.keep.tokens 12000
  bdcoder session export <session-id> --output chat.json
  bdcoder search "node 22 release notes" --count 5 --recency month
  bdcoder search backend brave    (then: bdcoder search key brave)
  bdcoder schedule add --name "Daily check" --prompt "Run the tests" --daily 09:00
  bdcoder schedule add --name "Post" --kind facebook_post --page <page-id> --message "Hi" --weekly mon,wed --time 18:30 --approve

Attach text/images with @path/to/file or @"path with spaces".
Inside chat: /help or Ctrl+P. Enter sends; Alt+Enter/Ctrl+J adds a line.
Tab completes slash commands and @files; ↑/↓ recalls private, redacted history.
Themes: ${Object.keys(THEMES).join(", ")}. Font size belongs to your terminal.
Stores: $BDCODER_HOME (default ~/.bdcoder; ~/.vibe is copied over once). Old VIBE_* env names still work.
No new runtime dependencies.
`

function splitCommand(text) {
  return [...String(text).matchAll(/"([^"]*)"|'([^']*)'|([^\s]+)/g)].map((m) => m[1] ?? m[2] ?? m[3])
}
function valueOf(raw) {
  try { return JSON.parse(raw) } catch { return raw }
}
function fileText(file, dir, max = 1024 * 1024) {
  if (!file) throw new Error("Supply a local file with --file <path>.")
  const full = path.resolve(dir, file)
  if (fs.statSync(full).size > max) throw new Error("This file exceeds the import size limit.")
  return fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "")
}
function writeNewFile(file, dir, content) {
  if (!file) throw new Error("Choose a new output file with --output <path>.")
  const full = path.resolve(dir, file)
  fs.writeFileSync(full, content, { flag: "wx", mode: 0o600 })
  return full
}
function modelChoices(profiles) {
  // The signed-in BDCoder account's models come first (same order as the app).
  const ordered = profiles.map((p, i) => [p, i]).sort((a, b) => (a[0].id === "vibecoder" ? 0 : 1) - (b[0].id === "vibecoder" ? 0 : 1) || a[1] - b[1]).map(([p]) => p)
  return ordered.filter((p) => !p.derivedFrom && !p.disabled).flatMap((p) => {
    // every model is listed; a video / audio model is marked and uses its own
    // endpoint by itself (the message is the prompt)
    const models = (p.models?.length ? p.models : [{ id: p.model }]).filter(Boolean)
    return models.map((m) => ({
      id: p.models?.length ? `${p.id}/${m.id}` : p.id,
      label: (m.name || m.id) + (effectiveKind(p, m.id) === "chat" ? "" : ` · ${effectiveKind(p, m.id)}`),
      description: providerName(p, profiles) + (p.hasKey || p.noAuth ? "" : " (no key)"),
      provider: providerName(p, profiles), model: m.id, ready: !!(p.hasKey || p.noAuth),
    }))
  })
}

const PROVIDER_FORMATS = [
  { id: "openai-chat", label: "OpenAI-compatible / Chat Completions", description: "OpenAI, Groq, xAI, DeepSeek, OpenRouter, Ollama and most gateways.", baseURL: "https://api.openai.com/v1" },
  { id: "openai-responses", label: "OpenAI / Responses API", description: "Use when the endpoint implements /v1/responses rather than /chat/completions.", baseURL: "https://api.openai.com/v1" },
  { id: "anthropic", label: "Anthropic / Messages API", description: "Claude-compatible endpoints using the Messages format.", baseURL: "https://api.anthropic.com" },
  { id: "video", label: "Video / Videos API", description: "Video models (/videos): Agnes AI, OpenRouter and compatible gateways. Used by the agent's video_generate tool, not for chat.", baseURL: "https://apihub.agnes-ai.com/v1" },
  { id: "audio", label: "Audio / Speech + Transcriptions API", description: "Speech and transcription models (/audio/speech, /audio/transcriptions): OpenAI, OpenRouter, Groq and compatible; ElevenLabs works too (base URL https://api.elevenlabs.io/v1). Used by the agent's audio tools and when picked in the composer.", baseURL: "https://api.openai.com/v1" },
]

async function runCommand(ctx, argv) {
  const { vibe, flags = {}, input } = ctx
  const dir = ctx.dir
  const [name, sub, ...rest] = argv
  const sid = ctx.sessionId || flags.session
  const out = ctx.out || process.stdout
  const log = (s = "") => out.write(String(s) + "\n")
  const print = (value) => log(JSON.stringify(publicData(value), null, 2))
  const show = (value, format) => flags.json || !format ? print(value) : format(value)
  const call = (action, args = {}) => vibe.control.call(action, { directory: dir, sessionId: sid, global: !!flags.global, ...args })
  const requireSession = () => {
    if (!sid) throw new Error("Choose a session with --session <id> (or /use in chat).")
    return sid
  }
  const confirm = async (message) => {
    if (flags.yes && !ctx.inChat) return true
    if (!input || !process.stdin.isTTY) throw new Error(message + " Re-run with --yes to confirm.")
    const answer = await input.read(message + " [y/N] ", { interrupt: true })
    return /^(y|yes)$/i.test(String(answer || "").trim())
  }
  if (name === "trust") {
    const trust = require("../core/harness/trust")
    const home = ctx.home || require("../core/util").homeDir()
    if (sub === "list" || sub === "ls") {
      const rows = trust.trustedProjects(home)
      show(rows, (list) => {
        if (!list.length) return log(c.dim("No trusted workspaces yet. Approve one with: bdcoder trust <dir>"))
        log(table(list.map((r) => [r.directory, String(r.files), r.current ? "current" : "changed", when(r.approvedAt)]), ["Workspace", "Files", "Signature", "Approved"]))
      })
      return true
    }
    if (sub === "revoke") {
      const target = path.resolve(rest[0] || flags.dir || dir)
      if (!(await confirm(`Revoke project-tool trust for ${target}?`))) return false
      const result = trust.revokeProject(target, home)
      log(result.removed ? `Revoked ${target}. The next run asks again.` : `No saved trust for ${target}.`)
      return true
    }
    const target = path.resolve(sub || flags.dir || dir)
    const files = trust.projectFiles(target)
    if (!files.length) {
      log("No project extensions, plugins or MCP servers found; nothing to trust.")
      return true
    }
    log("Executable project files:")
    for (const file of files) log("  " + path.relative(target, file).replace(/\\/g, "/"))
    if (!(await confirm(`Trust these files for ${target}?`))) return false
    const saved = trust.trustProject(target, home)
    log(`Trusted ${target} (${saved.signature.slice(0, 12)}…).`)
    return true
  }
  const listMarkdown = async (kind, heading) => {
    if (!sub || sub === "list") {
      const rows = await call(kind + ".list", { all: !!flags.all })
      show(rows, (list) => {
        log(table(list.map((r) => [r.id, r.scope, clip(r.name || r.id, 26), clip(r.description, 64)]), ["ID", "Scope", heading, "Description"]))
        if (!list.length) log(c.dim(`None installed. Use: bdcoder ${name} install <id> --file <path>`))
      })
    } else if (sub === "show") {
      const item = await call(kind + ".show", { id: rest[0] })
      show(item, (row) => log(c.bold(row.name || row.id) + "\n" + (row.body || row.system || "")))
    } else if (sub === "install") {
      const result = await call(kind + ".install", { id: rest[0], content: fileText(flags.file || rest[1], dir) })
      show(result, (r) => log(`Installed ${r.id}: ${r.file}`))
    } else if (sub === "remove" || sub === "rm") {
      if (await confirm(`Remove ${heading.toLowerCase()} "${rest[0]}" from the ${flags.global ? "global" : "project"} scope?`)) print(await call(kind + ".remove", { id: rest[0] }))
    } else if (kind === "skills" && sub === "import") {
      print(await call("skills.import", { source: rest[0] }))
    } else throw new Error(`Usage: bdcoder ${name} list|show|install|remove${kind === "skills" ? "|import" : ""}`)
  }

  const providerRows = async () => (await vibe.profiles.list()).filter((p) => !p.derivedFrom)
  const customProviders = async () => {
    const builtin = new Set(require("../core/llm/profiles").BUILTIN.map((p) => p.id))
    return (await providerRows()).filter((p) => !builtin.has(p.id))
  }
  const askLine = async (label, options = {}) => {
    if (!input) throw new Error("This guided setup needs a terminal. Use the flag form instead.")
    return input.read(label, { interrupt: true, ...options })
  }
  const askPick = async (rows, label) => {
    if (!input) throw new Error("This guided setup needs a terminal. Pass the ID as an argument instead.")
    return input.pick(rows, label)
  }
  const saveProviderKey = async (id) => {
    const key = String(await askLine(`API key for ${id} (hidden, Enter to skip): `, { secret: true }) || "").trim()
    if (!key) return false
    await vibe.profiles.setKey(id, key)
    log(c.dim("Key saved securely in the local auth store."))
    return true
  }
  const providerWizard = async () => {
    const format = await askPick(PROVIDER_FORMATS, "Choose the provider API format")
    if (!format) return null
    const id = String(await askLine("Provider ID (letters, numbers, dots, dashes, underscores): ") || "").trim()
    if (!id) throw new Error("A provider ID is required.")
    const baseURL = String(await askLine(`API base URL [${format.baseURL}]: `, { initial: format.baseURL }) || "").trim() || format.baseURL
    const model = String(await askLine("Model ID (for example gpt-4.1 or llama3.3): ") || "").trim()
    if (!model) throw new Error("A model ID is required.")
    const limitText = String(await askLine("Context window in tokens [auto]: ") || "").trim()
    let contextLimit = Number(limitText) || 0, maxOutput = 8192
    if (!contextLimit) {
      try {
        const meta = await require("../core/llm/provider-meta").lookupModel({ modelId: model, baseURL, format: format.id })
        contextLimit = meta.context || 0
        maxOutput = meta.output || maxOutput
      } catch {}
    }
    const profile = {
      id, name: id, label: id, format: format.id, baseURL, model,
      contextLimit: contextLimit || 128000, maxOutput,
      apiKeyEnv: id.toUpperCase().replace(/\W/g, "_") + "_API_KEY",
    }
    let result = await call("profiles.save", { profile })
    for (const hint of result.hints || []) log(c.dim("fixed: " + hint))
    if (!(await saveProviderKey(id))) {
      const keyless = await askLine("Does this endpoint work without a key? [y/N] ")
      if (/^(y|yes)$/i.test(String(keyless || "").trim())) {
        result = await call("profiles.save", { profile: { ...profile, noAuth: true } })
        log(c.dim("Saved as a keyless endpoint (noAuth)."))
      } else log(c.yellow(`No key saved yet. Add one later with: bdcoder auth add ${id}`))
    }
    log(`Provider "${id}" saved. Test it with: bdcoder provider test ${id}`)
    return result
  }
  const providerRemove = async () => {
    const rows = await customProviders()
    if (!rows.length) throw new Error("No custom providers to remove. Built-in providers stay available; add one with: bdcoder provider add")
    const wanted = rest[0]
    const target = wanted
      ? rows.find((p) => p.id === wanted) || (() => { throw new Error(`"${wanted}" is built-in or not a custom provider.`) })()
      : await askPick(rows.map((p) => ({ ...p, label: providerName(p, rows), description: `${p.model}${p.hasKey || p.noAuth ? "" : " (no key)"}` })), "Remove a custom provider")
    if (!target) return null
    if (!(await confirm(`Remove provider "${target.id}" and its saved key?`))) return null
    print(await call("profiles.remove", { id: target.id }))
  }
  const providerTarget = async (label) => {
    const rows = await providerRows()
    const wanted = rest[0]
    if (wanted) return rows.find((p) => p.id === wanted) || (() => { throw new Error(`Unknown provider "${wanted}".`) })()
    return askPick(rows.map((p) => ({ ...p, label: providerName(p, rows), description: `${p.model}${p.hasKey || p.noAuth ? "" : " (no key)"}` })), label)
  }
  const runLegacyProfileAdd = async (id, format, baseURL, model, limit) => {
    if (!id || !format || !baseURL || !model) throw new Error("usage: bdcoder profile add <id> <format> <baseURL> <model> [contextLimit]")
    let contextLimit = Number(limit) || 0, maxOutput = 8192
    if (!contextLimit) {
      try {
        const meta = await require("../core/llm/provider-meta").lookupModel({ modelId: model, baseURL, format })
        contextLimit = meta.context || 0
        maxOutput = meta.output || maxOutput
      } catch {}
    }
    const result = await call("profiles.save", { profile: { id, name: id, label: id, format, baseURL, model, contextLimit: contextLimit || 128000, maxOutput, apiKeyEnv: id.toUpperCase().replace(/\W/g, "_") + "_API_KEY" } })
    show(result, (r) => {
      for (const hint of r.hints || []) log(c.dim("fixed: " + hint))
      log(`Provider "${id}" saved. Now save its key: bdcoder provider key ${id}`)
    })
  }

  switch (name) {
    case "help": log(formatHelp(HELP, { color: !!process.stdout.isTTY && !ctx.flags?.json })); break
    case "skills":
    case "playbooks": await listMarkdown("skills", "Playbook"); break
    case "agents": await listMarkdown("agents", "Agent"); break
    case "recipes": await listMarkdown("recipes", "Recipe"); break
    case "models": {
      const list = await vibe.profiles.list()
      const fallback = flags.json ? null : await call("fallback.get", { group: "fallback" }).catch(() => null)
      show(list.map((p) => publicData(p)), () => {
        if (!ctx.inChat) {
          // Keep the original script-friendly profile/format/model columns.
          for (const p of list) log(`${p.hasKey || p.noAuth ? "*" : " "} ${p.id.padEnd(22)} ${String(p.format || "").padEnd(17)} ${p.model}`)
          log(c.dim("\n* = ready (key set). Add a key: bdcoder auth add <profile>"))
          if (fallback) log(c.dim(`Fallback model: ${fallback.models.length} model(s) -> bdcoder fallback`))
          return
        }
        for (const provider of list.filter((p) => !p.derivedFrom && !p.disabled)) {
          log(c.bold(providerName(provider, list)))
          for (const row of modelChoices([provider])) log(`  ${row.ready ? "*" : " "} ${row.model}`)
        }
        if (fallback) log(c.dim(`\nFallback model (${fallback.models.length}): ${fallback.models.join(" -> ") || "empty"}`))
        log(c.dim("\n* = key configured. Save a key: bdcoder auth add <profile ID>. /model opens the picker."))
      })
      break
    }
    case "fallback": {
      const groupID = flags.group || "fallback"
      if (!sub || sub === "show" || sub === "list") {
        const group = await call("fallback.get", { group: groupID })
        show(group, (g) => {
          log(c.bold(g.name || g.id))
          if (!g.models.length) {
            log(c.dim("No models yet. Add one: bdcoder fallback add <provider/model>"))
            return
          }
          g.models.forEach((key, index) => log(`${String(index + 1).padStart(2)}. ${index === g.cursor ? c.green("*") : " "} ${key}`))
          log(c.dim("\nUse as the session model: -m group:fallback"))
          log(c.dim("Next/position: bdcoder fallback use <n>   Remove: bdcoder fallback remove <n|key>"))
        })
      } else if (sub === "add") {
        const key = rest[0] || flags.model
        if (!key) throw new Error("usage: bdcoder fallback add <provider/model>")
        const group = await call("fallback.add", { group: groupID, model: key })
        show(group, (g) => log(`Added ${key}. Chain: ${g.models.join(" -> ")}`))
      } else if (sub === "remove" || sub === "rm") {
        const key = rest[0]
        if (!key) throw new Error("usage: bdcoder fallback remove <n|provider/model>")
        const group = await call("fallback.remove", { group: groupID, model: key })
        show(group, (g) => log(g.models.length ? `Removed. Chain: ${g.models.join(" -> ")}` : "Fallback chain is now empty."))
      } else if (sub === "use" || sub === "cursor") {
        const position = Number(rest[0])
        if (!Number.isInteger(position) || position < 1) throw new Error("usage: bdcoder fallback use <position>")
        const group = await call("fallback.cursor", { group: groupID, cursor: position - 1 })
        show(group, (g) => log(`Next fallback attempt: ${g.models[g.cursor] || "(none)"}`))
      } else if (sub === "set") {
        if (!rest.length) throw new Error("usage: bdcoder fallback set <provider/model> [more...]")
        const group = await call("fallback.set", { group: groupID, models: rest })
        show(group, (g) => log(g.models.length ? `Chain: ${g.models.join(" -> ")}` : "Fallback chain is now empty."))
      } else if (sub === "clear") {
        const group = await call("fallback.set", { group: groupID, models: [] })
        show(group, () => log("Fallback chain cleared."))
      } else {
        throw new Error("usage: bdcoder fallback [show|add|remove|use|set|clear]")
      }
      break
    }
    case "provider":
      if (!sub || sub === "list") {
        const rows = await providerRows()
        show(rows.map((p) => publicData(p)), () => {
          log(table(rows.map((p) => [p.hasKey || p.noAuth ? "*" : " ", p.id, providerName(p, rows), p.model]), ["", "ID", "Provider", "Model"]))
          log(c.dim("\n* = ready. Add: bdcoder provider add   Remove: bdcoder provider remove"))
          log(c.dim("Key: bdcoder provider key   Test: bdcoder provider test   Models: bdcoder provider models"))
        })
      } else if (sub === "add") {
        if (rest.length >= 4) await runLegacyProfileAdd(rest[0], rest[1], rest[2], rest[3], rest[4])
        else await providerWizard()
      } else if (["remove", "rm"].includes(sub)) await providerRemove()
      else if (sub === "key" || sub === "auth") {
        const target = await providerTarget("Save a provider key")
        if (target && !(await saveProviderKey(target.id))) log(c.dim("No key saved."))
      } else if (sub === "test") {
        const target = await providerTarget("Test a provider")
        if (target) {
          try {
            const models = await call("profiles.models", { id: target.id })
            log(c.green(`Connected. ${models.length} model(s) listed by ${providerName(target, await providerRows())}.`))
            for (const model of models.slice(0, 8)) log(c.dim(`  ${model.id}`))
            if (models.length > 8) log(c.dim(`  ... ${models.length - 8} more`))
          } catch (error) {
            throw new Error(`Provider test failed: ${error.message}`)
          }
        }
      } else if (sub === "models") {
        const target = await providerTarget("List provider models")
        if (target) print(await call("profiles.models", { id: target.id }))
      } else if (sub === "show") {
        const target = await providerTarget("Show a provider")
        if (target) print(target)
      } else throw new Error("Usage: bdcoder provider list|add|remove|key|test|models|show [id]")
      break
    case "profile":
      if (!sub || sub === "list") print(await call("profiles.list"))
      else if (sub === "add" && !rest.length) await providerWizard()
      else if (sub === "add") await runLegacyProfileAdd(rest[0], rest[1], rest[2], rest[3], rest[4])
      else if (sub === "import") print(await call("profiles.save", { profile: JSON.parse(fileText(flags.file || rest[0], dir)) }))
      else if (sub === "show") {
        const row = (await call("profiles.list")).find((p) => p.id === rest[0])
        if (!row) throw new Error("Unknown provider profile.")
        print(row)
      } else if (sub === "models") print(await call("profiles.models", { id: rest[0] }))
      else if (["remove", "rm"].includes(sub)) {
        if (rest[0]) {
          if (await confirm(`Remove custom provider "${rest[0]}" and its saved key?`)) print(await call("profiles.remove", { id: rest[0] }))
        } else await providerRemove()
      } else throw new Error("Usage: bdcoder profile add|import|show|models|remove")
      break
    case "auth": {
      const id = rest[0]
      if (!id || !["add", "rm", "remove"].includes(sub)) throw new Error("usage: bdcoder auth add|rm <profile>")
      if (!(await vibe.profiles.list()).some((p) => p.id === id)) throw new Error(`Unknown profile "${id}". Run: bdcoder models`)
      if (sub !== "add") { await vibe.profiles.setKey(id, ""); show({ removed: true }, () => log("Key removed.")); break }
      const key = input
        ? await input.read(`API key for ${id}: `, { secret: true, interrupt: true })
        : fileTextInput(4096)
      if (!String(key || "").trim()) throw new Error("No key saved: the input was empty or cancelled.")
      await vibe.profiles.setKey(id, String(key).trim())
      show({ saved: true }, () => log("Saved."))
      break
    }
    case "sessions": {
      const rows = await vibe.session.list(flags.all ? {} : { dir })
      show(rows, (list) => {
        log(table(list.map((s) => [s.id, when(s.updatedAt), s.profile || "", clip(s.title, 48)]), ["Session", "Updated", "Model", "Title"]))
        if (!list.length) log(c.dim("No sessions yet. Start one with: bdcoder chat"))
        else log(c.dim("\nResume: bdcoder resume <session>. Continue newest: bdcoder chat -c"))
      })
      break
    }
    case "session": {
      const id = rest[0] || sid
      if (sub === "show") print(await vibe.session.get(id))
      else if (sub === "rename") print(await vibe.session.rename(id, rest.slice(1).join(" ")))
      else if (["remove", "rm"].includes(sub)) {
        if (await confirm(`Delete session "${id}" and its history?`)) { await vibe.session.remove(id); print({ removed: true }) }
      } else if (sub === "export") {
        const data = await call("session.export", { sessionId: id })
        if (flags.output || rest[1]) log(writeNewFile(flags.output || rest[1], dir, JSON.stringify(data, null, 2)))
        else print(data)
      } else if (sub === "import") print(await call("session.import", { data: JSON.parse(fileText(flags.file || rest[0], dir, require("../core/session-file").MAX_BYTES)), profile: flags.model }))
      else throw new Error("Usage: bdcoder session show|rename|remove|export <id>, or import --file <export>")
      break
    }
    case "compact": {
      const result = await vibe.session.compact(sub || requireSession(), { summaryModel: flags.summaryModel })
      show(result, (r) => log(r.summarized ? `Compacted: ~${r.before} -> ~${r.after} tokens` : "Nothing old enough to summarize."))
      break
    }
    case "undo": print(await vibe.session.undo(sub || requireSession(), rest[0])); break
    case "redo": print(await vibe.session.redo(sub || requireSession())); break
    case "steps": print(await vibe.session.snapshotSteps(sub || requireSession())); break
    case "diff": print(await vibe.session.snapshotPreview(sub || requireSession(), { turn: rest[0] ? Number(rest[0]) : undefined, step: rest[1] ? Number(rest[1]) : undefined })); break
    case "usage": {
      const data = await call("usage.get", { sessionId: sub || sid, all: !!flags.all })
      show(data, (r) => {
        if (r.sessions) log(table(r.sessions.map((s) => [s.session, tokens(s.input), tokens(s.output), s.cost === null ? "unknown" : money(s.cost), clip(s.title, 36)]), ["Session", "Input", "Output", "Cost", "Title"]))
        else log(`Session ${r.session}\n  input      ${tokens(r.input)} tokens\n  output     ${tokens(r.output)} tokens\n  reasoning  ${tokens(r.reasoning)} tokens\n  cache      ${tokens(r.cacheRead)} read / ${tokens(r.cacheWrite)} write`)
        log(`  cost       ${r.cost === null || r.unknownCost ? `${money(r.cost) || "unknown"} (some charges unknown)` : money(r.cost)}`)
      })
      break
    }
    case "memory":
      if (!sub || sub === "list") show(await call("memory.list"), (r) => {
        log(table(r.entries.map((e) => [e.id, e.date || "", clip(e.text, 88)]), ["ID", "Date", "Memory"]))
        log(c.dim(r.file))
      })
      else if (sub === "add") print(await call("memory.add", { text: rest.join(" ") }))
      else if (["remove", "rm"].includes(sub)) {
        if (await confirm(`Remove memory "${rest[0]}"?`)) print(await call("memory.remove", { id: rest[0] }))
      } else throw new Error("Usage: bdcoder memory list|add <text>|remove <id>")
      break
    case "config":
      if (!sub || sub === "get" || sub === "show") print(await call("config.get"))
      else if (sub === "set") print(await call("config.set", { key: rest[0], value: valueOf(rest.slice(1).join(" ")) }))
      else if (sub === "check") {
        // Read-only: reports problems in config.json and never rewrites it.
        const report = require("../core/config").checkConfig(ctx.home || require("../core/util").homeDir(), { write: false })
        show(report, (r) => {
          log(c.dim(r.file))
          if (!r.exists) log("No config.json yet: every setting uses its default.")
          else if (r.broken) log("config.json could not be read.")
          else log(`Config version ${r.configVersion === null ? "none (older file)" : r.configVersion}; this app uses ${r.currentVersion}.`)
          if (r.migrated) log(`It will be upgraded from version ${r.migrated.from} to ${r.migrated.to} the next time it is loaded (backup: config.json.bak-v${r.migrated.from}).`)
          if (r.ok) log("No problems found.")
          else for (const line of r.messages) log(line)
        })
        if (!report.ok && !ctx.inChat) process.exitCode = 1
      }
      else throw new Error("Usage: bdcoder config get|set <compaction.key|toolIndex.enabled|toolIndex.threshold> <value>|check")
      break
    case "theme":
      if (!sub || sub === "list") show({ current: settings.loadSettings(ctx.home).theme, themes: Object.keys(THEMES) }, (r) => {
        log(table(r.themes.map((id) => [id === r.current ? "*" : "", id, THEMES[id].name]), ["", "Theme", "Name"]))
        log(c.dim("Set: bdcoder theme obsidian. Terminal font size is controlled by the terminal application."))
      })
      else {
        settings.saveSettings({ theme: sub }, ctx.home)
        configureTheme(sub)
        show({ theme: sub }, () => log(`Terminal theme: ${THEMES[sub].name}`))
      }
      break
    case "access":
      if (!sub) print({ access: settings.loadSettings(ctx.home).access })
      else {
        if (!["ask", "auto", "full"].includes(sub)) throw new Error("Use bdcoder access ask, bdcoder access auto or bdcoder access full.")
        settings.saveSettings({ access: sub }, ctx.home)
        show({ access: sub, saved: true }, () => log(sub === "full" ? "Full Access saved. Permission requests auto-approved; hard Locks and agent denies still apply." : sub === "auto" ? "Auto saved. Low-risk steps run without a prompt; risky ones still ask. Hard Locks stay." : "Ask before changes saved."))
      }
      break
    case "admin-helper": {
      // Windows: one admin prompt turns on a helper that can only stop programs running as administrator
      const helper = require("../core/admin-helper")
      if (!helper.supported()) { show({ supported: false }, () => log("The admin helper is for Windows only.")); break }
      if (!sub || sub === "status") { const st = helper.status(); show(st, () => log(st.installed ? "Admin helper: on (programs that run as administrator can be closed without a prompt)." : "Admin helper: off. Turn it on with: bdcoder admin-helper on")); break }
      if (sub === "on" || sub === "install") { log("Windows will ask for permission once: click Yes."); const st = await helper.install(); show(st, () => log("Admin helper is on. It can only stop programs; it never stops Windows or security programs.")); break }
      if (sub === "off" || sub === "remove") { log("Windows will ask for permission once: click Yes."); const st = await helper.remove(); show(st, () => log("Admin helper is off.")); break }
      throw new Error("Use bdcoder admin-helper on, off or status.")
    }
    case "schedule":
    case "schedules": {
      // Same schedules as the Schedules page in the app (~/.bdcoder/schedules.json).
      const action = sub || "list"
      const id = rest[0]
      const needId = () => { if (!id) throw new Error(`usage: bdcoder schedule ${action} <id>`); return id }
      const dateOf = (ms) => ms ? new Date(ms).toLocaleString() : "-"
      const lastText = (r) => r ? `${r.status}${r.late ? " (late)" : ""} ${when(Date.parse(r.at))}` : "never"
      if (action === "list" || action === "ls") {
        const rows = await call("schedules.list")
        show(rows, (list) => {
          if (!list.length) return log(c.dim('No schedules yet. Add one: bdcoder schedule add --name "Daily check" --prompt "Run the tests" --daily 09:00'))
          log(table(list.map((r) => [r.id, clip(r.name, 24), r.kindLabel, clip(r.whenText, 28), r.enabled ? dateOf(r.nextRunAt) : (r.notReady || "off"), r.running ? "running" : lastText(r.lastRun)]), ["ID", "Name", "Kind", "When", "Next run", "Last run"]))
        })
      } else if (action === "show") {
        const r = await call("schedules.show", { id: needId() })
        show(r, () => {
          log(c.bold(r.name) + c.dim(`  ${r.id}`))
          log(`${r.kindLabel} · ${r.whenText} · ${r.enabled ? "on" : "off"} · access ${r.access}`)
          log(`Folder: ${r.dir}`)
          if (r.model) log(`Model: ${r.model}`)
          log(`Next run: ${r.enabled ? dateOf(r.nextRunAt) : "-"}   Last run: ${lastText(r.lastRun)}`)
          if (r.kind === "task") log("\n" + r.prompt)
          if (r.facebook) {
            log(`\nPage ${r.facebook.pageName || r.facebook.pageId}${r.facebook.approvedAt ? " · approved " + when(Date.parse(r.facebook.approvedAt)) : " · not approved"}`)
            log(r.facebook.message)
            if (r.facebook.images.length) log("Images: " + r.facebook.images.join(", "))
          }
          if (r.notReady) log(c.dim(r.notReady))
        })
      } else if (action === "history") {
        const runs = await call("schedules.history", { id: needId() })
        show(runs, (list) => {
          if (!list.length) return log(c.dim("No runs yet."))
          log(table(list.map((r) => [when(Date.parse(r.at)), r.status + (r.late ? " (late)" : "") + (r.manual ? " (now)" : ""), r.sessionId || "-", clip(r.summary, 60)]), ["When", "Result", "Chat", "Summary"]))
        })
      } else if (action === "add" || action === "edit") {
        const prev = action === "edit" ? await call("schedules.show", { id: needId() }) : null
        const timeOf = (v) => { const t = String(v || "").trim(); if (!/^\d{1,2}:\d{2}$/.test(t)) throw new Error("Give the time as HH:MM, for example 09:00."); return t }
        let whenSpec = prev ? prev.when : null
        if (flags.once) {
          if (Number.isNaN(Date.parse(flags.once))) throw new Error("--once needs a date and time, for example 2026-12-24T09:00.")
          whenSpec = { type: "once", at: new Date(flags.once).toISOString() }
        } else if (flags.daily) whenSpec = { type: "daily", time: timeOf(flags.daily) }
        else if (flags.weekly) {
          const [days, t] = String(flags.weekly).trim().split(/\s+/)
          whenSpec = { type: "weekly", days, time: timeOf(flags.time || t || rest[action === "edit" ? 1 : 0]) }
        } else if (flags.every) {
          const hours = Number(flags.every)
          if (!Number.isInteger(hours) || hours < 1) throw new Error("--every needs a whole number of hours (1 or more).")
          whenSpec = { type: "interval", hours }
        }
        if (!whenSpec) throw new Error("Say when: --once <date time> | --daily HH:MM | --weekly mon,wed --time HH:MM | --every <hours>")
        const kind = flags.kind || (prev && prev.kind) || "task"
        if (kind === "youtube_upload") throw new Error("Connect YouTube first (coming soon).")
        const input = {
          ...(prev ? { id: prev.id } : {}),
          name: flags.name ?? (prev && prev.name),
          kind,
          dir: flags.dir ? path.resolve(flags.dir) : prev ? prev.dir : dir,
          model: flags.model ?? (prev ? prev.model : ""),
          access: flags.scheduleAccess || (prev && prev.access) || "ask",
          when: whenSpec,
        }
        if (kind === "task") input.prompt = flags.prompt ?? (flags.file ? fileText(flags.file, dir) : prev && prev.prompt)
        if (kind === "facebook_post") {
          const f = (prev && prev.facebook) || {}
          const images = flags.image ? String(flags.image).split(",").map((x) => x.trim()).filter(Boolean) : f.images || []
          input.facebook = { pageId: flags.page || f.pageId, pageName: flags.pageName ?? f.pageName ?? "", message: flags.message ?? (flags.file ? fileText(flags.file, dir) : f.message), images }
          if (flags.approve) {
            log(c.bold("This exact post will be published by itself:"))
            log(`Page: ${input.facebook.pageName || input.facebook.pageId}`)
            log(String(input.facebook.message || ""))
            if (images.length) log("Images: " + images.join(", "))
            if (!(await confirm("Approve this post?"))) return false
          }
        }
        const saved = await call("schedules.save", { schedule: input, approve: !!flags.approve })
        show(saved, (r) => {
          log(`Saved ${r.name} (${r.id}): ${r.whenText}. Next run: ${r.enabled ? dateOf(r.nextRunAt) : "-"}.`)
          if (r.kind === "facebook_post" && !(r.facebook && r.facebook.approvedHash)) log(c.dim("Not approved yet: it will not post. Add --approve to approve this exact post."))
          log(c.dim("Schedules run while the BDCoder app, bdcoder chat or bdcoder serve is open."))
        })
      } else if (action === "run") {
        const target = needId()
        if (ctx.inChat && !flags.wait) show(await call("schedules.run", { id: target }), () => log("Started. See: bdcoder schedule history " + target))
        else {
          log(c.dim("Running now…"))
          const r = await call("schedules.run", { id: target, wait: true })
          show(r, () => log(`${r.status}${r.sessionId ? ` · chat ${r.sessionId}` : ""}${r.summary ? `\n${r.summary}` : ""}`))
        }
      } else if (["enable", "on", "disable", "off"].includes(action)) {
        const on = action === "enable" || action === "on"
        const r = await call("schedules.enable", { id: needId(), enabled: on })
        show(r, () => log(on ? `${r.name} is on. Next run: ${dateOf(r.nextRunAt)}.` : `${r.name} is off.`))
      } else if (["remove", "rm", "delete"].includes(action)) {
        const target = needId()
        if (!(await confirm(`Delete schedule ${target}?`))) return false
        show(await call("schedules.remove", { id: target }), () => log(`Deleted ${target}.`))
      } else throw new Error("Use bdcoder schedule list | add | edit <id> | show <id> | history <id> | run <id> | enable <id> | disable <id> | remove <id>.")
      break
    }
    case "connectors": {
      // Same accounts as Connectors in the app (~/.bdcoder/connectors.json).
      const { createGitHub } = require("../core/connectors/github")
      const { createFacebook } = require("../core/connectors/facebook")
      const live = (ctx.vibe && ctx.vibe.engine && ctx.vibe.engine.connectors) || {}
      const all = { github: live.github || createGitHub({ home: ctx.home }), facebook: live.facebook || createFacebook({ home: ctx.home }) }
      const which = sub || "list"
      const action = rest[0] || "status"
      const line = (st) => `${st.name}: ${st.connected ? `connected as ${st.account && st.account.login}` : st.comingSoon ? "coming soon" : "not connected"}`
      if (which === "list" || which === "status") { const rows = Object.values(all).map((x) => x.status()); show(rows, () => { for (const st of rows) log(line(st)); log(c.dim("Sign in: bdcoder connectors github connect")) }); break }
      if (!all[which]) throw new Error(`Unknown connector "${which}". Available: github, facebook.`)
      const github = all[which] // the chosen connector (name kept from the first version)
      const label = which === "github" ? "GitHub" : "Facebook"
      if (action === "status") { const st = github.status(); show(st, () => log(line(st))); break }
      if (["disconnect", "logout", "remove"].includes(action)) { show(github.disconnect(), () => log(`${label} disconnected. The saved sign-in was removed from this computer.`)); break }
      if (action !== "connect" && action !== "login") throw new Error(`Use bdcoder connectors ${which} connect | status | disconnect.`)
      let st = await github.connect()
      if (st.connected) { show(st, () => log(line(st))); break }
      if (st.pending.userCode) log(`Open ${st.pending.verificationUri} and enter the code:

    ${st.pending.userCode}
`)
      else log(`A browser tab opens for ${label}. Sign in there and allow BDCoder.
If it did not open: ${st.pending.verificationUri}
`)
      try { require("../core/platform").openExternal(st.pending.verificationUri) } catch {}
      log(c.dim(`Waiting for you to finish on ${label}… (Ctrl+C to cancel)`))
      while (st.pending && !st.connected) {
        await new Promise((r) => setTimeout(r, st.pending.mode === "web" ? 2000 : 5000))
        st = await github.poll()
      }
      if (!st.connected) throw new Error(st.error || `${label} sign-in did not finish.`)
      show(st, () => log(`Connected to ${label} as ${st.account && st.account.login}. The agent can now work with this account.`))
      break
    }
    case "computer": {
      // Same switch as Settings → Computer Use in the app (on by default, Windows only).
      if (!sub || sub === "status") {
        const on = settings.loadSettings(ctx.home).computerUse !== false
        show({ computerUse: on, supported: process.platform === "win32" }, () => log(process.platform !== "win32" ? "Computer Use works on Windows only." : on ? "Computer Use is on: the agent can see the screen and use the mouse and keyboard. Press Ctrl+Alt+Esc to stop it at any time." : "Computer Use is off. Turn it on with bdcoder computer on."))
      } else {
        if (!["on", "off"].includes(sub)) throw new Error("Use bdcoder computer on, bdcoder computer off or bdcoder computer status.")
        settings.saveSettings({ computerUse: sub === "on" }, ctx.home)
        const engine = ctx.vibe && ctx.vibe.engine
        if (engine) engine.computerUse = { ...(engine.computerUse || {}), enabled: sub === "on" && process.platform === "win32", askRisky: true }
        show({ computerUse: sub === "on", saved: true }, () => log(sub === "on" ? "Computer Use turned on." : "Computer Use turned off. The agent will not use the mouse, keyboard or screen."))
      }
      break
    }
    case "lsp": {
      // Compass: the same lsp tool the agent uses (core/tools/lsp.js).
      const compass = require("../core/tools/lsp")
      const manager = require("../core/lsp/manager")
      const statusText = (st) => [
        manager.statusLine(),
        ...st.servers.map((s) => `  ${s.installed ? "+" : "-"} ${s.language.padEnd(22)} ${s.id.padEnd(28)} ${s.installed ? s.path : "not installed: " + s.install}`),
      ].join(String.fromCharCode(10))
      if (!sub || sub === "status") { show(manager.status(), (v) => log(statusText(v))); break }
      const usage = "usage: bdcoder lsp <definition|references|hover|document_symbols|diagnostics> <file>[:<line>:<col>] [symbol]  or  bdcoder lsp workspace_symbols <query> [file]"
      const op = String(sub).toLowerCase().replace(/-/g, "_")
      if (!compass.OPS.includes(op)) throw new Error(usage)
      const args = { operation: op, limit: flags.limit || undefined }
      if (op === "workspace_symbols") {
        if (!rest[0]) throw new Error(usage)
        args.query = rest[0]
        if (rest[1]) args.file = rest[1]
      } else {
        if (!rest[0]) throw new Error(usage)
        args.file = rest[0]
        if (rest[1]) args.symbol = rest[1]
      }
      const text = await compass.runOp(args, { cwd: dir || process.cwd() })
      show({ operation: op, result: text, servers: manager.status().running }, (v) => { log(v.result); log(c.dim(manager.statusLine())) })
      break
    }
    case "ide": {
      // Tether: the VS Code bridge (core/bridge). In a chat (or attached to the
      // app) this engine's own editors; otherwise every running bridge's lock file.
      const st = await call("tether.status")
      const line = (e) => `  ${e.active ? "*" : " "} ${e.id.padEnd(18)} ${String(e.name || e.kind).padEnd(16)} ${(e.workspaceFolders || []).join(", ")}`
      if (sub === "attach") {
        const want = rest[0]
        const eds = st.editors || []
        const pick = want ? eds.find((e) => e.id === want || String(e.name).toLowerCase() === String(want).toLowerCase()) : eds.length === 1 ? eds[0] : null
        if (!pick) throw new Error(eds.length ? `usage: bdcoder ide attach <editor>  (connected: ${eds.map((e) => e.id).join(", ")})` : "No editor is connected to this BDCoder. Open the folder in VS Code with the BDCoder Tether extension.")
        const r = await call("tether.attach", { editorId: pick.id })
        show(r, () => log(`Attached ${pick.name} (${pick.id}): @selection and diff approvals use it.`))
        break
      }
      if (sub && sub !== "list" && sub !== "status") throw new Error("usage: bdcoder ide [list|attach <editor>]")
      const bridges = st.running ? [] : await call("tether.bridges")
      show({ ...st, bridges }, (v) => {
        if (v.running) {
          log(`Tether on 127.0.0.1:${v.port}${v.label ? " · " + v.label : " · no editor connected"}`)
          for (const e of v.editors) log(line(e))
          if (!v.editors.length) log(c.dim("  Install ide/vscode (BDCoder Tether) in VS Code and open this folder; it connects by itself."))
        } else if (v.bridges.length) {
          log("BDCoder bridges on this machine:")
          for (const b of v.bridges) {
            log(`  ${b.app || "BDCoder"} pid ${b.pid} port ${b.port}  ${(b.workspaceFolders || []).join(", ")}`)
            for (const e of b.editors || []) log(`      ${e.id}  ${e.name || e.kind}`)
          }
          log(c.dim("Editors attach inside the BDCoder that owns them: /ide attach <editor> in bdcoder chat."))
        } else log("No BDCoder bridge is running. bdcoder chat and the desktop app start one; VS Code connects to it.")
      })
      break
    }
    case "remote": {
      // Phone remote (core/remote). `bdcoder remote` itself stays open: cli/bdcoder.js.
      // In a chat, or attached to the app: /remote on, off, code, phones, remove.
      const line = (d) => `  ${d.id}  ${d.name.padEnd(24)} ${d.online ? "connected" : d.lastSeen ? "last seen " + new Date(d.lastSeen).toLocaleString() : ""}`
      if (sub === "remove") {
        const list = (await call("remote.status")).devices
        const d = list.find((x) => x.id === rest[0] || x.name.toLowerCase() === rest.join(" ").toLowerCase())
        if (!d) throw new Error("usage: bdcoder remote remove <phone>  (see bdcoder remote phones)")
        show(await call("remote.forget", { id: d.id }), () => log(`${d.name} can no longer connect.`))
        break
      }
      if (sub === "off") { show(await call("remote.off"), () => log("Phone remote is off.")); break }
      if (sub === "on" || sub === "code") {
        if (!(await call("remote.status")).on) await call("remote.on")
        show(await call("remote.code"), (v) => log(require("../core/remote/qr").text(v.link) + `\nScan this in the BDCoder Remote app, or type the code: ${v.code}  (5 minutes, one phone)`))
        break
      }
      if (sub && sub !== "phones" && sub !== "status") throw new Error("usage: bdcoder remote [phones|remove <phone>]   in a chat: /remote [on|off|code|phones|remove <phone>]")
      show(await call("remote.status"), (v) => {
        log(v.on ? `Phone remote is on (${v.addresses[0] || "no network"}:${v.port}).` : "Phone remote is off here.")
        if (v.devices.length) for (const d of v.devices) log(line(d))
        else log("  No phone is paired yet.")
      })
      break
    }
    case "search": {
      // Same web search the agent uses (core/tools/websearch.js) and the same
      // settings as Settings → Browser Use in the app.
      const ws = require("../core/tools/websearch")
      const home = ctx.home
      const statusText = (st) => [
        `Web search: ${st.activeLabel}` + (st.picked !== st.active ? ` (picked ${ws.BACKENDS[st.picked].label}, which has no key yet)` : ""),
        ...st.backends.map((b) => `  ${b.id === st.active ? "*" : " "} ${b.id.padEnd(11)} ${b.label}${b.needsKey ? (b.hasKey ? "  key saved" : "  no key") : "  no key needed"}`),
        "Change it: bdcoder search backend <name>   Add a key: bdcoder search key <name>",
      ].join(String.fromCharCode(10))
      if (sub === "status") { show(ws.status(home), (v) => log(statusText(v))); break }
      if (sub === "backend") {
        if (!rest[0]) { show(ws.status(home), (v) => log(statusText(v))); break }
        ws.setBackend(rest[0], home)
        show(ws.status(home), (v) => log(statusText(v)))
        break
      }
      if (sub === "key") {
        const removing = ["rm", "remove"].includes(rest[0])
        const which = removing ? rest[1] : rest[0]
        const def = ws.BACKENDS[ws.normBackend(which)]
        if (!def || !def.needsKey) throw new Error("usage: bdcoder search key <brave|tavily|serper|exa>  or  bdcoder search key rm <name>")
        if (removing) { ws.setKey(def.id, "", home); show({ removed: true, backend: def.id }, () => log(`${def.label} key removed.`)); break }
        const key = input
          ? await input.read(`${def.label} API key: `, { secret: true, interrupt: true })
          : fileTextInput(4096)
        const clean = String(key || "").trim()
        if (!clean) throw new Error("No key saved: the input was empty or cancelled.")
        ws.setKey(def.id, clean, home)
        if (ws.loadSettings(home).backend === "duckduckgo") ws.setBackend(def.id, home)
        show({ saved: true, backend: def.id }, () => log(`Saved. Web search now uses ${ws.status(home).activeLabel}.`))
        break
      }
      const words = [sub, ...rest].filter((w) => w != null)
      const q = { count: flags.limit }
      const terms = []
      for (let i = 0; i < words.length; i++) {
        const w = String(words[i])
        const m = /^--?(count|n|site|recency)(?:=(.*))?$/.exec(w)
        if (!m) { terms.push(w); continue }
        const value = m[2] !== undefined ? m[2] : words[++i]
        if (value === undefined) throw new Error(`${w} needs a value.`)
        q[m[1] === "n" ? "count" : m[1]] = value
      }
      q.query = terms.join(" ")
      if (!q.query.trim()) throw new Error('usage: bdcoder search "<query>" [--count n] [--site domain] [--recency day|week|month|year]')
      const res = await ws.search(q, { home })
      show(res, (v) => log(ws.format(v)))
      break
    }
    case "mcp": {
      if (!sub || sub === "list") show(await call("mcp.list"), (rows) => {
        log(table(rows.map((r) => [r.name, r.scope, r.type, clip(r.url || publicData((r.command || []).join(" ")), 76)]), ["Name", "Scope", "Type", "Target"]))
        if (!rows.length) log(c.dim("No MCP servers configured."))
        log(c.dim(`Global config: ${path.join(ctx.home, "mcp.json")}\nProject config: ${path.join(dir, ".vibe", "mcp.json")}`))
      })
      else if (sub === "add") {
        const [id, type, ...target] = rest
        const extra = flags.file ? JSON.parse(fileText(flags.file, dir)) : {}
        print(await call("mcp.add", { ...extra, name: id, type: type || extra.type, ...(type === "remote" ? { url: target[0] } : target.length ? { command: target } : {}) }))
      } else if (["remove", "rm"].includes(sub)) {
        if (await confirm(`Remove MCP "${rest[0]}" from the ${flags.global ? "global" : "project"} scope?`)) print(await call("mcp.remove", { name: rest[0] }))
      } else if (sub === "status") print(await call("mcp.status"))
      else if (sub === "resources") print(await vibe.connectors.resources({ connector: rest[0], directory: dir }))
      else if (sub === "templates") print(await vibe.connectors.templates({ connector: rest[0], directory: dir }))
      else if (sub === "read") print(await vibe.connectors.read({ connector: rest[0], uri: rest[1], directory: dir }))
      else if (sub === "auth") {
        const redirectUri = rest[1]
        if (!redirectUri || !input) throw new Error("Use bdcoder mcp auth <name> <registered redirect URL> in a terminal.")
        const started = await vibe.connectors.beginOAuth({ connector: rest[0], redirectUri, directory: dir })
        log(`Open this authorization URL:\n${started.url}`)
        const callback = await input.read("Paste the returned callback URL: ", { secret: true, interrupt: true })
        if (!callback) throw new Error("Authorization cancelled.")
        const url = new URL(callback)
        if (url.searchParams.get("state") !== started.state) throw new Error("OAuth state did not match; no token was exchanged.")
        print(await vibe.connectors.completeOAuth({ state: started.state, code: url.searchParams.get("code") }))
      } else if (sub === "logout") print({ cleared: await vibe.connectors.clearOAuth({ connector: rest[0], directory: dir }) })
      else throw new Error("Usage: bdcoder mcp list|add|remove|status|resources|templates|read|auth|logout")
      break
    }
    case "plugins":
    case "extensions":
      if (!sub || sub === "list") {
        const rows = await call("extensions.list")
        show(name === "plugins" ? rows.filter((r) => r.legacy) : rows, (list) => {
          log(table(list.map((r) => [r.id, r.scope, r.loaded ? r.ok ? "loaded" : "error" : "not loaded", clip(r.error, 65)]), ["ID", "Scope", "Status", "Error"]))
          if (!list.length) log(c.dim("No extensions installed."))
        })
      } else if (sub === "install") {
        if (name === "plugins" && flags.spec) {
          if (await confirm("Fetch this reviewed package using your npm and load its JavaScript with your user account?")) print(await call("plugins.fetch", { spec: flags.spec }))
          break
        }
        const file = flags.file || rest[0]
        const id = flags.file ? rest[0] : rest[1] || path.basename(file || "", ".js")
        if (await confirm("This JavaScript runs with your user account on reload/agent runs. Install the reviewed local file?")) print(await call("extensions.install", { id, content: fileText(file, dir), legacy: name === "plugins" }))
      } else if (["remove", "rm"].includes(sub)) {
        if (await confirm(`Remove extension "${rest[0]}" from the ${flags.global ? "global" : "project"} scope?`)) print(await call("extensions.remove", { id: rest[0], legacy: name === "plugins" }))
      } else if (sub === "reload") print(await call("extensions.reload"))
      else throw new Error(`Usage: bdcoder ${name} list|install <file.js> [id]|reload|remove <id>`)
      break
    case "tools": {
      const data = await call("tools.list")
      show(data, (r) => {
        const rows = [...r.builtin, ...r.extensions, ...r.mcp, ...r.crew]
        log(table(rows.map((t) => [t.name, clip(t.description, 84)]), ["Tool", "Description"]))
        log(c.dim(`\n${rows.length} tool(s). MCP tools appear after connection; installed extensions share the engine's lifecycle.`))
      })
      break
    }
    case "permissions":
    case "locks":
      if (!sub || sub === "list") {
        const data = await call("permissions.list")
        print(name === "locks" ? data.locks : data)
      } else if (sub === "add") print(await call("permissions.add", { tool: rest[0], pattern: rest[1], effect: rest[2] }))
      else if (sub === "clear") {
        requireSession()
        if (await confirm("Clear this session's saved approvals? Hard Locks and agent rules stay unchanged.")) print(await call("permissions.clear"))
      } else if (sub === "reply") print(await call("permission.reply", { id: rest[0], decision: rest[1] }))
      else throw new Error("Usage: bdcoder permissions list|add <tool> <pattern> <effect>|clear|reply <id> <decision>")
      break
    case "forms":
      if (!sub || sub === "list") print(await vibe.forms.list(sid))
      else if (sub === "reply") print(await vibe.forms.reply(rest[0], JSON.parse(fileText(flags.file || rest[1], dir))))
      else if (sub === "cancel") print(await vibe.forms.cancel(rest[0], rest.slice(1).join(" ") || "Cancelled in the terminal"))
      else throw new Error("Usage: bdcoder forms list|reply <id> --file <answers.json>|cancel <id>")
      break
    case "crew":
      if (!sub || sub === "list") print(await call("crew.list"))
      else if (["show", "result", "status"].includes(sub)) print(await call("crew.show", { id: rest[0] }))
      else if (sub === "start") { requireSession(); print(await call("crew.start", { agent: rest[0], task: rest.slice(1).join(" "), background: true, maxSteps: flags.steps })) }
      else if (sub === "stop") print(await call("crew.stop", { id: rest[0] }))
      else if (sub === "changes" || sub === "diff") {
        const r = await call("crew.changes", { id: rest[0] })
        show(r, () => {
          if (r.mode === "shared") return log(r.note || "This helper worked in the shared project folder.")
          log(`${r.files.length} file(s) changed in the helper's own workspace (${r.mode}${r.state && r.state !== "open" ? `, ${r.state}` : ""}):`)
          for (const f of r.files) log(`  ${f.status} ${f.path}`)
          if (r.diff) log("\n" + safeText(r.diff))
          if (r.state === "open") log(c.dim(`Apply: bdcoder crew merge ${rest[0]}   Drop: bdcoder crew discard ${rest[0]}`))
        })
      } else if (sub === "merge") {
        const r = await call("crew.merge", { id: rest[0], files: rest.slice(1) })
        show(r, () => {
          log(`Merged ${r.applied.length} of ${r.total} file(s) into the project.`)
          if (r.conflicts.length) log(c.yellow(`Fix the marked conflicts in: ${r.conflicts.join(", ")}`))
          if (r.kept.length) log(c.yellow(`Kept your version; helper's copy saved next to: ${r.kept.map((k) => k.path).join(", ")}`))
        })
      } else if (sub === "discard") show(await call("crew.discard", { id: rest[0] }), (r) => log(r.state === "discarded" ? "Discarded the helper's workspace. The project was not changed." : `Nothing to discard (${r.state}).`))
      else if (sub === "resume") print(await call("crew.resume", { id: rest[0], text: rest.slice(1).join(" ") }))
      else if (sub === "settings") print(await call("crew.settings", rest[0] === "parallel" ? { maxParallel: Number(rest[1]) } : rest[0] ? { enabled: valueOf(rest[0]) } : {}))
      else throw new Error("Usage: bdcoder crew list|show|start <agent> <task>|stop|resume|changes|merge|discard <id>|settings")
      break
    case "shells": print(await call("shells.list")); break
    case "shell":
      if (!sub || sub === "list") print(await call("shells.list"))
      else if (sub === "output") {
        const result = await call("shells.output", { id: rest[0], max: flags.limit, sinceBytes: flags.since })
        show(result, (r) => { log(`Shell ${r.shell.id}: ${r.shell.status} (exit ${r.shell.exit ?? "?"})`); log(safeText(r.text || "")) })
      } else if (sub === "input") { requireSession(); print(await call("shells.input", { id: rest[0], text: rest.slice(1).join(" ") })) }
      else if (sub === "eof") { requireSession(); print(await call("shells.input", { id: rest[0], eof: true, newline: false })) }
      else if (sub === "background") { requireSession(); print(await call("shells.background", { id: rest[0] })) }
      else if (sub === "stop") { requireSession(); print(await call("shells.stop", { id: rest[0] })) }
      else throw new Error("Usage: bdcoder shell list|output|input|eof|background|stop <shell ID>")
      break
    case "trail": print(await call("trail.list", { sessionId: sub || requireSession(), limit: flags.limit })); break
    case "todos":
      requireSession()
      if (!sub || sub === "list") print(await call("todos.list"))
      else if (sub === "set") print(await call("todos.save", { items: JSON.parse(fileText(flags.file || rest[0], dir)) }))
      else throw new Error("Usage: bdcoder todos list|set --file <array.json>")
      break
    case "registry":
      if (!sub || sub === "list") print(await call("registry.list"))
      else if (sub === "add") print(await call("registry.add", { name: rest[0], url: rest[1] }))
      else if (["remove", "rm"].includes(sub)) print(await call("registry.remove", { id: rest[0] }))
      else throw new Error("Usage: bdcoder registry list|add <name> <URL>|remove <id>")
      break
    case "marketplace":
      if (!sub || sub === "list") show(await call("marketplace.list"), (r) => {
        log(table(r.items.map((i) => [i.kind, i.id, i.source, clip(i.title || i.name || i.description, 70)]), ["Kind", "ID", "Source", "Description"]))
        for (const reg of r.registries) if (reg.error) log(c.yellow(`${reg.name}: ${reg.error}`))
      })
      else if (sub === "install") {
        if (await confirm("Install this catalog item? MCP commands and JS extensions run with your user account.")) print(await call("marketplace.install", { kind: rest[0], id: rest[1], source: rest[2] }))
      } else throw new Error("Usage: bdcoder marketplace list|install <kind> <id> [source]")
      break
    case "browser": {
      const command = sub || "tabs"
      const args = { tabID: rest[0] }
      if (command === "open") args.url = rest[0]
      if (command === "navigate") args.url = rest[1]
      if (command === "click" || command === "fill") args.ref = rest[1]
      if (command === "fill") args.text = rest.slice(2).join(" ")
      if (command === "press") args.key = rest[1]
      if (command === "scroll") args.deltaY = Number(rest[1]) || 600
      if (command === "evaluate") args.script = flags.file ? fileText(flags.file, dir) : rest.slice(1).join(" ")
      if (command === "wait") args.selector = rest[1]
      const result = await call("browser." + command, args)
      if (!result.ok) throw new Error(result.error + " Start the desktop app and use bdcoder attach for browser features.")
      if (command === "screenshot" && flags.output) log(writeNewFile(flags.output, dir, Buffer.from(result.data.data, "base64")))
      else print(result.data || { ok: true })
      break
    }
    case "init": print(await call("project.init")); break
    case "completion": log(completionScript(sub)); break
    case "doctor": {
      const info = await call("info")
      const profiles = await vibe.profiles.list()
      const ready = profiles.filter((p) => !p.disabled && (p.hasKey || p.noAuth))
      const [playbooks, personas, mcpRows, extensions, sessions] = await Promise.all([
        call("skills.list"), call("agents.list"), call("mcp.list"), call("extensions.list"), vibe.session.list({ dir }),
      ])
      const data = { node: process.version, platform: `${process.platform} ${process.arch}`, dir, home: info.home, mode: vibe.mode, browser: info.browser, profiles: { total: profiles.length, ready: ready.length, readyIDs: ready.map((p) => p.id) }, skills: playbooks.length, agents: personas.length, mcpServers: mcpRows.length, plugins: extensions.length, sessions: sessions.length }
      show(data, (r) => {
        log(c.bold("BDCoder CLI doctor"))
        for (const [key, value] of Object.entries({ node: `${r.node} (${r.platform})`, folder: dir, home: r.home, mode: r.mode, browser: r.browser ? "desktop host connected" : "use bdcoder attach for browser control", models: `${r.profiles.ready}/${r.profiles.total} ready`, skills: r.skills, agents: r.agents, mcp: r.mcpServers, extensions: r.plugins, sessions: r.sessions })) log(`  ${key.padEnd(12)} ${value}`)
        if (!ready.length) log(c.yellow("\nNo API keys configured. Run bdcoder models, then bdcoder auth add <profile>."))
      })
      break
    }
    default: return false
  }
  return true
}

function fileTextInput(max) {
  const text = fs.readFileSync(0, "utf8")
  if (Buffer.byteLength(text, "utf8") > max) throw new Error("Input exceeds the secret size limit.")
  return text
}
function completionScript(shell) {
  const words = COMMANDS.join(" ")
  // Both command names: bdcoder and the old vibe.
  if (shell === "bash") return `_bdcoder_complete() { COMPREPLY=( $(compgen -W "${words}" -- "\${COMP_WORDS[COMP_CWORD]}") ); }\ncomplete -F _bdcoder_complete bdcoder vibe`
  if (shell === "zsh") return `#compdef bdcoder vibe\n_arguments '1:command:(${words})' '*:file:_files'`
  if (shell === "fish") return ["bdcoder", "vibe"].flatMap((cmd) => COMMANDS.map((s) => `complete -c ${cmd} -n '__fish_use_subcommand' -a ${s}`)).join("\n")
  if (["powershell", "pwsh"].includes(shell)) return `Register-ArgumentCompleter -Native -CommandName bdcoder, vibe -ScriptBlock {\n  param($wordToComplete, $commandAst, $cursorPosition)\n  '${words}'.Split(' ') | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {\n    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)\n  }\n}`
  throw new Error("Choose completion bash|zsh|fish|powershell.")
}

/**
 * The help page, tidied for reading: commands in one aligned column (accent
 * colour on a colour terminal), section titles bold. Same text as HELP.
 */
function formatHelp(text = HELP, { color = false } = {}) {
  const { c } = require("./theme")
  const paint = (fn, v) => (color && typeof fn === "function" ? fn(v) : v)
  const COL = 34
  const src = String(text).split(/\r?\n/)
  const out = []
  let lastWasCommand = false
  for (const raw of src) {
    const row = /^  (vibe\b.*?)\s{2,}(\S.*)$/.exec(raw)
    if (row) { out.push("  " + paint(c.accent, row[1].padEnd(COL - 2)) + " " + row[2]); lastWasCommand = true; continue }
    if (lastWasCommand && /^\s{6,}\S/.test(raw)) { out.push(" ".repeat(COL + 1) + raw.trim()); continue }
    lastWasCommand = false
    if (/^(Options|Examples)$/.test(raw.trim())) { out.push(paint(c.bold, raw.trim())); continue }
    if (/^bdcoder - BDCoder coding agent CLI/.test(raw)) { out.push(paint(c.bold, raw)); continue }
    out.push(raw)
  }
  return out.join("\n")
}

module.exports = { runCommand, modelChoices, splitCommand, fileText, writeNewFile, valueOf, COMMANDS, HELP, formatHelp, completionScript }
