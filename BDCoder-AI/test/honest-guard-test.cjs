"use strict"
// A guess is not a fact, the same words are no progress, no stray foreign words; shell advice fits the shell.
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http")
const { createHonestWatch, claims, causesIn, foreignWords } = require("../core/agent/honest-guard")
const shell = require("../core/tools/shell")
const { Engine } = require("../core/engine")

// cause
assert.equal(claims("মূল কারণ পেয়েছি: `/data` মাউন্ট হচ্ছে না").length, 1)
assert.equal(claims("I found the real cause: libtcb.so is missing.").length, 1)
for (const t of ["আসল কারণ খুঁজছি", "আসল কারণ এখনো পাইনি", "সম্ভাব্য কারণ binfmt_misc", "আসল কারণ কী পাওয়া গিয়েছিল দেখছি", "The root cause is probably the driver", "এই কারণে ফাইলটা পড়ছি"]) assert.equal(claims(t).length, 0, t)
assert.equal(causesIn(["মূল কারণ পেয়েছি: `logd` capability ভুল", "আসল কারণ পেয়ে গেছি: `logd` capability", "মূল কারণ পরিষ্কার: `libtcb.so` নেই"]).length, 2)
let w = createHonestWatch()
assert.match(w.afterStep("মূল কারণ পেয়েছি: `logd` capability ভুল"), /named a cause/)
assert.equal(w.afterStep("এখন `logd` ঠিক করছি"), null)
assert.match(w.afterStep("আসল কারণ পেয়ে গেছি: `userdata.img` নষ্ট"), /cause number 2[\s\S]*logd[\s\S]*probably/)
assert.equal(createHonestWatch({ enabled: false }).afterStep("মূল কারণ পেয়েছি: `x.so`"), null)
// same words
w = createHonestWatch()
const same = "adb এখনো offline দেখাচ্ছে, তাই গেস্টের logcat থেকে adbd লাইন দেখছি"
assert.equal(w.afterStep(same), null); assert.equal(w.afterStep(same + " আবার"), null)
assert.match(w.afterStep(same), /nearly the same thing/)
// foreign words
assert.deepEqual(foreignWords("Root.vhd থেকে 직접 পড়ার পথ দেখছি", "পড়ো"), ["직접"])
assert.deepEqual(foreignWords("এটা `직접` লেখা", ""), [])
assert.deepEqual(foreignWords("হিন্দিতে: नमस्ते", "এটা হিন্দি করে দাও"), [])
assert.deepEqual(foreignWords("ফাইলে 직접 আছে", "file: 직접 설치"), [])

// shell advice
if (process.platform === "win32") {
  assert.equal(shell.shellHint('adb shell "ps -A | grep -i game; cat x 2>/dev/null | head -5"', ""), "")
  assert.match(shell.shellHint("ps | grep node", ""), /Select-String/)
  assert.match(shell.shellHint("dir 2>/dev/null", ""), /\$null/)
}

;(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder honest-")), dir = path.join(home, "my proj"); fs.mkdirSync(dir)
  // a bash here-doc for python / node really runs on Windows
  if (process.platform === "win32") {
    const run = (command) => shell.bash.run({ command }, { cwd: dir, session: { id: "s", messages: [] }, emit() {} })
    const out = String(await run("cd .; node - <<'EOF'\nconst a = \"it's \\\\ $HOME\"\nconsole.log(a, 1 + 1, 'বাংলা')\nEOF\nWrite-Output after"))
    assert.match(out, /it's \\ \$HOME 2 বাংলা[\s\S]*after/, out)
    assert.doesNotMatch(out, /here-docs/)
    assert.match(String(await run("node - <<'EOF'\nprocess.exit(3)\nEOF")), /exit code/)
  }
  // in the real agent run
  const replies = [
    { text: "মূল কারণ পেয়েছি: `logd` capability ভুল।", tool: true },
    { text: "আসল কারণ পেয়ে গেছি: `userdata.img` নষ্ট।", tool: true },
    { text: "কাজ শেষ, ফাইলটা 직접 দেখা হয়েছে।" },
    { text: "কাজ শেষ, ফাইলটা সরাসরি দেখা হয়েছে।" },
  ]
  let n = 0; const seen = []
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => {
    const j = JSON.parse(b); r.writeHead(200, { "content-type": "text/event-stream" }); const say = (d, f) => r.write("data: " + JSON.stringify({ choices: [{ delta: d, ...(f ? { finish_reason: f } : {}) }] }) + "\n\n")
    if (!j.tools) { say({ content: "Title" }, "stop"); return r.end("data: [DONE]\n\n") }
    seen.push(JSON.stringify(j.messages.slice(-2))); const a = replies[Math.min(n++, replies.length - 1)]; say({ content: a.text })
    if (a.tool) say({ tool_calls: [{ index: 0, id: "c" + n, function: { name: "glob", arguments: JSON.stringify({ pattern: "*.a" + n }) } }] }); say({}, a.tool ? "tool_calls" : "stop"); r.end("data: [DONE]\n\n") }) })
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok))
  fs.writeFileSync(path.join(home, "profiles.json"), JSON.stringify([{ id: "mock", name: "Mock", format: "openai-chat", baseURL: "http://127.0.0.1:" + srv.address().port, model: "m", noAuth: true }]))
  const engine = new Engine({ home, permission: "allow" }), s = engine.createSession({ dir, profile: "mock" })
  let reset = 0; for await (const ev of engine.prompt(s.id, "এটা ঠিক করো")) if (ev.type === "text.reset") reset++
  const said = s.messages.filter((m) => m.role === "assistant").flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => p.text)
  assert.match(seen[1], /named a cause/); assert.match(seen[2], /cause number 2/); assert.equal(reset, 1)
  assert.equal(said.at(-1), replies[3].text); assert.ok(!said.join().includes("직접"), "the slip is not kept")
  srv.close(); try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  console.log("PASS honest guard: causes, same words, foreign words, shell advice and here-docs")
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
