"use strict"
// BDCoder for VS Code (ide/vscode): everything that runs without VS Code itself.
// Rendering helpers and the event reducer, the settings map both ways (and the
// generated Settings pages), engine discovery and start-up, the Tether agent
// channel against a real engine with a mock model (chat turn, permission card,
// queue, model and mode switch, settings round trip), `bdcoder ide host`, and the
// extension's panel / sync / activation with a fake `vscode` module.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const http = require("http")
const Module = require("module")
const { EventEmitter } = require("events")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-vsc-"))
process.env.BDCODER_HOME = home
process.env.BDCODER_TETHER = ""
const root = path.join(__dirname, "..")
const ext = path.join(root, "ide", "vscode")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")
const R = require("../ide/vscode/lib/render")
const map = require("../ide/vscode/lib/settings-map")
const coreSettings = require("../core/bridge/settings")
const { findEngine, startEngine } = require("../ide/vscode/lib/engine")
const { BDCoderClient } = require("../ide/vscode/lib/client")
const { findBridges } = require("../ide/vscode/lib/locks")
const { connectClient } = require("../ide/vscode/lib/peer")

let passed = 0
const ok = (name) => { passed++; console.log(`PASS ${name}`) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 5000, what = "condition") {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(15) }
  throw new Error("timed out waiting for " + what)
}

// ---------- mock model (OpenAI chat format) ----------
const sse = (o) => `data: ${JSON.stringify(o)}\n\n`
const chat = {
  text: (t) => [sse({ choices: [{ delta: { content: t } }] })],
  tool: (id, name, args) => [sse({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] })],
  end: (reason = "stop") => [sse({ choices: [{ delta: {}, finish_reason: reason }] }), sse({ usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] }), "data: [DONE]\n\n"],
}
function mockModel(handler) {
  let n = 0
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
      requests.push(body)
      const r = await handler({ body, n: n++ })
      res.writeHead(200, { "content-type": "text/event-stream" })
      for (const c of r) res.write(c)
      res.end()
    })
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ requests, port: server.address().port, close: () => server.close() })))
}

// ---------- fake vscode ----------
function fakeVscode({ folders = [], settings = {} } = {}) {
  const values = { ...settings }
  const changes = new EventEmitter()
  const posted = []
  const commands = new Map()
  const executed = []
  const shown = []
  const cfg = (section = "") => ({
    get: (k, d) => { const key = section ? section + "." + k : k; return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : (map.BY_KEY.get(key) ? map.BY_KEY.get(key).default : d) },
    update: async (k, v) => {
      const key = section ? section + "." + k : k
      values[key] = v
      changes.emit("change", { affectsConfiguration: (s) => key === s || key.startsWith(s + ".") })
    },
  })
  class Disposable { constructor(fn) { this.dispose = fn || (() => {}) } }
  const Uri = {
    file: (p) => ({ scheme: "file", fsPath: p, path: p, toString: () => "file://" + p }),
    joinPath: (u, ...parts) => ({ scheme: "file", fsPath: path.join(u.fsPath, ...parts), path: path.join(u.fsPath, ...parts) }),
    parse: (s) => ({ scheme: String(s).split(":")[0], toString: () => s }),
    from: (o) => ({ ...o, toString: () => `${o.scheme}:${o.path}` }),
  }
  const vscode = {
    version: "1.148.0-test",
    Uri, Disposable,
    EventEmitter: class { constructor() { this.event = () => new Disposable() } fire() {} },
    ConfigurationTarget: { Global: 1 },
    StatusBarAlignment: { Right: 2 },
    QuickPickItemKind: { Separator: -1 },
    TextEditorRevealType: { InCenter: 2 },
    Position: class { constructor(l, c) { this.line = l; this.character = c } },
    Range: class { constructor(a, b) { this.start = a; this.end = b } },
    Selection: class { constructor(a, b) { this.start = a; this.end = b; this.active = b } },
    workspace: {
      workspaceFolders: folders.map((f) => ({ uri: Uri.file(f) })),
      getConfiguration: cfg,
      onDidChangeConfiguration: (fn) => { changes.on("change", fn); return new Disposable() },
      onDidChangeWorkspaceFolders: () => new Disposable(),
      registerTextDocumentContentProvider: () => new Disposable(),
      asRelativePath: (u) => path.relative(folders[0] || "", typeof u === "string" ? u : u.fsPath).replace(/\\/g, "/"),
      findFiles: async () => [Uri.file(path.join(folders[0] || "", "src", "a.js"))],
      fs: { readFile: async (u) => fs.readFileSync(u.fsPath) },
      openTextDocument: async () => ({}),
    },
    window: {
      activeTextEditor: null,
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      createTextEditorDecorationType: () => ({ dispose() {} }),
      registerWebviewViewProvider: (id, provider) => { vscode._views[id] = provider; return new Disposable() },
      showInformationMessage: async (m) => { shown.push(m) },
      showWarningMessage: async (m) => { shown.push(m) },
      showErrorMessage: async (m) => { shown.push(m) },
      setStatusBarMessage: () => new Disposable(),
      showQuickPick: async (items) => vscode._pick(items),
      showInputBox: async () => vscode._input,
      showOpenDialog: async () => vscode._open || [],
      onDidChangeTextEditorSelection: () => new Disposable(),
      onDidChangeActiveTextEditor: () => new Disposable(),
      showTextDocument: async () => ({}),
      tabGroups: { all: [] },
    },
    languages: { onDidChangeDiagnostics: () => new Disposable(), getDiagnostics: () => [] },
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return new Disposable() }, executeCommand: async (...a) => { executed.push(a) } },
    env: { openExternal: async () => true, clipboard: { writeText: async () => {} } },
    _views: {}, _pick: (items) => items.find((i) => i.key || i.mode) || items[0], _input: undefined,
    _values: values, _posted: posted, _commands: commands, _executed: executed, _shown: shown,
  }
  return vscode
}
function fakeWebview(vscode) {
  const posted = []
  let onMsg = null
  return {
    posted,
    send: (m) => onMsg(m),
    view: {
      webview: {
        options: null, html: "", cspSource: "vscode-resource:", asWebviewUri: (u) => "vscode-resource:" + u.fsPath.replace(/\\/g, "/"),
        postMessage: (m) => { posted.push(m); return Promise.resolve(true) },
        onDidReceiveMessage: (fn) => { onMsg = fn; return new vscode.Disposable() },
      },
      onDidDispose: () => new vscode.Disposable(),
      show: () => {},
    },
  }
}

