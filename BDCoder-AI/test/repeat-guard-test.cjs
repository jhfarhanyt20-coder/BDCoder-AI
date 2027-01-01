"use strict"
// A model stuck in a word loop ("Writing. Now. Go. Emit. OK." again and again)
// is stopped mid-reply, the loop is never saved or sent back, and normal long
// answers, lists and code are left alone.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { loopStart, clipLoop, createWatch } = require("../core/agent/repeat-guard")

const intro = "I checked the notebook and the dataset upload worked. Next I will patch the filter in cell 5 so rows that echo the question are dropped, then run the cell again and read the output carefully.\n\n"
const loop = "Writing.\n\nNow.\n\nGo.\n\nEmit.\n\nOK.\n\n".repeat(400)
const bad = intro + loop
const at = loopStart(bad)
assert.ok(at >= 0 && at <= intro.length + 40, "the loop is found where it begins")
const clipped = clipLoop(bad)
assert.ok(clipped.startsWith(intro.trim()) && clipped.length < intro.length + 120 && /repeated itself/.test(clipped))

// normal text is never touched
const prose = Array.from({ length: 60 }, (_, i) => `Step ${i + 1}: read the file, change line ${i * 3}, run the tests and compare the result with the previous run.`).join("\n")
assert.equal(loopStart(prose), -1, "long varied text is not a loop")
const code = Array.from({ length: 80 }, (_, i) => `const value${i} = compute(input[${i}], options.scale * ${i});`).join("\n")
assert.equal(loopStart(code), -1, "code is not a loop")
const bangla = "আমি ফাইলটা পড়েছি, ডেটাসেট ঠিক আছে, এখন পরের সেলটা চালিয়ে আউটপুট দেখছি এবং কোনো ভুল থাকলে ঠিক করব। ".repeat(3)
assert.equal(loopStart(bangla), -1, "a short repeat inside normal Bangla text is not a loop")
assert.equal(clipLoop(prose), prose)

// the live watch fires during streaming, and only on loops
const watch = createWatch({ every: 500 })
let fired = false, s = ""
for (let i = 0; i < bad.length && !fired; i += 97) { s = bad.slice(0, i + 97); fired = watch(s) }
assert.ok(fired && s.length < 6000, "stopped early, not after 100k characters")
const watch2 = createWatch({ every: 500 })
assert.equal([prose.slice(0, 2000), prose.slice(0, 4000), prose].some((t) => watch2(t)), false)

// wiring: the loop breaks the stream, drops the reply once, clips history, clears the screen
const loopSrc = fs.readFileSync(path.join(__dirname, "../core/agent/loop.js"), "utf8")
assert.ok(loopSrc.includes("if (loopWatch(text)) { looped = true; break }"))
assert.ok(loopSrc.includes("clipLoopedReplies(recentScreenshotsOnly(imageCheck.forModel(imageCheck.clean(focus.view(session)), profile, engine?.home)))"))
assert.ok(/if \(looped\) \{[\s\S]{0,600}loopRetries < 1[\s\S]{0,900}step--/.test(loopSrc))
assert.ok(fs.readFileSync(path.join(__dirname, "../electron/backend.cjs"), "utf8").includes('case "text.reset"'))
assert.ok(fs.readFileSync(path.join(__dirname, "../renderer/app/live-events.js"), "utf8").includes('type === "session.text.reset"'))
console.log("PASS repeat guard: word loops stopped mid-reply, never saved or sent back; normal text untouched")
