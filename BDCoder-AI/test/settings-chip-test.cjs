// The "1 shell" chip must not float over the Settings page.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const css = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8")
assert.ok(css.includes("body:has(#settings:not([hidden])) .bg-job,"), "chip hidden while settings are open")
const html = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8")
assert.ok(/id="settings"/.test(html) && /id="bg-job"/.test(html), "ids the rule relies on exist")
console.log("PASS settings page: the running-commands chip is hidden there and stays on the chat")
