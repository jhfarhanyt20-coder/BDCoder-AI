"use strict"
/* Headless CLI: bdcoder run -p / --output / --access readonly / exit codes / env
   provider, and bdcoder review on a fixture git repo, all against a mocked model. */
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const http = require("node:http")
const { spawn, execFileSync } = require("node:child_process")
const { PassThrough } = require("node:stream")

const root = path.resolve(__dirname, "..")
const cli = path.join(root, "cli", "bdcoder.js")
const headless = require("../cli/headless")
const { parseArgs } = require("../cli/bdcoder")

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-headless-"))
const home = path.join(temp, "home"), project = path.join(temp, "project")
fs.mkdirSync(home); fs.mkdirSync(project)
fs.writeFileSync(path.join(home, "cli.json"), JSON.stringify({ computerUse: false }))
const KEY = "test-key-not-a-secret-123"

/* ---- mocked OpenAI-compatible model ---- */
let script = () => ({ text: "ok" })
const seen = []
const server = http.createServer((req, res) => {
  let body = ""
  req.on("data", (d) => (body += d))
  req.on("end", () => {
    let parsed = {}
    try { parsed = JSON.parse(body) } catch {}
    seen.push({ auth: req.headers.authorization, body: parsed })
    const reply = script(parsed, seen.length)
    const message = reply.tool
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_" + seen.length, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args || {}) } }] }
      : { role: "assistant", content: reply.text }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: reply.tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } }))
  })
})

const lastUserText = (body) => JSON.stringify((body.messages || []).filter((m) => m.role === "user").at(-1) || "")
const hasToolResult = (body) => (body.messages || []).some((m) => m.role === "tool")

function vibe(args, { input, env = {}, cwd = project, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd, windowsHide: true,
      env: { ...process.env, BDCODER_HOME: home, BDCODER_API_KEY: KEY, BDCODER_MODEL: "mock-model", BDCODER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, BDCODER_STDIN_WAIT_MS: "1500", NO_COLOR: "1", ...env },
    })
    let stdout = "", stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => { child.kill(); reject(new Error(`vibe ${args.join(" ")} hung\n${stdout}\n${stderr}`)) }, timeout)
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
    if (input === undefined) child.stdin.end()
    else if (input !== null) child.stdin.end(input)
  })
}
const lastJson = (stdout) => JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).at(-1))

const tests = []
const test = (name, fn) => tests.push({ name, fn })

