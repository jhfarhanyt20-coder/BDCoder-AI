/* ---------- the theme (dark / amoled / light / system and the pro themes; Obsidian removed) ---------- */
const THEME_KEY = "vibecoder.theme"
const FONT_KEY = "vibecoder.fontScale"
const CHAT_FONT_KEY = "vibecoder.chatFontScale"
const THEMES = ["dark", "amoled", "light", "system", "ember", "midnight", "slate", "forest", "royal", "paper", "carbon", "mist", "jet"]
// light themes: the native title bar and window frame go light with them
const LIGHT_THEMES = new Set(["light", "paper", "mist"])
// a first start (no saved choice) uses AMOLED, pure black
const DEFAULT_THEME = "amoled"

function currentTheme() {
  try {
    let t = localStorage.getItem(THEME_KEY)
    // Obsidian was removed: a saved Obsidian becomes Carbon (closest neutral dark)
    if (t === "obsidian") { t = "carbon"; localStorage.setItem(THEME_KEY, t) }
    return THEMES.includes(t) ? t : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

function systemTheme() {
  try {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"
  } catch {
    return "dark"
  }
}

function resolvedTheme(name) {
  const t = THEMES.includes(name) ? name : DEFAULT_THEME
  return t === "system" ? systemTheme() : t
}

function syncWindowTheme() {
  try {
    if (!window.vibe || typeof vibe.windowTheme !== "function") return
    const resolved = document.documentElement.dataset.theme || "dark"
    const css = getComputedStyle(document.documentElement)
    const pick = (name, fallback) => {
      const value = css.getPropertyValue(name).trim()
      return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
    }
    // The native Windows title bar and 1px window border use the same surface
    // colours as the app, regardless of the Windows accent/theme setting.
    vibe.windowTheme({
      caption: pick("--bg-main", LIGHT_THEMES.has(resolved) ? "#ffffff" : "#0b0d12"),
      text: pick("--text", LIGHT_THEMES.has(resolved) ? "#1d2026" : "#d7dbe2"),
      border: pick("--border", LIGHT_THEMES.has(resolved) ? "#d9dde3" : "#26292f"),
      dark: !LIGHT_THEMES.has(resolved),
    })
  } catch {}
}

function applyTheme(name, save = true) {
  const theme = THEMES.includes(name) ? name : "dark"
  document.documentElement.dataset.theme = resolvedTheme(theme)
  if (save) {
    try { localStorage.setItem(THEME_KEY, theme) } catch {}
  }
  const sel = $("theme-select")
  if (sel) sel.value = theme
  syncWindowTheme()
}

/* the interface text size (only the text, not the icons) */
function normalizedFontPx(value) {
  const raw = Number(value)
  if (!Number.isFinite(raw) || raw <= 0) return 14
  // Releases before this control stored a ratio (for example 1.0714 for
  // 15px). New values are stored as the actual number shown beside the slider.
  const px = raw < 4 ? raw * 14 : raw
  return Math.min(18, Math.max(12, Math.round(px)))
}

function applyFontScale(px, save = true) {
  const n = normalizedFontPx(px)
  document.documentElement.style.setProperty("--fs-scale", String(n / 14))
  const range = $("font-size-range")
  if (range) {
    if (range.value !== String(n)) range.value = String(n)
    const min = Number(range.min) || 12
    const max = Number(range.max) || 18
    const pct = max > min ? ((n - min) / (max - min)) * 100 : 0
    range.style.setProperty("--range-pct", `${pct}%`)
  }
  const label = $("font-size-value")
  if (label) label.textContent = `${n} px`
  if (save) {
    try { localStorage.setItem(FONT_KEY, String(n)) } catch {}
  }
}

/* Chat text has its own scale so messages can grow without changing the
   sidebar, settings, or other app chrome. */
function normalizedChatFontPx(value) {
  const raw = Number(value)
  if (!Number.isFinite(raw) || raw <= 0) return 14
  const px = raw < 4 ? raw * 14 : raw
  return Math.min(22, Math.max(11, Math.round(px)))
}

function applyChatFontScale(px, save = true) {
  const n = normalizedChatFontPx(px)
  document.documentElement.style.setProperty("--chat-fs-scale", String(n / 14))
  const range = $("chat-font-size-range")
  if (range) {
    if (range.value !== String(n)) range.value = String(n)
    const min = Number(range.min) || 11
    const max = Number(range.max) || 22
    const pct = max > min ? ((n - min) / (max - min)) * 100 : 0
    range.style.setProperty("--range-pct", `${pct}%`)
  }
  const label = $("chat-font-size-value")
  if (label) label.textContent = `${n} px`
  if (save) {
    try { localStorage.setItem(CHAT_FONT_KEY, String(n)) } catch {}
  }
}

$("theme-select")?.addEventListener("change", (e) => { applyTheme(e.target.value); paintThemeGrid() })

/* ---------- theme cards: point at one to see the app in it, click to keep it ---------- */
// Each card shows that theme's own colours, read once by switching the page's
// theme inside one task (no paint happens in between, so nothing flickers).
let themeSwatches = null
function readThemeSwatches() {
  const root = document.documentElement
  const keep = root.dataset.theme
  const out = {}
  for (const t of THEMES) {
    root.dataset.theme = resolvedTheme(t)
    const css = getComputedStyle(root)
    const v = (n) => css.getPropertyValue(n).trim()
    out[t] = { bg: v("--bg-main") || v("--bg"), side: v("--bg") || v("--bg-main"), panel: v("--panel"), border: v("--border"), text: v("--text"), muted: v("--muted"), accent: v("--accent") }
  }
  root.dataset.theme = keep
  return out
}
let themePreviewing = false
function previewTheme(t) {
  themePreviewing = true
  document.documentElement.dataset.theme = resolvedTheme(t)
}
function endThemePreview() {
  if (!themePreviewing) return
  themePreviewing = false
  document.documentElement.dataset.theme = resolvedTheme(currentTheme())
  syncWindowTheme()
}
/* The theme list: a dropdown like before, but moving the mouse down the open
   list shows the whole app in each theme live; a click keeps it; leaving the
   list, Escape or a click outside puts the kept theme back. (A native <select>
   list tells the page nothing while the mouse moves over it, so this is ours.) */
function closeThemeList(revert = true) {
  const list = $("theme-pick-list")
  if (list) list.hidden = true
  $("theme-pick-btn")?.setAttribute("aria-expanded", "false")
  if (revert) endThemePreview()
}
function paintThemeGrid() {
  const host = $("theme-pick")
  const sel = $("theme-select")
  if (!host || !sel) return
  if (!themeSwatches) themeSwatches = readThemeSwatches()
  const now = currentTheme()
  const labelOf = (opt) => opt.textContent.replace(/^[^A-Za-z]+/, "").trim()
  const swatch = (t) => {
    const sw = themeSwatches[t] || {}
    const e = document.createElement("span")
    e.className = "tpk-swatch" + (t === "system" ? " split" : "")
    e.style.setProperty("--bg", sw.bg || "#000")
    e.style.setProperty("--panel", sw.panel || "#222")
    e.style.setProperty("--accent", sw.accent || "#888")
    return e
  }
  const wasOpen = $("theme-pick-list") && !$("theme-pick-list").hidden
  host.textContent = ""
  const btn = document.createElement("button")
  btn.type = "button"
  btn.id = "theme-pick-btn"
  btn.className = "tpk-btn"
  btn.setAttribute("aria-haspopup", "listbox")
  btn.setAttribute("aria-expanded", "false")
  const cur = [...sel.options].find((o) => o.value === now) || sel.options[0]
  const name = document.createElement("span")
  name.className = "tpk-name"
  name.textContent = labelOf(cur)
  const chev = document.createElement("span")
  chev.className = "tpk-chev"
  chev.textContent = "▾"
  btn.append(swatch(now), name, chev)
  const list = document.createElement("ul")
  list.id = "theme-pick-list"
  list.className = "tpk-list"
  list.setAttribute("role", "listbox")
  list.hidden = !wasOpen
  for (const opt of sel.options) {
    const t = opt.value
    const li = document.createElement("li")
    li.className = "tpk-item" + (t === now ? " on" : "")
    li.dataset.theme = t
    li.setAttribute("role", "option")
    li.setAttribute("aria-selected", t === now ? "true" : "false")
    li.tabIndex = -1
    const n = document.createElement("span")
    n.className = "tpk-label"
    n.textContent = labelOf(opt)
    const tick = document.createElement("span")
    tick.className = "tpk-tick"
    tick.textContent = t === now ? "✓" : ""
    li.append(swatch(t), n, tick)
    li.addEventListener("mouseenter", () => previewTheme(t))
    li.addEventListener("focus", () => previewTheme(t))
    li.addEventListener("click", (e) => { e.stopPropagation(); themePreviewing = false; closeThemeList(false); applyTheme(t); paintThemeGrid() })
    li.addEventListener("keydown", (e) => {
      const items = [...list.querySelectorAll(".tpk-item")]
      const i = items.indexOf(li)
      if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0]).focus() }
      else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus() }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); li.click() }
      else if (e.key === "Escape") { e.preventDefault(); closeThemeList(); btn.focus() }
    })
    list.appendChild(li)
  }
  // leaving the list (without a click) shows the kept theme again; the list stays open
  list.addEventListener("mouseleave", endThemePreview)
  btn.addEventListener("click", (e) => {
    e.stopPropagation()
    const open = list.hidden
    list.hidden = !open
    btn.setAttribute("aria-expanded", open ? "true" : "false")
    if (open) (list.querySelector(".tpk-item.on") || list.firstChild)?.scrollIntoView({ block: "nearest" })
    else endThemePreview()
  })
  btn.addEventListener("keydown", (e) => { if (e.key === "ArrowDown" && list.hidden) { e.preventDefault(); btn.click(); (list.querySelector(".tpk-item.on") || list.firstChild)?.focus() } })
  host.append(btn, list)
}
document.addEventListener("click", (e) => { if (!e.target.closest || !e.target.closest("#theme-pick")) closeThemeList() })
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("theme-pick-list") && !$("theme-pick-list").hidden) closeThemeList() })
// the Settings page opens: draw the list (colours read once)
document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest('[data-page="appearance"], .settings-nav')) setTimeout(paintThemeGrid, 0) })
setTimeout(paintThemeGrid, 0)
$("font-size-range")?.addEventListener("input", (e) => applyFontScale(e.target.value))
$("chat-font-size-range")?.addEventListener("input", (e) => applyChatFontScale(e.target.value))
// the theme has to be set before the first paint -> renderer/theme.js does that
applyTheme(currentTheme(), false)
try {
  const storedChatFont = localStorage.getItem(CHAT_FONT_KEY)
  applyChatFontScale(storedChatFont || 14, false)
} catch {
  applyChatFontScale(14, false)
}

