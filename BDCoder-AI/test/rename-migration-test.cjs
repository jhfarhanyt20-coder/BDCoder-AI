"use strict"
// BDCoder technical rename (0.3.36): data copied once from the old Vibe folders,
// old env names still accepted, the `vibe` command still runs, new User-Agent,
// the installer removes the old vibe-core install, and the release feed is unchanged.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { spawnSync } = require("child_process")

const R = path.join(__dirname, "..")
const home = require("../core/home")
const { envGet, envName } = require("../core/env")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")
// A child Node with its own user home and no BDCoder env vars from this shell.
function cleanEnv(userHome, extra = {}) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(BDCODER|VIBE|VIBECODER)_/.test(k)) delete env[k]
  return { ...env, HOME: userHome, USERPROFILE: userHome, ...extra }
}

// 1. ~/.vibe is copied once into ~/.bdcoder; the old folder is never touched.
{
  const user = tmp("bdc-mig-home-")
  const old = path.join(user, ".vibe")
  write(path.join(old, "sessions", "ses_1.json"), '{"id":"ses_1"}')
  write(path.join(old, "auth.json"), '{"groq":"vibe-dpapi-v1:abc"}')
  write(path.join(old, "config.json"), '{"compaction":{"auto":true}}')
  write(path.join(old, "skills", "mine", "SKILL.md"), "# mine")
  write(path.join(old, "memories.json"), "[]")
  write(path.join(old, "schedules.json"), "[]")
  write(path.join(old, "trail", "ses_1.jsonl"), "{}\n")
  write(path.join(old, "ide", "4321.json"), '{"port":4321}')
  const first = home.migrateHome(user)
  assert.equal(first.copied, true, JSON.stringify(first))
  const neu = path.join(user, ".bdcoder")
  for (const rel of ["sessions/ses_1.json", "auth.json", "config.json", "skills/mine/SKILL.md", "memories.json", "schedules.json", "trail/ses_1.jsonl", "ide/4321.json"]) {
    assert.equal(read(path.join(neu, rel)), read(path.join(old, rel)), rel)
  }
  const marker = JSON.parse(read(path.join(neu, home.MARKER)))
  assert.equal(marker.from, old)
  assert.ok(fs.existsSync(path.join(old, "auth.json")), "the old folder stays")
  // Once only: later changes in the old folder are not copied again.
  write(path.join(old, "sessions", "ses_2.json"), "{}")
  assert.equal(home.migrateHome(user).reason, "new-exists")
  assert.ok(!fs.existsSync(path.join(neu, "sessions", "ses_2.json")))
  assert.ok(!fs.readdirSync(user).some((n) => n.includes(".copying-")), "no half-copied folder left")
  ok("rename: ~/.vibe copied once into ~/.bdcoder (sessions, keys, config, skills, memory, schedules, trail, ide locks), marker written, old folder kept")
}

// 2. A new folder that already has data is never overwritten; an empty one is filled.
{
  const user = tmp("bdc-mig-keep-")
  write(path.join(user, ".vibe", "config.json"), "old")
  write(path.join(user, ".bdcoder", "config.json"), "new")
  assert.equal(home.migrateHome(user).copied, false)
  assert.equal(read(path.join(user, ".bdcoder", "config.json")), "new")
  const user2 = tmp("bdc-mig-empty-")
  write(path.join(user2, ".vibe", "config.json"), "old")
  fs.mkdirSync(path.join(user2, ".bdcoder"))
  assert.equal(home.migrateHome(user2).copied, true)
  assert.equal(read(path.join(user2, ".bdcoder", "config.json")), "old")
  assert.equal(home.migrateHome(tmp("bdc-mig-none-")).reason, "no-old", "nothing to copy on a fresh machine")
  ok("rename: existing ~/.bdcoder data is never overwritten; an empty folder is filled; a fresh machine copies nothing")
}

