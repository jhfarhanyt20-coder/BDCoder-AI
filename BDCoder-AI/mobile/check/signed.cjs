"use strict"
// The signed APK people install: it is shrunk, so a rule that is missing would
// only show here. It cannot be looked into like the test APK, so this reads the
// screen: open, pair by link, see the newest chat.
//   node mobile/check/signed.cjs <app-release.apk> <output folder>
const cp = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")
const [apk, out = "shots"] = process.argv.slice(2)
const APP = "ai.bdcoder.remote"
if (!fs.existsSync(apk)) { console.log("no signed APK: no signing key in the repository's secrets"); process.exit(0) }
fs.mkdirSync(out, { recursive: true })
const adb = (...a) => cp.execFileSync("adb", a, { maxBuffer: 5e7, stdio: ["ignore", "pipe", "ignore"] })
const sh = (cmd) => adb("shell", cmd).toString().trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = (name) => fs.writeFileSync(path.join(out, `signed-${name}.png`), adb("exec-out", "screencap", "-p"))
const screen = () => { try { sh("uiautomator dump /data/local/tmp/ui.xml"); return adb("shell", "cat /data/local/tmp/ui.xml").toString() } catch { return "" } }
async function see(what, re, ms = 60000) {
  const end = Date.now() + ms
  let last = ""
  while (Date.now() < end) { if (closedByEmulator()) break; last = screen(); const m = re.exec(last); if (m) { console.log("OK  signed: " + what); return last } await wait(700) }
  shot("failed")
  for (const b of ["crash", "events"]) console.log(b, adb("logcat", "-d", "-b", b).toString().split("\n").filter((l) => b === "crash" || (l.includes(APP) && /am_|wm_/.test(l))).slice(-60).join("\n"))
  throw new Error("Not seen: " + what + "\n" + [...last.matchAll(/text="([^"]+)"/g)].map((m) => m[1]).join(" | "))
}
async function main() {
  try { adb("uninstall", APP) } catch {} // the test APK has another signature
  adb("install", "-g", apk)
  adb("logcat", "-b", "all", "-c")
  sh(`am start -W -n ${APP}/.MainActivity`)
  const first = await see("the first screen", /Scan the code|too old/)
  shot("first")
  if (/too old/.test(first)) return
  const link = await (await fetch("http://127.0.0.1:41950/code")).text()
  sh(`am start -a android.intent.action.VIEW -d '${link}' ${APP}`)
  const ask = await see("asks before connecting", /Only do this if/)
  // the button that says exactly "Connect"
  const node = (ask.match(/<node [^>]*>/g) || []).find((n) => /(text|content-desc)="Connect"/.test(n) && /bounds=/.test(n))
  if (!node) throw new Error("no Connect button")
  const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number)
  sh(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`)
  await see("paired, and straight in a chat", /Dokan Website|School App/)
  shot("chat")
  const crash = adb("logcat", "-d", "-b", "crash").toString()
  if (crash.includes(APP)) throw new Error("it crashed\n" + crash.slice(0, 1500))
}
// A fresh emulator updates its own Google services and closes every app that uses
// them, ours too, whatever it does. Only then the check starts over.
const closedByEmulator = () => { try { return adb("logcat", "-d", "-b", "events").toString().split("\n").some((l) => l.includes("am_kill") && l.includes(APP) && l.includes("in dying proc com.google.android.gms")) } catch { return false } }
const run = (left) => main().catch((e) => { if (!left || !closedByEmulator()) throw e; console.log("The emulator restarted its Google services and closed the app: once more"); return run(left - 1) })
run(3).then(() => { console.log("\nsigned app check passed"); process.exit(0) }, (e) => { console.error(e); process.exit(1) })
