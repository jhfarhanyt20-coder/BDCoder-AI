"use strict"
// The BDCoder chat view (Activity Bar). Holds the current chat and composer
// choices, forwards the webview's actions to the engine (lib/client.js) and
// the engine's events back to the webview.
const path = require("path")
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
    const csp = `default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};`
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${uri("media", "chat.css")}"><title>BDCoder</title></head>
<body data-mode="${mode}" data-page="${page}">
<div class="top"><span class="status-dot off" id="dot"></span><span class="title" id="title">New chat</span>
<button class="icon-btn" id="newChat" title="New chat">＋</button><button class="icon-btn chats-btn" id="historyBtn" title="Chats in this folder" data-label="Chats">☰ Chats</button><button class="icon-btn" id="settingsBtn" title="BDCoder settings">⚙</button></div>
<div class="banner hidden" id="banner"></div>
<div class="history hidden" id="history"><div class="history-head"><h3>Chats in this folder</h3><button class="icon-btn" id="historyNew" title="New chat" data-label="New chat">＋ New chat</button></div><div id="historyList"></div></div>
<div class="chat" id="main"><div class="welcome" id="welcome"><b>BDCoder</b><br>Ask about this project, or have BDCoder change it.<br>Type @ to mention a file, or attach your selection.<div class="recent hidden" id="recent"></div></div><div id="items"></div><div class="working hidden" id="working"><span></span><span></span><span></span></div><div id="cards"></div></div>
<div class="settings hidden" id="settingsView"><nav class="snav" id="snav"></nav><div class="spage" id="spage"></div><div class="stoast hidden" id="stoast"></div></div>
<div class="todos hidden" id="todos"></div>
<div class="composer" id="composer"><div class="queued hidden" id="queued"></div><div class="chips" id="chips"></div>
<textarea class="input" id="input" rows="3" placeholder="Ask BDCoder…"></textarea>
<div class="controls"><select id="model" title="Model"></select><select id="mode" title="Permission mode"><option value="ask">Ask</option><option value="auto">Auto</option><option value="full">Full Access</option><option value="plan">Plan mode</option></select><select id="thinking" title="Thinking level"></select><select id="style" title="Answer style"></select>
<span class="grow"></span><button class="icon-btn" id="mention" title="Mention a file (@)">@</button><button class="icon-btn" id="attachSel" title="Attach the current selection">⧉</button><button class="icon-btn" id="attachFile" title="Attach files">📎</button><button class="icon-btn voice-btn" id="mic" title="Voice input: speak, then check the text in the box">🎤</button><button class="btn send" id="send">Send</button></div></div>
<script nonce="${nonce}" src="${uri("media", "app/purify.min.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/marked.min.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/markdown.js")}"></script><script nonce="${nonce}" src="${uri("media", "app/icons.js")}"></script><script nonce="${nonce}" src="${uri("lib", "render.js")}"></script><script nonce="${nonce}" src="${uri("media", "settings.js")}"></script><script nonce="${nonce}" src="${uri("media", "chat.js")}"></script>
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
      this.info = await this.d.client.call("info", { directory: this.folder() })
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
      case "setThinking": this.composer.thinking = m.level || ""; return
      case "setStyle": this.composer.style = m.style || "default"; if (this.sessionId) await c.call("mode", { sessionId: this.sessionId, style: this.composer.style }); return
      case "voice": return this.voice(m.action)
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
  async voice(action) {
    const c = this.d.client
    if (!(await this.ensure())) return this.post("voice", { state: "idle" })
    try {
      if (action === "start") {
        const st = await c.call("voice.status", { sessionId: this.sessionId || undefined, profile: this.composer.model || undefined })
        if (!st.available) return this.post("voice", { state: "idle", error: st.message || "No speech-to-text is set up." })
        await c.call("voice.start", {})
        return this.post("voice", { state: "recording" })
      }
      const r = await c.call("voice.stop", { sessionId: this.sessionId || undefined, profile: this.composer.model || undefined }, { timeoutMs: 180000 })
      return this.post("voice", { state: "idle", text: r.text || "", error: r.text ? "" : "No speech was heard. Try again a little closer to the microphone." })
    } catch (e) {
      return this.post("voice", { state: "idle", error: e.message })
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
