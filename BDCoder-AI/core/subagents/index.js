"use strict"
/**
 * Subagents: spawn smaller agents inside a running session to do focused work
 * (research, reading, editing, running commands, calling MCP/plugin tools, ...).
 * Each subagent runs its own mini `runLoop` against the same LLM profile but
 * with a restricted tool set and its own system prompt. A parent agent can:
 *   - createSubagent(name, type, task)   -> returns { id, status }
 *   - listSubagents()                    -> all subagents + status
 *   - subagentStatus(id)                 -> "running" | "done" | "error"
 *   - subagentResult(id)                 -> final text once done
 *   - subagentStop(id)                   -> abort
 *
 * Subagents are scoped to a session: they live while the session is alive and
 * are dropped when the session is removed. They emit events on the session's
 * emit so the UI can show "subagent started / step / done" cards.
 */

const fs = require("fs")
const path = require("path")
const { newId } = require("../util")
const tools = require("../tools")
const profiles = require("../llm/profiles")
const { buildSystem } = require("../agent/prompt")
const { runLoop, repairHistory } = require("../agent/loop")
const workspaces = require("./workspace")
const snapshots = require("../store/snapshots")

// Helpers that only read never need a private copy.
const READ_ONLY_TYPES = new Set(["read", "web", "mcp", "plugin"])
const READ_ONLY_AGENTS = new Set(["explore", "plan", "scout", "architect"])

const DEFAULT_MAX_STEPS = 25

/** Built-in subagent tool profiles. Each profile picks which tools a subagent
 * of that type may use. */
const PROFILES = {
  web: {
    name: "Web Researcher",
    description: "Research the web and return a readable summary.",
    tools: ["webfetch", "websearch", "read", "write", "todowrite"],
    systemExtra: "You are a research assistant. Use websearch to find pages and webfetch to read them, then write a concise, well-sourced summary. Always cite URLs.",
  },
  read: {
    name: "Code Explorer",
    description: "Read and summarize files/directories in the workspace.",
    tools: ["read", "list", "grep", "glob", "write", "todowrite"],
    systemExtra: "You are a code-reading assistant. Inspect files and return clear summaries with file paths and line references. Do not edit anything unless asked.",
  },
  write: {
    name: "Coding Agent",
    description: "Create or edit files in the workspace.",
    tools: ["read", "list", "write", "edit", "multiedit", "apply_patch", "glob", "grep", "todowrite"],
    systemExtra: "You are a coding assistant. Create/edit files using read/write/edit. Run small checks only if explicitly asked.",
  },
  bash: {
    name: "Command Agent",
    description: "Run shell commands in the workspace.",
    tools: ["bash", "read", "list", "glob", "grep", "todowrite"],
    systemExtra: "You are a command-line assistant. Run commands with bash and report the output. Be careful with destructive commands.",
  },
  mcp: {
    name: "MCP Agent",
    description: "Call MCP server tools.",
    tools: ["mcp"],
    systemExtra: "You are an MCP tool-calling assistant. Use the available mcp__ tools to talk to connected MCP servers and report results.",
  },
  plugin: {
    name: "Plugin Agent",
    description: "Call plugin tools.",
    tools: ["plugin"],
    systemExtra: "You are a plugin tool-calling assistant. Use the available plugin__ tools and report results.",
  },
  general: {
    name: "General Agent",
    description: "General purpose subagent with all built-in tools.",
    tools: [...tools.ALL.map((t) => t.name)],
    systemExtra: "You are a general assistant. Use the available tools to complete the task and report results.",
  },
}

/**
 * V-02: pick which tools a subagent of `type` may use from the full engine
 * catalog (built-ins + MCP + plugins). `mcp` and `plugin` are PREFIX types:
 * they receive every tool whose name starts with mcp__ / plugin__ (a plain
 * name lookup could never match them, because tools.ALL has no such tools).
 */
function selectTools(type, list) {
  const all = Array.isArray(list) ? list : []
  if (type === "mcp") return all.filter((t) => t.name.startsWith("mcp__"))
  if (type === "plugin") return all.filter((t) => t.name.startsWith("plugin__"))
  const allowed = new Set(PROFILES[type] ? PROFILES[type].tools : [])
  return all.filter((t) => allowed.has(t.name))
}