// 3. homeDir() in a real process: default ~/.bdcoder with the copy, BDCODER_HOME, old VIBE_HOME, BDCODER_MIGRATE=off.
{
  const user = tmp("bdc-mig-proc-")
  write(path.join(user, ".vibe", "profiles.json"), "[]")
  const run = (env) => spawnSync(process.execPath, ["-e", "process.stdout.write(require('./core/util').homeDir())"], { cwd: R, env, encoding: "utf8" })
  let r = run(cleanEnv(user))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(path.resolve(r.stdout), path.join(user, ".bdcoder"))
  assert.ok(fs.existsSync(path.join(user, ".bdcoder", "profiles.json")), "copied on first use")
  r = run(cleanEnv(user, { VIBE_HOME: path.join(user, "legacy") }))
  assert.equal(r.stdout, path.join(user, "legacy"), "old VIBE_HOME still works")
  r = run(cleanEnv(user, { VIBE_HOME: path.join(user, "legacy"), BDCODER_HOME: path.join(user, "nu") }))
  assert.equal(r.stdout, path.join(user, "nu"), "BDCODER_HOME wins over VIBE_HOME")
  const user2 = tmp("bdc-mig-off-")
  write(path.join(user2, ".vibe", "profiles.json"), "[]")
  r = run(cleanEnv(user2, { BDCODER_MIGRATE: "off" }))
  assert.equal(path.resolve(r.stdout), path.join(user2, ".bdcoder"))
  assert.ok(!fs.existsSync(path.join(user2, ".bdcoder")), "BDCODER_MIGRATE=off copies nothing")
  ok("rename: homeDir() is ~/.bdcoder (copied from ~/.vibe), BDCODER_HOME wins, VIBE_HOME still accepted, BDCODER_MIGRATE=off")
}

// 4. Env names: BDCODER_* first, then the old VIBE_* / VIBECODER_*; empty counts as unset.
{
  assert.equal(envGet("MODEL", { VIBE_MODEL: "a/b" }), "a/b")
  assert.equal(envGet("MODEL", { VIBE_MODEL: "a/b", BDCODER_MODEL: "c/d" }), "c/d")
  assert.equal(envGet("ACCOUNT_URL", { VIBECODER_ACCOUNT_URL: "https://x.test" }), "https://x.test")
  assert.equal(envGet("TETHER", { BDCODER_TETHER: "", VIBE_TETHER: "off" }), "off")
  assert.equal(envGet("TETHER", {}), undefined)
  assert.equal(envName("API_KEY", { VIBE_API_KEY: "k" }), "VIBE_API_KEY")
  assert.equal(envName("API_KEY", {}), "BDCODER_API_KEY")
  const { normalize } = require("../core/tools/toolindex")
  assert.equal(normalize({}, { VIBE_TOOL_INDEX: "off" }).enabled, false, "old VIBE_TOOL_INDEX still read")
  assert.equal(normalize({}, { BDCODER_TOOL_INDEX: "off" }).enabled, false)
  assert.equal(normalize({}, {}).enabled, true)
  const acc = require("../electron/bdcoder-account.cjs")
  assert.equal(acc.accountBaseUrl({ VIBECODER_ACCOUNT_URL: "https://old.example.com" }), "https://old.example.com")
  assert.equal(acc.accountBaseUrl({ BDCODER_ACCOUNT_URL: "https://new.example.com", VIBECODER_ACCOUNT_URL: "https://old.example.com" }), "https://new.example.com")
  // No app code reads process.env.VIBE_* directly any more (it goes through envGet).
  const offenders = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!["node_modules", "test", "vendor", "release", "ide"].includes(e.name)) walk(p) }
      else if (/\.(c|m)?js$/.test(e.name) && /process\.env\.(VIBE|VIBECODER)_/.test(fs.readFileSync(p, "utf8"))) offenders.push(path.relative(R, p))
    }
  }
  for (const d of ["cli", "core", "electron", "sdk", "scripts"]) walk(path.join(R, d))
  assert.deepEqual(offenders, [])
  ok("rename: env BDCODER_* first, old VIBE_* / VIBECODER_* still accepted (toolindex, account URL); app code reads env only through envGet")
}

