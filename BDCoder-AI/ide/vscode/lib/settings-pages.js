"use strict"
// BDCoder Settings inside VS Code: the same navigation, page names, order and
// texts as the app's Settings (renderer/index.html), built from the engine's
// page data (agent.page). Pages that only make sense in the desktop app say so
// and offer to open the app. No vscode API here; the webview draws the model.

const NAV = [
  { group: "Basics", pages: [
    { id: "general", icon: "⚙", title: "General" },
    { id: "appearance", icon: "🌗", title: "Appearance" },
    { id: "model-settings", icon: "🧠", title: "Model settings" },
    { id: "browser-use", icon: "🌐", title: "Browser Use" },
    { id: "computer-use", icon: "🖥", title: "Computer Use" },
    { id: "keyboard", icon: "⌨", title: "Keyboard Shortcuts" },
  ] },
  { group: "Agent capabilities", pages: [
    { id: "memory", icon: "🧩", title: "Memory" },
    { id: "subagents", icon: "👥", title: "Subagents" },
    { id: "connectors", icon: "⧉", title: "Connectors" },
    { id: "schedules", icon: "⏰", title: "Schedules" },
    { id: "phone", icon: "📱", title: "Phone" },
    { id: "marketplace", icon: "🛍", title: "Marketplace" },
    { id: "plugins", icon: "🧱", title: "Plugins" },
    { id: "mcp", icon: "⚡", title: "MCP Servers" },
    { id: "skills", icon: "✎", title: "Skills" },
    { id: "commands", icon: ">_", title: "Commands" },
    { id: "hooks", icon: "⚓", title: "Hooks" },
  ] },
  { group: "Data and statistics", pages: [
    { id: "usage", icon: "📈", title: "Usage" },
    { id: "privacy", icon: "🔒", title: "Privacy" },
  ] },
  { group: "About", pages: [
    { id: "app-updates", icon: "⬆", title: "App Updates" },
  ] },
]
const PAGE_IDS = NAV.flatMap((g) => g.pages.map((p) => p.id))
const TITLE = Object.fromEntries(NAV.flatMap((g) => g.pages.map((p) => [p.id, p.title])))

// Rows the webview knows how to draw.
const toggle = (label, desc, setting, value, extra = {}) => ({ kind: "toggle", label, desc, setting, value: !!value, ...extra })
const select = (label, desc, setting, value, options, extra = {}) => ({ kind: "select", label, desc, setting, value: value == null ? "" : String(value), options, ...extra })
const number = (label, desc, setting, value, extra = {}) => ({ kind: "number", label, desc, setting, value: Number(value) || 0, ...extra })
const text = (label, desc, setting, value, extra = {}) => ({ kind: "text", label, desc, setting, value: value == null ? "" : String(value), ...extra })
const note = (textValue, extra = {}) => ({ kind: "note", text: textValue, ...extra })
const button = (label, desc, action, buttonLabel, extra = {}) => ({ kind: "button", label, desc, action, button: buttonLabel, ...extra })
const list = (items, empty, extra = {}) => ({ kind: "list", items, empty, ...extra })
const kbd = (label, desc, keys) => ({ kind: "kbd", label, desc, keys })
const card = (title, desc, rows) => ({ title, desc, rows })
const appOnly = (what) => note(`${what} is set in the BDCoder desktop app. VS Code chats use the same setting.`, { action: "openApp", button: "Open BDCoder" })

