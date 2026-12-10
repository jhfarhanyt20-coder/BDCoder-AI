"use strict"
// Platform helpers (core/platform.js) and the macOS / Linux paths: shell,
// kill, data folders, links, fonts, shortcut labels, Computer Use gating, the
// manual updater on macOS / Linux, and the packaging targets. Runs on every OS:
// each helper is asked about all three systems explicitly.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const Module = require("node:module")

const ROOT = path.join(__dirname, "..")
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n")
const platform = require("../core/platform")

let passed = 0
const tests = []
const test = (name, fn) => tests.push([name, fn])

test("OS detection and names", () => {
  assert.equal(platform.isWindows("win32"), true)
  assert.equal(platform.isMac("darwin"), true)
  assert.equal(platform.isLinux("linux"), true)
  assert.equal(platform.isWindows("linux"), false)
  assert.equal(platform.osName("win32"), "Windows")
  assert.equal(platform.osName("darwin"), "macOS")
  assert.equal(platform.osName("linux"), "Linux")
  assert.equal(platform.isWindows(), process.platform === "win32")
})

test("POSIX shell: bash when present, /bin/sh otherwise", () => {
  assert.deepEqual(platform.posixShell({ exists: (p) => p === "/bin/bash", env: { PATH: "" } }), { command: "bash", path: "/bin/bash", name: "bash" })
  assert.equal(platform.posixShell({ exists: (p) => p === "/opt/homebrew/bin/bash", env: { PATH: "" } }).name, "bash")
  assert.deepEqual(platform.posixShell({ exists: () => false, env: { PATH: "" } }), { command: "/bin/sh", path: "/bin/sh", name: "sh" })
  assert.equal(platform.shellName("win32"), "PowerShell")
  assert.equal(platform.shellName("linux", { exists: () => false, env: {} }), "sh")
  if (process.platform !== "win32") assert.ok(fs.existsSync(platform.posixShell().path), "the chosen shell exists on this machine")
})

test("app data folders per OS", () => {
  assert.equal(platform.appDataDir("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u"), "C:\\Users\\u\\AppData\\Roaming")
  assert.equal(platform.appDataDir("win32", {}, "C:\\Users\\u"), "C:\\Users\\u\\AppData\\Roaming")
  assert.equal(platform.appDataDir("darwin", {}, "/Users/u"), "/Users/u/Library/Application Support")
  assert.equal(platform.appDataDir("linux", {}, "/home/u"), "/home/u/.config")
  assert.equal(platform.appDataDir("linux", { XDG_CONFIG_HOME: "/x/cfg" }, "/home/u"), "/x/cfg")
})

test("open links: explorer / open / xdg-open, http(s) only", () => {
  assert.deepEqual(platform.openCommand("https://a.b", "win32"), { command: "explorer.exe", args: ["https://a.b"] })
  assert.deepEqual(platform.openCommand("https://a.b", "darwin"), { command: "open", args: ["https://a.b"] })
  assert.deepEqual(platform.openCommand("https://a.b", "linux"), { command: "xdg-open", args: ["https://a.b"] })
  const calls = []
  const run = (c, a) => { calls.push([c, a]); return { on() {}, unref() {} } }
  assert.equal(platform.openExternal("https://github.com/x", { plat: "linux", run }), true)
  assert.deepEqual(calls, [["xdg-open", ["https://github.com/x"]]])
  assert.equal(platform.openExternal("file:///etc/passwd", { plat: "linux", run }), false)
  assert.equal(platform.openExternal("javascript:alert(1)", { plat: "darwin", run }), false)
  assert.equal(calls.length, 1, "non-http targets never start a program")
})

test("kill: taskkill on Windows, signals on POSIX", () => {
  assert.deepEqual(platform.killTreeCommand(42, "win32"), { command: "taskkill", args: ["/PID", "42", "/T", "/F"] })
  assert.equal(platform.killTreeCommand(42, "linux"), null)
  assert.equal(platform.killTreeCommand(42, "darwin"), null)
  assert.equal(platform.killTree(0), false)
})

test("find programs on PATH (where / which)", () => {
  const winHits = new Set(["C:\\tools\\node.EXE", "C:\\tools\\npm.CMD"])
  const win = { plat: "win32", env: { PATH: "C:\\x;C:\\tools", PATHEXT: ".EXE;.CMD" }, exists: (p) => winHits.has(p) }
  assert.equal(platform.findExecutable("node", win), "C:\\tools\\node.EXE")
  assert.equal(platform.findExecutable("npm", win), "C:\\tools\\npm.CMD")
  assert.equal(platform.findExecutable("nope", win), null)
  const nix = { plat: "linux", env: { PATH: "/usr/local/bin:/usr/bin" }, exists: (p) => p === "/usr/bin/git" }
  assert.equal(platform.findExecutable("git", nix), "/usr/bin/git")
  assert.equal(platform.findExecutable("", nix), null)
})

