"use strict"
// write tells the model what is on disk, and stops blind rewrites of a good file.
const assert = require("node:assert/strict")
const fs = require("fs"), os = require("os"), path = require("path")
const { ALL } = require("../core/tools")
const write = ALL.find((t) => t.name === "write")

;(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-write-"))
  const session = { id: "ses_write_check", messages: [] }
  const c = { cwd, session, home: cwd }
  const call = async (args, name = "write") => {
    session.messages.push({ role: "assistant", parts: [{ type: "tool_call", id: "c" + session.messages.length, name, args }] })
    if (name !== "write") return ""
    const out = await write.run(args, c)
    session.messages.push({ role: "tool", parts: [{ type: "tool_result", name, output: out }] })
    return out
  }
  const NOTE = /previous write of this file was also saved exactly/
  const one = await call({ path: "a.txt", content: "এক\ntwo\n" })
  assert.match(one, /^Wrote 11 bytes \(2 lines\) to .*a\.txt\. Checked on disk: exactly the content you sent\./)
  assert.doesNotMatch(one, NOTE)
  assert.match(await call({ path: "a.txt", content: "one\n2\n" }), NOTE, "written again without a look")
  assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "one\n2\n", "the write itself is never blocked")
  assert.match(await call({ path: "a.txt", content: "one\n2\n" }), /already had exactly this content/)
  await call({ path: "a.txt" }, "read")
  assert.doesNotMatch(await call({ path: "a.txt", content: "three\n" }), NOTE, "after a read it is a normal change")
  await call({ command: "node a.txt" }, "bash")
  assert.doesNotMatch(await call({ path: "a.txt", content: "four\n" }), NOTE, "after running it too")
  assert.doesNotMatch(await call({ path: "b.txt", content: "x" }), NOTE, "another file")
  assert.match(await write.run({ path: "c.txt", content: "" }, { cwd }), /0 bytes \(0 lines\)/, "works without a session")
  fs.rmSync(cwd, { recursive: true, force: true })
  console.log("write-check: 8 passed")
})().catch((e) => { console.error(e); process.exit(1) })
