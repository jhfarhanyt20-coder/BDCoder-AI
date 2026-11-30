// The code panel colours .bat/.cmd and ini-style files (they showed as plain
// white text), maps their extensions, and hides "No file open" over a file.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

// A tiny stand-in for the editor core: enough for the simple-mode addon.
class Stream {
  constructor(s) { this.string = s; this.pos = 0; this.start = 0 }
  sol() { return this.pos === 0 }
  eol() { return this.pos >= this.string.length }
  next() { return this.pos < this.string.length ? this.string[this.pos++] : undefined }
  backUp(n) { this.pos -= n }
  current() { return this.string.slice(this.start, this.pos) }
  indentation() { return (this.string.match(/^\s*/) || [""])[0].length }
  match(re, consume = true) {
    if (typeof re === "string") { if (this.string.startsWith(re, this.pos)) { if (consume) this.pos += re.length; return true } return null }
    const m = this.string.slice(this.pos).match(re)
    if (!m || m.index > 0) return null
    if (consume !== false) this.pos += m[0].length
    return m
  }
}
const modes = {}
const CM = {
  Pass: {},
  defineMode(name, f) { modes[name] = f },
  getMode(_c, spec) { return modes[typeof spec === "string" ? spec : spec.name]({}, spec) },
  copyState(_m, s) { return JSON.parse(JSON.stringify(s)) },
  startState(m) { return m.startState ? m.startState() : true },
}
const win = { CodeMirror: CM }
const ctx = vm.createContext({ window: win, CodeMirror: CM })
const R = path.join(__dirname, "..", "renderer")
vm.runInContext(fs.readFileSync(path.join(R, "vendor/codemirror/addon-simple.js"), "utf8"), ctx)
vm.runInContext(fs.readFileSync(path.join(R, "code-modes.js"), "utf8"), ctx)

function tokens(mode, line) {
  const m = modes[mode]({}, {})
  const st = m.startState()
  const s = new Stream(line)
  const out = []
  while (!s.eol()) {
    s.start = s.pos
    const t = m.token(s, st)
    if (s.pos === s.start) s.pos++
    if (t) out.push([s.current().trim(), t])
  }
  return out
}
const has = (list, text, type) => list.some(([t, k]) => t === text && String(k).split(" ").includes(type))

let t = tokens("batch", "REM -- Pick the interpreter")
assert.ok(has(t, "REM -- Pick the interpreter", "comment"))
t = tokens("batch", 'set "VPY=%~dp0.venv\Scripts\python.exe"')
assert.ok(has(t, "set", "keyword"))
assert.ok(t.some(([, k]) => k === "string"), "quoted text is a string")
t = tokens("batch", 'if not exist "%VPY%" (')
assert.ok(has(t, "if", "keyword") && has(t, "not", "keyword") && has(t, "exist", "keyword"))
t = tokens("batch", "    echo   Run setup.bat once")
assert.ok(has(t, "echo", "builtin"))
t = tokens("batch", ":main")
assert.ok(has(t, ":main", "def"))
t = tokens("batch", "exit /b 1")
assert.ok(has(t, "exit", "keyword") && has(t, "/b", "attribute") && has(t, "1", "number"))
t = tokens("batch", "echo %~dp0 and %%i")
assert.ok(has(t, "%~dp0", "variable-2") && has(t, "%%i", "variable-2"))

t = tokens("ini", "[server]")
assert.ok(has(t, "[server]", "header"))
t = tokens("ini", "port = 8080")
assert.ok(has(t, "port", "property") && has(t, "8080", "number"))
t = tokens("ini", "; a note")
assert.ok(has(t, "; a note", "comment"))

const panel = fs.readFileSync(path.join(R, "code-panel.js"), "utf8")
assert.ok(panel.includes('bat: "batch", cmd: "batch"'))
assert.ok(panel.includes('ini: "ini"'))
const openFn = panel.slice(panel.indexOf("async function open("), panel.indexOf("status(note || \"\")"))
assert.ok(openFn.includes('$("code-empty").hidden = true'), "opening a file hides the empty note")
const html = fs.readFileSync(path.join(R, "index.html"), "utf8")
assert.ok(html.indexOf('src="code-modes.js"') > html.indexOf('addon-simple.js'), "modes load after the simple-mode addon")
console.log("PASS code panel: .bat/.cmd and ini files are coloured, empty note hidden over an open file")
