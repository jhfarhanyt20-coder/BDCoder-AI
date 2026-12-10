"use strict"
// Custom keybindings: ~/.bdcoder/keybindings.json read by the app and the CLI,
// defaults exactly as before, one change at a time, clash warnings.
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { EventEmitter } = require("events")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-keys-"))
process.env.BDCODER_HOME = home
const K = require("../core/composer/keys")
const kb = require("../core/keybindings")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")

// chords
assert.deepEqual(K.parse("ctrl + shift + p"), { ctrl: true, alt: false, shift: true, meta: false, key: "P" })
assert.equal(K.format("cmd+,"), "Meta+,")
assert.equal(K.format("Ctrl++"), "Ctrl++")
assert.equal(K.parse("Ctrl"), null); assert.equal(K.parse("Ctrl+A+B"), null); assert.equal(K.parse(""), null)
assert.equal(K.format("f4"), "F4"); assert.equal(K.format("shift+enter"), "Shift+Enter")
assert.ok(K.same(K.fromEvent({ key: "Enter", shiftKey: true }), K.parse("Shift+Enter")))
assert.ok(K.same(K.fromEvent({ key: "<", code: "Comma", ctrlKey: true, shiftKey: true }), K.parse("Ctrl+Shift+,")))
assert.ok(K.same(K.fromKeypress("", { name: "return", meta: true }), K.parse("Alt+Enter")))
assert.ok(K.same(K.fromKeypress("\x10", { name: "p", ctrl: true }), K.parse("Ctrl+P")))
for (const id of ["send", "newLine", "newTask", "stop", "openSettings", "toggleSidebar", "permissionMenu", "planMode"]) assert.ok(K.IDS.includes(id), id)

// defaults are today's shortcuts, with no file at all
const app = kb.loadKeybindings(home, "app")
assert.equal(app.bindings.send, "Enter"); assert.equal(app.bindings.newLine, "Shift+Enter"); assert.equal(app.bindings.openSettings, "Ctrl+,"); assert.equal(app.bindings.toggleSidebar, "Ctrl+B")
assert.deepEqual(app.problems, []); assert.deepEqual(app.clashes, [])
const cli = kb.loadKeybindings(home, "cli")
assert.equal(cli.bindings.newLine, "Alt+Enter"); assert.equal(cli.bindings.permissionMenu, "F4"); assert.equal(cli.bindings.commandPalette, "Ctrl+P")
assert.equal(fs.existsSync(kb.keybindingsFile(home)), false, "reading never writes the file")

// change one; the default again removes the entry
kb.setKeybinding(home, "planMode", "ctrl+shift+p", "app")
assert.deepEqual(JSON.parse(fs.readFileSync(kb.keybindingsFile(home), "utf8")), { planMode: "Ctrl+Shift+P" })
assert.equal(kb.loadKeybindings(home, "app").actions.find((a) => a.id === "planMode").custom, true)
kb.setKeybinding(home, "send", "Ctrl+Enter", "app")
kb.setKeybinding(home, "send", "Enter", "app")
assert.equal(JSON.parse(fs.readFileSync(kb.keybindingsFile(home), "utf8")).send, undefined)
kb.setKeybinding(home, "toggleSidebar", "", "app")
assert.equal(kb.loadKeybindings(home, "app").bindings.toggleSidebar, "", "empty turns it off")
assert.throws(() => kb.setKeybinding(home, "nope", "Ctrl+X"), /Unknown action/)
assert.throws(() => kb.setKeybinding(home, "send", "Ctrl+Shift"), /not a key chord/)

// clashes and bad entries are reported, never fatal
fs.writeFileSync(kb.keybindingsFile(home), JSON.stringify({ planMode: "Ctrl+,", stop: 42, bogus: "Ctrl+K" }))
const bad = kb.loadKeybindings(home, "app")
assert.equal(bad.clashes.length, 1); assert.deepEqual(bad.clashes[0].actions.sort(), ["openSettings", "planMode"])
assert.equal(bad.problems.length, 2)
fs.writeFileSync(kb.keybindingsFile(home), "{ broken")
assert.match(kb.loadKeybindings(home, "app").problems[0], /could not be read/)
assert.equal(kb.loadKeybindings(home, "app").bindings.send, "Enter", "a broken file means defaults")
kb.resetKeybindings(home)
assert.equal(fs.existsSync(kb.keybindingsFile(home)), false)

// composer.json: vim off by default
assert.equal(kb.loadComposer(home).vim, false)
assert.equal(kb.setComposer(home, { vim: true }).vim, true)
kb.setComposer(home, { vim: false })

;(async () => {
  // CLI uses the same file: a custom send chord, and Enter then adds a new line
  const { TerminalInput } = require("../cli/input")
  const fakeIn = Object.assign(new EventEmitter(), { isRaw: false, setRawMode() {}, resume() {}, pause() {} })
  const fakeOut = Object.assign(new EventEmitter(), { isTTY: false, columns: 80, rows: 24, write() {} })
  const t = new TerminalInput({ input: fakeIn, output: fakeOut })
  let p = t.read("> ", { multiline: true, initial: "hi" })
  t.key("", { name: "return" })
  assert.equal(await p, "hi", "default Enter still sends")
  kb.setKeybinding(home, "send", "Ctrl+S", "cli")
  kb.setKeybinding(home, "planMode", "F6", "cli")
  t.setComposer({ bindings: kb.loadKeybindings(home, "cli").bindings })
  p = t.read("> ", { multiline: true, initial: "a" })
  t.key("", { name: "return" })
  assert.equal(t.active.text, "a\n", "Enter adds a new line once send moved")
  t.key("\x13", { name: "s", ctrl: true })
  assert.equal(await p, "a\n")
  p = t.read("> ", { multiline: true, initial: "draft" })
  t.key("", { name: "f6" })
  assert.deepEqual(await p, { action: "command", line: "/plan", draft: "draft" })
  t.close()

  // wiring: app Settings page, backend, CLI startup
  const html = read("renderer/index.html")
  for (const id of ["kb-list", "kb-warn", "kb-reset", "kb-file"]) assert.ok(html.includes(`id="${id}"`), id)
  assert.match(read("electron/backend.cjs"), /"composerGet","composerSet"/)
  assert.match(read("electron/preload.cjs"), /composerSet: call\("composerSet"\)/)
  assert.match(read("cli/chat.js"), /loadKeybindings\(home, "cli"\)/)
  assert.match(read("renderer/composer-extras.js"), /also means/)
  console.log("PASS keybindings: chords, defaults unchanged, save/reset, clashes, CLI reads the same file, app wiring")
})().catch((e) => { console.error("FAIL keybindings\n", e); process.exit(1) })