const THINK = [{ value: "", label: "Provider default" }, { value: "none", label: "None" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]
const VOICE = [{ value: "auto", label: "Auto" }, { value: "bn", label: "Bangla" }, { value: "en", label: "English" }]
const SEARCH = [{ value: "duckduckgo", label: "DuckDuckGo (no key)" }, { value: "brave", label: "Brave Search" }, { value: "tavily", label: "Tavily" }, { value: "serper", label: "Serper" }, { value: "exa", label: "Exa" }]

/**
 * The model of one page. data = agent.page answer; vs = this VS Code's own
 * settings ({ engineAutoStart, enginePath, sendWith, answerStyle, styles }).
 */
function buildPage(id, data = {}, vs = {}) {
  const s = data.settings || {}
  const head = (subtitle) => ({ id, title: TITLE[id] || id, subtitle })
  switch (id) {
    case "general": return { ...head(""), cards: [
      card("", "", [
        select("Language", "Choose the display language used by the application UI. Additional languages are coming soon; English is used for now.", null, "en", [{ value: "en", label: "English" }], { disabled: true }),
        toggle("Load tools on demand", "When a chat has many tools (MCP servers, connectors, browser, computer use), send only a short list and let the agent load a tool's details when it needs it. Saves context on every message.", "toolIndex.enabled", s["toolIndex.enabled"]),
        number("Tool index threshold", "Number of tools after which the index is used.", "toolIndex.threshold", s["toolIndex.threshold"], { min: 1 }),
      ]),
      card("Trusted project tools", "Workspaces you approved for project extensions, plugins and MCP servers. Revoke access at any time; the next prompt asks again.", [
        list((data.trusted || []).map((t) => ({ title: typeof t === "string" ? t : t.directory || t.dir || "", actions: [{ label: "Revoke", action: "trustRevoke", args: { directory: typeof t === "string" ? t : t.directory || t.dir } }] })), "No trusted projects yet."),
      ]),
      card("VS Code", "How this extension reaches BDCoder.", [
        toggle("Start BDCoder's engine when needed", "When the BDCoder app or bdcoder chat is not running for this folder, start BDCoder's engine in the background for the chat panel.", "vscode:engine.autoStart", vs.engineAutoStart !== false),
        text("BDCoder location", "The app's install folder, a bdcoder.js file or a bdcoder command. Empty = find it by itself.", "vscode:engine.path", vs.enginePath || "", { placeholder: "Find it by itself" }),
      ]),
      card("Notifications and terminal", "", [appOnly("Background notifications, the notification sound, the terminal shell and the interface mode")]),
    ] }
    case "appearance": return { ...head("Interface Setting"), cards: [
      card("App theme", "", [note("In VS Code, BDCoder follows your VS Code colour theme (light, dark and high contrast).", { action: "vscodeTheme", button: "Choose a VS Code theme" })]),
      card("Chat timeline", "Group related activity and choose whether details start collapsed. Your choices are saved on this device.", [
        toggle("Show thinking", "Show the model's thinking text in the chat.", "view.thinking", s["view.thinking"]),
        toggle("Show tool details", "Open tool steps with their output by default.", "view.verbose", s["view.verbose"]),
        select("Show files the agent writes", "When the agent creates or edits a file, an editor slides open on the right and shows the text being written, changed lines lit. Your typing focus stays where it is.", "vscode:chat.showAgentFiles", vs.showAgentFiles || "edits", [{ value: "edits", label: "Creates and edits" }, { value: "readsAndEdits", label: "Also files it reads" }, { value: "off", label: "Off" }]),
        select("When the agent is done with the file", "", "vscode:chat.agentFilesAfter", vs.agentFilesAfter || "close", [{ value: "close", label: "Close it by itself" }, { value: "keep", label: "Keep it open" }]),
        select("Answer style for new chats", "Default, concise, detailed, review or one of your own styles.", "vscode:appearance.answerStyle", vs.answerStyle || "default", (vs.styles && vs.styles.length ? vs.styles : [{ id: "default", name: "Default" }]).map((x) => ({ value: x.id, label: x.name || x.id }))),
      ]),
    ] }
    case "model-settings": {
      const providers = (data.profiles || []).map((p) => ({
        title: p.name, sub: [p.model, p.format, p.disabled ? "disabled" : ""].filter(Boolean).join(" · "),
        badge: p.noAuth ? "no key needed" : p.hasKey ? "key saved" : "no key",
        actions: p.noAuth ? [] : [{ label: p.hasKey ? "Change key" : "Add key", action: "providerKey", args: { id: p.id, name: p.name }, secret: true }],
      }))
      const models = [{ value: "", label: "BDCoder's selected model" }]
      for (const p of data.profiles || []) if (!p.disabled) for (const m of [...new Set([p.model, ...(p.models || [])].filter(Boolean))]) models.push({ value: `${p.id}/${m}`, label: `${p.name} · ${m}` })
      if (s["model.default"] && !models.some((m) => m.value === s["model.default"])) models.push({ value: s["model.default"], label: s["model.default"] })
      const summary = [{ value: "", label: "The chat's own model" }, ...models.slice(1)]
      if (s["compaction.model"] && !summary.some((m) => m.value === s["compaction.model"])) summary.push({ value: s["compaction.model"], label: s["compaction.model"] })
      return { ...head("Manage custom model providers. Once configured, they can be selected during chat."), cards: [
        card("", "", [
          select("Default model", "The model new chats start with (the CLI uses the same default).", "model.default", s["model.default"] || "", models),
          select("Thinking level", "How hard the model thinks before answering.", "model.thinking", s["model.thinking"] || "", THINK),
        ]),
        card("Providers", "API keys are stored separately in the local auth file, encrypted. They are never shown again and never written into VS Code settings.", [
          list(providers, "No providers yet. Add a provider to see its models here."),
          note("Add or edit a provider (base URL, API format, models) in the BDCoder app.", { action: "openApp", button: "Add provider" }),
        ]),
        card("Fallback model", "Add models from any provider. On a rate limit, server error or timeout the next model in this list answers automatically (last wraps to #1).", [
          list((data.groups || []).map((g) => ({ title: g.name, sub: g.models.length ? g.models.map((m, i) => `${i + 1}. ${m}`).join("  ") : "No models yet" })), "No fallback models yet."),
        ]),
        card("Context and summaries", "When the conversation fills the model's context window, older messages are summarized.", [
          toggle("Automatic compaction", "Summarize old history when the context window fills up.", "compaction.auto", s["compaction.auto"]),
          toggle("Prepare compaction early", "Prepare the next summary before the limit is reached.", "compaction.background", s["compaction.background"]),
          number("History kept after compaction (tokens)", "0 = automatic.", "compaction.keep.tokens", s["compaction.keep.tokens"], { min: 0 }),
          number("Reply reserve (tokens)", "Tokens kept free for the reply. 0 = automatic.", "compaction.buffer", s["compaction.buffer"], { min: 0 }),
          number("Compact at (% of the window)", "Share of the model's context window (20-95) at which older messages are summarized for the model. Less = fewer tokens per step. Your chat itself stays complete. 0 = automatic.", "compaction.percent", s["compaction.percent"], { min: 0, max: 95 }),
          number("Shorten long chats at (tokens)", "Past this size the model gets a summary of the older part plus the newest steps, even when it could take more. Your chat itself stays complete. Less = faster and fewer free limits used. 0 = only near the model's own limit.", "compaction.softLimit", s["compaction.softLimit"], { min: 0 }),
          number("Compactions per chat", "0 = no limit.", "compaction.maxRuns", s["compaction.maxRuns"], { min: 0 }),
          select("Summary model", "Provider that writes the summary.", "compaction.model", s["compaction.model"] || "", summary),
        ]),
      ] }
    }
    case "browser-use": {
      const ws = data.websearch || {}
      const backends = ws.backends || []
      const picked = s["websearch.backend"] || ws.picked || "duckduckgo"
      const cur = backends.find((b) => b.id === picked)
      return { ...head("What the agent can do on the web. Everything here is built in and works right away, nothing to install."), cards: [
        card("Built-in browser", "The browser in the side panel. The agent opens pages and tabs, clicks, fills forms, scrolls, reads the page and takes screenshots. You see every step and can take over at any time.", [note("The browser lives in the BDCoder app; chats started in VS Code use it when the app is running.", { badge: "always on" })]),
        card("Fetch a page", "Built-in. The agent downloads a URL and reads it as text — no browser needed.", [note("", { badge: "always on" })]),
        card("Search the web", "Built-in. The agent searches the web and gets a short list of results (title, link, snippet). DuckDuckGo works without a key; add a key to use Brave Search, Tavily, Serper or Exa.", [
          select("Search service", ws.note || (ws.activeLabel ? `Searching with ${ws.activeLabel}.` : ""), "websearch.backend", picked, SEARCH),
          ...(cur && cur.needsKey ? [{ kind: "secret", label: "API key", desc: cur.hasKey ? "A key is saved. Paste a new one to replace it." : "Saved encrypted in BDCoder's key store, never in VS Code settings.", action: "websearchKey", args: { backend: picked }, placeholder: cur.hasKey ? "•••••••• (saved)" : "Paste the API key", button: "Save", remove: cur.hasKey ? "Remove key" : "" }] : []),
        ]),
        card("Browser control (Playwright)", "Real browser control: open pages, click buttons, fill forms, read the DOM and take screenshots. The first start downloads the Playwright browser (~150 MB).", [appOnly("Installing browser control")]),
      ] }
    }
    case "computer-use": {
      const win = (data.platform || process.platform) === "win32"
      return { ...head(""), badge: "Windows only", cards: [
        card("Computer Use", "Let the agent see your screen and use the mouse and keyboard to do tasks for you — for example, open and test an app it built. Press Ctrl+Alt+Esc anytime to stop it.", [
          win ? toggle("Computer Use", "Every risky action still asks you first.", "computer.enabled", s["computer.enabled"]) : note("Computer Use works on Windows only."),
        ]),
      ] }
    }
    case "keyboard": return { ...head("Every shortcut BDCoder understands, grouped by where you use it."), cards: [
      card("", "", [
        toggle("Vim keys in the message box", "Esc for normal mode (h j k l, w b e, dd, cw, yy, p, u…), i to type again. Enter still sends. Also /vim in the message box and in the CLI.", "composer.vim", s["composer.vim"]),
        select("Voice input language", "The 🎤 button records your voice and puts the text in the box for you to check. It never sends by itself.", "voice.language", s["voice.language"] || "auto", VOICE),
        select("Send with", "Which key sends a message in the VS Code chat panel.", "vscode:keyboard.sendWith", vs.sendWith || "enter", [{ value: "enter", label: "Enter (Shift+Enter = new line)" }, { value: "ctrlEnter", label: "Ctrl+Enter (Enter = new line)" }]),
      ]),
      card("Chat", "", [
        kbd("Send the message", "While the agent works, it waits in the queue and goes next.", vs.sendWith === "ctrlEnter" ? "Ctrl + Enter" : "Enter"),
        kbd("New line", "", vs.sendWith === "ctrlEnter" ? "Enter" : "Shift + Enter"),
        kbd("Add files", "Type it in the message box.", "@"),
        kbd("Run a recipe", "Type it in the message box.", "/"),
      ]),
      card("VS Code", "Change these in VS Code's Keyboard Shortcuts.", [
        kbd("Open the BDCoder chat", "", "Ctrl + Alt + B"),
        kbd("Ask about the selection", "", "Ctrl + Alt + L"),
        button("", "", "vscodeKeybindings", "Open VS Code Keyboard Shortcuts"),
      ]),
      card("Your shortcuts", "Saved in ~/.bdcoder/keybindings.json (the CLI reads the same file).", [
        list(((data.keybindings && data.keybindings.actions) || []).map((k) => ({ title: k.label || k.id, sub: k.custom ? "your shortcut" : "", badge: k.chord || "not set" })), "Default shortcuts."),
        note("Change them in the BDCoder app or with /keys in the CLI; the app and the CLI read this file.")
      ]),
    ] }
    case "memory": {
      const entries = (data.memory && data.memory.entries) || []
      return { ...head("Facts the agent keeps for itself — preferences, decisions and corrections it remembered. The agent writes these on its own, and you can edit or remove them here."), cards: [
        card("Memory file", "", [button(data.memory && data.memory.file || "", "", "openFile", "Open file", { args: { file: data.memory && data.memory.file } })]),
        card("Add a memory", "One short fact per line — e.g. “prefers concise answers”, “always run npm test before commit”.", [{ kind: "add", placeholder: "prefers concise answers", action: "memoryAdd", field: "text", button: "Add" }]),
        card("Saved memories", "", [list(entries.map((e) => ({ title: e.text, sub: e.date || "", actions: [{ label: "Remove", action: "memoryRemove", args: { id: e.id } }] })), "No memories yet.")]),
        card("Persistent memory", "", [appOnly("Turning persistent memory on or off")]),
      ] }
    }
    case "subagents": return { ...head("The agents the main agent can call for a job. Switch one off and BDCoder removes it — the main agent then cannot use it."), cards: [
      card("Subagents", "Let the main agent spawn background subagents for focused work (research, read/write, run commands, MCP/plugins). Turn off to disable subagent spawning entirely.", [
        toggle("Enabled", "When on, the agent may spawn subagents on its own for long background tasks.", "crew.enabled", s["crew.enabled"]),
        number("Subagents at once", "How many helpers may run in parallel (1-16).", "crew.maxParallel", s["crew.maxParallel"], { min: 1, max: 16 }),
      ]),
      card("Agents", "", [list((data.agents || []).map((a) => ({ title: a.name || a.id, sub: a.description || "", badge: a.mode || "" })), "No agents.")]),
    ] }
    case "connectors": return { ...head("Sign in to the services you use. The agent can then read and work with them for you. Reading is automatic; changes follow your permission mode, and anything hard to undo always asks you first."), cards: [
      ...(data.connectors || []).map((c) => card(c.id === "github" ? "GitHub" : "Facebook", c.id === "github" ? "Repositories, issues, pull requests and code" : "Pages, posts, Messenger, Business and ads", [
        note(c.connected ? `Connected${c.login || c.name ? " as " + (c.login || c.name) : ""}` : "Not connected", { badge: c.connected ? "Connected" : "" }),
      ])),
      card("", "", [appOnly("Signing in to GitHub or Facebook")]),
    ] }
    case "phone": {
      const st = data.phone || { on: false, devices: [], addresses: [] }, code = data.pairing
      return { ...head("Give work to this computer from your phone: open your projects and chats, type or speak, and watch the work live. Both must be on the same Wi-Fi."), cards: [
        card("", "", [
          button("Phone remote", st.on ? `On at ${st.addresses[0] || "this computer"}:${st.port}. Phones you added can connect while BDCoder is open.` : "Off. No phone can connect.", st.on ? "phoneOff" : "phoneOn", st.on ? "Turn off" : "Turn on"),
          ...(st.on ? [button("Add a phone", "Open the BDCoder Remote app on the phone and scan the code. No account is needed. Get the app for Android at bdcoderai.onrender.com, under Products.", "phoneCode", code ? "New code" : "Show code")] : []),
          ...(st.on && code ? [{ kind: "qr", src: "data:image/svg+xml;base64," + Buffer.from(code.svg).toString("base64"), code: code.code, text: `Or type this code on the phone. Address: ${st.addresses[0] || ""}:${st.port}. It works once, for 5 minutes.` }] : []),
        ]),
        card("Your phones", "", [
          list(st.devices.map((d) => ({ title: d.name, sub: d.online ? "Connected now" : "Added " + new Date(d.addedAt).toLocaleDateString(), actions: [{ label: "Remove", action: "phoneForget", args: { id: d.id }, remove: true }] })), "No phone yet."),
        ]),
      ] }
    }
    case "schedules": return { ...head("Let the agent do a task by itself at a set time. Each run opens a new chat in the project you pick. A run missed while BDCoder was closed runs once when it opens again."), cards: [
      card("", "", [
        list((data.schedules || []).map((x) => ({ title: x.name || x.id, sub: [x.when || x.summary || x.schedule || "", x.dir || ""].filter(Boolean).join(" · "), toggle: { action: "scheduleEnable", args: { id: x.id }, value: x.enabled !== false } })), "No schedules yet. Press + New schedule to add one."),
        note("", { action: "openApp", button: "+ New schedule" }),
      ]),
    ] }
    case "marketplace": return { ...head("Free MCP servers, plugins and skills. Install once — BDCoder picks them up automatically."), cards: [card("", "", [appOnly("Browsing and installing from the Marketplace")])] }
    case "plugins": return { ...head("Plugins add new tools the agent can use. Install a built-in one or add a reviewed package."), cards: [
      card("Installed plugins", "", [list((data.extensions || []).filter((e) => e.kind !== "hook").map((e) => ({ title: e.name || e.id, sub: e.description || e.file || "", badge: e.loaded ? "loaded" : e.scope || "" })), "No plugins installed."), button("", "", "extensionsReload", "⟳ Refresh")]),
      card("Add plugin", "npm package or Git specifier, e.g. vibe-plugin-foo. Install a reviewed package or public GitHub repository.", [appOnly("Adding a plugin package")]),
    ] }
    case "mcp": return { ...head("MCP servers connect the agent to more tools and data. Add a built-in server in one click, or your own."), cards: [
      card("Configured servers", "", [list((data.servers || []).map((x) => ({ title: x.name, sub: x.type === "remote" ? x.url || "" : [x.command].flat().filter(Boolean).join(" "), badge: x.scope || "", actions: [{ label: "Remove", action: "mcpRemove", args: { name: x.name, global: x.scope === "global" } }] })), "No servers yet."), button(data.file || "", "", "openFile", "Open mcp.json", { args: { file: data.file } })]),
      card("Add server", "Local servers run a command; remote servers connect over HTTP. “Global” writes to the global config instead of this project.", [{ kind: "form", action: "mcpAdd", button: "Add server", fields: [
        { key: "name", label: "Name", placeholder: "my-server" },
        { key: "type", label: "Type", options: [{ value: "local", label: "Local (command)" }, { value: "remote", label: "Remote (URL)" }] },
        { key: "command", label: "Command", placeholder: "npx -y @scope/server", showIf: { type: "local" } },
        { key: "url", label: "URL", placeholder: "https://example.com/mcp", showIf: { type: "remote" } },
        { key: "global", label: "Global", checkbox: true },
      ] }]),
    ] }
    case "skills": return { ...head("Skills are step-by-step instructions the agent follows for a kind of task. Install a built-in one, import from GitHub, or write your own."), cards: [
      card("Installed skills", "", [list((data.skills || []).map((x) => ({ title: x.name || x.id, sub: x.description || "", badge: x.scope || "" })), "No skills installed.")]),
      card("Import skills from GitHub", "Import public Agent Skills from a repository, a skills folder, or a direct SKILL.md URL. Imported files are read as instructions only and are not executed automatically.", [{ kind: "form", action: "skillsImport", button: "Import", fields: [
        { key: "source", label: "Source", placeholder: "owner/repo or https://github.com/…" },
        { key: "global", label: "Global", checkbox: true },
      ] }, note("Only public GitHub repositories are supported. Review skill instructions before use.")]),
    ] }
    case "commands": return { ...head("Your own slash commands. Type / in the message box and pick one: BDCoder runs the prompt saved in it."), cards: [
      card("Installed commands", "", [list((data.recipes || []).map((r) => ({ title: "/" + r.id, sub: r.description || "", badge: r.scope || "" })), "No commands yet."), button(data.folder || "", "", "openFolder", "Open folder", { args: { file: data.folder } })]),
      card("How to add one", "", [note("1. Create a .md file in the commands folder (for every project) or in .vibe/recipes/ of a project (only there). The file name is the command: review.md → /review.\n2. Write the prompt inside. $ARGUMENTS is replaced by what you type after the command.\n3. Optional first lines: description:, agent: and model: between two --- lines.")]),
    ] }
    case "hooks": return { ...head("Small extensions that run your own code at fixed moments of the agent's work, for example to log every action or to check a command before it runs."), cards: [
      card("Installed extensions", "", [list((data.extensions || []).map((e) => ({ title: e.name || e.id, sub: e.file || e.description || "", badge: e.loaded ? "loaded" : "" })), "No extensions yet."), button(data.folder || "", "", "openFolder", "Open folder", { args: { file: data.folder } })]),
      card("The moments you can hook into", "", [note("onLoad — The extension was loaded.\nbeforeAction — Right before one of the extension's tools runs.\nafterAction — After the tool finished, with its result or error.\nonEvent — Every agent event (a step, a tool call, a message).\nonUnload — The extension was changed or removed.")]),
      card("How to add one", "", [note("1. Put a .js file in the extensions folder (every project) or in .vibe/extensions/ of a trusted project.\n2. Export { tools, hooks }. A hook that fails never stops the agent.")]),
    ] }
    case "usage": {
      const u = data.usage || { sessions: [] }
      const tokens = (u.input || 0) + (u.output || 0)
      const cost = u.cost ? "$" + Number(u.cost).toFixed(4) + (u.unknownCost ? " +" : "") : u.unknownCost ? "unknown" : "$0"
      return { ...head("The context ring next to the composer shows the tokens used in this session."), cards: [
        card("Total Usage (All Sessions)", "", [{ kind: "stats", items: [{ label: "Total Tokens", value: tokens.toLocaleString("en-US") }, { label: "Estimated Cost", value: cost }, { label: "Sessions", value: String((u.sessions || []).length) }] }]),
        card("Session History", "Token counts include input, output, and reasoning tokens. Cost is an estimate based on typical provider pricing.", [
          list((u.sessions || []).slice().sort((a, b) => ((b.input || 0) + (b.output || 0)) - ((a.input || 0) + (a.output || 0))).slice(0, 50).map((x) => ({ title: x.title || x.id || "", sub: `${((x.input || 0) + (x.output || 0)).toLocaleString("en-US")} tokens`, badge: x.cost ? "$" + Number(x.cost).toFixed(4) : "" })), "No sessions yet."),
        ]),
      ] }
    }
    case "privacy": return { ...head(""), cards: [card("Data sharing", "", [note("Nothing is sent anywhere by BDCoder AI. The agent talks to the model provider you picked (the built-in BDCoder AI account or your own provider), and the errors of this app only go to the local log file. The VS Code extension adds nothing to this: it talks only to BDCoder on this computer.")])] }
    case "app-updates": return { ...head("Keep BDCoder AI current with stable desktop releases. Your data (API keys, sessions, providers, MCP, skills, plugins) is never touched by an update."), cards: [
      card("Stable channel", "", [note(`BDCoder engine in use: v${data.version || "?"}${vs.extensionVersion ? ` · VS Code extension v${vs.extensionVersion}` : ""}`), appOnly("Checking for and installing app updates")]),
      card("", "", [note("VS Code updates this extension by itself.")]),
    ] }
  }
  throw new Error(`Unknown settings page "${id}".`)
}

module.exports = { NAV, PAGE_IDS, TITLE, buildPage }
