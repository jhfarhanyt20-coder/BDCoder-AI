"use strict"
const { envGet } = require("./env")
// Browser actions one site approval covers (see replyPermission).
const BROWSER_SITE_ACTIONS = ["navigate", "click", "fill", "press", "scroll"]
const fs = require("fs")
const path = require("path")
const { SessionStore } = require("./store/sessions")
const profiles = require("./llm/profiles")
const groups = require("./llm/groups")
const { DEFAULT_RULES, normalizeRules } = require("./perm/rules")
const { rememberRule, rememberLabel } = require("./perm/remember")
const { runLoop, repairHistory } = require("./agent/loop")
const compaction = require("./agent/compaction")
const agents = require("./agents")
const config = require("./config")
const { buildSystem } = require("./agent/prompt")
const snapshots = require("./store/snapshots")
const tools = require("./tools")
const jobs = require("./jobs")
const recall = require("./agent/recall")
const { quietNote: shellQuietNote } = require("./tools/shell")
const { McpManager } = require("./mcp")
const { SubAgentManager } = require("./subagents")
const forms = require("./forms")
const { ExtensionManager } = require("./harness/extensions")
const { loadLocks, isLocked } = require("./harness/locks")
const { combineRules, decideWithSource } = require("./harness/guard")
const recipes = require("./harness/recipes")
const trust = require("./harness/trust")
const { Trail, shouldTrail } = require("./harness/trail")
const { newId, homeDir } = require("./util")
const schedules = require("./schedules")
const blueprint = require("./perm/blueprint")
const autoRisk = require("./perm/auto")
const bridge = require("./bridge")
// Preserve callers that bind individual Engine methods to a lightweight host;
// real engines additionally resolve exact provider/model session keys.
const targetProfile = (engine, id) => typeof engine._profileTarget === "function"
  ? engine._profileTarget(id)
  : profiles.getProfile(id, engine.home)
const targetKey = (engine, profile) => typeof engine._profileKey === "function"
  ? engine._profileKey(profile)
  : profiles.getKey(profile, engine.home)

class Engine {
  /**
   * @param {{home?:string, agentName?:string, permission?:"ask"|"allow"|"deny", rules?:Array, extraSystem?:string, crewMaxParallel?:number}} opts
   * permission: what to do when a rule says "ask" and nobody answers: "ask" = emit permission.ask and wait.
   */
  constructor(opts = {}) {
    this.home = opts.home || homeDir()
    this.store = new SessionStore(this.home)
    this.agentName = opts.agentName || "BDCoder AI"
    this.permissionMode = opts.permission || "ask"
    this.extraSystem = opts.extraSystem || ""
    let user = []
    try {
      user = JSON.parse(fs.readFileSync(path.join(this.home, "rules.json"), "utf8"))
    } catch {}
    // V-08: normalize both rule shapes at load time; last match still wins.
    this.rules = [...DEFAULT_RULES, ...normalizeRules(user), ...normalizeRules(opts.rules)]
    // async, ONE background PowerShell call total: upgrades pre-encryption
    // auth.json and warms the key cache - the UI hot path never spawns.
    profiles.migrateAuthKeys(this.home)
    this.listeners = new Set()
    this.eventInstance = newId("event")
    this.eventSequence = 0
    this.trail = new Trail({ home: this.home })
    // Clear command output left by chats deleted in older versions, once, after start-up.
    const pruneTimer = setTimeout(() => { try { jobs.pruneOrphanOutput(this.home) } catch {} }, 15000)
    if (pruneTimer && typeof pruneTimer.unref === "function") pruneTimer.unref()
    this.pending = new Map()
    this.tether = null // Tether editor bridge (startTether)
    // V-10: interactive questions the agent is waiting on (formID -> form).
    this.forms = new Map()
    this.runs = new Map()
    this.shellResumeTimers = new Map()
    this.shellResumeRunning = new Set()
    this.mcp = new McpManager({ home: this.home })
    this.extensions = new ExtensionManager({ home: this.home })
    this._mcpSync = null // in-flight connect promise (dedupe)
    this.crewMaxParallel = Math.max(1, Math.min(16, Math.floor(Number(opts.crewMaxParallel) || 4)))
    this.subagents = new SubAgentManager(this, { maxParallel: this.crewMaxParallel })
    // Helpers that change files get their own workspace (git worktree or copy).
    this.crewIsolation = opts.crewIsolation !== false
    this.subagentsEnabled = opts.subagentsEnabled !== false // on by default
    // Computer Use (Windows): off unless the host turns it on (the desktop app
    // does, from Settings → Computer Use). The executor starts on first use.
    this.computerUse = { enabled: opts.computerUse === true, askRisky: true }
    this.computer = null
    this.computerHooks = null
    // Connectors: signed-in accounts the agent can work with (shared by app and CLI).
    this.connectors = {}
    try {
      const { createGitHub } = require("./connectors/github")
      this.connectors.github = createGitHub({ home: this.home, onChange: (status) => { try { this._emit(null, { type: "connector.changed", connector: status }) } catch {} } })
    } catch {}
    try {
      const { createFacebook } = require("./connectors/facebook")
      this.connectors.facebook = createFacebook({ home: this.home, onChange: (status) => { try { this._emit(null, { type: "connector.changed", connector: status }) } catch {} } })
    } catch {}
    // Schedules (shared by app and CLI): ~/.bdcoder/schedules.json. The timer only
    // runs after the host calls startScheduler(); a run's Facebook approval is
    // kept here per session and dropped when that run ends.
    this.scheduleStore = new schedules.ScheduleStore(this.home)
    this.scheduleGrants = new Map()
    this.scheduler = null
    this.scheduleDefaultProfile = typeof opts.scheduleDefaultProfile === "function" ? opts.scheduleDefaultProfile : null
    // V-07 convenience API: engine.agents.list(dir) / engine.agents.get(id, dir)
    this.agents = {
      list: (dir, listOpts) => this.listAgents(dir, listOpts),
      get: (id, dir) => this.getAgent(id, dir),
    }
  }

