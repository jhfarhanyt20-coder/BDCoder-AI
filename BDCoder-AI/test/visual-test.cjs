"use strict"
// show_visual: what is refused, what is saved, and that the frame stays closed.
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), vm = require("node:vm")
const { problem, framePage, filePage, CSP, FRAME_URL } = require("../core/visual")
const tools = require("../core/tools")
const { decide, DEFAULT_RULES } = require("../core/perm/rules")
const root = path.join(__dirname, ".."), read = (f) => fs.readFileSync(path.join(root, f), "utf8")

;(async () => {
  const good = `<style>.a{color:var(--accent)}</style><p class="a">hi</p><script>const n=1;document.querySelector(".a").textContent=n</script>`
  assert.equal(problem(good), "")
  assert.match(problem(""), /empty/)
  assert.match(problem("just words"), /no HTML/)
  assert.match(problem(`<script src="https://cdn.jsdelivr.net/npm/chart.js"></script><p>x</p>`), /no internet/)
  assert.match(problem(`<style>@import url(https://fonts.example/x.css)</style><p>x</p>`), /no internet/)
  assert.equal(problem(`<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>`), "", "an svg namespace is no outside file")
  assert.match(problem(`<p>x</p><script>let a = {</script>`), /does not run/)
  assert.match(problem(`<p>x</p><script>let a = 1`), /cut off/)
  for (const m of framePage().matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(m[1])

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-vis-"))
  try {
    const t = tools.byName("show_visual"), c = { engine: { home }, session: { id: "ses_v" } }
    const out = await t.run({ title: "A <b>", code: good }, c)
    const file = /browser: (.+)$/.exec(out)[1]
    assert.ok(file.startsWith(path.join(home, "shell", "ses_v")), "goes with the chat when it is deleted")
    const html = fs.readFileSync(file, "utf8")
    assert.match(html, /<title>A &lt;b&gt;<\/title>/); assert.match(html, /Content-Security-Policy/)
    assert.equal((html.match(/<\/script>/g) || []).length, 2, "the code cannot close the file's own script")
    assert.match(await t.run({ title: "A", code: good }, { ...c, engine: { home, showsVisuals: true } }), /^Shown to the user in the chat/)
    await assert.rejects(t.run({ title: "A", code: "x" }, c), /Not shown/)
    const p = t.perm({}); assert.equal(decide(DEFAULT_RULES, p.tool, p.subject), "allow")
  } finally { fs.rmSync(home, { recursive: true, force: true }) }

  /* the closed frame */
  assert.match(CSP, /default-src 'none'/); assert.match(CSP, /connect-src 'none'/); assert.match(CSP, /form-action 'none'/)
  const card = read("renderer/visual-card.js")
  assert.match(card, /setAttribute\("sandbox", "allow-scripts"\)/); assert.ok(!/allow-same-origin|innerHTML/.test(card))
  assert.ok(card.includes(FRAME_URL))
  assert.match(read("renderer/index.html"), /frame-src bdcoder-visual:;/)
  assert.match(read("electron/main.cjs"), /protocol\.handle\(visual\.SCHEME/)
  console.log("PASS live previews: checked code, closed frame, saved copy")
})().catch((e) => { console.error(e); process.exit(1) })
