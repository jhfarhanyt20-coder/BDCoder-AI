"use strict"
// Vim keys for the message box: the shared engine (core/composer/vim.js), the
// CLI composer wiring (cli/input.js) and the desktop wiring (renderer).
const assert = require("node:assert/strict")
const fs = require("fs")
const path = require("path")
const { EventEmitter } = require("events")
const V = require("../core/composer/vim")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")

const run = (keys, text, cursor = 0, mode = "normal") => { const s = V.create({ mode }); const r = V.feed(s, keys, { text, cursor }); return [r.text, r.cursor, r.mode] }
let n = 0
const eq = (keys, text, cursor, want, mode) => { assert.deepEqual(run(keys, text, cursor, mode), want, `${keys} on ${JSON.stringify(text)}`); n++ }

// starts in insert mode so the box works as usual; Esc -> normal
assert.equal(V.create().mode, "insert")
eq("ab<Esc>", "", 0, ["ab", 1, "normal"], "insert")
// motions
eq("l", "abc", 0, ["abc", 1, "normal"]); eq("$h", "abc", 0, ["abc", 1, "normal"]); eq("$0", "abc", 0, ["abc", 0, "normal"])
eq("j", "ab\ncd", 1, ["ab\ncd", 4, "normal"]); eq("k", "ab\ncd", 4, ["ab\ncd", 1, "normal"])
eq("w", "ab cd", 0, ["ab cd", 3, "normal"]); eq("e", "ab cd", 0, ["ab cd", 1, "normal"]); eq("wb", "ab cd", 0, ["ab cd", 0, "normal"])
eq("G", "a\nb\nc", 0, ["a\nb\nc", 4, "normal"]); eq("gg", "a\nb\nc", 4, ["a\nb\nc", 0, "normal"])
// edits
eq("x", "hello", 0, ["ello", 0, "normal"]); eq("3x", "abcdef", 0, ["def", 0, "normal"])
eq("dw", "hello world", 0, ["world", 0, "normal"]); eq("cwbye<Esc>", "hello world", 0, ["bye world", 2, "normal"])
eq("dd", "a\nb\nc", 2, ["a\nc", 2, "normal"]); eq("dj", "a\nb\nc", 0, ["c", 0, "normal"]); eq("dG", "a\nb\nc", 2, ["a", 0, "normal"])
eq("yyp", "a\nb", 0, ["a\na\nb", 2, "normal"]); eq("D", "one two", 4, ["one ", 3, "normal"])
// undo / redo
eq("ddu", "a\nb", 0, ["a\nb", 0, "normal"]); eq("ddu<C-r>", "a\nb", 0, ["b", 0, "normal"]); eq("cwX<Esc>u", "aa bb", 0, ["aa bb", 0, "normal"])
// insert commands
eq("ihi <Esc>", "x", 0, ["hi x", 2, "normal"]); eq("ax<Esc>", "ab", 0, ["axb", 1, "normal"]); eq("Ax<Esc>", "ab", 0, ["abx", 2, "normal"])
eq("Ix<Esc>", "  ab", 3, ["  xab", 2, "normal"]); eq("ox<Esc>", "a\nb", 0, ["a\nx\nb", 2, "normal"]); eq("Ox<Esc>", "a\nb", 2, ["a\nx\nb", 2, "normal"])
// visual
eq("vlld", "abcdef", 0, ["def", 0, "normal"]); eq("vly$p", "abc", 0, ["abcab", 4, "normal"])
// repeat
eq("x.", "abcd", 0, ["cd", 0, "normal"]); eq("cwX<Esc>w.", "aa bb cc", 0, ["X X cc", 2, "normal"])
// Bangla: a letter with its vowel sign is one step
eq("lx", "কমল", 0, ["কল", 1, "normal"]); eq("x", "কি", 0, ["", 0, "normal"])
// Enter sends in normal mode; in insert mode the host sends as before
const s = V.create({ mode: "normal" })
assert.equal(V.handle(s, { key: "Enter" }, { text: "hi", cursor: 0 }).send, true)
const ins = V.create()
assert.equal(V.handle(ins, { key: "Enter" }, { text: "hi", cursor: 2 }).handled, false)
assert.equal(V.handle(ins, { key: "a" }, { text: "hi", cursor: 2 }).handled, false, "typing stays native in insert mode")
assert.equal(V.BADGE.normal, "NORMAL"); assert.equal(V.BADGE.insert, "INSERT")

// CLI composer: off by default, same keys when on
const { TerminalInput } = require("../cli/input")
const fakeIn = Object.assign(new EventEmitter(), { isRaw: false, setRawMode() {}, resume() {}, pause() {} })
const fakeOut = Object.assign(new EventEmitter(), { isTTY: false, columns: 80, rows: 24, write() {} })
const t = new TerminalInput({ input: fakeIn, output: fakeOut })
;(async () => {
  assert.equal(t.vim, null, "vim keys are off by default")
  let p = t.read("> ", { multiline: true })
  t.key("h", { name: "h" }); t.key("i", { name: "i" })
  t.key("", { name: "escape" })
  assert.equal(await p, null, "without vim, Escape still cancels as before")
  t.setComposer({ vim: true })
  p = t.read("> ", { multiline: true, initial: "hello world" })
  t.key("", { name: "escape" })
  assert.equal(t.active.vimMode, "NORMAL")
  t.key("0", { name: "0" }); t.key("d", { name: "d" }); t.key("w", { name: "w" })
  assert.equal(t.active.text, "world")
  t.key("u", { name: "u" })
  assert.equal(t.active.text, "hello world")
  t.key("A", { name: "a", shift: true }); t.insert("!")
  t.key("", { name: "escape" })
  t.key("", { name: "return" })
  assert.equal(await p, "hello world!", "Enter sends in normal mode")
  t.close()

  // wiring
  const chat = read("cli/chat.js")
  assert.match(chat, /case "vim": \{/); assert.match(chat, /"vim", "style", "voice"/)
  const html = read("renderer/index.html")
  for (const id of ["toggle-vim", "vim-badge"]) assert.ok(html.includes(`id="${id}"`), id)
  assert.ok(html.includes('src="../core/composer/vim.js"'))
  const extras = read("renderer/composer-extras.js")
  assert.ok(extras.includes("function localCommand()")); assert.match(extras, /V\.handle\(vim/)
  console.log(`PASS vim-mode: ${n} engine checks, CLI composer (off by default, dw/u/A/Enter), app wiring`)
})().catch((e) => { console.error("FAIL vim-mode\n", e); process.exit(1) })