/* custom window controls (the window is frameless so the title strip can use
   the app theme instead of the Windows accent colour) */
function updateMaximizeButton(maximized) {
  const button = $("win-max")
  if (!button) return
  button.innerHTML = maximized
    ? '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5V0.5h7v7h-2"/></svg>'
    : '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="0.5" y="0.5" width="9" height="9"/></svg>'
  button.title = maximized ? "Restore" : "Maximize"
  button.setAttribute("aria-label", button.title)
}
// The button shows how the window really is: at the start, and after every change
// from outside (dragging it, Windows keys, Computer Use). It used to say
// "Maximize" on a window that was already full, so the click made it smaller.
function syncMaximizeButton() {
  try { void vibe.windowMaximize?.({ ask: true })?.then?.((r) => { if (typeof r?.data?.maximized === "boolean") updateMaximizeButton(r.data.maximized) }, () => {}) } catch {}
}
syncMaximizeButton()
{
  let wait = null
  window.addEventListener("resize", () => { clearTimeout(wait); wait = setTimeout(syncMaximizeButton, 150) })
}
$("win-min")?.addEventListener("click", () => { try { void vibe.windowMinimize?.() } catch {} })
$("win-max")?.addEventListener("click", async () => {
  try {
    const result = await vibe.windowMaximize?.()
    updateMaximizeButton(!!result?.data?.maximized)
  } catch {}
})
$("win-close")?.addEventListener("click", () => { try { void vibe.windowClose?.() } catch {} })
$("window-drag")?.addEventListener("dblclick", async (event) => {
  if (event.target.closest(".win-btn")) return
  try {
    const result = await vibe.windowMaximize?.()
    updateMaximizeButton(!!result?.data?.maximized)
  } catch {}
})
try {
  const stored = localStorage.getItem(FONT_KEY)
  applyFontScale(stored || 14, false)
} catch {
  applyFontScale(14, false)
}
// follow the system theme while it is selected
try {
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (currentTheme() === "system") applyTheme("system", false)
  })
} catch {}

/* ---------- agent activity (tools, reasoning, shell) ---------- */const toolArgs = new Map()
const toolNames = new Map() // tool call id -> name (session.tool.called omits it)

