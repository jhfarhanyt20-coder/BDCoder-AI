"use strict"
// Answer styles: built-in Default / Concise / Detailed / Review, own styles as
// markdown files (personal and project), saved per chat, added to the system
// prompt only when chosen, app menu and CLI /style.
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-style-"))
process.env.BDCODER_HOME = home
const styles = require("../core/styles")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")

;(async () => {
  // built-in
  const ids = styles.listStyles({ home }).map((s) => s.id)
  assert.deepEqual(ids, ["default", "concise", "detailed", "review"])
  assert.equal(styles.systemText("default", { home }), "")
  assert.equal(styles.systemText("", { home }), "")
  assert.equal(styles.systemText("nope", { home }), "")
  assert.match(styles.systemText("concise", { home }), /^## Answer style: Concise\n/)
  assert.match(styles.systemText("review", { home }), /Tools, permissions and safety rules stay the same/)

  // own styles: personal, then project wins on the same id; front matter
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-style-proj-"))
  fs.mkdirSync(path.join(home, "styles"), { recursive: true })
  fs.mkdirSync(path.join(project, ".vibe", "styles"), { recursive: true })
  fs.writeFileSync(path.join(home, "styles", "Bangla First.md"), "---\nname: Bangla first\ndescription: Simple Bangla\n---\nWrite every answer in simple Bangla.\r\n")
  fs.writeFileSync(path.join(home, "styles", "team.md"), "Personal team text")
  fs.writeFileSync(path.join(project, ".vibe", "styles", "team.md"), "---\nname: Team\n---\nUse the team's checklist.")
  fs.writeFileSync(path.join(project, ".vibe", "styles", "empty.md"), "---\nname: Empty\n---\n")
  fs.writeFileSync(path.join(project, ".vibe", "styles", "notes.txt"), "ignored")
  const list = styles.listStyles({ home, dir: project })
  const byId = Object.fromEntries(list.map((s) => [s.id, s]))
  assert.equal(byId["bangla-first"].name, "Bangla first"); assert.equal(byId["bangla-first"].description, "Simple Bangla"); assert.equal(byId["bangla-first"].source, "user")
  assert.equal(byId.team.source, "project"); assert.equal(byId.team.text, "Use the team's checklist.")
  assert.equal(byId.empty, undefined, "an empty style is skipped"); assert.equal(byId.notes, undefined)
  assert.match(styles.systemText("bangla-first", { home, dir: project }), /simple Bangla/)
  // a long file is cut
  fs.writeFileSync(path.join(home, "styles", "long.md"), "x".repeat(10000))
  assert.equal(styles.findStyle("long", { home }).text.length, 4000)

  // saved on the session, in the system prompt, helpers follow
  const { createVibe } = require("../sdk")
  const vibe = createVibe({ permission: "ask" })
  const engine = vibe.engine
  const events = []
  engine.listeners.add((ev) => events.push(ev))
  const profile = engine.listProfiles()[0]
  const s = engine.createSession({ dir: project, profile: profile.id, title: "Style" })
  assert.equal(engine.outputStyleOf(engine.getSession(s.id)), "default")
  assert.equal(engine.outputStyleText(engine.getSession(s.id)), "", "default adds nothing")
  assert.equal(engine.getSession(s.id).outputStyle, undefined)
  assert.deepEqual(engine.setOutputStyle(s.id, "Concise"), { sessionId: s.id, style: "concise" })
  assert.equal(engine.getSession(s.id).outputStyle, "concise")
  assert.match(engine.outputStyleText(engine.getSession(s.id)), /Answer style: Concise/)
  assert.ok(events.some((e) => e.type === "style.changed" && e.style === "concise"))
  assert.match(engine.outputStyleText({ id: "child", parentId: s.id, dir: project }), /Concise/, "a helper follows its chat")
  engine.setOutputStyle(s.id, "team")
  assert.match(engine.outputStyleText(engine.getSession(s.id)), /team's checklist/)
  assert.throws(() => engine.setOutputStyle(s.id, "missing"), /Unknown answer style/)
  engine.setOutputStyle(s.id, "default")
  assert.equal(engine.getSession(s.id).outputStyle, undefined, "default removes it")
  // control routes (app + CLI + remote)
  const listed = await vibe.control.call("styles.list", { directory: project })
  assert.ok(listed.some((x) => x.id === "team" && x.preview && x.text === undefined))
  await vibe.control.call("session.style", { sessionId: s.id, style: "review" })
  assert.deepEqual(await vibe.control.call("session.style", { sessionId: s.id }), { sessionId: s.id, style: "review" })

  // the loop adds it to the system prompt
  assert.match(read("core/agent/loop.js"), /engine\.outputStyleText\(session\)/)
  // app: menu in the composer + IPC; CLI: /style
  const html = read("renderer/index.html")
  for (const id of ["btn-style", "style-menu", "style-items", "style-label"]) assert.ok(html.includes(`id="${id}"`), id)
  assert.match(read("electron/backend.cjs"), /"stylesList","sessionStyle"/)
  assert.match(read("cli/chat.js"), /case "style": \{/)
  assert.match(read("cli/chat.js"), /\/style \[id\]/)
  console.log("PASS output-style: built-in styles, own .md styles (personal + project), saved per chat, system prompt, control routes, app menu + CLI /style")
  process.exit(0)
})().catch((e) => { console.error("FAIL output-style\n", e); process.exit(1) })