test("npm shims: cmd.exe on Windows only", () => {
  assert.deepEqual(platform.npmSpawn("npm", ["i"], "win32", {}), { command: "cmd.exe", args: ["/d", "/s", "/c", "npm", "i"] })
  assert.deepEqual(platform.npmSpawn("npx", ["x"], "darwin", {}), { command: "npx", args: ["x"] })
  assert.deepEqual(platform.npmSpawn("git", ["status"], "win32", {}), { command: "git", args: ["status"] })
})

test("paths, null device, python names", () => {
  assert.equal(platform.pathKey("C:\\Repo\\A", "win32"), "c:\\repo\\a")
  assert.equal(platform.pathKey("/Users/U/Repo", "darwin"), "/users/u/repo")
  assert.equal(platform.pathKey("/home/U/Repo", "linux"), "/home/U/Repo", "Linux file systems are case-sensitive")
  assert.equal(platform.nullDevice("win32"), "NUL")
  assert.equal(platform.nullDevice("linux"), "/dev/null")
  assert.deepEqual(platform.pythonCommands("win32"), ["python", "py"])
  assert.deepEqual(platform.pythonCommands("darwin"), ["python3", "python"])
})

test("Bangla fonts on every OS; Windows fonts stay first", () => {
  const mono = platform.monoFontStack()
  for (const f of ["Nirmala UI", "Noto Sans Bengali", "Kohinoor Bangla", "Bangla Sangam MN", "Lohit Bengali", "Menlo", "DejaVu Sans Mono"]) assert.ok(mono.includes(f), f)
  assert.ok(mono.startsWith('"Cascadia Mono", Consolas'))
  assert.ok(platform.uiFontStack().includes("Noto Sans Bengali"))
  const cli = read("renderer/cli-window.js")
  const fam = cli.match(/const FAMILY = '([^']+)'/)[1]
  assert.ok(fam.startsWith('"Cascadia Mono", Consolas, "Nirmala UI"'), "Windows CLI window fonts unchanged and first")
  for (const f of ["Noto Sans Bengali", "Kohinoor Bangla", "Bangla Sangam MN", "Menlo"]) assert.ok(fam.includes(f), "CLI window font " + f)
})

test("shortcut labels: Ctrl vs Cmd", () => {
  assert.equal(platform.modKey("win32"), "Ctrl")
  assert.equal(platform.modKey("linux"), "Ctrl")
  assert.equal(platform.modKey("darwin"), "Cmd")
  assert.equal(platform.shortcutLabel("Ctrl+K", "darwin"), "Cmd+K")
  assert.equal(platform.shortcutLabel("Ctrl+K", "win32"), "Ctrl+K")
  // the renderer accepts both keys
  assert.match(read("renderer/app.js"), /e\.ctrlKey \|\| e\.metaKey/)
  assert.match(read("renderer/app/settings.js"), /e\.ctrlKey \|\| e\.metaKey/)
})

test("Computer Use: Windows only, never offered elsewhere, clear note", () => {
  assert.equal(platform.computerUseSupported("win32"), true)
  assert.equal(platform.computerUseSupported("darwin"), false)
  assert.equal(platform.computerUseSupported("linux"), false)
  assert.match(platform.COMPUTER_USE_NOTE, /Windows only/)
  assert.match(read("core/engine.js"), /this\.computerUse\.enabled === true && process\.platform === "win32"/, "tools are registered only on Windows")
  assert.match(read("electron/backend.cjs"), /supported: process\.platform === "win32"/)
  assert.match(read("renderer/app/features.js"), /Computer Use works on Windows only\. On macOS and Linux its tools are not offered/)
  const { createComputer } = (() => { try { return require("../core/computer") } catch { return {} } })()
  if (typeof createComputer === "function" && process.platform !== "win32") assert.equal(createComputer().supported, false)
})

