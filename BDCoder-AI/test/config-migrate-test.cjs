"use strict"
/**
 * config.json: versioned migration, backups, validation, broken-file handling,
 * `bdcoder config check` and the app's one-time warning hook.
 */
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const config = require("../core/config")
const migrate = require("../core/config-migrate")

const FIXTURES = path.join(__dirname, "fixtures", "config")
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-config-"))
let n = 0
function homeWith(fixture) {
  const home = path.join(tmpRoot, `h${++n}`)
  fs.mkdirSync(home, { recursive: true })
  if (fixture) fs.copyFileSync(path.join(FIXTURES, fixture), path.join(home, "config.json"))
  return home
}
const files = (home) => fs.readdirSync(home).sort()

// The exact reader shipped in every release up to 0.3.33, kept here so the
// new loader can be compared against it value by value.
function legacyRead(file) {
  const bool = (v, f) => (typeof v === "boolean" ? v : f)
  const count = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0 }
  let raw = {}
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")) } catch {}
  const value = raw && raw.compaction && typeof raw.compaction === "object" ? raw.compaction : {}
  const keep = value.keep && typeof value.keep === "object" ? value.keep : {}
  return {
    compaction: {
      auto: bool(value.auto, true), keep: { tokens: count(keep.tokens) }, buffer: count(value.buffer),
      maxRuns: count(value.maxRuns), model: value.model ? String(value.model).trim() || null : null,
      background: bool(value.background, false),
    },
  }
}

const tests = []
const test = (name, fn) => tests.push([name, fn])
// softLimit is newer than the old reader: checked apart, the rest must be the same
const known = (home) => {
  const { softLimit, percent, ...rest } = config.readConfig(home).compaction
  assert.strictEqual(softLimit, 160000)
  assert.strictEqual(percent, 0)
  return { compaction: rest }
}

test("old fixtures load exactly as older releases read them", () => {
  for (const fixture of ["empty.json", "pre-version.json", "broken.json", "bad-values.json"]) {
    const expected = legacyRead(path.join(FIXTURES, fixture))
    assert.deepStrictEqual(known(homeWith(fixture)), expected, fixture)
  }
  assert.deepStrictEqual(known(homeWith(null)), legacyRead(path.join(tmpRoot, "missing.json")))
})

test("missing and empty files: defaults, no warning, nothing written", () => {
  const missing = homeWith(null)
  const r1 = config.checkConfig(missing)
  assert.strictEqual(r1.ok, true)
  assert.strictEqual(r1.exists, false)
  assert.deepStrictEqual(files(missing), [])
  const empty = homeWith("empty.json")
  const r2 = config.checkConfig(empty)
  assert.strictEqual(r2.ok, true)
  assert.deepStrictEqual(files(empty), ["config.json"])
  assert.strictEqual(fs.readFileSync(path.join(empty, "config.json"), "utf8"), "")
  assert.deepStrictEqual(config.readConfig(empty), { compaction: config.normalizeCompaction({}) })
})

test("pre-version file migrates once, keeps a backup and every unknown field", () => {
  const home = homeWith("pre-version.json")
  const original = fs.readFileSync(path.join(home, "config.json"), "utf8")
  const first = config.loadConfig(home)
  assert.deepStrictEqual(first.migrated && [first.migrated.from, first.migrated.to, first.migrated.saved], [0, migrate.CONFIG_VERSION, true])
  assert.deepStrictEqual(files(home), ["config.json", "config.json.bak-v0"])
  assert.strictEqual(fs.readFileSync(path.join(home, "config.json.bak-v0"), "utf8"), original, "backup is byte-for-byte the old file")
  const saved = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
  const before = JSON.parse(original)
  assert.strictEqual(saved.configVersion, migrate.CONFIG_VERSION)
  assert.deepStrictEqual({ ...saved, configVersion: undefined }, { ...before, configVersion: undefined }, "nothing but the version changed")
  assert.deepStrictEqual(saved.someOtherTool, { enabled: true, list: [1, 2, 3] })
  assert.strictEqual(saved.compaction.futureKnob, "stay")
  assert.strictEqual(saved.compaction.keep.note, "kept by hand")
  assert.strictEqual(first.config.compaction.buffer, 4096)
  assert.strictEqual(first.config.compaction.model, "summary-profile")
  assert.deepStrictEqual(first.problems, [], "a numeric string is accepted as before")
  // Second load: no migration, no new backup.
  const second = config.loadConfig(home)
  assert.strictEqual(second.migrated, null)
  assert.deepStrictEqual(files(home), ["config.json", "config.json.bak-v0"])
})

