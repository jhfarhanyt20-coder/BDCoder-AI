"use strict"
// A tray click must bring back the app window only. It used to take
// BrowserWindow.getAllWindows()[0], which can be the hidden Computer Use badge
// ("BDCoder is using your computer"), so the badge popped up long after
// Computer Use had ended. Also: the tray can stop Computer Use, and a
// leftover "in control" state is cleared.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const root = path.join(__dirname, "..")
const main = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n")
const backend = fs.readFileSync(path.join(root, "electron", "backend.cjs"), "utf8").replace(/\r\n/g, "\n")
let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }

// 1. showMainWindow uses the remembered app window, never "the first window".
{
  assert.doesNotMatch(main, /getAllWindows\(\)\[0\]/, "never 'the first window': it can be the badge")
  assert.match(main, /let mainWindow = null\s*\nfunction createWindow\(\)/)
  assert.match(main, /\n  \}\)\n  mainWindow = win\n  win\.on\("closed", \(\) => \{ if \(mainWindow === win\) mainWindow = null \}\)/)
  const start = main.indexOf("function showMainWindow()")
  const body = main.slice(start, main.indexOf("\n}\n", start) + 2)
  const shown = []
  const make = (name) => ({ name, isDestroyed: () => false, isMinimized: () => false, isVisible: () => false, show() { shown.push(name) }, focus() {}, restore() {} })
  const badge = make("badge"), app = make("app")
  const ctx = vm.createContext({ require: () => ({ computerSweep() {} }), BrowserWindow: { getAllWindows: () => [badge, app] }, createWindow: () => "created", mainWindow: app })
  vm.runInContext(body, ctx)
  vm.runInContext("showMainWindow()", ctx)
  assert.deepEqual(shown, ["app"], "the tray shows the app, not the Computer Use badge")
  vm.runInContext("mainWindow = null", ctx)
  assert.equal(vm.runInContext("showMainWindow()", ctx), "created", "no app window: a new one is made")
  ok("tray click: only the app window comes back, never the hidden badge")
}

// 2. The tray can stop Computer Use; leftovers are cleared.
{
  assert.match(main, /label: active \? "Stop Computer Use  \(Ctrl\+Alt\+Esc\)" : "Stop Computer Use", click: stopComputer, enabled: active/)
  assert.match(main, /computerKillSwitch\("tray"\)/)
  assert.match(main, /function showMainWindow\(\) \{[\s\S]{0,200}computerSweep\(\)/, "opening from the tray clears a leftover state")
  assert.match(backend, /function computerSweep\(\) \{[\s\S]{0,200}engine\.runs\.size > 0\) return false/)
  assert.match(backend, /function ensureComputerKillKey\(\)/)
  assert.match(backend, /ensureComputerKillKey\(\)\s*\n\s*showComputerBadge\(\)/, "Ctrl+Alt+Esc is (re)registered when control starts")
  assert.match(backend, /module\.exports = \{ computerKillSwitch: \(source\) => computerKillSwitch\(source \|\| "tray"\), computerSweep, computerState,/)
  ok("tray: Stop Computer Use item, leftover state cleared, kill key re-registered")
}
console.log(`computer-tray: ${passed} passed`)
