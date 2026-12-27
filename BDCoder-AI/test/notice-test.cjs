// BDCoder's own notice card: what it shows, where it stands, one at a time, and the way back to the system toast.
const assert = require("node:assert/strict")
const EventEmitter = require("node:events")
const { createNotices, toCard, cornerOf, page, WIDTH, HEIGHT } = require("../electron/notice.cjs")

const tick = () => new Promise((r) => setTimeout(r, 5))

async function main() {
  assert.deepEqual(toCard({ title: "✅ Nightly check", body: "All  good\nhere" }), { title: "Nightly check", body: "All good here", color: "#4caf6e", ms: 4500 })
  assert.equal(toCard({ title: "⚠ New session stopped: x" }).color, "#e0605a")
  assert.equal(toCard({ title: "x", kind: "permission" }).color, "#f0892f")
  assert.equal(toCard({ title: "x", kind: "constructor" }).ms, toCard({ title: "x" }).ms, "an unknown kind is a plain note")
  assert.deepEqual(cornerOf({ x: 1920, y: 0, width: 1920, height: 1040 }), { x: 3840 - WIDTH, y: 1040 - HEIGHT, width: WIDTH, height: HEIGHT })
  assert.ok(HEIGHT <= 70, "the card stays slim")
  assert.ok(page().includes("default-src 'none'") && page().includes("data:image/png;base64,"), "closed page with the BDCoder icon")

  const log = []
  let finish = null
  let failLoad = false
  class Win extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      log.push("open")
      this.webContents = { setWindowOpenHandler() {}, executeJavaScript: (code) => { log.push(code); return new Promise((r) => { finish = r }) } }
    }
    setAlwaysOnTop() {}
    isDestroyed() { return !!this.dead }
    destroy() { this.dead = true; log.push("closed"); this.emit("closed") }
    async loadURL() { if (failLoad) throw new Error("no window") }
    setBounds(b) { log.push(`at ${b.x},${b.y}`) }
    showInactive() { log.push("shown") }
    show() { throw new Error("must never take the focus") }
  }
  const area = { x: 0, y: 0, width: 1366, height: 728 }
  const screen = { getCursorScreenPoint: () => ({ x: 1, y: 1 }), getDisplayNearestPoint: () => ({ workArea: area }), getPrimaryDisplay: () => ({ workArea: area }) }
  const make = (platform, idle = 0) => createNotices({ BrowserWindow: Win, screen, powerMonitor: { getSystemIdleTime: () => idle }, platform })

  assert.equal(make("darwin").show({ title: "x" }), false, "macOS and Linux keep the system notification")

  const n = make("win32")
  let clicks = 0
  assert.equal(n.show({ title: "one </script>", body: "b" }, { onClick: () => clicks++ }), true)
  n.show({ title: "two" }, { onClick: () => clicks++ })
  await tick()
  const shows = () => log.filter((l) => l.startsWith("window.show("))
  assert.equal(shows().length, 1, "one card at a time")
  assert.ok(shows()[0].includes("\\u003c/script>") && shows()[0].endsWith(",false)"))
  assert.ok(log.includes(`at ${1366 - WIDTH},${728 - HEIGHT}`))
  finish("click"); await tick()
  assert.equal(clicks, 1)
  assert.equal(shows().length, 2, "then the next one")
  finish("time"); await tick()
  assert.equal(clicks, 1, "a card that ran out opens nothing")
  assert.equal(log.at(-1), "closed", "no window stays behind")
  assert.equal(log.filter((l) => l === "open").length, 1)

  const away = make("win32", 600)
  away.show({ title: "✅ done", keep: true }); await tick()
  assert.ok(shows().at(-1).endsWith(",true)"), "a scheduled result waits for the user")
  finish("close"); await tick()
  away.show({ title: "plain" }); await tick()
  assert.ok(shows().at(-1).endsWith(",false)"))
  finish("time"); await tick()

  failLoad = true
  let failed = 0
  n.show({ title: "x" }, { onFail: () => failed++ }); await tick()
  assert.equal(failed, 1, "no window: the caller shows the system toast")
  console.log("PASS own notice: slim card, one at a time, never takes the focus, system toast as the way back")
}
main().catch((e) => { console.error(e); process.exit(1) })