test("migration never overwrites an existing backup", () => {
  const home = homeWith("pre-version.json")
  fs.writeFileSync(path.join(home, "config.json.bak-v0"), "older backup")
  config.loadConfig(home)
  const list = files(home)
  assert.strictEqual(fs.readFileSync(path.join(home, "config.json.bak-v0"), "utf8"), "older backup")
  assert.strictEqual(list.filter((f) => f.startsWith("config.json.bak-v0.")).length, 1)
})

test("check mode is read-only", () => {
  const home = homeWith("pre-version.json")
  const original = fs.readFileSync(path.join(home, "config.json"), "utf8")
  const report = config.checkConfig(home, { write: false })
  assert.strictEqual(report.migrated.saved, false)
  assert.strictEqual(report.configVersion, migrate.CONFIG_VERSION)
  assert.deepStrictEqual(files(home), ["config.json"])
  assert.strictEqual(fs.readFileSync(path.join(home, "config.json"), "utf8"), original)
  const broken = homeWith("broken.json")
  config.checkConfig(broken, { write: false })
  assert.deepStrictEqual(files(broken), ["config.json"])
})

test("broken JSON keeps a copy, uses defaults and warns", () => {
  const home = homeWith("broken.json")
  const original = fs.readFileSync(path.join(home, "config.json"), "utf8")
  const report = config.checkConfig(home)
  assert.strictEqual(report.ok, false)
  assert.ok(report.broken && report.broken.copy)
  assert.match(report.messages[0], /^Error: config\.json is not valid JSON .*A copy was kept at .*config\.json\.broken-[0-9a-f]{8}\. Using default settings/)
  assert.strictEqual(fs.readFileSync(report.broken.copy, "utf8"), original)
  assert.strictEqual(fs.readFileSync(path.join(home, "config.json"), "utf8"), original, "the original is left for the user to fix")
  assert.deepStrictEqual(config.readConfig(home), { compaction: config.normalizeCompaction({}) })
  config.checkConfig(home)
  assert.strictEqual(files(home).filter((f) => f.includes(".broken-")).length, 1, "the same broken file is copied only once")
  // Saving from the app replaces the broken file, but the copy stays.
  const saved = config.updateCompaction(home, { auto: false })
  assert.strictEqual(saved.auto, false)
  const doc = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
  assert.strictEqual(doc.configVersion, migrate.CONFIG_VERSION)
  assert.strictEqual(fs.readFileSync(report.broken.copy, "utf8"), original)
})

test("a JSON value that is not an object is treated as broken", () => {
  for (const body of ["[1,2]", "42", "\"text\"", "null"]) {
    const home = homeWith(null)
    fs.writeFileSync(path.join(home, "config.json"), body)
    const report = config.checkConfig(home)
    assert.strictEqual(report.ok, false, body)
    assert.match(report.messages[0], /does not contain a JSON object/)
    assert.deepStrictEqual(config.readConfig(home), { compaction: config.normalizeCompaction({}) })
  }
})

test("bad values are reported clearly and replaced by defaults", () => {
  const home = homeWith("bad-values.json")
  const report = config.checkConfig(home)
  const byPath = Object.fromEntries(report.problems.map((p) => [p.path, p.message]))
  assert.match(byPath["compaction.auto"], /must be true or false \(got "yes"\); using true/)
  assert.match(byPath["compaction.keep.tokens"], /cannot be negative \(got -50\); using 0/)
  assert.match(byPath["compaction.buffer"], /must be a whole number 0 or more \(got "lots"\); using 0/)
  assert.match(byPath["compaction.background"], /must be true or false \(got 1\); using false/)
  assert.strictEqual(byPath["compaction.maxRuns"], undefined)
  assert.strictEqual(report.problems.length, 4)
  const c = config.readConfig(home).compaction
  assert.deepStrictEqual(c, { auto: true, keep: { tokens: 0 }, buffer: 0, softLimit: 160000, percent: 0, maxRuns: 2, model: null, background: false })
  assert.deepStrictEqual(files(home), ["config.json"], "a current-version file is not rewritten")
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).extra, 42)
})

test("wrong shapes never throw", () => {
  const cases = [{ compaction: 5 }, { compaction: [] }, { compaction: { keep: "x", model: 7 } }, { configVersion: "two" }, { configVersion: -1, compaction: null }]
  for (const doc of cases) {
    const home = homeWith(null)
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(doc))
    const report = config.checkConfig(home)
    assert.ok(Array.isArray(report.messages))
    assert.deepStrictEqual(known(home), legacyRead(path.join(home, "config.json.bak-v0")), JSON.stringify(doc))
  }
  const home = homeWith(null)
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ configVersion: "two", keepMe: true }))
  const report = config.checkConfig(home)
  assert.ok(report.messages.some((m) => /configVersion must be a whole number/.test(m)))
  const doc = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
  assert.deepStrictEqual(doc, { configVersion: migrate.CONFIG_VERSION, keepMe: true })
})

