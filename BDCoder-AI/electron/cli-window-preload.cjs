"use strict"
// BDCoder CLI window: the page sends keys/mouse and gets frames. Nothing else.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("cliHost", {
  input: (text) => ipcRenderer.send("cli:input", String(text)),
  resize: (cols, rows) => ipcRenderer.send("cli:resize", { cols, rows }),
  dragEnd: () => ipcRenderer.send("cli:dragend"),
  restart: () => ipcRenderer.send("cli:restart"),
  onFrame: (fn) => ipcRenderer.on("cli:frame", (_e, msg) => fn(msg)),
  onExit: (fn) => ipcRenderer.on("cli:exit", (_e, msg) => fn(msg)),
})