// 5. Electron userData: <appData>/vibe-core(-cli) copied once into bdcoder-ai(-cli), caches and locks skipped.
{
  const appData = tmp("bdc-mig-appdata-")
  write(path.join(appData, "vibe-core", "Local Storage", "leveldb", "000003.log"), "ls")
  write(path.join(appData, "vibe-core", "Preferences"), "{}")
  write(path.join(appData, "vibe-core", "Network", "Cookies"), "c")
  write(path.join(appData, "vibe-core", "Cache", "Cache_Data", "f_000001"), "x".repeat(1000))
  write(path.join(appData, "vibe-core", "lockfile"), "")
  write(path.join(appData, "vibe-core-cli", "Preferences"), "{}")
  const r = home.migrateUserData(appData)
  assert.equal(r.dir, path.join(appData, "bdcoder-ai"))
  assert.equal(r.copied, true)
  assert.equal(read(path.join(r.dir, "Local Storage", "leveldb", "000003.log")), "ls")
  assert.ok(fs.existsSync(path.join(r.dir, "Network", "Cookies")))
  assert.ok(!fs.existsSync(path.join(r.dir, "Cache")), "Chromium cache is not copied")
  assert.ok(!fs.existsSync(path.join(r.dir, "lockfile")), "a live lock is not copied")
  assert.ok(fs.existsSync(path.join(appData, "vibe-core", "Cache")), "old folder untouched")
  assert.equal(home.migrateUserData(appData).reason, "new-exists")
  const cli = home.migrateUserData(appData, { cli: true })
  assert.equal(cli.dir, path.join(appData, "bdcoder-ai-cli"))
  assert.ok(fs.existsSync(path.join(cli.dir, "Preferences")))
  const main = read(path.join(R, "electron", "main.cjs"))
  assert.match(main, /require\("\.\.\/core\/home"\)\.migrateUserData\(app\.getPath\("appData"\)\)\.dir/)
  assert.ok(!main.includes('"vibe-core"'), "main.cjs no longer uses the old folder")
  assert.match(read(path.join(R, "electron", "cli-window.cjs")), /migrateUserData\(app\.getPath\("appData"\), \{ cli: true \}\)\.dir/)
  ok("rename: Electron data copied once from vibe-core(-cli) to bdcoder-ai(-cli) without caches or locks; main and CLI window use it")
}

// 6. The `vibe` command still runs (same CLI as `bdcoder`).
{
  const h = tmp("bdc-mig-cli-")
  const env = cleanEnv(h, { BDCODER_HOME: h })
  const a = spawnSync(process.execPath, [path.join(R, "cli", "bdcoder.js"), "--version"], { env, encoding: "utf8" })
  const b = spawnSync(process.execPath, [path.join(R, "cli", "vibe.js"), "--version"], { env, encoding: "utf8" })
  assert.equal(a.status, 0, a.stderr)
  assert.equal(b.status, 0, b.stderr)
  assert.equal(b.stdout, a.stdout)
  assert.ok(a.stdout.includes(require("../package.json").version))
  const help = spawnSync(process.execPath, [path.join(R, "cli", "vibe.js"), "help"], { env, encoding: "utf8" })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /bdcoder - BDCoder coding agent CLI/)
  assert.equal(require("../cli/vibe").main, require("../cli/bdcoder").main)
  ok("rename: `vibe` (cli/vibe.js) runs the same CLI as `bdcoder`: --version, help")
}

// 7. Names in package.json / CLI package; the release feed did not move.
{
  const pkg = require("../package.json")
  assert.equal(pkg.name, "bdcoder-ai")
  assert.equal(pkg.build.appId, "ai.bdcoder.app")
  assert.equal(pkg.build.productName, "BDCoder AI")
  assert.deepEqual(pkg.bin, { bdcoder: "cli/bdcoder.js", vibe: "cli/vibe.js" })
  assert.deepEqual(pkg.build.publish, { provider: "github", owner: "jhfarhanyt20-coder", repo: "BDCoder-AI", releaseType: "release", publishAutoUpdate: true })
  assert.equal(pkg.build.nsis.artifactName, "BDCoderAI-${version}.${ext}")
  const lock = require("../package-lock.json")
  assert.equal(lock.name, "bdcoder-ai")
  assert.equal(lock.packages[""].name, "bdcoder-ai")
  assert.equal(lock.packages[""].version, pkg.version)
  const cliPkg = read(path.join(R, "scripts", "package-cli.cjs"))
  assert.match(cliPkg, /name: "bdcoder-cli"/)
  assert.match(cliPkg, /bin: \{ bdcoder: "cli\/bdcoder\.js", vibe: "cli\/vibe\.js" \}/)
  assert.match(read(path.join(R, "bdcoder.cmd")), /cli\\bdcoder\.js/)
  assert.match(read(path.join(R, "vibe.cmd")), /cli\\bdcoder\.js/)
  for (const wf of ["release.yml", "build-mac-linux.yml"]) assert.match(read(path.join(R, "..", ".github", "workflows", wf)), /APP_DIR: BDCoder-AI\b/)
  ok("rename: package bdcoder-ai, appId ai.bdcoder.app, bin bdcoder + vibe, CLI package bdcoder-cli; release feed and artifact names unchanged")
}

