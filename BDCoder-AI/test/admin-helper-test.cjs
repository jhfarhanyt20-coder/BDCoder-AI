"use strict"
// Admin helper + stop_program: closing programs that run as administrator.
// Nothing is installed here: the rules, the Task Scheduler setup, the helper
// script and the tool's answers are checked with fakes.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const helper = require("../core/admin-helper")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n")

{
  const r = helper.checkTargets({ names: ["keytrigger", "game.exe", "csrss.exe", "MsMpEng.exe", "explorer", "a;b.exe", "BDCoder AI.exe"], pids: [4, 0, 1234, process.pid, "x"] })
  assert.deepEqual(r.ok, { names: ["keytrigger.exe", "game.exe"], pids: [1234] })
  for (const n of ["csrss.exe", "MsMpEng.exe", "explorer.exe", "a;b.exe", "BDCoder AI.exe", "4", "0", String(process.pid), "x"]) assert.ok(r.refused.includes(n), `refuses ${n}`)
  ok("admin helper: only plain names / ids; never Windows, security, the shell or BDCoder")
}

{
  const xml = helper.taskXml()
  assert.match(xml, /<RunLevel>HighestAvailable<\/RunLevel>/)
  assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/, "runs only for this signed-in user")
  assert.doesNotMatch(xml, /<Triggers>/, "never on a schedule: only when BDCoder asks")
  assert.match(xml, /-EncodedCommand [A-Za-z0-9+/=]{100,}<\/Arguments>/, "its code is inside the task (only an admin can change it)")
  const script = helper.helperScript()
  assert.match(script, /Stop-Process -Id \$t\.Id -Force/)
  assert.doesNotMatch(script, /Start-Process|Invoke-Expression|iex |Set-ItemProperty|New-Item|Remove-Item -Recurse|& \$/i, "it can only stop programs")
  assert.match(script, /Remove-Item -LiteralPath \$req -Force/, "a request is used once")
  assert.match(script, /StartsWith\(\(\$env:SystemRoot \+ '\\'\)\.ToLower\(\)\)/, "never stops anything under C:\\Windows")
  assert.match(script, /'\^\[A-Za-z0-9 _\.\(\)\+-\]\{1,80\}\\\.exe\$'/, "the helper checks names again itself")
  ok("admin helper: on-demand task for this user, code sealed in the task, stop-only script")
}

{
  const { stop_program, targetsOf, commandFor } = require("../core/tools/process")
  assert.deepEqual(targetsOf({ name: "game", pids: [12] }), { names: ["game"], pids: [12] })
  if (process.platform === "win32") assert.equal(commandFor({ names: ["game"], pids: [12] }), "taskkill /F /T /IM game.exe /PID 12")
  assert.equal(stop_program.perm({ name: "chrome" }).tool, "bash", "same permission check as the shell command (Auto asks for browsers etc.)")
  const tools = require("../core/tools")
  assert.ok(tools.ALL.some((t) => t.name === "stop_program"), "a built-in tool (app and CLI)")
  ok("stop_program: targets, permission check, registered for app and CLI")
}

async function main() {
  if (process.platform === "win32") {
    // Access denied, helper OFF: the answer explains both ways and stops nothing
    const cp = require("node:child_process")
    const origExec = cp.execFile
    const origStatus = helper.status, origStop = helper.stop
    const denied = (file, args, opts, cb) => cb(Object.assign(new Error("x"), { code: 1 }), "", "ERROR: The process \"keytrigger.exe\" with PID 10 could not be terminated.\nReason: Access is denied.")
    cp.execFile = denied
    delete require.cache[require.resolve("../core/tools/process")]
    let { stop_program } = require("../core/tools/process")
    try {
      helper.status = () => ({ supported: true, installed: false })
      let out = await stop_program.run({ name: "keytrigger" })
      assert.match(out, /runs as administrator, so it was NOT stopped/)
      assert.match(out, /turn on the Admin helper once/)
      assert.match(out, /Start-Process taskkill -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '\/F','\/T','\/IM','keytrigger\.exe'/)
      // helper ON: it is asked, and its answer is passed on
      let asked = null
      helper.status = () => ({ supported: true, installed: true })
      helper.stop = async (t) => { asked = t; return { stopped: ["keytrigger.exe (10)"], refused: [], failed: [] } }
      out = await stop_program.run({ name: "keytrigger" })
      assert.deepEqual(asked, { names: ["keytrigger.exe"], pids: [] })
      assert.match(out, /Stopped through the Admin helper \(it runs as administrator\): keytrigger\.exe \(10\)\./)
      // a normal program: stopped directly, the helper is not used
      cp.execFile = (file, args, opts, cb) => cb(null, "SUCCESS: The process \"notepad.exe\" with PID 9 has been terminated.", "")
      delete require.cache[require.resolve("../core/tools/process")]
      ;({ stop_program } = require("../core/tools/process"))
      asked = null
      out = await stop_program.run({ name: "notepad" })
      assert.equal(out, "Stopped notepad.exe.")
      assert.equal(asked, null)
    } finally {
      cp.execFile = origExec
      helper.status = origStatus
      helper.stop = origStop
      delete require.cache[require.resolve("../core/tools/process")]
    }
    ok("stop_program: normal stop; admin program -> helper when on, clear both ways when off")
  }

  const cli = read("cli/actions.js")
  assert.match(cli, /case "admin-helper": \{/)
  assert.match(cli, /"access", "admin-helper", "computer",/)
  const html = read("renderer/index.html")
  assert.match(html, /id="admin-helper-btn"/)
  assert.match(read("renderer/app/features.js"), /vibe\.adminHelperSet\(\{ on \}\)/)
  assert.match(read("electron/backend.cjs"), /"adminHelperStatus","adminHelperSet"/)
  assert.match(read("electron/preload.cjs"), /adminHelperSet: call\("adminHelperSet"\)/)
  assert.match(read("core/agent/prompt.js"), /use the stop_program tool/)
  ok("admin helper: Settings button, CLI command (bdcoder admin-helper on|off|status), prompt rule")
  console.log(`admin-helper: ${passed} passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
