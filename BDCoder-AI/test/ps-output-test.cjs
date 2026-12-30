"use strict"
// The agent sees everything a command printed: several lists in one command,
// quiet lookups, and a clear answer for a shell that is over.
const assert = require("node:assert/strict")
const fs = require("fs"), os = require("os"), path = require("path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-out-"))
process.env.BDCODER_HOME = home
const { separateTables, quietEnd, statements } = require("../core/ps-output")
const { prepareArgs } = require("../core/agent/toolargs")
const jobs = require("../core/jobs"), tools = require("../core/tools")

// ---- text only (every system) ----
const same = (c) => assert.equal(separateTables(c), c, c)
const count = (c) => separateTables(c).split("| Out-String").length - 1
for (const c of [
  "Get-Process | Select-Object Id", // one list: nothing to lose
  "$a = Get-Process | Select-Object Id; $a.Count",
  "[string] $a = ls | select Name; $a",
  "node x.js | Select-Object -First 5; node y.js | Select-Object -Last 3 -Unique",
  "ls | Select-Object -ExpandProperty Name; ls | select -exp Length",
  "if (1) { ls | select Name }; foreach ($x in 1..2) { ls | select Name }",
  "python -c \"print('a; b | select x')\"; echo 'c; d | select Name'",
  "echo \"$(ls | select Name; 1)\"; ls | select Name",
  "echo 'open; ls | select Name",
  "$s=@'\nls | select a; it's\n'@\n$s",
  "ls | select Name > a.txt; echo b",
]) same(c)
assert.equal(count("ls | select Name; echo b; ls | Select-Object FullName,Length -First 2"), 2)
assert.equal(count("cd x && ls | select Name && ls | measure"), 2)
assert.equal(count("ls |\n  Where-Object { $_.Length -gt 1 } |\n  Select-Object Name,\n    Length\necho b"), 1)
assert.match(separateTables("ls | select Name # it's all; really\necho b"), /select Name \| Out-String[^#]*# it's all; really\necho b/)
assert.equal(statements("a; b\nc && d").length, 4)
assert.ok(quietEnd("echo a; Get-Process nothing -ErrorAction SilentlyContinue | Select-Object Id"))
assert.ok(!quietEnd("Get-Process x -EA 0; node build.js"))
assert.ok(!quietEnd("Get-Item gone && Get-Process x -EA 0"))
assert.ok(!quietEnd("node build.js '-ErrorAction SilentlyContinue'"))

// ---- a forgotten last bracket ----
const todo = tools.byName("todowrite")
const raw = '{"todos": [{"content": "ক", "status": "pending"}]'
assert.equal(prepareArgs(todo, { __parseError: true, raw }).args.todos.length, 1)
assert.throws(() => prepareArgs(todo, { __parseError: true, raw }, { finish: "length" }), /output limit/)
assert.throws(() => prepareArgs(todo, { __parseError: true, raw: '{"todos": [{"content": "a", "status": "pend' }), /not valid JSON/)
assert.throws(() => prepareArgs(tools.byName("write"), { __parseError: true, raw: '{"path":"a.txt","content":"half of' }), /not valid JSON/)
console.log("PASS lists, quiet lookups and brackets")

;(async () => {
  const run = async (command) => { const h = jobs.createShell({ command, cwd: home, sessionID: "ses_out", emit() {} }); const info = await h.done; return { id: h.id, info, out: jobs.output(h.id).replace(/\r/g, "") } }
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(home, "one.txt"), "12345"); fs.writeFileSync(path.join(home, "two.txt"), "1")
    const all = await Promise.all([
      run("Get-PSDrive C | Select-Object Used,Free; Get-ChildItem *.txt | Select-Object Name,Length; echo '--- b ---'; Get-ChildItem one.txt | Select-Object FullName; echo end"),
      run("echo found; Get-Process bdc-nothing -ErrorAction SilentlyContinue | Select-Object Id"),
      run("Get-Process bdc-nothing -ErrorAction SilentlyContinue"),
      run("node -e 'process.exit(3)'; Get-Process bdc-nothing -ErrorAction SilentlyContinue"),
      run("Get-Item bdc-nothing"),
      run("Get-ChildItem *.txt | Select-Object Name; Get-Item bdc-nothing | Select-Object Name; node -e 'process.exit(4)'"),
    ])
    assert.match(all[0].out, /Used[\s\S]*one\.txt\s+5\ntwo\.txt\s+1[\s\S]*--- b ---[\s\S]*FullName[\s\S]*one\.txt[\s\S]*end/)
    assert.equal(all[0].info.exit, 0)
    assert.deepEqual(all.slice(1).map((r) => r.info.exit), [0, 0, 3, 1, 4])
    console.log("PASS every list of one command arrives, in order")
  }
  // an unread file: the model gets it with the refusal, and its next try works
  const { fileGuard } = require("../core/tools/editkit")
  const asked = []
  const ctx = (id, ok = true) => ({ cwd: home, session: { id, messages: [] }, emit() {}, stats: {}, askPermission: async (q) => { asked.push(q.tool); return ok } })
  const file = path.join(home, "a.txt")
  fs.writeFileSync(file, "one\ntwo\n")
  const c = ctx("ses_a"), change = { path: "a.txt", oldString: "two", newString: "2" }
  await assert.rejects(() => tools.byName("edit").run(change, c), /must read[\s\S]*Nothing was changed[\s\S]*1\tone\n2\ttwo/)
  assert.equal(fs.readFileSync(file, "utf8"), "one\ntwo\n")
  assert.deepEqual(asked, ["read"])
  await tools.byName("edit").run(change, c)
  assert.equal(fs.readFileSync(file, "utf8"), "one\n2\n")
  await assert.rejects(() => tools.byName("write").run({ path: "a.txt", content: "x" }, ctx("ses_b", false)), (e) => /must read/.test(e.message) && !/1\tone/.test(e.message))
  fs.writeFileSync(path.join(home, ".env"), "KEY=hidden")
  await assert.rejects(() => tools.byName("write").run({ path: ".env", content: "x" }, ctx("ses_c")), (e) => /must read/.test(e.message) && !/hidden/.test(e.message))
  fs.writeFileSync(path.join(home, "big.txt"), "line\n".repeat(9000))
  await assert.rejects(() => tools.byName("write").run({ path: "big.txt", content: "x" }, ctx("ses_d")), (e) => e.message.length < 500)
  fileGuard.forget("ses_a")
  console.log("PASS an unread file comes with the refusal")
  const over = await run("echo bye")
  assert.throws(() => jobs.input(over.id, "x"), /It has ended \(completed, exit 0\)[\s\S]*bye/)
  console.log("PASS input to an ended shell says so")
})().then(() => 0, (e) => { console.error(e); return 1 }).then((code) => { try { fs.rmSync(home, { recursive: true, force: true }) } catch {} process.exit(code) })
