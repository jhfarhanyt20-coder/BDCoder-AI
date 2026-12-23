"use strict"
// Interface design: the guide, the look-before-done guard and design_check on real pages.
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http")
const { design_guide, design_check, TOPICS } = require("../core/tools/design")
const { createDesignWatch } = require("../core/agent/design-guard")
const { createWatch } = require("../core/agent/verify-guard")
const { findBrowser, serveFolder, openTarget } = require("../core/design/page")

;(async () => {
  /* ---- guide ---- */
  const core = await design_guide.run({})
  assert.match(core, /Look at it, then fix it/)
  assert.doesNotMatch(core, /# Bangla in the interface/)
  const full = await design_guide.run({ topics: Object.keys(TOPICS).concat("nope") })
  for (const h of ["# Apps, tools", "# Websites", "# Native windows", "# Bangla in"]) assert.ok(full.includes(h), h)
  const names = require("../core/tools").ALL.map((t) => t.name)
  assert.ok(names.includes("design_guide") && names.includes("design_check"), "app and CLI share them")
  assert.match(fs.readFileSync(path.join(__dirname, "..", "core", "agent", "prompt.js"), "utf8"), /Load design_guide with the fitting topics BEFORE/)

  /* ---- guard ---- */
  const W = () => createDesignWatch({ enabled: true })
  let w = W(); w.note("write", { path: "src/api.js", content: "x" }); assert.equal(w.beforeDone(), null, "logic files need no look")
  w = W(); w.note("edit", { path: "src/App.css" }); assert.match(w.beforeDone(), /have not seen the result[\s\S]*design_check/); assert.equal(w.beforeDone(), null, "asked once, a model that cannot look is believed")
  w = W(); w.note("write", { path: "a.html" }); w.note("design_check", {}, false, "x\n## Must fix (3)\n- a"); assert.match(w.beforeDone(), /3 must-fix/); assert.equal(w.beforeDone(), null)
  w = W(); w.note("write", { path: "a.html" }); w.note("design_check", {}, false, "## Must fix: nothing measured"); assert.equal(w.beforeDone(), null)
  w = W(); w.note("write", { path: "a.html" }); w.note("design_check", {}, true, "no browser"); assert.match(w.beforeDone(), /have not seen/, "a failed look is no look")
  w = W(); w.note("write", { path: "main.cpp", content: "ImGui::Begin(\"x\")" }); assert.match(w.beforeDone(), /screenshot of its window/)
  w = W(); w.note("write", { path: "b.tsx" }); w.note("browser.screenshot", {}); assert.equal(w.beforeDone(), null)
  assert.equal((() => { const o = createDesignWatch({ enabled: false }); o.note("write", { path: "a.css" }); return o.beforeDone() })(), null)
  const v = createWatch({ enabled: true }); v.note("write", { path: "a.js" }); v.note("run_tests", {}, false, "Result: FAILED (exit 1)"); assert.match(v.beforeDone(), /Check failed/)
  const v2 = createWatch({ enabled: true }); v2.note("write", { path: "a.js" }); v2.note("run_tests", {}, false, "Result: PASSED (exit 0)"); assert.equal(v2.beforeDone(), null)

  /* ---- what it may open ---- */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-design-"))
  await assert.rejects(openTarget("https://example.com", dir), /your own pages only/)
  await assert.rejects(openTarget("file:///c:/x.html", dir), /not found/i)
  await assert.rejects(openTarget("missing.html", dir), /File not found/)
  fs.writeFileSync(path.join(dir, ".env"), "KEY=1"); fs.writeFileSync(path.join(dir, "data.db"), "x"); fs.writeFileSync(path.join(dir, "ok.css"), "a{}")
  const server = await serveFolder(dir, dir)
  const status = (p) => new Promise((r) => http.get({ host: "127.0.0.1", port: server.address().port, path: p }, (x) => { x.resume(); r(x.statusCode) }))
  assert.deepEqual([await status("/ok.css"), await status("/.env"), await status("/data.db"), await status("/..%2f..%2fwindows%2fwin.ini")], [200, 404, 404, 404], "only the project's own web files are served")
  server.closeAllConnections?.(); server.close()

  /* ---- real pages ---- */
  if (!findBrowser() || typeof WebSocket !== "function") { console.log("PASS design: guide, guard and file limits (no browser here: page checks skipped)"); return }
  fs.writeFileSync(path.join(dir, "bad.html"), `<!doctype html><title>x</title><style>p{color:#bbb}.b{line-height:1}button{outline:none;height:18px}.cut{width:60px;overflow:hidden;white-space:nowrap}</style><h1>🚀 Hi</h1><p>Grey on white</p><p class="b">বাংলা লেখা</p><button></button><p class="cut">A long text that is cut</p><script>missing()</script>`)
  const bad = await design_check.run({ target: "bad.html" }, { cwd: dir })
  for (const re of [/Hard to read \(1\.9:1/, /Bangla text with line height/, /Control without a name/, /cut off at the side/, /missing is not defined/, /No <meta name=viewport>/, /Emoji used as an icon/, /Focus outlines are removed/]) assert.match(bad.text, re)
  assert.equal(bad.__vibeStructuredToolResult, "file-image")
  assert.equal(Buffer.from(bad.screenshot.data, "base64").subarray(1, 4).toString(), "PNG")
  fs.mkdirSync(path.join(dir, "css")); fs.writeFileSync(path.join(dir, "css", "a.css"), `body{margin:0;padding:24px;font:16px/1.6 "Segoe UI","Nirmala UI",sans-serif;color:#222;background:#fff}h1{font-size:28px;line-height:1.4}button{height:40px;padding:0 16px;border-radius:8px;border:0;background:#0b5c4a;color:#fff}button:hover{background:#084639}button:focus-visible{outline:2px solid #084639;outline-offset:2px}#m{display:none}#m.on{display:block;color:#aaa}`)
  fs.writeFileSync(path.join(dir, "good.html"), `<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ভালো</title><link rel="stylesheet" href="/css/a.css"><h1>ঔষধের তালিকা</h1><p>আজকের দুটো ঔষধ বাকি।</p><button onclick="m.classList.add('on')">খাওয়া হয়েছে</button><p id="m">Saved in a pale grey</p></html>`)
  const [good, menu] = await Promise.all([design_check.run({ target: "good.html" }, { cwd: dir }), design_check.run({ target: "good.html", view: "desktop", click: ["button"] }, { cwd: dir })])
  assert.match(good.text, /## Must fix: nothing measured/, "a clean page is not blamed: " + good.text)
  assert.match(menu.text, /Hard to read[\s\S]*Saved in a pale grey/, "click opens hidden parts first")
  fs.rmSync(dir, { recursive: true, force: true })
  console.log("PASS design: guide, look-before-done guard, design_check on real pages, only own files")
})().catch((e) => { console.error(e); process.exit(1) })

// The CLI package must carry every guide file (0.3.45 first shipped without core/knowledge/design).
{
  const zlib = require("node:zlib")
  const out = path.join(os.tmpdir(), `bdc-cli-${process.pid}.tgz`)
  require("../scripts/package-cli.cjs").buildArchive({ output: out })
  const tar = zlib.gunzipSync(fs.readFileSync(out)).toString("latin1"); fs.rmSync(out)
  for (const f of ["bdcoder.md", ...["core", ...Object.keys(TOPICS)].map((t) => `design/${t}.md`)]) assert.ok(tar.includes("package/core/knowledge/" + f), "CLI package lacks " + f)
  console.log("PASS design: the CLI package carries the guide files")
}
