"use strict"
// A file that starts with "use strict" followed by a line beginning with "(",
// "[" or "`" is joined into one expression ("use strict"(...)) and throws when
// the app loads it ("use strict" is not a function). Catch it in every file,
// and load the Tether chip script the way the window does.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { execFileSync } = require("node:child_process")
const root = path.join(__dirname, "..")
const files = execFileSync("git", ["ls-files", "renderer", "core", "cli", "ide", "electron", "sdk"], { cwd: root, encoding: "utf8" })
  .split(/\r?\n/).filter((f) => /\.(c?js|mjs)$/.test(f) && !/vendor\//.test(f))
const bad = []
for (const f of files) {
  const lines = fs.readFileSync(path.join(root, f), "utf8").split(/\r?\n/)
  for (let i = 1; i < lines.length; i++) {
    if (!/^\s*[([`]/.test(lines[i])) continue
    let j = i - 1
    while (j >= 0 && (!lines[j].trim() || /^\s*\/\//.test(lines[j]))) j--
    if (j >= 0 && /^\s*['"]use strict['"]\s*$/.test(lines[j])) bad.push(`${f}:${i + 1}`)
  }
}
assert.deepEqual(bad, [], "a line after \"use strict\" starts with ( [ or ` without a leading ;")
// the chip script really runs in a window-like context
const listeners = {}
const ctx = { document: { getElementById: () => null, readyState: "complete", addEventListener: () => {} }, window: { vibe: { onEvent: (cb) => { listeners.ev = cb } } }, setTimeout, clearTimeout, console }
ctx.window.document = ctx.document
vm.runInNewContext(fs.readFileSync(path.join(root, "renderer/tether.js"), "utf8"), ctx)
console.log(`PASS script start: ${files.length} files checked, renderer/tether.js loads`)
