"use strict"
/**
 * Two tools for the build-test-fix loop (app and CLI share them):
 *
 * http_request - call an API: any method, headers, JSON or text body. Returns the
 *   status, the main headers and the body (pretty JSON when it is JSON). For
 *   testing a backend without curl quoting trouble on Windows.
 * run_tests    - run the project's tests and return a short result: passed /
 *   failed counts and each failure with its file, line and message, plus the
 *   end of the output. Finds the runner itself (npm/jest/vitest/node --test,
 *   pytest, go test, cargo test) unless a command is given.
 */
const fs = require("node:fs")
const path = require("node:path")
const { spawn } = require("node:child_process")

/* ---------------- http_request ---------------- */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const isLocalHost = (h) => /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i.test(String(h || "")) || /\.(localhost|test)$/i.test(String(h || ""))
const hostOf = (u) => { try { return new URL(u).host } catch { return "" } }

const http_request = {
  name: "http_request",
  description:
    "Send an HTTP request to test an API or backend: method (GET, POST, PUT, PATCH, DELETE...), headers, and a body (an object is sent as JSON). Returns the status code, the main response headers and the body (JSON pretty-printed, long bodies cut). Use this instead of curl. Never put real passwords or secret keys in a request unless the user gave them for this.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "http:// or https:// address, e.g. http://localhost:3000/api/login" },
      method: { type: "string", description: "GET (default), POST, PUT, PATCH, DELETE, HEAD, OPTIONS" },
      headers: { type: "object", description: "Request headers, e.g. {\"Authorization\": \"Bearer …\"}", additionalProperties: { type: "string" } },
      body: { description: "Request body: an object/array (sent as JSON) or a string" },
      timeout: { type: "integer", description: "Milliseconds (default 30000, max 120000)" },
      max_chars: { type: "integer", description: "Longest body to return (default 20000)" },
    },
    required: ["url"],
  },
  // reading anywhere and anything on this computer runs; sending data to another site asks (see perm/auto.js)
  perm: (a) => ({ tool: "http_request", subject: `${String(a.method || "GET").toUpperCase()} ${hostOf(a.url)}` }),
  paths: () => [],
  async run(a) {
    let u
    try { u = new URL(String(a.url || "")) } catch { throw new Error("Give a full address starting with http:// or https://") }
    if (!/^https?:$/.test(u.protocol)) throw new Error("Only http:// and https:// addresses are supported")
    const method = String(a.method || "GET").toUpperCase()
    if (!/^[A-Z]+$/.test(method)) throw new Error("Unknown method " + method)
    const headers = {}
    for (const [k, v] of Object.entries(a.headers && typeof a.headers === "object" ? a.headers : {})) headers[k] = String(v)
    let body
    if (a.body != null && !READ_METHODS.has(method)) {
      if (typeof a.body === "string") body = a.body
      else {
        body = JSON.stringify(a.body)
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json"
      }
    }
    const timeout = Math.min(120000, Math.max(1000, Number(a.timeout) || 30000))
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeout)
    const started = Date.now()
    let res
    try {
      res = await fetch(u, { method, headers, body, signal: ctl.signal, redirect: "follow" })
    } catch (e) {
      clearTimeout(timer)
      if (e && e.name === "AbortError") throw new Error(`No answer within ${timeout} ms (${method} ${u.href})`)
      const why = (e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message) || "unknown error"
      throw new Error(`Request failed: ${why}${/ECONNREFUSED/.test(String(why)) ? " (nothing is listening there; is the server running?)" : ""}`)
    }
    let text = ""
    try { text = method === "HEAD" ? "" : await res.text() } finally { clearTimeout(timer) }
    const ms = Date.now() - started
    const type = res.headers.get("content-type") || ""
    let shown = text
    if (/json/i.test(type) || /^\s*[[{]/.test(text)) { try { shown = JSON.stringify(JSON.parse(text), null, 2) } catch {} }
    const max = Math.min(100000, Math.max(500, Number(a.max_chars) || 20000))
    if (shown.length > max) shown = shown.slice(0, max) + `\n… [cut: ${shown.length} characters in all]`
    const keep = ["content-type", "content-length", "location", "set-cookie", "www-authenticate", "cache-control", "x-request-id", "retry-after"]
    const hdrs = keep.map((k) => [k, res.headers.get(k)]).filter(([, v]) => v).map(([k, v]) => `${k}: ${k === "set-cookie" ? "(set, value hidden)" : v}`)
    return [`${method} ${res.url || u.href}`, `Status: ${res.status} ${res.statusText || ""}`.trim() + ` (${ms} ms)`, ...(hdrs.length ? ["Headers:", ...hdrs.map((h) => "  " + h)] : []), "", shown || "(empty body)"].join("\n")
  },
}

