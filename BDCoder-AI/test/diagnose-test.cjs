"use strict"
// Finding the real cause of slowness: the guide and the CPU/memory watch.
const assert = require("node:assert/strict")
const fs = require("node:fs"), path = require("node:path")
const { spawn } = require("node:child_process")
const { diagnose_guide, usage_watch, TOPICS, _internal: { parseWindows, parsePs, summarize, report } } = require("../core/tools/diagnose")

;(async () => {
  /* ---- guide ---- */
  const core = await diagnose_guide.run({})
  assert.match(core, /Measure first/); assert.doesNotMatch(core, /# A window that stutters/)
  const full = await diagnose_guide.run({ topics: Object.keys(TOPICS).concat("nope", "constructor") })
  for (const h of ["# The whole computer", "# A window that", "# Slow start"]) assert.ok(full.includes(h), h)
  const names = require("../core/tools").ALL.map((t) => t.name)
  assert.ok(names.includes("diagnose_guide") && names.includes("usage_watch"), "app and CLI share them")
  assert.match(fs.readFileSync(path.join(__dirname, "..", "core", "agent", "prompt.js"), "utf8"), /Load diagnose_guide/)

  /* ---- numbers ---- */
  const P = (pid, cpu, mem, name) => `P ${pid} ${cpu * 1e7} ${mem * 1048576} ${name}`
  const text = ["T 0", P(0, 100, 0, "System Idle Process"), P(10, 5, 100, "game.exe"), P(11, 1, 50, "web browser.exe"), P(12, 9, 10, "old.exe"), "E",
    "T 2000", P(0, 101, 0, "System Idle Process"), P(10, 11, 160, "game.exe"), P(11, 1.4, 50, "web browser.exe"), P(12, 0.2, 10, "new.exe"), "E", "T 4000", P(0, 1, 0, "x")].join("\r\n")
  const s = parseWindows(text)
  assert.equal(s.length, 2, "a cut off measurement is left out")
  const r = summarize(s, 4), by = (n) => r.rows.find((x) => x.name === n)
  assert.equal(Math.round(r.moments[0].total), 88); assert.equal(Math.round(by("game").avg), 75); assert.equal(Math.round(by("web browser").avg), 5)
  assert.ok(by("new").avg < 3, "a reused process id starts at 0")
  const out = report(r)
  assert.match(out, /Busy moments \(70% and more\): 1 of 1/); assert.match(out, /88%: game 75%, web browser 5\.0%/); assert.match(out, /game: .*\+60 MB during/)
  assert.match(report(summarize(s, 4, "GAME.exe")), /matching "game"\n- game:/); assert.match(report(summarize(s, 4, "zzz")), /None is running/)
  assert.throws(() => summarize(s.slice(0, 1), 4), /Too few/)
  const ps = parsePs("  1  2048   0:01.50 /sbin/launchd\n 77 1024 1-00:01:00 /Applications/My App.app/Contents/MacOS/My App\n", 0)
  assert.deepEqual([ps.procs.get("1").cpu, ps.procs.get("77").cpu, ps.procs.get("77").name], [1.5, 86460, "My App"])

  /* ---- real: a program that is busy is found ---- */
  const busy = spawn(process.execPath, ["-e", "const e=Date.now()+20000;while(Date.now()<e);"], { stdio: "ignore" })
  try { const real = await usage_watch.run({ seconds: 4, program: String(busy.pid) }); const m = /CPU ([\d.]+)% on average/.exec(real.split("matching")[1]); assert.ok(m && Number(m[1]) > 1, real) } finally { busy.kill() }
  const ac = new AbortController(); setTimeout(() => ac.abort(), 300)
  const t0 = Date.now(); await assert.rejects(usage_watch.run({ seconds: 60 }, { signal: ac.signal })); assert.ok(Date.now() - t0 < 8000, "Stop ends it at once")
  console.log("diagnose-test: ok")
})().catch((e) => { console.error(e); process.exit(1) })