/* ---------- agent events in the chat ----------
   Every step the agent takes is a row in the chat timeline, each labelled with
   its name (Read / Search / Edit / Shell / Thinking ...). There is no separate
   status line in the composer - the chat IS the event log. */

/** Friendly one-word label per tool — shown on every row in the chat. */
const TOOL_ROW_LABEL = {
  read: "Read", write: "Write", edit: "Edit", patch: "Patch",
  grep: "Search", glob: "Find", list: "List", ls: "List",
  bash: "Shell", shell: "Shell", terminal: "Shell", exec: "Shell", command: "Shell",
  webfetch: "Fetch", websearch: "Web search", question: "Ask",
  task: "Subagent", subagent: "Subagent", skill: "Skill", todowrite: "Plan",
  // Internal names (camelCase, dots, underscores) read as plain words.
  subagentStatus: "Subagent status", subagentResult: "Subagent result", subagentStop: "Stop subagent",
  shellList: "Shells", shellOutput: "Shell output", shellInput: "Shell input", shellStop: "Stop shell",
  crewChanges: "Review changes", crewMerge: "Merge changes", crewDiscard: "Discard changes",
  apply_patch: "Patch", multiedit: "Edit", diagnostics: "Diagnostics", playbook: "Playbook", memory: "Memory",
  video_generate: "Video", audio_speech: "Speech", audio_transcribe: "Transcribe",
}

