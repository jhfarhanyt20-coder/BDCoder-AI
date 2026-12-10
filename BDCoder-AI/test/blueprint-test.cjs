// Blueprint (hard plan mode): plan_enter / plan_exit tools, read-only
// enforcement in the engine, the plan card (Approve & run / Keep planning),
// the mode saved on the session, and the app chip + CLI /plan.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { createVibe } = require("../sdk")
const tools = require("../core/tools")
const blueprint = require("../core/perm/blueprint")
const forms = require("../core/forms")

const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-blueprint-"))
process.env.BDCODER_HOME = home

// tools are registered after the existing ones, in a stable order
const names = tools.ALL.map((t) => t.name)
assert.ok(names.indexOf("plan_enter") > names.indexOf("new_session"), "plan tools come after new_session")
assert.strictEqual(names.indexOf("plan_exit"), names.indexOf("plan_enter") + 1)

// the policy: reads pass, changes are refused, helpers only read-only
for (const t of ["read", "grep", "glob", "list", "webfetch", "todowrite", "question", "playbook", "memory", "browser.snapshot", "plan_exit"]) assert.strictEqual(blueprint.refusal(t), "", `${t} works in plan mode`)
for (const t of ["write", "edit", "multiedit", "apply_patch", "bash", "shellInput", "browser.click", "browser.fill", "browser.navigate", "computer_click", "github", "facebook", "new_session", "crewMerge", "video_generate"]) assert.match(blueprint.refusal(t), /plan mode/, `${t} is refused in plan mode`)
const agents = require("../core/agents")
const getAgent = (id) => agents.BUILTIN.find((a) => a.id === id)
assert.strictEqual(blueprint.refusal("subagent", { agent: "explore" }, { getAgent }), "", "Scout may help")
assert.match(blueprint.refusal("subagent", { agent: "general" }, { getAgent }), /read-only helpers/)
assert.strictEqual(blueprint.refusal("subagent", { type: "read" }), "")
assert.match(blueprint.refusal("subagent", { type: "write" }), /read-only helpers/)

// forms keep a markdown detail with its newlines
const q = forms.normalizeQuestions([{ header: "Plan ready", question: "ok?", quick: true, detail: "# Goal\n- step 1\n- step 2", options: [{ label: "Approve & run" }, { label: "Keep planning" }] }])
assert.strictEqual(q[0].detail, "# Goal\n- step 1\n- step 2")
assert.strictEqual(forms.formPayload("s", "f", q).fields[0].detail, q[0].detail)

