"use strict"
// Compass (lsp): JSON-RPC framing, every operation, symbol lookup, clipping,
// diagnostics through Compass with the old fallback, missing server message,
// timeouts, one server per workspace, idle stop, shutdown, permissions, CLI
// and app labels. Uses a tiny fake server (test/fixtures/fake-lsp-server.cjs).
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-lsp-home-"))
process.env.BDCODER_HOME = home
const root = path.join(__dirname, "..")
const src = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n")
const FAKE = path.join(__dirname, "fixtures", "fake-lsp-server.cjs")

const manager = require("../core/lsp/manager")
const { FrameReader, frame, LspClient } = require("../core/lsp/client")
const compass = require("../core/tools/lsp")
const { byName, ALL } = require("../core/tools")

const fakeServer = (extra = {}) => ({ id: "fake-ls", node: FAKE, args: [], language: "JavaScript/TypeScript", languages: { ".js": "javascript", ".ts": "typescript" }, markers: ["package.json"], install: "npm install -g fake-ls", ...extra })

const project = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-lsp-proj-"))
fs.writeFileSync(path.join(project, "package.json"), "{}\n")
fs.mkdirSync(path.join(project, "src"))
const APP = path.join(project, "src", "app.js")
fs.writeFileSync(APP, [
  "function greet(name) {",
  "  return 'hi ' + name // TODO polish",
  "}",
  "const user = 'x'",
  "greet(user)",
  "greet('again')",
  "function helper() { return greet('h') }",
].join("\n") + "\n")

const tests = []
const test = (name, fn) => tests.push([name, fn])
const ctx = { cwd: project }
const run = (args) => byName("lsp").run(args, ctx)

test("frames: Content-Length messages split across chunks parse once each", () => {
  const got = []
  const r = new FrameReader((m) => got.push(m))
  const buf = Buffer.concat([frame({ a: 1 }), frame({ b: "ü" })])
  for (let i = 0; i < buf.length; i += 7) r.push(buf.slice(i, i + 7))
  assert.deepEqual(got, [{ a: 1 }, { b: "ü" }])
})

test("registered once in ALL, read-only everywhere", () => {
  assert.equal(ALL.filter((t) => t.name === "lsp").length, 1)
  assert.match(src("core/tools/index.js"), /const \{ lsp \} = require\("\.\/lsp"\)/)
  const { DEFAULT_RULES, decide } = require("../core/perm/rules")
  assert.equal(decide(DEFAULT_RULES, "lsp", "references /x/a.ts"), "allow")
  assert.equal(require("../core/perm/blueprint").refusal("lsp", { operation: "hover" }), "")
  assert.equal(require("../core/perm/auto").assess({ tool: "lsp", subject: "definition a.ts", cwd: project }).allow, true)
  const perm = byName("lsp").perm({ operation: "definition", file: "src/app.js:1:10" }, ctx)
  assert.equal(perm.tool, "lsp")
  assert.equal(perm.subject, `definition ${APP}`)
  assert.ok(src("core/agents/index.js").includes('"notebook_read", "lsp"'), "the read-only Scout helper can use Compass")
})

test("no server installed: plain message with the install command, no crash", async () => {
  manager.configure({ servers: [fakeServer({ node: undefined, command: "compass-no-such-server-xyz" })] })
  const out = await run({ operation: "definition", file: "src/app.js", line: 5, column: 2 })
  assert.match(out, /No JavaScript\/TypeScript language server is installed \(looked for compass-no-such-server-xyz\)/)
  assert.match(out, /npm install -g fake-ls/)
  const other = await run({ operation: "hover", file: "README.md", line: 1 })
  assert.match(other, /File not found|no language server/i)
  manager.configure({ servers: [fakeServer()] })
})