/* ---------------- run_tests ---------------- */
function detectRunner(dir) {
  const has = (f) => fs.existsSync(path.join(dir, f))
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
      const t = pkg.scripts && pkg.scripts.test
      if (t && !/no test specified/.test(t)) return { command: "npm test", kind: /vitest/.test(t) ? "vitest" : /jest/.test(t) ? "jest" : /node --test/.test(t) ? "node" : "npm" }
      const deps = { ...(pkg.devDependencies || {}), ...(pkg.dependencies || {}) }
      if (deps.vitest) return { command: "npx vitest run", kind: "vitest" }
      if (deps.jest) return { command: "npx jest", kind: "jest" }
    } catch {}
  }
  if (has("pytest.ini") || has("conftest.py") || has("tox.ini") || (has("pyproject.toml") && /pytest/.test(safeRead(path.join(dir, "pyproject.toml")))) || has("tests") && fs.readdirSync(path.join(dir, "tests")).some((f) => /^test_.*\.py$|_test\.py$/.test(f))) return { command: "python -m pytest -q", kind: "pytest" }
  if (has("go.mod")) return { command: "go test ./...", kind: "go" }
  if (has("Cargo.toml")) return { command: "cargo test", kind: "cargo" }
  return null
}
const safeRead = (f) => { try { return fs.readFileSync(f, "utf8") } catch { return "" } }
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")

