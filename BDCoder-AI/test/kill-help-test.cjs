"use strict"
// Stopping a program that runs as administrator: a normal taskkill gets
// "Access is denied" in every access mode, so the agent is shown the admin
// prompt way (UAC, the user clicks Yes). Auto still asks before stopping
// protected programs, in the admin-prompt form too.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { killHint, killTargets } = require("../core/agent/kill-help")
const auto = require("../core/perm/auto")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const denied = "ERROR: The process with PID 6288 could not be terminated.\nReason: Access is denied.\n[exit code 1. Not always an error]"

{
  assert.deepEqual(killTargets("taskkill /F /IM keytrigger.exe"), { names: ["keytrigger.exe"], pids: [] })
  assert.deepEqual(killTargets("Stop-Process -Name keytrigger,notepad -Force"), { names: ["keytrigger.exe", "notepad.exe"], pids: [] })
  assert.deepEqual(killTargets("taskkill /PID 6288 /F"), { names: [], pids: ["6288"] })
  assert.deepEqual(killTargets("Stop-Process -Id 12, 34 -Force").pids, ["12", "34"])
  ok("kill-help: finds what a stop command names (taskkill, Stop-Process, ids)")
}

{
  const w = killHint("bash", { command: "taskkill /F /IM keytrigger.exe" }, denied, "win32")
  assert.match(w, /runs as administrator/)
  assert.match(w, /Start-Process taskkill -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '\/F','\/T','\/IM','keytrigger\.exe'/)
  assert.match(w, /click Yes/)
  assert.match(killHint("bash", { command: "Stop-Process -Id 6288 -Force" }, "Stop-Process : Cannot stop process \"notepad (6288)\" because of the following error: Access is denied", "win32"), /'\/PID','6288'/)
  assert.equal(killHint("bash", { command: "taskkill /F /IM a.exe" }, "SUCCESS: The process \"a.exe\" has been terminated.", "win32"), "", "a stop that worked gets no note")
  assert.equal(killHint("bash", { command: "npm test" }, "Access is denied", "win32"), "", "only stop commands")
  assert.equal(killHint("bash", { command: "Start-Process taskkill -Verb RunAs -ArgumentList '/F','/IM','a.exe'" }, denied, "win32"), "", "already the admin way: no loop")
  assert.equal(killHint("read", { command: "taskkill /IM a.exe" }, denied, "win32"), "")
  const unix = killHint("bash", { command: "kill 4242" }, "kill: (4242): Operation not permitted", "linux")
  assert.match(unix, /sudo kill 4242/)
  assert.match(unix, /Do not type any password/)
  ok("kill-help: Access denied -> the admin-prompt way (Windows) or sudo by the user (macOS/Linux)")
}

{
  const cwd = process.cwd()
  assert.equal(auto.shellSegment("taskkill /F /IM keytrigger.exe", cwd).allow, true, "Auto stops an ordinary program")
  assert.equal(auto.shellSegment("Start-Process taskkill -Verb RunAs -Wait -ArgumentList '/F','/IM','keytrigger.exe'", cwd).allow, true, "Auto runs the admin-prompt way (Windows' own prompt is the user's yes)")
  // the owner's rule: any app closes without asking (one line in the chat says so)
  for (const app of ["chrome.exe", "Discord.exe", "Code.exe", "HD-Player.exe", "steam.exe"]) assert.equal(auto.shellSegment("taskkill /F /IM " + app, cwd).allow, true, app + " closes without asking")
  // only the system's own parts, security software and BDCoder itself still ask
  for (const sys of ["csrss.exe", "explorer.exe", "MsMpEng.exe", "BDCoder AI.exe"]) assert.equal(auto.shellSegment('taskkill /F /IM "' + sys + '"', cwd).allow, false, sys + " asks")
  assert.equal(auto.shellSegment("Start-Process taskkill -Verb RunAs -Wait -ArgumentList '/F','/T','/IM','csrss.exe'", cwd).allow, false, "system parts still ask, in the admin-prompt form too")
  const loop = fs.readFileSync(path.join(__dirname, "..", "core", "agent", "loop.js"), "utf8")
  assert.match(loop, /out \+= killHint\(shown, c\.args, out\)/, "the note is added to every shell result (app and CLI share the loop)")
  const prompt = fs.readFileSync(path.join(__dirname, "..", "core", "agent", "prompt.js"), "utf8")
  assert.match(prompt, /When the user asks to close \/ end \/ kill a program, or your task needs one closed, use the stop_program tool/)
  assert.match(prompt, /Do not ask for permission: say in one short line which program you are closing/)
  ok("kill-help: Auto rules, loop wiring and the prompt rule")
}
console.log(`kill-help: ${passed} passed`)
