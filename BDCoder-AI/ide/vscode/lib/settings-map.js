"use strict"
// VS Code Settings <-> BDCoder settings. Entries with an `id` are shared with
// the app and the CLI (written through the engine, core/bridge/settings.js);
// entries without one belong to this VS Code only. API keys are never here:
// they stay in BDCoder's own key store ("BDCoder: Manage keys").
// package.json "contributes.configuration" is generated from this list
// (node scripts/build-vsix.cjs --sync-only) and checked by the tests.

const GROUPS = [
  { id: "general", title: "BDCoder: General" },
  { id: "models", title: "BDCoder: Models" },
  { id: "permissions", title: "BDCoder: Permissions" },
  { id: "web", title: "BDCoder: Browser and web search" },
  { id: "subagents", title: "BDCoder: Subagents (Crew)" },
  { id: "mcp", title: "BDCoder: MCP and tools" },
  { id: "keyboard", title: "BDCoder: Keyboard" },
  { id: "voice", title: "BDCoder: Voice" },
  { id: "appearance", title: "BDCoder: Appearance" },
]

const SHARED = " Shared with the BDCoder app and CLI."
const ENTRIES = [
  // General (this VS Code)
  { key: "bdcoder.home", group: "general", type: "string", default: "", description: "BDCoder data folder (default: BDCODER_HOME or ~/.bdcoder). Sessions, providers, keys, MCP, skills and memory are read from here." },
  { key: "bdcoder.engine.path", group: "general", type: "string", default: "", description: "Where BDCoder is: the app's install folder, a bdcoder.js file or a `bdcoder` command. Empty = find it by itself (PATH, then the installed app)." },
  { key: "bdcoder.engine.autoStart", group: "general", type: "boolean", default: true, description: "When the BDCoder app or `bdcoder chat` is not running for this folder, start BDCoder's engine in the background for the chat panel." },
  { key: "bdcoder.shareSelection", group: "general", type: "boolean", default: true, description: "Keep BDCoder told about the current selection, so @selection works without a command." },
  // Models
  { key: "bdcoder.models.defaultModel", id: "model.default", group: "models", type: "string", default: "", description: "Provider/model for new chats, e.g. `openai/gpt-5`. Empty = BDCoder's selected model." + SHARED },
  { key: "bdcoder.models.thinking", id: "model.thinking", group: "models", type: "string", enum: ["default", "none", "low", "medium", "high"], default: "default", nullValue: "default", description: "How hard the model thinks before answering." + SHARED },
  { key: "bdcoder.models.compaction.auto", id: "compaction.auto", group: "models", type: "boolean", default: true, description: "Summarize old history when the context window fills up." + SHARED },
  { key: "bdcoder.models.compaction.background", id: "compaction.background", group: "models", type: "boolean", default: false, description: "Prepare the next summary before the limit is reached." + SHARED },
  { key: "bdcoder.models.compaction.keepTokens", id: "compaction.keep.tokens", group: "models", type: "integer", minimum: 0, default: 0, description: "Recent history kept after a summary, in tokens. 0 = automatic." + SHARED },
  { key: "bdcoder.models.compaction.replyReserve", id: "compaction.buffer", group: "models", type: "integer", minimum: 0, default: 0, description: "Tokens kept free for the reply. 0 = automatic." + SHARED },
  { key: "bdcoder.models.compaction.percent", id: "compaction.percent", group: "models", type: "integer", minimum: 0, maximum: 95, default: 0, description: "Share of the model's context window (20-95) at which older messages are summarized for the model. Less = fewer tokens per step. Your chat itself stays complete. 0 = automatic." + SHARED },
  { key: "bdcoder.models.compaction.softLimit", id: "compaction.softLimit", group: "models", type: "integer", minimum: 0, default: 160000, description: "Past this size the model gets a summary of the older part plus the newest steps, even when it could take more. Your chat itself stays complete. Less = faster and fewer free limits used. 0 = only near the model's own limit." + SHARED },
  { key: "bdcoder.models.compaction.maxRuns", id: "compaction.maxRuns", group: "models", type: "integer", minimum: 0, default: 0, description: "Automatic summaries allowed per chat. 0 = no limit." + SHARED },
  { key: "bdcoder.models.compaction.summaryModel", id: "compaction.model", group: "models", type: "string", default: "", description: "Provider that writes the summary. Empty = the chat's own model." + SHARED },
  // Permissions
  { key: "bdcoder.permissions.defaultMode", group: "permissions", type: "string", enum: ["ask", "auto", "full", "plan"], enumDescriptions: ["Ask before every change", "Auto: low-risk steps run, risky ones ask", "Full Access: every non-critical prompt is approved", "Plan mode: read and plan only, then Approve & run"], default: "ask", description: "Permission mode for new chats started in VS Code. Change it per chat in the panel." },
  { key: "bdcoder.permissions.computerUse", id: "computer.enabled", group: "permissions", type: "boolean", default: true, description: "Let the agent use the mouse and keyboard (Windows; risky actions always ask)." + SHARED },
  // Web
  { key: "bdcoder.web.searchBackend", id: "websearch.backend", group: "web", type: "string", enum: ["duckduckgo", "brave", "tavily", "serper", "exa"], default: "duckduckgo", description: "Web search backend. DuckDuckGo needs no key; keys for the others stay in BDCoder's key store (BDCoder: Manage keys)." + SHARED },
  // Subagents
  { key: "bdcoder.subagents.enabled", id: "crew.enabled", group: "subagents", type: "boolean", default: true, description: "Allow the agent to start helper agents (Crew). Applies to the running BDCoder engine." },
  { key: "bdcoder.subagents.maxParallel", id: "crew.maxParallel", group: "subagents", type: "integer", minimum: 1, maximum: 16, default: 4, description: "Helpers that may run at once (1-16). Applies to the running BDCoder engine." },
  // MCP and tools
  { key: "bdcoder.mcp.toolIndex", id: "toolIndex.enabled", group: "mcp", type: "boolean", default: true, description: "Load big tool families (MCP servers, connectors, browser) on demand when there are many tools. Manage servers with BDCoder: Manage MCP servers." + SHARED },
  { key: "bdcoder.mcp.toolIndexThreshold", id: "toolIndex.threshold", group: "mcp", type: "integer", minimum: 1, default: 30, description: "Number of tools after which the index is used." + SHARED },
  // Keyboard
  { key: "bdcoder.keyboard.vimKeys", id: "composer.vim", group: "keyboard", type: "boolean", default: false, description: "Vim keys in the message box (the app and the CLI)." + SHARED },
  { key: "bdcoder.keyboard.sendWith", group: "keyboard", type: "string", enum: ["enter", "ctrlEnter"], enumDescriptions: ["Enter sends, Shift+Enter adds a line", "Ctrl+Enter (Cmd+Enter) sends, Enter adds a line"], default: "enter", description: "Which key sends a message in the VS Code chat panel." },
  // Voice
  { key: "bdcoder.voice.language", id: "voice.language", group: "voice", type: "string", enum: ["auto", "bn", "en"], enumDescriptions: ["Detect by itself", "Bangla", "English"], default: "auto", description: "Voice input language." + SHARED },
  // Appearance
  { key: "bdcoder.appearance.showThinking", id: "view.thinking", group: "appearance", type: "boolean", default: false, description: "Show the model's thinking text in the chat." + SHARED },
  { key: "bdcoder.appearance.showToolDetails", id: "view.verbose", group: "appearance", type: "boolean", default: false, description: "Open tool steps with their output by default." + SHARED },
  { key: "bdcoder.chat.showAgentFiles", group: "appearance", type: "string", enum: ["off", "readsAndEdits", "edits"], enumDescriptions: ["Never open files for the agent", "Also show files the agent reads (read lines marked)", "Open an editor on the right when the agent creates or edits a file and show the text being written"], default: "edits", description: "Show files the agent writes: an editor slides open on the right and shows the change as it is written, without taking focus from what you are typing." },
  { key: "bdcoder.chat.agentFilesAfter", group: "appearance", type: "string", enum: ["close", "keep"], enumDescriptions: ["Close the side editor by itself when the agent is done with the file", "Keep it open"], default: "close", description: "When the agent is done with a file it opened on the right." },
  { key: "bdcoder.appearance.answerStyle", group: "appearance", type: "string", default: "default", description: "Answer style for new chats started in VS Code: default, concise, detailed, review or one of your own styles." },
]