test("shell and prompt use the POSIX shell off Windows", () => {
  const jobs = read("core/jobs.js")
  assert.match(jobs, /spawn\(win \? "powershell\.exe" : platform\.posixShell\(\)\.command, args/)
  assert.match(jobs, /args = \["-lc", String\(command \|\| ""\)\]/)
  assert.match(read("core/agent/prompt.js"), /shell: \$\{require\("\.\.\/platform"\)\.shellName\(\)\}/)
  assert.match(read("cli/actions.js"), /require\("\.\.\/core\/platform"\)\.openExternal\(st\.pending\.verificationUri\)/)
})

test("Electron: macOS app menu, PNG icon off Windows", () => {
  const main = read("electron/main.cjs")
  assert.match(main, /process\.platform === "darwin"\) Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(\[\{ role: "appMenu" \}, \{ role: "editMenu" \}/)
  assert.match(main, /else Menu\.setApplicationMenu\(null\)/, "Windows / Linux keep no menu bar")
  assert.match(main, /process\.platform === "win32" \? "icon\.ico" : "icon\.png"/)
  assert.match(read("electron/cli-window.cjs"), /process\.platform === "win32" \? "icon\.ico" : "icon\.png"/)
  const png = fs.readFileSync(path.join(ROOT, "build", "icon.png"))
  assert.equal(png.slice(0, 8).toString("hex"), "89504e470d0a1a0a")
  assert.equal(png.readUInt32BE(16), 512)
  assert.equal(png.readUInt32BE(20), 512)
})

test("packaging: Windows unchanged, macOS dmg+zip x64+arm64, Linux AppImage+deb", () => {
  const pkg = JSON.parse(read("package.json"))
  const b = pkg.build
  assert.deepEqual(b.win.target, [{ target: "nsis", arch: ["x64"] }])
  assert.equal(b.nsis.artifactName, "BDCoderAI-${version}.${ext}")
  assert.equal(b.publish.provider, "github")
  assert.equal(pkg.scripts.dist, "electron-builder --win nsis --x64")
  assert.deepEqual(b.mac.target, [{ target: "dmg", arch: ["x64", "arm64"] }, { target: "zip", arch: ["x64", "arm64"] }])
  assert.equal(b.mac.identity, null, "unsigned for now")
  assert.deepEqual(b.linux.target, [{ target: "AppImage", arch: ["x64"] }, { target: "deb", arch: ["x64"] }])
  assert.ok(b.linux.maintainer)
  assert.equal(b.mac.icon, "build/icon.png")
  assert.equal(b.linux.icon, "build/icon.png")
  assert.deepEqual(Object.keys(pkg.dependencies), ["electron-updater"], "no new runtime dependencies")
})

test("workflows: mac/linux build keeps artifacts only; Windows release untouched", () => {
  const repo = path.join(ROOT, "..")
  const wfDir = path.join(repo, ".github", "workflows")
  if (!fs.existsSync(wfDir)) return // the standalone CLI package has no workflows
  const ml = fs.readFileSync(path.join(wfDir, "build-mac-linux.yml"), "utf8").replace(/\r\n/g, "\n")
  assert.match(ml, /macos-latest/)
  assert.match(ml, /ubuntu-latest/)
  assert.match(ml, /run: npm test/)
  assert.match(ml, /actions\/upload-artifact@/)
  assert.match(ml, /--publish never/)
  assert.doesNotMatch(ml, /gh release|contents: write|--publish always/, "never touches releases")
  const rel = fs.readFileSync(path.join(wfDir, "release.yml"), "utf8").replace(/\r\n/g, "\n")
  assert.match(rel, /runs-on: windows-latest/)
  assert.match(rel, /electron-builder --win nsis --x64 --publish never/)
  assert.doesNotMatch(rel, /dmg|AppImage|--mac|--linux/)
})

test("scoped writes: a link ABOVE the scope is fine (macOS /var -> /private/var), a link inside is refused", () => {
  const os = require("node:os")
  const { scopedFile } = require("../core/control")
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-scope-"))
  const real = path.join(base, "real")
  fs.mkdirSync(path.join(real, "project", ".vibe"), { recursive: true })
  const alias = path.join(base, "alias")
  fs.symlinkSync(real, alias, "junction") // a system-style link above the scope
  const root = path.join(alias, "project", ".vibe")
  assert.equal(scopedFile(root, "agents/a.md"), path.join(root, "agents", "a.md"))
  const outside = path.join(base, "outside")
  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(real, "project", ".vibe", "linked"), "junction")
  assert.throws(() => scopedFile(root, "linked/a.md"), /symlink or junction/)
  assert.throws(() => scopedFile(root, "../x.md"), /escapes/)
  fs.rmSync(base, { recursive: true, force: true })
})

test("Auto mode: Windows drive paths and POSIX system folders are outside the project", () => {
  const auto = require("../core/perm/auto")
  const cwd = path.join(require("node:os").tmpdir(), "vibe-auto-x")
  for (const cmd of ["cp a.js C:/Windows/a.js", "cp a.js /etc/a.js", "ls /etc", "cp a.js /usr", "cat ~/Library/x.plist"]) assert.ok(auto.outsidePaths(cmd, cwd).length > 0, cmd)
  assert.deepEqual(auto.outsidePaths("node scripts/check.js > out.txt 2>&1", cwd), [])
})

// --- updater: Windows keeps electron-updater; macOS / Linux check by hand ---
function loadUpdater(mode, hooks) {
  const original = Module._load
  const calls = { au: 0 }
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return { app: { isPackaged: true } }
    if (request === "electron-updater") { calls.au++; return { autoUpdater: { on() {}, removeAllListeners() {}, checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), quitAndInstall() {} } } }
    return original.call(this, request, parent, isMain)
  }
  const prev = process.env.BDCODER_UPDATER_MODE
  if (mode) process.env.BDCODER_UPDATER_MODE = mode; else delete process.env.BDCODER_UPDATER_MODE
  try {
    delete require.cache[require.resolve("../electron/updater.cjs")]
    const u = require("../electron/updater.cjs")
    if (hooks) u._setManualHooks(hooks)
    return { u, calls, restore: () => { Module._load = original; if (prev === undefined) delete process.env.BDCODER_UPDATER_MODE; else process.env.BDCODER_UPDATER_MODE = prev } }
  } catch (e) { Module._load = original; throw e }
}

