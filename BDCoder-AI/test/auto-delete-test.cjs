"use strict"
// Auto access deletes on its own only what is nobody's loss; what was there before the chat asks.
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const { execFileSync } = require("node:child_process")
const { assess } = require("../core/perm/auto")
const { madeIn } = require("../core/perm/deletes")
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-del-")))
const put = (f, t = "x") => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); return p }
put("avd/userdata.img"); put("notes.txt"); put("dist/app.js"); put(".vibe-scratch/a.py"); put("run.log"); put("src/kept.js"); put("src/mine.js"); fs.mkdirSync(path.join(dir, "empty"))
const session = { dir, createdAt: Date.now() - 60000, messages: [{ role: "assistant", parts: [{ type: "tool_call", name: "write", args: { path: "src/mine.js" } }] }] }
const check = (c, want) => { const r = assess({ tool: "bash", subject: c, cwd: dir, made: madeIn(session) }); assert.equal(r.allow, want, `${c} -> ${r.reason}`) }
const asks = (c) => check(c, false), runs = (c) => check(c, true)
try {
  asks("Remove-Item notes.txt")
  asks("rm -rf avd")
  asks(`cd "${dir}"; $d="avd"; Remove-Item "$d/userdata.img","$d/none.img" -Force`) // the real case
  asks(`$d = "${os.homedir()}"; Remove-Item "$d/*" -Recurse -Force`)
  asks("cd avd; Remove-Item *.img")
  asks("Remove-Item $unknown -Recurse")
  asks("Get-ChildItem avd -Recurse | Remove-Item -Force")
  asks("Get-ChildItem avd | ForEach-Object { Remove-Item $_.FullName }")
  asks('foreach($f in "notes.txt","run.log"){ Remove-Item $f }')
  asks('cmd /c "del notes.txt"')
  asks("if (Test-Path notes.txt) { Remove-Item notes.txt }")
  asks("python -c \"import shutil; shutil.rmtree('avd')\"")
  asks("adb -s emulator-5556 shell pm clear com.game")
  asks('& $a -s emulator-5556 shell "rm -rf /sdcard/DCIM"')
  asks("adb uninstall com.game")
  asks("robocopy a avd /MIR")
  runs("Remove-Item -Recurse -Force .vibe-scratch")
  runs(`cd "${path.join(dir, ".vibe-scratch")}"; Remove-Item -Force a.py,b.raw -ErrorAction SilentlyContinue`)
  runs("rm -rf dist node_modules")
  runs("Remove-Item run.log")
  runs("Remove-Item not-there.txt")
  runs("Remove-Item empty")
  runs("Remove-Item src/mine.js")
  runs("Get-ChildItem dist -Filter *.js | Remove-Item")
  runs('git commit -m "del old rm files"')
  runs('echo "rm notes.txt"')
  runs('adb shell "rm /data/local/tmp/x.apk"')
  runs("adb shell getprop ro.build.version")
  asks("Remove-Item src/kept.js")
  let git = true
  try { const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" }); g("init"); g("add", "src/kept.js"); g("commit", "-m", "x") } catch { git = false }
  if (git) { runs("Remove-Item src/kept.js"); fs.appendFileSync(path.join(dir, "src/kept.js"), "new"); asks("Remove-Item src/kept.js") }
  console.log("PASS auto access asks before it deletes what was there before")
} finally { fs.rmSync(dir, { recursive: true, force: true }) }