async function main() {
  // ---------- rendering helpers ----------
  {
    const html = R.markdown("# Title\nSome **bold** and `code <b>` and <script>alert(1)</script>\n\n```js\nconst a = '<x>'\n```\n- one\n- two\n\n[site](https://example.com) [bad](javascript:alert(1))")
    assert.ok(!html.includes("<script>"), "raw HTML never passes through")
    assert.ok(html.includes("&lt;script&gt;"))
    assert.ok(html.includes("<strong>bold</strong>") && html.includes("<code>code &lt;b&gt;</code>"))
    assert.ok(html.includes('data-lang="js"') && html.includes("const a = &#39;&lt;x&gt;&#39;"), "fenced code is escaped and keeps its language")
    assert.ok(html.includes("<ul><li>one</li><li>two</li></ul>"))
    assert.ok(html.includes('data-href="https://example.com"') && !html.includes("javascript:"), "only http(s) links become links")
    // same plain tool labels as the CLI / app
    const screen = read("cli/screen.js")
    const cliLabels = Function("return " + /const TOOL_LABELS = (\{[\s\S]*?\n\})/.exec(screen)[1])()
    for (const [k, v] of Object.entries(cliLabels)) assert.strictEqual(R.toolLabel(k), v, `label for ${k}`)
    assert.strictEqual(R.toolLabel("lsp", { operation: "references" }), "Find references")
    // step rows in the chat use the desktop app's own words (renderer/app/activity.js)
    const act = read("renderer/app/activity.js")
    const appRows = Function("return " + /const TOOL_ROW_LABEL = (\{[\s\S]*?\n\})/.exec(act)[1])()
    for (const [k, v] of Object.entries(appRows)) assert.strictEqual(R.rowLabel(k), v, `app row label for ${k}`)
    assert.strictEqual(R.rowSubtitle("read", { path: "C:/p/src/a.js", limit: 5 }, "C:/p", 1234), "src/a.js · first 5 lines · 1.2s", "Read · first 5 lines, like the app")
    assert.strictEqual(R.rowSubtitle("read", { path: "a.js", offset: 40, limit: 41 }), "a.js · lines 40–80")
    assert.strictEqual(R.rowSubtitle("bash", { command: "npm test" }, "", 80), "npm test · 80ms")
    const shown = { kind: "tool", name: "show_visual", status: "done", args: { title: "Box", code: "<b>x</b>" } }
    assert.deepStrictEqual(R.timelineBlocks([{ kind: "tool", name: "read", status: "done" }, shown, { kind: "tool", name: "read", status: "done" }, { kind: "assistant", text: "a" }], false).map((b) => b.kind), ["group", "visual", "single"], "a live preview sits after its steps")
    assert.deepStrictEqual(R.timelineBlocks([{ ...shown, status: "error" }], false).map((b) => b.kind), ["group"], "a refused preview is only a step")
    const blocks = R.timelineBlocks([{ kind: "user" }, { kind: "thinking", live: true }, { kind: "tool", name: "read", status: "done" }, { kind: "tool", name: "bash", status: "running" }], true)
    assert.deepStrictEqual(blocks.map((b) => b.kind), ["single", "group"])
    assert.deepStrictEqual([blocks[1].steps, blocks[1].labels, blocks[1].running], [2, ["Read", "Shell"], true], "\"2 steps · Read · Shell\", running")
    assert.strictEqual(R.toolLabel("browser_click"), "Browser · click")
    assert.strictEqual(R.toolSubject("bash", { command: "npm   test" }), "npm test")
    const site = R.permissionView({ tool: "browser", subject: "click example.com", permissionId: "p1" })
    assert.deepStrictEqual(site.buttons.map((b) => b.label), ["Allow", "Allow this site", "Reject"])
    const crit = R.permissionView({ tool: "computer_click", subject: "x", critical: true })
    assert.deepStrictEqual(crit.buttons.map((b) => b.id), ["once", "deny"], "a critical prompt has no 'always'")
    const sh = R.permissionView({ tool: "bash", subject: "npm test", remembers: ["npm test"] })
    assert.strictEqual(sh.title, "BDCoder wants to run a command")
    assert.strictEqual(sh.buttons[1].label, "Always allow npm test")
    const plan = R.formView({ id: "f1", title: "Plan", fields: [{ key: "q0", title: "Plan", options: [{ label: "Approve & run" }, { label: "Keep planning" }], quick: true, detail: "1. do it" }] })
    assert.strictEqual(plan.kind, "plan")
    assert.strictEqual(R.formView({ id: "f2", fields: [{ key: "q0", options: [{ label: "New session" }, { label: "Do it here" }], quick: true }] }).kind, "offer")
    assert.strictEqual(R.formView({ id: "f3", fields: [{ key: "q0", options: [{ label: "A" }] }] }).fields[0].custom, true)
    assert.strictEqual(R.modeLabel("auto", false), "Auto")
    assert.strictEqual(R.modeLabel("full", true), "Plan mode")
    assert.deepStrictEqual(R.mentions("look at @src/a.js:3-9 and @selection"), ["src/a.js:3-9", "selection"])
    // reducer: a streamed turn with a tool, a permission, a question, todos
    const st = R.emptyState({ id: "s1" })
    for (const ev of [
      { type: "run.start" }, { type: "step.start" }, { type: "text.delta", delta: "Hel" }, { type: "text.delta", delta: "lo" },
      { type: "tool.start", id: "t1", name: "write", args: { path: "a.txt" } },
      { type: "permission.ask", permissionId: "p1", tool: "write", subject: "a.txt" },
      { type: "permission.replied", permissionId: "p1", decision: "once" },
      { type: "tool.end", id: "t1", name: "write", output: "Wrote a.txt", isError: false, autoApproved: true },
      { type: "todo.update", todos: [{ content: "Write file", status: "completed" }, { content: "Test", status: "in_progress" }] },
      { type: "question.ask", form: { id: "f1", title: "Pick", fields: [{ key: "q0", options: [{ label: "A" }] }] } },
      { type: "step.start" }, { type: "text.delta", delta: "Done." }, { type: "text.reset" }, { type: "text.delta", delta: "Done!" },
      { type: "prompt.queued", pendingID: "q1", text: "next" }, { type: "prompts.attached", ids: ["q1"] },
      { type: "done", reason: "stop" },
    ]) R.applyEvent(st, ev)
    assert.deepStrictEqual(st.items.map((i) => i.kind), ["assistant", "tool", "assistant", "user"])
    assert.strictEqual(st.items[0].text, "Hello")
    assert.strictEqual(st.items[1].status, "done")
    assert.strictEqual(st.items[1].autoApproved, true)
    assert.strictEqual(st.items[2].text, "Done!", "text.reset drops a retried step's text")
    assert.strictEqual(st.permissions.length, 0)
    assert.strictEqual(st.forms.length, 1)
    assert.deepStrictEqual(st.todos.map((t) => t.mark), ["✓", "▸"])
    assert.strictEqual(st.busy, false)
    assert.strictEqual(st.queued.length, 0)
    // thinking: live box while the model thinks, then "Thought for Ns"
    const th = R.emptyState({ id: "s2" })
    R.applyEvent(th, { type: "run.start" })
    // news of a split-off chat: one line, the latest, at the bottom
    const sn = R.emptyState({})
    for (const ev of [{ type: "side.created", childId: "c", title: "Build" }, { type: "side.working", childId: "c", title: "Build" }, { type: "side.finished", childId: "c", title: "Build", status: "ok", summary: "Done" }]) R.applyEvent(sn, ev)
    assert.deepEqual(sn.items.map((i) => i.text), ["New chat started: Build", "New session finished: Build - Done"])
    R.applyEvent(th, { type: "reasoning.delta", delta: "line 1\n", time: 1000 })
    assert.strictEqual(th.items[0].live, true)
    assert.strictEqual(R.thoughtLabel(th.items[0]), "Thinking")
    R.applyEvent(th, { type: "reasoning.delta", delta: "line 2", time: 5000 })
    R.applyEvent(th, { type: "tool.start", id: "t", name: "bash", args: { command: "ls" }, time: 11000 })
    assert.strictEqual(th.items[0].live, false)
    assert.strictEqual(R.thoughtLabel(th.items[0]), "Thought for 10s")
    R.applyEvent(th, { type: "reasoning.delta", delta: "again", time: 12000 })
    assert.strictEqual(th.items.filter((i) => i.kind === "thinking").length, 2, "a new thought after a tool gets its own box")
    R.applyEvent(th, { type: "done", reason: "stop", time: 15000 })
    assert.ok(th.items.every((i) => i.kind !== "thinking" || !i.live), "done ends a live thought")
    // every way a thought can end folds it to one line; only a click opens it
    const ends = { text: { type: "text.delta", delta: "Hi" }, draft: { type: "tool.draft", id: "d", name: "write", lines: 1 }, tool: { type: "tool.start", id: "x", name: "read", args: {} }, done: { type: "done", reason: "stop" }, stop: { type: "done", reason: "interrupted" }, error: { type: "error", message: "boom" }, step: { type: "step.start" }, permission: { type: "permission.ask", permissionId: "p", tool: "bash", subject: "ls" }, question: { type: "question.ask", form: { id: "f", fields: [] } } }
    for (const [why, ev] of Object.entries(ends)) {
      const z = R.emptyState({ id: "z" })
      R.applyEvent(z, { type: "reasoning.delta", delta: "a", time: 1000 })
      assert.strictEqual(R.thoughtOpen(z.items[0]), false, "a live thought is one line")
      z.items[0].open = true
      assert.strictEqual(R.thoughtOpen(z.items[0]), true, "a click shows all of it while it runs")
      R.applyEvent(z, { ...ev, time: 4000 })
      const t = z.items.find((i) => i.kind === "thinking")
      assert.strictEqual(t.live, false, why + " ends the thought")
      assert.strictEqual(R.thoughtOpen(t), false, why + ": folded to one line")
      assert.strictEqual(R.thoughtLabel(t), "Thought for 3s", why)
      t.open = true
      assert.strictEqual(R.thoughtOpen(t), true, "a click opens it")
    }
    const two = R.emptyState({ id: "t" })
    for (const ev of [{ type: "reasoning.delta", delta: "a", time: 1000 }, { type: "text.delta", delta: "x", time: 3000 }, { type: "reasoning.delta", delta: "b", time: 4000 }, { type: "tool.start", id: "y", name: "bash", args: {}, time: 9000 }]) R.applyEvent(two, ev)
    assert.deepStrictEqual(two.items.filter((i) => i.kind === "thinking").map((i) => [R.thoughtLabel(i), R.thoughtOpen(i)]), [["Thought for 2s", false], ["Thought for 5s", false]], "several thoughts in one turn, each folded")
    const back = R.stateFromSession({ id: "h", items: [{ kind: "thinking", text: "saved", live: true, open: true }] })
    assert.deepStrictEqual([back.items[0].live, R.thoughtOpen(back.items[0])], [false, false], "history shows thoughts folded")
    ok("render: safe markdown, the app's tool labels, permission / plan / offer cards, streaming reducer")
  }

  // ---------- settings map ----------
  {
    const pkg = JSON.parse(fs.readFileSync(path.join(ext, "package.json"), "utf8"))
    assert.deepStrictEqual(pkg.contributes.configuration, map.contribution(), "package.json Settings pages are generated from lib/settings-map.js (run node scripts/build-vsix.cjs --sync-only)")
    const titles = pkg.contributes.configuration.map((g) => g.title)
    for (const t of ["General", "Models", "Permissions", "web search", "Subagents", "MCP", "Keyboard", "Voice", "Appearance"]) assert.ok(titles.some((x) => x.includes(t)), "Settings page " + t)
    // every BDCoder setting has exactly one VS Code key, with matching type and choices
    const ids = coreSettings.SETTINGS.map((s) => s.id).sort()
    assert.deepStrictEqual(map.sharedEntries().map((e) => e.id).sort(), ids)
    for (const def of coreSettings.SETTINGS) {
      const e = map.BY_ID.get(def.id)
      if (def.type === "boolean") assert.strictEqual(e.type, "boolean", def.id)
      if (def.type === "integer") { assert.strictEqual(e.type, "integer", def.id); assert.strictEqual(e.minimum, def.min, def.id) }
      if (def.type === "enum") assert.deepStrictEqual(e.enum.filter((v) => v !== e.nullValue), def.values, def.id)
    }
    // no secrets in VS Code settings
    for (const e of map.ENTRIES) assert.ok(!/apikey|api_key|.key$|secret|password|.token$|accesstoken/i.test(e.key), "no secret-looking setting: " + e.key)
    // null <-> VS Code
    const think = map.BY_KEY.get("bdcoder.models.thinking")
    assert.strictEqual(map.toVscode(think, null), "default")
    assert.strictEqual(map.toBDCoder(think, "default"), null)
    assert.strictEqual(map.toBDCoder(think, "high"), "high")
    const model = map.BY_KEY.get("bdcoder.models.defaultModel")
    assert.strictEqual(map.toVscode(model, null), "")
    assert.strictEqual(map.toBDCoder(model, ""), null)
    // updates and writes do not ping-pong
    const vs = { "bdcoder.models.compaction.auto": true, "bdcoder.keyboard.vimKeys": false }
    const snap = { "compaction.auto": false, "composer.vim": false }
    const up = map.updatesFromBDCoder(snap, (k) => vs[k])
    assert.deepStrictEqual(up, [{ key: "bdcoder.models.compaction.auto", value: false }])
    vs["bdcoder.models.compaction.auto"] = false
    assert.deepStrictEqual(map.writesToBDCoder(() => true, (k) => vs[k], snap).filter((w) => w.key in vs), [], "values equal to BDCoder's are not written back")
    vs["bdcoder.keyboard.vimKeys"] = true
    assert.deepStrictEqual(map.writesToBDCoder((k) => k === "bdcoder.keyboard.vimKeys", (k) => vs[k], snap), [{ id: "composer.vim", key: "bdcoder.keyboard.vimKeys", value: true }])
    ok("settings map: generated Settings pages, every BDCoder setting mapped with its type, null values, no ping-pong, no secrets")
  }

  // ---------- core settings stores ----------
  {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-vsc-set-"))
    fs.writeFileSync(path.join(h, "config.json"), JSON.stringify({ compaction: { auto: true }, mine: 1 }))
    fs.writeFileSync(path.join(h, "cli.json"), JSON.stringify({ access: "full", theme: "obsidian" }))
    const fakeEngine = { subagentsEnabled: true, crewMaxParallel: 4, subagents: {} }
    let s = coreSettings.readSettings({ home: h, engine: fakeEngine })
    assert.strictEqual(s["compaction.auto"], true)
    assert.strictEqual(s["model.default"], null)
    assert.strictEqual(s["websearch.backend"], "duckduckgo")
    coreSettings.writeSetting({ home: h }, "compaction.auto", false)
    coreSettings.writeSetting({ home: h }, "compaction.keep.tokens", 9000)
    coreSettings.writeSetting({ home: h }, "toolIndex.threshold", 12)
    coreSettings.writeSetting({ home: h }, "model.default", "mock/m")
    coreSettings.writeSetting({ home: h }, "model.thinking", "high")
    coreSettings.writeSetting({ home: h }, "composer.vim", true)
    coreSettings.writeSetting({ home: h }, "voice.language", "bn")
    coreSettings.writeSetting({ home: h }, "websearch.backend", "brave")
    coreSettings.writeSetting({ home: h, engine: fakeEngine }, "crew.maxParallel", 6)
    const cfg = JSON.parse(fs.readFileSync(path.join(h, "config.json"), "utf8"))
    assert.strictEqual(cfg.compaction.auto, false)
    assert.strictEqual(cfg.compaction.keep.tokens, 9000)
    assert.strictEqual(cfg.toolIndex.threshold, 12)
    assert.strictEqual(cfg.mine, 1, "unknown config fields are kept")
    assert.strictEqual(cfg.configVersion, require("../core/config").CONFIG_VERSION, "written through core/config.js (migrated)")
    const cli = JSON.parse(fs.readFileSync(path.join(h, "cli.json"), "utf8"))
    assert.deepStrictEqual([cli.model, cli.thinking, cli.access, cli.theme], ["mock/m", "high", "full", "obsidian"], "other CLI settings are kept")
    assert.strictEqual(require("../cli/settings").loadSettings(h).thinking, "high", "the CLI reads what VS Code wrote")
    assert.strictEqual(require("../core/keybindings").loadComposer(h).vim, true)
    assert.strictEqual(require("../core/voice").voiceConfig(h).language, "bn")
    assert.strictEqual(fakeEngine.crewMaxParallel, 6)
    s = coreSettings.readSettings({ home: h, engine: fakeEngine })
    assert.strictEqual(s["websearch.backend"], "brave")
    coreSettings.writeSetting({ home: h }, "model.default", null)
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h, "cli.json"), "utf8")).model, undefined, "an empty value clears it")
    assert.throws(() => coreSettings.writeSetting({ home: h }, "toolIndex.threshold", 0), /whole number/)
    assert.throws(() => coreSettings.writeSetting({ home: h }, "voice.language", "fr"), /one of/)
    assert.throws(() => coreSettings.writeSetting({ home: h }, "auth.apiKey", "x"), /Unknown BDCoder setting/)
    assert.throws(() => coreSettings.writeSetting({ home: h }, "crew.enabled", false), /running BDCoder engine/)
    ok("BDCoder settings: read and written through config.js / cli.json / composer.json / websearch.json helpers, bad values refused")
  }

  // ---------- engine discovery ----------
  {
    // these cases search a Windows machine: use Windows path rules on any OS
    const W = path.win32
    const files = new Set()
    const exists = (f) => files.has(W.resolve(f))
    const add = (f) => files.add(W.resolve(f))
    assert.strictEqual(findEngine({ setting: "", env: { PATH: "" }, exists, platform: "win32", home: "C:\\Users\\u" }), null)
    add("C:\\tools\\bdc\\cli\\vibe.js")
    let spec = findEngine({ setting: "C:\\tools\\bdc", env: { PATH: "" }, exists, platform: "win32", nodePath: "C:\\code\\Code.exe" })
    assert.strictEqual(spec.command, "C:\\code\\Code.exe")
    assert.deepStrictEqual(spec.args, [W.resolve("C:\\tools\\bdc\\cli\\vibe.js"), "ide", "host"])
    assert.strictEqual(spec.env.ELECTRON_RUN_AS_NODE, "1", "a .js engine runs on VS Code's own runtime in node mode")
    add("C:\\bin\\vibe.cmd")
    spec = findEngine({ setting: "", env: { PATH: "C:\\bin" }, exists, platform: "win32" })
    assert.strictEqual(spec.command, W.join("C:\\bin", "vibe.cmd"))
    assert.strictEqual(spec.shell, true)
    assert.strictEqual(spec.source, "path")
    add("C:\\Users\\u\\AppData\\Local\\Programs\\vibe-core\\BDCoder AI.exe")
    add("C:\\Users\\u\\AppData\\Local\\Programs\\vibe-core\\resources\\app.asar")
    spec = findEngine({ setting: "", env: { PATH: "", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, exists, platform: "win32" })
    assert.strictEqual(spec.source, "app")
    // An install from before the rename (vibe-core) only has cli/vibe.js.
    assert.ok(spec.command.endsWith("BDCoder AI.exe") && spec.args[0].endsWith(W.join("app.asar", "cli", "vibe.js")))
    assert.strictEqual(spec.env.ELECTRON_RUN_AS_NODE, "1", "the installed app's own runtime runs the CLI")
    // startEngine reads the first JSON line; stdout noise before it is ignored
    const child = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = { end() {} }; child.kill = () => {}
    let spawned = null
    const pr = startEngine({ command: "x", args: ["ide", "host"], env: {} }, { cwd: "C:\\p", spawnFn: (c, a, o) => { spawned = { c, a, o }; return child } })
    child.stdout.emit("data", Buffer.from("warming up\n{\"port\":5,"))
    child.stdout.emit("data", Buffer.from("\"token\":\"t\",\"pid\":9}\n"))
    const got = await pr
    assert.deepStrictEqual([got.port, got.token, got.pid], [5, "t", 9])
    assert.deepStrictEqual(spawned.a, ["ide", "host", "--dir", "C:\\p"])
    await assert.rejects(startEngine(null), /not found/)
    ok("engine discovery: setting (folder / vibe.js / command), PATH, the installed app; start-up waits for the port line")
  }

  // ---------- agent channel against a real engine ----------
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-vsc-proj-"))
  let release = null
  const model = await mockModel(async ({ body, n }) => {
    const last = body.messages[body.messages.length - 1]
    const lastText = JSON.stringify(last.content || "")
    if (n === 0) return [...chat.tool("c1", "write", { path: "hello.txt", content: "hi\n" }), ...chat.end("tool_calls")]
    if (lastText.includes("slow one")) { await new Promise((r) => { release = r }); return [...chat.text("slow done"), ...chat.end()] }
    if (lastText.includes("queued one")) return [...chat.text("queued done"), ...chat.end()]
    return [...chat.text("Done."), ...chat.end()]
  })
  const { createVibe } = require("../sdk")
  const vibe = createVibe({ home, permission: "ask" })
  const engine = vibe.engine
  await vibe.profiles.upsert({ id: "mock", format: "openai-chat", baseURL: `http://127.0.0.1:${model.port}/v1`, model: "m", models: [{ id: "m" }, { id: "m2" }], noAuth: true, contextLimit: 128000 })
  const est = await engine.startTether({ workspaces: [proj] })
  const lock = JSON.parse(fs.readFileSync(path.join(home, "ide", `${est.port}.json`), "utf8"))
  assert.strictEqual(lock.agent, true, "the lock file says the agent channel is there")
  const client = new BDCoderClient({
    connectClient, findBridges, findEngine: () => null, startEngine,
    folders: () => [proj], home: () => home,
    hello: () => ({ editor: "vscode", name: "VS Code", version: "test", workspaceFolders: [proj] }),
  })
  const events = []
  client.on("event", (ev) => events.push(ev))
  const settingsPushed = []
  client.on("settings", (s) => settingsPushed.push(s))
  const st = await client.connect()
  assert.ok(st.connected && st.agent && st.mode === "attached", "attached to the running BDCoder")
  {
    const info = await client.call("info", { directory: proj })
    const mock = info.models.providers.find((p) => p.provider === "mock")
    assert.deepStrictEqual(mock.models.map((m) => m.key), ["mock/m", "mock/m2"])
    assert.ok(info.styles.some((s) => s.id === "concise"))
    assert.deepStrictEqual(info.access, ["ask", "auto", "full"])
    assert.ok(Object.prototype.hasOwnProperty.call(info.settings, "compaction.auto"))
    assert.ok(info.settingsList.every((s) => s.store === undefined), "store internals are not sent")
    const s = await client.call("create", { dir: proj, profile: "mock", title: "VS Code chat" })
    assert.strictEqual(s.title, "VS Code chat")
    assert.strictEqual(s.access, "ask")
    await client.call("prompt", { sessionId: s.id, text: "make hello.txt" })
    const ask = await until(() => events.find((e) => e.type === "permission.ask"), 8000, "permission card")
    assert.strictEqual(ask.tool, "write")
    assert.strictEqual(ask.sessionId, s.id)
    const opened = await client.call("open", { sessionId: s.id })
    assert.strictEqual(opened.permissions.length, 1, "a reopened panel sees the waiting card")
    assert.strictEqual(opened.busy, true)
    await client.call("permission", { permissionId: ask.permissionId, decision: "once" })
    await until(() => events.find((e) => e.type === "done"), 8000, "done")
    assert.strictEqual(fs.readFileSync(path.join(proj, "hello.txt"), "utf8"), "hi\n", "the allowed write ran")
    const state = R.emptyState(s)
    for (const ev of events) R.applyEvent(state, ev)
    assert.deepStrictEqual(state.items.filter((i) => i.kind !== "notice").map((i) => i.kind), ["tool", "assistant"])
    assert.strictEqual(state.items.find((i) => i.kind === "assistant").text, "Done.")
    const again = await client.call("open", { sessionId: s.id })
    assert.deepStrictEqual(again.items.map((i) => i.kind), ["user", "tool", "assistant"], "saved transcript")
    assert.strictEqual(again.items[1].name, "write")
    assert.strictEqual(again.items[1].status, "done")
    // message ids, pictures, undo / redo, rewind, and chats as files
    {
      const settled = (id) => until(() => !engine.isBusy(id), 8000, "idle")
      const px = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      assert.strictEqual(again.items[0].id, "msg-0")
      let ch = await client.call("changes", { sessionId: s.id })
      assert.ok(ch.turn && !ch.redo, "the write can be undone")
      await client.call("undo", { sessionId: s.id, kind: "turn" })
      assert.ok(!fs.existsSync(path.join(proj, "hello.txt")), "undo takes the new file away")
      ch = await client.call("changes", { sessionId: s.id })
      assert.strictEqual(ch.redo, true)
      const redone = await client.call("undo", { sessionId: s.id, kind: "redo" })
      assert.strictEqual(fs.readFileSync(path.join(proj, "hello.txt"), "utf8"), "hi\n", "redo brings it back")
      assert.strictEqual(redone.items.length, again.items.length)
      const t = await client.call("create", { dir: proj, profile: "mock", title: "Rewind me" })
      await client.call("prompt", { sessionId: t.id, text: "look", files: [{ mime: "image/png", data: px }] })
      await wait(50); await settled(t.id)
      await client.call("prompt", { sessionId: t.id, text: "second" })
      await wait(50); await settled(t.id)
      const users = (await client.call("open", { sessionId: t.id })).items.filter((i) => i.kind === "user")
      assert.deepStrictEqual(users.map((i) => i.text), ["look", "second"])
      assert.deepStrictEqual(users[0].images, [{ mime: "image/png", data: px }], "the picture comes with its message")
      const file = path.join(home, "chat.json")
      assert.strictEqual((await client.call("export", { sessionIds: [t.id], file })).count, 1)
      await assert.rejects(client.call("rewind", { sessionId: t.id, messageId: users[1].id, text: "other words" }), /chat has changed/)
      await assert.rejects(client.call("rewind", { sessionId: t.id, messageId: "msg-1", text: "second" }), /chat has changed/)
      const cut = await client.call("rewind", { sessionId: t.id, messageId: users[1].id, text: "second" })
      assert.deepStrictEqual(cut.items.filter((i) => i.kind === "user").map((i) => i.text), ["look"], "this message and all after it are gone")
      const got = (await client.call("import", { file, dir: proj, profile: "mock" })).sessions
      assert.strictEqual(got.length, 1)
      const back = await client.call("open", { sessionId: got[0].id })
      assert.strictEqual(back.items.filter((i) => i.kind === "user").length, 2, "the file has the whole chat")
      assert.strictEqual(back.items[0].images.length, 1)
      const { transcript } = require("../core/bridge/agent")
      const big = "x".repeat(5 * 1024 * 1024), pic = (t2) => ({ role: "user", parts: [{ type: "text", text: t2 }, { type: "image", mime: "image/png", data: big }] })
      const many = transcript({ messages: [pic("old"), pic("new")] })
      assert.deepStrictEqual(many.map((i) => [(i.images || []).length, i.imagesLeftOut || 0]), [[0, 1], [1, 0]], "only the newest pictures that fit are sent")
      for (const id of [t.id, got[0].id]) await client.call("delete", { sessionId: id })
    }
    ok("agent channel: message ids and pictures, undo / redo of files, rewind to a message, export and import")
    const rows = await client.call("sessions", { dir: proj })
    assert.ok(rows.some((r) => r.id === s.id && r.title === "VS Code chat"), "history list for the folder")
    if (process.platform === "win32") {
      const flipped = proj.replace(/^([A-Za-z]):/, (_m, d) => (d === d.toUpperCase() ? d.toLowerCase() : d.toUpperCase()) + ":")
      assert.ok((await client.call("sessions", { dir: flipped })).some((r) => r.id === s.id), "VS Code's c:\ and the app's C:\ are the same folder")
      const made = await client.call("create", { dir: flipped.replace(/^[A-Z]:/, (x) => x.toLowerCase()), profile: "mock" })
      assert.ok(/^[A-Z]:/.test(made.dir), "new chats are saved with the drive letter the app uses")
      await client.call("delete", { sessionId: made.id })
    }
    const vst = await client.call("voice.status", { sessionId: s.id })
    assert.strictEqual(typeof vst.available, "boolean")
    assert.ok(vst.message, "voice status explains what speech-to-text it would use, or that none is set up")
    await assert.rejects(client.call("voice.stop", {}), /Not recording/)
    ok("agent channel: info (models, styles, settings), new chat, a streamed turn with a permission card answered from VS Code, transcript, history")

    // queue: a message sent while the chat works waits and runs after
    events.length = 0
    await client.call("prompt", { sessionId: s.id, text: "slow one" })
    await until(() => release, 5000, "slow request")
    const q = await client.call("prompt", { sessionId: s.id, text: "queued one" })
    assert.strictEqual(q.queued, true)
    release()
    await until(() => events.filter((e) => e.type === "done").length === 2, 8000, "both runs")
    assert.ok(events.some((e) => e.type === "prompts.attached"), "the queued message became a real turn")
    assert.ok(model.requests.some((b) => JSON.stringify(b.messages).includes("queued one")))
    ok("agent channel: a message sent to a busy chat waits in the queue and runs when free")

    // model switch, modes, style
    const sw = await client.call("model", { sessionId: s.id, profile: "mock/m2" })
    assert.strictEqual(sw.profile, "mock/m2")
    assert.strictEqual(engine.getSession(s.id).profile, "mock/m2")
    await assert.rejects(client.call("model", { sessionId: s.id, profile: "nope/x" }), /Unknown model/)
    let mode = await client.call("mode", { sessionId: s.id, access: "auto" })
    assert.strictEqual(mode.access, "auto")
    mode = await client.call("mode", { sessionId: s.id, planMode: true, style: "concise" })
    assert.deepStrictEqual([mode.planMode, mode.style], [true, "concise"])
    assert.strictEqual(engine.getSession(s.id).planMode, true)
    mode = await client.call("mode", { sessionId: s.id, access: "full", planMode: false })
    assert.deepStrictEqual([mode.access, mode.planMode], ["full", false])
    const c2 = await client.call("create", { dir: proj, profile: "mock/m2", access: "ask", planMode: true })
    assert.strictEqual(c2.planMode, true)
    assert.strictEqual(c2.profile, "mock/m2")
    ok("agent channel: model switch (provider/model), Ask / Auto / Full Access / Plan mode, answer style")

    // settings round trip, and a change made elsewhere is pushed
    const r = await client.call("settings.set", { id: "compaction.auto", value: false })
    assert.strictEqual(r.value, false)
    assert.strictEqual(require("../core/config").compactionConfig(home).auto, false)
    await assert.rejects(client.call("settings.set", { id: "toolIndex.threshold", value: -1 }), /whole number/)
    fs.writeFileSync(path.join(home, "cli.json"), JSON.stringify({ thinking: "low" }))
    await until(() => settingsPushed.find((x) => x["model.thinking"] === "low"), 5000, "settings push")
    const ctl = await client.call("call", { action: "skills.list", args: { directory: proj } })
    assert.ok(Array.isArray(ctl), "the CLI's control API is reachable")
    ok("agent channel: settings round trip through BDCoder's stores; outside changes are pushed to the editor; control API")
  }
  // ---------- BDCoder Settings pages (same as the app) ----------
  {
    const { NAV, PAGE_IDS, buildPage } = require("../ide/vscode/lib/settings-pages")
    const { SettingsController } = require("../ide/vscode/lib/settings-view")
    // the app's left navigation: same groups, pages, icons and order
    const appHtml = read("renderer/index.html")
    const navSrc = appHtml.slice(appHtml.indexOf('<aside class="settings-nav">'), appHtml.indexOf('<div class="nav-bottom">'))
    const appNav = []
    for (const m of navSrc.matchAll(/<div class="nav-group">([^<]+)<\/div>|data-page="([^"]+)"><span class="ic">([^<]*)<\/span>\s*([^<]+)<\/button>/g)) {
      if (m[1]) appNav.push({ group: m[1].trim(), pages: [] })
      else appNav[appNav.length - 1].pages.push({ id: m[2], icon: m[3].replace(/&gt;/g, ">"), title: m[4].trim() })
    }
    assert.deepStrictEqual(NAV, appNav, "Settings navigation == the app's (groups, pages, icons, order)")
    // every page builds from the real engine's data; its title is the app's page name
    const pageTexts = []
    for (const id of PAGE_IDS) {
      const data = await client.call("page", { page: id, directory: proj })
      assert.strictEqual(data.page, id)
      const pg = buildPage(id, data, { styles: [{ id: "default", name: "Default" }] })
      assert.strictEqual(pg.title, NAV.flatMap((g) => g.pages).find((p) => p.id === id).title)
      assert.ok(pg.cards.length >= 1, id + " has content")
      pageTexts.push(pg.subtitle, ...pg.cards.map((c) => c.desc))
      assert.ok(!JSON.stringify(data).match(/"(apiKey|token|key)":"[^"]{6,}/), id + ": no secrets in page data")
    }
    for (const t of ["What the agent can do on the web. Everything here is built in and works right away, nothing to install.", "Let the agent do a task by itself at a set time. Each run opens a new chat in the project you pick. A run missed while BDCoder was closed runs once when it opens again.", "MCP servers connect the agent to more tools and data. Add a built-in server in one click, or your own.", "Workspaces you approved for project extensions, plugins and MCP servers. Revoke access at any time; the next prompt asks again."]) {
      assert.ok(pageTexts.includes(t) && appHtml.includes(t), "same text as the app: " + t.slice(0, 40))
    }
    const models = buildPage("model-settings", await client.call("page", { page: "model-settings", directory: proj }))
    const prov = models.cards[1].rows[0].items.find((i) => i.title === "mock")
    assert.strictEqual(prov.badge, "no key needed")
    assert.ok(models.cards[0].rows[0].options.some((o) => o.value === "mock/m2"), "default model picker lists provider/models")
    assert.strictEqual(buildPage("computer-use", { settings: {}, platform: "linux" }).cards[0].rows[0].kind, "note", "Computer Use is Windows only")
    // actions: a setting, memory, MCP, a web search key (saved, never read back)
    await client.call("pageAction", { action: "setting", args: { id: "composer.vim", value: true } })
    assert.strictEqual(require("../core/keybindings").loadComposer(home).vim, true)
    let mem = await client.call("pageAction", { action: "memoryAdd", args: { text: "prefers short answers" } })
    const memId = mem.entries.find((e) => e.text === "prefers short answers").id
    mem = await client.call("pageAction", { action: "memoryRemove", args: { id: memId } })
    assert.ok(!mem.entries.some((e) => e.id === memId))
    await client.call("pageAction", { action: "mcpAdd", args: { name: "demo", type: "local", command: "node demo.js", global: true } })
    let mcpPage = await client.call("page", { page: "mcp", directory: proj })
    assert.ok(mcpPage.servers.some((x) => x.name === "demo"))
    await client.call("pageAction", { action: "mcpRemove", args: { name: "demo", global: true } })
    mcpPage = await client.call("page", { page: "mcp", directory: proj })
    assert.ok(!mcpPage.servers.some((x) => x.name === "demo"))
    await client.call("pageAction", { action: "websearchKey", args: { backend: "brave", key: "BSA-test-key-123456" } })
    const web = await client.call("page", { page: "browser-use" })
    assert.strictEqual(web.websearch.backends.find((b) => b.id === "brave").hasKey, true)
    assert.ok(!JSON.stringify(web).includes("BSA-test-key"), "a saved key is never sent back")
    await assert.rejects(client.call("pageAction", { action: "rm -rf", args: {} }), /Unknown settings action/)
    await assert.rejects(client.call("page", { page: "../secrets" }), /Unknown settings page/)

    // the controller: BDCoder settings via the engine, VS Code's own via the VS Code API, keys in a password box
    const vs = fakeVscode({ folders: [proj] })
    const synced = []
    const ctl = new SettingsController({ vscode: vs, client, folders: () => [proj], ensure: async () => true, sync: { applyFromBDCoder: async (x) => { synced.push(x) } } })
    const posted = []
    const post = (type, data) => posted.push({ type, ...data })
    assert.strictEqual(await ctl.onMessage({ type: "ready" }, post), false, "chat messages are left to the chat")
    await ctl.onMessage({ type: "settings.nav", page: "general" }, post)
    assert.deepStrictEqual(posted[0].nav, NAV)
    assert.strictEqual(posted[1].page.id, "general")
    assert.ok(synced.length, "page data also refreshes VS Code's Settings UI")
    await ctl.onMessage({ type: "settings.set", page: "model-settings", setting: "compaction.maxRuns", value: 4 }, post)
    assert.strictEqual(require("../core/config").compactionConfig(home).maxRuns, 4, "a page change is written to BDCoder's config")
    await ctl.onMessage({ type: "settings.set", page: "keyboard", setting: "vscode:keyboard.sendWith", value: "ctrlEnter" }, post)
    assert.strictEqual(vs._values["bdcoder.keyboard.sendWith"], "ctrlEnter", "a VS Code-only setting goes to VS Code")
    posted.length = 0
    await ctl.onMessage({ type: "settings.set", page: "keyboard", setting: "vscode:../../evil", value: 1 }, post)
    assert.ok(posted.some((p) => p.type === "settings.error"))
    let asked = null
    vs.window.showInputBox = async (o) => { asked = o; return "sk-live-secret-xyz" }
    await ctl.onMessage({ type: "settings.action", page: "model-settings", action: "providerKey", args: { id: "mock", name: "mock" } }, post)
    assert.strictEqual(asked.password, true, "keys are typed in VS Code's password box")
    assert.ok(!JSON.stringify(vs._values).includes("sk-live-secret"), "a key never lands in VS Code settings")
    assert.ok(engine.listProfiles().find((p) => p.id === "mock").hasKey, "it is in BDCoder's key store")
    ok("settings pages: the app's navigation and texts, every page from the real engine, actions (settings, memory, MCP, keys) and VS Code-only settings; keys never in VS Code")
  }
  client.dispose()
  await until(() => engine.tetherStatus().editors.length === 0, 3000, "editor gone")

  // an older BDCoder (no agent channel) is used only for editor features
  {
    const old = new (require("../core/bridge").TetherServer)({ home: fs.mkdtempSync(path.join(os.tmpdir(), "vibe-vsc-old-")), workspaces: [proj] })
    await old.start()
    const peer = await connectClient({ port: old.port, token: old.token })
    const hello = await peer.request("hello", { editor: "vscode", workspaceFolders: [proj] })
    assert.strictEqual(hello.agent, false)
    await assert.rejects(peer.request("agent.info", {}), /Unknown method/)
    peer.close(); old.stop()
    const c = new BDCoderClient({ connectClient, findBridges: () => [{ port: 1, token: "x", agent: false }], findEngine: () => null, startEngine, folders: () => [proj], home: () => home, hello: () => ({}) })
    c._use = async function () { this.peer = { close() {}, request() {} }; this.agent = false; this.mode = "attached" }
    await c.connect({ start: false })
    assert.strictEqual(c.connected, true)
    await assert.rejects(c.call("info"), /too old/)
    c.peer = null
    ok("older BDCoder: hello says agent false, editor features keep working, the panel explains why chats need an update")
  }

  // the panel's "start an engine" connect must not be swallowed by a plain connect already running
  {
    let starts = 0
    const c = new BDCoderClient({
      connectClient, findBridges: () => [], findEngine: () => ({}), folders: () => [proj], home: () => home, hello: () => ({}),
      startEngine: async () => { starts++; const child = new EventEmitter(); child.stdin = { end() {} }; child.kill = () => {}; return { child, port: 1, token: "t", pid: 1 } },
    })
    c._use = async function () { await wait(20); this.peer = { close() {}, request() {} }; this.agent = true; this.mode = "started" }
    const plain = c.connect({ start: false })
    const withStart = c.connect({ start: true })
    await plain
    const st = await withStart
    assert.strictEqual(starts, 1)
    assert.ok(st.connected && st.agent, "the chat panel ends up with an engine")
    c.peer = null
    ok("client: a start-engine connect waits for a plain connect in flight, then starts the engine")
  }

  // ---------- bdcoder ide host (the engine VS Code starts) ----------
  {
    const spec = findEngine({ setting: path.join(root, "cli", "bdcoder.js"), nodePath: process.execPath, env: { ...process.env, BDCODER_HOME: home } })
    assert.strictEqual(spec.source, "setting")
    const started = await startEngine(spec, { cwd: proj, timeoutMs: 30000 })
    assert.ok(started.port > 0 && /^[0-9a-f]{32}\.[0-9a-f]{64}$/.test(started.token) && started.agent === true)
    const peer = await connectClient({ port: started.port, token: started.token })
    const hello = await peer.request("hello", { editor: "vscode", workspaceFolders: [proj] })
    assert.strictEqual(hello.agent, true)
    const info = await peer.request("agent.info", { directory: proj })
    assert.ok(info.models.providers.some((p) => p.provider === "mock"), "the started engine reads the same ~/.bdcoder")
    const rows = await peer.request("agent.sessions", { dir: proj })
    assert.ok(rows.some((r) => r.title === "VS Code chat"), "and sees the same chats")
    peer.close()
    const exited = new Promise((r) => started.child.on("exit", r))
    started.child.stdin.end()
    await Promise.race([exited, wait(8000).then(() => { throw new Error("bdcoder ide host did not exit when stdin closed") })])
    assert.ok(!fs.existsSync(path.join(home, "ide", `${started.port}.json`)), "its lock file is removed")
    ok("bdcoder ide host: prints its port and token, shares ~/.bdcoder with the app and CLI, exits when VS Code closes it")
  }

  // ---------- panel, settings sync and activation with a fake vscode ----------
  {
    const { ChatPanel } = require("../ide/vscode/lib/panel")
    const { SettingsSync, PENDING_KEY } = require("../ide/vscode/lib/sync")
    const vs = fakeVscode({ folders: [proj], settings: { "bdcoder.permissions.defaultMode": "plan", "bdcoder.models.defaultModel": "mock/m2" } })
    const calls = []
    const fc = new EventEmitter()
    fc.connected = true; fc.agent = true
    fc.status = () => ({ connected: true, agent: true, mode: "attached", version: "x" })
    const replies = {
      info: { models: { providers: [], fallbacks: [] }, styles: [], thinking: [], settings: {} },
      create: { id: "s9", title: "t", access: "ask", planMode: true, items: [], permissions: [], forms: [] },
      prompt: { started: true },
      "settings.get": { settings: { "compaction.auto": false, "composer.vim": true, "model.thinking": null } },
    }
    fc.call = async (m, p) => { calls.push([m, p]); if (m === "settings.set") return { id: p.id, value: p.value }; return replies[m] || { ok: true } }
    const panel = new ChatPanel({ vscode: vs, client: fc, extensionUri: vs.Uri.file(ext), folders: () => [proj], connect: async () => {} })
    const wv = fakeWebview(vs)
    panel.resolveWebviewView(wv.view)
    const html = wv.view.webview.html
    assert.ok(/script-src 'nonce-[^']+'/.test(html) && !/style="/.test(html) && !/<script>/.test(html), "strict CSP: nonce scripts, no inline styles or scripts")
    assert.ok(html.includes("lib/render.js") && html.includes("media/chat.js"))
    const chatSrc = fs.readFileSync(path.join(ext, "media", "chat.js"), "utf8")
    // the app's own chat helpers are used unchanged (synced by scripts/build-vsix.cjs)
    for (const [from, to] of [["icons.js", "icons.js"], ["markdown.js", "markdown.js"], ["vendor/marked.min.js", "marked.min.js"], ["vendor/purify.min.js", "purify.min.js"]]) {
      // same text; line endings may differ (a Windows checkout turns LF into CRLF in one copy only)
      const eol = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n")
      assert.strictEqual(eol(path.join(ext, "media", "app", to)), eol(path.join(root, "renderer", from)), `media/app/${to} is the app's ${from} (run node scripts/build-vsix.cjs --sync-only)`)
      assert.ok(html.includes(`media/app/${to}`), `${to} is loaded in the panel`)
    }
    for (const cls of ["thought", "th-label", "th-body", "act-head", "act-title", "act-ic", "session-list", "is-running", "agent-running", "perm-card", "q-card"]) assert.ok(chatSrc.includes(cls) || fs.readFileSync(path.join(ext, "media", "chat.css"), "utf8").includes(cls), "app markup class " + cls)
    const css = ["chat.css", "parts.css"].map((f) => fs.readFileSync(path.join(ext, "media", f), "utf8")).join("\n")
    for (const k of ["vc-shimmer", "vc-sweep", "mask-image", "prefers-reduced-motion"]) assert.ok(css.includes(k), "running / thinking animation " + k)
    assert.ok(html.includes('id="mic"'), "mic button in the composer")
    await wv.send({ type: "voice", action: "start" })
    assert.ok(wv.posted.some((m) => m.type === "voice"), "the mic answers with a state or a clear message")
    for (const id of ["plus", "modelMenu", "modeMenu", "plusMenu", "rwMenu", "viewer", "voiceBar", "wave", "micStop", "importBtn"]) assert.ok(html.includes(`id="${id}"`), "panel part " + id)
    {
      const real = fc.call
      fc.call = async (m, ...a) => { if (m === "voice.status") return { available: true }; if (m === "voice.start") throw new Error("/voice needs sox or ffmpeg to record from the microphone."); return real.call(fc, m, ...a) }
      await wv.send({ type: "voice", action: "start" })
      fc.call = real
      const said = wv.posted.filter((m) => m.type === "voice").pop().error
      assert.ok(process.platform === "win32" ? /0\.3\.48 or newer/.test(said) : /sox or ffmpeg/.test(said), "an older engine without its own Windows recorder: " + said)
    }
    fc.emit("voice", [0.5])
    assert.deepStrictEqual(wv.posted.filter((m) => m.type === "voiceLevels").pop().levels, [0.5], "sound levels reach the wave")
    const setSrc = fs.readFileSync(path.join(ext, "media", "settings.js"), "utf8")
    for (const m of setSrc.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(html.includes(`id="${m[1]}"`), "settings script uses #" + m[1])
    assert.ok(html.indexOf("media/settings.js") < html.indexOf("media/chat.js"), "settings.js loads before chat.js")
    for (const m of chatSrc.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(html.includes(`id="${m[1]}"`), "webview script uses #" + m[1] + " that the panel HTML has")
    for (const id of ["model", "mode", "thinking", "style", "attachSel", "attachFile", "mention", "send", "newChat", "historyBtn", "recent"]) assert.ok(html.includes(`id="${id}"`), "composer control " + id)
    assert.ok(/id="historyBtn"[^>]*>☰ Chats</.test(html), "a clear Chats button in the header")
    assert.strictEqual(panel.composer.mode, "plan", "new chats start in the configured permission mode")
    await wv.send({ type: "send", text: "hello there", files: [] })
    const create = calls.find((c) => c[0] === "create")
    assert.deepStrictEqual([create[1].profile, create[1].access, create[1].planMode, create[1].dir], ["mock/m2", "ask", true, proj])
    assert.deepStrictEqual(calls.find((c) => c[0] === "prompt")[1], { sessionId: "s9", text: "hello there", files: [], reasoningEffort: undefined })
    await wv.send({ type: "setMode", mode: "auto" })
    assert.deepStrictEqual(calls.filter((c) => c[0] === "mode").pop()[1], { sessionId: "s9", access: "auto", planMode: false })
    await wv.send({ type: "setModel", key: "mock/m" })
    assert.deepStrictEqual(calls.filter((c) => c[0] === "model").pop()[1], { sessionId: "s9", profile: "mock/m" })
    await wv.send({ type: "permission", permissionId: "p1", decision: "always" })
    assert.deepStrictEqual(calls.filter((c) => c[0] === "permission").pop()[1], { permissionId: "p1", decision: "always" })
    // rewind asks first; an id is looked up for a message sent just now
    vs.window.showWarningMessage = async () => undefined
    await wv.send({ type: "rewind", text: "b", fromEnd: 0 })
    assert.ok(!calls.some((c) => c[0] === "rewind"), "nothing is rewound without a yes")
    vs.window.showWarningMessage = async () => "Rewind"
    replies.open = { id: "s9", items: [{ kind: "user", text: "a", id: "msg-0" }, { kind: "user", text: "b", id: "msg-2" }] }
    replies.rewind = { id: "s9", items: [] }
    await wv.send({ type: "rewind", text: "b", fromEnd: 0 })
    assert.deepStrictEqual(calls.filter((c) => c[0] === "rewind").pop()[1], { sessionId: "s9", messageId: "msg-2", text: "b" })
    assert.strictEqual(wv.posted[wv.posted.length - 1].type, "rewound")
    const plainCall = fc.call
    fc.call = async (m, p) => { if (m === "undo") throw new Error("Unknown method agent.undo"); return plainCall(m, p) }
    await wv.send({ type: "undoFiles", kind: "turn" })
    assert.match(wv.posted.filter((m) => m.type === "error").pop().text, /Update the BDCoder app/, "an older engine gets a clear message")
    fc.call = plainCall
    // running commands: the chip data follows the chat's shells
    replies.call = [{ id: "sh1", status: "running", command: "npm run dev", started: Date.now() - 5000, backgrounded: true, writable: true }, { id: "sh2", status: "exited", command: "ls" }]
    await panel.refreshShells()
    clearTimeout(panel.shellTimer)
    const sh = wv.posted.filter((m) => m.type === "shells").pop()
    assert.deepStrictEqual(sh.list.map((x) => [x.id, x.command, x.backgrounded]), [["sh1", "npm run dev", true]], "only running commands, like the app's chip")
    await wv.send({ type: "shellStop", id: "sh1" })
    clearTimeout(panel.shellTimer)
    assert.deepStrictEqual(calls.filter((c) => c[0] === "call" && c[1].action === "shells.stop").pop()[1].args, { sessionId: "s9", id: "sh1" })
    delete replies.call
    // deleting a chat asks first (VS Code's own modal); "Cancel" keeps it
    let asked = null
    vs.window.showWarningMessage = async (msg, opts, btn) => { asked = { msg, opts, btn }; return undefined }
    await wv.send({ type: "deleteSession", id: "old1", title: "Old chat" })
    assert.ok(asked && asked.opts.modal === true && /Old chat/.test(asked.msg), "a modal confirmation names the chat")
    assert.strictEqual(calls.filter((c) => c[0] === "delete").length, 0, "nothing deleted without a yes")
    vs.window.showWarningMessage = async () => "Delete"
    await wv.send({ type: "deleteSession", id: "old1", title: "Old chat" })
    assert.deepStrictEqual(calls.filter((c) => c[0] === "delete").pop()[1], { sessionId: "old1" })
    assert.ok(wv.posted.some((m) => m.type === "history"), "the list refreshes after a delete")
    for (const id of ["bgJob", "bgJobBtn", "bgJobPanel", "bgJobList"]) assert.ok(wv.view.webview.html.includes(`id="${id}"`), "running-command chip " + id)
    fc.emit("event", { type: "text.delta", sessionId: "s9", delta: "x" })
    fc.emit("event", { type: "text.delta", sessionId: "other", delta: "y" })
    const evs = wv.posted.filter((m) => m.type === "event")
    assert.deepStrictEqual(evs.map((m) => m.event.sessionId), ["s9", "s9"], "only this chat's events reach the panel")
    // @selection: attach the current selection as a file:line mention
    vs.window.activeTextEditor = { document: { uri: vs.Uri.file(path.join(proj, "src", "a.js")) }, selection: { isEmpty: false, start: { line: 2 }, end: { line: 5 } } }
    await wv.send({ type: "attachSelection" })
    assert.strictEqual(wv.posted.filter((m) => m.type === "insert").pop().text, "@src/a.js:3-6")
    await wv.send({ type: "mention" })
    assert.strictEqual(wv.posted.filter((m) => m.type === "insert").pop().text, "@selection")
    ok("panel: strict-CSP webview with model / mode / thinking / style / attach controls; send creates the chat in the configured mode; per-chat events; @selection")

    // settings sync both ways, and offline changes kept until connect
    const store = new Map()
    const memento = { get: (k, d) => (store.has(k) ? store.get(k) : d), update: async (k, v) => { store.set(k, v) } }
    const sync = new SettingsSync({ vscode: vs, client: fc, memento })
    vs.workspace.onDidChangeConfiguration((e) => sync.onDidChange(e))
    await sync.pull()
    assert.strictEqual(vs._values["bdcoder.models.compaction.auto"], false, "BDCoder -> VS Code")
    assert.strictEqual(vs._values["bdcoder.keyboard.vimKeys"], true)
    assert.strictEqual(vs._values["bdcoder.models.thinking"] === undefined || vs._values["bdcoder.models.thinking"] === "default", true)
    const before = calls.filter((c) => c[0] === "settings.set").length
    await wait(10)
    assert.strictEqual(calls.filter((c) => c[0] === "settings.set").length, before, "applying BDCoder's values does not write them back")
    await vs.workspace.getConfiguration().update("bdcoder.models.compaction.maxRuns", 3, 1)
    await wait(10)
    assert.deepStrictEqual(calls.filter((c) => c[0] === "settings.set").pop()[1], { id: "compaction.maxRuns", value: 3 }, "VS Code -> BDCoder")
    await vs.workspace.getConfiguration().update("bdcoder.models.thinking", "default", 1)
    await wait(10)
    assert.strictEqual(calls.filter((c) => c[0] === "settings.set").filter((c) => c[1].id === "model.thinking").length, 0, "unchanged (default = null) is not written")
    await vs.workspace.getConfiguration().update("bdcoder.models.thinking", "high", 1)
    await wait(10)
    assert.deepStrictEqual(calls.filter((c) => c[0] === "settings.set").pop()[1], { id: "model.thinking", value: "high" })
    fc.emit("settings", { "composer.vim": false })
    await wait(10)
    assert.strictEqual(vs._values["bdcoder.keyboard.vimKeys"], false, "a change in the app or CLI reaches VS Code")
    fc.connected = false
    await vs.workspace.getConfiguration().update("bdcoder.voice.language", "bn", 1)
    await wait(10)
    assert.deepStrictEqual(store.get(PENDING_KEY), ["bdcoder.voice.language"], "changed while BDCoder was away: remembered")
    fc.connected = true
    replies["settings.get"] = { settings: { "voice.language": "auto" } }
    await sync.pull()
    assert.deepStrictEqual(calls.filter((c) => c[0] === "settings.set").pop()[1], { id: "voice.language", value: "bn" }, "written on connect")
    assert.deepStrictEqual(store.get(PENDING_KEY), [])
    ok("settings sync: BDCoder -> VS Code, VS Code -> BDCoder, no ping-pong, outside changes pushed, offline changes written on connect")

    // activation: every contributed command is registered, the chat view is provided
    const fakeVs = fakeVscode({ folders: [proj] })
    const origLoad = Module._load
    Module._load = function (request, parent, isMain) { return request === "vscode" ? fakeVs : origLoad.call(this, request, parent, isMain) }
    try {
      const extMain = require("../ide/vscode/extension.js")
      const subs = []
      process.env.BDCODER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-vsc-act-"))
      fakeVs._values["bdcoder.home"] = process.env.BDCODER_HOME
      fakeVs._values["bdcoder.engine.autoStart"] = false
      extMain.activate({ subscriptions: subs, extensionUri: fakeVs.Uri.file(ext), globalState: memento })
      const pkg = JSON.parse(fs.readFileSync(path.join(ext, "package.json"), "utf8"))
      const contributed = pkg.contributes.commands.map((c) => c.command).sort()
      assert.deepStrictEqual([...fakeVs._commands.keys()].sort(), contributed, "commands in package.json == commands registered")
      for (const id of ["bdcoder.newChat", "bdcoder.openChat", "bdcoder.askAboutSelection", "bdcoder.explainFile", "bdcoder.fixDiagnostics", "bdcoder.switchModel", "bdcoder.switchMode", "bdcoder.manageKeys"]) assert.ok(contributed.includes(id), id)
      assert.ok(fakeVs._views["bdcoder.chat"], "chat view provider registered")
      assert.deepStrictEqual(pkg.contributes.viewsContainers.activitybar[0], { id: "bdcoder", title: "BDCoder", icon: "media/bdcoder.svg" })
      assert.ok(fs.existsSync(path.join(ext, "media", "bdcoder.svg")) && fs.existsSync(path.join(ext, "media", "chat.js")) && fs.existsSync(path.join(ext, "media", "chat.css")))
      extMain.deactivate()
      for (const d of subs) { try { d.dispose() } catch {} }

      // Restricted Mode: the icon and a page that says why, nothing else, until the folder is trusted
      assert.strictEqual(pkg.capabilities.untrustedWorkspaces.supported, "limited")
      assert.deepStrictEqual(pkg.capabilities.untrustedWorkspaces.restrictedConfigurations, ["bdcoder.engine.path", "bdcoder.home"], "an unknown folder cannot choose the program that runs")
      const freshHome = path.join(process.env.BDCODER_HOME, "not-yet")
      fakeVs._values["bdcoder.home"] = freshHome
      fakeVs._commands.clear(); delete fakeVs._views["bdcoder.chat"]
      let grant = null, settingsRead = 0
      fakeVs.workspace.isTrusted = false
      fakeVs.workspace.onDidGrantWorkspaceTrust = (fn) => { grant = fn; return new fakeVs.Disposable() }
      const realCfg = fakeVs.workspace.getConfiguration
      fakeVs.workspace.getConfiguration = (...a) => { settingsRead++; return realCfg(...a) }
      const subs2 = [], api = extMain.activate({ subscriptions: subs2, extensionUri: fakeVs.Uri.file(ext), globalState: memento })
      const wv = fakeWebview(fakeVs)
      fakeVs._views["bdcoder.chat"].resolveWebviewView(wv.view)
      assert.ok(/Trust this folder first/.test(wv.view.webview.html) && /script-src 'nonce-/.test(wv.view.webview.html) && !/style="/.test(wv.view.webview.html))
      assert.deepStrictEqual([...fakeVs._commands.keys()].sort(), contributed, "every command answers while waiting")
      fakeVs._shown.length = 0
      await fakeVs._commands.get("bdcoder.newChat")()
      assert.ok(/trust this folder/i.test(fakeVs._shown[0]))
      wv.send({ type: "trust" })
      assert.deepStrictEqual(fakeVs._executed.pop(), ["workbench.trust.manage"], "the button opens VS Code's own trust page")
      assert.ok(!api.client && !api.panel && settingsRead === 0 && !fs.existsSync(freshHome), "no engine, no settings read, no folder made")
      fakeVs.workspace.isTrusted = true
      grant()
      assert.ok(api.client && api.panel && wv.view.webview.html.includes('id="input"'), "the same view turns into the chat")
      assert.ok(fs.existsSync(freshHome))
      extMain.deactivate()
      for (const d of subs2) { try { d.dispose() } catch {} }
    } finally { Module._load = origLoad; process.env.BDCODER_HOME = home }
    ok("Restricted Mode: icon and a clear note, nothing runs or is read until the folder is trusted, then the chat opens in place")
    ok("activation: Activity Bar view, every contributed command registered (New chat, Ask about selection, Explain file, Fix diagnostics, Switch model / mode, Manage keys)")
  }

  // ---------- files the agent writes: live editor on the right, text written in, closes when done ----------
  {
    const { FileFollower, changedLines, predict, frames, LIVE_SCHEME } = require("../ide/vscode/lib/follow")
    assert.deepStrictEqual(changedLines("a\nb\nc\n", "a\nB\nc\n"), { start: 1, end: 1, removedOnly: false })
    assert.deepStrictEqual(changedLines("a\nc\n", "a\nx\ny\nc\n"), { start: 1, end: 2, removedOnly: false })
    assert.strictEqual(changedLines("same", "same"), null)
    assert.strictEqual(predict("edit", { oldString: "two", newString: "TWO" }, "one\ntwo\n"), "one\nTWO\n")
    assert.strictEqual(predict("multiedit", { edits: [{ oldString: "a", newString: "b", replaceAll: true }] }, "a a"), "b b")
    assert.strictEqual(predict("write", { content: "new\n" }, null), "new\n")
    const fr = frames("one\ntwo\n", "one\nTWO and more\n", 4)
    assert.strictEqual(fr.length, 4)
    assert.ok(fr.every((t) => t.startsWith("one\n") && t.endsWith("\n")) && fr[3] === "one\nTWO and more\n", "the changed part grows, the rest stays")
    const vs = fakeVscode({ folders: [proj] })
    const shown = [], decos = [], closed = [], fired = []
    let provider = null
    vs.ViewColumn = { Beside: -2 }
    vs.EventEmitter = class { constructor() { this.event = () => new vs.Disposable() } fire(u) { fired.push(u) } }
    vs.workspace.registerTextDocumentContentProvider = (scheme, p) => { provider = { scheme, p }; return new vs.Disposable() }
    vs.workspace.openTextDocument = async (u) => ({ uri: u, lineCount: 50 })
    vs.window.showTextDocument = async (doc, opts) => { shown.push({ uri: doc.uri, opts }); return { viewColumn: 2, revealRange() {}, setDecorations: (d, r) => decos.push(r.length) } }
    vs.window.tabGroups = { all: [{ tabs: [] }], close: async (tab) => { closed.push(tab) } }
    const files = { [path.join(proj, "x.js")]: "one\ntwo\nthree\n" }
    const fol = new FileFollower({ vscode: vs, sessionId: () => "s1", folder: () => proj, sleep: async () => {}, readFile: (f) => (f in files ? files[f] : (() => { throw new Error("ENOENT") })()) })
    assert.strictEqual(provider.scheme, LIVE_SCHEME)
    // a read opens nothing by default
    await fol.onEvent({ type: "tool.start", sessionId: "s1", id: "r1", name: "read", args: { path: "x.js" } })
    assert.strictEqual(shown.length, 0)
    // an edit: the live editor opens on the right without focus and the new text is written in
    const st = await fol.onEvent({ type: "tool.start", sessionId: "s1", id: "e1", name: "edit", args: { path: "x.js", oldString: "two", newString: "TWO TWO" } })
    assert.strictEqual(st.live, true)
    assert.ok(st.frames > 1, "written a bit at a time")
    assert.deepStrictEqual(shown[0].opts, { viewColumn: -2, preview: true, preserveFocus: true }, "on the right, never takes focus")
    assert.strictEqual(shown[0].uri.scheme, LIVE_SCHEME)
    assert.strictEqual(provider.p.provideTextDocumentContent(shown[0].uri), "one\nTWO TWO\nthree\n", "the live editor shows the new text")
    assert.ok(fired.length >= st.frames, "the editor updates with every step")
    assert.ok(decos.some((n) => n === 1), "changed lines lit")
    // done: the real file is shown, then the editor closes by itself
    files[path.join(proj, "x.js")] = "one\nTWO TWO\nthree\n"
    vs.window.tabGroups.all[0].tabs.push({ input: { uri: shown[0].uri } })
    const end = await fol.onEvent({ type: "tool.end", sessionId: "s1", id: "e1", name: "edit", isError: false })
    assert.strictEqual(end.closed, true)
    await until(() => closed.length === 1, 4000, "editor closed")
    // a new file fills in from empty
    const nw = await fol.onEvent({ type: "tool.start", sessionId: "s1", id: "w1", name: "write", args: { path: "new.js", content: "line 1\nline 2\n" } })
    assert.strictEqual(nw.live, true)
    assert.strictEqual(provider.p.provideTextDocumentContent(shown[shown.length - 1].uri), "line 1\nline 2\n")
    // keep open
    vs._values["bdcoder.chat.agentFilesAfter"] = "keep"
    files[path.join(proj, "new.js")] = "line 1\nline 2\n"
    assert.strictEqual((await fol.onEvent({ type: "tool.end", sessionId: "s1", id: "w1", name: "write" })).closed, false)
    // another chat's events and "off": nothing
    const before = shown.length
    await fol.onEvent({ type: "tool.start", sessionId: "other", id: "e9", name: "edit", args: { path: "x.js", oldString: "one", newString: "1" } })
    vs._values["bdcoder.chat.showAgentFiles"] = "off"
    await fol.onEvent({ type: "tool.start", sessionId: "s1", id: "e8", name: "edit", args: { path: "x.js", oldString: "one", newString: "1" } })
    assert.strictEqual(shown.length, before)
    // "also reads": the read lines are marked in the real file
    vs._values["bdcoder.chat.showAgentFiles"] = "readsAndEdits"
    const rr = await fol.onEvent({ type: "tool.start", sessionId: "s1", id: "r2", name: "read", args: { path: "x.js", offset: 2, limit: 2 } })
    assert.deepStrictEqual([rr.start, rr.end], [1, 2])
    fol.dispose()
    const pages = require("../ide/vscode/lib/settings-pages")
    const ap = pages.buildPage("appearance", { settings: {} }, { showAgentFiles: "edits", agentFilesAfter: "close" })
    assert.ok(ap.cards[1].rows.some((x) => x.setting === "vscode:chat.showAgentFiles") && ap.cards[1].rows.some((x) => x.setting === "vscode:chat.agentFilesAfter" && x.value === "close"), "both settings on the Settings page")
    ok("files the agent writes: an editor opens on the right without focus, the text is written in live with changed lines lit, it closes by itself when done (or stays), reads optional")
  }
  // ---------- rules: no runtime dependencies, clean names, CSS uses theme variables ----------
  {
    const pkg = JSON.parse(fs.readFileSync(path.join(ext, "package.json"), "utf8"))
    assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length, "no runtime npm dependencies in the extension")
    for (const f of ["extension.js", "lib/client.js", "lib/engine.js", "lib/panel.js", "lib/sync.js", "lib/settings-map.js", "lib/render.js", "media/chat.js"]) {
      const src = fs.readFileSync(path.join(ext, f), "utf8")
      for (const m of src.matchAll(/require\("([^"]+)"\)/g)) assert.ok(m[1] === "vscode" || m[1].startsWith(".") || require("module").builtinModules.includes(m[1].replace(/^node:/, "")), `${f}: only vscode, Node built-ins and own files (${m[1]})`)
    }
    const css = ["chat.css", "parts.css"].map((f) => fs.readFileSync(path.join(ext, "media", f), "utf8")).join("\n")
    assert.ok((css.match(/var\(--vscode-/g) || []).length > 40, "colours come from VS Code theme variables")
    assert.ok(!/#[0-9a-f]{6}\b(?![^;]*var\()/i.test(css.replace(/var\([^)]*\)/g, "")), "no hard-coded colours outside theme-variable fallbacks")
    assert.ok(/forced-colors/.test(css), "high-contrast support")
    assert.match(read("ide/PROTOCOL.md"), /## 6\. Agent channel/)
    for (const m of ["rewind", "changes", "undo", "export", "import", "voice.start"]) assert.ok(read("ide/PROTOCOL.md").includes("`agent." + m + "`"), "protocol documents agent." + m)
    assert.match(read("cli/bdcoder.js"), /command === "ide" && rest\[1\] === "host"/)
    ok("rules: no runtime dependencies, theme-variable colours with high contrast, protocol documented")
  }

  await vibe.close?.()
  try { engine.stopTether() } catch {}
  model.close()
  console.log(`PASS vscode client: ${passed} check groups`)
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
