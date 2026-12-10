// Deleted chats must not leave their command output behind in ~/.bdcoder/shell.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const jobs = require("../core/jobs")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-shell-clean-"))
const shell = path.join(home, "shell")
const sessions = path.join(home, "sessions")
fs.mkdirSync(sessions, { recursive: true })
const make = (name, ageDays) => {
  const dir = path.join(shell, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "out.log"), "x")
  const t = new Date(Date.now() - ageDays * 86400000)
  fs.utimesSync(dir, t, t)
  return dir
}

// removeSessionOutput deletes one chat's folder, never "global".
const one = make("ses_deleted1", 0)
assert.strictEqual(jobs.removeSessionOutput("ses_deleted1", home), true)
assert.ok(!fs.existsSync(one))
const global = make("global", 30)
assert.strictEqual(jobs.removeSessionOutput("global", home), false)
assert.ok(fs.existsSync(global))

// pruneOrphanOutput: only old ses_ folders whose chat file is gone.
const orphanOld = make("ses_orphanold", 10)
const orphanNew = make("ses_orphannew", 1)
const live = make("ses_live", 30)
fs.writeFileSync(path.join(sessions, "ses_live.json"), "{}")
const archived = make("ses_arch", 30)
fs.writeFileSync(path.join(sessions, "ses_arch.archive.json"), "{}")
const other = make("job-test", 30)
assert.strictEqual(jobs.pruneOrphanOutput(home), 1)
assert.ok(!fs.existsSync(orphanOld))
for (const d of [orphanNew, live, archived, other, global]) assert.ok(fs.existsSync(d), d)

fs.rmSync(home, { recursive: true, force: true })
console.log("shell output cleanup: ok")
