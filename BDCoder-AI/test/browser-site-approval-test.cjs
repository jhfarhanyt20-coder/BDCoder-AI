const assert = require("node:assert/strict"), fs = require("fs"), os = require("os"), path = require("path")
process.env.BDCODER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-site-"))
const { createVibe } = require("../sdk")
;(async () => {
  const engine = createVibe({ permission: "ask" }).engine
  const p = engine.listProfiles()[0]
  const s = engine.createSession({ dir: process.env.BDCODER_HOME, profile: p.id })
  const ask = engine._ask(s, new AbortController().signal, () => {})
  const first = ask({ tool: "browser", subject: "click colab.research.google.com" })
  const [id] = [...engine.pending.keys()]
  engine.replyPermission(id, "once")
  assert.equal(await first, true)
  for (const a of ["navigate", "fill", "press", "scroll", "click"]) assert.equal(await ask({ tool: "browser", subject: `${a} colab.research.google.com` }), true, a)
  const other = ask({ tool: "browser", subject: "click evil.com" })
  assert.equal(engine.pending.size, 1, "another site still asks")
  engine.replyPermission([...engine.pending.keys()][0], "deny"); await other
  const js = ask({ tool: "browser", subject: "evaluate", neverPersist: true })
  assert.equal(engine.pending.size, 1, "scripts still ask"); engine.replyPermission([...engine.pending.keys()][0], "deny"); await js
  console.log("PASS one approval per site"); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