/* ---- pure units ---- */
test("parseArgs: -p, --prompt-file, --max-steps, --access readonly, --base, --pr", () => {
  const { flags, rest } = parseArgs(["run", "-p", "hi", "--prompt-file", "p.md", "--max-steps", "3", "--access", "read-only", "--output", "json"])
  assert.equal(flags.prompt, "hi"); assert.equal(flags.promptFile, "p.md"); assert.equal(flags.steps, 3)
  assert.equal(flags.access, "readonly"); assert.equal(flags.output, "json"); assert.deepEqual(rest, ["run"])
  const r = parseArgs(["review", "--base", "origin/main", "--pr", "7"])
  assert.equal(r.flags.base, "origin/main"); assert.equal(r.flags.pr, "7")
  assert.throws(() => parseArgs(["run", "--access", "root"]), /ask, auto, full or readonly/)
})
test("detect: headless only for -p/--output/readonly runs and review; old bdcoder run untouched", () => {
  const plain = { json: true }
  assert.equal(headless.detect("run", plain), false); assert.equal(plain.output, undefined)
  const f = { prompt: "x" }
  assert.equal(headless.detect("run", f), true); assert.equal(f.output, "text"); assert.equal(f.plain, true)
  const j = { output: "STREAM-JSON" }
  assert.equal(headless.detect("run", j), true); assert.equal(j.output, "stream-json"); assert.equal(j.json, true)
  const ro = { access: "readonly", output: "json", yes: true }
  headless.detect("run", ro); assert.equal(ro.readonly, true); assert.equal(ro.yes, false); assert.equal(ro.access, undefined)
  const rv = {}; headless.detect("review", rv); assert.equal(rv.readonly, true); assert.equal(rv.output, "text")
  assert.throws(() => headless.detect("run", { output: "xml" }), /text, json or stream-json/)
  assert.throws(() => headless.detect("chat", { access: "readonly" }), /readonly works with/)
})
test("readPrompt: file + flag + words, '-' and piped stdin, never hangs on silent stdin", async () => {
  fs.writeFileSync(path.join(project, "p.md"), "from file\n")
  assert.equal(await headless.readPrompt({ promptFile: "p.md", prompt: "flag" }, ["words"], project, { stdin: { isTTY: true } }), "from file\n\nflag\n\nwords")
  const piped = new PassThrough(); piped.end("from stdin\n")
  assert.equal(await headless.readPrompt({}, [], project, { stdin: piped }), "from stdin")
  const dash = new PassThrough(); dash.end("dash input")
  assert.equal(await headless.readPrompt({ prompt: "review this" }, ["-"], project, { stdin: dash }), "review this\n\ndash input")
  const silent = new PassThrough()
  const started = Date.now()
  await assert.rejects(headless.readStdin(silent, 200), /stdin sent nothing/)
  assert.ok(Date.now() - started < 3000)
  await assert.rejects(headless.readPrompt({}, [], project, { stdin: { isTTY: true } }), /No prompt/)
})
test("parseFindings: fenced JSON, prose around it, severity mapping, bad answers", () => {
  const text = "Looked at it.\n```json\n{\"summary\":\"one bug\",\"findings\":[{\"file\":\"b/a.js\",\"line\":\"2\",\"severity\":\"Critical\",\"title\":\"off by one\",\"why\":\"i <= n reads past the end\"},{\"file\":\"c.js\",\"severity\":\"nit\",\"why\":\"x\"}]}\n```"
  const r = headless.parseFindings(text)
  assert.equal(r.ok, true); assert.equal(r.summary, "one bug")
  assert.deepEqual(r.findings[0], { file: "a.js", line: 2, severity: "high", title: "off by one", why: "i <= n reads past the end" })
  assert.equal(r.findings[1].severity, "low"); assert.equal(r.findings[1].line, null)
  assert.equal(headless.parseFindings("no json here").ok, false)
  assert.deepEqual(headless.parseFindings('{"findings": []}').findings, [])
})
test("diffFiles: files and added line numbers", () => {
  const diff = "diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,3 @@\n line1\n+added\n line2\n+again\n"
  const files = headless.diffFiles(diff)
  assert.deepEqual([...files.keys()], ["a.js"]); assert.deepEqual([...files.get("a.js")], [2, 4])
})
test("guessFormat: anthropic by URL or key shape, otherwise openai-chat", () => {
  assert.equal(headless.guessFormat("https://api.anthropic.com", ""), "anthropic")
  assert.equal(headless.guessFormat("", "sk-ant-x"), "anthropic")
  assert.equal(headless.guessFormat("https://example.test/v1", "sk-x"), "openai-chat")
})

