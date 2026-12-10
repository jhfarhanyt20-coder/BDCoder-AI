"use strict"
// Schedules: when a schedule runs next, catch-up of missed runs, one run at a
// time, one-time schedules, the Facebook post approval and its scope, the
// YouTube kind that is not runnable yet, and the app wiring (IPC, page, hub).
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const sch = require("../core/schedules")
const { Engine } = require("../core/engine")

const root = path.join(__dirname, "..")
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n")
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
let passed = 0
const ok = (name) => { passed++; console.log(`PASS schedules: ${name}`) }

;(async () => {
  /* ---------- nextRun ---------- */
  // daily: later today, or tomorrow when the time has passed; month and year ends
  assert.equal(sch.nextRun({ when: { type: "daily", time: "09:00" } }, local(2026, 12, 1, 8, 0)), local(2026, 12, 1, 9, 0))
  assert.equal(sch.nextRun({ when: { type: "daily", time: "09:00" } }, local(2026, 12, 1, 9, 0)), local(2026, 12, 2, 9, 0), "strictly after: the same minute is the next day")
  assert.equal(sch.nextRun({ when: { type: "daily", time: "09:00" } }, local(2026, 12, 31, 10, 0)), local(2027, 1, 1, 9, 0))
  assert.equal(sch.nextRun({ when: { type: "daily", time: "23:30" } }, local(2028, 2, 28, 23, 45)), local(2028, 2, 29, 23, 30), "leap day")
  ok("daily, including month, year and leap-day edges")

  // weekly: 2026-12-04 is a Friday; Mon/Wed wraps to next Monday
  assert.equal(new Date(local(2026, 12, 4)).getDay(), 5)
  const weekly = { when: { type: "weekly", days: [1, 3], time: "18:30" } }
  assert.equal(sch.nextRun(weekly, local(2026, 12, 4, 12, 0)), local(2026, 12, 7, 18, 30), "Friday -> next Monday")
  assert.equal(sch.nextRun(weekly, local(2026, 12, 7, 18, 30)), local(2026, 12, 9, 18, 30), "Monday after the time -> Wednesday")
  assert.equal(sch.nextRun(weekly, local(2026, 12, 9, 19, 0)), local(2026, 12, 14, 18, 30), "Wednesday evening wraps a week")
  assert.equal(sch.nextRun({ when: { type: "weekly", days: [0], time: "08:00" } }, local(2026, 12, 27, 7, 0)), local(2026, 12, 27, 8, 0), "Sunday the same day")
  assert.deepEqual(sch.parseDays("mon,wed"), [1, 3])
  assert.deepEqual(sch.parseDays(["sun", "sat", "sun"]), [0, 6])
  assert.throws(() => sch.parseDays("funday"), /Unknown day/)
  ok("weekly, with wrap-around")

  // interval: every N hours from its start
  const start = Date.UTC(2026, 11, 1, 0, 0)
  const every = { when: { type: "interval", hours: 3, startAt: new Date(start).toISOString() } }
  assert.equal(sch.nextRun(every, start - 1), start)
  assert.equal(sch.nextRun(every, start), start + 3 * 3600000)
  assert.equal(sch.nextRun(every, start + 7 * 3600000), start + 9 * 3600000)
  assert.throws(() => sch.normalizeWhen({ type: "interval", hours: 0 }), /1 or more/)
  ok("every N hours")

  // once: in the future it runs once; in the past never again
  const future = { when: { type: "once", at: new Date(local(2027, 1, 5, 9, 0)).toISOString() } }
  assert.equal(sch.nextRun(future, local(2026, 12, 1)), local(2027, 1, 5, 9, 0))
  assert.equal(sch.nextRun(future, local(2027, 1, 5, 9, 1)), null, "once in the past -> null")
  assert.throws(() => sch.normalize({ name: "x", dir: root, prompt: "p", when: { type: "once", at: new Date(Date.now() - 60000).toISOString() } }), /in the past/)
  ok("once in the future and in the past")

  assert.equal(sch.describeWhen({ type: "daily", time: "09:00" }), "Every day at 9:00")
  assert.equal(sch.describeWhen({ type: "weekly", days: [1, 3], time: "18:30" }), "Every Mon, Wed at 18:30")
  assert.equal(sch.describeWhen({ type: "weekly", days: [1, 2, 3, 4, 5], time: "07:05" }), "Every weekday at 7:05")
  assert.equal(sch.describeWhen({ type: "interval", hours: 1 }), "Every hour")
  assert.equal(sch.describeWhen({ type: "interval", hours: 6 }), "Every 6 hours")
  assert.match(sch.describeWhen({ type: "once", at: new Date(local(2026, 12, 5, 9, 0)).toISOString() }), /^Once on 5 Dec 2026 at 9:00$/)
  ok("plain words for when it runs")

  /* ---------- store + scheduler ---------- */
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-schedules-"))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-schedules-project-"))
  const store = new sch.ScheduleStore(home)
  let clock = local(2026, 12, 1, 8, 0)
  const calls = []
  let release = null
  const execute = (s, o) => { calls.push({ id: s.id, ...o }); return release ? new Promise((r) => { const prev = release; release = () => { prev(); r({ status: "ok", sessionId: "ses_0", summary: "done" }) } }) : Promise.resolve({ status: "ok", sessionId: "ses_1", summary: "all good" }) }
  const scheduler = sch.createScheduler({ store, execute, now: () => clock })

  // Missed runs while the app was closed: run once, marked late, not once per slot.
  const daily = store.save({ name: "Daily", kind: "task", dir: project, prompt: "check", when: { type: "daily", time: "09:00" } }, { now: clock })
  assert.equal(daily.nextRunAt, local(2026, 12, 1, 9, 0))
  clock = local(2026, 12, 5, 12, 0) // four days closed
  await Promise.all(scheduler.tick())
  assert.equal(calls.length, 1, "four missed days run once")
  assert.equal(calls[0].late, true)
  let saved = store.get(daily.id)
  assert.equal(saved.lastRun.status, "ok")
  assert.equal(saved.lastRun.late, true)
  assert.equal(saved.lastRun.sessionId, "ses_1")
  assert.equal(saved.nextRunAt, local(2026, 12, 6, 9, 0), "next slot after now, missed ones dropped")
  await Promise.all(scheduler.tick())
  assert.equal(calls.length, 1, "nothing due until the next slot")
  ok("missed runs catch up once, marked late")

  // Never two copies at once: a slow run keeps the next slot from starting.
  calls.length = 0
  let finish
  release = () => {}
  const slowExec = (s, o) => { calls.push({ id: s.id, ...o }); return new Promise((r) => { finish = () => r({ status: "ok", sessionId: "ses_2", summary: "slow" }) }) }
  const slow = sch.createScheduler({ store, execute: slowExec, now: () => clock })
  clock = local(2026, 12, 6, 9, 0, 0) + 1000
  const first = slow.tick()
  assert.equal(first.length, 1)
  assert.equal(slow.tick().length, 0, "same tick again starts nothing")
  assert.throws(() => slow.runNow(daily.id), /already running/)
  // a second engine (another window / the CLI) sees the lock
  const other = sch.createScheduler({ store, execute: slowExec, now: () => clock })
  store.update(daily.id, (x) => { x.nextRunAt = clock - 1 })
  assert.equal(other.tick().length, 0, "another scheduler does not start it while it runs")
  // its own next slot while still busy is recorded as skipped
  assert.equal(slow.tick().length, 0)
  saved = store.get(daily.id)
  assert.equal(saved.lastRun.status, "skipped")
  assert.ok(saved.nextRunAt > clock)
  assert.equal(calls.length, 1, "started once")
  finish()
  await Promise.all(first)
  assert.equal(store.get(daily.id).lastRun.status, "ok")
  assert.equal(slow.isRunning(daily.id), false)
  assert.ok(!fs.existsSync(path.join(home, "schedules-running", `${daily.id}.lock`)), "lock released")
  release = null
  ok("no double start (same process, second scheduler, busy slot skipped)")

  // One-time schedules switch themselves off after running.
  calls.length = 0
  clock = local(2026, 12, 7, 8, 0)
  const once = store.save({ name: "Once", kind: "task", dir: project, prompt: "once", when: { type: "once", at: new Date(local(2026, 12, 7, 9, 0)).toISOString() } }, { now: clock })
  clock = local(2026, 12, 7, 9, 0) + 5000
  await Promise.all(scheduler.tick())
  saved = store.get(once.id)
  assert.equal(saved.enabled, false)
  assert.equal(saved.nextRunAt, null)
  assert.equal(saved.lastRun.status, "ok")
  assert.equal(saved.lastRun.late, undefined, "5 s after its time is not late")
  await Promise.all(scheduler.tick())
  assert.equal(calls.filter((c) => c.id === once.id).length, 1)
  assert.throws(() => store.setEnabled(once.id, true, clock), /in the past/)
  ok("one-time schedule disables itself")

  // Run now; history keeps the last 20; failures from execute are recorded.
  const failing = sch.createScheduler({ store, execute: async () => { throw new Error("boom") }, now: () => clock })
  const entry = await failing.runNow(daily.id)
  assert.equal(entry.status, "failed")
  assert.equal(entry.manual, true)
  assert.match(entry.summary, /boom/)
  for (let i = 0; i < 25; i++) await failing.runNow(daily.id)
  assert.equal(store.history(daily.id).length, sch.HISTORY_MAX)
  ok("run now and a 20-run history")

  /* ---------- Facebook approval ---------- */
  fs.writeFileSync(path.join(project, "a.png"), "x")
  const fbInput = { name: "Post", kind: "facebook_post", dir: project, when: { type: "daily", time: "10:00" }, facebook: { pageId: "12345", pageName: "My Page", message: "Hello\r\nworld ", images: [] } }
  const unapproved = store.save(fbInput, { now: clock })
  assert.equal(unapproved.facebook.approvedHash, undefined)
  const forged = store.save({ ...fbInput, id: unapproved.id, facebook: { ...fbInput.facebook, approvedHash: sch.approvalHash(fbInput.facebook), approvedAt: "x" } }, { now: clock })
  assert.equal(forged.facebook.approvedHash, undefined, "a caller cannot set the approval itself")
  const fbOn = { facebook: { connected: () => true } }
  assert.match(sch.runBlocker(forged, { connectors: fbOn }), /not approved/)
  const approved = store.save({ ...fbInput, id: unapproved.id }, { approve: true, now: clock })
  assert.equal(approved.facebook.approvedHash, sch.approvalHash(approved.facebook))
  assert.equal(sch.runBlocker(approved, { connectors: fbOn }), "", "hash matches: runnable")
  assert.match(sch.runBlocker(approved, { connectors: { facebook: { connected: () => false } } }), /not connected/)
  // the same post saved again keeps its approval; a changed one loses it
  assert.equal(store.save({ ...fbInput, id: approved.id, name: "Renamed" }, { now: clock }).facebook.approvedHash, approved.facebook.approvedHash)
  const edited = store.save({ ...fbInput, id: approved.id, facebook: { ...fbInput.facebook, message: "Other text" } }, { now: clock })
  assert.equal(edited.facebook.approvedHash, undefined, "a changed post needs a new approval")
  // a hand-edited file (hash no longer matches) is refused
  const tampered = { ...approved, facebook: { ...approved.facebook, pageId: "999" } }
  assert.match(sch.runBlocker(tampered, { connectors: fbOn }), /changed after you approved/)
  assert.throws(() => sch.normalize({ ...fbInput, facebook: { ...fbInput.facebook, images: ["../outside.png"] } }), /inside the project/)
  ok("approval hash match and mismatch")

  // The grant: that Page, that exact text, once.
  const grant = sch.facebookGrant(approved)
  assert.equal(sch.grantAllows(grant, { action: "post", page: "999", message: "Hello\nworld" }), false, "other Page")
  assert.equal(sch.grantAllows(grant, { action: "post", page: "12345", message: "Hello world!" }), false, "other text")
  assert.equal(sch.grantAllows(grant, { action: "post", page: "12345", message: "Hello\nworld", scheduled: true }), false, "a Facebook-scheduled post is not this one")
  assert.equal(sch.grantAllows(grant, { action: "post", page: "12345", message: "Hello\nworld", link: "https://x.test" }), false, "added link")
  assert.equal(sch.grantAllows(grant, { action: "post", page: "12345", message: "Hello\r\nworld" }), true)
  assert.equal(sch.grantAllows(grant, { action: "post", page: "12345", message: "Hello\nworld" }), false, "only once")
  const withImage = sch.facebookGrant({ ...approved, facebook: { ...approved.facebook, images: ["a.png"] } })
  assert.equal(sch.grantAllows(withImage, { action: "post", page: "12345", message: "Hello\nworld" }), false, "images expected, not a text post")
  assert.equal(sch.grantAllows(withImage, { action: "photo", page: "12345", file: path.join(project, "b.png"), caption: "Hello\nworld" }), false, "other image")
  assert.equal(sch.grantAllows(withImage, { action: "photo", page: "12345", file: path.join(project, "a.png"), caption: "Hello\nworld" }), true)
  assert.equal(sch.grantAllows(withImage, { action: "photo", page: "12345", file: path.join(project, "a.png"), caption: "" }), false, "each image once")
  ok("the grant covers only the approved post")

  // In the engine: auto-approved only in that run's session; anything else still asks.
  const engine = new Engine({ home })
  const signal = new AbortController().signal
  const asked = []
  const emit = (ev) => { if (ev.type === "permission.ask") asked.push(ev) }
  const settle = (p) => Promise.race([Promise.resolve(p), new Promise((r) => setTimeout(() => r("waiting"), 50))])
  const runSession = { id: "ses_aa01", rules: [] }
  const otherSession = { id: "ses_aa02", rules: [], fullAccess: true }
  engine.scheduleGrants.set(runSession.id, sch.facebookGrant(approved))
  const fbAsk = (page, message) => ({ tool: "facebook", subject: "Allow the agent to publish a post now?", neverPersist: true, forceAsk: true, critical: true, facebook: { action: "post", page, message } })
  assert.equal(await settle(engine._ask(otherSession, signal, emit)(fbAsk("12345", "Hello\nworld"))), "waiting", "another chat (even Full Access) still asks")
  assert.equal(await settle(engine._ask(runSession, signal, emit)(fbAsk("12345", "Changed"))), "waiting", "a different post still asks")
  assert.equal(await settle(engine._ask(runSession, signal, emit)(fbAsk("12345", "Hello\nworld"))), true, "the approved post goes through")
  assert.equal(await settle(engine._ask(runSession, signal, emit)({ tool: "facebook", subject: "send a message", critical: true, forceAsk: true, neverPersist: true })), "waiting", "other critical prompts wait")
  const child = { id: "ses_aa03", parentId: runSession.id, rules: [] }
  assert.equal(await settle(engine._ask(child, signal, emit, runSession)(fbAsk("12345", "Hello\nworld"))), "waiting", "a helper does not inherit the approval")
  assert.equal(asked.length, 4)
  for (const id of [...engine.pending.keys()]) engine.replyPermission(id, "deny")
  ok("engine approves only that run's matching Facebook post")

  /* ---------- engine run (model replaced by a fake turn) ---------- */
  const profile = engine.listProfiles()[0].id
  const seen = []
  engine.on((ev) => { if (String(ev.type).startsWith("schedule.")) seen.push(ev) })
  engine.prompt = async function* (id, text) {
    const s = engine.getSession(id)
    assert.equal(s.fullAccess, true, "Full Access applied")
    assert.equal(s.title, "⏰ Nightly")
    assert.equal(text, "tidy up")
    yield { type: "text.delta", delta: "Tidied 3 files.", sessionId: id }
    yield { type: "done", reason: "stop", sessionId: id }
  }
  const nightly = engine.scheduleSave({ name: "Nightly", kind: "task", dir: project, model: profile, access: "full", prompt: "tidy up", when: { type: "daily", time: "02:00" } })
  const result = await engine.scheduleRun(nightly.id, { wait: true })
  assert.equal(result.status, "ok")
  assert.equal(result.summary, "Tidied 3 files.")
  assert.ok(engine.getSession(result.sessionId).schedule.id === nightly.id)
  assert.deepEqual(seen.map((e) => e.type), ["schedule.started", "schedule.finished"])
  assert.ok(engine.schedulesList().some((x) => x.id === nightly.id && x.whenText === "Every day at 2:00"))
  // a Facebook run that is not connected fails before any chat starts
  const fbRun = engine.scheduleSave({ ...fbInput, dir: project, model: profile }, { approve: true })
  engine.connectors.facebook = { connected: () => false, status: () => ({}) }
  const fbResult = await engine.scheduleRun(fbRun.id, { wait: true })
  assert.equal(fbResult.status, "failed")
  assert.match(fbResult.summary, /not connected/)
  assert.equal(fbResult.sessionId, null)
  // a Facebook run where the agent never posted is a failure, and the grant is gone afterwards
  engine.connectors.facebook = { connected: () => true, status: () => ({}) }
  engine.prompt = async function* (id) { yield { type: "text.delta", delta: "I could not.", sessionId: id }; yield { type: "done", reason: "stop", sessionId: id } }
  const noPost = await engine.scheduleRun(fbRun.id, { wait: true })
  assert.equal(noPost.status, "failed")
  assert.match(noPost.summary, /without posting/)
  assert.equal(engine.scheduleGrants.size, 1, "only the test's own grant is left")
  ok("engine run: new chat, access mode, result recorded, Facebook checks")

  /* ---------- YouTube: shown, not runnable yet ---------- */
  const yt = engine.scheduleSave({ name: "Clip", kind: "youtube_upload", dir: project, when: { type: "daily", time: "12:00" }, youtube: { title: "T", description: "D", video: "v.mp4" } })
  assert.equal(yt.enabled, false, "stored switched off")
  assert.equal(yt.runnable, false)
  assert.equal(yt.youtube.video, "v.mp4")
  assert.throws(() => engine.scheduleToggle(yt.id, true), /Connect YouTube first/)
  const ytRun = await engine.scheduleRun(yt.id, { wait: true })
  assert.equal(ytRun.status, "failed")
  assert.match(ytRun.summary, /Connect YouTube first \(coming soon\)/)
  ok("YouTube upload is refused with its reason")

  engine.scheduleDelete(yt.id)
  assert.throws(() => engine.scheduleGet(yt.id), /not found/)
  engine.stopScheduler()

  /* ---------- app wiring (source checks) ---------- */
  const names = ["schedulesList", "scheduleSave", "scheduleDelete", "scheduleRun", "scheduleToggle", "scheduleHistory"]
  const preload = read("electron/preload.cjs")
  const backend = read("electron/backend.cjs")
  const app = read("renderer/app.js")
  for (const n of names) {
    assert.ok(preload.includes(`${n}: call("${n}")`), `preload exposes ${n}`)
    assert.ok(new RegExp(`\\n  ${n}: async`).test(backend), `backend handles ${n}`)
    assert.ok(backend.includes(`"${n}"`), `${n} is registered as an IPC channel`)
    assert.ok(new RegExp(`\\n  ${n}: async \\(\\) =>`).test(app), `renderer mock for ${n}`)
  }
  assert.ok(backend.includes("engine.startScheduler("), "the desktop backend starts the runner")
  assert.ok(backend.includes("engine.stopScheduler()"), "and stops it on shutdown")
  assert.ok(backend.includes('buttons: ["Approve this post", "Cancel"]'), "native approval of the exact post")
  assert.ok(backend.includes('case "schedule.started"'), "scheduled runs stream into their chat")
  const control = read("core/control.js")
  for (const a of ["schedules.list", "schedules.save", "schedules.remove", "schedules.enable", "schedules.run", "schedules.history"]) assert.ok(control.includes(`"${a}"`), `control action ${a}`)
  assert.ok(read("core/tools/facebook.js").includes('{ action: "post", page, message: String(a.message)'), "Facebook post prompt says what it posts")
  const html = read("renderer/index.html")
  assert.ok(/id="btn-schedules"[^>]*>\s*<span class="ic">[^<]*<\/span>\s*<span class="lbl">Schedules<\/span>/.test(html), "sidebar item")
  assert.ok(html.indexOf('id="btn-schedules"') > html.indexOf('id="btn-connectors"'), "next to Connectors")
  assert.ok(html.includes('<div class="s-page" data-page="schedules" hidden>'), "page of its own")
  assert.ok(html.includes('data-page="schedules"><span class="ic">'), "hub nav entry")
  for (const id of ["sc-new", "sc-form", "sc-list", "sc-name", "sc-dir", "sc-model", "sc-access", "sc-when", "sc-time", "sc-at", "sc-hours", "sc-days", "sc-prompt", "sc-fb-page", "sc-fb-message", "sc-fb-add", "sc-yt-title", "sc-save", "sc-cancel"]) {
    assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `one #${id}`)
  }
  assert.ok(!/<div class="s-page" data-page="schedules"[\s\S]*?style="/.test(html.split('data-page="keyboard"')[0].split('data-page="schedules" hidden>')[1] || ""), "no inline styles (CSP)")
  assert.ok(html.indexOf('<script src="schedules.js"></script>') > html.indexOf('<script src="app/startup.js"></script>'), "page script loads after the app")
  const hub = read("renderer/connectors.js")
  assert.ok(hub.includes('const STANDALONE = { schedules: "Schedules" }'), "hub shows Schedules with a title and Back, no tabs")
  assert.ok(hub.includes("#btn-connectors, #btn-schedules, .side-bottom"), "its sidebar button does not close the hub")
  assert.ok(hub.includes("window.VibeHub = {"), "hub open/close shared with the page")
  const page = read("renderer/schedules.js")
  assert.ok(page.includes('tell((ok ? "✅ " : "⚠ ") + title, d.summary || "", sid)'), "finished runs notify")
  assert.ok(page.includes("tell(`⏰ Schedule started:"), "a started run notifies too")
  assert.ok(page.includes("keep: true") && read("electron/backend.cjs").includes("a.keep === true ? null"), "schedule toasts stay in the notification centre")
  assert.ok(page.includes("function paintMarks()") && page.includes('el("span", "sc-mark", "⏰")') && page.includes('el("span", "sc-count")'), "sidebar shows schedules: count, running dot, clock on workspaces")
  assert.ok(page.includes('setInterval(() => { if ($("sc-form").hidden) load() }, 20000)'), "list refreshes when added elsewhere")
  assert.ok(read("core/schedules.js").includes("function armExact()") && read("core/engine.js").includes("this._armSchedules()"), "runs start on time, not up to 30 s late")
  assert.ok(page.includes("playChime()"), "with the app's chime")
  assert.ok(page.includes('"Approve this post and save"'), "Facebook save approves the post")
  assert.ok(page.includes('save.disabled = k === "youtube_upload"'), "YouTube save stays disabled")
  assert.ok(page.includes("showConfirm("), "delete asks first")
  const css = read("renderer/polish.css")
  assert.ok(css.includes('.settings-nav .nav-item[data-page="schedules"] { display: none !important; }'), "Schedules lives in the hub, not in Settings")
  assert.ok(css.includes(".hub-tabs[hidden] { display: none; }"))
  assert.ok(read("renderer/icons.js").includes('set(root.querySelector("#btn-schedules > .ic"), "clock")'))
  ok("IPC, preload, mocks, page, hub and styles are wired")

  console.log(`PASS schedules: ${passed} check groups`)
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
