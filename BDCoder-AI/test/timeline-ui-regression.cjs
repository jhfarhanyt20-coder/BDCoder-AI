"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const root = path.join(__dirname, "..")
const source = require("./renderer-app-source.cjs")()
const html = fs.readFileSync(path.join(root, "renderer/index.html"), "utf8")
const css = fs.readFileSync(path.join(root, "renderer/theme.css"), "utf8")
const start = source.indexOf("const TIMELINE_KEY =")
const end = source.indexOf("function timelineGroup(", start)
assert(start > 0 && end > start)
const saved = new Map()
const StepWords = require("../renderer/step-words.js")
const element = () => ({ parts: [], append(...x) { this.parts.push(...x) }, appendChild(c) { this.parts.push(c); return c }, get text() { return this.textContent ?? this.parts.map((p) => typeof p === "string" ? p : p.text).join("") } })
const context = vm.createContext({ StepWords, document: { createElement: element }, localStorage: { getItem: (key) => saved.get(key) || null } })
vm.runInContext(source.slice(start, end), context)
const prefs = () => JSON.parse(vm.runInContext("JSON.stringify(loadTimelinePreferences())", context))
for (const row of Object.values(prefs())) assert.deepEqual(row, { group: true, collapse: true })
saved.set("vibecoder.timelinePreferences", JSON.stringify({ shell: { group: false, collapse: false }, edits: { group: false } }))
assert.deepEqual(prefs().shell, { group: false, collapse: false })
assert.deepEqual(prefs().edits, { group: false, collapse: true })
assert.deepEqual(prefs().thinking, { group: true, collapse: true })
saved.set("vibecoder.timelinePreferences", "broken json")
assert.deepEqual(prefs().tools, { group: true, collapse: true })
for (const [tool, expected] of [["bash", "shell"], ["terminal", "shell"], ["shellOutput", "shell"], ["apply_patch", "edits"], ["multiedit", "edits"], ["patch", "edits"], ["subagent", "subagents"], ["read", "tools"]]) {
  assert.equal(vm.runInContext(`timelineCategory(${JSON.stringify(tool)})`, context), expected)
}
const summaryStart = source.indexOf("function updateTimelineGroup(")
const summaryEnd = source.indexOf("function appendTimeline(", summaryStart)
vm.runInContext(source.slice(summaryStart, summaryEnd), context)
const summary = (items, manual = false, initiallyCollapsed = true) => {
  const values = {}
  let collapsed = initiallyCollapsed
  const group = {
    dataset: manual ? { manualExpansion: "1" } : {},
    querySelector: (selector) => selector === ".used-list" ? { children: items.map((dataset) => ({ dataset })) } : {
      set textContent(value) { values[selector] = value },
      replaceChildren: (...parts) => { values[selector] = parts.map((p) => p.text).join(" · ") },
      setAttribute: (name, value) => { values[name] = value },
    },
    classList: { contains: () => collapsed, toggle: (name, value) => { values[name] = value; if (name === "collapsed") collapsed = value } },
  }
  context.group = group
  vm.runInContext("updateTimelineGroup(group)", context)
  return { values, collapsed }
}
const mixed = [
  { timelineItem: "thinking" },
  { timelineItem: "edits", timelineTool: "Edit", stepName: "edit", stepFile: "src/a.js" },
  { timelineItem: "shell", timelineTool: "Shell", stepName: "bash" },
  { timelineItem: "thinking" },
  { timelineItem: "tools", timelineTool: "Read", stepName: "read", stepFile: "src/b.js" },
  { timelineItem: "edits", timelineTool: "Edit", stepName: "edit", stepFile: "src/a.js" },
]
let result = summary(mixed)
// Steps stay visible (user-approved design): the group header counts steps and
// never auto-collapses; category "collapse" only closes each row's details.
assert.equal(result.values[".used-n"], "4 steps", "count tool calls, not thinking or duplicate labels")
assert.equal(result.values[".used-names"], "Edited a.js · Ran 1 command · Read b.js", "says what was done; the same file counts once")
assert.equal(result.values.solo, false)
assert.equal(summary(mixed, false, false).collapsed, false, "steps are not hidden automatically")
result = summary(mixed, true, false)
assert.equal(result.collapsed, false, "new activity must not collapse a manually opened group")
vm.runInContext("timelinePreferences.shell.collapse = false", context)
assert.equal(summary(mixed).values.collapsed, undefined, "a new step never folds or opens the group by itself")
assert.equal(summary([{ timelineItem: "thinking" }]).values.solo, true, "a single step needs no summary line")
assert(html.includes('id="timeline-preferences"'))
assert(source.includes("localStorage.setItem(TIMELINE_KEY, JSON.stringify(timelinePreferences))"))
assert(source.includes('appendTimeline(el, "thinking")'))
assert(source.includes('appendTimeline(el, "notices")'))
assert(source.includes('appendTimeline(el, "commentary")'))
const append = source.slice(source.indexOf("function appendTimeline("), source.indexOf("function refreshTimelinePreferences("))
assert(!append.includes("timelineCategory !=="), "mixed categories must share one group")
assert(source.includes("new ResizeObserver(updateJumpButton)"))
assert(source.includes("box.right - frame.left + 10"))
assert(css.includes(".main:not(.empty) #composer"))
assert(!css.includes("bottom: 150px;"))
console.log("PASS unified timeline: mixed tool/thinking summary, unique tool labels and counts, manual expansion, saved off settings, category isolation controls, live/history wiring and jump gutter")