// 8. User-Agent and product header.
{
  const { PRODUCT_HEADERS } = require("../core/llm/http")
  const v = require("../package.json").version
  assert.equal(PRODUCT_HEADERS["user-agent"], `BDCoderAI/${v}`)
  assert.equal(PRODUCT_HEADERS["x-bdcoder-client"], `BDCoderAI/${v}`)
  assert.ok(!("x-vibecoder-client" in PRODUCT_HEADERS))
  ok("rename: provider requests say User-Agent BDCoderAI/<version> and x-bdcoder-client")
}

// 9. Installer: the old vibe-core install is uninstalled silently after the new one, data kept, shortcuts restored.
{
  const nsh = read(path.join(R, "build", "installer.nsh"))
  assert.match(nsh, /!macro bdcoderRemoveOldVibeInstall/)
  assert.match(nsh, /\\Programs\\vibe-core/)
  assert.match(nsh, /\$\{If\} "\$bdOldDir" != "\$INSTDIR"/, "never removes the folder it just installed")
  assert.match(nsh, /FindFirst \$bdFind \$bdUninst "\$bdOldDir\\Uninstall \*\.exe"/)
  const exec = nsh.split("\n").find((l) => l.includes("ExecWait"))
  assert.ok(exec && exec.includes("/S") && exec.includes("--keep-shortcuts") && exec.includes("--updated") && exec.includes("_?="), exec)
  assert.ok(!exec.includes("--delete-app-data"), "app data is kept for the copy")
  assert.match(nsh, /CreateShortCut "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"/)
  const install = nsh.slice(nsh.indexOf("!macro customInstall"))
  assert.ok(install.indexOf("!insertmacro bdcoderRemoveOldVibeInstall") < install.indexOf("BDCoder CLI.lnk"), "the CLI shortcuts are made after the old uninstaller ran")
  assert.ok(require("../package.json").build.nsis.include === "build/installer.nsh")
  ok("rename: installer removes the old vibe-core install silently (data kept, shortcuts restored), never its own folder")

  // The old uninstaller runs with --updated and keeps its "Apps" entry; the installer drops it
  // once the old folder is gone. The id is electron-builder's UUID v5 of the old app id.
  const crypto = require("crypto")
  const v5 = (name) => {
    const ns = Buffer.from("50e065bc313411e69bab38c9862bdaf3", "hex")
    const h = crypto.createHash("sha1").update(Buffer.concat([ns, Buffer.from(name)])).digest()
    h[6] = (h[6] & 0x0f) | 0x50
    h[8] = (h[8] & 0x3f) | 0x80
    const x = h.subarray(0, 16).toString("hex")
    return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join("-")
  }
  const oldGuid = v5("ai.vibecoder.app")
  assert.ok(nsh.includes(`!define BD_OLD_APP_GUID "${oldGuid}"`), "old Apps-entry id matches the old app id")
  assert.notStrictEqual(oldGuid, v5(require("../package.json").build.appId), "never the new app's own entry")
  const drop = nsh.slice(nsh.indexOf("${IfNot} ${FileExists} \"$bdOldDir\\*.*\""))
  assert.ok(drop.length < nsh.length, "drops the entry only when the old folder is gone")
  assert.match(drop, /DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\\$\{BD_OLD_APP_GUID\}"/)
  assert.match(drop, /DeleteRegKey HKCU "Software\\\$\{BD_OLD_APP_GUID\}"/)
  // A kept shortcut may still aim at the old folder: it is always re-pointed at the new app.
  assert.match(nsh, /Delete "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"\r?\n\s*CreateShortCut "\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk" "\$INSTDIR/)
  assert.match(nsh, /Delete "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk"\r?\n\s*CreateShortCut "\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk" "\$INSTDIR/)
  ok("rename: installer drops the old 0.3.35 Apps entry left by the --updated uninstall")
}

// 10. VS Code: the new home and the old ~/.vibe/ide lock folder are both read.
{
  const locks = require("../ide/vscode/lib/locks")
  const user = tmp("bdc-mig-vsc-")
  const neu = path.join(user, ".bdcoder")
  assert.deepEqual(locks.lockDirs(neu, user), [path.join(neu, "ide"), path.join(user, ".vibe", "ide")])
  assert.deepEqual(locks.lockDirs(path.join(user, "custom"), user), [path.join(user, "custom", "ide")])
  write(path.join(user, ".vibe", "ide", "5000.json"), JSON.stringify({ port: 5000, token: "t", pid: process.pid, workspaceFolders: [user] }))
  const found = locks.findBridges(neu, [user], { userHome: user })
  assert.equal(found.length, 1)
  assert.equal(found[0].port, 5000)
  write(path.join(neu, "ide", "5000.json"), JSON.stringify({ port: 5000, token: "t", pid: process.pid, workspaceFolders: [user] }))
  assert.equal(locks.findBridges(neu, [user], { userHome: user }).length, 1, "a copied lock is listed once")
  const engine = require("../ide/vscode/lib/engine")
  const W = path.win32
  const files = new Set([
    W.join("C:\\Users\\u\\AppData\\Local", "Programs", "bdcoder-ai", "BDCoder AI.exe"),
    W.join("C:\\Users\\u\\AppData\\Local", "Programs", "bdcoder-ai", "resources", "app.asar"),
  ])
  const spec = engine.findEngine({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local", PATH: "" }, home: "C:\\Users\\u", exists: (f) => files.has(f) })
  assert.ok(spec && spec.args[0].endsWith(W.join("app.asar", "cli", "bdcoder.js")), JSON.stringify(spec))
  const onPath = engine.findEngine({ platform: "win32", env: { PATH: "C:\\bin" }, home: "C:\\Users\\u", exists: (f) => f === W.join("C:\\bin", "bdcoder.cmd") })
  assert.ok(onPath && onPath.command.endsWith("bdcoder.cmd"))
  ok("rename: VS Code reads Tether locks in ~/.bdcoder/ide and the old ~/.vibe/ide, finds bdcoder on PATH and the bdcoder-ai install")
}

// 11. Brief file BDCODER.md (old VIBE.md still read), project.init, guide tool alias.
{
  const { briefFile, BRIEF_NAME } = require("../core/harness/loom")
  assert.equal(BRIEF_NAME, "BDCODER.md")
  const d = tmp("bdc-mig-brief-")
  assert.equal(briefFile(d), path.join(d, "BDCODER.md"), "default name")
  write(path.join(d, "VIBE.md"), "old")
  assert.equal(briefFile(d), path.join(d, "VIBE.md"), "a project with only the old name is still read")
  write(path.join(d, "BDCODER.md"), "new")
  assert.equal(briefFile(d), path.join(d, "BDCODER.md"), "the new name wins")
  assert.match(read(path.join(R, "core", "agent", "prompt.js")), /# Project brief \(BDCODER\.md\)/)
  assert.ok(fs.existsSync(path.join(R, "..", "BDCODER.md")) && !fs.existsSync(path.join(R, "..", "VIBE.md")), "root rules file renamed")
  const control = read(path.join(R, "core", "control.js"))
  assert.match(control, /"BDCODER\.md": "# Project brief/)
  assert.match(control, /scopedFile\(dir, "VIBE\.md"\)/, "project.init keeps an old VIBE.md and adds no second brief")

  const { findTool } = require("../core/agent/toolargs")
  const loop = read(path.join(R, "core", "agent", "loop.js"))
  assert.match(loop, /vibecoder_help: "bdcoder_help"/)
  const help = require("../core/tools/bdcoderhelp").ALL
  assert.equal(help[0].name, "bdcoder_help")
  assert.equal(findTool("vibecoder_help", help, { vibecoder_help: "bdcoder_help" }), help[0], "old chats calling vibecoder_help still reach the guide")
  const { DEFAULT_RULES, decide } = require("../core/perm/rules")
  assert.equal(decide(DEFAULT_RULES, "bdcoder_help", "guide"), "allow")
  assert.equal(decide(DEFAULT_RULES, "vibecoder_help", "guide"), "allow")
  assert.ok(fs.existsSync(path.join(R, "core", "knowledge", "bdcoder.md")))
  for (const old of ["core/tools/vibehelp.js", "core/knowledge/vibecoder.md", "docs/VIBECORE.md", "docs/VIBECORE_SECURITY.md", "electron/vibecoder-account.cjs"]) assert.ok(!fs.existsSync(path.join(R, old)), old)
  for (const file of ["docs/ENGINE.md", "docs/ENGINE_SECURITY.md", "electron/bdcoder-account.cjs"]) assert.ok(fs.existsSync(path.join(R, file)), file)
  for (const alias of ["cli/vibe.js", "vibe.cmd", "vibe.ps1"]) assert.match(read(path.join(R, alias)), /[Oo]ld (command )?name/, alias + " says it is the old-name alias")
  ok("rename: BDCODER.md brief (old VIBE.md still read), project.init, bdcoder_help with the old vibecoder_help alias, renamed files")
}

console.log(`rename-migration: ${passed} passed`)