// Tools behind each permission action: an agent that denies the whole action
// (and allows none of it back) is not offered those tools at all.
const ACTION_TOOLS = { bash: ["bash", "shellInput", "shellStop"], edit: ["edit", "multiedit", "apply_patch"], write: ["write"] }

/** Does a tool name match an entry of an agent's tools list ("mcp__*" = prefix). */
function toolMatches(name, pattern) {
  const p = String(pattern || "")
  return p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : name === p
}

/**
 * The tool list of one helper:
 *   - an agent definition with `tools` gets exactly those;
 *   - otherwise a legacy type (web, read, write, bash, mcp, plugin) keeps its set;
 *   - otherwise (general, or a definition without `tools`) every tool the
 *     parent has, including MCP, connector and media tools;
 *   - tools of an action the agent denies everywhere are left out.
 */
function agentCatalog(agent, all) {
  const def = agent.definition || null
  let list
  if (def && Array.isArray(def.tools) && def.tools.length) list = all.filter((t) => def.tools.some((p) => toolMatches(t.name, p)))
  else if (agent.type && agent.type !== "general" && PROFILES[agent.type]) list = selectTools(agent.type, all)
  else list = all
  const rules = Array.isArray(def && def.permissions) ? def.permissions : []
  const denied = new Set()
  for (const [action, names] of Object.entries(ACTION_TOOLS)) {
    const own = rules.filter((r) => r && r.action === action)
    const blocked = own.some((r) => r.effect === "deny" && (r.resource === "**" || r.resource === "*"))
    const anyAllowed = own.some((r) => r.effect === "allow" || r.effect === "ask")
    if (blocked && !anyAllowed) for (const n of names) denied.add(n)
  }
  return list.filter((t) => !denied.has(t.name))
}

/**
 * The main conversation so far, words only (no tool calls or output), newest
 * kept when it is long: what a "fork" helper reads before its task.
 */
function conversationDigest(messages, max = 8000) {
  const lines = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) continue
    const text = (Array.isArray(m.parts) ? m.parts : [])
      .filter((p) => p && p.type === "text" && typeof p.text === "string" && !p.synthetic && !p.subagentTask)
      .map((p) => p.text.trim()).filter(Boolean).join("\n")
    if (!text) continue
    lines.push(`${m.role === "user" ? "User" : "Assistant"}: ${text.length > 1500 ? text.slice(0, 1500) + " …" : text}`)
  }
  if (!lines.length) return ""
  let out = ""
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = lines[i] + "\n\n" + out
    if (next.length > max) break
    out = next
  }
  return "Context: the main conversation so far, for reference (your task follows after it).\n\n" + out.trim()
}

class SubAgentManager {
  constructor(engine, { maxParallel = 4 } = {}) {
    this.engine = engine
    this.agents = new Map()
    this.maxParallel = Math.max(1, Math.min(16, Math.floor(Number(maxParallel) || 4)))
  }

  /** Number of live children owned by one parent session. */
  activeCount(parentSessionId, exceptId = "") {
    let count = 0
    for (const agent of this.agents.values()) {
      if (agent.id !== exceptId && agent.sessionId === parentSessionId && agent.status === "running") count++
    }
    return count
  }

  _assertCapacity(parentSessionId, exceptId = "") {
    if (this.activeCount(parentSessionId, exceptId) >= this.maxParallel) {
      throw new Error(`Crew parallel limit reached (${this.maxParallel}). Wait for a running helper to finish or stop one before starting another.`)
    }
  }

