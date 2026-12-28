"use strict"
// Walks through the phone app on an Android emulator: pairs it with
// check/pc.cjs, gives it work, answers the permission, switches the model and
// leaves the app while it works. Saves screenshots; fails when a step is wrong.
//   node mobile/check/walk.cjs <app-debug.apk> <output folder>
const cp = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")
const [apk, out = "shots"] = process.argv.slice(2)
const APP = "ai.bdcoder.remote"
fs.mkdirSync(out, { recursive: true })
const adb = (...a) => cp.execFileSync("adb", a, { maxBuffer: 5e7 })
const sh = (cmd) => adb("shell", cmd).toString().trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let n = 0
const shot = (name) => fs.writeFileSync(path.join(out, `${String(++n).padStart(2, "0")}-${name}.png`), adb("exec-out", "screencap", "-p"))
const text = async (url) => (await fetch("http://127.0.0.1:41950" + url)).text()

async function page() {
  let pid = ""
  for (let i = 0; i < 40 && !pid; i++) { try { pid = sh(`pidof ${APP}`) } catch {} ; if (!pid) await wait(500) }
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`)
  let target
  for (let i = 0; i < 40 && !target; i++) { try { target = (await (await fetch("http://127.0.0.1:9222/json")).json()).find((t) => t.type === "page" && /index\.html/.test(t.url)) } catch {} ; if (!target) await wait(500) }
  if (!target) throw new Error("the page did not open")
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("no connection to the page")) })
  const waiting = new Map()
  let id = 0
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id) } else if (d.method === "Runtime.exceptionThrown") console.log("PAGE ERROR", JSON.stringify(d.params.exceptionDetails).slice(0, 500)) }
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  await send("Runtime.enable")
  return async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400))
    return r.result.result.value
  }
}

async function main() {
  adb("install", "-r", "-g", apk)
  adb("logcat", "-c")
  sh(`am start -W -n ${APP}/.MainActivity`)
  const js = await page()
  const until = async (what, code, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(code)) { console.log("OK  " + what); return } await wait(150) } shot("failed"); throw new Error("Not seen: " + what + "\n" + (await js("document.body.innerText"))) }
  const type = (t) => js(`(()=>{const i=document.getElementById("input");i.value=${JSON.stringify(t)};i.dispatchEvent(new Event("input"));document.getElementById("send").click()})()`)

  console.log("phone:", await js("[document.title, navigator.userAgent].join(' | ')"))
  await wait(1500)
  shot("connect")
  if (await js("!!document.getElementById('old')")) { console.log("OK  a very old phone is told what to update"); return }
  await js(`document.querySelector('[data-do=lang]').innerText==='বাংলা' && document.querySelector('[data-do=lang]').click()`)
  shot("connect-bangla")

  // the pairing code as the phone's camera app hands it over
  sh(`am start -a android.intent.action.VIEW -d '${await text("/code")}' ${APP}`)
  await until("asks before connecting to a scanned link", `!!document.getElementById("yes-pair")`)
  await wait(500)
  shot("confirm")
  await js(`document.getElementById("yes-pair").click()`)
  await until("paired, and straight in the newest chat", `document.body.dataset.view === "chat" && /হোম পেজের/.test(document.getElementById("top").innerText)`)
  shot("first-chat")
  // a finger to the right opens the list of all chats
  const [w, h] = /(\d+)x(\d+)/.exec(sh("wm size")).slice(1).map(Number)
  sh(`input swipe ${Math.round(w * 0.3)} ${Math.round(h * 0.45)} ${Math.round(w * 0.8)} ${Math.round(h * 0.45)} 200`)
  await until("all projects with their chats at the left", `document.getElementById("side").classList.contains("open") && document.querySelectorAll("[data-newin]").length === 3 && document.querySelectorAll("[data-chat]").length === 1`)
  await wait(500)
  shot("all-chats")
  await js(`document.querySelector('[data-newin="0"]').click()`)
  await type("দামের ঘরটা মোবাইলে ঠিক করে দাও")
  await until("thinking runs live", `!!document.querySelector(".thought.live .th-line > span")?.textContent`)
  shot("thinking")
  await until("the permission card", `!!document.querySelector("[data-say=once]")`)
  await wait(400)
  shot("permission")
  sh("cmd statusbar expand-notifications"); await wait(1500); shot("notifications"); sh("cmd statusbar collapse"); await wait(800)
  if (!/isForeground=true/.test(sh(`dumpsys activity services ${APP}`))) throw new Error("no working notification while it works")
  await js(`document.querySelector("[data-say=once]").click()`)
  sh("input keyevent KEYCODE_HOME")
  for (let i = 0; i < 60 && JSON.parse(await text("/state")).busy; i++) await wait(500)
  await wait(1500)
  sh("cmd statusbar expand-notifications"); await wait(1500); shot("done-notification"); sh("cmd statusbar collapse"); await wait(800)
  if (!sh("dumpsys notification --noredact").includes("কাজ শেষ")) throw new Error("no notice that the work is done")
  console.log("OK  the notice with the app in the background")
  sh(`am start -n ${APP}/.MainActivity`)
  await until("the answer", `!!document.querySelector(".md .code")`)
  await wait(700)
  shot("answer")
  await until("the live preview runs", `(document.querySelector(".visual-card .vis-body")||{style:{}}).style.height.endsWith("px")`)
  if (await js(`[BDNative.key(), BDNative.get("x", "pcs"), BDNative.version("")].filter(Boolean).length`)) throw new Error("the phone answers without the key")
  await js(`document.querySelector(".visual-card").scrollIntoView({block:"center"})`); await wait(900)
  shot("preview")
  await js(`document.getElementById("model").click()`)
  await until("the models", `document.querySelectorAll("[data-model]").length === 2`)
  await wait(400)
  shot("models")
  await js(`document.querySelector('[data-model="mock/qwen-3-coder"]').click()`)
  await until("the model is switched", `document.getElementById("model").innerText.trim() === "qwen-3-coder"`)
  await js(`document.getElementById("input").focus()`)
  // a real tap on the box (page pixels to screen pixels; the page starts under the status bar)
  const at = await js(`(()=>{const r=document.getElementById("input").getBoundingClientRect();return [(r.left+60)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]})()`)
  const bar = Number((/statusBars[^\n]*?frame=\[0,0\]\[\d+,(\d+)\]/.exec(sh("dumpsys window")) || [])[1]) || 60
  sh(`input tap ${Math.round(at[0])} ${Math.round(at[1] + bar)}`); await wait(1800)
  shot("keyboard")
  if (!/mInputShown=true/.test(sh("dumpsys input_method"))) throw new Error("the keyboard did not open")
  sh("input keyevent KEYCODE_BACK"); await wait(700) // closes the keyboard only
  await js(`document.querySelector("[data-do=side]").click()`)
  await until("both chats in the list", `document.querySelectorAll("[data-chat]").length === 2`)
  sh("input keyevent KEYCODE_BACK")
  await until("the back button closes the list", `!document.getElementById("side").classList.contains("open") && document.body.dataset.view === "chat"`)

  // a chat that was started on the computer: the phone shows it as working
  const id = await text("/work")
  await until("work started on the computer has its dot", `!!document.querySelector('[data-chat="${id}"] .mark') && !!document.querySelector("#top .mark")`)

  // the app is killed and opened again: it finds its computer by itself
  sh(`am force-stop ${APP}`)
  sh(`am start -W -n ${APP}/.MainActivity`)
  const again = await page()
  const there = `document.body.dataset.view === "chat" && /School App/.test(document.getElementById("top").innerText)`
  for (let i = 0; i < 80 && !(await again(there)); i++) await wait(200)
  if (!(await again(there))) throw new Error("did not open the chat that is working")
  console.log("OK  connects again by itself, straight in the chat that is working")
  shot("again")
}
const save = () => { try { fs.writeFileSync(path.join(out, "log.txt"), adb("logcat", "-d", "-t", "3000")) } catch {} }
main().then(() => { save(); console.log("\nphone app check passed"); process.exit(0) }, (e) => { console.error(e); try { shot("end") } catch {} ; save(); process.exit(1) })
