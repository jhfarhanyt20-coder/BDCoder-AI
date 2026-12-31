"use strict"
// The BDCoder chat view (Activity Bar). Holds the current chat and composer
// choices, forwards the webview's actions to the engine (lib/client.js) and
// the engine's events back to the webview.
const path = require("path")
const os = require("os")
const crypto = require("crypto")
const { SettingsController } = require("./settings-view")

const VIEW_ID = "bdcoder.chat"
const IMAGE_EXT = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }

class ChatPanel {
  /** deps: { vscode, client, extensionUri, folders(), connect(opts), log(), state (Memento) } */
  constructor(deps) {
    this.d = deps
    this.vs = deps.vscode
    this.view = null
    this.sessionId = null
    this.session = null
    this.info = null
    this.composer = { model: "", mode: "ask", thinking: "", style: "default" }
    this.loadComposerDefaults()
    this.settings = new SettingsController({
      vscode: deps.vscode, client: deps.client, folders: deps.folders, sync: deps.sync,
      ensure: () => this.ensure(), styles: () => (this.info && this.info.styles) || [], openApp: deps.openApp, extensionVersion: deps.extensionVersion,
    })
    this.editors = new Set() // settings opened in editor tabs
    deps.client.on("event", (ev) => this.onEvent(ev))
    deps.client.on("connected", () => this.onConnected())
    deps.client.on("disconnected", () => this.postStatus())
    deps.client.on("voice", (levels) => this.post("voiceLevels", { levels: levels || [] }))
    this.voiceQueue = Promise.resolve()
  }

  cfg() { return this.vs.workspace.getConfiguration("bdcoder") }
  loadComposerDefaults() {
    const c = this.cfg()
    const mode = c.get("permissions.defaultMode", "ask")
    const think = c.get("models.thinking", "default")
    this.composer = {
      ...this.composer,
      model: c.get("models.defaultModel", "") || "",
      mode: ["ask", "auto", "full", "plan"].includes(mode) ? mode : "ask",
      thinking: think === "default" ? "" : think,
      style: c.get("appearance.answerStyle", "default") || "default",
    }
  }
  composerView() {
    const c = this.cfg()
    return { ...this.composer, folder: this.folder() || "", sendWith: c.get("keyboard.sendWith", "enter"), showThinking: !!c.get("appearance.showThinking", false), showDetails: !!c.get("appearance.showToolDetails", false) }
  }