;(async () => {
  const vibe = createVibe({ permission: "ask" })
  const engine = vibe.engine
  const events = []
  engine.listeners.add((ev) => events.push(ev))
  try {
    const ready = engine.listProfiles().find((p) => !p.group) || engine.listProfiles()[0]
    const s = engine.createSession({ dir: home, profile: ready.id, title: "Plan work" })
    const enter = tools.byName("plan_enter")
    const exit = tools.byName("plan_exit")
    const ctx = (signal = new AbortController().signal) => ({ cwd: home, session: engine.getSession(s.id), engine, signal, emit: (ev) => engine._emit(s.id, ev), stats: {} })

    // no extra permission prompt for the plan tools themselves
    const asked = []
    const ask = engine._ask(engine.getSession(s.id), new AbortController().signal, (ev) => { if (ev.type === "permission.ask") asked.push(ev) })
    assert.strictEqual(await ask({ tool: "plan_enter", subject: "" }), true)
    assert.strictEqual(await ask({ tool: "plan_exit", subject: "" }), true)
    assert.strictEqual(asked.length, 0)

    // plan_enter turns it on, saved on the session, with an event
    assert.match(await enter.run({ reason: "big change" }, ctx()), /plan mode\) is on/)
    assert.strictEqual(engine.getSession(s.id).planMode, true)
    assert.ok(events.some((e) => e.type === "plan.mode" && e.on === true && e.sessionId === s.id))
    assert.match(engine.planModeText(engine.getSession(s.id)), /Blueprint \(plan mode\) is ON/)
    // the engine refuses changes, even in Full Access
    engine.setAccessMode(s.id, "full")
    assert.match(engine.planRefusal(engine.getSession(s.id), "write", {}), /Nothing was changed/)
    assert.strictEqual(engine.planRefusal(engine.getSession(s.id), "read", {}), "")
    // a helper of this chat is held to it too
    assert.match(engine.planRefusal({ id: "child", parentId: s.id, dir: home }, "edit", {}), /plan mode/)
    engine.setAccessMode(s.id, "ask")

    // the loop refuses a write before any permission prompt
    const { runLoop } = require("../core/agent/loop")
    assert.ok(typeof runLoop === "function")
    assert.match(read("core/agent/loop.js"), /const planNo = planRefusal\(tool\.name, call\.args\)/)
    assert.match(read("core/agent/loop.js"), /const planNo = planRefusal\(tool\.name, c\.args\)/)

    // plan_exit: Keep planning stays in plan mode
    const pending = exit.run({ title: "Refactor", plan: "# Goal\n1. step" }, ctx())
    await new Promise((r) => setTimeout(r, 20))
    let form = engine.listForms(s.id).at(-1)
    assert.ok(form, "plan card is shown")
    assert.strictEqual(form.fields[0].quick, true, "one-click card")
    assert.strictEqual(form.fields[0].detail, "# Goal\n1. step", "the plan is on the card")
    assert.deepStrictEqual(form.fields[0].options.map((o) => o.label), ["Approve & run", "Keep planning"])
    engine.replyForm(form.id, { q0: ["Keep planning"] })
    assert.match(await pending, /stays on/)
    assert.strictEqual(engine.getSession(s.id).planMode, true)

    // plan_exit: Approve & run leaves plan mode
    const pending2 = exit.run({ title: "Refactor", plan: "# Goal\n1. step\n2. test" }, ctx())
    await new Promise((r) => setTimeout(r, 20))
    form = engine.listForms(s.id).at(-1)
    engine.replyForm(form.id, { q0: ["Approve & run"] })
    assert.match(await pending2, /approved the plan/)
    assert.strictEqual(engine.getSession(s.id).planMode, undefined, "plan mode off after approval")
    assert.ok(events.some((e) => e.type === "plan.mode" && e.on === false && e.by === "approve"))

    // a helper cannot switch plan mode
    await assert.rejects(async () => enter.run({}, { ...ctx(), session: { id: "x", parentId: s.id } }), /helper/)

    // SDK + control: read and set
    assert.deepStrictEqual(await vibe.session.planMode(s.id), { sessionId: s.id, planMode: false })
    await vibe.session.planMode(s.id, true)
    assert.strictEqual((await vibe.control.call("session.plan", { sessionId: s.id })).planMode, true)
    await vibe.control.call("session.plan", { sessionId: s.id, on: false })
    assert.strictEqual(engine.getSession(s.id).planMode, undefined)

    // app: chip in the composer, IPC, live event; CLI: /plan, status label, plan text
    assert.match(read("renderer/index.html"), /id="btn-plan"/)
    // plan mode is chosen in the permission menu (not a separate button)
    assert.match(read("renderer/index.html"), /data-access="plan"/)
    assert.ok(read("renderer/app/account.js").includes('if (item.dataset.access === "plan") return togglePlanMode(true)'))
    assert.match(read("renderer/app/account.js"), /function togglePlanMode/)
    assert.match(read("renderer/app/live-events.js"), /type === "plan\.mode"/)
    assert.match(read("renderer/app/activity.js"), /q-detail/)
    assert.match(read("electron/preload.cjs"), /planMode: call\("planMode"\)/)
    assert.match(read("electron/backend.cjs"), /planMode: async/)
    assert.match(read("cli/chat.js"), /case "plan": \{/)
    assert.match(read("cli/screen.js"), /Plan mode · /)
    assert.match(read("cli/ui.js"), /case "plan\.mode":/)
    assert.match(read("cli/ui.js"), /q\.detail/)
    console.log("PASS blueprint: plan_enter/plan_exit, read-only enforced in the engine, plan card approve/keep, saved on the session, app chip + CLI /plan")
    process.exit(0)
  } catch (e) {
    console.error(e)
    process.exit(1)
  }
})()