function summarize(raw, code) {
  const out = stripAnsi(raw)
  const lines = out.split(/\r?\n/)
  let passed = null, failed = null, skipped = null, runner = ""
  let m
  // jest:   Tests:       2 failed, 10 passed, 12 total
  if ((m = /Tests:\s+(.*?)(\d+) total/.exec(out))) {
    runner = "jest"
    failed = Number((/(\d+) failed/.exec(m[1]) || [])[1] || 0); passed = Number((/(\d+) passed/.exec(m[1]) || [])[1] || 0); skipped = Number((/(\d+) skipped/.exec(m[1]) || [])[1] || 0)
  // vitest: Tests  2 failed | 10 passed (12)
  } else if ((m = /Tests\s+((?:\d+ \w+(?: \| )?)+)\s*\((\d+)\)/.exec(out))) {
    runner = "vitest"
    failed = Number((/(\d+) failed/.exec(m[1]) || [])[1] || 0); passed = Number((/(\d+) passed/.exec(m[1]) || [])[1] || 0); skipped = Number((/(\d+) skipped/.exec(m[1]) || [])[1] || 0)
  // pytest: === 2 failed, 10 passed in 0.52s ===
  } else if ((m = /=+ (.*?(?:passed|failed|error).*?) in [\d.]+s/.exec(out))) {
    runner = "pytest"
    failed = Number((/(\d+) failed/.exec(m[1]) || [])[1] || 0) + Number((/(\d+) errors?/.exec(m[1]) || [])[1] || 0); passed = Number((/(\d+) passed/.exec(m[1]) || [])[1] || 0); skipped = Number((/(\d+) skipped/.exec(m[1]) || [])[1] || 0)
  // cargo:  test result: FAILED. 10 passed; 2 failed; 0 ignored
  } else if (/test result: /.test(out)) {
    runner = "cargo"; passed = 0; failed = 0
    for (const r of out.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)) { passed += Number(r[1]); failed += Number(r[2]); skipped = (skipped || 0) + Number(r[3]) }
  // node --test / TAP: # pass 10  # fail 2
  } else if (/^# pass \d+/m.test(out)) {
    runner = "node"; passed = Number(/^# pass (\d+)/m.exec(out)[1]); failed = Number((/^# fail (\d+)/m.exec(out) || [])[1] || 0); skipped = Number((/^# skip (\d+)/m.exec(out) || [])[1] || 0)
  // node --test, newer "spec" output: ℹ pass 10  ℹ fail 2
  } else if (/^ℹ pass \d+/m.test(out)) {
    runner = "node"; passed = Number(/^ℹ pass (\d+)/m.exec(out)[1]); failed = Number((/^ℹ fail (\d+)/m.exec(out) || [])[1] || 0); skipped = Number((/^ℹ skipped (\d+)/m.exec(out) || [])[1] || 0)
  // go: ok / FAIL lines per package, --- FAIL per test
  } else if (/^(ok|FAIL|---)\s/m.test(out)) {
    runner = "go"; failed = (out.match(/^\s*--- FAIL: /gm) || []).length; passed = (out.match(/^\s*--- PASS: /gm) || []).length || null
  }
  // failures: name + place + message
  const fails = []
  const add = (name, where, msg) => { if (fails.length < 25) fails.push({ name: String(name || "").trim(), where: String(where || "").trim(), msg: String(msg || "").trim().slice(0, 300) }) }
  if (runner === "pytest") {
    for (const r of out.matchAll(/^FAILED (\S+?)(?:::(\S+))?(?: - (.*))?$/gm)) add(r[2] || r[1], r[1], r[3])
    for (const r of out.matchAll(/^ERROR (\S+)(?: - (.*))?$/gm)) add(r[1], r[1], r[2])
    // file:line from the short traceback
    for (const f of fails) { const loc = new RegExp(`^(${f.where.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}):(\\d+):`, "m").exec(out); if (loc) f.where = `${loc[1]}:${loc[2]}` }
  } else if (runner === "jest" || runner === "vitest") {
    for (let i = 0; i < lines.length && fails.length < 25; i++) {
      const head = /^\s*(?:●|FAIL|×|✕)\s+(.+?)\s*$/.exec(lines[i])
      if (!head || /^\S+\.(?:[cm]?[jt]sx?)$/.test(head[1]) && runner === "jest") continue
      let msg = "", where = ""
      for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
        const l = lines[j].trim()
        if (!msg && l && !/^(expect|Expected|Received|at |❯|›)/.test(l) && !/^[-+]/.test(l)) msg = l
        if (!msg && /^(Expected|Received)/.test(l)) msg = l
        const loc = /\(?((?:[A-Za-z]:)?[^\s():]+\.(?:[cm]?[jt]sx?)):(\d+):\d+\)?/.exec(l)
        if (loc && !/node_modules|node:internal/.test(loc[1])) { where = `${loc[1]}:${loc[2]}`; break }
        if (/^\s*(?:●|FAIL)\s/.test(lines[j])) break
      }
      add(head[1], where, msg)
    }
  } else if (runner === "go") {
    for (let i = 0; i < lines.length; i++) {
      const h = /^\s*--- FAIL: (\S+)/.exec(lines[i])
      if (!h) continue
      const d = /^\s+(\S+\.go):(\d+): (.*)$/.exec(lines[i + 1] || "")
      add(h[1], d ? `${d[1]}:${d[2]}` : "", d ? d[3] : "")
    }
  } else if (runner === "cargo") {
    for (const r of out.matchAll(/^---- (\S+) stdout ----\n([\s\S]*?)(?=\n----|\nfailures:|\n\n)/gm)) {
      const loc = /panicked at (?:'[^']*', )?([^\s:]+\.rs):(\d+)/.exec(r[2]) || /([^\s:]+\.rs):(\d+):\d+/.exec(r[2])
      add(r[1], loc ? `${loc[1]}:${loc[2]}` : "", (r[2].split("\n").find((l) => /panicked|assert/.test(l)) || "").trim())
    }
  } else if (runner === "node") {
    for (const r of out.matchAll(/^\s*not ok \d+ - (.+)$/gm)) add(r[1], "", "")
    // spec output: "✖ name (1.2ms)" (the summary repeats them after "✖ failing tests:")
    const seen = new Set()
    for (let i = 0; i < lines.length; i++) {
      const h = /^\s*✖ (.+?)(?: \([\d.]+m?s\))?\s*$/.exec(lines[i])
      if (!h || /^failing tests:?$/.test(h[1]) || seen.has(h[1])) continue
      seen.add(h[1])
      let msg = "", where = ""
      for (let j = i + 1; j < Math.min(lines.length, i + 30); j++) {
        const l = lines[j].trim()
        if (/^✖|^✔|^ℹ/.test(l)) break
        if (!msg && /Error|assert|expected/i.test(l)) msg = l
        const loc = /\(?((?:[A-Za-z]:)?[^\s():]+\.(?:[cm]?[jt]sx?)):(\d+):\d+\)?/.exec(l)
        if (loc && !/node_modules|node:internal/.test(loc[1])) { where = `${loc[1]}:${loc[2]}`; break }
      }
      add(h[1], where, msg)
    }
  }
  return { runner, passed, failed, skipped, fails, ok: code === 0 && !(failed > 0) }
}

