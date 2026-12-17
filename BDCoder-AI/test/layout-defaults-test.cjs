"use strict"
// The running-commands chip sits right above the composer (in the layout, not
// floating over the chat text), and a first start uses the AMOLED theme.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8")
const html = read("renderer/index.html")
const chip = html.indexOf('id="bg-job"'), composer = html.search(/<div class="composer[^"]*" id="composer">/), messages = html.indexOf('id="messages"')
assert.ok(chip > messages && chip < composer, "chip is between the chat and the composer")
assert.ok(chip > html.indexOf('id="q-dock"') && chip > html.indexOf('id="todo-panel"'), "nothing else sits between the chip and the composer")
const css = read("renderer/polish.css")
assert.ok(/\.main > \.bg-job \{[^}]*position: relative;[^}]*top: auto;/.test(css), "chip is in the layout, not absolute over the chat")
assert.ok(css.includes(".main > .bg-job .bg-job-panel { top: auto; bottom: calc(100% + 8px)"), "its list opens upward")
assert.ok(read("renderer/theme.js").includes('localStorage.getItem("vibecoder.theme") || "amoled"'))
assert.ok(read("renderer/app/activity.js").includes('const DEFAULT_THEME = "amoled"'))
assert.ok(css.includes("@keyframes vc-chip-sweep") && /.main > .bg-job .bg-job-ico {[^}]*animation: vc-run-dot/.test(css), "chip is alive while commands run")
assert.ok(/prefers-reduced-motion[^}]*{[^}]*.main > .bg-job .bg-job-ico { animation: none; }/.test(css), "and still with reduced motion")
console.log("PASS layout defaults: shell chip fixed above the composer and alive while running, AMOLED theme on first start")