test("definition by line/column: relative path and a short code line", async () => {
  const out = await run({ operation: "definition", file: "src/app.js", line: 5, column: 2 })
  assert.match(out, /^Definition of src\/app\.js:5:2 \(1\):/)
  assert.match(out, /src\/app\.js:1:10  function greet\(name\) \{/)
  assert.ok(!out.includes(project), "paths are relative to the workspace")
})

test("definition by symbol name and path:line:col form", async () => {
  let out = await run({ operation: "definition", file: "src/app.js", symbol: "user" })
  assert.match(out, /Definition of "user"/)
  assert.match(out, /src\/app\.js:4:7  const user = 'x'/)
  out = await run({ operation: "definition", file: "src/app.js:7:30" })
  assert.match(out, /src\/app\.js:1:10/)
  out = await run({ operation: "definition", file: "src/app.js", symbol: "nothingHere" })
  assert.match(out, /"nothingHere" was not found/)
})

test("references: every use, clipped by limit", async () => {
  let out = await run({ operation: "references", file: "src/app.js", symbol: "greet" })
  assert.match(out, /References to "greet" \(4\):/)
  assert.match(out, /src\/app\.js:6:1  greet\('again'\)/)
  out = await run({ operation: "references", file: "src/app.js", symbol: "greet", limit: 2 })
  assert.equal(out.split("\n").filter((l) => /^src\/app\.js:/.test(l)).length, 2)
  assert.match(out, /… 2 more not shown/)
})

test("hover, document_symbols, workspace_symbols", async () => {
  let out = await run({ operation: "hover", file: "src/app.js", line: 4, column: 8 })
  assert.match(out, /src\/app\.js:4:8\n```ts\nuser: fake type\n```/)
  out = await run({ operation: "document_symbols", file: "src/app.js" })
  assert.match(out, /Symbols in src\/app\.js \(2\):\nfunction greet  line 1\nfunction helper  line 7/)
  out = await run({ operation: "workspace_symbols", query: "help" })
  assert.match(out, /Symbols matching "help" \(fake-ls\) \(1\):\nfunction helper  src\/app\.js:7/)
})

test("diagnostics op and the diagnostics tool use Compass (same output shape)", async () => {
  let out = await run({ operation: "diagnostics", file: "src/app.js" })
  assert.match(out, /Diagnostics for src\/app\.js \(Compass \(fake-ls\)\):/)
  assert.match(out, /src\/app\.js:2:\d+ warning: \[fake T1\] TODO left in code/)
  out = await byName("diagnostics").run({ path: "src/app.js" }, ctx)
  out = await out
  assert.match(out, new RegExp(`Diagnostics for ${APP.replace(/[\\.^$()[\]]/g, "\\$&")} \\(Compass \\(fake-ls\\)\\):`))
  assert.match(out, /:2:\d+ warning: \[fake T1\] TODO left in code/)
  // a changed file is re-sent (didChange) and re-checked
  fs.appendFileSync(APP, "// another TODO\n")
  out = await run({ operation: "diagnostics", file: "src/app.js" })
  assert.equal((out.match(/TODO left in code/g) || []).length, 2)
})

test("diagnostics tool falls back to the old path (synchronous) when no server is installed", () => {
  manager.configure({ servers: [] })
  const bad = path.join(project, "bad.js")
  fs.writeFileSync(bad, "function (\n")
  const out = byName("diagnostics").run({ path: "bad.js" }, ctx)
  assert.equal(typeof out, "string", "backward compatible: no promise without a server")
  assert.match(out, /Diagnostics for .*bad\.js \(Node syntax/)
  const plain = byName("diagnostics").run({ path: "bad.js", semantic: false }, ctx)
  assert.equal(typeof plain, "string")
  fs.rmSync(bad)
  manager.configure({ servers: [fakeServer()] })
})

test("pull diagnostics when the server offers them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-lsp-pull-"))
  fs.writeFileSync(path.join(dir, "a.ts"), "let x = 1 // TODO\n")
  manager.configure({ servers: [fakeServer({ id: "fake-pull", env: undefined })] })
  process.env.FAKE_LSP_MODE = "pull"
  try {
    const out = await byName("lsp").run({ operation: "diagnostics", file: "a.ts" }, { cwd: dir })
    assert.match(out, /a\.ts:1:\d+ warning: \[fake T1\] TODO left in code/)
  } finally {
    delete process.env.FAKE_LSP_MODE
    await manager.shutdownAll()
    manager.configure({ servers: [fakeServer()] })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("one server per workspace, status line, shutdown kills it", async () => {
  await run({ operation: "hover", file: "src/app.js", line: 1, column: 10 })
  await run({ operation: "references", file: "src/app.js", line: 1, column: 10 })
  const st = manager.status()
  assert.equal(st.running.length, 1, JSON.stringify(st.running))
  assert.equal(st.running[0].id, "fake-ls")
  assert.equal(path.resolve(st.running[0].root), path.resolve(project))
  assert.match(manager.statusLine(), new RegExp(`^Compass: fake-ls \\(${path.basename(project)}\\)`))
  const pid = st.running[0].pid
  await manager.shutdownAll()
  assert.equal(manager.status().running.length, 0)
  assert.match(manager.statusLine(), /no language server running/)
  await new Promise((r) => setTimeout(r, 300))
  let alive = true
  try { process.kill(pid, 0) } catch { alive = false }
  assert.equal(alive, false, "server process is gone")
})

test("idle timeout stops an unused server", async () => {
  const got = await manager.clientFor(APP, { cwd: project, idleMs: 150 })
  assert.ok(got.client)
  assert.equal(manager.status().running.length, 1)
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(manager.status().running.length, 0)
})

test("every request is bounded by a timeout", async () => {
  process.env.FAKE_LSP_MODE = "slow"
  compass._internal.setRequestTimeout(300)
  try {
    const t0 = Date.now()
    const out = await run({ operation: "hover", file: "src/app.js", line: 1, column: 10 })
    assert.match(out, /Compass could not finish hover: fake-ls did not answer textDocument\/hover within 300 ms/)
    assert.ok(Date.now() - t0 < 5000)
  } finally {
    delete process.env.FAKE_LSP_MODE
    compass._internal.setRequestTimeout(0)
    await manager.shutdownAll()
  }
})

test("a server that cannot start is reported, not thrown", async () => {
  const c = new LspClient({ id: "broken", command: path.join(project, "missing-binary-xyz"), root: project })
  await assert.rejects(c.start({ timeout: 2000 }))
})

test("helpers: path:line:col split and symbol finder", () => {
  assert.deepEqual(compass.splitLocation("src/a.ts:12:5"), { file: "src/a.ts", line: 12, column: 5 })
  assert.deepEqual(compass.splitLocation("C:\\x\\a.ts"), { file: "C:\\x\\a.ts" })
  assert.deepEqual(compass.splitLocation("C:\\x\\a.ts:3:4"), { file: "C:\\x\\a.ts", line: 3, column: 4 })
  assert.deepEqual(compass.findSymbol("x = foo()\nfunction foo() {}\n", "foo"), { line: 1, character: 9 })
})

test("CLI: bdcoder lsp <op> <file>:<line>:<col>, symbol form and status", async () => {
  const { runCommand, HELP, COMMANDS } = require("../cli/actions")
  assert.ok(COMMANDS.includes("lsp"))
  assert.match(HELP, /bdcoder lsp <op> <file>:<line>:<col>/)
  let text = ""
  const out = { write: (s) => (text += s) }
  await runCommand({ vibe: {}, flags: {}, dir: project, home, out }, ["lsp", "definition", "src/app.js:5:2"])
  assert.match(text, /src\/app\.js:1:10  function greet/)
  assert.match(text, /Compass: fake-ls/)
  text = ""
  await runCommand({ vibe: {}, flags: {}, dir: project, home, out }, ["lsp", "references", "src/app.js", "greet"])
  assert.match(text, /References to "greet" \(4\)/)
  text = ""
  await runCommand({ vibe: {}, flags: {}, dir: project, home, out }, ["lsp", "status"])
  assert.match(text, /^Compass: fake-ls/)
  assert.match(text, /\+ JavaScript\/TypeScript\s+fake-ls/)
  text = ""
  await runCommand({ vibe: {}, flags: { json: true }, dir: project, home, out }, ["lsp", "workspace_symbols", "greet"])
  assert.match(JSON.parse(text).result, /function greet/)
  await assert.rejects(runCommand({ vibe: {}, flags: {}, dir: project, home, out }, ["lsp", "rename", "a.ts"]), /usage: bdcoder lsp/)
  assert.ok(src("cli/chat.js").includes('"computer", "lsp"'))
  const screen = src("cli/screen.js")
  assert.match(screen, /references: "Find references"/)
  assert.match(screen, /toolLabel\(block\.name, block\.args\)/)
  await manager.shutdownAll()
})

test("app: tool rows say Find references / Go to definition in plain words", () => {
  const activity = src("renderer/app/activity.js")
  for (const label of ["Go to definition", "Find references", "Show type info", "List symbols in file", "Find symbol in project", "Check for problems"]) assert.ok(activity.includes(label), label)
  assert.match(activity, /function toolRowLabel\(name, input\)/)
  assert.match(activity, /if \(name === "lsp"\) return LSP_ROW_LABEL\[input\?\.operation\]/)
  assert.match(src("renderer/app/chat.js"), /toolRowLabel\(name, input\)/)
  // run the label function itself
  const start = activity.indexOf("const LSP_ROW_LABEL")
  const end = activity.indexOf("/** The agent's own plan")
  const fn = new Function("TOOL_ROW_LABEL", "TOOL_META", "plainToolName", activity.slice(start, end) + "\nreturn toolRowLabel")({ read: "Read" }, {}, (n) => n)
  assert.equal(fn("lsp", { operation: "references" }), "Find references")
  assert.equal(fn("lsp", { operation: "definition" }), "Go to definition")
  assert.equal(fn("lsp"), "Code intelligence")
  assert.equal(fn("read"), "Read")
})

test("npm test runs this file", () => {
  assert.match(JSON.parse(src("package.json")).scripts.test, /node test\/lsp-test\.cjs/)
})

;(async () => {
  let failed = 0
  manager.configure({ servers: [fakeServer()] })
  for (const [name, fn] of tests) {
    try {
      await fn()
    } catch (e) {
      failed++
      console.error(`FAIL lsp: ${name}\n`, e)
    }
  }
  await manager.shutdownAll().catch(() => {})
  manager.configure({ servers: null })
  try { fs.rmSync(project, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  if (failed) process.exit(1)
  console.log(`PASS lsp: ${tests.length} checks (framing, definition, references, hover, symbols, diagnostics + fallback, missing server, timeout, idle, shutdown, permissions, CLI, app labels)`)
  process.exit(0)
})()