function runCommand(command, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const win = process.platform === "win32"
    const child = win
      ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { cwd, windowsHide: true, env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" } })
      : spawn("bash", ["-lc", command], { cwd, env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" } })
    let out = ""
    const take = (d) => { out += d.toString(); if (out.length > 4_000_000) out = out.slice(-2_000_000) }
    child.stdout.on("data", take)
    child.stderr.on("data", take)
    let timedOut = false
    const kill = () => { try { if (win) spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true }); else child.kill("SIGKILL") } catch {} }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
    if (signal) signal.addEventListener?.("abort", kill, { once: true })
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, out: out + "\n" + e.message, timedOut }) })
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out, timedOut }) })
  })
}

const run_tests = {
  name: "run_tests",
  description:
    "Run the project's tests and get a short result: how many passed and failed, and each failure with its file:line and message, plus the end of the output. Finds the test command itself (npm test / jest / vitest / node --test, pytest, go test, cargo test) or uses the command you give. Use it after changing code; fix what fails and run it again.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Exact test command (optional), e.g. \"npx vitest run src/auth\" or \"python -m pytest tests/test_api.py -q\"" },
      path: { type: "string", description: "Folder to run in (default: the project)" },
      timeout: { type: "integer", description: "Seconds before stopping (default 300, max 1800)" },
    },
  },
  perm: (a, c) => ({ tool: "bash", subject: String(a.command || (detectRunner(path.resolve(c.cwd || ".", a.path || ".")) || {}).command || "npm test") }),
  paths: (a, c) => (a.path ? [path.resolve(c.cwd || ".", a.path)] : []),
  async run(a, c) {
    const dir = path.resolve(c.cwd || ".", a.path || ".")
    const found = a.command ? { command: String(a.command), kind: "" } : detectRunner(dir)
    if (!found) throw new Error("No test setup found here (package.json test script, pytest, go.mod or Cargo.toml). Give the test command with `command`.")
    const timeout = Math.min(1800, Math.max(10, Number(a.timeout) || 300)) * 1000
    const started = Date.now()
    const r = await runCommand(found.command, dir, timeout, c.signal)
    const secs = ((Date.now() - started) / 1000).toFixed(1)
    const s = summarize(r.out, r.code)
    const counts = [s.passed != null && `${s.passed} passed`, s.failed != null && `${s.failed} failed`, s.skipped && `${s.skipped} skipped`].filter(Boolean).join(", ")
    const head = r.timedOut
      ? `Result: STOPPED after ${Math.round(timeout / 1000)} s (timeout). Command: ${found.command}`
      : `Result: ${s.ok ? "PASSED" : "FAILED"} (exit ${r.code}, ${secs} s)${counts ? " - " + counts : ""}${s.runner ? ` [${s.runner}]` : ""}. Command: ${found.command}`
    const fl = s.fails.map((f, i) => `${i + 1}. ${f.name}${f.where ? ` - ${f.where}` : ""}${f.msg ? `\n   ${f.msg}` : ""}`)
    const tail = stripAnsi(r.out).trimEnd().split(/\r?\n/).slice(-(s.ok ? 15 : 60)).join("\n")
    return [head, ...(fl.length ? ["", "Failures:", ...fl] : []), "", "End of output:", tail || "(no output)"].join("\n")
  },
}

module.exports = { http_request, run_tests, _internal: { summarize, detectRunner, isLocalHost } }
