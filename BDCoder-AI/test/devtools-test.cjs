"use strict"
// run_tests, http_request, and read for documents (.docx/.xlsx/.pptx/.pdf) and pictures.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const zlib = require("node:zlib")
const http = require("node:http")
const { http_request, run_tests, _internal } = require("../core/tools/devtools")
const { read } = require("../core/tools/files")
const docs = require("../core/tools/docs")
const { assess } = require("../core/perm/auto")

// a tiny ZIP writer (deflate) for the Office samples
function zip(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text, "utf8"), comp = zlib.deflateRawSync(data), nm = Buffer.from(name)
    const crc = zlib.crc32 ? zlib.crc32(data) : 0
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26)
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42)
    locals.push(lh, nm, comp); centrals.push(ch, nm)
    offset += lh.length + nm.length + comp.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-devtools-"))
  const ctx = { cwd: dir }

  /* ---- documents ---- */
  fs.writeFileSync(path.join(dir, "spec.docx"), zip({ "word/document.xml": '<w:document><w:body><w:p><w:r><w:t>Login page</w:t></w:r></w:p><w:p><w:r><w:t>Users sign in with email &amp; password</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>বাংলা</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>' }))
  let out = await read.run({ path: "spec.docx" }, ctx)
  assert.match(out, /^\[DOCX document/)
  assert.match(out, /Login page\nUsers sign in with email & password/)
  assert.match(out, /বাংলা/)

  fs.writeFileSync(path.join(dir, "data.xlsx"), zip({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Item</t></si><si><t>Price</t></si><si><t>Rice</t></si></sst>",
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>75.5</v></c></row></sheetData></worksheet>',
  }))
  out = await read.run({ path: "data.xlsx" }, ctx)
  assert.match(out, /## Sheet: Prices\nItem\tPrice\nRice\t\t75\.5/, "cells land in their own columns")

  fs.writeFileSync(path.join(dir, "deck.pptx"), zip({ "ppt/slides/slide2.xml": "<p:sld><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>", "ppt/slides/slide1.xml": "<p:sld><a:p><a:r><a:t>First </a:t></a:r><a:r><a:t>slide</a:t></a:r></a:p></p:sld>" }))
  out = await read.run({ path: "deck.pptx" }, ctx)
  assert.match(out, /## Slide 1\nFirst slide\n## Slide 2\nSecond/)

  const content = zlib.deflateSync(Buffer.from("BT /F1 12 Tf 72 700 Td (Hello \\(PDF\\) world) Tj T* [(Sec) -300 (ond)] TJ ET", "latin1"))
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), content, Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1")])
  fs.writeFileSync(path.join(dir, "doc.pdf"), pdf)
  out = await read.run({ path: "doc.pdf" }, ctx)
  assert.match(out, /Hello \(PDF\) world\s*\nSec ond/)
  fs.writeFileSync(path.join(dir, "scan.pdf"), "%PDF-1.4\n1 0 obj\n<< /Subtype /Image /Length 3 >>\nstream\nabc\nendstream\n%%EOF")
  assert.match(await read.run({ path: "scan.pdf" }, ctx), /no readable text/)

  /* ---- pictures ---- */
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
  fs.writeFileSync(path.join(dir, "mock.png"), png)
  const img = await read.run({ path: "mock.png" }, ctx)
  assert.equal(img.__vibeStructuredToolResult, "file-image")
  assert.equal(img.screenshot.mime, "image/png")
  assert.equal(Buffer.from(img.screenshot.data, "base64").length, png.length)
  const loop = fs.readFileSync(path.join(__dirname, "..", "core", "agent", "loop.js"), "utf8")
  assert.match(loop, /toolValue\.__vibeStructuredToolResult === "file-image"/, "the picture reaches the model like a screenshot")
  // ordinary text files are unchanged
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo")
  assert.equal(await read.run({ path: "a.txt" }, ctx), "1\tone\n2\ttwo")

  /* ---- http_request ---- */
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (d) => (body += d))
    req.on("end", () => {
      if (req.url === "/missing") { res.writeHead(404, { "content-type": "text/plain" }); return res.end("not here") }
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json", "x-request-id": "r1" })
      res.end(JSON.stringify({ method: req.method, auth: req.headers.authorization || null, type: req.headers["content-type"] || null, body: body ? JSON.parse(body) : null }))
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  out = await http_request.run({ url: base + "/api" }, ctx)
  assert.match(out, /^GET http:\/\/127\.0\.0\.1:\d+\/api\nStatus: 200 OK \(\d+ ms\)/)
  assert.match(out, /"method": "GET"/, "JSON is pretty-printed")
  out = await http_request.run({ url: base + "/api/login", method: "post", headers: { Authorization: "Bearer t" }, body: { email: "a@b.test" } }, ctx)
  assert.match(out, /Status: 201/)
  assert.match(out, /"type": "application\/json"/, "an object body goes as JSON")
  assert.match(out, /"email": "a@b\.test"/)
  assert.match(out, /x-request-id: r1/)
  assert.match(await http_request.run({ url: base + "/missing" }, ctx), /Status: 404[\s\S]*not here/)
  await new Promise((r) => server.close(r))
  const spare = http.createServer(); await new Promise((r) => spare.listen(0, "127.0.0.1", r)); const closed = spare.address().port; await new Promise((r) => spare.close(r))
  await assert.rejects(http_request.run({ url: `http://127.0.0.1:${closed}/x` }, ctx), /Request failed[\s\S]*is the server running/)
  await assert.rejects(http_request.run({ url: "file:///c:/x" }, ctx), /Only http/)
  const p = (s) => assess({ tool: "http_request", subject: s }, { cwd: dir })
  assert.equal(p("GET api.example.com").allow, true, "reading a web address runs")
  assert.equal(p("POST localhost:3000").allow, true, "testing your own server runs")
  assert.equal(p("DELETE api.example.com").allow, false, "sending data to another site asks")

  /* ---- run_tests: reading the result of each runner ---- */
  const S = _internal.summarize
  let s = S("FAIL src/a.test.js\n  ● math › adds\n\n    expect(received).toBe(expected)\n\n    Expected: 3\n    Received: 4\n\n      at Object.<anonymous> (src/a.test.js:5:19)\n\nTests:       1 failed, 3 passed, 4 total\n", 1)
  assert.deepEqual([s.runner, s.failed, s.passed], ["jest", 1, 3]); assert.equal(s.fails[0].name, "math › adds"); assert.equal(s.fails[0].where, "src/a.test.js:5")
  s = S(" FAIL  test/x.spec.ts > sum > works\nAssertionError: expected 4 to be 3\n ❯ test/x.spec.ts:7:15\n\n Tests  1 failed | 9 passed (10)\n", 1)
  assert.deepEqual([s.runner, s.failed, s.passed], ["vitest", 1, 9]); assert.equal(s.fails[0].where, "test/x.spec.ts:7")
  s = S("tests/test_api.py:12: AssertionError\nFAILED tests/test_api.py::test_login - assert 401 == 200\n===== 1 failed, 5 passed in 0.42s =====\n", 1)
  assert.deepEqual([s.runner, s.failed, s.passed], ["pytest", 1, 5]); assert.equal(s.fails[0].name, "test_login"); assert.equal(s.fails[0].where, "tests/test_api.py:12"); assert.match(s.fails[0].msg, /401 == 200/)
  s = S("--- FAIL: TestAdd (0.00s)\n    math_test.go:9: got 4 want 3\nFAIL\nFAIL\tex/math\t0.1s\n", 1)
  assert.deepEqual([s.runner, s.failed], ["go", 1]); assert.equal(s.fails[0].where, "math_test.go:9")
  s = S("---- tests::adds stdout ----\nthread 'tests::adds' panicked at src/lib.rs:10:9:\nassertion failed\n\nfailures:\n    tests::adds\n\ntest result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured\n", 101)
  assert.deepEqual([s.runner, s.failed, s.passed], ["cargo", 1, 2]); assert.equal(s.fails[0].where, "src/lib.rs:10")
  assert.equal(S("all good", 0).ok, true)

  /* ---- run_tests: a real run (node --test) with one pass and one failure ---- */
  const proj = path.join(dir, "proj")
  fs.mkdirSync(proj)
  fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }))
  fs.writeFileSync(path.join(proj, "math.test.js"), "const t=require('node:test');const a=require('node:assert');t('adds',()=>a.equal(1+1,2));t('breaks',()=>a.equal(1+1,3))\n")
  assert.equal(_internal.detectRunner(proj).command, "npm test")
  assert.equal(run_tests.perm({}, { cwd: proj }).subject, "npm test", "the permission check sees the real command")
  out = await run_tests.run({}, { cwd: proj })
  assert.match(out, /^Result: FAILED \(exit \d+, [\d.]+ s\) - 1 passed, 1 failed \[node\]\. Command: npm test/)
  assert.match(out, /Failures:\n1\. breaks/)
  fs.writeFileSync(path.join(proj, "math.test.js"), "const t=require('node:test');t('adds',()=>{})\n")
  assert.match(await run_tests.run({}, { cwd: proj }), /^Result: PASSED \(exit 0/)
  await assert.rejects(run_tests.run({}, { cwd: fs.mkdtempSync(path.join(os.tmpdir(), "bdc-empty-")) }), /No test setup found/)

  /* ---- both tools are in the shared list (app and CLI) ---- */
  const names = require("../core/tools").ALL.map((t) => t.name)
  assert.ok(names.includes("run_tests") && names.includes("http_request"))
  assert.ok(docs.DOC_EXT.has(".docx") && docs.imageMime("x.JPG") === "image/jpeg")
  console.log("PASS run_tests, http_request, read for Word/Excel/PowerPoint/PDF and pictures")
})().catch((e) => { console.error(e); process.exit(1) })
