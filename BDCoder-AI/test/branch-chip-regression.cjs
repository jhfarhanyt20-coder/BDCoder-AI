"use strict"
// The composer's git branch chip must show a real branch name — never
// "[object Object]" — and stay hidden outside a git repository.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const source = require("./renderer-app-source.cjs")()
const start = source.indexOf("function hideBranchChip()")
const end = source.indexOf("/* Git subcommands that only READ the repo")
assert(start > 0 && end > start, "branch chip functions exist")

async function run(answer) {
  const chip = { hidden: true }
  const label = { textContent: "" }
  const calls = []
  const context = vm.createContext({
    projectDir: "C:\\work\\app",
    $: (id) => (id === "chip-branch" ? chip : label),
    vibe: { gitBranch: async (arg) => { calls.push(arg); return answer } },
  })
  vm.runInContext(source.slice(start, end), context)
  await vm.runInContext("showBranchChip()", context)
  return { chip, label, calls }
}

;(async () => {
  let r = await run({ ok: true, data: { branch: "main" } })
  assert.equal(r.label.textContent, "main")
  assert.equal(r.chip.hidden, false)
  assert.equal(JSON.stringify(r.calls[0]), JSON.stringify({ directory: "C:\\work\\app" }), "the folder is sent as { directory }")

  r = await run({ ok: true, data: { branch: null } })
  assert.equal(r.chip.hidden, true, "not a git repo: no chip")
  assert.equal(r.label.textContent, "")

  r = await run({ ok: true, data: "feature/login" })
  assert.equal(r.label.textContent, "feature/login", "older plain-string answers still work")

  r = await run({ ok: false, error: "boom" })
  assert.equal(r.chip.hidden, true)

  r = await run({ ok: true, data: { branch: { nested: true } } })
  assert.equal(r.chip.hidden, true, "never prints an object")

  // The chip follows the selected folder: an answer for a folder the user
  // already left is dropped, and with no folder there is no chip.
  {
    const chip = { hidden: false }
    const label = { textContent: "old" }
    let release
    const context = vm.createContext({
      projectDir: "C:\\a",
      $: (id) => (id === "chip-branch" ? chip : label),
      vibe: { gitBranch: (arg) => arg.directory === "C:\\a" ? new Promise((r) => { release = r }) : Promise.resolve({ ok: true, data: { branch: null } }) },
    })
    vm.runInContext(source.slice(start, end), context)
    const slow = vm.runInContext("showBranchChip()", context)
    vm.runInContext("projectDir = 'C:\\\\b'", context)
    await vm.runInContext("showBranchChip()", context)
    assert.equal(chip.hidden, true, "folder b is not a repo")
    release({ ok: true, data: { branch: "main" } })
    await slow
    assert.equal(chip.hidden, true, "the late answer for folder a is dropped")
    vm.runInContext("projectDir = null; syncBranchChip()", context)
    assert.equal(chip.hidden, true, "no folder: no chip")
  }
  const models = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "models.js"), "utf8")
  assert.match(models, /async function selectWorkspace[\s\S]{0,600}syncBranchChip\(\)/, "picking a folder shows its branch")
  assert.match(models, /async function addWorkspace[\s\S]{0,900}syncBranchChip\(\)/, "adding a folder shows its branch")

  const backend = fs.readFileSync(path.join(__dirname, "..", "electron", "backend.cjs"), "utf8")
  assert.match(backend, /read \.git\/HEAD/, "branch is found even when git is not on PATH")
  console.log("PASS branch chip: real branch name, hidden outside git, no [object Object], works without git on PATH, follows the selected folder")
})().catch((e) => { console.error(e); process.exit(1) })