test("updater mode: auto on Windows, manual on macOS / Linux", () => {
  const { u, restore } = loadUpdater(undefined)
  try { assert.equal(u.updaterMode(), process.platform === "win32" ? "auto" : "manual"); assert.equal(u.getStatus().mode, u.updaterMode()) } finally { restore() }
  const a = loadUpdater("auto"); try { assert.equal(a.u.updaterMode(), "auto") } finally { a.restore() }
  assert.equal(a.u.compareVersions("0.3.10", "0.3.9"), 1)
  assert.equal(a.u.compareVersions("v0.3.33", "0.3.33"), 0)
  assert.equal(a.u.compareVersions("0.3.32", "0.3.33"), -1)
  assert.equal(a.u.releasesPage("v1.2.3"), "https://github.com/jhfarhanyt20-coder/BDCoder-AI/releases/tag/v1.2.3")
})

test("manual updater: newer release -> Update Now opens the release page; never installs", async () => {
  const opened = []
  const { u, calls, restore } = loadUpdater("manual", {
    fetchLatest: async () => ({ tag_name: "v99.0.0", name: "99.0.0", html_url: "https://github.com/jhfarhanyt20-coder/BDCoder-AI/releases/tag/v99.0.0", body: "notes", prerelease: false }),
    openExternal: async (url) => { opened.push(url) },
  })
  try {
    const events = []
    u.onChange((t, p) => events.push([t, p]))
    const r = await u.checkForUpdates()
    assert.equal(r.ok, true)
    const avail = events.find(([t]) => t === "update-available")
    assert.ok(avail, "update-available emitted")
    assert.equal(avail[1].version, "99.0.0")
    assert.equal(avail[1].manual, true)
    const d = await u.downloadUpdate()
    assert.equal(d.ok, true)
    assert.deepEqual(opened, ["https://github.com/jhfarhanyt20-coder/BDCoder-AI/releases/tag/v99.0.0"])
    assert.equal(u.getStatus().state, "update-available", "the UI returns to the available state")
    const i = await u.installUpdate()
    assert.equal(i.ok, false)
    assert.match(i.error, /release page/)
    assert.equal(calls.au, 0, "electron-updater is never loaded in manual mode")
  } finally { restore(); u.stop() }
})

test("manual updater: same or older release -> not available; errors are state, never thrown", async () => {
  const pkgVersion = JSON.parse(read("package.json")).version
  const a = loadUpdater("manual", { fetchLatest: async () => ({ tag_name: "v" + pkgVersion, html_url: "https://evil.example/x" }), openExternal: async () => {} })
  try {
    const events = []
    a.u.onChange((t) => events.push(t))
    assert.equal((await a.u.checkForUpdates()).ok, true)
    assert.ok(events.includes("update-not-available"))
  } finally { a.restore(); a.u.stop() }
  const b = loadUpdater("manual", { fetchLatest: async () => { throw new Error("offline") }, openExternal: async () => {} })
  try {
    const r = await b.u.checkForUpdates({ silent: true })
    assert.equal(r.ok, false)
    assert.match(r.error, /offline/)
    assert.equal(b.u.getStatus().state, "error")
  } finally { b.restore(); b.u.stop() }
  // a release page outside github.com is never opened
  const opened = []
  const c = loadUpdater("manual", { fetchLatest: async () => ({ tag_name: "v99.1.0", html_url: "https://evil.example/x" }), openExternal: async (url) => { opened.push(url) } })
  try {
    await c.u.checkForUpdates()
    await c.u.downloadUpdate()
    assert.deepEqual(opened, ["https://github.com/jhfarhanyt20-coder/BDCoder-AI/releases/tag/v99.1.0"])
  } finally { c.restore(); c.u.stop() }
})

;(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++ } catch (e) { console.error(`FAIL ${name}: ${(e && e.stack) || e}`); process.exitCode = 1 }
  }
  if (process.exitCode) return
  console.log(`PASS platform helpers: ${passed} checks (shell, kill, data folders, links, fonts, shortcuts, Computer Use gating, manual updater, mac/linux packaging)`)
})()
