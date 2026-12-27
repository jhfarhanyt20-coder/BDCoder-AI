"use strict"
/**
 * Preload: exposes the `window.vibe` API the renderer (renderer/app.js) expects.
 * Every method is a thin IPC call to electron/backend.cjs; engine events arrive
 * on the "vibe:event" channel through onEvent().
 */
const { contextBridge, ipcRenderer, webUtils } = require("electron")

const call = (name) => (arg) => ipcRenderer.invoke("vibe:" + name, arg)

const api = {
  // backend info
  info: call("info"),
  setMode: call("setMode"),
  windowTheme: call("windowTheme"),
  windowMinimize: call("windowMinimize"),
  windowMaximize: call("windowMaximize"),
  windowClose: call("windowClose"),
  trustList: call("trustList"),
  trustRevoke: call("trustRevoke"),

  // usage
  getAllUsage: call("getAllUsage"),
  clearSessionRules: call("clearSessionRules"),
  // Blueprint (plan mode) of a chat: {sessionID} reads it, {sessionID, on} sets it
  planMode: call("planMode"),
  // Tether (VS Code bridge)
  tetherStatus: call("tetherStatus"),
  tetherAttach: call("tetherAttach"),
  phoneRemoteStatus: call("phoneRemoteStatus"),
  phoneRemoteSet: call("phoneRemoteSet"),
  phoneRemoteCode: call("phoneRemoteCode"),
  phoneRemoteForget: call("phoneRemoteForget"),
  // composer: vim keys, custom shortcuts, voice input and answer styles
  composerGet: call("composerGet"),
  composerSet: call("composerSet"),
  voiceStatus: call("voiceStatus"),
  voiceTranscribe: call("voiceTranscribe"),
  voiceEndpointGet: call("voiceEndpointGet"),
  voiceEndpointSet: call("voiceEndpointSet"),
  voiceEndpointClear: call("voiceEndpointClear"),
  voiceEndpointKey: call("voiceEndpointKey"),
  folderTrustStatus: call("folderTrustStatus"),
  folderTrustSet: call("folderTrustSet"),
  folderTrustSeed: call("folderTrustSeed"),
  workspaceBackupGet: call("workspaceBackupGet"),
  workspaceBackupSet: call("workspaceBackupSet"),
  adminHelperStatus: call("adminHelperStatus"),
  adminHelperSet: call("adminHelperSet"),
  stylesList: call("stylesList"),
  sessionStyle: call("sessionStyle"),

  // browser control
  browserCreateTab: call("browserCreateTab"),
  browserCloseTab: call("browserCloseTab"),
  browserListTabs: call("browserListTabs"),
  browserCurrent: call("browserCurrent"),
  browserNavigate: call("browserNavigate"),
  browserScreenshot: call("browserScreenshot"),
  browserEvaluate: call("browserEvaluate"),
  browserSnapshot: call("browserSnapshot"),
  browserClick: call("browserClick"),
  browserFill: call("browserFill"),
  browserPress: call("browserPress"),
  browserScroll: call("browserScroll"),
  browserClickAt: call("browserClickAt"),
  browserType: call("browserType"),
  // Main-process agent commands are routed to the visible in-app browser dock.
  browserCommandResult: (payload) => ipcRenderer.invoke("vibe:browserCommandResult", payload),
  onBrowserCommand(cb) {
    if (typeof cb !== "function") return () => {}
    const h = (_event, payload) => {
      try { cb(payload) } catch {}
    }
    ipcRenderer.on("vibe:browser-command", h)
    return () => ipcRenderer.removeListener("vibe:browser-command", h)
  },

  // split view: open the second chat, and talk between the two chats of the window
  paneOpen: call("paneOpen"),
  panePost: call("panePost"),
  onPane(cb) {
    if (typeof cb !== "function") return () => {}
    const h = (_event, payload) => {
      try { cb(payload) } catch {}
    }
    ipcRenderer.on("vibe:pane", h)
    return () => ipcRenderer.removeListener("vibe:pane", h)
  },

  // sessions
  listSessions: call("listSessions"),
  sideNotes: call("sideNotes"),
  createSession: call("createSession"),
  getMessages: call("getMessages"),
  renameSession: call("renameSession"),
  deleteSession: call("deleteSession"),
  exportSessions: call("exportSessions"),
  importSessions: call("importSessions"),
  revertSession: call("revertSession"),
  undoSession: call("undoSession"),
  listSnapshots: call("listSnapshots"),
  listStepSnapshots: call("listStepSnapshots"),
  previewSnapshot: call("previewSnapshot"),
  undoStepSession: call("undoStepSession"),
  redoSession: call("redoSession"),
  listRedo: call("listRedo"),
  getTrail: call("getTrail"),

  // runs
  prompt: call("prompt"),
  queuePrompt: call("queuePrompt"),
  resumeRun: call("resumeRun"),
  interrupt: call("interrupt"),
  compactSession: call("compactSession"),
  getCompactionSettings: call("getCompactionSettings"),
  setCompactionSettings: call("setCompactionSettings"),
  configCheck: call("configCheck"),

  // background shell jobs
  listShells: call("listShells"),
  shellOutput: call("shellOutput"),
  shellInput: call("shellInput"),
  backgroundSession: call("backgroundSession"),
  backgroundShell: call("backgroundShell"),
  cancelShell: call("cancelShell"),

  // permissions
  setPermissions: call("setPermissions"),
  listPermissionRequests: call("listPermissionRequests"),
  replyPermission: call("replyPermission"),

  // question forms
  listForms: call("listForms"),
  replyForm: call("replyForm"),
  cancelForm: call("cancelForm"),

  // models / providers
  listModels: call("listModels"),
  listAllModels: call("listAllModels"),
  providerCatalog: call("providerCatalog"),
  listModelLimits: call("listModelLimits"),
  setModel: call("setModel"),
  providerList: call("providerList"),
  providerSave: call("providerSave"),
  providerRemove: call("providerRemove"),
  providerDraftSave: call("providerDraftSave"),
  providerDraftLoad: call("providerDraftLoad"),
  providerDraftRemove: call("providerDraftRemove"),
  providerDisabled: call("providerDisabled"),
  providerKey: call("providerKey"),
  providerModels: call("providerModels"),
  providerModel: call("providerModel"),
  providerMeta: call("providerMeta"),
  fallbackGet: call("fallbackGet"),
  fallbackSave: call("fallbackSave"),
  fallbackReset: call("fallbackReset"),

  // project / workspace
  cwd: call("cwd"),
  setDirectory: call("setDirectory"),
  getDirectory: call("getDirectory"),
  // code panel: the open project's files (read, save, list)
  codeTree: call("codeTree"),
  codeRead: call("codeRead"),
  codeWrite: call("codeWrite"),
  gitBranch: call("gitBranch"),
  pickProject: call("pickProject"),
  pickAttachments: call("pickAttachments"),
  readAttachment: call("readAttachment"),
  // Dropped files: the real path is read here from the dropped File object
  // (a File made in the page has no path), then the backend reads the files.
  attachDropped: (files) => {
    const paths = []
    for (const f of Array.from(files || [])) {
      try { const p = webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(f) : f && f.path; if (p) paths.push(p) } catch {}
    }
    return ipcRenderer.invoke("vibe:dropAttachments", { paths })
  },

  // agents + config pages
  ensureAgent: call("ensureAgent"),
  switchAgent: call("switchAgent"),
  listAgents: call("listAgents"),
  setAgentDisabled: call("setAgentDisabled"),
  mcpList: call("mcpList"),
  mcpAdd: call("mcpAdd"),
  mcpRemove: call("mcpRemove"),
  subagentCreate: call("subagentCreate"),
  subagentList: call("subagentList"),
  subagentStatus: call("subagentStatus"),
  subagentResult: call("subagentResult"),
  subagentDetails: call("subagentDetails"),
  subagentResume: call("subagentResume"),
  subagentStop: call("subagentStop"),
  crewChanges: call("crewChanges"),
  crewMerge: call("crewMerge"),
  crewDiscard: call("crewDiscard"),
  subagentToggle: call("subagentToggle"),
  computerUseGet: call("computerUseGet"),
  commandsList: call("commandsList"),
  hooksList: call("hooksList"),
  openSettingsFolder: call("openSettingsFolder"),
  computerUseSet: call("computerUseSet"),
  toolIndexGet: call("toolIndexGet"),
  toolIndexSet: call("toolIndexSet"),
  webSearchStatus: call("webSearchStatus"),
  webSearchSet: call("webSearchSet"),
  connectorsList: call("connectorsList"),
  connectorConnect: call("connectorConnect"),
  connectorCancel: call("connectorCancel"),
  connectorDisconnect: call("connectorDisconnect"),
  // Schedules (sidebar → Schedules)
  schedulesList: call("schedulesList"),
  scheduleSave: call("scheduleSave"),
  scheduleDelete: call("scheduleDelete"),
  scheduleToggle: call("scheduleToggle"),
  scheduleRun: call("scheduleRun"),
  scheduleHistory: call("scheduleHistory"),
  schedulePick: call("schedulePick"),
  pluginList: call("pluginList"),
  pluginAdd: call("pluginAdd"),
  pluginRemove: call("pluginRemove"),
  builtins: call("builtins"),
  installBuiltinPlugin: call("installBuiltinPlugin"),
  removeBuiltinPlugin: call("removeBuiltinPlugin"),
  marketplace: call("marketplace"),
  installSkill: call("installSkill"),
  removeSkill: call("removeSkill"),
  importGitHubSkills: call("importGitHubSkills"),
  installCustomSkill: call("installCustomSkill"),
  removeCustomSkill: call("removeCustomSkill"),
  registryAdd: call("registryAdd"),
  registryRemove: call("registryRemove"),

  // memory + todos
  memoryPath: call("memoryPath"),
  memoryList: call("memoryList"),
  memoryAdd: call("memoryAdd"),
  memoryRemove: call("memoryRemove"),
  openMemoryFile: call("openMemoryFile"),
  todoList: call("todoList"),
  todoSave: call("todoSave"),

  // cli / account screens
  cliInfo: call("cliInfo"),
  cliInstallTested: call("cliInstallTested"),
  cliUpdateCheck: call("cliUpdateCheck"),
  authStatus: call("authStatus"),
  authConnect: call("authConnect"),
  authDisconnect: call("authDisconnect"),
  upgradeInfo: call("upgradeInfo"),
  startUpgrade: call("startUpgrade"),

  // misc
  ownerScan: call("ownerScan"),
  ownerVerify: call("ownerVerify"),
  notify: call("notify"),
  openExternal: call("openExternal"),
  restartEvents: call("restartEvents"),
  logError: call("logError"),
  openErrorLog: call("openErrorLog"),
  toast: (m) => ipcRenderer.invoke("vibe:notify", { title: "BDCoder AI", body: String(m || "") }).catch(() => {}),

  // ---- desktop app auto-update (stable channel, production only) ----
  appUpdateStatus: call("appUpdateStatus"),
  appUpdateSetPrefs: call("appUpdateSetPrefs"),
  checkForAppUpdate: (arg) => ipcRenderer.invoke("vibe:appUpdateCheck", arg),
  downloadAppUpdate: () => ipcRenderer.invoke("vibe:appUpdateDownload"),
  installAppUpdate: () => ipcRenderer.invoke("vibe:appUpdateInstall"),
  onAppUpdateEvent(cb) {
    if (typeof cb !== "function") return () => {}
    const h = (_event, payload) => {
      try { cb(payload) } catch {}
    }
    ipcRenderer.on("vibe:app-update-event", h)
    return () => ipcRenderer.removeListener("vibe:app-update-event", h)
  },

  // live engine events -> renderer handlers
  onEvent(cb) {
    const h = (_e, payload) => {
      try {
        cb(payload)
      } catch {}
    }
    ipcRenderer.on("vibe:event", h)
    return () => ipcRenderer.removeListener("vibe:event", h)
  },
}

// window.bdcoder is the new name; window.vibe stays (the renderer and older add-ons use it).
contextBridge.exposeInMainWorld("vibe", api)
contextBridge.exposeInMainWorld("bdcoder", api)
