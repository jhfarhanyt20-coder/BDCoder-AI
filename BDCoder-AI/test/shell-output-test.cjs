"use strict"
// A command's output and exit status reach the model whole (Windows PowerShell).
const assert = require("node:assert/strict")
const fs = require("fs"), os = require("os"), path = require("path")
if (process.platform !== "win32") { console.log("shell-output: skipped (Windows only)"); process.exit(0) }
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-shell-"))
process.env.BDCODER_HOME = path.join(cwd, "home")
const bash = require("../core/tools").ALL.find((t) => t.name === "bash")
fs.writeFileSync(path.join(cwd, "ok.js"), "console.error('INFO: building'); console.log('Build complete!')")
fs.writeFileSync(path.join(cwd, "bad.js"), "console.error('broken'); process.exit(3)")
const c = { cwd, home: cwd, session: { id: "ses_shell_output", messages: [] }, askPermission: async () => true, emit() {}, signal: new AbortController().signal }
const run = async (command) => { const r = await bash.run({ command, description: "t" }, c); return String(r && r.output != null ? r.output : r) }

;(async () => {
  const long = "# " + "x".repeat(40000) + "\n"
  const [table, two, quiet, ok, bad, missing, after, quotes, own, big, bigBad] = await Promise.all([
    run("Get-Item ok.js | Select-Object Name,Length"),
    run("echo '== a =='; Get-ChildItem *.js | Select-Object Name,Length"),
    run("$x = 1"),
    run("node ok.js 2>&1"),
    run("node bad.js 2>&1"),
    run("Get-Item nope.txt"),
    run("node ok.js 2>&1; Get-Item nope.txt"),
    run('cmd.exe /d /s /c "dir \\"C:\\Program Files\\nope\\""'),
    run("'a'; exit 5"),
    run(long + "Get-Item ok.js | Select-Object Name,Length"),
    run(long + "node bad.js"),
  ])
  assert.match(table, /ok\.js/, "a table is printed before PowerShell ends"); assert.doesNotMatch(table, /no output|exit code/)
  assert.match(two, /== a ==[\s\S]*bad\.js[\s\S]*ok\.js/)
  assert.match(quiet, /no output; the command succeeded/)
  assert.match(ok, /Build complete!/); assert.doesNotMatch(ok, /exit code/, "stderr text alone is not a failure")
  assert.match(bad, /broken/); assert.match(bad, /exit code 3/)
  assert.match(missing, /exit code 1/)
  assert.match(after, /exit code 1/, "a real error after it still counts")
  assert.match(quotes, /does not escape a quote in PowerShell/)
  assert.match(own, /exit code 5/)
  assert.match(big, /ok\.js/, "long commands run from a file, same result")
  assert.match(bigBad, /exit code 3/)
  try { fs.rmSync(cwd, { recursive: true, force: true }) } catch {}
  console.log("shell-output: 11 passed")
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