// Thinking: live seconds counter, "Thought for Ns" when done, and the box follows new text.
{
  const thStart = source.indexOf("function finishThought(")
  const thEnd = source.indexOf("function addThought(", thStart)
  assert(thStart > 0 && thEnd > thStart, "thinking helpers exist")
  const timers = []
  const ctx2 = vm.createContext({ StepWords, setInterval: (fn) => { timers.push(fn); return timers.length }, clearInterval: () => {}, Date, document: { createElement: () => node() } })
  vm.runInContext(source.slice(thStart, thEnd), ctx2)
  function node() { return { textContent: "", setAttribute() {}, appendChild: (c) => c, after() {}, remove() {} } }
  const parts = { ".th-label": node(), ".th-dur": node() }
  const classes = new Set()
  const el = { querySelector: (s) => parts[s], classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } }
  ctx2.el = el
  vm.runInContext("startThoughtTimer(el, Date.now() - 3000)", ctx2)
  assert.equal(parts[".th-label"].textContent, "Thinking")
  assert.equal(parts[".th-dur"].textContent, "3s", "live counter")
  assert(classes.has("live"))
  vm.runInContext("finishThought(el, 7)", ctx2)
  assert.equal(parts[".th-label"].textContent, "Thought 7s")
  assert.equal(parts[".th-dur"].textContent, "")
  assert(!classes.has("live"))
  const body = { scrollHeight: 900, scrollTop: 100, clientHeight: 320, dataset: {} }
  ctx2.body = body
  vm.runInContext("followThought(body)", ctx2)
  assert.equal(body.scrollTop, 900, "follows the newest thinking text")
  body.scrollTop = 0; body.dataset.follow = "0"; body.scrollHeight = 1400
  vm.runInContext("followThought(body)", ctx2)
  assert.equal(body.scrollTop, 0, "does not jump while the user reads above")
  console.log("PASS thinking: live counter, 'Thought for Ns' label and auto-follow")
}

// The words of a step: the part of a command that does the work, short times, exit codes.
{
  const w = StepWords
  for (const [command, shown] of [
    ["cd D:\\BDPlayer; python a.py", "python a.py"],
    ['cd "D:\\my folder" && npm test', "npm test"],
    ['$py="C:\\Program Files\\Python\\python.exe"; & $py a.py', "python a.py"],
    ['& "C:\\Program Files\\Git\\git.exe" status', "git status"],
    ['$env:A="1"; node a.js', "node a.js"],
    ["$x = Get-Date; $x", "$x = Get-Date; $x"],
    ["cd D:\\only", "cd D:\\only"],
    ["Remove-Item a.txt; cd b", "Remove-Item a.txt; cd b"],
    ["", ""],
  ]) assert.equal(w.shortCommand(command), shown, command)
  assert.deepEqual([w.stepTime(76), w.stepTime(2300), w.stepTime(101900), w.stepTime(undefined), w.seconds(3700)], ["", "2.3s", "1m 42s", "", "1h 1m"])
  assert.equal(w.exitCode("boom\n[exit code 1. Not always an error]"), 1)
  assert.equal(w.exitCode("all good"), null)
  assert.deepEqual(w.summary([{ name: "grep" }, { name: "todowrite", label: "Plan" }, { name: "read", file: "a" }, { name: "read", file: "b" }]), [["Read", "2 files"], ["Searched", "1 time"], ["Used", "Plan"]])
  // the full command is never lost: it is the tooltip, and the row opens with it
  assert(source.includes("sub.title = full") && source.includes("body.textContent = String(input.command ?? input.cmd)"))
  // no name above the agent's words, and "Compacted" stays closed until it is clicked
  assert(source.includes('role === "user" ? "You" : ""'))
  assert(source.includes('<span class="ctxd-title">Compacted</span>') && !source.includes('if (complete) el.classList.add("open")'))
  // the live thought keeps its one moving line: a row as wide as its content leaves the line no room
  const polish = fs.readFileSync(path.join(root, "renderer/polish.css"), "utf8")
  assert(/\.steps-visible \.thought\.live \.thought-head \{ width: auto; \}/.test(polish))
  // one unbroken line beside all steps: it belongs to the list, no row draws a piece of its own
  assert(/> \.used-list \{ margin: 2px 0 4px 2px; padding: 0 0 0 14px; border-left: 1px solid var\(--border\); gap: 2px; \}/.test(polish))
  console.log("PASS step words: short commands, times, exit codes, summary line, quiet compaction")
}