  _public(a) {
    const durationMs = a.completedAt && a.startedAt ? Math.max(0, a.completedAt - a.startedAt) : 0
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      agent: a.agentId || a.type,
      task: a.task,
      status: a.status,
      result: a.result || "",
      error: a.error || "",
      sessionId: a.sessionId,
      childSessionId: a.childSessionId,
      background: a.background !== false,
      startedAt: a.startedAt || 0,
      completedAt: a.completedAt || 0,
      durationMs,
      ok: a.status === "done" ? true : a.status === "error" ? false : null,
      parentToolCallId: a.parentToolCallId || "",
      workspace: workspaceInfo(a),
    }
  }

  _fromChild(child) {
    if (!child || child.kind !== "subagent" || !child.agentId) return null
    const savedStatus = String(child.subagentStatus || "done")
    return {
      id: child.agentId,
      name: child.subagentName || child.title || "Subagent",
      type: child.subagentType || "general",
      agentId: child.subagentDefinition || child.subagentType || "general",
      task: child.subagentTask || "",
      status: savedStatus === "running" ? "error" : savedStatus,
      result: child.subagentResult || lastAssistantText(child) || "",
      error: savedStatus === "running" ? "Interrupted when the app stopped." : (child.subagentError || ""),
      sessionId: child.parentId,
      childSessionId: child.id,
      session: child,
      background: child.subagentBackground !== false,
      startedAt: child.subagentStartedAt || child.createdAt || 0,
      completedAt: child.subagentCompletedAt || child.updatedAt || 0,
      parentToolCallId: child.subagentParentToolCallId || "",
      workspaceState: child.crewWorkspace || null,
      progress: [],
      liveText: "",
      liveReasoning: "",
      ctl: null,
      done: Promise.resolve(),
      recovered: true,
    }
  }

  _get(id) {
    const live = this.agents.get(id)
    if (live) return live
    for (const row of this.engine.store.list({ includeSubagents: true })) {
      if (row.agentId !== id) continue
      const recovered = this._fromChild(this.engine.store.get(row.id))
      if (recovered) this.agents.set(id, recovered)
      return recovered
    }
    return null
  }

  /** Create a subagent inside a session. Returns its public descriptor. */
  create({ sessionId, name, type = "general", agent: requestedAgent, task, maxSteps, profile, model, context = "fresh", background = true, parentToolCallId = "", workspace = "auto" } = {}) {
    const parent = this.engine.store.get(sessionId)
    if (!parent) throw new Error("Session not found: " + sessionId)
    if (parent.kind === "subagent") throw new Error("Subagents cannot spawn nested subagents.")
    this._assertCapacity(parent.id)
    const agentId = String(requestedAgent || type || "general")
    const definition = typeof this.engine.getAgent === "function" ? this.engine.getAgent(agentId, parent.dir) : null
    const legacyType = PROFILES[type] ? type : PROFILES[agentId] ? agentId : "general"
    if (!definition && !PROFILES[legacyType]) throw new Error("Unknown subagent type/agent: " + agentId)
    // model: the parent may pick a model for this one helper ("provider/model").
    const wantedModel = typeof model === "string" && model.trim() ? model.trim() : ""
    if (wantedModel && typeof this.engine._profileTarget === "function" && !/^group[:/]|^fallback$/.test(wantedModel)) {
      let known = null
      try { known = this.engine._profileTarget(wantedModel) } catch {}
      if (!known) throw new Error(`Unknown model "${wantedModel}". Use a provider/model the user has set up, or leave model out to use the current one.`)
    }
    const subProfile = profile || wantedModel || definition?.model || (typeof this.engine._sessionTarget === "function" ? this.engine._sessionTarget(parent) : parent.profile)

    const id = newId("subagent")
    const ctl = new AbortController()
    const displayName = name || definition?.name || PROFILES[legacyType]?.name || `${legacyType}_agent`
    const startedAt = Date.now()

    // A helper that changes files works in its own copy of the project, so
    // parallel helpers never overwrite each other or the user's files.
    const wantsOwn = workspace === "isolated" || (workspace !== "shared" && this.engine.crewIsolation !== false &&
      !READ_ONLY_TYPES.has(legacyType) && !READ_ONLY_AGENTS.has(String(definition?.id || agentId)))
    let ws = null
    let wsNote = ""
    if (wantsOwn && parent.dir) {
      try { ws = workspaces.create({ dir: parent.dir, id, home: this.engine.home }) }
      catch (e) { wsNote = "Shared folder (a private copy could not be made: " + ((e && e.message) || e) + ")" }
    }

    const child = this.engine.store.create({
      dir: ws ? ws.cwd : parent.dir,
      profile: subProfile,
      title: `subagent: ${String(task || type).replace(/\s+/g, " ").trim().slice(0, 40) || type}`,
      kind: "subagent",
      parentId: parent.id,
      agentId: id,
    })
    child.subagentName = displayName
    child.subagentType = legacyType
    child.subagentDefinition = definition?.id || agentId
    child.subagentTask = String(task || "")
    child.subagentStatus = "running"
    child.subagentResult = ""
    child.subagentError = ""
    child.subagentBackground = background !== false
    child.subagentStartedAt = startedAt
    child.subagentParentToolCallId = String(parentToolCallId || "")
    if (ws) child.crewWorkspace = { ...ws, state: "open" }
    if (wsNote) child.crewWorkspaceNote = wsNote
    // The task is a real child-session message: the detail view can show it and
    // the model receives the same durable prompt after resume/restart.
    // context "fork": the helper also gets the main conversation so far (the
    // words only, no tool output), so the parent need not repeat everything.
    const forkText = context === "fork" ? conversationDigest(parent.messages) : ""
    child.subagentContext = forkText ? "fork" : "fresh"
    const taskParts = [{ type: "text", text: String(task || ""), subagentTask: true }]
    if (forkText) taskParts.unshift({ type: "text", text: forkText, subagentContext: true })
    child.messages.push({ role: "user", parts: taskParts })
    this.engine.store.save(child)

    const record = {
      id,
      name: displayName,
      type: legacyType,
      agentId: definition?.id || agentId,
      definition,
      task: String(task || ""),
      status: "running",
      result: "",
      error: "",
      sessionId: parent.id,
      childSessionId: child.id,
      session: child,
      profile: subProfile,
      maxSteps: maxSteps || definition?.steps || DEFAULT_MAX_STEPS,
      background: background !== false,
      startedAt,
      completedAt: 0,
      parentToolCallId: String(parentToolCallId || ""),
      workspaceState: child.crewWorkspace || null,
      workspaceNote: wsNote,
      progress: [],
      liveText: "",
      liveReasoning: "",
      ctl,
      done: null,
    }
    this.agents.set(id, record)
    record.done = this._run(record)
    return {
      ...this._public(record),
      sessionID: child.id,
      notice: `Subagent "${displayName}" is ${record.background ? "working in the background" : "running"}. Open its row to watch progress. You will be notified when it finishes.`,
    }
  }

  list(sessionId) {
    const out = new Map()
    for (const a of this.agents.values()) {
      if (sessionId && a.sessionId !== sessionId) continue
      out.set(a.id, this._public(a))
    }
    for (const row of this.engine.store.list({ includeSubagents: true })) {
      if (row.kind !== "subagent" || !row.agentId || out.has(row.agentId)) continue
      const a = this._fromChild(this.engine.store.get(row.id))
      if (!a || (sessionId && a.sessionId !== sessionId)) continue
      this.agents.set(a.id, a)
      out.set(a.id, this._public(a))
    }
    return [...out.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
  }

  status(id) {
    const a = this._get(id)
    if (!a) return null
    return this._public(a)
  }

  result(id) {
    const a = this._get(id)
    if (!a) return null
    return this._public(a)
  }

  details(id) {
    const a = this._get(id)
    if (!a) return null
    return { ...this._public(a), progress: a.progress || [], liveText: a.liveText || "", liveReasoning: a.liveReasoning || "" }
  }

  takeResults(parentSessionId) {
    const results = []
    for (const item of this.list(parentSessionId)) {
      if (item.status === "running") continue
      const a = this._get(item.id)
      if (!a || a.session.subagentResultDeliveredAt) continue
      const publicResult = this._public(a)
      results.push({ id: a.id, name: a.name, status: a.status, ok: publicResult.ok, result: a.result, error: a.error, durationMs: publicResult.durationMs })
      a.session.subagentResultDeliveredAt = Date.now()
      this.engine.store.save(a.session)
    }
    return results
  }

  async wait(id) {
    const a = this._get(id)
    if (!a) return null
    await a.done
    return this.result(id)
  }

  resume(id, text, { maxSteps } = {}) {
    const a = this._get(id)
    if (!a) throw new Error(`No subagent found with id: ${id}`)
    if (a.status === "running") throw new Error("Subagent is already running.")
    this._assertCapacity(a.sessionId, a.id)
    if (!a.definition && typeof this.engine.getAgent === "function") a.definition = this.engine.getAgent(a.agentId, a.session.dir)
    if (a.recovered && !a.profile) a.profile = a.definition?.model || a.session.profile
    a.ctl = new AbortController()
    a.status = "running"
    a.error = ""
    a.result = ""
    a.startedAt = Date.now()
    a.completedAt = 0
    a.maxSteps = maxSteps || a.maxSteps || DEFAULT_MAX_STEPS
    a.session.messages.push({ role: "user", parts: [{ type: "text", text: String(text || ""), subagentFollowup: true }] })
    a.session.subagentStatus = "running"
    a.session.subagentError = ""
    a.session.subagentStartedAt = a.startedAt
    a.session.subagentCompletedAt = 0
    a.session.subagentDurationMs = 0
    delete a.session.subagentResultDeliveredAt
    this.engine.store.save(a.session)
    this._event(a, { type: "subagent.resume", text: String(text || "") })
    a.done = this._run(a)
    return this._public(a)
  }

  /** What a helper changed in its own workspace (summary + diff). */
  workspaceChanges(id, { withDiff = true } = {}) {
    const a = this._get(id)
    if (!a) throw new Error("No helper found with id: " + id)
    const ws = a.workspaceState
    if (!ws) return { id, mode: "shared", files: [], diff: "", note: a.workspaceNote || a.session?.crewWorkspaceNote || "This helper worked in the shared project folder." }
    if (ws.state !== "open") return { id, mode: ws.mode, state: ws.state, files: ws.changes || [], diff: "", note: "Already " + ws.state + "." }
    const files = workspaces.changes(ws)
    return { id, mode: ws.mode, state: ws.state, files, diff: withDiff ? workspaces.diff(ws) : "" }
  }

  /** Apply a finished helper's changes to the real project (three-way, never silent overwrites). */
  mergeWorkspace(id, { only } = {}) {
    const a = this._get(id)
    if (!a) throw new Error("No helper found with id: " + id)
    if (a.status === "running") throw new Error("This helper is still working. Wait for it to finish (or stop it) before merging.")
    const ws = a.workspaceState
    if (!ws || ws.state !== "open") throw new Error(ws ? "This helper's workspace was already " + ws.state + "." : "This helper worked in the shared folder; there is nothing to merge.")
    const parent = this.engine.store.get(a.sessionId)
    const ctx = { session: parent, engine: this.engine }
    const result = workspaces.merge(ws, { only, beforeWrite: (abs) => snapshots.capture(ctx, abs) })
    const leftOver = only ? workspaces.changes(ws).filter((r) => !only.includes(r.path)) : []
    if (!leftOver.length) {
      try { workspaces.remove(ws) } catch {}
      ws.state = "merged"
    }
    ws.merge = { ...result, at: Date.now() }
    a.session.crewWorkspace = ws
    this.engine.store.save(a.session)
    this._event(a, { type: "subagent.workspace", state: ws.state, merge: ws.merge })
    return { id, state: ws.state, ...result, remaining: leftOver.map((r) => r.path) }
  }

  /** Throw away a helper's private workspace. The project is not touched. */
  discardWorkspace(id) {
    const a = this._get(id)
    if (!a) throw new Error("No helper found with id: " + id)
    if (a.status === "running") throw new Error("This helper is still working. Stop it first, then discard its workspace.")
    const ws = a.workspaceState
    if (!ws || ws.state !== "open") return { id, state: ws ? ws.state : "shared" }
    try { workspaces.remove(ws) } catch {}
    ws.state = "discarded"
    a.session.crewWorkspace = ws
    this.engine.store.save(a.session)
    this._event(a, { type: "subagent.workspace", state: ws.state })
    return { id, state: ws.state }
  }

  /** Remove every open workspace of a parent session (used when the chat is deleted). */
  cleanupWorkspaces(parentSessionId) {
    for (const row of this.engine.store.list({ includeSubagents: true })) {
      if (row.parentId !== parentSessionId) continue
      const child = this.engine.store.get(row.id)
      const ws = child && child.crewWorkspace
      if (ws && ws.state === "open") { try { workspaces.remove(ws) } catch {} }
    }
  }

  stop(id) {
    const a = this._get(id)
    if (!a || a.status !== "running" || !a.ctl) return false
    a.ctl.abort()
    return true
  }

  _event(agent, ev) {
    const clean = { ...ev, time: Date.now() }
    if (clean.screenshot?.data) clean.screenshot = { ...clean.screenshot, data: "" }
    if (typeof clean.output === "string" && clean.output.length > 12000) clean.output = clean.output.slice(0, 12000) + "\n[truncated]"
    agent.progress.push(clean)
    if (agent.progress.length > 500) agent.progress.splice(0, agent.progress.length - 500)
    try {
      this.engine._emit(agent.sessionId, { ...ev, subagentId: agent.id, subagentSessionId: agent.childSessionId, subagentName: agent.name, agentType: agent.type, agentId: agent.agentId, subagentBackground: agent.background, parentToolCallId: agent.parentToolCallId })
    } catch {}
  }

  _persist(agent) {
    const child = agent.session
    child.subagentStatus = agent.status
    child.subagentResult = agent.result
    child.subagentError = agent.error
    child.subagentCompletedAt = agent.completedAt
    child.subagentDurationMs = agent.completedAt && agent.startedAt ? Math.max(0, agent.completedAt - agent.startedAt) : 0
    this.engine.store.save(child)
  }

  _publishResult(agent) {
    // Do not rewrite the parent from a child process. The parent consumes this
    // persisted child result at its next prompt/resume safe boundary.
    if (!agent.background) {
      agent.session.subagentResultDeliveredAt = Date.now()
      this.engine.store.save(agent.session)
    }
    const result = this._public(agent)
    this._event(agent, { type: "subagent.result", status: agent.status, ok: result.ok, durationMs: result.durationMs, result: agent.result, error: agent.error })
  }

  /** Internal: run the subagent's isolated loop. */
  async _run(agent) {
    const store = this.engine.store
    const session = agent.session

    try {
      this._event(agent, { type: "subagent.start", name: agent.name, agentType: agent.type, task: agent.task })
      // Resolve the model exactly like the main agent does: a profile id, an exact
      // "provider/model" key (e.g. vibecoder/vibecoder/free) or a Fallback group.
      const profileObj = typeof agent.profile === "string"
        ? (typeof this.engine._profileTarget === "function" ? this.engine._profileTarget(agent.profile) : profiles.getProfile(agent.profile, this.engine.home))
        : agent.profile
      if (!profileObj || typeof profileObj !== "object" || (!profileObj.format && !profileObj.group)) {
        throw new Error(`Subagent model profile is missing a valid format (profile: ${typeof agent.profile === "string" ? agent.profile : "object"})`)
      }
      const apiKey = typeof this.engine._profileKey === "function" ? this.engine._profileKey(profileObj) : profiles.getKey(profileObj, this.engine.home)
      const extraTools = () => {
        const builtin = [...tools.ALL]
        let ext = []
        try {
          if (this.engine.extraTools) ext = this.engine.extraTools(session.dir)
        } catch {}
        const seen = new Map()
        for (const t of [...builtin, ...ext]) if (t && t.name) seen.set(t.name, t)
        // Hard depth=1: no child catalog ever contains the spawn tool. Children
        // also never own the user's attention: questions belong to the parent.
        // Crew review/merge tools belong to the parent that started the helpers.
        return agentCatalog(agent, [...seen.values()]).filter((tool) => tool.name !== "subagent" && tool.name !== "question" && tool.name !== "new_session" && tool.name !== "plan_enter" && tool.name !== "plan_exit" && !/^crew/.test(tool.name))
      }
      const system = buildSystem({
        agentName: agent.name,
        cwd: session.dir,
        model: profileObj.model,
        home: this.engine?.home,
        extra:
          "You are a SUBAGENT spawned by the parent agent. Your only job is: " +
          agent.task +
          "\n\n" +
          PROFILES[agent.type].systemExtra +
          (agent.definition?.system ? `\n\n${agent.definition.system}` : "") +
          (agent.workspaceState && agent.workspaceState.state === "open"
            ? "\n\nYOUR OWN WORKSPACE: you work in a private copy of the project at " + agent.workspaceState.cwd + " (it mirrors " + (agent.workspaceState.source || "the project") + "). Use paths relative to your working directory and change files only here — never write into the original project folder. The parent agent reviews and merges your work."
            : "") +
          "\n\nWhen you are finished, write a short final summary and stop. Do not ask the user for permission; the parent agent owns the session.",
      })

      const emitSubagent = (ev) => {
        if (ev?.type === "text.delta" && typeof ev.delta === "string") agent.liveText += ev.delta
        if (ev?.type === "reasoning.delta" && typeof ev.delta === "string") agent.liveReasoning += ev.delta
        if (ev?.type === "tool.start") { agent.liveText = ""; agent.liveReasoning = "" }
        this._event(agent, ev)
      }
      const parentSession = this.engine.store.get(agent.sessionId)
      let parentAgentRules = []
      try {
        const parentAgent = parentSession?.agent ? this.engine.getAgent(parentSession.agent, parentSession.dir) : null
        if (parentAgent && Array.isArray(parentAgent.rules)) parentAgentRules = parentAgent.rules
      } catch {}
      await runLoop({
        session,
        store,
        profile: profileObj,
        apiKey,
        emit: emitSubagent,
        signal: agent.ctl.signal,
        // Reuse the session's actual permission policy, plus the parent's saved
        // "always" approvals. Prompts still surface on the parent session.
        askPermission: this.engine._ask(session, agent.ctl.signal, (ev) => this._event(agent, ev), this.engine.store.get(agent.sessionId), agent.definition?.rules || [], parentAgentRules),
        agentName: agent.name,
        extraSystem: system,
        maxSteps: agent.maxSteps,
        // The helper's own, complete tool list (not built-ins + extras), so a
        // read-only agent never even sees edit, write or shell tools.
        toolCatalog: extraTools,
        waitExtraTools: null,
        isOrphan: () => agent.ctl.signal.aborted,
        engine: this.engine,
      })
      agent.status = agent.ctl.signal.aborted ? "error" : "done"
      agent.result = lastAssistantText(session) || agent.liveText || "(no text produced)"
      if (agent.ctl.signal.aborted && !agent.error) agent.error = "Stopped by user."
    } catch (e) {
      agent.status = "error"
      agent.error = (e && e.message) || String(e)
      this._event(agent, { type: "subagent.error", error: agent.error })
    } finally {
      // Whatever happened (done, failed or stopped): report the helper's changes,
      // or delete its workspace at once when it changed nothing.
      const own = agent.workspaceState
      if (own && own.state === "open") {
        try {
          const rows = workspaces.changes(own)
          own.changes = rows
          if (rows.length) {
            const list = rows.slice(0, 12).map((r) => r.status + " " + r.path).join(", ") + (rows.length > 12 ? ", …" : "")
            agent.result = (agent.result || "") + "\n\n[Own workspace: " + rows.length + " file" + (rows.length === 1 ? "" : "s") + " changed — " + list + ". Nothing is in the project yet: review with crewChanges, then crewMerge to apply or crewDiscard to drop.]"
          } else {
            try { workspaces.remove(own) } catch {}
            own.state = "unchanged"
          }
        } catch (e) { own.changesError = (e && e.message) || String(e) }
        agent.session.crewWorkspace = own
      }
      agent.completedAt = Date.now()
      agent.liveText = ""
      agent.liveReasoning = ""
      this._persist(agent)
      this._event(agent, { type: "subagent.end", status: agent.status, result: agent.result, error: agent.error })
      this._publishResult(agent)
    }
  }
}

function workspaceInfo(a) {
  const ws = a.workspaceState
  const note = a.workspaceNote || (a.session && a.session.crewWorkspaceNote) || ""
  if (!ws) return note ? { mode: "shared", note } : { mode: "shared" }
  return {
    mode: ws.mode,
    state: ws.state,
    branch: ws.branch || "",
    path: ws.cwd,
    changed: Array.isArray(ws.changes) ? ws.changes.length : null,
    files: Array.isArray(ws.changes) ? ws.changes.slice(0, 50) : [],
    ...(ws.merge ? { merge: { applied: ws.merge.applied.length, conflicts: ws.merge.conflicts, kept: ws.merge.kept } } : {}),
  }
}

function lastAssistantText(session) {
  for (let i = (session?.messages?.length || 0) - 1; i >= 0; i--) {
    const message = session.messages[i]
    if (message?.role !== "assistant") continue
    const text = (message.parts || []).filter((part) => part.type === "text").map((part) => String(part.text || "")).join("\n").trim()
    if (text) return text
  }
  return ""
}

module.exports = { SubAgentManager, PROFILES, selectTools, agentCatalog, conversationDigest }
