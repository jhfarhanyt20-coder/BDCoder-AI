"use strict"
// Cell (notebook tools): read with summarized outputs, edit keeping valid
// nbformat and metadata, run through a mocked Jupyter, permissions and wiring.
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")

const home = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-notebook-"))
process.env.BDCODER_HOME = home
const root = path.join(__dirname, "..")
const fixture = path.join(__dirname, "fixtures", "notebook-sample.ipynb")
const nbTools = require("../core/tools/notebook")
const { notebook_read, notebook_edit, notebook_run } = nbTools
const { setRunner, NOT_INSTALLED } = nbTools._internal

function freshCopy(name = "sample.ipynb") {
  const dir = fs.mkdtempSync(path.join(home, "proj-"))
  const file = path.join(dir, name)
  fs.copyFileSync(fixture, file)
  return { dir, file }
}
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8"))
const session = () => ({ session: { id: "nb-" + Math.random().toString(16).slice(2) } })

const tests = []
const test = (name, fn) => tests.push([name, fn])

test("notebook_read lists cells with index, id, type and summarized outputs", async () => {
  const { dir } = freshCopy()
  const out = await notebook_read.run({ path: "sample.ipynb" }, { cwd: dir })
  assert.match(out, /4 cells, nbformat 4\.5, kernel python3/)
  assert.match(out, /\[0\] markdown id=intro01\n# Sales check\nA small sample notebook\./)
  assert.match(out, /\[1\] code id=load02 exec=1\nrows = \[3, 5, 8\]\nprint\('loaded', len\(rows\), 'rows'\)\n--- output ---\n\[stdout\] loaded 3 rows/)
  assert.match(out, /\[display\] \[image\/png image output omitted\]\n<Figure size 640x480 with 1 Axes>/)
  assert.match(out, /\[result\] 16/)
  assert.match(out, /\[error\] ZeroDivisionError: division by zero/)
  assert.ok(!out.includes("iVBORw0KGgo"), "image data never reaches the model")
  assert.ok(!out.includes("\u001b["), "ANSI codes are stripped")
  const none = await notebook_read.run({ path: "sample.ipynb", outputs: "none", offset: 1, limit: 2 }, { cwd: dir })
  assert.ok(!none.includes("--- output ---"))
  assert.match(none, /\(showing cells 1-2 of 4\)/)
  assert.ok(!none.includes("[0] markdown"))
})

test("notebook_read refuses non-notebooks and broken JSON clearly", async () => {
  const { dir } = freshCopy()
  fs.writeFileSync(path.join(dir, "bad.ipynb"), "{ nope")
  fs.writeFileSync(path.join(dir, "old.ipynb"), JSON.stringify({ nbformat: 3, worksheets: [] }))
  await assert.rejects(notebook_read.run({ path: "bad.ipynb" }, { cwd: dir }), /not valid notebook JSON/)
  await assert.rejects(notebook_read.run({ path: "old.ipynb" }, { cwd: dir }), /old nbformat 3/)
  await assert.rejects(notebook_read.run({ path: "x.py" }, { cwd: dir }), /is not a notebook \(\.ipynb\)/)
  await assert.rejects(notebook_read.run({ path: "missing.ipynb" }, { cwd: dir }), /Notebook not found/)
})

test("notebook_edit replace keeps metadata, ids and formatting; clears stale outputs", async () => {
  const { dir, file } = freshCopy()
  const c = { cwd: dir, ...session() }
  await assert.rejects(notebook_edit.run({ path: "sample.ipynb", index: 1, source: "x = 1" }, c), /Call notebook_read on it first\. Nothing was changed\./)
  await notebook_read.run({ path: "sample.ipynb" }, c)
  const before = load(file)
  const msg = await notebook_edit.run({ path: "sample.ipynb", cell_id: "load02", source: "rows = [1, 2]\nprint(rows)\n" }, c)
  assert.match(msg, /Replaced cell 1 \(id load02\) \(code\)/)
  const nb = load(file)
  assert.deepEqual(nb.metadata, before.metadata, "notebook metadata kept")
  assert.deepEqual(nb.cells[1].metadata, { collapsed: false }, "cell metadata kept")
  assert.deepEqual(nb.cells[1].source, ["rows = [1, 2]\n", "print(rows)\n"])
  assert.deepEqual(nb.cells[1].outputs, [])
  assert.equal(nb.cells[1].execution_count, null)
  assert.deepEqual(nb.cells[2], before.cells[2], "other cells untouched")
  assert.equal(nb.nbformat, 4)
  assert.equal(nb.nbformat_minor, 5)
  assert.match(fs.readFileSync(file, "utf8"), /^\{\r?\n "cells": \[\r?\n  \{/, "Jupyter's one-space indent kept")
  // type change: code -> markdown drops code-only fields
  await notebook_edit.run({ path: "sample.ipynb", index: 3, cell_type: "markdown" }, c)
  const md = load(file).cells[3]
  assert.equal(md.cell_type, "markdown")
  assert.ok(!("outputs" in md) && !("execution_count" in md))
})

test("notebook_edit insert and delete, by index and after an id", async () => {
  const { dir, file } = freshCopy()
  const c = { cwd: dir, ...session() }
  await notebook_read.run({ path: "sample.ipynb" }, c)
  let msg = await notebook_edit.run({ path: "sample.ipynb", action: "insert", index: 0, cell_type: "markdown", source: "Top note" }, c)
  assert.match(msg, /Inserted markdown cell at index 0 \(id [0-9a-f]{8}\)/)
  let nb = load(file)
  assert.equal(nb.cells.length, 5)
  assert.deepEqual(nb.cells[0].source, ["Top note"])
  assert.ok(!("outputs" in nb.cells[0]))
  msg = await notebook_edit.run({ path: "sample.ipynb", action: "insert", cell_id: "plot03", source: "total = sum(rows)" }, c)
  nb = load(file)
  assert.match(msg, /at index 4/)
  assert.equal(nb.cells[4].cell_type, "code")
  assert.deepEqual(nb.cells[4].outputs, [])
  assert.equal(nb.cells[4].execution_count, null)
  assert.equal(new Set(nb.cells.map((x) => x.id)).size, nb.cells.length, "ids are unique")
  await notebook_edit.run({ path: "sample.ipynb", action: "insert", source: "print('end')" }, c)
  assert.deepEqual(load(file).cells.at(-1).source, ["print('end')"])
  msg = await notebook_edit.run({ path: "sample.ipynb", action: "delete", cell_id: "fail04" }, c)
  assert.match(msg, /Deleted code cell 5 \(id fail04\); 6 cells left/)
  await assert.rejects(notebook_edit.run({ path: "sample.ipynb", action: "delete", index: 99 }, c), /out of range \(0-5; the notebook has 6 cells\)/)
  await assert.rejects(notebook_edit.run({ path: "sample.ipynb", action: "delete", cell_id: "nope" }, c), /No cell with id "nope"/)
  await assert.rejects(notebook_edit.run({ path: "sample.ipynb", action: "move", index: 1 }, c), /action must be replace, insert or delete/)
  // the result is still valid nbformat 4: every cell has the fields its type needs
  for (const cell of load(file).cells) {
    assert.ok(Array.isArray(cell.source) && typeof cell.metadata === "object" && cell.id)
    if (cell.cell_type === "code") assert.ok(Array.isArray(cell.outputs) && "execution_count" in cell)
  }
})

test("CRLF notebooks stay CRLF", async () => {
  const { dir, file } = freshCopy()
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"))
  const c = { cwd: dir, ...session() }
  await notebook_read.run({ path: "sample.ipynb" }, c)
  await notebook_edit.run({ path: "sample.ipynb", index: 2, source: "sum(rows) * 2" }, c)
  const raw = fs.readFileSync(file, "utf8")
  assert.ok(raw.includes("\r\n") && !/[^\r]\n/.test(raw))
  assert.deepEqual(JSON.parse(raw).cells[2].source, ["sum(rows) * 2"])
})

test("notebook_run: clear message when Jupyter is missing, nothing changed", async () => {
  const { dir, file } = freshCopy()
  const before = fs.readFileSync(file, "utf8")
  setRunner(async () => {
    const e = new Error("spawn jupyter ENOENT")
    e.code = "ENOENT"
    throw e
  })
  await assert.rejects(notebook_run.run({ path: "sample.ipynb", all: true }, { cwd: dir }), (e) => e.message === NOT_INSTALLED)
  setRunner(async (cmd) => (cmd === "jupyter" ? Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" })) : { code: 1, stdout: "", stderr: "C:\\Python\\python.exe: No module named jupyter" }))
  await assert.rejects(notebook_run.run({ path: "sample.ipynb", index: 1 }, { cwd: dir }), /Jupyter is not installed .*pip install jupyter/)
  assert.equal(fs.readFileSync(file, "utf8"), before)
  await assert.rejects(notebook_run.run({ path: "sample.ipynb", index: 0 }, { cwd: dir }), /markdown cell; only code cells run/)
  await assert.rejects(notebook_run.run({ path: "sample.ipynb" }, { cwd: dir }), /Say what to run/)
})

test("notebook_run one cell: earlier code cells run too, only that cell's outputs are written", async () => {
  const { dir, file } = freshCopy()
  let seen
  setRunner(async (cmd, args) => {
    seen = { cmd, args }
    const input = args.at(-1)
    const outDir = args[args.indexOf("--output-dir") + 1]
    const outName = args[args.indexOf("--output") + 1]
    const nb = JSON.parse(fs.readFileSync(input, "utf8"))
    nb.cells.forEach((cell, k) => {
      cell.execution_count = k + 1
      cell.outputs = [{ output_type: "stream", name: "stdout", text: [`ran ${cell.id}\n`] }]
    })
    fs.writeFileSync(path.join(outDir, outName), JSON.stringify(nb))
    return { code: 0, stdout: "", stderr: "[NbConvertApp] Writing" }
  })
  const out = await notebook_run.run({ path: "sample.ipynb", cell_id: "plot03" }, { cwd: dir })
  assert.equal(seen.cmd, "jupyter")
  assert.deepEqual(seen.args.slice(0, 4), ["nbconvert", "--to", "notebook", "--execute"])
  assert.match(out, /Ran cell 2 \(after the 1 code cells above it\)/)
  assert.match(out, /\[2\] exec=2\n\[stdout\] ran plot03/)
  const nb = load(file)
  assert.equal(nb.cells[2].outputs[0].text[0], "ran plot03\n")
  assert.equal(nb.cells[2].execution_count, 2)
  assert.equal(nb.cells[1].outputs[0].text[0], "loaded 3 rows\n", "the earlier cell keeps its old output")
  assert.equal(nb.cells[3].outputs[0].ename, "ZeroDivisionError", "later cells untouched")
  assert.deepEqual(nb.metadata, load(fixture).metadata)

  const all = await notebook_run.run({ path: "sample.ipynb", all: true }, { cwd: dir })
  assert.match(all, /Ran all 3 code cells/)
  assert.equal(load(file).cells[3].outputs[0].text[0], "ran fail04\n")
})

test("notebook_run reports a kernel error and keeps the error output", async () => {
  const { dir, file } = freshCopy()
  setRunner(async (cmd, args) => {
    const nb = JSON.parse(fs.readFileSync(args.at(-1), "utf8"))
    nb.cells[0].outputs = [{ output_type: "error", ename: "NameError", evalue: "name 'x' is not defined", traceback: [] }]
    fs.writeFileSync(path.join(args[args.indexOf("--output-dir") + 1], "output.ipynb"), JSON.stringify(nb))
    return { code: 1, stdout: "", stderr: "CellExecutionError" }
  })
  const out = await notebook_run.run({ path: "sample.ipynb", index: 1 }, { cwd: dir })
  assert.match(out, /it stopped on an error/)
  assert.match(out, /\[error\] NameError: name 'x' is not defined/)
  assert.equal(load(file).cells[1].outputs[0].ename, "NameError")
  setRunner(async () => ({ code: 1, stdout: "", stderr: "Kernel died" }))
  await assert.rejects(notebook_run.run({ path: "sample.ipynb", index: 1 }, { cwd: dir }), /Jupyter could not run the notebook; nothing was changed\.\nKernel died/)
})

test("permissions: read is free, edit asks like file edits, run asks like a command", () => {
  const { DEFAULT_RULES, decide } = require("../core/perm/rules")
  const c = { cwd: home }
  const r = notebook_read.perm({ path: "a.ipynb" }, c)
  const e = notebook_edit.perm({ path: "a.ipynb" }, c)
  const x = notebook_run.perm({ path: "a.ipynb" }, c)
  assert.deepEqual([r.tool, e.tool, x.tool], ["read", "edit", "bash"])
  assert.equal(decide(DEFAULT_RULES, r.tool, r.subject), "allow")
  assert.equal(decide(DEFAULT_RULES, e.tool, e.subject), "ask")
  assert.equal(decide(DEFAULT_RULES, x.tool, x.subject), "ask")
  assert.deepEqual(notebook_edit.paths({ path: "a.ipynb" }, c), [path.join(home, "a.ipynb")])
})

test("tools are registered once in the tool list", () => {
  const tools = require("../core/tools")
  for (const n of ["notebook_read", "notebook_edit", "notebook_run"]) {
    assert.ok(tools.byName(n), n)
    assert.equal(tools.ALL.filter((t) => t.name === n).length, 1)
  }
  const names = tools.specs().map((s) => s.name)
  assert.equal(new Set(names).size, names.length, "no duplicate tool names")
})

;(async () => {
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      await fn()
    } catch (e) {
      failed++
      console.error(`FAIL notebook: ${name}\n`, e)
    }
  }
  setRunner(null)
  if (failed) process.exit(1)
  console.log(`PASS notebook: ${tests.length} checks (read with summarized outputs, edit replace/insert/delete keeping nbformat, run via Jupyter, missing Jupyter, permissions)`)
  process.exit(0)
})()
