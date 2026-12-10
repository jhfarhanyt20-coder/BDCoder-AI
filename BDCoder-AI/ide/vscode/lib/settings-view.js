"use strict"
// Extension side of the BDCoder Settings view (in the chat panel and in an
// editor tab). Loads a page from the engine, builds it (lib/settings-pages.js)
// and carries out the webview's changes: BDCoder settings through the engine,
// this VS Code's own settings through the VS Code API. Keys are asked for in a
// password box and go only to BDCoder's key store.
const fs = require("fs")
const path = require("path")
const { NAV, PAGE_IDS, buildPage } = require("./settings-pages")

const VS_KEYS = { "chat.showAgentFiles": "showAgentFiles", "chat.agentFilesAfter": "agentFilesAfter", "engine.autoStart": "engineAutoStart", "engine.path": "enginePath", "keyboard.sendWith": "sendWith", "appearance.answerStyle": "answerStyle" }

class SettingsController {
  /** deps: { vscode, client, ensure(), folders(), sync, styles(), openApp(), extensionVersion } */
  constructor(deps) {
    this.d = deps
    this.vs = deps.vscode
  }
  cfg() { return this.vs.workspace.getConfiguration("bdcoder") }
  vsValues() {
    const c = this.cfg()
    return {
      engineAutoStart: c.get("engine.autoStart", true), enginePath: c.get("engine.path", ""), sendWith: c.get("keyboard.sendWith", "enter"),
      answerStyle: c.get("appearance.answerStyle", "default"), showAgentFiles: c.get("chat.showAgentFiles", "edits"), agentFilesAfter: c.get("chat.agentFilesAfter", "close"), styles: this.d.styles ? this.d.styles() : [], extensionVersion: this.d.extensionVersion || "",
    }
  }

  async load(page) {
    const id = PAGE_IDS.includes(page) ? page : "general"
    if (!(await this.d.ensure())) throw new Error("BDCoder is not connected.")
    const data = await this.d.client.call("page", { page: id, directory: this.d.folders()[0] })
    if (this.d.sync && data.settings) this.d.sync.applyFromBDCoder(data.settings).catch(() => {})
    return buildPage(id, data, this.vsValues())
  }

  /** One message from the webview; post(type, data) answers it. Returns true when handled. */
  async onMessage(m, post) {
    if (!m || typeof m.type !== "string" || !m.type.startsWith("settings.")) return false
    const show = async (page) => {
      try { post("settings.page", { page: await this.load(page) }) }
      catch (e) { post("settings.page", { page: { id: page, title: page, error: e.message, cards: [] } }) }
    }
    try {
      switch (m.type) {
        case "settings.nav": post("settings.nav", { nav: NAV }); if (m.page) await show(m.page); break
        case "settings.open": await show(m.page); break
        case "settings.set": {
          const key = String(m.setting || "")
          if (key.startsWith("vscode:")) {
            const sub = key.slice(7)
            if (!VS_KEYS[sub]) throw new Error("Unknown VS Code setting.")
            await this.cfg().update(sub, m.value, this.vs.ConfigurationTarget.Global)
          } else {
            await this.d.client.call("pageAction", { action: "setting", args: { id: key, value: m.value }, directory: this.d.folders()[0] })
          }
          await show(m.page)
          break
        }
        case "settings.action": await this.action(m, post); await show(m.page); break
        case "settings.vscode": await this.vs.commands.executeCommand("workbench.action.openSettings", "@ext:jhfarhanyt20-coder.bdcoder-tether"); break
      }
    } catch (e) {
      post("settings.error", { text: e.message })
      if (m.page) await show(m.page)
    }
    return true
  }

  async action(m, post) {
    const args = m.args && typeof m.args === "object" ? m.args : {}
    const call = (action, extra) => this.d.client.call("pageAction", { action, args: { ...args, ...(extra || {}) }, directory: this.d.folders()[0] })
    switch (m.action) {
      case "openApp": return this.d.openApp ? this.d.openApp() : undefined
      case "vscodeTheme": return this.vs.commands.executeCommand("workbench.action.selectTheme")
      case "vscodeKeybindings": return this.vs.commands.executeCommand("workbench.action.openGlobalKeybindings", "BDCoder")
      case "openFile": {
        const file = String(args.file || "")
        if (!file) return
        if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, /\.json$/i.test(file) ? (/memories/i.test(file) ? "[]\n" : "{}\n") : "", { mode: 0o600 }) }
        return this.vs.window.showTextDocument(this.vs.Uri.file(file))
      }
      case "openFolder": {
        const dir = String(args.file || "")
        if (!dir) return
        fs.mkdirSync(dir, { recursive: true })
        return this.vs.commands.executeCommand("revealFileInOS", this.vs.Uri.file(dir))
      }
      case "providerKey": {
        // Asked in VS Code's password box; it goes straight to BDCoder's encrypted key store.
        const key = await this.vs.window.showInputBox({ prompt: `API key for ${args.name || args.id}. BDCoder stores it encrypted; it is never saved in VS Code settings. Leave empty to remove it.`, password: true, ignoreFocusOut: true })
        if (key === undefined) return
        await call("providerKey", { key })
        return post("settings.toast", { text: key ? "Key saved." : "Key removed." })
      }
      case "websearchKey": {
        await call("websearchKey", { key: m.remove ? "" : String(m.value || "") })
        return post("settings.toast", { text: m.remove ? "Key removed." : "Key saved." })
      }
      case "trustRevoke": case "memoryAdd": case "memoryRemove": case "scheduleEnable": case "mcpAdd": case "mcpRemove": case "skillsImport": case "extensionsReload":
        await call(m.action, m.fields || {})
        return post("settings.toast", { text: "Saved." })
      default: throw new Error(`Unknown action "${m.action}".`)
    }
  }
}

module.exports = { SettingsController, VS_KEYS }
