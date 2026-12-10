"use strict"
// New-session offer: the agent asks "New session / Do it here"; only the
// user's pick starts a new chat in the same folder, which leaves a note in the
// first chat when it ends. Also the grouped sidebar and the Settings order.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-side-"))
process.env.BDCODER_HOME = home
const tools = require("../core/tools")
const { DEFAULT_RULES, decide } = require("../core/perm/rules")
const { createVibe } = require("../sdk")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8")

const tool = tools.ALL.find((t) => t.name === "new_session")
assert.ok(tool, "new_session tool exists")
assert.ok(/New session/.test(tool.description) && /Do it here/.test(tool.description))
assert.equal(decide(DEFAULT_RULES, "new_session", "Anything"), "allow", "the card is the question: no second prompt")
assert.ok(read("core/subagents/index.js").includes('tool.name !== "new_session"'), "helpers never open sessions")

;(async () => {
  const vibe = createVibe({ permission: "ask" })
  const engine = vibe.engine
  const events = []
  engine.listeners.add((ev) => events.push(ev))
  try {
    const ready = engine.listProfiles().find((p) => !p.group) || engine.listProfiles()[0]
    const parent = engine.createSession({ dir: home, profile: ready.id, title: "Main work" })
    const ctx = (pick) => ({
      session: parent,
      engine: Object.assign(Object.create(engine), {
        askQuestions: async ({ questions }) => {
          assert.equal(questions[0].options.map((o) => o.label).join("|"), "New session|Do it here")
          return pick === null ? null : [[pick]]
        },
        startSideSession: (o) => engine.startSideSession(o),
      }),
    })
    const before = engine.listSessions({}).length
    // "Do it here" and closing the card start nothing
    assert.match(await tool.run({ title: "Docs", brief: "Write docs" }, ctx("Do it here")), /Do the task here/)
    assert.match(await tool.run({ title: "Docs", brief: "Write docs" }, ctx(null)), /Do the task here/)
    assert.equal(engine.listSessions({}).length, before)
    // a helper chat cannot offer it
    await assert.rejects(tool.run({ title: "x", brief: "y" }, { ...ctx("New session"), session: { ...parent, parentId: "p" } }), /helper cannot/)

    // "New session": a new chat, same folder, the brief as its first message
    const out = await tool.run({ title: "Write the README", brief: "Write README.md for this folder. Done = file exists.", reason: "Unrelated to the current work" }, ctx("New session"))
    assert.match(out, /Started the new session "Write the README"/)
    const child = engine.listSessions({}).find((s) => s.title === "Write the README")
    assert.ok(child, "new chat is listed in the sidebar")
    const full = engine.getSession(child.id)
    assert.equal(full.dir, parent.dir)
    assert.equal(full.sideOf.id, parent.id)
    assert.ok(events.some((e) => e.type === "side.created" && e.sessionId === parent.id && e.childId === child.id))
    assert.ok(events.some((e) => e.type === "side.started" && e.sessionId === child.id))
    // it ends (here: no model key, so it fails) and the first chat gets the note
    const until = Date.now() + 15000
    while (!events.some((e) => e.type === "side.finished") && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    const fin = events.find((e) => e.type === "side.finished")
    assert.ok(fin && fin.sessionId === parent.id && fin.childId === child.id && /ok|failed/.test(fin.status))
    assert.equal(engine.getSession(parent.id).sideNotes.at(-1).id, child.id)

    // the card answers on one click (no typed answer)
    const forms = require("../core/forms")
    const quick = forms.formPayload("s", "f", forms.normalizeQuestions([{ question: "New?", quick: true, options: [{ label: "New session" }, { label: "Do it here" }] }]))
    assert.equal(quick.fields[0].quick, true)
    assert.equal(quick.fields[0].custom, false)
    assert.equal(forms.formPayload("s", "f", forms.normalizeQuestions([{ question: "Plain?" }])).fields[0].custom, true, "other questions unchanged")
    assert.ok(read("renderer/app/activity.js").includes("el.vcQuickSubmit"))
    // the note comes back when the first chat is opened again
    assert.ok(read("electron/backend.cjs").includes('"sideNotes"') && read("electron/preload.cjs").includes('sideNotes: call("sideNotes")'))
    // app + CLI wiring
    assert.ok(read("electron/backend.cjs").includes('case "side.started"'))
    assert.ok(read("cli/ui.js").includes('case "side.finished"') && read("cli/chat.js").includes('"side.created"'))

    // sidebar: chats under their folder, pinned block, one shared workspace opener
    const html = read("renderer/index.html")
    assert.ok(html.includes('<script src="sidebar-groups.js"></script>'))
    const sg = read("renderer/sidebar-groups.js")
    for (const k of ["afterWorkspaces", "afterSessions", "pinned-block", "openChatIn", "side.finished"]) assert.ok(sg.includes(k), k)
    assert.ok(read("renderer/app/models.js").includes("async function selectWorkspace(ws)"))
    assert.ok(read("renderer/app.js").includes("window.vcSidebar.afterSessions()"))
    // Browser Use: the built-in browser is shown, dead/duplicate cards are not
    const bu = html.slice(html.indexOf('data-page="browser-use" hidden'), html.indexOf('data-page="computer-use" hidden'))
    assert.ok(bu.includes("Built-in browser") && bu.includes("Fetch a page"))
    assert.ok(!bu.includes("Third-party desktop browser"), "dead card removed")
    assert.ok(bu.includes('id="browser-mcp-card" hidden') && bu.includes('id="btn-browser-install"'), "Playwright hidden here but kept")
    assert.ok(!/Search the web[\s\S]{0,300}always on/.test(bu), "no false always-on search claim")
    // the open folder's chat list survives a rebuild of the folder list (it sat inside it)
    assert.ok(read("renderer/app/models.js").includes("window.vcSidebar.beforeWorkspaces()"))
    assert.ok(sg.includes("const blockRef = $(\"project-block\")") && sg.includes("function parkBlock()"))
    // drag-drop and paste attach: paths come from the preload, never from the page
    const acc = read("renderer/app/account.js")
    assert.ok(acc.includes("async function attachFileList(files)") && acc.includes('addEventListener("drop"') && acc.includes('addEventListener("paste"'))
    assert.ok(read("electron/preload.cjs").includes("webUtils.getPathForFile") && read("electron/backend.cjs").includes("dropAttachments: async"))
    // several chats picked with Ctrl/Shift + click, deleted from the right-click menu after one confirm
    for (const k of ["e.ctrlKey || e.metaKey", "e.shiftKey && lastPicked", 'addEventListener("contextmenu"', "async function deletePicked()", "vibe.deleteSession({ sessionID: id", "showConfirm("]) assert.ok(sg.includes(k), k)
    // Settings: App Updates is the last tab
    const nav = html.slice(html.indexOf('class="nav-scroll"'), html.indexOf('class="nav-bottom"'))
    const items = [...nav.matchAll(/data-page="([^"]+)"/g)].map((m) => m[1])
    assert.equal(items.at(-1), "app-updates")
    assert.equal(items.filter((x) => x === "app-updates").length, 1)
    console.log("PASS side sessions: offer card, new chat on pick, note back, grouped sidebar, updates tab last")
  } finally {
    await new Promise((r) => setTimeout(r, 200))
    fs.rmSync(home, { recursive: true, force: true })
    process.exit(0)
  }
})().catch((e) => { console.error(e); process.exit(1) })