/* ---- end to end against the mocked model ---- */
test("bdcoder run -p --output json: exit 0, one result object, key from env, never written", async () => {
  script = () => ({ text: "hello from the mock" })
  seen.length = 0
  const r = await vibe(["run", "-p", "say hello", "--output", "json"])
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const lines = r.stdout.trim().split(/\r?\n/)
  assert.equal(lines.length, 1, "json output is a single object")
  const result = JSON.parse(lines[0])
  assert.equal(result.type, "result"); assert.equal(result.status, "done"); assert.equal(result.exitCode, 0)
  assert.equal(result.text, "hello from the mock"); assert.ok(result.sessionId)
  assert.equal(seen[0].auth, `Bearer ${KEY}`)
  assert.ok(lastUserText(seen[0].body).includes("say hello"))
  for (const f of fs.readdirSync(home)) {
    const p = path.join(home, f)
    if (fs.statSync(p).isFile()) assert.equal(fs.readFileSync(p, "utf8").includes(KEY), false, `${f} must not hold the key`)
  }
  const saved = JSON.parse(fs.readFileSync(path.join(home, "profiles.json"), "utf8")).find((p) => p.id === "bdcoder-env")
  assert.equal(saved.apiKeyEnv, "BDCODER_API_KEY"); assert.equal(saved.model, "mock-model")
})
test("bdcoder -p (no run word) --output stream-json: one JSON event per line, result last", async () => {
  script = () => ({ text: "streamed" })
  const r = await vibe(["-p", "stream it", "--output", "stream-json"])
  assert.equal(r.code, 0, r.stderr)
  const events = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.ok(events.length > 2)
  assert.ok(events.some((e) => e.type === "text.delta"))
  assert.equal(events.at(-1).type, "result"); assert.equal(events.at(-1).text, "streamed")
})
test("stdin prompt and --output text", async () => {
  script = () => ({ text: "text mode answer" })
  seen.length = 0
  const r = await vibe(["run", "--output", "text"], { input: "prompt piped on stdin\n" })
  assert.equal(r.code, 0, r.stderr)
  assert.ok(lastUserText(seen[0].body).includes("prompt piped on stdin"))
  assert.ok(r.stdout.includes("text mode answer"))
  assert.equal(/\x1b\[/.test(r.stdout), false, "no ANSI colors")
})
test("no prompt at all: exit 1 with a JSON error, no hang", async () => {
  const r = await vibe(["run", "--output", "json"], { input: null })
  assert.equal(r.code, 1)
  const e = lastJson(r.stdout)
  assert.equal(e.type, "error"); assert.match(e.message, /stdin sent nothing|No prompt/)
})
test("needed permission in ask mode: exit 2, run stops, nothing written, no hang", async () => {
  script = (body) => (hasToolResult(body) ? { text: "could not write" } : { tool: "write", args: { path: "made.txt", content: "x" } })
  const started = Date.now()
  const r = await vibe(["run", "-p", "write a file", "--output", "json", "--access", "ask"])
  assert.equal(r.code, 2, r.stderr + r.stdout)
  const result = lastJson(r.stdout)
  assert.equal(result.status, "needs_permission"); assert.equal(result.exitCode, 2)
  assert.equal(result.permissions[0].tool, "write")
  assert.equal(fs.existsSync(path.join(project, "made.txt")), false)
  assert.ok(Date.now() - started < 45000)
})
test("--access readonly: Blueprint refuses edits before any prompt; exit 0, nothing written, plan mode restored", async () => {
  script = (body) => (hasToolResult(body) ? { text: "read-only, so I did not write" } : { tool: "write", args: { path: "ro.txt", content: "x" } })
  const r = await vibe(["run", "-p", "write a file", "--output", "json", "--access", "readonly"])
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const result = lastJson(r.stdout)
  assert.equal(result.status, "done"); assert.equal(result.permissions, undefined)
  assert.equal(fs.existsSync(path.join(project, "ro.txt")), false)
  const settings = JSON.parse(fs.readFileSync(path.join(home, "cli.json"), "utf8"))
  assert.notEqual(settings.access, "readonly", "readonly is per run, never saved")
  const sessions = fs.readdirSync(path.join(home, "sessions")).filter((f) => f.endsWith(".json"))
  const s = sessions.map((f) => JSON.parse(fs.readFileSync(path.join(home, "sessions", f), "utf8"))).find((x) => x.id === result.sessionId)
  if (s) assert.notEqual(s.planMode, true, "plan mode is turned off again after the run")
})
test("--max-steps caps the run", async () => {
  script = () => ({ tool: "list", args: { path: "." } })
  seen.length = 0
  const r = await vibe(["run", "-p", "loop", "--output", "json", "--max-steps", "2"])
  const result = lastJson(r.stdout)
  assert.ok([0, 1].includes(r.code), r.stderr)
  assert.ok(seen.length <= 3, `at most 2 steps (+1 final summary), saw ${seen.length}`)
  assert.equal(result.type, "result")
})
test("old bdcoder run \"<prompt>\" --json keeps its NDJSON shape (no result line)", async () => {
  script = () => ({ text: "legacy" })
  const r = await vibe(["run", "legacy prompt", "--json"])
  assert.equal(r.code, 0, r.stderr)
  const events = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(events.some((e) => e.type === "result"), false)
  assert.ok(events.some((e) => e.type === "text.delta"))
})

/* ---- bdcoder review on a fixture git repository ---- */
const repo = path.join(temp, "repo")
function git(...args) { return execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }) }
test("bdcoder review --base main: reads the diff, readonly agent, findings as JSON and text", async () => {
  fs.mkdirSync(repo)
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.invalid"); git("config", "user.name", "Test")
  git("config", "commit.gpgsign", "false")
  fs.writeFileSync(path.join(repo, "sum.js"), "function sum(a) {\n  let t = 0\n  for (let i = 0; i < a.length; i++) t += a[i]\n  return t\n}\n")
  git("add", "."); git("commit", "-q", "-m", "base")
  git("checkout", "-q", "-b", "feature")
  fs.writeFileSync(path.join(repo, "sum.js"), "function sum(a) {\n  let t = 0\n  for (let i = 0; i <= a.length; i++) t += a[i]\n  return t\n}\n")
  git("commit", "-q", "-am", "change")
  const answer = { summary: "Loop reads past the end.", findings: [{ file: "sum.js", line: 3, severity: "high", title: "off-by-one", why: "i <= a.length adds undefined, so sum returns NaN" }] }
  let reviewBody = null
  script = (body) => { reviewBody = reviewBody || body; return { text: "```json\n" + JSON.stringify(answer) + "\n```" } }
  const r = await vibe(["review", "--base", "main", "--output", "json"], { cwd: repo })
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = lastJson(r.stdout)
  assert.equal(out.type, "review"); assert.equal(out.base, "main"); assert.equal(out.parsed, true)
  assert.deepEqual(out.files, ["sum.js"])
  assert.equal(out.findings.length, 1)
  assert.deepEqual(out.findings[0], { file: "sum.js", line: 3, severity: "high", title: "off-by-one", why: "i <= a.length adds undefined, so sum returns NaN" })
  const sent = JSON.stringify(reviewBody)
  assert.ok(sent.includes("i <= a.length"), "the diff reaches the model")
  assert.ok(sent.includes("Blueprint (plan mode) is ON"), "review runs in read-only plan mode")
  const t = await vibe(["review", "--base", "main"], { cwd: repo })
  assert.equal(t.code, 0, t.stderr)
  assert.match(t.stdout, /1 finding/)
  assert.match(t.stdout, /\[high\] sum\.js:3 — off-by-one/)
})
test("bdcoder review: empty diff exits 0 with no findings; bad base exits 1", async () => {
  seen.length = 0
  const r = await vibe(["review", "--base", "HEAD", "--output", "json"], { cwd: repo })
  assert.equal(r.code, 0, r.stderr)
  const out = lastJson(r.stdout)
  assert.deepEqual(out.findings, []); assert.equal(seen.length, 0, "no model call for an empty diff")
  const bad = await vibe(["review", "--base", "no-such-branch", "--output", "json"], { cwd: repo })
  assert.equal(bad.code, 1)
  assert.match(lastJson(bad.stdout).message, /Unknown base ref/)
  const evil = await vibe(["review", "--base", "--output=x", "--output", "json"], { cwd: repo })
  assert.equal(evil.code, 1)
})
test("GitHub Action files: composite action, example workflow not active, no secrets", () => {
  const action = fs.readFileSync(path.join(root, "..", "action", "action.yml"), "utf8")
  assert.match(action, /using:\s*["']?composite/)
  assert.match(action, /bdcoder review/)
  assert.match(action, /gh pr review|gh pr comment|gh api/)
  assert.ok(fs.existsSync(path.join(root, "..", "action", "README.md")))
  const examples = fs.readdirSync(path.join(root, "..", "action", "examples"))
  assert.ok(examples.some((f) => /\.ya?ml$/.test(f)))
  const workflows = path.join(root, "..", ".github", "workflows")
  if (fs.existsSync(workflows)) for (const f of fs.readdirSync(workflows)) assert.equal(/bdcoder-review/.test(fs.readFileSync(path.join(workflows, f), "utf8")), false, "the review action is not active in this repo")
  for (const f of ["action.yml", "README.md", ...examples.map((e) => path.join("examples", e))]) {
    const text = fs.readFileSync(path.join(root, "..", "action", f), "utf8")
    assert.equal(/sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}/.test(text), false, `${f} has no secret`)
  }
})

test("applyEnvProvider: key-only env fills the profile's key var; unknown provider/model gets an env profile", async () => {
  const saved = []
  const fake = {
    mode: "inproc",
    profiles: { list: async () => [{ id: "anthropic", format: "anthropic", baseURL: "https://api.anthropic.com", model: "claude-a", apiKeyEnv: "ANTHROPIC_API_KEY", models: [{ id: "claude-a" }] }] },
    control: { call: async (name, a) => {
      if (name === "profiles.save") { saved.push(a.profile); return { id: a.profile.id } }
      if (name === "profiles.resolve") { if (a.id === "anthropic" || a.id === "anthropic/claude-a") return { id: a.id }; throw new Error(`Unknown model "${a.id}"`) }
      throw new Error(name)
    } },
  }
  const env = { BDCODER_API_KEY: "k1", BDCODER_MODEL: "anthropic/claude-a" }
  const flags = {}
  assert.equal(await headless.applyEnvProvider(fake, flags, env), "anthropic/claude-a")
  assert.equal(env.ANTHROPIC_API_KEY, "k1"); assert.equal(saved.length, 0)
  const env2 = { BDCODER_API_KEY: "k2", BDCODER_MODEL: "anthropic/claude-new" }
  const f2 = {}
  assert.equal(await headless.applyEnvProvider(fake, f2, env2), "bdcoder-env")
  assert.equal(f2.model, "bdcoder-env")
  assert.deepEqual({ ...saved[0], label: undefined }, { id: "bdcoder-env", name: "bdcoder-env", label: undefined, format: "anthropic", baseURL: "https://api.anthropic.com", model: "claude-new", apiKeyEnv: "BDCODER_API_KEY" })
  assert.equal(JSON.stringify(saved).includes("k2"), false, "the key is never saved")
  assert.equal(await headless.applyEnvProvider(fake, {}, {}), null, "no env, nothing changes")
  await assert.rejects(headless.applyEnvProvider(fake, {}, { BDCODER_BASE_URL: "https://x.test/v1" }), /needs a model/)
})
test("post-review.cjs: one marked comment, escaped model text, worst severity", () => {
  const post = require("../../action/post-review.cjs")
  const body = post.render({ type: "review", base: "origin/main", status: "done", summary: "hi @team <script>", findings: [{ file: "a.js", line: 3, severity: "high", title: "bug", why: "line1\nline2" }, { file: "b.js", line: null, severity: "low", title: "", why: "" }] }, { sha: "abcdef1234567890" })
  assert.ok(body.startsWith(post.MARKER))
  assert.match(body, /\*\*2 findings\*\*/)
  assert.match(body, /`a\.js:3` — bug/)
  assert.match(body, /> line1\n> line2/)
  assert.equal(body.includes("<script>"), false); assert.equal(body.includes("@team"), false)
  assert.equal(post.worst({ findings: [{ severity: "low" }, { severity: "medium" }] }), "medium")
  assert.equal(post.worst({ findings: [] }), "none")
  assert.match(post.render({ type: "error", message: "No model" }), /could not run: No model/)
  assert.match(post.render({ type: "review", findings: [] }), /No bugs found/)
  const tmp = path.join(temp, "r.json"); fs.writeFileSync(tmp, "noise\n" + JSON.stringify({ type: "review", findings: [] }) + "\n")
  assert.equal(post.readReview(tmp).type, "review")
})

;(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  let failed = 0
  try {
    for (const t of tests) {
      try { await t.fn(); console.log("PASS " + t.name) } catch (error) { failed++; console.error("FAIL " + t.name + "\n" + (error.stack || error)) }
    }
  } finally {
    server.close()
    try { fs.rmSync(temp, { recursive: true, force: true }) } catch {}
  }
  if (failed) { console.error(`headless: ${failed} failed`); process.exit(1) }
  console.log(`headless: ${tests.length} passed`)
})()
