// Chat rendering helpers for the BDCoder VS Code panel: safe markdown, plain
// tool labels (the same words as the app and the CLI), permission / question
// cards, and the event reducer that turns BDCoder's event stream into the
// transcript. Runs in the webview (as a plain script: window.BDRender) and in
// Node for tests (module.exports). No dependencies.
;(function (root, factory) {
  const api = factory()
  if (typeof module === "object" && module.exports) module.exports = api
  else root.BDRender = api
})(typeof self !== "undefined" ? self : this, function () {
  "use strict"
  // the words of a step (renderer/step-words.js, copied here by scripts/build-vsix.cjs)
  const W = typeof StepWords !== "undefined" ? StepWords : require("../media/app/step-words.js")

  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC[c])
  const safeUrl = (u) => /^(https?:\/\/|mailto:)/i.test(String(u || "").trim()) ? String(u).trim() : ""

  function inline(text) {
    // Code spans first, so their contents are never formatted.
    const codes = []
    let s = String(text).replace(/`([^`\n]+)`/g, (_m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000` })
    s = escapeHtml(s)
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
      const href = safeUrl(url.replace(/&amp;/g, "&"))
      return href ? `<a href="#" data-href="${escapeHtml(href)}">${label}</a>` : label
    })
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>").replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>")
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`)
  }

  /** Markdown -> HTML with every piece of text escaped (no raw HTML passes through). */
  function markdown(src) {
    const lines = String(src == null ? "" : src).replace(/\r\n?/g, "\n").split("\n")
    const out = []
    let para = [], list = null, quote = []
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = [] } }
    const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((t) => `<li>${inline(t)}</li>`).join("")}</${list.tag}>`); list = null } }
    const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${markdown(quote.join("\n"))}</blockquote>`); quote = [] } }
    const flushAll = () => { flushPara(); flushList(); flushQuote() }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const fence = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/.exec(line)
      if (fence) {
        flushAll()
        const body = []
        i++
        while (i < lines.length && !new RegExp("^\\s*" + fence[1] + "\\s*$").test(lines[i])) body.push(lines[i++])
        const lang = fence[2] ? ` data-lang="${escapeHtml(fence[2])}"` : ""
        out.push(`<div class="code"${lang}><div class="code-bar"><span>${escapeHtml(fence[2] || "code")}</span><button class="copy" data-copy>Copy</button></div><pre><code>${escapeHtml(body.join("\n"))}</code></pre></div>`)
        continue
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line)
      if (h) { flushAll(); const n = Math.min(6, h[1].length + 2); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushAll(); out.push("<hr>"); continue }
      const q = /^\s*>\s?(.*)$/.exec(line)
      if (q) { flushPara(); flushList(); quote.push(q[1]); continue }
      flushQuote()
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line)
      if (ul || ol) {
        flushPara()
        const tag = ul ? "ul" : "ol"
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] } }
        list.items.push((ul || ol)[1].replace(/^\[( |x)\]\s+/i, (_m, x) => (x.trim() ? "☑ " : "☐ ")))
        continue
      }
      if (!line.trim()) { flushAll(); continue }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += " " + line.trim(); continue }
      flushList()
      para.push(line)
    }
    flushAll()
    return out.join("")
  }

  // Friendly names for tool rows (same words as the app and the CLI).
  const TOOL_LABELS = {
    bash: "Shell", shell: "Shell", read: "Read", write: "Write", edit: "Edit", multiedit: "Edit", patch: "Patch", apply_patch: "Patch",
    list: "List", glob: "Find files", grep: "Search", webfetch: "Fetch", websearch: "Web search", lsp: "Compass", todowrite: "Plan", question: "Question",
    subagent: "Crew", subagentResult: "Crew result", subagentStatus: "Crew status", memory: "Memory", skill: "Skill", bdcoder_help: "Guide", show_visual: "Preview", vibecoder_help: "Guide",
    plan_enter: "Plan mode", plan_exit: "Plan", new_session: "New session", notebook: "Notebook", tool_search: "Tool search",
  }
  const LSP_LABELS = { definition: "Go to definition", references: "Find references", hover: "Show type info", document_symbols: "List symbols in file", workspace_symbols: "Find symbol in project", diagnostics: "Check for problems" }
  function toolLabel(name, args) {
    const n = String(name || "")
    if (n === "lsp" && args && LSP_LABELS[args.operation]) return LSP_LABELS[args.operation]
    if (TOOL_LABELS[n]) return TOOL_LABELS[n]
    if (n.startsWith("computer_")) return "Computer · " + n.slice(9).replace(/_/g, " ")
    if (n.startsWith("browser")) return "Browser · " + n.replace(/^browser[_.]?/, "")
    if (n.startsWith("mcp__") || n.includes("__")) return "MCP · " + n.split("__").slice(1).join(" ")
    return n
  }
  /** One short line saying what the tool works on (file, command, query...). */
  function toolSubject(name, args) {
    const a = args && typeof args === "object" ? args : {}
    const v = a.command || a.cmd || a.filePath || a.file_path || a.path || a.file || a.pattern || a.query || a.url || a.title || a.description || a.task || a.name || ""
    const one = String(Array.isArray(v) ? v.join(" ") : v).replace(/\s+/g, " ").trim()
    return one.length > 160 ? one.slice(0, 157) + "…" : one
  }

  // ---- The desktop app's step rows (renderer/app/activity.js): same words ----
  const ROW_LABELS = {
    read: "Read", write: "Write", edit: "Edit", patch: "Patch",
    grep: "Search", glob: "Find", list: "List", ls: "List",
    bash: "Shell", shell: "Shell", terminal: "Shell", exec: "Shell", command: "Shell",
    webfetch: "Fetch", websearch: "Web search", question: "Ask",
    task: "Subagent", subagent: "Subagent", skill: "Skill", todowrite: "Plan",
    subagentStatus: "Subagent status", subagentResult: "Subagent result", subagentStop: "Stop subagent",
    shellList: "Shells", shellOutput: "Shell output", shellInput: "Shell input", shellStop: "Stop shell",
    crewChanges: "Review changes", crewMerge: "Merge changes", crewDiscard: "Discard changes",
    apply_patch: "Patch", multiedit: "Edit", diagnostics: "Diagnostics", playbook: "Playbook", memory: "Memory",
    show_visual: "Preview", video_generate: "Video", audio_speech: "Speech", audio_transcribe: "Transcribe",
  }
  const COMPUTER_LABELS = { computer_screenshot: "Screenshot", computer_zoom: "Look closer", computer_steps: "Several steps", computer_done: "Computer Use off", computer_ui: "Read screen", computer_windows: "Windows", computer_focus: "Switch window", computer_launch: "Open app", computer_click: "Click", computer_type: "Type", computer_key: "Press keys", computer_scroll: "Scroll", computer_drag: "Drag", computer_wait: "Wait" }
  function plainToolName(name) {
    const words = String(name || "").replace(/^mcp__([^_]+)__/, "$1 ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s._-]+/).filter(Boolean)
    if (!words.length) return "Tool"
    const t = words.join(" ").toLowerCase()
    return t.charAt(0).toUpperCase() + t.slice(1)
  }
  /** A step row's name, as the app writes it. */
  function rowLabel(name, args) {
    if (!name) return "Tool"
    if (name === "lsp") return LSP_LABELS[args && args.operation] || "Code intelligence"
    return ROW_LABELS[name] || COMPUTER_LABELS[name] || plainToolName(name)
  }
  function relPath(p, folder) {
    let s = String(p || "")
    if (!s) return ""
    const base = String(folder || "").replace(/[\\/]+$/, "")
    if (base && s.toLowerCase().startsWith(base.toLowerCase())) s = s.slice(base.length).replace(/^[\\/]+/, "")
    return s.split("\\").join("/")
  }
  /** "first 5 lines", "lines 40–80", "from line 40". */
  function readRange(a) {
    const off = Number(a && a.offset), lim = Number(a && a.limit)
    const from = Number.isFinite(off) && off > 0 ? Math.floor(off) : 0
    if (Number.isFinite(lim) && lim > 0) return from > 1 ? `lines ${from}–${from + Math.floor(lim) - 1}` : `first ${Math.floor(lim)} line${lim === 1 ? "" : "s"}`
    return from > 1 ? `from line ${from}` : ""
  }
  function duration(ms) {
    const n = Number(ms)
    if (!Number.isFinite(n) || n < 0) return ""
    return n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`
  }
  /** What a step row says after its name, as the app writes it (plus its duration). */
  function rowSubtitle(name, args, folder, durationMs) {
    const a = args && typeof args === "object" ? args : {}
    let sub = ""
    switch (name) {
      case "read": sub = [relPath(a.filePath || a.path, folder), readRange(a)].filter(Boolean).join(" · "); break
      case "list": case "glob": sub = relPath(a.path, folder) || a.pattern || "project folder"; break
      case "grep": sub = `${a.pattern || ""} ${relPath(a.path, folder)}`.trim(); break
      case "shell": case "bash": case "terminal": case "exec": case "command": sub = W.shortCommand(a.command || a.cmd || ""); break
      case "edit": case "write": case "patch": case "multiedit": sub = relPath(a.filePath || a.path, folder); break
      case "webfetch": sub = a.url || ""; break
      case "websearch": sub = a.query || a.url || ""; break
      case "lsp": sub = [relPath(a.file, folder) + (a.line ? `:${a.line}${a.column ? ":" + a.column : ""}` : ""), a.symbol, a.query].filter(Boolean).join(" · "); break
      case "todowrite": { const t = Array.isArray(a.todos) ? a.todos : []; const done = t.filter((x) => x && x.status === "completed").length; sub = t.length ? `${done}/${t.length} done${t.length - done ? `, ${t.length - done} open` : ""}` : ""; break }
      case "show_visual": sub = a.title || ""; break
      case "computer_type": { const tx = String(a.text || ""); sub = `“${tx.length > 60 ? tx.slice(0, 60) + "…" : tx}”${a.enter ? " + Enter" : ""}`; break }
      case "computer_key": sub = a.keys || ""; break
      case "computer_launch": sub = a.program || ""; break
      default: sub = a.description || a.query || a.prompt || ""
    }
    sub = String(sub).replace(/\s+/g, " ").trim()
    if (sub.length > 160) sub = sub.slice(0, 157) + "…"
    return [sub, duration(durationMs)].filter(Boolean).join(" · ")
  }
  /** A step's subject in parts: { dim, main, tail, full, time, exit }, the way the app paints it. */
  function rowParts(it, folder) {
    const a = it.args && typeof it.args === "object" ? it.args : {}
    const file = ["read", "edit", "write", "patch", "multiedit"].includes(it.name) ? relPath(a.filePath || a.path, folder) : ""
    const range = it.name === "read" ? readRange(a) : ""
    const [dim, main] = file ? W.pathParts(file) : ["", rowSubtitle(it.name, a, folder)]
    const command = W.isShell(it.name) ? String(a.command || a.cmd || "") : ""
    return { dim, main, tail: file && range ? ` · ${range}` : "", full: command || (file ? file : main), command, time: W.stepTime(it.durationMs), exit: W.isShell(it.name) ? W.exitCode(it.output) : null }
  }
  /**
   * The app's timeline: runs of steps (tools and thoughts) become one group,
   * "N steps · Read · Shell", everything else stands alone. Returns
   * [{ kind: "single", index } | { kind: "group", indexes, steps, labels, running, failed }].
   */
  const isVisual = (it) => it.kind === "tool" && it.name === "show_visual" && it.status === "done" && !!(it.args && String(it.args.code || "").trim())
  function timelineBlocks(items, busy) {
    const out = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const step = it && (it.kind === "tool" || it.kind === "thinking")
      const last = out[out.length - 1]
      if (step && last && last.kind === "group") last.indexes.push(i)
      else if (step) out.push({ kind: "group", indexes: [i] })
      else out.push({ kind: "single", index: i })
    }
    const all = [] // with the live previews (show_visual), each after the steps it belongs to
    for (const b of out) {
      all.push(b)
      if (b.kind !== "group") continue
      const rows = b.indexes.map((i) => items[i])
      const tools = rows.filter((r) => r.kind === "tool")
      b.steps = tools.length || rows.length
      b.labels = [...new Set((tools.length ? tools : rows).map((r) => (r.kind === "tool" ? rowLabel(r.name, r.args) : "Thinking")))]
      b.words = W.summary(tools.map((r) => ({ name: r.name, file: r.args && (r.args.filePath || r.args.path), label: rowLabel(r.name, r.args) })))
      b.tools = tools.length
      b.failed = tools.some((r) => r.status === "error")
      b.running = !!busy && b === out[out.length - 1] && rows.some((r) => (r.kind === "tool" && r.status === "running") || (r.kind === "thinking" && r.live))
      for (const i of b.indexes) if (isVisual(items[i])) all.push({ kind: "visual", index: i })
    }
    return all
  }
  const SITE = /^(navigate|click|fill|press|scroll) (\S+)$/
  /** What a permission card says and which buttons it has. */
  function permissionView(ev) {
    const tool = String(ev.tool || "")
    const subject = String(ev.subject == null ? "" : ev.subject)
    const site = tool === "browser" && !ev.critical ? SITE.exec(subject) : null
    const verbs = { bash: "run a command", shell: "run a command", edit: "edit a file", write: "write a file", multiedit: "edit a file", apply_patch: "change files", patch: "change files", webfetch: "fetch a page", websearch: "search the web", browser: "use the browser", read: "read a file" }
    const title = `BDCoder wants to ${verbs[tool] || "use " + toolLabel(tool)}`
    const buttons = [{ id: "once", label: "Allow" }]
    if (site) buttons.push({ id: "always", label: "Allow this site" })
    else if (!ev.critical) buttons.push({ id: "always", label: ev.remembers && ev.remembers.length ? `Always allow ${ev.remembers.join(", ")}` : "Always allow" })
    buttons.push({ id: "deny", label: "Reject" })
    return { title, subject, tool, critical: !!ev.critical, editorDiff: !!ev.editorDiff, site: site ? site[2] : "", buttons }
  }

  /** A question form as a card; plan and new-session cards are question forms too. */
  function formView(form) {
    const fields = (form && Array.isArray(form.fields) ? form.fields : []).map((f) => ({
      key: f.key, title: f.title || "", description: f.description || "", multi: f.type === "multiselect",
      options: (f.options || []).map((o) => ({ label: o.label, value: o.value === undefined ? o.label : o.value, description: o.description || "" })),
      custom: f.custom !== false && f.quick !== true, quick: f.quick === true, detail: f.detail || "",
    }))
    const plan = fields.some((f) => f.detail) && fields.some((f) => f.options.some((o) => /approve/i.test(o.label)))
    const offer = fields.some((f) => f.options.some((o) => /^new session$/i.test(o.label)))
    return { id: form && form.id, title: (form && form.title) || "Question", fields, kind: plan ? "plan" : offer ? "offer" : "question" }
  }

  const TODO_MARK = { completed: "✓", in_progress: "▸", pending: "○", cancelled: "✕" }
  function todoRows(todos) {
    return (Array.isArray(todos) ? todos : []).map((t) => ({ text: String(t.content || t.text || t.title || ""), status: String(t.status || "pending"), mark: TODO_MARK[t.status] || "○" }))
  }

  /** A fresh chat state (one panel). */
  function emptyState(meta) {
    return { sessionId: meta && meta.id || null, title: meta && meta.title || "New chat", busy: !!(meta && meta.busy), items: [], todos: [], permissions: [], forms: [], queued: [], current: null, thinking: null, error: "" }
  }

  /** Apply one BDCoder event to the chat state. Returns the same state object. */
  /** A live thought ends ("Thought for Ns") when the model starts answering or acting. */
  function endThought(state, ev) {
    const th = state.thinking
    if (!th) return
    th.live = false
    th.open = false // folds to "Thought for Ns"; only a click opens it again
    const end = Number(ev && ev.time) || Date.now()
    th.secs = Math.max(1, Math.round((end - (th.startedAt || end)) / 1000))
    state.thinking = null
  }
  function applyEvent(state, ev) {
    if (!ev || !state) return state
    const t = ev.type
    const tools = () => state.items.filter((i) => i.kind === "tool")
    if (t === "text.delta" || t === "tool.draft" || t === "tool.start" || t === "step.end" || t === "done" || t === "error" || t === "permission.ask" || t === "question.ask") endThought(state, ev)
    if (t === "run.start") { state.busy = true; state.error = "" }
    else if (t === "step.start") { endThought(state, ev); state.current = null }
    else if (t === "text.delta") {
      if (!state.current) { state.current = { kind: "assistant", text: "" }; state.items.push(state.current) }
      state.current.text += String(ev.delta || "")
    } else if (t === "text.reset") { if (state.current) state.current.text = "" }
    else if (t === "reasoning.delta") {
      if (!state.thinking) { state.thinking = { kind: "thinking", text: "", live: true, startedAt: Number(ev.time) || Date.now() }; state.items.push(state.thinking) }
      state.thinking.text += String(ev.delta || "")
    } else if (t === "tool.start") {
      state.current = null
      if (!tools().some((r) => r.id === ev.id)) state.items.push({ kind: "tool", id: ev.id, name: ev.name, args: ev.args || {}, status: "running", output: "" })
    } else if (t === "tool.end") {
      const row = tools().find((r) => r.id === ev.id)
      if (row) { row.status = ev.isError ? "error" : "done"; row.output = String(ev.output || ""); if (ev.autoApproved) row.autoApproved = true; if (ev.durationMs) row.durationMs = ev.durationMs }
    } else if (t === "permission.ask") {
      if (!state.permissions.some((p) => p.permissionId === ev.permissionId)) state.permissions.push({ ...ev, view: permissionView(ev) })
    } else if (t === "permission.replied" || t === "permission.lock") {
      state.permissions = state.permissions.filter((p) => p.permissionId !== ev.permissionId)
      if (t === "permission.lock") state.items.push({ kind: "notice", text: `Blocked by a lock: ${toolLabel(ev.tool)} ${ev.subject || ""}`.trim() })
    } else if (t === "question.ask") {
      if (ev.form && !state.forms.some((f) => f.id === ev.form.id)) state.forms.push(formView(ev.form))
    } else if (t === "question.replied" || t === "question.cancelled") {
      const id = ev.form && ev.form.id
      state.forms = state.forms.filter((f) => f.id !== id)
    } else if (t === "todo.update") state.todos = todoRows(ev.todos)
    else if (t === "prompt.queued") state.queued.push({ id: ev.pendingID, text: ev.text })
    else if (t === "prompts.attached") {
      for (const id of ev.ids || []) {
        const q = state.queued.find((x) => x.id === id)
        if (q) { state.items.push({ kind: "user", text: q.text }); state.queued = state.queued.filter((x) => x.id !== id) }
      }
    } else if (t === "notice" && ev.text) state.items.push({ kind: "notice", text: String(ev.text) })
    else if (t === "side.created") state.items.push({ kind: "notice", text: `New chat started: ${ev.title || ""}`.trim(), sessionId: ev.childId })
    else if (t === "side.working") state.items.push({ kind: "notice", text: `Working again: ${ev.title || ""}`.trim(), sessionId: ev.childId })
    else if (t === "side.finished") {
      // the latest news of that chat replaces its "working" line, at the bottom
      state.items = state.items.filter((i) => !(i.kind === "notice" && i.sessionId === ev.childId && /^Working again: /.test(i.text)))
      state.items.push({ kind: "notice", text: `${ev.status === "failed" ? "New session stopped" : "New session finished"}: ${ev.title || ""}${ev.summary ? ` - ${String(ev.summary).slice(0, 200)}` : ""}`, sessionId: ev.childId })
    }
    else if (t === "plan.mode") state.planMode = ev.on === true || ev.planMode === true
    else if (t === "style.changed") state.style = ev.style
    else if (t === "compaction.start") state.items.push({ kind: "compaction", text: "Compacting…", live: true })
    else if (t === "compaction.end") {
      const at = state.items.filter((i) => i.kind === "compaction" && i.live).pop()
      const failed = ev.committed === false || !!ev.error
      if (at) Object.assign(at, { live: false, text: failed ? "Not compacted" : "Compacted", summary: String(ev.summary || ev.text || ev.error || "") })
    }
    else if (t === "error") { state.error = String(ev.message || "Something went wrong."); state.items.push({ kind: "error", text: state.error }) }
    else if (t === "done") {
      state.busy = false; state.current = null
      for (const r of tools()) if (r.status === "running") r.status = ev.reason === "interrupted" ? "stopped" : "done"
      if (ev.reason === "interrupted") state.items.push({ kind: "notice", text: "Stopped." })
      state.permissions = []
    }
    return state
  }

  /** State from an `agent.open` answer (saved transcript + pending cards). */
  function stateFromSession(s) {
    const st = emptyState(s)
    // Saved thoughts come back folded ("Thought"), never as a live box.
    st.items = (s.items || []).map((i) => (i.kind === "thinking" ? { ...i, live: false, open: false } : { ...i }))
    st.todos = todoRows(s.todos)
    st.permissions = (s.permissions || []).map((p) => ({ ...p, view: permissionView(p) }))
    st.forms = (s.forms || []).map(formView)
    st.queued = (s.queued || []).slice()
    st.access = s.access; st.planMode = !!s.planMode; st.style = s.style; st.profile = s.profile
    return st
  }

  /** "Thinking" while live, then "Thought for 12s" (or "Thought" when the time is unknown). */
  function thoughtLabel(item) {
    if (item.live) return "Thinking"
    return item.secs ? `Thought ${W.seconds(item.secs)}` : "Thought"
  }

  /** A thought is one line until the user clicks it: "Thought for Ns", or the moving line while it is live. */
  function thoughtOpen(item) {
    return !!item && item.open === true
  }

  /** Mode chip label for the composer. */
  function modeLabel(access, planMode) {
    if (planMode) return "Plan mode"
    return { ask: "Ask", auto: "Auto", full: "Full Access" }[access] || "Ask"
  }

  /** Pull @mentions out of a message so the panel can show them as chips. */
  function mentions(text) {
    const out = []
    const re = /(^|\s)@(selection|diagnostics|[\w./\\-]+(?::\d+(?:-\d+)?)?)/g
    let m
    while ((m = re.exec(String(text || "")))) out.push(m[2])
    return out
  }

  return { escapeHtml, markdown, inline, thoughtLabel, thoughtOpen, rowLabel, rowSubtitle, rowParts, readRange, timelineBlocks, toolLabel, toolSubject, permissionView, formView, todoRows, emptyState, applyEvent, stateFromSession, modeLabel, mentions, TOOL_LABELS }
})
