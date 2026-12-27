"use strict"

/**
 * BDCoder's own notice: a slim card that slides in at the bottom right of the
 * screen the user is on, instead of the Windows toast.
 *
 * It never takes the focus, never shows in the task bar, and only one card is
 * on screen at a time; the others wait. The window exists only while there is
 * something to show. Windows only: macOS and Linux keep the system notification.
 */
const fs = require("node:fs")
const path = require("node:path")

const WIDTH = 316 // the card and the room around it for its shadow
const HEIGHT = 68
const TIMES = { done: 4500, error: 7000, permission: 9000, question: 9000, attention: 7000, info: 4000 }
const COLORS = { done: "#4caf6e", error: "#e0605a", permission: "#f0892f", question: "#f0892f", attention: "#f0892f", info: "#f0892f" }
const MAX_WAITING = 5
const AWAY_SECONDS = 20

/** What the page gets: plain text only, a known kind, and its time on screen. */
function toCard(a = {}) {
  let title = String(a.title || "BDCoder AI").replace(/\s+/g, " ").trim()
  let kind = Object.hasOwn(TIMES, a.kind) ? a.kind : ""
  // scheduled runs mark their result with a sign in the title; the colour says it here
  const sign = /^(✅|⚠️?|⏰|▶️?)\s*/u.exec(title)
  if (sign) {
    title = title.slice(sign[0].length)
    if (!kind) kind = sign[1] === "✅" ? "done" : sign[1].startsWith("⚠") ? "error" : "info"
  }
  kind = kind || "info"
  const body = String(a.body || a.message || "").replace(/\s+/g, " ").trim().slice(0, 240)
  return { title: title.slice(0, 120), body, color: COLORS[kind], ms: TIMES[kind] }
}

/** Bottom right corner of the work area, so the task bar stays free. */
function cornerOf(area) {
  return { x: area.x + area.width - WIDTH, y: area.y + area.height - HEIGHT, width: WIDTH, height: HEIGHT }
}

function page() {
  let icon = ""
  try { icon = `data:image/png;base64,${fs.readFileSync(path.join(__dirname, "notice-icon.png")).toString("base64")}` } catch {}
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI","Nirmala UI",sans-serif;user-select:none;cursor:default}
#c{position:absolute;inset:8px 10px 10px 8px;box-sizing:border-box;display:flex;align-items:center;gap:9px;padding:0 10px;border:1px solid #303036;border-radius:10px;background:#121214;color:#f1f1f3;box-shadow:0 2px 7px rgba(0,0,0,.38);overflow:hidden;cursor:pointer;transform:translateX(${WIDTH}px);opacity:0;transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .22s}
#c.on{transform:none;opacity:1}#c:hover{border-color:#4b4b54}
img{flex:none;width:24px;height:24px;border-radius:6px}
#t{flex:1;min-width:0}#a,#b{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#a{font-size:12.5px;font-weight:600;line-height:18px}#b{font-size:11.5px;line-height:17px;color:#a9a9b1}#b:empty{display:none}
#x{flex:none;display:none;width:20px;height:20px;padding:0;border:0;border-radius:5px;background:none;color:#a9a9b1;font:15px/18px "Segoe UI",sans-serif;cursor:pointer}
#c:hover #x{display:block}#x:hover{background:#2a2a2f;color:#fff}
#l{position:absolute;left:0;bottom:0;width:100%;height:2px;transform-origin:left}
@media (prefers-reduced-motion:reduce){#c{transition:none}}
</style></head><body><div id="c"><img alt="" src="${icon}"><div id="t"><div id="a"></div><div id="b"></div></div><button id="x" tabindex="-1" aria-label="Close">×</button><div id="l"></div></div><script>
const $=(i)=>document.getElementById(i),c=$("c")
let line=null,done=()=>{}
window.show=(d,hold)=>new Promise((resolve)=>{
  $("a").textContent=d.title;$("b").textContent=d.body;$("l").style.background=d.color
  let over=false
  done=(how)=>{if(over)return;over=true;line.cancel();c.classList.remove("on");setTimeout(()=>resolve(how),320)}
  line=$("l").animate([{transform:"scaleX(1)"},{transform:"scaleX(0)"}],{duration:d.ms,fill:"forwards"})
  line.onfinish=()=>done("time")
  if(hold)line.pause()
  requestAnimationFrame(()=>requestAnimationFrame(()=>c.classList.add("on")))
})
window.go=()=>{if(line&&!c.matches(":hover"))line.play()}
c.onmouseenter=()=>line&&line.pause()
c.onmouseleave=()=>line&&line.playState==="paused"&&line.play()
c.onclick=(e)=>done(e.target===$("x")?"close":"click")
</script></body></html>`
}

function createNotices({ BrowserWindow, screen, powerMonitor, platform = process.platform }) {
  const waiting = []
  let win = null
  let busy = false

  const alive = () => win && !win.isDestroyed()
  const drop = () => { try { if (alive()) win.destroy() } catch {} win = null }

  async function open() {
    if (alive()) return
    win = new BrowserWindow({
      width: WIDTH, height: HEIGHT, show: false, frame: false, transparent: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, hasShadow: false,
      title: "BDCoder notice",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    })
    win.setAlwaysOnTop(true, "screen-saver")
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page())}`)
  }

  const idle = () => { try { return powerMonitor.getSystemIdleTime() } catch { return 0 } }

  async function run() {
    if (busy) return
    busy = true
    while (waiting.length) {
      const item = waiting.shift()
      let timer = null
      try {
        await open()
        let area
        try { area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea } catch { area = screen.getPrimaryDisplay().workArea }
        win.setBounds(cornerOf(area))
        win.showInactive()
        // a scheduled run ends while nobody is there: its card waits until the user is back
        const hold = item.keep && idle() >= AWAY_SECONDS
        if (hold) {
          timer = setInterval(() => {
            if (!alive()) return clearInterval(timer)
            if (idle() >= AWAY_SECONDS) return
            clearInterval(timer)
            win.webContents.executeJavaScript("window.go()").catch(() => {})
          }, 1000)
        }
        const gone = new Promise((resolve) => win.once("closed", () => resolve("gone")))
        const how = await Promise.race([win.webContents.executeJavaScript(`window.show(${JSON.stringify(item.card).replace(/</g, "\\u003c")},${hold})`), gone])
        if (how === "click" && item.onClick) item.onClick()
      } catch {
        drop()
        if (item.onFail) { try { item.onFail() } catch {} }
      } finally { clearInterval(timer) }
    }
    drop()
    busy = false
  }

  return {
    supported: platform === "win32",
    /** Returns false when this system has no own card; the caller then uses the system notification. */
    show(a = {}, { onClick, onFail } = {}) {
      if (platform !== "win32") return false
      if (waiting.length >= MAX_WAITING) waiting.shift()
      waiting.push({ card: toCard(a), keep: a.keep === true, onClick, onFail })
      run()
      return true
    },
  }
}

let shared = null
/** The one set of notices of this app. */
function notices() {
  if (!shared) {
    const { BrowserWindow, screen, powerMonitor } = require("electron")
    shared = createNotices({ BrowserWindow, screen, powerMonitor })
  }
  return shared
}

module.exports = { notices, createNotices, toCard, cornerOf, page, WIDTH, HEIGHT }