test("a file from a newer app is used as is and never downgraded", () => {
  const home = homeWith(null)
  const body = JSON.stringify({ configVersion: migrate.CONFIG_VERSION + 5, compaction: { auto: false }, newThing: { a: 1 } })
  fs.writeFileSync(path.join(home, "config.json"), body)
  const report = config.checkConfig(home)
  assert.ok(report.messages.some((m) => /written by a newer BDCoder AI/.test(m)))
  assert.strictEqual(config.readConfig(home).compaction.auto, false)
  assert.strictEqual(fs.readFileSync(path.join(home, "config.json"), "utf8"), body)
  config.updateCompaction(home, { maxRuns: 4 })
  const doc = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
  assert.strictEqual(doc.configVersion, migrate.CONFIG_VERSION + 5)
  assert.deepStrictEqual(doc.newThing, { a: 1 })
  assert.strictEqual(doc.compaction.maxRuns, 4)
})

test("updateCompaction migrates first and keeps unknown fields", () => {
  const home = homeWith("pre-version.json")
  config.updateCompaction(home, { auto: true })
  assert.ok(files(home).includes("config.json.bak-v0"))
  const doc = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))
  assert.strictEqual(doc.configVersion, migrate.CONFIG_VERSION)
  assert.strictEqual(doc.compaction.auto, true)
  assert.strictEqual(doc.compaction.futureKnob, "stay")
  assert.deepStrictEqual(doc.someOtherTool, { enabled: true, list: [1, 2, 3] })
  const fresh = homeWith(null)
  config.updateCompaction(fresh, { buffer: 100 })
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(fresh, "config.json"), "utf8")).configVersion, migrate.CONFIG_VERSION)
})

test("every migration step upgrades exactly one version", () => {
  assert.strictEqual(migrate.MIGRATIONS.length, migrate.CONFIG_VERSION)
  for (let v = 0; v < migrate.CONFIG_VERSION; v++) {
    const out = migrate.migrateDocument({ configVersion: v || undefined, unknown: { deep: [v] } })
    assert.strictEqual(out.to, migrate.CONFIG_VERSION)
    assert.deepStrictEqual(out.doc.unknown, { deep: [v] })
  }
})

test("bdcoder config check prints problems and never rewrites the file", async () => {
  const { runCommand } = require("../cli/actions")
  const run = async (home, flags = {}) => {
    let text = ""
    const out = { write: (s) => { text += s } }
    const before = process.exitCode
    await runCommand({ vibe: { control: { call: async () => { throw new Error("no engine call expected") } } }, flags, dir: home, home, out }, ["config", "check"])
    const code = process.exitCode
    process.exitCode = before
    return { text, code }
  }
  const bad = homeWith("bad-values.json")
  const r1 = await run(bad)
  assert.match(r1.text, /Warning: compaction\.auto must be true or false/)
  assert.match(r1.text, /Warning: compaction\.buffer must be a whole number/)
  assert.strictEqual(r1.code, 1)
  const old = homeWith("pre-version.json")
  const r2 = await run(old)
  assert.match(r2.text, /Config version 1; this app uses 1\./)
  assert.match(r2.text, /upgraded from version 0 to 1 the next time it is loaded/)
  assert.match(r2.text, /No problems found\./)
  assert.deepStrictEqual(files(old), ["config.json"])
  const broken = homeWith("broken.json")
  const r3 = await run(broken, { json: true })
  const parsed = JSON.parse(r3.text)
  assert.strictEqual(parsed.ok, false)
  assert.match(parsed.messages[0], /not valid JSON/)
  assert.deepStrictEqual(files(broken), ["config.json"])
})

test("the app shows config problems once in its warning banner", () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n")
  const backend = read("electron/backend.cjs")
  assert.match(backend, /configCheck: async \(\) => require\("\.\.\/core\/config"\)\.checkConfig\(home\)/)
  assert.match(backend, /"setCompactionSettings","configCheck",/)
  assert.match(read("electron/preload.cjs"), /configCheck: call\("configCheck"\)/)
  const app = read("renderer/app.js")
  assert.match(app, /let configWarningShown = false/)
  assert.match(app, /if \(configWarningShown \|\| typeof vibe\.configCheck !== "function"\) return\n  configWarningShown = true/)
  assert.match(app, /showError\("Settings file problem", [^\n]+\{ key: "config-check", tone: "warning" \}\)/)
  assert.match(app, /async function loadCompactionSettings\(\{ silent = false \} = \{\}\) \{\n  showConfigWarningOnce\(\)/)
})

;(async () => {
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      await fn()
      console.log(`ok - ${name}`)
    } catch (error) {
      failed++
      console.error(`not ok - ${name}\n${error && error.stack || error}`)
    }
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  if (failed) {
    console.error(`config-migrate-test: ${failed} failed`)
    process.exit(1)
  }
  console.log(`config-migrate-test: ${tests.length} passed`)
})()