/** "browser.tabs.open" / "facebook_create_post" / "shellOutput" -> "Browser tabs open" / "Facebook create post" / "Shell output". */
function plainToolName(name) {
  const words = String(name || "").replace(/^mcp__([^_]+)__/, "$1 ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s._-]+/).filter(Boolean)
  if (!words.length) return "Tool"
  const text = words.join(" ").toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Compass (lsp) rows say what was looked up, in plain words. */
const LSP_ROW_LABEL = {
  definition: "Go to definition", references: "Find references", hover: "Show type info",
  document_symbols: "List symbols in file", workspace_symbols: "Find symbol in project", diagnostics: "Check for problems",
}

/** The name to show for a tool row ("Read", "Search", "Shell", ...). `input` is optional. */
function toolRowLabel(name, input) {
  if (!name) return "Tool"
  if (name === "lsp") return LSP_ROW_LABEL[input?.operation] || "Code intelligence"
  return TOOL_ROW_LABEL[name] || TOOL_META[name]?.label || plainToolName(name)
}

/** The agent's own plan (todowrite) — the next thing it says it will do. */
function nextTodoText(input) {
  const todos = input?.todos
  if (!Array.isArray(todos) || !todos.length) return ""
  const todo =
    todos.find((t) => t?.status === "in_progress") ||
    todos.find((t) => t?.status === "pending")
  return todo?.content ? String(todo.content).slice(0, 70) : ""
}

/** A short summary of the agent's plan for the "Plan" row in the chat. */
function planSummary(input) {
  const todos = input?.todos
  if (!Array.isArray(todos) || !todos.length) return ""
  const done = todos.filter((t) => t?.status === "completed").length
  const open = todos.length - done
  return `${done}/${todos.length} done${open ? `, ${open} open` : ""}`
}

const TOOL_META = {
  read: { icon: "📖", label: "Read" },
  list: { icon: "📁", label: "List" },
  glob: { icon: "📁", label: "List" },
  grep: { icon: "🔍", label: "Search" },
  shell: { icon: "⌘", label: "Shell" },
  bash: { icon: "⌘", label: "Shell" },
  terminal: { icon: "⌘", label: "Shell" },
  exec: { icon: "⌘", label: "Shell" },
  command: { icon: "⌘", label: "Shell" },
  edit: { icon: "✏️", label: "Edit" },
  write: { icon: "📝", label: "Write" },
  patch: { icon: "🩹", label: "Patch" },
  webfetch: { icon: "🌐", label: "Web fetch" },
  websearch: { icon: "🌐", label: "Web search" },
  lsp: { icon: "🧭", label: "Code intelligence" },
  task: { icon: "🤖", label: "Agent" },
  subagent: { icon: "🤖", label: "Agent" },
  skill: { icon: "🧩", label: "Skill" },
  todowrite: { icon: "📋", label: "Todo" },
  // Computer Use: each step reads like what a person would do.
  computer_screenshot: { icon: "📸", label: "Screenshot" },
  computer_zoom: { icon: "🔍", label: "Look closer" },
  computer_steps: { icon: "🖱", label: "Several steps" },
  computer_done: { icon: "✓", label: "Computer Use off" },
  computer_ui: { icon: "🔎", label: "Read screen" },
  computer_windows: { icon: "🪟", label: "Windows" },
  computer_focus: { icon: "🪟", label: "Switch window" },
  computer_launch: { icon: "🚀", label: "Open app" },
  computer_click: { icon: "🖱", label: "Click" },
  computer_type: { icon: "⌨", label: "Type" },
  computer_key: { icon: "⌨", label: "Press key" },
  computer_scroll: { icon: "🖱", label: "Scroll" },
  computer_drag: { icon: "🖱", label: "Drag" },
  computer_wait: { icon: "⏳", label: "Wait" },
  bdcoder_help: { icon: "?", label: "BDCoder guide" },
  show_visual: { icon: "◫", label: "Preview" },
  vibecoder_help: { icon: "?", label: "BDCoder guide" }, // old name
  crewChanges: { icon: "🤖", label: "Review helper's work" },
  crewMerge: { icon: "🤖", label: "Merge helper's work" },
  crewDiscard: { icon: "🤖", label: "Discard helper's work" },
  // GitHub connector
  github_repos: { icon: "⎇", label: "GitHub repos" },
  github_files: { icon: "⎇", label: "GitHub file" },
  github_search_code: { icon: "⎇", label: "GitHub search" },
  github_issues: { icon: "⎇", label: "GitHub issues" },
  github_issue: { icon: "⎇", label: "GitHub issue" },
  github_create_issue: { icon: "⎇", label: "New issue" },
  github_comment: { icon: "⎇", label: "GitHub comment" },
  github_create_branch: { icon: "⎇", label: "New branch" },
  github_write_file: { icon: "⎇", label: "Commit file" },
  github_create_pr: { icon: "⎇", label: "Open PR" },
  github_merge_pr: { icon: "⎇", label: "Merge PR" },
  github_api: { icon: "⎇", label: "GitHub API" },
  // Facebook connector
  facebook_pages: { icon: "f", label: "Facebook Pages" },
  facebook_page_posts: { icon: "f", label: "Page posts" },
  facebook_create_post: { icon: "f", label: "Facebook post" },
  facebook_comments: { icon: "f", label: "Comments" },
  facebook_reply_comment: { icon: "f", label: "Reply to comment" },
  facebook_messages: { icon: "f", label: "Messenger" },
  facebook_send_message: { icon: "f", label: "Send message" },
  facebook_insights: { icon: "f", label: "Insights" },
  facebook_ad_accounts: { icon: "f", label: "Ad accounts" },
  facebook_ads: { icon: "f", label: "Ads" },
  facebook_create_campaign: { icon: "f", label: "New campaign" },
  facebook_set_status: { icon: "f", label: "Ad status" },
  facebook_api: { icon: "f", label: "Facebook API" },
}

const actEls = new Map() // key -> element
let reasoningEl = null

function relPath(p) {
  if (!p) return ""
  let s = String(p)
  if (projectDir) {
    const base = String(projectDir).replace(/[\\/]+$/, "")
    if (s.toLowerCase().startsWith(base.toLowerCase())) {
      s = s.slice(base.length).replace(/^[\\/]+/, "")
    }
  }
  return s.split("\\").join("/")
}

/** Which lines a read covers, in words: "first 5 lines", "lines 40–80", "from line 40". */
function readRange(input = {}) {
  const off = Number(input.offset), lim = Number(input.limit)
  const from = Number.isFinite(off) && off > 0 ? Math.floor(off) : 0
  if (Number.isFinite(lim) && lim > 0) return from > 1 ? `lines ${from}–${from + Math.floor(lim) - 1}` : `first ${Math.floor(lim)} line${lim === 1 ? "" : "s"}`
  return from > 1 ? `from line ${from}` : ""
}

function toolSubtitle(name, input = {}) {
  if (/^facebook_/.test(String(name))) {
    return [input.page && `page ${input.page}`, input.ad_account, input.id, input.name, input.status, input.message && String(input.message).slice(0, 60), input.method && input.path ? `${input.method} ${input.path}` : ""].filter(Boolean).join(" · ").slice(0, 160)
  }
  if (/^github_/.test(String(name))) {
    return [input.repo, input.number != null ? `#${input.number}` : "", input.path, input.branch || input.head, input.title, input.query, input.method && input.path ? "" : ""].filter(Boolean).join(" · ").slice(0, 160)
  }
  switch (name) {
    case "read":
      return [relPath(input.filePath ?? input.path ?? ""), readRange(input)].filter(Boolean).join(" · ")
    case "list":
    case "glob":
      return relPath(input.path ?? "") || input.pattern || "project folder"
    case "grep":
      return `${input.pattern ?? ""} ${relPath(input.path ?? "")}`.trim()
    case "shell":
    case "bash":
    case "terminal":
    case "exec":
    case "command":
      return input.command ?? input.cmd ?? ""
    case "edit":
    case "write":
    case "patch":
      return relPath(input.filePath ?? input.path ?? "")
    case "show_visual":
      return String(input.title ?? "")
    case "webfetch":
      return input.url ?? ""
    case "websearch":
      return input.query ?? input.url ?? ""
    case "lsp": {
      const where = input.line ? `:${input.line}${input.column ? ":" + input.column : ""}` : ""
      return [relPath(input.file ?? "") + where, input.symbol, input.query].filter(Boolean).join(" · ")
    }
    case "todowrite":
      return planSummary(input) || nextTodoText(input)
    // Computer Use: a short, human description of each step.
    case "computer_click":
    case "computer_scroll": {
      const where = input.element != null ? `item ${input.element}` : input.x != null ? `at ${Math.round(input.x)}, ${Math.round(input.y)}` : ""
      const how = input.double ? "double click" : input.button === "right" ? "right click" : ""
      const scroll = name === "computer_scroll" && input.amount != null ? `${input.amount > 0 ? "up" : "down"} ${Math.abs(input.amount)}` : ""
      return [scroll, how, where].filter(Boolean).join(" · ")
    }
    case "computer_type": {
      const text = String(input.text ?? "")
      return `“${text.length > 60 ? text.slice(0, 60) + "…" : text}”${input.enter ? " + Enter" : ""}`
    }
    case "computer_key":
      return input.keys ?? ""
    case "computer_launch":
      return input.program ?? ""
    case "computer_focus":
      return input.title ?? (input.window ? `window ${input.window}` : "")
    case "computer_drag":
      return input.from_element != null || input.to_element != null ? `item ${input.from_element ?? "?"} → item ${input.to_element ?? "?"}` : ""
    case "computer_wait":
      return input.for_window ? `for “${input.for_window}”` : input.seconds != null ? `${input.seconds} s` : ""
    case "computer_steps":
      return Array.isArray(input.steps) ? input.steps.map((s) => s && s.action).filter(Boolean).join(" → ") : ""
    case "computer_zoom":
      return input.width != null ? `${Math.round(input.width)}×${Math.round(input.height || 0)} at ${Math.round(input.x || 0)}, ${Math.round(input.y || 0)}` : ""
    case "computer_screenshot":
    case "computer_ui":
    case "computer_windows":
      return ""
    default:
      return input.description ?? input.query ?? input.prompt ?? ""
  }
}

function addAct(key, icon, title, kind = "", subtitle = "") {
  if (actEls.has(key)) return actEls.get(key)
  const el = document.createElement("div")
  el.className = "act" + (kind ? " " + kind : "")
  el.innerHTML = `
    <div class="act-head">
      <span class="act-ic"></span>
      <span class="act-title"></span>
      <span class="act-sub"></span>
      <span class="act-time"></span>
      <span class="act-state">●</span>
    </div>
    <pre class="act-body"></pre>
    <pre class="act-out"></pre>`
  const ic = el.querySelector(".act-ic")
  if (!(icon && typeof icon === "object" && icon.vc && window.VcIcons && window.VcIcons.set(ic, icon.vc))) ic.textContent = icon && typeof icon === "object" ? icon.text || "" : icon
  el.querySelector(".act-title").textContent = title
  el.querySelector(".act-sub").textContent = subtitle
  el.querySelector(".act-head").onclick = () => el.classList.toggle("open")
  $("messages").appendChild(el)
  actEls.set(key, el)
  scrollChat()
  return el
}

/** What a step works on: the part that matters stands out, the full text is in the tooltip. */
function paintStepSub(el, name, input = {}, durationMs) {
  const sub = el.querySelector(".act-sub")
  const full = toolSubtitle(name, input)
  const file = ["read", "edit", "write", "patch"].includes(name) ? relPath(input.filePath ?? input.path ?? "") : ""
  sub.replaceChildren()
  if (file) {
    const [dir, base] = StepWords.pathParts(file)
    const dim = (text) => { const s = document.createElement("span"); s.className = "act-dim"; s.textContent = text; return s }
    if (dir) sub.append(dim(dir))
    sub.append(base)
    if (name === "read" && readRange(input)) sub.append(dim(` · ${readRange(input)}`))
  } else sub.textContent = StepWords.isShell(name) ? StepWords.shortCommand(full) : full
  sub.title = full
  el.dataset.stepName = name
  if (file) el.dataset.stepFile = file
  const time = el.querySelector(".act-time")
  if (time) time.textContent = StepWords.stepTime(durationMs)
}

/** A step that went well says nothing; one that did not says so in words. */
function paintStepOutcome(el) {
  const st = el.querySelector(".act-state")
  if (!st || el.classList.contains("subagent-tool")) return
  const code = StepWords.isShell(el.dataset.stepName) ? StepWords.exitCode(el.querySelector(".act-out")?.textContent) ?? (Number(el.querySelector(".act-out")?.dataset.exitCode) || null) : null
  el.classList.toggle("has-exit", code !== null)
  if (code !== null) st.textContent = `Exit ${code}`
  else if (el.classList.contains("failed")) st.textContent = "Failed"
  else if (el.classList.contains("done")) st.textContent = "✓"
}

function toolAct(key, name, input = {}) {
  const meta = TOOL_META[name] ?? { icon: "🔧", label: name }
  const el = addAct(key, window.VcIcons ? { vc: window.VcIcons.toolIcon(name), text: meta.icon } : meta.icon, toolRowLabel(name, input), "tool", toolSubtitle(name, input))
  const category = timelineCategory(name)
  paintStepSub(el, name, input)
  el.dataset.timelineTool = toolRowLabel(name, input)
  if (!el.dataset.timelineItem) {
    el.classList.toggle("open", !timelinePreferences[category].collapse)
    appendTimeline(el, category)
  }
  // Each plan update used to add one more "Plan 1/3 … 2/3 … 3/3" row: keep only
  // the newest plan row of a run in view (the Tasks list shows the steps).
  if (name === "todowrite" && !el.dataset.planRow) {
    el.dataset.planRow = "1"
    const box = el.parentElement
    if (box) for (const old of box.querySelectorAll(':scope > .act[data-plan-row="1"]')) if (old !== el) old.classList.add("plan-superseded")
  }
  return el
}

function actBody(key) {
  return actEls.get(key)?.querySelector(".act-body")
}

function actOut(key) {
  return actEls.get(key)?.querySelector(".act-out")
}

/** Small "auto-approved" mark on a tool row the Auto access mode let through. */
function markAutoApproved(el) {
  if (!el || el.querySelector(".act-auto")) return
  const mark = document.createElement("span")
  mark.className = "act-auto"
  mark.textContent = "auto-approved"
  mark.title = "Auto mode judged this step low risk and ran it without asking"
  const st = el.querySelector(".act-state")
  if (st) st.before(mark)
}

function actDone(key, ok = true) {
  const el = actEls.get(key)
  if (!el) return
  el.classList.add(ok ? "done" : "failed")
  el.querySelector(".act-state").textContent = ok ? "✓" : "✕"
  paintStepOutcome(el)
  const group = el.closest(".timeline-group")
  if (group) updateTimelineGroup(group)
}

function actAppend(key, text) {
  const b = actBody(key)
  if (b) b.textContent = (b.textContent || "") + text
}

function clearActs() {
  actEls.clear()
  toolArgs.clear()
  toolNames.clear()
  reasoningEl = null
}

function addHarnessNote(title, detail = "", tone = "") {
  const box = $("messages")
  if (!box) return
  const el = document.createElement("div")
  el.className = `harness-note${tone ? ` ${tone}` : ""}`
  const strong = document.createElement("strong")
  strong.textContent = String(title || "BDCoder")
  el.appendChild(strong)
  if (detail) el.appendChild(document.createTextNode(` · ${String(detail)}`))
    appendTimeline(el, "notices")
  scrollChat()
}

/* ---------- permission requests ---------- */
const permEls = new Map()
const permSeen = new Set()

function permissionScope(action) {
  if (action === "external_directory") return "Outside workspace"
  if (action === "bash") return "Command"
  if (["write", "edit", "multiedit", "apply_patch"].includes(action)) return "File change"
  if (["read", "list", "grep", "glob"].includes(action)) return "Read-only"
  if (String(action || "").startsWith("browser")) return "Browser"
  if (["connector", "mcp"].includes(action)) return "Connector"
  return "Action"
}

async function refreshPermissionRequests() {
  const res = await vibe.listPermissionRequests()
  const list = res.ok ? (Array.isArray(res.data) ? res.data : (res.data?.data ?? [])) : []
  const pending = list.filter((p) => p && p.id && p.sessionID === state.activeSessionID)
  for (const p of pending) {
    if (!p.id) continue
    if (permSeen.has(p.id)) continue
    permSeen.add(p.id)
    const el = document.createElement("div")
    el.className = "perm-card"
    el.innerHTML = `
      <div class="perm-title">🔐 Permission required</div>
      <div class="perm-scope"></div>
      <div class="perm-action"></div>
      <div class="perm-res"></div>
      <div class="perm-actions">
        <button class="save-btn" data-d="once">Allow once</button>
        <button class="save-btn ghost" data-d="always">Always allow</button>
        <button class="danger-btn" data-d="reject">Reject</button>
      </div>`
    el.querySelector(".perm-action").textContent = `${p.action || "action"}`
    el.querySelector(".perm-scope").textContent = permissionScope(p.action)
    el.querySelector(".perm-res").textContent =
      (Array.isArray(p.resources) ? p.resources.join(", ") : p.resource) || ""
    // One-shot actions (e.g. browser JS, or an origin that is not known yet)
    // must not offer a blanket "Always allow".
    const site = String(p.action || "").startsWith("browser") && !p.neverPersist && !p.critical
      ? /^(navigate|click|fill|press|scroll) (\S+)$/.exec(String((Array.isArray(p.resources) ? p.resources[0] : p.resource) || ""))
      : null
    if (site) {
      // one approval per site for the whole chat
      const once = el.querySelector('[data-d="once"]')
      if (once) once.textContent = "Allow this site"
      el.querySelector('[data-d="always"]')?.remove()
      const note = document.createElement("div")
      note.className = "perm-remember"
      note.textContent = `BDCoder can open pages, click and type on ${site[2]} for the rest of this chat. Payments, deleting and passwords still ask.`
      el.querySelector(".perm-actions")?.after(note)
    } else if (p.neverPersist) {
      const always = el.querySelector('[data-d="always"]')
      if (always) always.remove()
    } else if (Array.isArray(p.remembers) && p.remembers.some((r) => String(r).endsWith(" …"))) {
      // "Always allow" remembers a command family (git commit …), not only this exact text.
      const always = el.querySelector('[data-d="always"]')
      const what = p.remembers.join(", ")
      if (always) always.title = `Always allow: ${what}`
      const note = document.createElement("div")
      note.className = "perm-remember"
      note.textContent = `Always allow remembers: ${what}`
      el.querySelector(".perm-actions")?.after(note)
    }
    // The agent is blocked -> tell the user, even if the app is in the background
    notifyAgent(
      "Approval needed",
      `${p.action || "An action"}: ${(Array.isArray(p.resources) ? p.resources.join(", ") : p.resource) || "the agent is waiting for you"}`,
      "permission",
      p.sessionID || el.dataset.sessionId || state.activeSessionID,
    )
    el.querySelectorAll(".perm-actions button").forEach((b) => {
      b.onclick = async () => {
        const decision = b.dataset.d
        const r = await vibe.replyPermission({
          sessionID: p.sessionID,
          requestID: p.id,
          decision,
        })
        if (r.ok) {
          el.classList.add("resolved")
          el.querySelector(".perm-actions").remove()
          el.querySelector(".perm-title").textContent =
            decision === "reject" ? "🚫 Rejected" : "✅ Allowed (" + decision + ")"
          setTimeout(() => el.remove(), 2500)
        } else {
          alert("Permission reply fail: " + (r.error || ""))
        }
        permEls.delete(p.id)
      }
    })
    $("messages").appendChild(el)
    permEls.set(p.id, el)
    // the agent is waiting for this answer: always bring the card into view
    // (it used to stay hidden below the fold and the run looked stuck)
    scrollChat(true)
    requestAnimationFrame(() => { try { el.scrollIntoView({ block: "nearest" }) } catch {} })

    // Full Access mode -> auto approve everything, except risky Computer Use
    // actions (send, delete, install, pay...), which always need a click.
    if (pillState.access === "full" && !p.critical) {
      await vibe.replyPermission({ sessionID: p.sessionID, requestID: p.id, decision: "always" })
      el.querySelector(".perm-title").textContent = "✅ Auto-approved (Full Access)"
      el.querySelector(".perm-actions").remove()
      setTimeout(() => el.remove(), 2000)
      permEls.delete(p.id)
    }
  }
}

/* ---------- model questions (question tool -> session forms) ---------- */
const qCards = new Map() // formID -> element
const qSeen = new Set()

const Q_MULTI = "multiselect"

function qAnswerLabel(v) {
  if (Array.isArray(v)) return v.join(", ")
  if (v === true) return "Yes"
  if (v === false) return "No"
  return String(v ?? "")
}

function questionCardEl(form) {
  const el = document.createElement("div")
  el.className = "q-card"
  el.dataset.formID = form.id

  const head = document.createElement("div")
  head.className = "q-head"
  head.innerHTML = `<span class="q-ic">❓</span><span class="q-head-title"></span><span class="q-badge">waiting</span>`
  head.querySelector(".q-head-title").textContent = form.title || "Question"
  el.appendChild(head)

  const body = document.createElement("div")
  body.className = "q-body"
  el.appendChild(body)

  const fields = (Array.isArray(form.fields) ? form.fields : []).filter((f) => f && !f.hidden)
  const readers = [] // { key, read() }
  el._titles = new Map(fields.map((f) => [f.key, f.title || f.key]))

  for (const f of fields) {
    const box = document.createElement("div")
    box.className = "q-field"
    box.dataset.key = f.key

    // One question: its header is already the card's title, do not repeat it.
    const fieldTitle = f.title || f.key
    if (!(fields.length === 1 && fieldTitle === (form.title || "Question"))) {
      const title = document.createElement("div")
      title.className = "q-title"
      title.textContent = fieldTitle
      box.appendChild(title)
    }

    if (f.description) {
      const desc = document.createElement("div")
      desc.className = "q-desc"
      desc.textContent = f.description
      box.appendChild(desc)
    }
    // a longer markdown body (the plan on a "Plan ready" card)
    if (f.detail) {
      const detail = document.createElement("div")
      detail.className = "q-detail md"
      if (typeof window.renderMarkdownInto === "function") window.renderMarkdownInto(detail, String(f.detail))
      else detail.textContent = String(f.detail)
      box.appendChild(detail)
    }

    // selected option values (or a parsed number/boolean)
    const val = { chosen: [], custom: null, input: null }
    const opts = Array.isArray(f.options) ? f.options : []
    let wrap = null

    if (opts.length) {
      if (f.type === Q_MULTI) {
        const hint = document.createElement("div")
        hint.className = "q-multi-hint"
        hint.textContent = "Pick one or more"
        box.appendChild(hint)
      }
      wrap = document.createElement("div")
      wrap.className = "q-opts" + (f.type === Q_MULTI ? " multi" : "")
      for (const o of opts) {
        const value = o.value ?? o.label
        const b = document.createElement("button")
        b.type = "button"
        b.className = "q-opt"
        b.dataset.value = value
        const lbl = document.createElement("span")
        lbl.className = "q-opt-label"
        lbl.textContent = o.label ?? value
        b.appendChild(lbl)
        if (o.description) {
          const d = document.createElement("span")
          d.className = "q-opt-desc"
          d.textContent = o.description
          b.appendChild(d)
        }
        b.onclick = () => {
          if (f.type === Q_MULTI) {
            const i = val.chosen.indexOf(value)
            if (i >= 0) val.chosen.splice(i, 1)
            else val.chosen.push(value)
            b.classList.toggle("on", i < 0)
          } else {
            val.chosen = [value]
            wrap.querySelectorAll(".q-opt").forEach((x) => x.classList.toggle("on", x === b))
          }
          if (val.input) val.input.value = ""
          val.custom = null
          updateFoot()
          // a quick card (e.g. "New session?") is answered by the click itself
          if (f.quick === true && typeof el.vcQuickSubmit === "function") el.vcQuickSubmit()
        }
        wrap.appendChild(b)
      }
      box.appendChild(wrap)
    }

    if (f.type === "boolean") {
      wrap = document.createElement("div")
      wrap.className = "q-opts"
      for (const [txt, boolVal] of [["Yes", true], ["No", false]]) {
        const b = document.createElement("button")
        b.type = "button"
        b.className = "q-opt"
        const lbl = document.createElement("span")
        lbl.className = "q-opt-label"
        lbl.textContent = txt
        b.appendChild(lbl)
        b.onclick = () => {
          val.chosen = [boolVal]
          wrap.querySelectorAll(".q-opt").forEach((x) => x.classList.toggle("on", x === b))
          updateFoot()
        }
        wrap.appendChild(b)
      }
      box.appendChild(wrap)
    } else if (f.type === "integer" || f.type === "number") {
      const inp = document.createElement("input")
      inp.className = "q-custom"
      inp.type = "number"
      if (f.minimum !== undefined) inp.min = f.minimum
      if (f.maximum !== undefined) inp.max = f.maximum
      inp.oninput = () => updateFoot()
      val.input = inp
      box.appendChild(inp)
    } else if (f.custom === true || (!opts.length && f.type === "string")) {
      // "type your own answer" (the question tool sets custom: true)
      const inp = document.createElement("input")
      inp.className = "q-custom"
      inp.type = "text"
      inp.placeholder = opts.length ? "Or type your own answer…" : f.placeholder || "Type your answer…"
      inp.oninput = () => {
        val.custom = inp.value
        if (inp.value.trim()) {
          val.chosen = []
          wrap?.querySelectorAll(".q-opt").forEach((x) => x.classList.remove("on"))
        }
        updateFoot()
      }
      val.input = inp
      box.appendChild(inp)
    }

    readers.push({
      key: f.key,
      read() {
        if (f.type === "boolean") return val.chosen.length ? val.chosen[0] : undefined
        if (val.input && (f.type === "integer" || f.type === "number")) {
          const n = Number(val.input.value)
          if (val.input.value === "" || Number.isNaN(n)) return undefined
          return f.type === "integer" ? Math.trunc(n) : n
        }
        const custom = String(val.custom ?? "").trim()
        if (custom) return f.type === Q_MULTI ? [...val.chosen, custom] : custom
        if (f.type === Q_MULTI) return val.chosen.slice()
        return val.chosen[0]
      },
    })

    body.appendChild(box)
  }

  const foot = document.createElement("div")
  foot.className = "q-foot"
  foot.innerHTML = `
    <button class="save-btn q-submit" type="button">Answer</button>
    <button class="danger-btn q-dismiss" type="button">Dismiss</button>
    <span class="q-hint"></span>`
  el.appendChild(foot)

  const submit = foot.querySelector(".q-submit")
  const dismiss = foot.querySelector(".q-dismiss")
  const hint = foot.querySelector(".q-hint")

  function readAnswer() {
    const answer = {}
    for (const r of readers) {
      const v = r.read()
      if (v === undefined || v === null || v === "") continue
      if (Array.isArray(v) && v.length === 0) continue
      answer[r.key] = v
    }
    return answer
  }

  function updateFoot() {
    submit.disabled = Object.keys(readAnswer()).length === 0
    hint.textContent = ""
  }

  if (fields.length === 1 && fields[0].quick === true) {
    el.classList.add("q-quick")
    el.vcQuickSubmit = () => submit.onclick()
  }
  submit.onclick = async () => {
    const answer = readAnswer()
    if (!Object.keys(answer).length) {
      hint.textContent = "Pick an option or write your own answer"
      return
    }
    submit.disabled = true
    hint.textContent = "Sending…"
    const r = await vibe.replyForm({
      sessionID: form.sessionID || state.activeSessionID,
      formID: form.id,
      answer,
    })
    if (r.ok) settleQuestionCard(el, "answered", answer)
    else {
      submit.disabled = false
      hint.textContent = "⚠ " + (r.error || "Could not send the answer")
    }
  }

  dismiss.onclick = async () => {
    dismiss.disabled = true
    const r = await vibe.cancelForm({
      sessionID: form.sessionID || state.activeSessionID,
      formID: form.id,
      message: "User dismissed the question",
    })
    if (r.ok) settleQuestionCard(el, "dismissed")
    else {
      dismiss.disabled = false
      hint.textContent = "⚠ " + (r.error || "Could not dismiss the question")
    }
  }

  updateFoot()
  return el
}

function settleQuestionCard(el, kind, answer) {
  if (!el || el.classList.contains("settled")) return
  el.classList.add("settled", kind)
  const badge = el.querySelector(".q-badge")
  if (badge) badge.textContent = kind === "answered" ? "answered" : "dismissed"
  // the inputs are done — keep only the question + the chosen answer
  el.querySelectorAll(".q-opts").forEach((n) => n.remove())
  el.querySelectorAll(".q-custom, .q-multi-hint").forEach((n) => n.remove())
  el.querySelector(".q-foot")?.remove()
  // Several questions answered: the recap lists "question header: answer"
  // only, instead of every question text and then every answer again.
  if (kind === "answered" && answer && el.querySelectorAll(".q-field").length > 1) el.classList.add("compact")
  if (kind === "answered" && answer) {
    const keys = Object.keys(answer)
    const titles = el._titles || new Map()
    const sum = document.createElement("div")
    sum.className = "q-summary"
    for (const k of keys) {
      const row = document.createElement("div")
      row.className = "q-sum-row"
      if (keys.length > 1) {
        const key = document.createElement("span")
        key.className = "q-sum-key"
        key.textContent = titles.get(k) || k
        row.appendChild(key)
      }
      const val = document.createElement("span")
      val.className = "q-sum-val"
      val.textContent = qAnswerLabel(answer[k])
      row.appendChild(val)
      sum.appendChild(row)
    }
    el.appendChild(sum)
  }
  // Answered or dismissed: the card leaves the box above the composer and
  // stays in the chat as a short recap of the question and the answer.
  if (el.classList.contains("q-docked")) {
    el.classList.remove("q-docked")
    el.querySelectorAll(".q-tabs, .q-step").forEach((n) => n.remove())
    el.querySelectorAll(".q-field").forEach((n) => { n.hidden = false })
    if (el.dataset.sessionId === state.activeSessionID && !state.subagentView) {
      $("messages").appendChild(el)
      scrollChat()
    } else el.remove()
    renderQuestionDock()
  }
}

/* The box above the composer: the active chat's first open question card,
   one question at a time (tabs + Back / Next when there are several). */
function dockQuestionCard(el) {
  const fields = [...el.querySelectorAll(".q-field")]
  const foot = el.querySelector(".q-foot")
  const submit = foot?.querySelector(".q-submit")
  if (!fields.length || !foot || !submit) return
  el.classList.add("q-docked")
  const head = el.querySelector(".q-head")
  const step = document.createElement("span")
  step.className = "q-step"
  head.insertBefore(step, head.querySelector(".q-badge"))

  let tabs = null
  if (fields.length > 1) {
    tabs = document.createElement("div")
    tabs.className = "q-tabs"
    tabs.setAttribute("role", "tablist")
    fields.forEach((f, i) => {
      const t = document.createElement("button")
      t.type = "button"
      t.className = "q-tab"
      t.setAttribute("role", "tab")
      t.textContent = (el._titles && el._titles.get(f.dataset.key)) || `Question ${i + 1}`
      t.onclick = () => show(i)
      tabs.appendChild(t)
    })
    head.after(tabs)
  }

  const back = document.createElement("button")
  back.type = "button"
  back.className = "ghost-btn q-back"
  back.textContent = "← Back"
  const next = document.createElement("button")
  next.type = "button"
  next.className = "save-btn q-next"
  next.textContent = "Next →"
  foot.insertBefore(back, submit)
  foot.insertBefore(next, submit)
  // The buttons sit at the top, right under the title and tabs, and stay in
  // view while long options scroll: nobody has to scroll down to find Next.
  ;(tabs || head).after(foot)

  const answered = (f) => !!f.querySelector(".q-opt.on") || !!f.querySelector(".q-custom")?.value.trim()
  const markTabs = () => tabs?.querySelectorAll(".q-tab").forEach((t, i) => t.classList.toggle("done", answered(fields[i])))
  let at = 0
  function show(i) {
    at = Math.max(0, Math.min(fields.length - 1, i))
    fields.forEach((f, k) => { f.hidden = k !== at })
    tabs?.querySelectorAll(".q-tab").forEach((t, k) => {
      t.classList.toggle("on", k === at)
      t.setAttribute("aria-selected", k === at ? "true" : "false")
    })
    step.textContent = fields.length > 1 ? `${at + 1} of ${fields.length}` : ""
    const last = at === fields.length - 1
    back.hidden = at === 0
    next.hidden = last
    submit.hidden = !last
    markTabs()
  }
  back.onclick = () => show(at - 1)
  next.onclick = () => show(at + 1)
  fields.forEach((f, k) => {
    f.addEventListener("input", markTabs)
    f.addEventListener("click", (e) => {
      markTabs()
      // A single choice moves on to the next question by itself.
      if (e.target.closest(".q-opts:not(.multi) .q-opt") && k === at && k < fields.length - 1) setTimeout(() => { if (at === k) show(k + 1) }, 220)
    })
  })
  show(0)
}

function renderQuestionDock() {
  const dock = $("q-dock")
  if (!dock) return
  const sid = state.activeSessionID
  const card = [...qCards.values()].find((el) =>
    el.classList.contains("q-docked") && !el.classList.contains("settled") && el.dataset.sessionId === sid) || null
  if (dock.firstElementChild !== card) dock.replaceChildren(...(card ? [card] : []))
  dock.hidden = !card
}

async function refreshForms() {
  renderQuestionDock() // another chat: show only its own questions
  const listedSid = state.activeSessionID
  if (!listedSid) return
  const res = await vibe.listForms({ sessionID: listedSid })
  if (!res.ok || listedSid !== state.activeSessionID) return
  const list = Array.isArray(res.data) ? res.data : (res.data?.data ?? [])
  const pending = new Set()
  for (const f of list) {
    if (!f || !f.id) continue
    pending.add(f.id)
    if (qSeen.has(f.id)) continue
    qSeen.add(f.id)
    const formSid = f.sessionID || state.activeSessionID
    const el = questionCardEl({ ...f, sessionID: formSid })
    el.dataset.sessionId = formSid
    dockQuestionCard(el)
    qCards.set(f.id, el)
    // The agent is waiting for an answer -> tell the user, even in background.
    const question = (f.questions && f.questions[0] && (f.questions[0].question || f.questions[0].text)) || ""
    notifyAgent("BDCoder has a question", question || "The agent needs your answer to continue.", "question", formSid)
  }
  // a form that vanished without us answering was answered/cancelled elsewhere
  // (only this chat's forms were listed, so other chats' cards are left alone)
  for (const [id, el] of [...qCards]) {
    if (pending.has(id)) continue
    if (el.dataset.sessionId && el.dataset.sessionId !== listedSid) continue
    if (!el.classList.contains("settled")) settleQuestionCard(el, "dismissed")
    qCards.delete(id)
  }
  renderQuestionDock()
}

function questionHistoryEl(part) {
  const st = part.state ?? {}
  // Models sometimes send `questions` as a JSON string or a single object; never assume an array.
  const asList = (v) => {
    if (typeof v === "string") { try { v = JSON.parse(v) } catch { return v.trim() ? [{ question: v }] : [] } }
    if (Array.isArray(v)) return v.map((q) => (q && typeof q === "object" ? q : { question: String(q ?? "") }))
    return v && typeof v === "object" ? [v] : []
  }
  const questions = asList(st.input?.questions)
  if (!questions.length) return null
  const rawAnswers = st.metadata?.answers
  const answers = Array.isArray(rawAnswers) ? rawAnswers : (rawAnswers == null ? [] : [rawAnswers])
  const done = st.status === "completed"
  const el = document.createElement("div")
  el.className = "q-card history settled " + (done ? "answered" : "pending")
  const head = document.createElement("div")
  head.className = "q-head"
  head.innerHTML = `<span class="q-ic">❓</span><span class="q-head-title">Questions</span><span class="q-badge"></span>`
  head.querySelector(".q-badge").textContent = done ? "answered" : (st.status || "pending")
  el.appendChild(head)
  const body = document.createElement("div")
  body.className = "q-body"
  questions.forEach((q, i) => {
    const box = document.createElement("div")
    box.className = "q-field"
    const title = document.createElement("div")
    title.className = "q-title"
    title.textContent = q.header || `Question ${i + 1}`
    const desc = document.createElement("div")
    desc.className = "q-desc"
    desc.textContent = q.question || ""
    box.append(title, desc)
    const a = answers[i]
    const row = document.createElement("div")
    row.className = "q-sum-row"
    const key = document.createElement("span")
    key.className = "q-sum-key"
    key.textContent = "answer"
    const val = document.createElement("span")
    val.className = "q-sum-val"
    val.textContent = Array.isArray(a) && a.length ? a.join(", ") : "—"
    row.append(key, val)
    box.appendChild(row)
    body.appendChild(box)
  })
  el.appendChild(body)
  return el
}

