// bdcoder schedule: the CLI side of Schedules (same store and engine API as the app).
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const R = path.join(__dirname, "..")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-sched-cli-"))
const env = { ...process.env, BDCODER_HOME: home, BDCODER_MODEL: "" }
const vibe = (...args) => execFileSync(process.execPath, [path.join(R, "cli/bdcoder.js"), ...args], { env, cwd: R, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
const fails = (...args) => { try { vibe(...args) } catch (e) { return String(e.stderr || e.message) } assert.fail("should fail: " + args.join(" ")) }

try {
  let out = vibe("schedule", "add", "--name", "Daily check", "--prompt", "Say hi", "--daily", "09:00", "--access", "full")
  assert.match(out, /Every day at 9:00/)
  vibe("schedule", "add", "--name", "Wk", "--prompt", "x", "--weekly", "mon,wed", "--time", "18:30")
  vibe("schedule", "add", "--name", "Post", "--kind", "facebook_post", "--page", "123", "--message", "Hello", "--every", "3", "--approve", "--yes")
  const rows = JSON.parse(vibe("schedule", "list", "--json"))
  assert.equal(rows.length, 3)
  const daily = rows.find((r) => r.name === "Daily check")
  assert.equal(daily.access, "full")
  assert.deepEqual(rows.find((r) => r.name === "Wk").when.days, [1, 3])
  assert.ok(rows.find((r) => r.name === "Post").facebook.approvedHash, "--approve stores the approval")
  // --access on a schedule is the schedule's mode, never the CLI's saved mode
  const settings = path.join(home, "cli.json")
  if (fs.existsSync(settings)) assert.notEqual(JSON.parse(fs.readFileSync(settings, "utf8")).access, "full")

  assert.match(vibe("schedule", "disable", daily.id), /is off/)
  assert.match(vibe("schedule", "enable", daily.id), /is on/)
  assert.match(vibe("schedule", "edit", daily.id, "--daily", "10:15"), /10:15/)
  // No model in this home: the run fails with a clear reason and is kept in history
  assert.match(vibe("schedule", "run", daily.id), /No model is ready/)
  const hist = JSON.parse(vibe("schedule", "history", daily.id, "--json"))
  assert.equal(hist[0].status, "failed")
  assert.match(vibe("schedule", "remove", daily.id, "--yes"), /Deleted/)
  assert.equal(JSON.parse(vibe("schedule", "list", "--json")).length, 2)

  assert.match(fails("schedule", "add", "--name", "y", "--kind", "youtube_upload", "--daily", "09:00"), /Connect YouTube first/)
  assert.match(fails("schedule", "add", "--name", "z", "--prompt", "q", "--once", "2020-01-01T09:00"), /in the past/)
  assert.match(fails("schedule", "add", "--name", "z", "--prompt", "q"), /Say when/)

  const help = vibe("help")
  assert.match(help, /bdcoder schedule/)
  assert.ok(fs.readFileSync(path.join(R, "cli/run.js"), "utf8").includes("stopScheduler"))
  assert.ok(fs.readFileSync(path.join(R, "cli/bdcoder.js"), "utf8").includes("startScheduler"))
  console.log("PASS bdcoder schedule: add/list/show/edit/enable/disable/run/history/remove, Facebook --approve, YouTube refused")
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