const BY_KEY = new Map(ENTRIES.map((e) => [e.key, e]))
const BY_ID = new Map(ENTRIES.filter((e) => e.id).map((e) => [e.id, e]))
const sharedEntries = () => ENTRIES.filter((e) => e.id)

/** BDCoder value -> the value VS Code shows. */
function toVscode(entry, value) {
  if (value === null || value === undefined) return entry.nullValue !== undefined ? entry.nullValue : entry.type === "string" ? "" : entry.default
  return value
}
/** VS Code value -> the value BDCoder stores (null clears it). */
function toBDCoder(entry, value) {
  if (entry.nullValue !== undefined && value === entry.nullValue) return null
  if (entry.type === "string" && (value === "" || value === undefined || value === null)) return null
  if (entry.type === "integer") return Math.floor(Number(value))
  return value
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Settings that VS Code must change so it shows BDCoder's snapshot.
 * read(key) gives VS Code's current value. Returns [{ key, value }].
 */
function updatesFromBDCoder(snapshot, read) {
  const out = []
  for (const e of sharedEntries()) {
    if (!snapshot || !Object.prototype.hasOwnProperty.call(snapshot, e.id)) continue
    const want = toVscode(e, snapshot[e.id])
    if (!same(read(e.key), want)) out.push({ key: e.key, value: want })
  }
  return out
}

/**
 * Writes BDCoder needs after VS Code settings changed. affects(key) is the
 * configuration-change test; snapshot is BDCoder's last known values (a
 * value equal to it is not written back, which stops ping-pong).
 */
function writesToBDCoder(affects, read, snapshot = {}) {
  const out = []
  for (const e of sharedEntries()) {
    if (!affects(e.key)) continue
    const value = toBDCoder(e, read(e.key))
    if (snapshot && Object.prototype.hasOwnProperty.call(snapshot, e.id) && same(snapshot[e.id], value)) continue
    out.push({ id: e.id, key: e.key, value })
  }
  return out
}

/** package.json "contributes.configuration" (one section per Settings page). */
function contribution() {
  return GROUPS.map((g, i) => {
    const properties = {}
    for (const e of ENTRIES.filter((x) => x.group === g.id)) {
      const p = { type: e.type, default: e.default }
      if (e.enum) p.enum = e.enum
      if (e.enumDescriptions) p.enumDescriptions = e.enumDescriptions
      if (e.minimum !== undefined) p.minimum = e.minimum
      if (e.maximum !== undefined) p.maximum = e.maximum
      p.markdownDescription = e.description
      p.scope = e.id ? "application" : "window"
      properties[e.key] = p
    }
    return { id: "bdcoder-" + g.id, title: g.title, order: i + 1, properties }
  })
}

module.exports = { GROUPS, ENTRIES, BY_KEY, BY_ID, sharedEntries, toVscode, toBDCoder, updatesFromBDCoder, writesToBDCoder, contribution }