  /** The helpers the model can start, with when to use each (built-in + the user's agents). */
  _subagentMenu(dir) {
    let list = []
    try { list = this.listAgents(dir).filter((a) => a.mode === "subagent" || a.mode === "all") } catch {}
    const rows = list.slice(0, 24).map((a) => {
      const tools = Array.isArray(a.tools) && a.tools.length ? ` Tools: ${a.tools.join(", ")}.` : " Tools: all."
      return `- ${a.id} (${a.name}): ${String(a.description || "").replace(/\s+/g, " ").slice(0, 200)}${tools}`
    })
    return rows.length ? "\n\nAgents you can start (agent: <id>):\n" + rows.join("\n") : ""
  }
  subagentTool(dir) {
    return {
      name: "subagent",
      description:
        "Run a focused subagent in its own visible child session. By default this waits and returns the final result inline; set background:true to keep the main agent moving while the user watches the child progress. " +
        "Use one when a job is self-contained and would otherwise fill this conversation with searching or reading; do small lookups yourself. " +
        "Start several in ONE reply when their jobs are independent: they run at the same time. " +
        "A helper starts with no memory of this conversation: write a complete brief (goal, what you already know or ruled out, files to look at, what to report). " +
        "Use context: \"fork\" only when the brief would otherwise have to retell much of the conversation. " +
        "Its final report comes back to you, not to the user: pass on what matters, and check its claims before you rely on them. " +
        "Helpers that change files work in their OWN workspace (a git worktree or a private copy), so several can work in parallel without overwriting each other: split a big job into independent parts, start one background helper per part, and when they finish review each with crewChanges, apply with crewMerge (fix any marked conflicts) or drop with crewDiscard, then run the tests once on the combined result." +
        this._subagentMenu(dir),
      parameters: {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: ["general", "web", "read", "write", "bash", "mcp", "plugin"],
            description: "Kind of subagent",
          },
          agent: { type: "string", description: "Agent definition id (for example explore or general). Overrides type while type remains backward-compatible." },
          task: { type: "string", description: "What the subagent should accomplish" },
          name: { type: "string", description: "Optional name" },
          maxSteps: { type: "integer", description: "Max steps, default 25" },
          background: { type: "boolean", description: "true = return immediately; false/default = wait and return the final result" },
          workspace: { type: "string", enum: ["auto", "isolated", "shared"], description: "auto (default): helpers that change files work in their own copy of the project (git worktree or copy) and you merge their work with crewMerge; read-only helpers share the folder. shared = edit the project folder directly." },
          context: { type: "string", enum: ["fresh", "fork"], description: "fresh (default): the helper knows only your brief. fork: it also reads this conversation so far (words only, no tool output)." },
          model: { type: "string", description: "Optional provider/model for this helper only (for example a faster model for simple searching). Leave out to use the current model." },
        },
        required: ["task"],
      },
      perm: (a) => ({ tool: "subagent", subject: String(a.agent || a.type || "general") }),
      paths: () => [],
      run: async (a, c) => {
        const r = this.subagents.create({
          sessionId: c.session && c.session.id,
          name: a.name,
          type: a.type,
          agent: a.agent,
          task: a.task,
          maxSteps: a.maxSteps,
          model: typeof a.model === "string" ? a.model : "",
          context: a.context === "fork" ? "fork" : "fresh",
          background: a.background === true,
          parentToolCallId: c.toolCallId,
          workspace: ["isolated", "shared"].includes(a.workspace) ? a.workspace : "auto",
        })
        if (c.stats) Object.assign(c.stats, {
          subagentId: r.id,
          subagentSessionId: r.childSessionId || r.sessionID,
          subagentName: r.name,
          subagentType: r.type,
          subagentAgent: r.agent,
          subagentTask: r.task,
          subagentStatus: r.status,
          background: r.background,
          parentToolCallId: r.parentToolCallId || c.toolCallId,
        })
        const id = r.id
        const name = r.name || a.name || a.agent || a.type || "subagent"
        if (a.background !== true) {
          const onAbort = () => this.subagents.stop(id)
          c.signal?.addEventListener("abort", onAbort, { once: true })
          let final
          try { final = await this.subagents.wait(id) }
          finally { c.signal?.removeEventListener("abort", onAbort) }
          if (!final) throw new Error(`Subagent "${id}" disappeared before returning a result.`)
          if (c.stats) Object.assign(c.stats, { subagentStatus: final.status, subagentResult: final.result, subagentError: final.error, completedAt: final.completedAt })
          if (final.status === "error") throw new Error(`Subagent "${name}" failed: ${final.error || "unknown error"}`)
          return `Subagent "${name}" completed.\n\n${final.result}`
        }
        const parts = [
          `Subagent "${name}" started (id: ${id}). It runs in the background.`,
          "",
          r.notice ||
            `The subagent is working in the background (sessionID: ${id}). You will be notified automatically when it finishes. ` +
              "DO NOT sleep, poll for progress, ask the subagent for status, or duplicate this subagent's work; " +
              "avoid working with the same files or topics it is using. " +
              "Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.",
          "",
          "Its final result will be attached automatically and shown in the clickable subagent row.",
        ]
        return parts.join("\n")
      },
    }
  }

  /**
   * User extensions for a workspace: MCP tools (connect in the background,
   * never block a prompt) + plugin tools (loaded fresh, cheap).
   */
  extraTools(directory) {
    if (!this._mcpSync) {
      const p = this.mcp.sync(directory).finally(() => {
        if (this._mcpSync === p) this._mcpSync = null
      })
      this._mcpSync = p
      p.catch(() => {})
    }
    let pl = []
    try {
      pl = this.extensions.toolObjects(directory)
    } catch {}
    const ex = [...this.mcp.toolObjects(), ...this.mcp.resourceToolObjects(), ...pl]
    if (this.subagentsEnabled) {
      ex.push(this.subagentTool(directory))
      // Review / merge / discard what helpers did in their own workspaces.
      try { ex.push(...require("./tools/crew").ALL) } catch {}
    }
    // Computer Use: screen/mouse/keyboard tools are offered to the model only
    // while the setting is on (the tools also refuse when it is off).
    if (this.computerUse && this.computerUse.enabled === true && process.platform === "win32") {
      try { ex.push(...require("./tools/computer").ALL) } catch {}
    }
    // The agent's own product guide (answers questions about BDCoder itself).
    try { ex.push(...require("./tools/bdcoderhelp").ALL) } catch {}
    // Video / audio tools appear only while a provider of that format is set up.
    try { ex.push(...require("./tools/media").available(this)) } catch {}
    // Connector tools appear only while that account is signed in.
    try { if (this.connectors && this.connectors.github && this.connectors.github.connected()) ex.push(...require("./tools/github").ALL) } catch {}
    try { if (this.connectors && this.connectors.facebook && this.connectors.facebook.connected()) ex.push(...require("./tools/facebook").ALL) } catch {}
    return ex
  }

  on(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  _emit(sessionId, ev) {
    // Stream and subscription clients may receive the same event through both
    // transports. An additive ID lets them deduplicate without losing deltas.
    const full = { ...ev, eventID: ev.eventID || `${this.eventInstance}-${++this.eventSequence}`, sessionId, time: Date.now() }
    for (const l of this.listeners) {
      try {
        l(full)
      } catch {}
    }
    // Durable audit trail: only low-frequency, useful checkpoints. A logging
    // failure must never affect the run, so Trail.append() swallows errors.
    if (shouldTrail(full)) this.trail.append(sessionId, full)
    try { this.extensions.event(full) } catch {}
    try { this._watchSide(sessionId, full) } catch {}
    // Computer Use ends with the task: let go of keys/buttons, forget where the
    // mouse was left, and tell the host (badge off, app window back).
    if (full.type === "done" && this.computer) {
      if (typeof this.computer.reset === "function") this.computer.reset()
      else this.computer.lastCursor = null
      this.computer.releaseAll().catch(() => {})
      try { if (this.computerHooks && typeof this.computerHooks.end === "function") this.computerHooks.end({ sessionId, reason: full.reason }) } catch {}
    }
    return full
  }

  /**
   * A chat that was split off keeps reporting: whenever work happens in it again
   * (a new message there, a background command that ended), the chat it came from
   * hears that it is working and how it ended. The first run reports by itself.
   */
  _watchSide(sessionId, ev) {
    if (!["text.delta", "tool.start", "error", "done"].includes(ev.type)) return
    this._sides = this._sides || new Map()
    if (!this._sides.has(sessionId)) {
      const s = this.store.get(sessionId)
      this._sides.set(sessionId, s && s.sideOf && s.sideOf.id ? { parentId: s.sideOf.id, run: null } : null)
    }
    const side = this._sides.get(sessionId)
    if (!side || side.first) return
    if (!side.run) {
      if (ev.type === "done") return
      side.run = { text: "", failed: "" }
      const s = this.store.get(sessionId)
      if (this.store.get(side.parentId)) this._emit(side.parentId, { type: "side.working", childId: sessionId, title: (s && s.title) || "" })
    }
    const run = side.run
    if (ev.type === "text.delta") run.text = (run.text + String(ev.delta || "")).slice(-4000)
    else if (ev.type === "tool.start") run.text = ""
    else if (ev.type === "error") run.failed = String(ev.message || "The run failed.")
    else {
      side.run = null
      const failed = run.failed || (ev.reason === "interrupted" ? "Stopped before it finished." : ev.reason === "error" ? "The run failed." : "")
      const s = this.store.get(sessionId)
      this._reportSide(side.parentId, sessionId, (s && s.title) || "", failed, run.text, true)
    }
  }
  /** Saves the latest note of a split-off chat in the chat it came from, and announces it. */
  _reportSide(parentId, childId, title, failed, text, again) {
    const summary = (failed || String(text || "").replace(/\s+/g, " ").trim() || "Done.").slice(0, 400)
    const status = failed ? "failed" : "ok"
    const at = Date.now()
    try {
      const p = this.store.get(parentId)
      if (!p) return { status, summary }
      p.sideNotes = [...(Array.isArray(p.sideNotes) ? p.sideNotes.filter((n) => n && n.id !== childId) : []), { id: childId, title, status, summary, at }].slice(-20)
      this.store.save(p)
    } catch {}
    this._emit(parentId, { type: "side.finished", childId, title, status, summary, at, ...(again ? { again: true } : {}) })
    return { status, summary }
  }

  /** Read the persisted audit trail for a session (oldest first). */
  getTrail(sessionId, limit = 200) {
    return this.trail.read(sessionId, limit)
  }

  // ---- profiles / auth ----
  listProfiles() {
    return profiles.listProfiles(this.home).map((p) => ({ ...p, hasKey: profiles.hasKey(p, this.home) }))
  }
  upsertProfile(p) {
    return profiles.upsertProfile(p, this.home)
  }
  setKey(id, key) {
    profiles.setKey(id, key, this.home)
  }

  // ---- agents (V-07) ----
  listAgents(dir, { includeHidden = false } = {}) {
    return agents.listAgents({ home: this.home, dir }).filter((agent) => includeHidden || !agent.hidden)
  }
  getAgent(id, dir) {
    return agents.getAgent(id, { home: this.home, dir })
  }

  // ---- sessions ----
  createSession({ dir, profile, title, agent } = {}) {
    targetProfile(this, profile)
    const session = this.store.create({ dir, profile, title })
    if (agent) {
      const found = this.getAgent(agent, session.dir)
      if (!found) throw new Error(`Unknown agent "${agent}". Add <dir>/.vibe/agents/${agent}.md or ${this.home}/agents/${agent}.md`)
      session.agent = found.id
      this.store.save(session)
    }
    return session
  }
  listSessions(q) {
    return this.store.list(q)
  }
  getSession(id) {
    return this.store.get(id)
  }
  renameSession(id, title) {
    return this.store.rename(id, title)
  }

  /* ---- Blueprint (hard plan mode) and access modes ---- */
  /**
   * Turn Blueprint (plan mode) on or off for a chat. It is saved on the session,
   * so it survives a restart; the app shows it as a chip and the CLI as /plan.
   */
  setPlanMode(id, on, meta = {}) {
    const s = this.store.get(id)
    if (!s) throw new Error("Session not found.")
    if (s.parentId) throw new Error("Plan mode belongs to the main chat, not a helper.")
    const want = on === true
    if (want) s.planMode = true
    else delete s.planMode
    this.store.save(s)
    this.trail.append(s.id, { type: "plan.mode", on: want, by: String(meta.by || "user") })
    this._emit(s.id, { type: "plan.mode", on: want, by: String(meta.by || "user"), ...(meta.reason ? { reason: String(meta.reason) } : {}) })
    return { sessionId: s.id, planMode: want }
  }
  /** Is this chat (or the chat a helper works for) in Blueprint mode? */
  planModeOn(session) {
    if (!session) return false
    if (session.planMode === true) return true
    const parentId = session.parentId
    if (!parentId) return false
    try { return this.store.get(parentId)?.planMode === true } catch { return false }
  }
  /** Why a tool call is refused in Blueprint mode, or "" when it may run. */
  planRefusal(session, toolName, args) {
    if (!this.planModeOn(session)) return ""
    return blueprint.refusal(toolName, args, { getAgent: (agentId) => this.getAgent(agentId, session.dir) })
  }
  /**
   * Answer style of a chat (core/styles.js): "default" removes it. Saved on the
   * session; helpers follow the style of the chat they work for.
   */
  setOutputStyle(id, style) {
    const s = this.store.get(id)
    if (!s) throw new Error("Session not found.")
    const styles = require("./styles")
    const want = styles.cleanId(style) || "default"
    if (want !== "default" && !styles.findStyle(want, { home: this.home, dir: s.dir })) throw new Error(`Unknown answer style "${style}". Styles: ${styles.listStyles({ home: this.home, dir: s.dir }).map((x) => x.id).join(", ")}`)
    if (want === "default") delete s.outputStyle
    else s.outputStyle = want
    this.store.save(s)
    this._emit(s.id, { type: "style.changed", style: want })
    return { sessionId: s.id, style: want }
  }
  outputStyleOf(session) {
    if (!session) return "default"
    if (session.outputStyle) return session.outputStyle
    if (!session.parentId) return "default"
    try { return this.store.get(session.parentId)?.outputStyle || "default" } catch { return "default" }
  }
  outputStyleText(session) {
    const id = this.outputStyleOf(session)
    if (id === "default") return ""
    try { return require("./styles").systemText(id, { home: this.home, dir: session.dir }) } catch { return "" }
  }
  /** The system note added while Blueprint mode is on (empty otherwise). */
  planModeText(session) {
    return this.planModeOn(session) ? blueprint.SYSTEM_NOTE : ""
  }
  /**
   * Access mode of a chat: "ask" (default), "auto" (rule check approves
   * low-risk calls) or "full". Saved on the session; helpers and new sessions
   * started from it inherit it.
   */
  setAccessMode(id, mode) {
    const s = this.store.get(id)
    if (!s) throw new Error("Session not found.")
    const m = String(mode || "ask").toLowerCase()
    if (!["ask", "auto", "full"].includes(m)) throw new Error("Access mode must be ask, auto or full.")
    if (m === "full") s.fullAccess = true
    else delete s.fullAccess
    if (m === "auto") s.autoAccess = true
    else delete s.autoAccess
    this.store.save(s)
    return { sessionId: s.id, access: m }
  }
  accessMode(session) {
    return session?.fullAccess === true ? "full" : session?.autoAccess === true ? "auto" : "ask"
  }
  removeSession(id) {
    // A deleted session must stop immediately: a graceful interrupt lets the run
    // keep saving the session (its finally block rewrites the JSON file), which
    // made deletions reappear. forceStop marks the run orphaned so its late
    // events and saves are ignored; the session store also tombstones the id as a
    // second line of defence.
    if (this.runs.has(id)) this.forceStop(id)
    // Private Crew workspaces of this chat are deleted with it.
    try { this.subagents.cleanupWorkspaces(id) } catch {}
    // V-01: child sessions are hidden from list(), so they must be removed here
    // or they would leak on disk for ever.
    try {
      for (const child of this.store.list({ includeSubagents: true })) {
        if (child.parentId === id) {
          if (this.runs.has(child.id)) this.forceStop(child.id)
          this.store.remove(child.id)
          this.trail.remove(child.id)
          try { jobs.removeSessionOutput(child.id, this.home) } catch {}
        }
      }
    } catch {}
    this.store.remove(id)
    snapshots.remove(this.home, id)
    this.trail.remove(id)
    // Its saved command output goes too (a still-running command keeps its folder).
    try { jobs.removeSessionOutput(id, this.home) } catch {}
  }
  /** model: the exact model of that provider this chat uses, whatever another chat picks later. */
  switchModel(id, profile, model) {
    targetProfile(this, profile)
    const s = this.store.get(id)
    s.profile = profile
    if (model) s.modelPick = String(model)
    else delete s.modelPick
    s.usage.lastInput = 0
    this.store.save(s)
    return s
  }
  /**
   * Drop the failed turn: remove the user message (messageID = "msg-<index>" from
   * the history) plus everything after it, so a retry can resend without duplicating.
   */
  revertSession(id, messageID) {
    if (this.runs.has(id)) throw new Error("Session is busy - stop the current run first.")
    const s = this.store.get(id)
    const i = Number(/^(?:msg|cmp)-(\d+)$/.exec(String(messageID || ""))?.[1])
    if (!Number.isInteger(i) || i < 0 || i >= s.messages.length) throw new Error("This message is no longer in the session.")
    if (s.messages[i].role !== "user") throw new Error("Can only revert to a user message.")
    s.messages = s.messages.slice(0, i)
    s.updatedAt = Date.now()
    this.store.save(s)
    snapshots.clearRedo(this.home, id)
    return s
  }

  /**
   * Undo the agent's FILE changes. By messageID ("msg-<index>" of a user message)
   * or, with no messageID, the most recent turn that changed files. Restores the
   * original content (deleting files the agent created) and also drops the
   * conversation from that user message on, like revertSession.
   * Shell side effects (sed -i, formatters, git) are not captured.
   */
  undoSession(id, messageID) {
    if (this.runs.has(id)) throw new Error("Session is busy - stop the current run first.")
    const s = this.store.get(id)
    let turn = null
    let cut = -1
    if (messageID) {
      const i = Number(/^(?:msg|cmp)-(\d+)$/.exec(String(messageID))?.[1])
      if (!Number.isInteger(i) || i < 0 || i >= s.messages.length || s.messages[i].role !== "user") throw new Error("Pick a user message to undo from.")
      turn = s.messages[i].turn
      if (!Number.isInteger(turn)) throw new Error("This message has no file snapshot (it predates undo support).")
      cut = i
    } else {
      const snaps = snapshots.list(this.home, id)
      if (!snaps.length) throw new Error("Nothing to undo: the agent has not changed any files in this session.")
      turn = snaps[0].turn
      cut = s.messages.findIndex((m) => m.role === "user" && m.turn === turn)
    }
    const droppedMessages = cut >= 0 ? s.messages.slice(cut) : []
    const result = snapshots.undo(this.home, id, turn)
    let dropped = 0
    if (cut >= 0) {
      dropped = s.messages.length - cut
      s.messages = s.messages.slice(0, cut)
      s.updatedAt = Date.now()
      this.store.save(s)
    }
    snapshots.attachRedo(this.home, id, result.redoId, { messageIndex: cut, messages: droppedMessages })
    return { ...result, messagesDropped: dropped }
  }
  listSnapshots(id) {
    return snapshots.list(this.home, id)
  }
  listStepSnapshots(id) {
    return snapshots.listSteps(this.home, id)
  }
  previewSnapshot(id, options) {
    this.store.get(id) // validate session ownership/existence first
    return snapshots.preview(this.home, id, options)
  }
  listRedo(id) {
    this.store.get(id)
    return snapshots.listRedo(this.home, id)
  }
  undoStepSession(id, turn, step) {
    if (this.runs.has(id)) throw new Error("Session is busy - stop the current run first.")
    const s = this.store.get(id)
    const selectedTurn = Number(turn)
    const selectedStep = Number(step)
    if (!Number.isInteger(selectedTurn) || !Number.isInteger(selectedStep) || selectedStep < 1) throw new Error("Choose a valid turn and step to rewind.")
    const start = s.messages.findIndex((message) => message.role === "user" && message.turn === selectedTurn)
    let cut = -1
    if (start >= 0) cut = s.messages.findIndex((message, index) => index > start && Number(message.step) >= selectedStep)
    const droppedMessages = cut >= 0 ? s.messages.slice(cut) : []
    const result = snapshots.undoStep(this.home, id, selectedTurn, selectedStep)
    if (!result.steps.length) throw new Error("Nothing to rewind for that step.")
    if (cut >= 0) {
      s.messages = s.messages.slice(0, cut)
      s.updatedAt = Date.now()
      this.store.save(s)
    }
    snapshots.attachRedo(this.home, id, result.redoId, { messageIndex: cut, messages: droppedMessages })
    return { ...result, messagesDropped: droppedMessages.length }
  }
  redoSession(id) {
    if (this.runs.has(id)) throw new Error("Session is busy - stop the current run first.")
    const s = this.store.get(id)
    const pending = snapshots.peekRedo(this.home, id)
    if (!pending) throw new Error("Nothing to redo.")
    const index = Number(pending.meta?.messageIndex)
    if (Number.isInteger(index) && index >= 0 && s.messages.length !== index) {
      throw new Error("Cannot redo because the session history changed after rewind.")
    }
    const result = snapshots.redo(this.home, id)
    const messages = Array.isArray(result.meta?.messages) ? result.meta.messages : []
    if (Number.isInteger(index) && index >= 0 && messages.length) s.messages.splice(index, 0, ...messages)
    if (messages.length) {
      s.updatedAt = Date.now()
      this.store.save(s)
    }
    const { meta, ...publicResult } = result
    return { ...publicResult, messagesRestored: messages.length }
  }

  // ---- permissions ----
  /**
   * `inherits` lets a child run (subagent) keep the parent session's approvals:
   * rules are matched against engine rules + inherited rules + own rules, while
   * a new "always" approval is still stored on `session` (the run that asked).
   */
  _ask(session, signal, emit, inherits = null, agentRules = [], parentAgentRules = []) {
    return (perm) => {
      const tool = String(perm?.tool ?? "")
      // V-10: asking the user a question is itself the interaction; a
      // permission prompt on top of it would be a second, pointless click.
      if (tool === "question") return true
      // Blueprint: entering plan mode only restricts the agent, and leaving it
      // is the plan card itself (the user approves there): no extra prompt.
      if (tool === "plan_enter" || tool === "plan_exit") return true
      const subject = perm?.subject == null ? "" : perm.subject
      const neverPersist = !!perm?.neverPersist
      // A critical prompt (risky Computer Use action) is never auto-approved by
      // the desktop's Full Access mode: the user must click it.
      const critical = perm?.critical === true
      // Hard locks are checked before every other rule. They are not a prompt
      // and cannot be lifted by a saved "always allow" approval.
      const locks = loadLocks({ home: this.home, dir: session && session.dir })
      if (isLocked(locks, tool, subject)) {
        const event = { type: "permission.lock", tool, subject: String(subject) }
        if (perm && typeof perm === "object") perm.locked = true
        if (typeof emit === "function") emit(event)
        else this._emit(session && session.id, event)
        return false
      }
      // V-07: an agent definition's rules sit last, so a "deny" in a read-only
      // agent cannot be overridden by an older "always allow" approval.
      const layers = combineRules({
        project: this.rules,
        inherited: inherits?.rules || [],
        session: session.rules || [],
        parentAgent: Array.isArray(parentAgentRules) ? parentAgentRules : [],
        agent: Array.isArray(agentRules) ? agentRules : [],
        // Parent deny rules sit after the child agent so a helper cannot
        // re-enable a tool the parent agent is forbidden to use.
        ...(normalizeRules(parentAgentRules).some((rule) => rule.action === "deny")
          ? { parentAgentDeny: normalizeRules(parentAgentRules).filter((rule) => rule.action === "deny") }
          : {}),
      })
      const decision = decideWithSource(layers, tool, subject)
      // Dynamic shell syntax must not ride an allow-list prefix. Keep an
      // explicit user denial, but downgrade an automatic allow to a prompt.
      const action = perm?.forceAsk === true && decision.action === "allow" ? "ask" : decision.action
      // precheck: report what the rules decide without prompting or logging.
      // A compound shell command checks every segment this way first, then
      // shows ONE prompt for the whole command instead of one per segment.
      if (perm && perm.precheck === true) return action
      const source = decision.source
      // Durable audit: which layer decided, without leaking the subject value.
      this.trail.append(session && session.id, {
        type: "permission.decision",
        tool,
        subject: String(subject),
        action,
        source,
      })
      if (action === "allow") return true
      if (action === "deny") return false
      // A scheduled Facebook post the user approved when saving the schedule:
      // only that run's own session, only that Page, that exact text and those
      // images, each once. Every other critical prompt still waits for the user.
      if (critical && tool === "facebook" && session && this.scheduleGrants && this.scheduleGrants.has(session.id)) {
        if (schedules.grantAllows(this.scheduleGrants.get(session.id), perm && perm.facebook)) {
          this.trail.append(session.id, { type: "permission.decision", tool, subject: String(subject), action: "allow", source: "schedule-approval" })
          return true
        }
      }
      // Full Access (the app sets it on the chat; a helper inherits it from its
      // parent chat): every remaining prompt is approved, including commands with
      // $( ) / { } blocks and tools outside the five basic actions. Hard locks,
      // deny rules and critical prompts above/below still apply.
      const fullAccess = this.permissionMode === "allow" || session?.fullAccess === true || inherits?.fullAccess === true
      if (fullAccess && !critical) return true
      // Auto access: a fast rule check approves low-risk calls (reads, edits
      // inside the project, ordinary build/test/git commands); anything risky
      // or unknown falls through to the normal prompt. Locks, deny rules and
      // critical prompts never get here as an allow.
      const autoAccess = session?.autoAccess === true || inherits?.autoAccess === true
      if (autoAccess && !critical && this.permissionMode !== "deny") {
        const segments = tool === "bash" && Array.isArray(perm?.persistAs) && perm.persistAs.length ? perm.persistAs.map(String) : null
        const risk = autoRisk.assess({ tool, subject, cwd: session && session.dir, perm: perm && typeof perm === "object" ? perm : {}, segments, made: require("./perm/deletes").madeIn(session) })
        if (risk.allow) {
          this.trail.append(session && session.id, { type: "permission.decision", tool, subject: String(subject), action: "allow", source: "auto", reason: risk.reason })
          if (perm && typeof perm === "object") perm.autoApproved = true
          return true
        }
      }
      if (this.permissionMode === "deny") return false
      if (signal.aborted) return false // the run was stopped: never wait for an answer nobody can give
      // One prompt per thing: when the model sends two calls for the same tool and
      // subject at once (two edits of one file), the second waits for the answer
      // to the prompt already on screen instead of showing a duplicate.
      if (!critical) {
        for (const p of this.pending.values()) {
          if (p.session === session && p.tool === tool && String(p.subject) === String(subject) && !p.critical) {
            return new Promise((resolve) => {
              const follower = { resolve }
              p.followers = p.followers || []
              p.followers.push(follower)
              signal.addEventListener("abort", () => {
                const i = p.followers.indexOf(follower)
                if (i >= 0) { p.followers.splice(i, 1); resolve(false) }
              }, { once: true })
            })
          }
        }
      }
      const permissionId = newId("perm")
      return new Promise((resolve) => {
        const persistAs = Array.isArray(perm?.persistAs) ? perm.persistAs.map(String).filter(Boolean) : null
        // What "Always allow" would remember, so the prompt can show it.
        const remembers = !neverPersist && tool === "bash" ? (persistAs && persistAs.length ? persistAs : [String(subject)]).map(rememberLabel) : null
        this.pending.set(permissionId, { resolve, session, inherits, tool, subject, neverPersist, ...(persistAs && persistAs.length ? { persistAs } : {}), ...(remembers ? { remembers } : {}), ...(critical ? { critical: true } : {}) })
        signal.addEventListener("abort", () => this.replyPermission(permissionId, "deny"), { once: true })
        // Tether: an attached editor shows the proposed edit in its diff view;
        // Accept/Reject there answers this same prompt (the card still works).
        const diff = this._tetherDiff(session, tool, perm)
        if (diff) {
          this.pending.get(permissionId).diff = diff
          diff.promise.then((r) => { if (r && this.pending.has(permissionId)) { diff.answered = true; this.replyPermission(permissionId, r.accepted ? "once" : "deny", { via: "editor" }) } })
        }
        emit({ type: "permission.ask", permissionId, tool, subject, ...(remembers ? { remembers } : {}), ...(critical ? { critical: true } : {}), ...(diff ? { editorDiff: true } : {}) })
      })
    }
  }
  // ---- Tether: editor bridge (core/bridge, ide/PROTOCOL.md) ----
  /** Start the local editor bridge (127.0.0.1, random port, token in <home>/ide/<port>.json). */
  async startTether({ workspaces = [] } = {}) {
    if (envGet("TETHER") === "off") return { running: false, disabled: true, editors: [] }
    if (!this.tether) {
      let version = ""
      try { version = require("../package.json").version } catch {}
      this.tether = new bridge.TetherServer({
        home: this.home, workspaces, version,
        onEvent: (ev) => this._emit(null, { ...ev, status: this.tether ? this.tetherStatus() : undefined }),
        // Agent channel: an editor may run chats on this engine (BDCODER_TETHER_AGENT=off turns it off).
        agent: envGet("TETHER_AGENT") === "off" ? null : (peer, info) => require("./bridge/agent").attachAgent(peer, { engine: this, info }),
      })
    } else this.tether.setWorkspaces([...this.tether.workspaces, ...workspaces])
    return this.tether.start().then(() => this.tetherStatus())
  }
  /** The phone remote (core/remote): made on first use, off until the user turns it on. */
  phoneRemote() {
    if (!this.remote) this.remote = new (require("./remote/server").RemoteServer)(this)
    return this.remote
  }
  stopTether() { if (this.tether) { try { this.tether.stop() } catch {} ; this.tether = null } return { running: false, editors: [] } }
  tetherStatus() {
    const st = this.tether ? this.tether.status() : { running: false, editors: [] }
    return { ...st, label: bridge.statusLabel(st) }
  }
  tetherAttach(editorId) { if (!this.tether) throw new Error("Tether is not running."); return this.tether.attach(editorId) }
  tetherOpenFile(file, line, dir) { return this.tether ? this.tether.openFile(file, line, dir) : false }
  tetherShowMessage(text, level, dir) { return this.tether ? this.tether.showMessage(text, level, dir) : false }
  _tetherDiff(session, tool, perm) {
    if (!this.tether || !bridge.DIFF_TOOLS.has(tool) || !perm || typeof perm.preview !== "function") return null
    if (!this.tether.editorFor(session && session.dir)) return null
    let pv
    try { pv = perm.preview() } catch { return null }
    if (!pv || !pv.file || pv.before === pv.after) return null
    return this.tether.openDiff({ file: pv.file, before: pv.before, after: pv.after, dir: session && session.dir, tool })
  }
  /** decision: "once" | "always" | "deny" */
  // (browser site prompts: any allow covers the whole site in this chat)
  replyPermission(permissionId, decision, meta = {}) {
    const p = this.pending.get(permissionId)
    if (!p) return false
    this.pending.delete(permissionId)
    // Answered on the card: close the editor's diff view for it.
    if (p.diff && !p.diff.answered) { try { p.diff.cancel() } catch {} }
    if (decision === "always" && !p.neverPersist) {
      // V-04: tools that declare neverPersist (e.g. browser.evaluate runs
      // arbitrary JS in the user's page) never save an "always" allow rule.
      const exact = !["edit", "write"].includes(p.tool)
      // A combined shell prompt saves one exact rule per segment that needed
      // asking, the same rules separate prompts would have saved.
      // Shell commands from a known family (git commit, npm run build, ...)
      // are remembered as that family; anything else exactly (core/perm/remember.js).
      if (p.tool === "bash") {
        for (const s of p.persistAs || [String(p.subject)]) {
          const rule = rememberRule(s)
          const dup = p.session.rules.some((r) => r.tool === "bash" && r.action === "allow" && r.pattern === rule.pattern && !!r.prefix === !!rule.prefix)
          if (!dup) p.session.rules.push(rule)
        }
      } else p.session.rules.push({ tool: p.tool, pattern: exact ? p.subject : "*", exact, action: "allow" })
      this.store.save(p.session)
    }
    // The browser asks once per site: allowing one action on a site (once or
    // always) lets the agent open pages, click, type, press keys and scroll on
    // that same site for the rest of this chat. A new site asks again; risky
    // clicks (pay, delete...), scripts and passwords keep their own prompts.
    const site = p.tool === "browser" && !p.neverPersist && !p.critical && decision !== "deny" ? /^(navigate|click|fill|press|scroll) (\S+)$/.exec(String(p.subject)) : null
    if (site) {
      for (const act of BROWSER_SITE_ACTIONS) {
        const pattern = `${act} ${site[2]}`
        if (!p.session.rules.some((r) => r.tool === "browser" && r.action === "allow" && r.pattern === pattern)) p.session.rules.push({ tool: "browser", pattern, exact: true, action: "allow" })
      }
      this.store.save(p.session)
    }
    this._emit(p.inherits?.id || p.session.parentId || p.session.id, {
      type: "permission.replied", permissionId, decision, tool: p.tool,
      ...(meta && meta.via === "editor" ? { via: "editor" } : {}),
      ...(p.session.kind === "subagent" ? { subagentId: p.session.agentId, subagentSessionId: p.session.id, subagentName: p.session.subagentName } : {}),
    })
    p.resolve(decision !== "deny")
    for (const f of p.followers || []) f.resolve(decision !== "deny")
    return true
  }

  // ---- V-10: interactive questions (the `question` tool) ----
  /**
   * Ask the user one or more questions and wait for the answer. Resolves with
   * an ordered `answers` array (string[] per question) or `null` when the user
   * dismissed the form or the run was stopped.
   */
  askQuestions({ session, questions, signal, emit }) {
    const normalized = forms.normalizeQuestions(questions)
    const id = newId("form")
    const form = forms.formPayload(session.id, id, normalized)
    const send = typeof emit === "function" ? emit : (ev) => this._emit(session.id, ev)
    return new Promise((resolve) => {
      const entry = { id, sessionID: session.id, questions: normalized, form, resolve, emit: send, cleanup: null }
      this.forms.set(id, entry)
      const onAbort = () => {
        if (!this.forms.delete(id)) return
        send({ type: "question.cancelled", form, message: "The run was stopped." })
        resolve(null)
      }
      entry.cleanup = () => {
        try {
          signal?.removeEventListener?.("abort", onAbort)
        } catch {}
      }
      if (signal) {
        if (signal.aborted) return onAbort()
        signal.addEventListener("abort", onAbort, { once: true })
      }
      send({ type: "question.ask", form })
    })
  }
  /** Pending session/Crew questions, newest last. Omit ID to list every session. */
  listForms(sessionID) {
    return [...this.forms.values()]
      .filter((entry) => {
        if (!sessionID || entry.sessionID === sessionID) return true
        try { return this.store.get(entry.sessionID).parentId === sessionID } catch { return false }
      })
      .map((entry) => entry.form)
  }
  /** Answer a pending form. Returns false when it is no longer pending. */
  replyForm(formID, answer) {
    const entry = this.forms.get(formID)
    if (!entry) return false
    this.forms.delete(formID)
    entry.cleanup?.()
    const answers = forms.answerValues(entry.questions, answer)
    entry.emit({ type: "question.replied", form: entry.form, answers })
    entry.resolve(answers)
    return true
  }
  /** Dismiss a pending form (the agent continues without an answer). */
  cancelForm(formID, message = "User dismissed the question") {
    const entry = this.forms.get(formID)
    if (!entry) return false
    this.forms.delete(formID)
    entry.cleanup?.()
    entry.emit({ type: "question.cancelled", form: entry.form, message })
    entry.resolve(null)
    return true
  }

  // ---- running ----
  queuePrompt(id, item) {
    const run = this.runs.get(id)
    if (!run || run.signal.aborted) throw new Error("Session is not running.")
    const files = (Array.isArray(item?.files) ? item.files : []).filter((file) => file?.data && String(file.mime || "").startsWith("image/")).map((file) => ({ mime: file.mime, data: file.data }))
    if (!item?.id || (!String(item.text || "").trim() && !files.length)) throw new Error("A pending message needs an ID and text or attachments.")
    const session = this.store.get(id)
    if (session.messages.some((message) => message.pendingID === item.id)) return { queued: false, attached: true }
    const pending = Array.isArray(session.pendingPrompts) ? session.pendingPrompts : []
    if (!pending.some((entry) => entry.id === item.id)) {
      session.pendingPrompts = [...pending, { id: item.id, text: String(item.text || ""), files }]
      try { this.store.save(session) } catch (error) { session.pendingPrompts = pending; throw error }
    }
    if (typeof this._readSoon === "function") this._readSoon(id, item.id)
    return { queued: true }
  }
  /**
   * A message waits for the running tool. A long shell command would keep it
   * waiting for minutes: after a short grace the command moves to the background
   * (it keeps running and reports back by itself) and the agent reads the message.
   */
  _readSoon(id, promptID, ms = 3000) {
    const run = this.runs.get(id)
    const timer = setTimeout(() => {
      try {
        if (!run || this.runs.get(id) !== run || run.signal.aborted) return
        const waiting = this.store.get(id).pendingPrompts || []
        if (!waiting.some((entry) => entry.id === promptID)) return
        for (const shell of this.listShells(id)) if (shell.status === "running" && !shell.backgrounded) this.backgroundShell(id, shell.id)
      } catch {}
    }, ms)
    timer.unref?.()
  }

  interrupt(id) {
    const c = this.runs.get(id)
    if (!c) return
    c.abort()
    // Safety net: a run that is stuck somewhere that cannot be aborted (a hung
    // child process, a dead socket, ...) must never keep the session "busy"
    // for ever - that is what produced "The previous run could not be stopped".
    if (!c.killTimer) {
      c.killTimer = setTimeout(() => {
        if (this.runs.get(id) === c) this.forceStop(id)
      }, 5000)
      if (c.killTimer.unref) c.killTimer.unref()
    }
  }
  /**
   * Release a session whose run did not stop after abort(): the old run is
   * marked orphaned (its late events / writes are ignored), listeners get a
   * normal "interrupted" ending and the session is free for the next prompt.
   */
  forceStop(id) {
    const c = this.runs.get(id)
    if (!c) return false
    try {
      c.abort()
    } catch {}
    for (const [pid, p] of [...this.pending]) if (p.session && p.session.id === id) this.replyPermission(pid, "deny")
    // V-10: a dead run must not leave an answerable question card behind.
    for (const form of [...this.forms.values()]) if (form.sessionID === id) this.cancelForm(form.id, "The run was stopped.")
    this._emit(id, { type: "done", reason: "interrupted" })
    c.orphaned = true
    if (c.killTimer) clearTimeout(c.killTimer)
    this.runs.delete(id)
    if (c.kick) c.kick()
    return true
  }
  /** Stop the current run (if any) and resolve once the session is free. Always frees it. */
  async stop(id, graceMs = 4000) {
    if (!this.runs.has(id)) return true
    this.interrupt(id)
    const until = Date.now() + graceMs
    while (this.runs.has(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    if (this.runs.has(id)) this.forceStop(id)
    return !this.runs.has(id)
  }
  /** Wait (bounded, abortable) for MCP servers that are still connecting. */
  _waitMcp(signal, ms = 4000) {
    const p = this._mcpSync
    if (!p) return Promise.resolve()
    return new Promise((resolve) => {
      let t = null
      const done = () => {
        clearTimeout(t)
        if (signal) signal.removeEventListener("abort", done)
        resolve()
      }
      t = setTimeout(done, ms)
      if (signal) {
        if (signal.aborted) return done()
        signal.addEventListener("abort", done, { once: true })
      }
      p.then(done, done)
    })
  }
  isBusy(id) {
    return this.runs.has(id)
  }

  /* ---- schedules (run a task by itself at a set time) ---- */
  _schedules() {
    if (!this.scheduler) {
      this.scheduler = schedules.createScheduler({
        store: this.scheduleStore,
        execute: (s, o) => this._runSchedule(s, o),
        emit: (ev) => { try { this._emit(ev.sessionId || null, ev) } catch {} },
      })
    }
    return this.scheduler
  }
  /** Start the 30-second schedule timer (and catch up on missed runs once). */
  startScheduler(opts = {}) {
    if (typeof opts.defaultProfile === "function") this.scheduleDefaultProfile = opts.defaultProfile
    const sch = this._schedules()
    sch.startTimer({ firstDelayMs: opts.firstDelayMs == null ? 3000 : opts.firstDelayMs })
    return { active: true }
  }
  stopScheduler() { if (this.scheduler) this.scheduler.stopTimer(); return { active: false } }
  schedulesList() {
    const sch = this.scheduler
    // `running` on disk can be left by a crashed process: trust it only while
    // another live process holds the run (this process knows its own runs).
    const otherLive = (r) => { if (!r || !Number.isInteger(r.pid) || r.pid === process.pid) return false; try { process.kill(r.pid, 0); return true } catch (e) { return !!e && e.code === "EPERM" } }
    return this.scheduleStore.list().map((s) => ({ ...schedules.view(s), running: !!(sch && sch.isRunning(s.id)) || otherLive(s.running) }))
  }
  scheduleGet(id) { return schedules.view(this.scheduleStore.get(id)) }
  scheduleSave(input = {}, { approve = false } = {}) { const v = schedules.view(this.scheduleStore.save(input, { approve: approve === true })); this._armSchedules(); return v }
  /** A saved or switched-on schedule due within 30 s starts on time, not at the next check. */
  _armSchedules() { try { if (this.scheduler && this.scheduler.active) this.scheduler.armExact() } catch {} }
  scheduleDelete(id) { return this.scheduleStore.remove(id) }
  scheduleToggle(id, enabled) { const v = schedules.view(this.scheduleStore.setEnabled(id, enabled !== false)); this._armSchedules(); return v }
  scheduleHistory(id) { return this.scheduleStore.history(id) }
  /** Run a schedule now. wait=true resolves when the run ended (CLI). */
  async scheduleRun(id, { wait = false } = {}) {
    const p = this._schedules().runNow(id)
    if (wait) return p
    p.catch(() => {})
    return { started: true, id: String(id) }
  }
  _scheduleProfile(s) {
    if (s.model) return s.model
    if (this.scheduleDefaultProfile) { try { const p = this.scheduleDefaultProfile(); if (p) return p } catch {} }
    const ready = this.listProfiles().find((p) => !p.disabled && !p.derivedFrom && (p.hasKey || p.noAuth))
    if (!ready) throw new Error("No model is ready. Add a provider (or pick a model for this schedule) first.")
    return ready.id
  }
  /** One scheduled run: a new chat in the schedule's folder, its prompt, its access mode. */
  async _runSchedule(s, { late = false, manual = false } = {}) {
    const blocker = schedules.runBlocker(s, { connectors: this.connectors })
    if (blocker) return { status: "failed", summary: blocker }
    let session
    try {
      const profile = this._scheduleProfile(s)
      session = this.createSession({ dir: s.dir, profile, title: `⏰ ${s.name}` })
    } catch (e) {
      return { status: "failed", summary: `Could not start: ${e.message}` }
    }
    session.schedule = { id: s.id, name: s.name, kind: s.kind, ...(late ? { late: true } : {}) }
    if (s.access === "full") session.fullAccess = true
    else if (s.access === "auto") session.autoAccess = true
    this.store.save(session)
    if (s.kind === "facebook_post") this.scheduleGrants.set(session.id, schedules.facebookGrant(s))
    this._emit(session.id, { type: "schedule.started", scheduleId: s.id, name: s.name, kind: s.kind, late: !!late, manual: !!manual, directory: s.dir, title: session.title })
    let failed = ""
    let reason = ""
    let text = ""
    let waited = false
    let grant = null
    try {
      for await (const ev of this.prompt(session.id, schedules.runPrompt(s), { summaryModel: "session" })) {
        if (!ev || ev.sessionId !== session.id) continue
        if (ev.type === "text.delta") text = (text + String(ev.delta || "")).slice(-4000)
        else if (ev.type === "tool.start") text = ""
        else if (ev.type === "error") failed = String(ev.message || "The run failed.")
        else if (ev.type === "done") reason = String(ev.reason || "")
        else if (ev.type === "permission.ask") {
          waited = true
          this._schedules().markWaiting(s.id, { sessionId: session.id, tool: ev.tool })
          this._emit(session.id, { type: "schedule.waiting", scheduleId: s.id, name: s.name, tool: ev.tool, subject: ev.subject })
        } else if (ev.type === "permission.replied" && waited) this._schedules().clearWaiting(s.id)
      }
    } catch (e) {
      failed = String((e && e.message) || e)
    } finally {
      grant = this.scheduleGrants.get(session.id) || null
      this.scheduleGrants.delete(session.id)
    }
    const said = text.replace(/\s+/g, " ").trim()
    if (!failed && reason === "interrupted") failed = "Stopped before it finished."
    if (!failed && reason === "error") failed = "The run failed."
    if (!failed && s.kind === "facebook_post" && grant && grant.posted === 0) failed = "The agent finished without posting the approved post."
    return failed
      ? { status: "failed", sessionId: session.id, summary: failed.slice(0, 300), waited }
      : { status: "ok", sessionId: session.id, summary: (said || "Done.").slice(0, 300), waited }
  }

  /* ---- side sessions (a separate task moved into its own new chat) ---- */
  /**
   * The user chose "New session" on the agent's offer: open a new chat in the
   * same folder with the same model and access, give it the brief and let it
   * run on its own. The parent chat gets a note when it ends.
   */
  startSideSession({ parentId, title, brief, profile } = {}) {
    const parent = this.store.get(parentId)
    if (!parent) throw new Error("The current chat was not found.")
    const task = String(brief || "").trim()
    if (!task) throw new Error("The new session needs a brief: what to do and what done looks like.")
    const name = String(title || "").replace(/\s+/g, " ").trim().slice(0, 80) || "New session"
    const session = this.createSession({ dir: parent.dir, profile: profile || parent.profile, title: name })
    session.sideOf = { id: parent.id, title: parent.title || "" }
    if (parent.fullAccess === true) session.fullAccess = true
    if (parent.autoAccess === true) session.autoAccess = true
    if (parent.agent) session.agent = parent.agent
    this.store.save(session)
    this._sides = this._sides || new Map()
    const side = { parentId: parent.id, run: null, first: true }
    this._sides.set(session.id, side)
    this._emit(session.id, { type: "side.started", parentId: parent.id, title: name, directory: session.dir })
    this._emit(parent.id, { type: "side.created", childId: session.id, title: name, directory: session.dir })
    const run = (async () => {
      let text = ""
      let failed = ""
      let reason = ""
      try {
        for await (const ev of this.prompt(session.id, task, { summaryModel: "session" })) {
          if (!ev || ev.sessionId !== session.id) continue
          if (ev.type === "text.delta") text = (text + String(ev.delta || "")).slice(-4000)
          else if (ev.type === "tool.start") text = ""
          else if (ev.type === "error") failed = String(ev.message || "The run failed.")
          else if (ev.type === "done") reason = String(ev.reason || "")
        }
      } catch (e) {
        failed = String((e && e.message) || e)
      }
      if (!failed && reason === "interrupted") failed = "Stopped before it finished."
      if (!failed && reason === "error") failed = "The run failed."
      side.first = false
      return this._reportSide(parent.id, session.id, name, failed, text)
    })()
    run.catch(() => {})
    return { id: session.id, title: name, directory: session.dir }
  }

  /* ---- shell jobs (background commands) ---- */
  /** All shell jobs of a session (running + recently finished). */
  listShells(id) {
    return jobs.list(id)
  }
  shellOutput(shellID, max) {
    return jobs.output(shellID, max)
  }
  /** One shell job, scoped to the session that owns it. */
  getShell(id, shellID) {
    const job = jobs.get(shellID)
    if (!job) return undefined
    if (job.sessionID && id && job.sessionID !== id) throw new Error("This shell belongs to another session.")
    return job
  }
  /** Live terminal tail (and optional byte range) for the agent. */
  readShellOutput(id, shellID, opts = {}) {
    const job = this.getShell(id, shellID)
    if (!job) throw new Error(`Shell ${shellID} does not exist anymore.`)
    const read = jobs.readOutput(shellID, opts)
    if (!read) throw new Error(`Shell ${shellID} does not exist anymore.`)
    return { shell: job, ...read }
  }
  /** Send stdin to one running shell. The session boundary is always enforced. */
  shellInput(id, shellID, text, options) {
    const job = jobs.get(shellID)
    if (!job) throw new Error("This shell no longer exists.")
    if (job.sessionID && id && job.sessionID !== id) throw new Error("This shell belongs to another session.")
    const result = jobs.input(shellID, text, options)
    try {
      const session = this.store.get(id)
      if (Array.isArray(session.pendingShellPrompts)) {
        session.pendingShellPrompts = session.pendingShellPrompts.filter((item) => item?.id !== shellID)
        this.store.save(session)
      }
    } catch {}
    return result
  }
  /** Ctrl+B: move every blocking shell command of this session to the background. */
  backgroundSession(id) {
    const moved = jobs.backgroundSession(id)
    for (const shell of moved) this._emit(id, { type: "shell.backgrounded", shell })
    return moved
  }
  /** Move one running shell command to the background. */
  backgroundShell(id, shellID) {
    const job = jobs.background(shellID)
    if (!job) throw new Error("This shell is no longer running.")
    if (job.sessionID && id && job.sessionID !== id) throw new Error("This shell belongs to another session.")
    this._emit(id, { type: "shell.backgrounded", shell: job })
    return job
  }
  /** Stop one background shell (and its child tree) without stopping the run. */
  cancelShell(id, shellID) {
    const job = jobs.get(shellID)
    if (!job) throw new Error("This shell is no longer running.")
    if (job.sessionID && id && job.sessionID !== id) throw new Error("This shell belongs to another session.")
    return jobs.cancel(shellID)
  }
  /**
   * Post a synthetic message into the conversation (a finished background job,
   * a moved-to-background notice, ...). It is stored as a user message so the
   * next model request sees it and can continue from there.
   */
  notice(id, text) {
    const session = this.store.get(id)
    const body = String(text)
    const last = session.messages[session.messages.length - 1]
    // Anthropic wants alternating roles: a notice that lands right after tool
    // results rides on that same user turn instead of opening a second one.
    // Only a tool-result turn is merged into - never a real user bubble, so the
    // notice text can never contaminate a message the user sent.
    // Every notice part is marked agentOnly: the model sees it, the chat UI hides it.
    const toolTurn = last && last.role === "user" && Array.isArray(last.parts) && !last.agentOnly && last.parts.some((p) => p.type === "tool_result")
    if (toolTurn) last.parts.push({ type: "text", text: body, agentOnly: true })
    else session.messages.push({ role: "user", parts: [{ type: "text", text: body, agentOnly: true }] })
    this.store.save(session)
    this._emit(id, { type: "notice", text: body })
    return session
  }

  /** Persist one completed background command so its intent/result cannot be lost. */
  recordShellResult(id, shell, output) {
    if (!shell || !shell.id || !shell.backgrounded) return null
    let session
    try { session = this.store.get(id) } catch { return null }
    const pending = Array.isArray(session.pendingShellResults) ? session.pendingShellResults : []
    const entry = {
      id: shell.id,
      toolCallId: shell.toolCallId || "",
      description: String(shell.description || "").slice(0, 500),
      intent: String(shell.intent || "").slice(0, 2000),
      command: String(shell.command || "").slice(0, 4000),
      status: shell.status || "error",
      exit: shell.exit,
      ...(shell.started ? { started: shell.started } : {}),
      ...(shell.cwd ? { cwd: shell.cwd } : {}),
      completed: shell.completed || Date.now(),
      output: String(output || "").slice(-30000),
    }
    session.pendingShellResults = [...pending.filter((item) => item && item.id !== entry.id), entry].slice(-20)
    if (Array.isArray(session.pendingShellPrompts)) session.pendingShellPrompts = session.pendingShellPrompts.filter((item) => item?.id !== entry.id)
    if (Array.isArray(session.pendingShellProgress)) session.pendingShellProgress = session.pendingShellProgress.filter((item) => item?.id !== entry.id)
    this.store.save(session)
    // Engine-level delivery does not depend on the old run's already-closed
    // event queue, so the running-job chip always clears.
    this._emit(id, { type: "shell.completed", shell, output: entry.output, durable: true })
    if (entry.status !== "cancelled") this._scheduleShellResume(id)
    return entry
  }

  /** Surface an interactive prompt before the background process can finish. */
  recordShellWaiting(id, shell, prompt, output) {
    if (!shell || !shell.id || !shell.backgrounded || shell.status !== "running") return null
    let session
    try { session = this.store.get(id) } catch { return null }
    const entry = {
      id: shell.id,
      toolCallId: shell.toolCallId || "",
      description: String(shell.description || "").slice(0, 500),
      intent: String(shell.intent || "").slice(0, 2000),
      command: String(shell.command || "").slice(0, 4000),
      prompt: String(prompt || "").slice(-2000),
      output: String(output || "").slice(-12000),
      detected: Date.now(),
    }
    const pending = Array.isArray(session.pendingShellPrompts) ? session.pendingShellPrompts : []
    session.pendingShellPrompts = [...pending.filter((item) => item && item.id !== entry.id), entry].slice(-20)
    this.store.save(session)
    this._emit(id, { type: "shell.waiting", shell, prompt: entry.prompt, durable: true })
    this._scheduleShellResume(id)
    return entry
  }

  /**
   * Keep a bounded progress snapshot for a long-running background job. It is
   * attached at the next safe model boundary (or the next user prompt), so the
   * agent learns what the terminal is doing without the user copying output.
   */
  recordShellProgress(id, shell, output) {
    if (!shell || !shell.id || !shell.backgrounded || shell.status !== "running") return null
    let session
    try { session = this.store.get(id) } catch { return null }
    const entry = {
      id: shell.id,
      command: String(shell.command || "").slice(0, 4000),
      description: String(shell.description || "").slice(0, 500),
      intent: String(shell.intent || "").slice(0, 2000),
      started: shell.started || 0,
      output: String(output || "").slice(-12000),
      captured: Date.now(),
    }
    const pending = Array.isArray(session.pendingShellProgress) ? session.pendingShellProgress : []
    session.pendingShellProgress = [...pending.filter((item) => item && item.id !== entry.id), entry].slice(-8)
    try { this.store.save(session) } catch {}
    return entry
  }

  _takeShellProgressParts(session) {
    const pending = Array.isArray(session.pendingShellProgress) ? session.pendingShellProgress : []
    if (!pending.length) return []
    session.pendingShellProgress = []
    return pending.map((item) => {
      const elapsed = item.started ? Math.max(0, Math.round((Date.now() - item.started) / 1000)) : 0
      return {
        type: "text",
        agentOnly: true,
        shellProgressId: item.id,
        text: [
          `[Background shell progress: ${item.id}]`,
          `Requested work: ${item.intent || item.description || "Run the background command and use its result."}`,
          `Command: ${item.command || "(unknown)"}`,
          `Still running${elapsed ? ` (${Math.floor(elapsed / 60)}m ${elapsed % 60}s)` : ""}.`,
          "Recent terminal output:",
          item.output || "(no output yet)",
          "Continue with independent work; the completion notice will follow. Never ask the user to copy terminal output - use shellOutput when you need the current stream.",
        ].join("\n"),
      }
    })
  }

  /** Compact live snapshot of running shells, attached to every real user prompt. */
  _runningShellParts(session) {
    const pendingIDs = new Set([
      ...(session.pendingShellResults || []).map((item) => item?.id),
      ...(session.pendingShellPrompts || []).map((item) => item?.id),
    ])
    let shells = []
    try { shells = jobs.list(session.id) } catch { shells = [] }
    shells = shells
      .filter((shell) => shell && shell.status === "running" && !pendingIDs.has(shell.id))
      .slice(-3)
    if (!shells.length) return []
    return shells.map((shell) => {
      const elapsed = shell.started ? Math.max(0, Math.round((Date.now() - shell.started) / 1000)) : 0
      const read = jobs.readOutput(shell.id, { max: 6000 })
      return {
        type: "text",
        agentOnly: true,
        shellSnapshotId: shell.id,
        text: [
          `[Live terminal: ${shell.id}]`,
          `Requested work: ${shell.intent || shell.description || "(not recorded)"}`,
          `Command: ${shell.command || "(unknown)"}`,
          `Status: running${shell.backgrounded ? ", background" : ""}${elapsed ? `, ${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : ""}${shell.waitingForInput ? ", waiting for input" : ""}`,
          "Recent terminal output:",
          (read && read.text) || "(no output yet)",
          shellQuietNote({ cwd: session.dir, ...shell }, read && read.text),
          shell.waitingForInput
            ? "This process is waiting for input. Use shellInput with this shell ID; never enter secrets."
            : "Use shellOutput with this shell ID for more, or wait for the completion notice.",
        ].filter(Boolean).join("\n"),
      }
    })
  }

  _takeShellResultParts(session) {
    const pending = Array.isArray(session.pendingShellResults) ? session.pendingShellResults : []
    const waiting = Array.isArray(session.pendingShellPrompts) ? session.pendingShellPrompts : []
    if (!pending.length && !waiting.length) return []
    session.pendingShellResults = []
    session.pendingShellPrompts = []
    const prompts = waiting.map((item) => ({
      type: "text",
      agentOnly: true,
      shellPromptId: item.id,
      text: [
        `[Background shell needs input: ${item.id}]`,
        `Requested work: ${item.intent || item.description || "Run the background command and use its result."}`,
        `Command: ${item.command || "(unknown)"}`,
        "The process is still running and is waiting for input.",
        "Recent output:",
        item.output || item.prompt || "(no output)",
        "Decide from the requested work what input is safe. Use shellInput with this shell ID; do not launch a replacement command or claim completion while it is waiting.",
        "Never enter a password, passphrase, verification code, API key, or other secret—ask the user instead.",
      ].join("\n"),
    }))
    const results = pending.map((item) => {
      const status = item.status === "completed" ? `completed successfully${item.exit !== undefined ? ` (exit ${item.exit})` : ""}` : `${item.status || "failed"}${item.exit !== undefined ? ` (exit ${item.exit})` : ""}`
      return {
        type: "text",
        agentOnly: true,
        shellResultId: item.id,
        text: [
          `[Background shell result: ${item.id}]`,
          `Requested work: ${item.intent || item.description || "Run the background command and use its result."}`,
          `Command: ${item.command || "(unknown)"}`,
          `Status: ${status}`,
          "Output:",
          item.output || "(no output)",
          shellQuietNote({ cwd: session.dir, ...item }, item.output),
          item.status === "cancelled" ? "" : recall.noteFor({ name: "bash", args: { command: item.command }, output: item.output, isError: item.status !== "completed", messages: session.messages }).trim(),
          "Use this result before starting dependent work. Do not rerun the command unless the result shows it is necessary.",
        ].filter(Boolean).join("\n"),
      }
    })
    return [...prompts, ...results]
  }

  _hasShellResults(id) {
    try {
      const session = this.store.get(id)
      return !!(session.pendingShellResults?.length || session.pendingShellPrompts?.length)
    } catch { return false }
  }

  _scheduleShellResume(id) {
    if (!id || this.runs.has(id) || this.shellResumeRunning.has(id) || this.shellResumeTimers.has(id) || !this._hasShellResults(id)) return
    const timer = setTimeout(() => {
      this.shellResumeTimers.delete(id)
      this._resumeShellResults(id).catch(() => {})
    }, 25)
    this.shellResumeTimers.set(id, timer)
  }

  async _resumeShellResults(id) {
    if (this.runs.has(id) || this.shellResumeRunning.has(id) || !this._hasShellResults(id)) return
    this.shellResumeRunning.add(id)
    this._emit(id, { type: "shell.resume.started", source: "shell-result" })
    let failedToStart = false
    try {
      for await (const _event of this.resume(id, { summaryModel: "session" })) {}
    } catch (error) {
      failedToStart = true
      this._emit(id, { type: "error", message: String(error?.message || error), source: "shell-result" })
      this._emit(id, { type: "done", reason: "error", source: "shell-result" })
    } finally {
      this.shellResumeRunning.delete(id)
      // A configuration/startup error leaves the durable result queued for the
      // user's next prompt instead of retrying in a tight loop.
      if (!failedToStart && this._hasShellResults(id)) this._scheduleShellResume(id)
    }
  }

  _takeSubagentResultParts(session) {
    const legacy = Array.isArray(session.pendingSubagentResults) ? session.pendingSubagentResults : []
    const completed = this.subagents && typeof this.subagents.takeResults === "function" ? this.subagents.takeResults(session.id) : []
    const pending = [...legacy, ...completed]
    if (!pending.length) return []
    session.pendingSubagentResults = []
    return pending.map((item) => ({
      type: "text",
      agentOnly: true,
      subagentResultId: item.id,
      text: item.status === "done"
        ? `[Subagent completed: ${item.name} (${item.id})]\n${item.result || "(no text produced)"}`
        : `[Subagent failed: ${item.name} (${item.id})]\n${item.error || "Unknown error"}`,
    }))
  }

  /** Send a prompt; async-iterate the events. Breaking out of the loop interrupts the run. */
  async *prompt(id, text, opts = {}) {
    if (this.runs.has(id)) throw new Error("Session is busy")
    const session = this.store.get(id)
    if (opts.pendingID && session.messages.some((message) => message.pendingID === opts.pendingID)) return
    const queuedPrompt = opts.pendingID ? (session.pendingPrompts || []).find((item) => item.id === opts.pendingID) : null
    if (queuedPrompt) { text = queuedPrompt.text; opts = { ...opts, files: queuedPrompt.files } }
    const recipe = !opts.agentOnly ? recipes.expandRecipe(text, { directory: session.dir, home: this.home }) : null
    const runOpts = recipe ? {
      ...opts,
      recipeId: recipe.id,
      recipeAgent: recipe.agent || "",
      recipeModel: recipe.model || "",
      recipeScope: recipe.scope || "",
    } : opts
    const profile = targetProfile(this, typeof this._sessionTarget === "function" ? this._sessionTarget(session) : session.profile)
    const apiKey = targetKey(this, profile)
    const ctl = this._begin(id, opts)
    let rollback = null
    let persisted = false
    try {
      repairHistory(session.messages)
      rollback = { messages: session.messages.slice(), turnSeq: session.turnSeq, title: session.title, pendingPrompts: session.pendingPrompts, pendingShellProgress: session.pendingShellProgress, pendingShellResults: session.pendingShellResults, pendingSubagentResults: session.pendingSubagentResults }
      // agentOnly prompts (the automatic background-run nudge) reach the model
      // but are not shown as a chat bubble.
      const parts = opts.agentOnly ? [{ type: "text", text: String(text), agentOnly: true }] : [{ type: "text", text: String(text) }]
      if (recipe) parts.push({ type: "text", text: recipe.text, agentOnly: true, recipe: recipe.id })
      // Tether: @selection / @diagnostics / @file:line become context for the model.
      if (!opts.agentOnly && bridge.hasMention(text)) {
        try { parts.push(...bridge.expandMentions(text, { dir: session.dir, tether: this.tether }).parts) } catch {}
      }
      if (this.tether && session.dir) { try { this.tether.addWorkspace(session.dir) } catch {} }
      // A real user prompt gets a fresh live snapshot of every running shell, so
      // the agent sees the terminal state even if the user did not paste output.
      // The fresh snapshot supersedes stale automatic progress notices.
      const running = opts.agentOnly ? [] : this._runningShellParts(session)
      if (!opts.agentOnly) session.pendingShellProgress = []
      parts.unshift(...running, ...this._takeShellResultParts(session), ...this._takeSubagentResultParts(session))
      // image files arrive as { mime, data } (base64) and become canonical image parts
      for (const f of Array.isArray(opts.files) ? opts.files : []) {
        if (f && f.data && String(f.mime || "").startsWith("image/")) parts.push({ type: "image", mime: f.mime, data: f.data })
      }
      // every real user prompt starts a new "turn"; file snapshots are keyed by it
      if (!opts.agentOnly) session.turnSeq = (session.turnSeq || 0) + 1
      session.messages.push({
        role: "user",
        parts,
        ...(opts.agentOnly ? {} : { turn: session.turnSeq, at: Date.now() }), // at: when it was sent (shown under the message)
        ...(opts.pendingID ? { pendingID: opts.pendingID } : {}),
        ...(recipe ? { recipe: { id: recipe.id, agent: recipe.agent || "", model: recipe.model || "" } } : {}),
      })
      if (session.title === "New session") session.title = require("./title").chatTitle(text, session.title)
      if (opts.pendingID) session.pendingPrompts = (session.pendingPrompts || []).filter((item) => item.id !== opts.pendingID)
      this.store.save(session)
      persisted = true
      if (opts.pendingID) this._emit(id, { type: "prompts.attached", ids: [opts.pendingID] })
      // every screen that shows this chat (phone, editor) sees the message, wherever it was typed
      else if (!opts.agentOnly) this._emit(id, { type: "prompt.sent", text: String(text), images: (Array.isArray(opts.files) ? opts.files : []).length })
      if (!opts.agentOnly) snapshots.clearRedo(this.home, id)
    } catch (e) {
      if (rollback && !persisted) Object.assign(session, rollback)
      // a failed save (Windows file lock, full disk...) used to leave the run
      // registered for ever -> every later message said "previous run could not be stopped"
      if (this.runs.get(id) === ctl) this.runs.delete(id)
      throw e
    }

    yield* this._drive(session, profile, apiKey, ctl, runOpts)
  }

  /**
   * Continue a failed/interrupted turn from the exact point it stopped - no new
   * user message is appended. Tool calls that already completed (and the file
   * edits they made) stay in the history, so a retry after a provider timeout
   * does not redo or lose the work the agent already finished.
   */
  async *resume(id, opts = {}) {
    if (this.runs.has(id)) throw new Error("Session is busy")
    const session = this.store.get(id)
    const profile = targetProfile(this, typeof this._sessionTarget === "function" ? this._sessionTarget(session) : session.profile)
    const apiKey = targetKey(this, profile)
    repairHistory(session.messages)
    const pendingParts = [...this._takeShellResultParts(session), ...this._takeSubagentResultParts(session)]
    if (pendingParts.length) {
      const last = session.messages[session.messages.length - 1]
      if (last?.role === "user" && (last.parts || []).some((part) => part.type === "tool_result")) last.parts.push(...pendingParts)
      else session.messages.push({ role: "user", parts: pendingParts })
    }
    if (!session.messages.length) throw new Error("Nothing to resume - this session has no messages yet.")
    this.store.save(session) // persist the repaired history (interrupted tool calls get error results)
    const lastUser = [...session.messages].reverse().find((message) => message?.role === "user" && (message.parts || []).some((part) => part?.type === "text" && !part.agentOnly))
    const lastRecipe = lastUser?.recipe
    const runOpts = lastRecipe ? {
      ...opts,
      recipeId: opts.recipeId || lastRecipe.id || "",
      recipeAgent: opts.recipeAgent || lastRecipe.agent || "",
      recipeModel: opts.recipeModel || lastRecipe.model || "",
    } : opts
    const ctl = this._begin(id, runOpts)
    yield* this._drive(session, profile, apiKey, ctl, runOpts)
  }

  /** What this chat runs on: provider/model when it picked one that still exists, else its provider. */
  _sessionTarget(session) {
    if (!session.modelPick) return session.profile
    const exact = `${session.profile}/${session.modelPick}`
    try { targetProfile(this, exact); return exact } catch { return session.profile }
  }

  /** Resolve a provider profile id or an exact provider/model key. */
  _profileModel(target) {
    const value = String(target || "").trim()
    try { return profiles.getProfile(value, this.home) } catch (exactError) {
      const base = profiles.listProfiles(this.home).filter((p) => value.startsWith(p.id + "/"))
        .sort((a, b) => b.id.length - a.id.length)[0]
      if (!base) throw exactError
      const profileID = base.id
      const modelID = value.slice(profileID.length + 1)
      const rows = Array.isArray(base.models) ? base.models : []
      const row = rows.find((item) => item && String(item.id) === modelID)
      if (!row && String(base.model || "") !== modelID) throw new Error(`Model "${modelID}" is not configured for profile "${profileID}".`)
      return {
        ...base,
        model: modelID,
        ...(Number(row?.context) > 0 ? { contextLimit: Number(row.context) } : {}),
        ...(Number(row?.output) > 0 ? { maxOutput: Number(row.output) } : {}),
        ...(row && Object.prototype.hasOwnProperty.call(row, "image") ? { image: !!row.image } : {}),
      }
    }
  }

  /**
   * Resolve a fallback group identity ("group:fallback" or "group/fallback")
   * into the profile of the model under the sticky cursor, plus the ordered
   * target list the agent loop uses to fail over. Returns null for every other
   * model target.
   */
  _groupTarget(target) {
    const value = String(target || "").trim()
    let id = ""
    if (value.startsWith("group:")) id = value.slice(6)
    else if (value.startsWith("group/")) id = value.slice(6)
    if (!id) return null
    const group = groups.getGroup(id, this.home)
    const rows = Array.isArray(group.models) ? group.models : []
    const targets = rows.map((key, index) => {
      let profile = null
      try { profile = this._profileModel(key) } catch {}
      // a video / audio model cannot chat: skip it, never fail the run (a chat
      // model of a provider switched to video / audio keeps working)
      if (profile && !require("./llm/media").isChatModel(profile, profile.model)) profile = null
      return { key, index, profile }
    })
    const usable = targets.filter((item) => item.profile)
    if (!usable.length) {
      throw new Error("Fallback model has no usable models. Open Settings → Model settings → Fallback model and add at least one model.")
    }
    const wanted = targets.find((item) => item.index === group.cursor && item.profile)
    const activeTarget = wanted || usable[0]
    const active = activeTarget.profile
    return {
      ...active,
      id: `group:${group.id}`,
      label: group.name || "Fallback model",
      name: group.name || "Fallback model",
      group: {
        id: group.id,
        name: group.name || "Fallback model",
        cursor: activeTarget.index,
        targets,
      },
    }
  }

  /** Resolve either a profile id, an exact provider/model key or a fallback group. */
  _profileTarget(target) {
    return this._groupTarget(target) || this._profileModel(target)
  }

  /** API key for the active model of a target (groups use the cursor's model). */
  _profileKey(profile) {
    if (profile && profile.group) {
      try {
        const active = profile.group.targets.find((item) => item.index === profile.group.cursor && item.profile)
          || profile.group.targets.find((item) => item.profile)
        return active ? profiles.getKey(active.profile, this.home) : ""
      } catch {
        // streamWithFallback resolves credentials per target and skips a group
        // member whose key is missing. Startup therefore must not fail on only
        // the model currently under the cursor.
        return ""
      }
    }
    return profiles.getKey(profile, this.home)
  }

  /**
   * V-20: resolve the optional dedicated summary profile from config.json.
   * `profile: null` means "use the session model". A broken profile id must
   * never stop compaction - it falls back and reports a warning.
   */
  _summaryTarget(cfg) {
    const target = cfg && cfg.model ? String(cfg.model).trim() : ""
    if (!target) return { profile: null, apiKey: "", warning: "" }
    try {
      let profile
      let modelKey = ""
      try {
        // Backward compatible: a plain profile id keeps using that profile's
        // selected model.
        profile = profiles.getProfile(target, this.home)
        modelKey = `${profile.id}/${profile.model}`
      } catch (exactError) {
        // The desktop picker stores an exact provider/model key. Model ids may
        // contain slashes, so only the first segment is the profile id.
        const slash = target.indexOf("/")
        if (slash <= 0 || slash === target.length - 1) throw exactError
        const profileID = target.slice(0, slash)
        const modelID = target.slice(slash + 1)
        const base = profiles.getProfile(profileID, this.home)
        const rows = Array.isArray(base.models) ? base.models : []
        const row = rows.find((item) => item && String(item.id) === modelID)
        if (!row && String(base.model || "") !== modelID) {
          throw new Error(`Model "${modelID}" is not configured for profile "${profileID}".`)
        }
        profile = {
          ...base,
          model: modelID,
          ...(Number(row?.context) > 0 ? { contextLimit: Number(row.context) } : {}),
          ...(Number(row?.output) > 0 ? { maxOutput: Number(row.output) } : {}),
          ...(row && Object.prototype.hasOwnProperty.call(row, "image") ? { image: !!row.image } : {}),
        }
        modelKey = `${profileID}/${modelID}`
      }
      profile = { ...profile, summaryModelKey: modelKey }
      return { profile, apiKey: profiles.getKey(profile, this.home), warning: "" }
    } catch (e) {
      return {
        profile: null,
        apiKey: "",
        warning: `Compaction summary model "${target}" is unavailable (${e.message}); using the session model.`,
      }
    }
  }

  getCompactionConfig() {
    return config.compactionConfig(this.home)
  }

  setCompactionConfig(patch = {}) {
    return config.updateCompaction(this.home, patch)
  }

  /** Index (deferred tool loading): { enabled, threshold } from config.json toolIndex. */
  toolIndexConfig() {
    return config.toolIndexConfig(this.home)
  }

  setToolIndexConfig(patch = {}) {
    return config.updateToolIndex(this.home, patch)
  }

  /** V-19: archive callback shared by runLoop and manual compaction. */
  _archiveFor(session) {
    return (entry) => compaction.writeArchive(this.store.dir, session.id, entry)
  }

  _begin(id, opts) {
    const ctl = new AbortController()
    if (opts.signal) opts.signal.addEventListener("abort", () => ctl.abort(), { once: true })
    this.runs.set(id, ctl)
    return ctl
  }

  /** Shared driver for prompt()/resume(): runs the agent loop and yields its events. */
  async *_drive(session, profile, apiKey, ctl, opts = {}) {
    const id = session.id
    const queue = []
    let wake = null
    let finished = false
    const kick = () => {
      if (wake) {
        const w = wake
        wake = null
        w()
      }
    }
    ctl.kick = kick
    const emit = (ev) => {
      if (ctl.orphaned) return // force-stopped run: its late events must not reach the next run's UI
      queue.push(this._emit(id, ev))
      kick()
    }
    if (opts.recipeId) emit({ type: "recipe.start", id: opts.recipeId, agent: opts.recipeAgent || "", model: opts.recipeModel || "" })

    // V-18/V-20: read the compaction block once per run so a config edit takes
    // effect on the next prompt without restarting the app.
    const compactionConfig = config.compactionConfig(this.home)

    // V-07: resolve the session's agent definition (prompt, steps, permissions,
    // optional model override). A missing definition falls back to the default.
    const requestedAgent = opts.recipeAgent || session.agent || ""
    let agent = requestedAgent ? this.getAgent(requestedAgent, session.dir) : null
    if (requestedAgent && !agent) emit({ type: "notice", text: `Agent "${requestedAgent}" is unavailable; using the default agent.` })
    // A project recipe is repository data. Do not let it silently select an
    // agent with wider rules until the workspace's executable content is trusted.
    if (agent && opts.recipeAgent && opts.recipeScope === "project" && !trust.isProjectTrusted(session.dir, this.home)) {
      emit({ type: "notice", text: "Project recipe agent was ignored until this workspace is trusted." })
      agent = null
    }
    let runProfile = profile
    let runApiKey = apiKey
    const modelTarget = opts.recipeModel || agent?.model || ""
    if (modelTarget) {
      try {
        runProfile = this._profileTarget(modelTarget)
        runApiKey = profiles.getKey(runProfile, this.home)
      } catch (e) {
        emit({ type: "notice", text: `Run model "${modelTarget}" is unavailable (${e.message}); using ${session.profile}.` })
      }
    }
    // Explicit CLI/SDK effort is per-run, never a mutation of the shared
    // provider. Desktop's existing `thinking` option stays backward-compatible.
    const effort = String(opts.reasoningEffort || "").toLowerCase()
    if (["none", "low", "medium", "high"].includes(effort)) {
      const quirks = { ...(runProfile.quirks || {}), reasoningEffort: effort, reasoningOverride: true }
      if (runProfile.format === "anthropic") {
        const budget = Math.min({ low: 1024, medium: 4096, high: 8192 }[effort] || 0, (Number(runProfile.maxOutput) || 8192) - 1024)
        if (effort === "none" || budget >= 1024) {
          quirks.extraBody = { ...(quirks.extraBody || {}), thinking: effort === "none" ? { type: "disabled" } : { type: "enabled", budget_tokens: budget } }
          runProfile = { ...runProfile, quirks }
        } else emit({ type: "notice", text: "Thinking needs at least 2048 max output tokens for this provider; the provider preset is unchanged." })
      } else runProfile = { ...runProfile, quirks }
    }
    // Desktop ChatComposer explicitly requests the active run model for both
    // manual and automatic summaries. CLI/SDK callers can still opt into the
    // advanced config.model override by omitting `summaryModel: "session"`.
    const summary = opts.summaryModel === "session"
      ? { profile: null, apiKey: "", warning: "" }
      : this._summaryTarget(compactionConfig)
    if (summary.warning) emit({ type: "notice", text: summary.warning })

    const done = runLoop({
      session,
      store: this.store,
      profile: runProfile,
      apiKey: runApiKey,
      emit,
      signal: ctl.signal,
      askPermission: this._ask(session, ctl.signal, emit, null, agent?.rules || []),
      agentName: this.agentName,
      agent,
      extraSystem: this.extraSystem,
      maxSteps: opts.maxSteps || agent?.steps || undefined,
      extraTools: () => this.extraTools(session.dir),
      waitExtraTools: (sig) => this._waitMcp(sig || ctl.signal),
      isOrphan: () => !!ctl.orphaned,
      engine: this,
      compactionConfig,
      summaryProfile: summary.profile,
      summaryApiKey: summary.apiKey,
      summaryWarning: summary.warning,
      takePendingResults: () => this._takeShellResultParts(session),
      takePendingProgress: () => this._takeShellProgressParts(session),
      takePendingPrompts: () => [...(session.pendingPrompts || [])],
    })
      .catch((e) => {
        emit({
          type: "error",
          message: (e && e.message) || String(e),
          ...(e && e.code ? { code: e.code } : {}),
          ...(e && e.retryable === false ? { retryable: false } : {}),
        })
        emit({ type: "done", reason: "error" })
      })
      .finally(() => {
        finished = true
        if (!ctl.orphaned) {
          try {
            this.store.save(session)
          } catch {}
        }
        kick()
      })

    try {
      for (;;) {
        if (queue.length) {
          yield queue.shift()
          continue
        }
        if (finished || ctl.orphaned) break
        await new Promise((r) => (wake = r))
      }
    } finally {
      if (!finished) ctl.abort()
      if (!ctl.orphaned) await done
      if (ctl.killTimer) clearTimeout(ctl.killTimer)
      if (this.runs.get(id) === ctl) this.runs.delete(id)
      if (this._hasShellResults(id)) this._scheduleShellResume(id)
    }
  }

  /** Create a subagent inside a session. Returns { id, status }. */
  createSubagent({ sessionId, name, type = "general", agent, task, maxSteps, background = true } = {}) {
    return this.subagents.create({ sessionId, name, type, agent, task, maxSteps, background })
  }
  /** All subagents (optionally scoped to one session). */
  listSubagents(sessionId) {
    return this.subagents.list(sessionId)
  }
  async listConnectorResources(connector, directory) {
    if (directory) await this.mcp.sync(directory)
    return this.mcp.resources(connector)
  }
  async listConnectorResourceTemplates(connector, directory) {
    if (directory) await this.mcp.sync(directory)
    return this.mcp.resourceTemplates(connector)
  }
  async readConnectorResource(connector, uri, directory) {
    if (directory) await this.mcp.sync(directory)
    return this.mcp.readResource(connector, uri)
  }
  beginConnectorOAuth(connector, redirectUri, directory) {
    return this.mcp.beginOAuth(connector, { redirectUri, directory })
  }
  completeConnectorOAuth(state, code) {
    return this.mcp.completeOAuth({ state, code })
  }
  clearConnectorOAuth(connector, directory) {
    return this.mcp.clearOAuth(connector, directory)
  }
  /** Subagent status + error. */
  subagentStatus(id) {
    return this.subagents.status(id)
  }
  /** Subagent final result once done. */
  subagentResult(id) {
    return this.subagents.result(id)
  }
  subagentDetails(id) {
    return this.subagents.details(id)
  }
  resumeSubagent(id, text, opts) {
    return this.subagents.resume(id, text, opts)
  }
  /** Abort a running subagent. */
  stopSubagent(id) {
    return this.subagents.stop(id)
  }
  /** A helper's own-workspace changes; merge them into the project; or discard them. */
  crewChanges(id, opts) {
    return this.subagents.workspaceChanges(id, opts)
  }
  crewMerge(id, opts) {
    return this.subagents.mergeWorkspace(id, opts)
  }
  crewDiscard(id) {
    return this.subagents.discardWorkspace(id)
  }

  // ---- browser (Electron only) ----
  // Browser tools operate the visible renderer <webview> dock, not hidden windows.
  _browserManager() {
    if (this._browser) return this._browser
    let BrowserManager
    try { BrowserManager = require("../electron/browser").BrowserManager } catch { return null }
    if (!BrowserManager) return null
    this._browser = new BrowserManager()
    return this._browser
  }
  _noBrowser() {
    return { ok: false, error: "No browser available: browser tools only work in the Electron app." }
  }
  async browserListTabs() {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { return { ok: true, data: { tabs: await bm.listTabs() } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserCreateTab({ url, newTab = false } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const tab = await bm.createTab({ url, reuse: newTab !== true }); return { ok: true, data: { tabID: tab.id, url: tab.url, title: tab.title || "", active: tab.active !== false, reused: !!tab.reused } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserCloseTab({ tabID } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { await bm.closeTab(tabID); return { ok: true } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserNavigate({ tabID, url } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { await bm.navigate(tabID, url); return { ok: true } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserCurrent({ depth = 8 } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try {
      const tab = await bm.currentTab()
      const snapshot = await bm.snapshot(tab.id, { depth })
      const latest = bm.tabs && bm.tabs.get(String(tab.id))
      return { ok: true, data: { tabID: tab.id, url: latest?.url || tab.url, title: latest?.title || tab.title, active: true, snapshot } }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserScreenshot({ tabID, fullPage = false } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try {
      const shot = typeof bm.captureScreenshot === "function"
        ? await bm.captureScreenshot(tabID, { fullPage })
        : { buffer: await bm.screenshot(tabID, { fullPage }), tabID: String(tabID || ""), url: "", title: "", mime: "image/png" }
      return { ok: true, data: { data: shot.buffer.toString("base64"), mime: shot.mime || "image/png", tabID: shot.tabID, url: shot.url, title: shot.title, width: shot.width || 0, height: shot.height || 0 } }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserEvaluate({ tabID, script } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const result = await bm.evaluate(tabID, script); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserWait({ tabID, selector, text, networkIdle = false, timeoutMs } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try {
      const result = await bm.wait(tabID, { selector, text, networkIdle, timeoutMs })
      return { ok: true, data: result }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserSnapshot({ tabID, depth = 8 } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try {
      const snapshot = await bm.snapshot(tabID, { depth })
      const tab = bm.tabs && (tabID ? bm.tabs.get(String(tabID)) : [...(bm.tabs || new Map()).values()].find((t) => t.active))
      let url = tab?.url || "", title = tab?.title || ""
      try { const wc = tab && bm.getWebContents && bm.getWebContents(tab.contentsId); if (wc) { url = wc.getURL() || url; title = wc.getTitle() || title } } catch {}
      return { ok: true, data: { snapshot, generation: tab?.generation || 0, refCount: (tab?.refs && tab.refs.size) || 0, url, title } }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserClick({ tabID, ref, generation } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const result = await bm.click(tabID, ref, generation); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserFill({ tabID, ref, text, generation } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const result = await bm.fill(tabID, ref, text, generation); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserPress({ tabID, key } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const result = await bm.press(tabID, key); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserClickAt({ tabID, x, y, button, double = false, fromSnapshot = false } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    if (typeof bm.clickAt !== "function") return { ok: false, error: "This browser cannot click by position." }
    try { const result = await bm.clickAt(tabID, x, y, { button, double, fromSnapshot }); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserType({ tabID, text } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    if (typeof bm.typeText !== "function") return { ok: false, error: "This browser cannot type." }
    try { const result = await bm.typeText(tabID, text); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async browserScroll({ tabID, deltaY } = {}) {
    const bm = this._browserManager()
    if (!bm) return this._noBrowser()
    try { const result = await bm.scroll(tabID, deltaY); return { ok: true, data: { result } } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  }

  // ---- todos (the agent's plan, persisted on the session) ----
  todoList(id) {
    const s = this.store.get(id)
    return { items: Array.isArray(s.todos) ? s.todos : [] }
  }
  todoSave(id, { items } = {}) {
    const s = this.store.get(id)
    s.todos = Array.isArray(items) ? items : []
    this.store.save(s)
    return { items: s.todos }
  }

  /** Explicit compaction. Returns {before, after, summarized}. */
  async compact(id, opts = {}) {
    if (this.runs.has(id)) throw new Error("Session is busy")
    const session = this.store.get(id)
    const profile = targetProfile(this, typeof this._sessionTarget === "function" ? this._sessionTarget(session) : session.profile)
    const apiKey = profiles.getKey(profile, this.home)
    const ctl = new AbortController()
    this.runs.set(id, ctl)
    const reason = opts.reason === "auto" ? "auto" : "manual"
    try {
      const toolSpecs = tools.specs([...tools.ALL, ...this.extraTools(session.dir)])
      const system = buildSystem({ agentName: this.agentName, cwd: session.dir, model: profile.model, extra: this.extraSystem })
      const compactionConfig = config.compactionConfig(this.home)
      const summary = opts.summaryModel === "session"
        ? { profile: null, apiKey: "", warning: "" }
        : this._summaryTarget(compactionConfig)
      const summaryModel = summary.profile
        ? summary.profile.summaryModelKey || summary.profile.id || summary.profile.model || "custom"
        : (profile?.id && profile?.model ? `${profile.id}/${profile.model}` : session.profile)
      this._emit(id, { type: "compaction.start", reason, summaryModel })
      if (summary.warning) this._emit(id, { type: "notice", text: summary.warning })
      const r = await compaction.compact({
        session,
        profile,
        apiKey,
        signal: opts.signal || ctl.signal,
        reason,
        system,
        toolSpecs,
        config: compactionConfig,
        summaryProfile: summary.profile,
        summaryApiKey: summary.apiKey,
        summaryTimeoutMs: opts.summaryTimeoutMs,
        onSummaryDelta: (update) => this._emit(id, { type: "compaction.delta", reason, ...update }),
        archive: this._archiveFor(session),
      })
      if (summary.warning && r.committed && !r.warning) r.warning = summary.warning
      if (r.committed) this.store.save(session)
      this._emit(id, { type: "compaction.end", reason, ...r, summary: r.summary || "", text: r.summary || "" })
      return r
    } finally {
      this.runs.delete(id)
    }
  }
}

module.exports = { Engine }