  // ---- webview ----
  resolveWebviewView(view) {
    this.view = view
    const media = this.vs.Uri.joinPath(this.d.extensionUri, "media")
    const lib = this.vs.Uri.joinPath(this.d.extensionUri, "lib")
    view.webview.options = { enableScripts: true, localResourceRoots: [media, lib] }
    // Listen before the page loads, so its first "ready" is never missed.
    view.webview.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => this.post("error", { text: e.message })))
    view.webview.html = this.html(view.webview)
    view.onDidDispose && view.onDidDispose(() => { if (this.view === view) this.view = null })
    // Opening the chat connects (and starts BDCoder's engine when needed).
    this.ensure().catch(() => {})
  }
  /** mode "settings": the page shows only BDCoder Settings (editor tab). */
  html(webview, { mode = "chat", page = "" } = {}) {
    const nonce = crypto.randomBytes(16).toString("base64")
    const uri = (dir, file) => webview.asWebviewUri(this.vs.Uri.joinPath(this.d.extensionUri, dir, file))
    const csp = `default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; font-src ${webview.cspSource}; frame-src http://127.0.0.1:* http://localhost:*;`
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${uri("media", "chat.css")}"><link rel="stylesheet" href="${uri("media", "parts.css")}"><title>BDCoder</title></head>
<body data-mode="${mode}" data-page="${page}">
<div class="top"><span class="status-dot off" id="dot"></span><span class="title" id="title">New chat</span>
<button class="icon-btn" id="newChat" title="New chat">＋</button><button class="icon-btn chats-btn" id="historyBtn" title="Chats in this folder" data-label="Chats">☰ Chats</button><button class="icon-btn" id="settingsBtn" title="BDCoder settings">⚙</button></div>
<div class="banner hidden" id="banner"></div>
<div class="history hidden" id="history"><div class="history-head"><h3>Chats in this folder</h3><span class="grow"></span><button class="icon-btn" id="importBtn" title="Import chats from a file" data-label="Import">Import</button><button class="icon-btn" id="historyNew" title="New chat" data-label="New chat">＋ New chat</button></div><div id="historyList"></div></div>
<div class="chat" id="main"><div class="welcome" id="welcome"><b>BDCoder</b><br>Ask about this project, or have BDCoder change it.<br>Type @ to mention a file, or attach your selection.<div class="recent hidden" id="recent"></div></div><div id="items"></div><div class="working hidden" id="working"><span></span><span></span><span></span></div><div id="cards"></div></div>
<div class="settings hidden" id="settingsView"><nav class="snav" id="snav"></nav><div class="spage" id="spage"></div><div class="stoast hidden" id="stoast"></div></div>
<div class="todos hidden" id="todos"></div>
<div class="bg-job hidden" id="bgJob"><button class="bg-job-btn" id="bgJobBtn" type="button" title="Show the running commands"><svg class="bg-job-ico" viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1.3"/><circle cx="8" cy="4" r="1.3"/><circle cx="12" cy="4" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12" cy="8" r="1.3"/><circle cx="4" cy="12" r="1.3"/><circle cx="8" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/></svg><span id="bgJobText">1 shell</span></button>
<div class="bg-job-panel hidden" id="bgJobPanel"><div class="bg-job-head"><span id="bgJobHead">Running command</span><button class="bg-job-x" id="bgJobClose" type="button" title="Close">✕</button></div><div class="bg-job-list" id="bgJobList"></div><div class="bg-job-foot"><span class="bg-job-note">Stopping a command does not stop the agent.</span><button class="btn secondary" id="bgJobStopAll" type="button">Stop all</button></div></div></div>
<div class="composer" id="composer"><div class="queued hidden" id="queued"></div>
<div class="box" id="box"><div class="chips" id="chips"></div><textarea class="input" id="input" rows="1" placeholder="Ask BDCoder…"></textarea>
<div class="box-row"><button class="round" id="plus" type="button" title="Add files, code or a mention" aria-haspopup="menu"></button><span class="grow"></span><div class="voice-bar hidden" id="voiceBar"><span class="wave" id="wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span class="voice-time" id="voiceTime">0:00</span><button class="voice-stop" id="micStop" type="button" title="Stop and turn speech into text">Stop</button></div><button class="round voice-btn" id="mic" type="button" title="Voice input: speak, then check the text in the box"></button><button class="round send" id="send" type="button" title="Send" aria-label="Send"></button></div></div>
<div class="under"><button class="pick" id="mode" type="button" title="Permission mode" aria-haspopup="menu"></button><button class="pick model-pick" id="model" type="button" title="Model, thinking and answer style" aria-haspopup="menu"></button><span class="grow"></span><button class="ctx-btn unknown" id="ctx" title="Context window usage" aria-label="Context window usage"><svg class="ctx-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle class="ctx-track" cx="12" cy="12" r="9"/><circle class="ctx-arc" id="ctxArc" cx="12" cy="12" r="9"/></svg><span class="ctx-pct" id="ctxPct">–</span></button><div class="ctx-menu hidden" id="ctxMenu" role="dialog" aria-label="Context window"><div class="ctx-title">Context window</div><div class="ctx-row"><span>Used</span><b id="ctxUsed">–</b></div><div class="ctx-row"><span>Window</span><b id="ctxLimit">unknown</b></div><div class="ctx-row"><span>Remaining</span><b id="ctxLeft">–</b></div><div class="ctx-sep"></div><div class="ctx-sub">Last step</div><div class="ctx-row"><span>Input</span><b id="ctxIn">0</b></div><div class="ctx-row"><span>Output</span><b id="ctxOut">0</b></div><div class="ctx-row"><span>Reasoning</span><b id="ctxRea">0</b></div><div class="ctx-row"><span>Cache read</span><b id="ctxCr">0</b></div><div class="ctx-sep"></div><div class="ctx-row"><span>Chat total</span><b id="ctxTotal">0</b></div><div class="ctx-row"><span>Cost</span><b id="ctxCost">–</b></div><div class="ctx-sep"></div><div class="ctx-sub">Compact at</div><div class="ctx-at" id="ctxAt" role="group" aria-label="Compact when the window is this full"><button type="button" data-at="0" title="BDCoder picks a good size for the model">Auto</button><button type="button" data-at="50">50%</button><button type="button" data-at="60">60%</button><button type="button" data-at="70">70%</button><button type="button" data-at="80">80%</button><button type="button" data-at="90">90%</button></div><div class="ctx-note">When the window is this full, BDCoder sums up the older part for the model and carries on. Your chat stays complete.</div></div></div>
<div class="menu hidden" id="plusMenu" role="menu"><button class="menu-item" id="attachFile" type="button" role="menuitem"><span class="mi-ic"></span><span>Files or pictures</span></button><button class="menu-item" id="attachSel" type="button" role="menuitem"><span class="mi-ic"></span><span>Selected code</span></button><button class="menu-item" id="mention" type="button" role="menuitem"><span class="mi-ic"></span><span>Mention a file</span><small>@</small></button></div>
<div class="menu hidden" id="modeMenu" role="menu"></div>
<div class="menu model-menu hidden" id="modelMenu"><input class="menu-find" id="modelFind" type="text" placeholder="Find a model" aria-label="Find a model"><div class="menu-list" id="modelList" role="menu"></div><div class="menu-foot"><label><span>Thinking</span><select id="thinking" title="Thinking level"></select></label><label><span>Answer style</span><select id="style" title="Answer style"></select></label></div></div></div>
<div class="menu rw-menu hidden" id="rwMenu" role="menu"></div>
<div class="viewer hidden" id="viewer" role="dialog" aria-label="Picture"><img id="viewerImg" alt=""><button class="round" id="viewerClose" type="button" title="Close"></button></div>
<script nonce="${nonce}" src="${uri("media", "app/purify.min.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/marked.min.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/markdown.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/icons.js")}"></script>${["long-text.js", "thought-line.js", "step-words.js", "visual-card.js"].map((f) => `<script nonce="${nonce}" src="${uri("media", "app/" + f)}"></script>`).join("")}<script nonce="${nonce}" src="${uri("lib", "render.js")}"></script><script nonce="${nonce}" src="${uri("media", "settings.js")}"></script><script nonce="${nonce}" src="${uri("media", "chat.js")}"></script>
</body></html>`
  }
  post(type, data = {}) { if (this.view) this.view.webview.postMessage({ type, ...data }) }
  postStatus(extra = {}) { this.post("status", { status: { ...this.d.client.status(), ...extra } }) }
  reveal() {
    if (this.view && this.view.show) this.view.show(true)
    else this.vs.commands.executeCommand("workbench.view.extension.bdcoder")
  }

  // ---- engine ----
  async ensure() {
    const client = this.d.client
    if (client.connected && client.agent) return true
    this.postStatus({ connecting: true })
    try {
      await this.d.connect({ start: true })
    } catch (e) {
      this.postStatus({ error: e.message })
      return false
    }
    this.postStatus()
    return client.connected && client.agent
  }
  async onConnected() {
    this.postStatus()
    if (!this.d.client.agent) return
    try {
      // the page for live previews; a remote window reaches it through VS Code's own tunnel
      const frame = await require("./visual-frame").frameUrl()
      const seen = frame && this.vs.env.asExternalUri ? String(await this.vs.env.asExternalUri(this.vs.Uri.parse(frame))) : frame
      this.post("visualFrame", { url: seen })
      this.info = await this.d.client.call("info", { directory: this.folder(), visuals: !!seen })
      this.post("info", { info: this.info })
      this.post("composer", { composer: this.composerView() })
      if (this.sessionId) await this.open(this.sessionId)
    } catch (e) { this.post("error", { text: e.message }) }
  }
  // "c:\x" from VS Code is the same folder the app saves as "C:\x".
  folder() { const f = this.d.folders()[0]; return f ? f.replace(/^([a-z]):/, (_m, d) => d.toUpperCase() + ":") : undefined }

  async onMessage(m) {
    if (await this.settings.onMessage(m, (type, data) => this.post(type, data))) return
    const c = this.d.client
    switch (m.type) {
      case "ready":
        this.postStatus()
        this.post("composer", { composer: this.composerView() })
        if (this.info) this.post("info", { info: this.info })
        if (await this.ensure()) {
          if (!this.info) await this.onConnected()
          if (this.sessionId) await this.open(this.sessionId)
        }
        return
      case "connect": if (await this.ensure()) await this.onConnected(); return
      case "send": return this.send(m.text, { files: m.files, thinking: m.thinking })
      case "stop": if (this.sessionId) await c.call("stop", { sessionId: this.sessionId }); return
      case "newChat": return this.newChat()
      case "openSession": return this.open(m.id)
      case "history": return this.post("history", { rows: await this.history() })
      case "permission": return c.call("permission", { permissionId: m.permissionId, decision: m.decision })
      case "answer": return c.call("answer", { formId: m.formId, answer: m.answer })
      case "dismiss": return c.call("dismiss", { formId: m.formId })
      case "setModel": return this.setModel(m.key)
      case "setMode": return this.setMode(m.mode)
      case "setCompactAt": return void await c.call("settings.set", { id: "compaction.percent", value: Number(m.percent) || 0 })
      case "setThinking": this.composer.thinking = m.level || ""; return
      case "setStyle": this.composer.style = m.style || "default"; if (this.sessionId) await c.call("mode", { sessionId: this.sessionId, style: this.composer.style }); return
      case "voice": return this.voice(m.action, m.run)
      case "deleteSession": return this.deleteSession(m.id, m.title)
      case "exportSession": return this.exportChat(m.id, m.title)
      case "importSessions": return this.importChats()
      case "rewind": return this.rewind(m)
      case "changes": return this.changes()
      case "undoFiles": return this.undoFiles(m.kind)
      case "shellStop": await c.call("call", { action: "shells.stop", args: { sessionId: this.sessionId, id: m.id } }); return this.refreshShells()
      case "shellStopAll": for (const s of this.shells || []) await c.call("call", { action: "shells.stop", args: { sessionId: this.sessionId, id: s.id } }).catch(() => {}); return this.refreshShells()
      case "shellBackground": await c.call("call", { action: "shells.background", args: { sessionId: this.sessionId, id: m.id } }); return this.refreshShells()
      case "shellInput": await c.call("call", { action: "shells.input", args: { sessionId: this.sessionId, id: m.id, text: String(m.text || "") } }); return this.refreshShells()
      case "attachSelection": return this.attachSelection()
      case "attachFile": return this.attachFiles()
      case "mention": return this.mention(!!m.typed)
      case "openLink": return this.vs.env.openExternal(this.vs.Uri.parse(m.href))
      case "copy": return this.vs.env.clipboard.writeText(String(m.text || ""))
      case "log": if (this.d.log) this.d.log("panel: " + String(m.text || "").slice(0, 2000)); return
      case "openSettings": return this.openSettingsEditor()
    }
  }

  async history() {
    if (!(await this.ensure())) return []
    return this.d.client.call("sessions", { dir: this.folder() })
  }
  async newChat() {
    this.sessionId = null
    this.session = null
    this.loadComposerDefaults()
    this.post("blank")
    this.shells = []
    this.post("shells", { list: [] })
    this.post("composer", { composer: this.composerView() })
  }
  async open(id) {
    if (!(await this.ensure())) return
    const s = await this.d.client.call("open", { sessionId: id })
    this.sessionId = s.id
    this.session = s
    this.composer.mode = s.planMode ? "plan" : s.access || "ask"
    this.composer.style = s.style || "default"
    this.composer.model = s.profile || this.composer.model
    this.post("session", { session: { ...s, model: s.profile } })
    this.refreshShells()
    this.post("composer", { composer: this.composerView() })
  }
  modeParams() {
    const mode = this.composer.mode
    return { access: mode === "plan" ? "ask" : mode, planMode: mode === "plan" }
  }
  async createSession(firstText) {
    const title = String(firstText || "").replace(/\s+/g, " ").trim().slice(0, 60) || undefined
    const s = await this.d.client.call("create", { dir: this.folder(), profile: this.composer.model || undefined, title, ...this.modeParams(), style: this.composer.style !== "default" ? this.composer.style : undefined })
    this.sessionId = s.id
    this.session = s
    this.post("sessionId", { id: s.id })
    return s
  }
  async send(text, { files = [], thinking } = {}) {
    if (!(await this.ensure())) return
    const c = this.d.client
    if (!this.sessionId) {
      const s = await this.createSession(text)
      this.post("event", { event: { type: "run.start", sessionId: this.sessionId } })
      this.post("titled", { title: s.title })
    }
    const level = thinking !== undefined ? thinking : this.composer.thinking
    await c.call("prompt", { sessionId: this.sessionId, text, files, reasoningEffort: level || undefined })
  }
  async setModel(key) {
    this.composer.model = key || ""
    if (this.sessionId && key) {
      try { await this.d.client.call("model", { sessionId: this.sessionId, profile: key }) }
      catch (e) { this.post("error", { text: e.message }) }
    }
  }
  async setMode(mode) {
    this.composer.mode = ["ask", "auto", "full", "plan"].includes(mode) ? mode : "ask"
    if (this.sessionId) await this.d.client.call("mode", { sessionId: this.sessionId, ...this.modeParams() })
  }
  onEvent(ev) {
    if (!ev || ev.sessionId !== this.sessionId) return
    this.post("event", { event: ev })
    // The running-shell chip above the composer follows the chat's commands.
    if (/^shell\./.test(ev.type) || ev.type === "done" || ((ev.type === "tool.start" || ev.type === "tool.end") && /^(bash|shell)$/.test(ev.name))) this.refreshShells()
  }

  /** The chat's running commands, like the app's chip and "Running command" cards. */
  async refreshShells() {
    clearTimeout(this.shellTimer)
    const id = this.sessionId
    if (!id || !this.d.client.connected || !this.d.client.agent) { this.shells = []; return this.post("shells", { list: [] }) }
    let list = []
    try {
      const all = await this.d.client.call("call", { action: "shells.list", args: { sessionId: id } })
      list = (Array.isArray(all) ? all : []).filter((s) => s.status === "running")
      for (const s of list) {
        try {
          const r = await this.d.client.call("call", { action: "shells.output", args: { sessionId: id, id: s.id, max: 4000 } })
          s.output = typeof r === "string" ? r : String((r && (r.text != null ? r.text : r.output)) || "")
        } catch { s.output = "" }
      }
    } catch {}
    if (id !== this.sessionId) return
    this.shells = list
    this.post("shells", { list: list.map((s) => ({ id: s.id, command: s.command || s.description || "", description: s.description || "", started: s.started, backgrounded: !!s.backgrounded, waiting: !!s.waitingForInput, writable: !!s.writable, prompt: s.waitingPrompt || "", output: s.output })) })
    if (list.length) this.shellTimer = setTimeout(() => this.refreshShells(), 1500)
  }

  /** Delete a chat for good, after VS Code's own confirmation. */
  async deleteSession(id, title) {
    if (!id) return
    const pick = await this.vs.window.showWarningMessage(`Delete the chat "${String(title || "New chat").slice(0, 80)}"? Its messages are removed for good (also in the BDCoder app and CLI).`, { modal: true }, "Delete")
    if (pick !== "Delete") return
    await this.d.client.call("delete", { sessionId: id })
    if (id === this.sessionId) await this.newChat()
    this.post("history", { rows: await this.history() })
  }

  /** A method this BDCoder does not have yet: say what to do instead of "Unknown method". */
  async callNew(method, params, opts) {
    try { return await this.d.client.call(method, params, opts) } catch (e) {
      if (/Unknown method/i.test(e.message)) throw new Error("This needs a newer BDCoder. Update the BDCoder app, then reconnect.")
      throw e
    }
  }
  show(session) {
    this.session = session
    this.post("session", { session: { ...session, model: session.profile } })
  }

  /**
   * Rewind to here: the chosen message and everything after it leave the chat, the
   * words go back into the box. A message sent just now has no id yet, so it is
   * looked up by its place from the end and its text.
   */
  async rewind({ messageId, text = "", fromEnd = 0 }) {
    if (!this.sessionId) return
    const pick = await this.vs.window.showWarningMessage("Rewind to this message?", { modal: true, detail: "This message and every reply after it are taken out of the chat, and your words go back into the box. Files the agent changed stay as they are." }, "Rewind")
    if (pick !== "Rewind") return
    const sessionId = this.sessionId
    let id = messageId
    if (!id) {
      const now = await this.d.client.call("open", { sessionId })
      const mine = now.items.filter((i) => i.kind === "user")
      const it = mine[mine.length - 1 - fromEnd]
      if (it && !it.id) throw new Error("This needs a newer BDCoder. Update the BDCoder app, then reconnect.")
      if (!it || it.text !== text) throw new Error("This message could not be found in the chat. Open the chat again, then rewind.")
      id = it.id
    }
    const s = await this.callNew("rewind", { sessionId, messageId: id, text })
    if (sessionId !== this.sessionId) return
    this.show(s)
    this.post("rewound")
  }
  /** What the agent changed last in this chat's files (for Undo / Redo under the latest message). */
  async changes() {
    let r = null
    try { if (this.sessionId) r = await this.d.client.call("changes", { sessionId: this.sessionId }) } catch {}
    this.post("changes", { changes: r })
  }
  async undoFiles(kind) {
    if (!this.sessionId || !["step", "turn", "redo"].includes(kind)) return
    this.show(await this.callNew("undo", { sessionId: this.sessionId, kind }))
  }

  // ---- chats as files: the same files as the app and the CLI ----
  async exportChat(id = this.sessionId, title = this.session && this.session.title) {
    if (!id) { this.vs.window.showInformationMessage("BDCoder: open a chat first."); return }
    const name = [...String(title || "chat").replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, 60).join("").replace(/[. ]+$/, "") || "chat"
    const day = new Date()
    const file = `BDCoder ${name} ${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}.json`
    const uri = await this.vs.window.showSaveDialog({ title: "Export chat", saveLabel: "Export", defaultUri: this.vs.Uri.file(path.join(os.homedir(), "Documents", file)), filters: { "BDCoder chat": ["json"] } })
    if (!uri) return
    await this.callNew("export", { sessionIds: [id], file: uri.fsPath })
    this.vs.window.showInformationMessage(`BDCoder: chat saved to ${uri.fsPath}`)
  }
  async importChats() {
    if (!(await this.ensure())) return
    const picked = await this.vs.window.showOpenDialog({ title: "Import chats", openLabel: "Import", canSelectMany: true, defaultUri: this.vs.Uri.file(path.join(os.homedir(), "Documents")), filters: { "BDCoder chat": ["json"] } })
    if (!picked || !picked.length) return
    const made = [], failed = []
    for (const uri of picked) {
      try { made.push(...(await this.callNew("import", { file: uri.fsPath, dir: this.folder(), profile: this.composer.model || undefined })).sessions) }
      catch (e) { failed.push(`${path.basename(uri.fsPath)}: ${e.message}`) }
    }
    if (failed.length) this.vs.window.showWarningMessage("BDCoder: could not import " + failed.join("; "))
    if (!made.length) return
    this.post("history", { rows: await this.history() })
    if (made.length === 1) { this.post("showChat"); await this.open(made[0].id) }
    this.vs.window.showInformationMessage(`BDCoder: ${made.length} chat${made.length === 1 ? "" : "s"} imported into this folder.`)
  }

  // ---- attachments and mentions ----
  attachSelection() {
    const ed = this.vs.window.activeTextEditor
    if (!ed || ed.selection.isEmpty) {
      this.vs.window.showInformationMessage("BDCoder: select some code in the editor first.")
      return false
    }
    // The bridge already keeps BDCoder told about the selection; @selection uses it.
    if (this.d.sendSelection) this.d.sendSelection(ed)
    const rel = this.vs.workspace.asRelativePath(ed.document.uri)
    const a = ed.selection.start.line + 1, b = ed.selection.end.line + 1
    this.post("insert", { text: `@${rel}:${a === b ? a : a + "-" + b}` })
    return true
  }
  async attachFiles() {
    const picked = await this.vs.window.showOpenDialog({ canSelectMany: true, defaultUri: this.d.folders()[0] ? this.vs.Uri.file(this.d.folders()[0]) : undefined, openLabel: "Attach" })
    if (!picked || !picked.length) return
    const images = []
    for (const uri of picked) {
      const ext = path.extname(uri.fsPath).toLowerCase()
      if (IMAGE_EXT[ext]) {
        const bytes = await this.vs.workspace.fs.readFile(uri)
        if (bytes.length > 8 * 1024 * 1024) { this.vs.window.showWarningMessage(`BDCoder: ${path.basename(uri.fsPath)} is over 8 MB.`); continue }
        images.push({ name: path.basename(uri.fsPath), mime: IMAGE_EXT[ext], data: Buffer.from(bytes).toString("base64") })
      } else this.post("insert", { text: "@" + this.vs.workspace.asRelativePath(uri) })
    }
    if (images.length) this.post("attach", { files: images })
  }
  async mention(typed) {
    const uris = await this.vs.workspace.findFiles("**/*", "**/{node_modules,.git,dist,release,out,build}/**", 2000)
    const items = [{ label: "@selection", description: "the code selected in the editor" }, { label: "@diagnostics", description: "problems VS Code reports" }]
    const ed = this.vs.window.activeTextEditor
    if (ed && ed.document.uri.scheme === "file") items.push({ label: "@" + this.vs.workspace.asRelativePath(ed.document.uri), description: "current file" })
    for (const u of uris.slice(0, 2000)) items.push({ label: "@" + this.vs.workspace.asRelativePath(u) })
    const pick = await this.vs.window.showQuickPick(items, { placeHolder: "Mention a file", matchOnDescription: true })
    if (pick) this.post("insert", { text: pick.label, replaceAt: typed })
    else this.post("focus")
  }

  /**
   * The mic, like the app's: record on this computer, then speech-to-text through
   * the chat's provider (OpenAI / Groq whisper...) or a local whisper. A clear
   * message when none is set up.
   */
  async voice(action, run) {
    const c = this.d.client
    const who = () => ({ sessionId: this.sessionId || undefined, profile: this.composer.model || undefined })
    const say = (data) => this.post("voice", { run, ...data })
    // Starting and dropping a recording never overlap: one waits for the other.
    const inOrder = (fn) => { const p = this.voiceQueue.then(fn); this.voiceQueue = p.catch(() => {}); return p }
    if (action === "cancel") return inOrder(() => c.call("voice.stop", { cancel: true }).catch(() => {}))
    if (!(await this.ensure())) return say({ state: "idle" })
    try {
      if (action === "start") {
        await inOrder(async () => {
          const st = await c.call("voice.status", who())
          if (!st.available) return say({ state: "idle", error: st.message || "No speech-to-text is set up." })
          await c.call("voice.start", {})
          say({ state: "recording" })
        })
        return
      }
      await this.voiceQueue
      const r = await c.call("voice.stop", who(), { timeoutMs: 180000 })
      return say({ state: "idle", text: r.text || "", error: r.text ? "" : "No speech was heard. Try again a little closer to the microphone." })
    } catch (e) {
      // before 0.3.48 the engine could not record on Windows by itself
      const old = process.platform === "win32" && /needs sox or ffmpeg/i.test(e.message)
      return say({ state: "idle", error: old ? "The microphone needs BDCoder 0.3.48 or newer. In the BDCoder app open Settings, App Updates and update, then restart VS Code." : e.message })
    }
  }

  /** BDCoder Settings in an editor tab: the app's left navigation and pages, full width. */
  openSettingsEditor(page) {
    const media = this.vs.Uri.joinPath(this.d.extensionUri, "media")
    const lib = this.vs.Uri.joinPath(this.d.extensionUri, "lib")
    for (const p of this.editors) { p.reveal(); if (page) p.webview.postMessage({ type: "settings.show", page }); return p }
    const panel = this.vs.window.createWebviewPanel("bdcoder.settings", "BDCoder Settings", this.vs.ViewColumn ? this.vs.ViewColumn.Active : 1, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media, lib] })
    panel.iconPath = this.vs.Uri.joinPath(this.d.extensionUri, "media", "bdcoder.svg")
    const post = (type, data = {}) => panel.webview.postMessage({ type, ...data })
    panel.webview.onDidReceiveMessage((m) => {
      if (m && m.type === "ready") return post("status", { status: this.d.client.status() })
      if (m && m.type === "log") return this.d.log && this.d.log("settings: " + m.text)
      return this.settings.onMessage(m, post).catch((e) => post("settings.error", { text: e.message }))
    })
    panel.webview.html = this.html(panel.webview, { mode: "settings", page: page || "general" })
    this.editors.add(panel)
    panel.onDidDispose(() => this.editors.delete(panel))
    return panel
  }
  /** Show BDCoder Settings inside the chat panel. */
  showSettings(page) { this.reveal(); this.post("showSettings", { page: page || null }) }

  /** Commands: put text in the composer (and send it). */
  async ask(text, { send = false } = {}) {
    this.reveal()
    await new Promise((r) => setTimeout(r, this.view ? 0 : 600))
    if (send) {
      this.post("prefill", { text, send: true })
    } else this.post("prefill", { text })
  }
}

module.exports = { ChatPanel, VIEW_ID }
