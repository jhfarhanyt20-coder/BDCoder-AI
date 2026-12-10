// BDCoder CLI window: the CLI sends frames over IPC, takes keys on stdin, and
// Bangla gets two cells there (consoles keep one).
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawn } = require("node:child_process")
const R = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(R, f), "utf8")

// frame(): runs of same-coloured cells with column, width and text
const host = require("../cli/host")
const fakeCanvas = { width: 6, height: 1, rows: [[
  { text: "a", fg: "text", bg: "background" }, { text: "b", fg: "text", bg: "background" },
  { text: "ক", fg: "accent", bg: "background" }, { text: "", fg: "accent", bg: "background" },
  { text: " ", fg: "text", bg: "background" }, { text: "c", fg: "text", bg: "background", bold: true },
]] }
const f = host.frame(fakeCanvas, { x: 1, y: 0 }, { text: "#fff", accent: "#f80", background: "#000" })
assert.equal(f.t, "frame")
assert.deepEqual(f.lines[0].map((r) => [r.x, r.w, r.s, r.fg, r.b]), [[0, 2, "ab", "#fff", 0], [2, 2, "ক", "#f80", 0], [4, 1, " ", "#fff", 0], [5, 1, "c", "#fff", 1]])

// sources: window entry, page, installer shortcut, console fallbacks
const main = read("electron/main.cjs")
assert.ok(main.includes('if (process.argv.includes("--cli")) { require("./cli-window.cjs").startCliWindow(process.argv); return }'), "BDCoder AI.exe --cli opens the CLI window, before the app's single-instance lock")
assert.ok(main.indexOf('process.argv.includes("--cli")') < main.indexOf("requestSingleInstanceLock"))
const win = read("electron/cli-window.cjs")
assert.ok(win.includes('ELECTRON_RUN_AS_NODE: "1"') && win.includes('BDCODER_HOST: "window"') && win.includes('migrateUserData(app.getPath("appData"), { cli: true })'), "child CLI + own data folder")
const page = read("renderer/cli-window.js")
assert.ok(page.includes("Backgrounds first, then text") && page.includes('"Nirmala UI"') && page.includes("function drawShape("), "two-pass drawing, Bangla font, block glyphs as shapes")
assert.ok(page.includes('keys.addEventListener("input"') && page.includes("\\x1b[200~"), "typing (Bangla keyboards, IME) and bracketed paste")
assert.ok(read("build/installer.nsh").includes('"$SMPROGRAMS\\BDCoder CLI.lnk"') && JSON.parse(read("package.json")).build.nsis.include === "build/installer.nsh", "Start menu shortcut")
assert.ok(read("cli/screen.js").includes('const PLAIN_GLYPH = { "⏰": "○"'), "classic console gets plain look-alikes")

;(async () => {
  // A real CLI in window mode: frames arrive and typed text shows up in them.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-cliwin-"))
  const child = spawn(process.execPath, [path.join(R, "cli/bdcoder.js"), "chat", "-C", home], {
    cwd: home, env: { ...process.env, BDCODER_HOME: home, BDCODER_HOST: "window", BDCODER_HOST_COLS: "100", BDCODER_HOST_ROWS: "30", BDCODER_MODEL: "" },
    stdio: ["pipe", "pipe", "pipe", "ipc"],
  })
  let err = ""
  child.stderr.on("data", (d) => { err += d })
  child.stdout.on("data", () => {})
  const frames = []
  child.on("message", (m) => { if (m && m.t === "frame") frames.push(m) })
  const text = (m) => m.lines.map((runs) => runs.map((r) => r.s).join("")).join("\n")
  const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)) } return false }
  try {
    assert.ok(await until(() => frames.some((m) => /BD/.test(text(m)) && m.cols === 99)), "first frame at the window's size: " + err.slice(-400))
    child.stdin.write("আমি")
    assert.ok(await until(() => frames.length && text(frames.at(-1)).includes("আমি")), "Bangla typed in the window reaches the composer")
    const line = frames.at(-1).lines.find((runs) => runs.some((r) => r.s.includes("আমি")))
    const run = line.find((r) => r.s.includes("আমি"))
    assert.ok(run.w >= 4, "Bangla letters take two cells each")
    child.send({ t: "resize", cols: 80, rows: 24 })
    assert.ok(await until(() => frames.at(-1).cols === 79 && frames.at(-1).rows === 24), "resize from the window")
    // Starting again in the same folder reuses the empty chat (no pile of "New session").
    child.stdin.write("\x15") // Ctrl+U: clear the draft so nothing is sent
    child.kill()
    await new Promise((r) => setTimeout(r, 300))
    const again = spawn(process.execPath, [path.join(R, "cli/bdcoder.js"), "chat", "-C", home], { cwd: home, env: { ...process.env, BDCODER_HOME: home, BDCODER_HOST: "window", BDCODER_MODEL: "" }, stdio: ["pipe", "pipe", "pipe", "ipc"] })
    again.stdout.on("data", () => {})
    let seen = false
    again.on("message", (m) => { if (m && m.t === "frame") seen = true })
    assert.ok(await until(() => seen), "second start shows a frame")
    again.kill()
    await new Promise((r) => setTimeout(r, 300))
    const { execFileSync } = require("node:child_process")
    const list = JSON.parse(execFileSync(process.execPath, [path.join(R, "cli/bdcoder.js"), "sessions", "-C", home, "--json"], { env: { ...process.env, BDCODER_HOME: home } }).toString())
    assert.equal(list.length, 1, "one chat after two starts")
    console.log("PASS CLI window: frames over IPC, Bangla typing and width, resize, --cli entry, shortcut, console fallbacks, no empty-chat pile")
  } finally {
    child.kill()
    await new Promise((r) => setTimeout(r, 300))
    fs.rmSync(home, { recursive: true, force: true })
  }
})().catch((e) => { console.error(e); process.exit(1) })
