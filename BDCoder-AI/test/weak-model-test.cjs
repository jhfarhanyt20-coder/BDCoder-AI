"use strict"
// What trips weaker models in real chats: PowerShell noise around a program's
// error, here-docs, "no match" shown as a failure, blind second fixes, and no
// notes at all for models with an unknown name.
require("./isolate-home.cjs")
const assert = require("node:assert/strict")
const fs = require("fs"), os = require("os"), path = require("path")
const { hereDocs, plainErrors, onlySearched } = require("../core/ps-output")
const u = require("../core/agent/understand")
const { modelHints } = require("../core/agent/prompt")
const jobs = require("../core/jobs"), tools = require("../core/tools")

// notes for every model, also free gateways
for (const m of ["agnes-2.5-flash", "deepseek-v4.1-flash", "MiMo-V2.6-Flash", "free-ai", "vibecoder/free-72", "nvidia/nemotron"]) assert.match(modelHints(m), /Send all those calls in one reply/, m)
for (const m of ["claude-opus-5-5", "gpt-6", "gemini-3"]) assert.doesNotMatch(modelHints(m), /Send all those calls/, m)
assert.equal(modelHints(""), "")

// here-docs
assert.equal(hereDocs("python - <<'PY'\nprint(\"a\")\nPY"), "$env:PYTHONIOENCODING = 'utf-8'\n@'\nprint(\"a\")\n'@ | python -")
assert.match(hereDocs("cd \"C:\\x y\" && node - <<EOF\nlet a = 1\nEOF\n\"done\""), /^cd "C:\\x y" ;\n@'\nlet a = 1\n'@ \| node -\n"done"$/)
for (const c of ["python - <<PY\nprint($x)\nPY", "cat > a.txt <<'EOF'\nx\nEOF", "node a.js", "python - <<'PY'\n'@\nPY", "$s = @'\npython - <<'PY'\nx\nPY\n'@"]) assert.equal(hereDocs(c), c, c)

// PowerShell's own lines around a program's message
const noisy = "before\npython.exe : Traceback (most recent call last):\nAt line:6 char:69\n+ ... x'; python a.py\n+         ~~~~~~~~~~~\n    + CategoryInfo          : NotSpecified: (Traceback (most recent call last)::String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n  File \"a.py\", line 1\nNameError: x"
assert.equal(plainErrors(noisy), "before\nTraceback (most recent call last):\n \n  File \"a.py\", line 1\nNameError: x")
const real = "Get-Item : Cannot find path 'x'.\nAt line:1 char:1\n+ Get-Item x\n    + FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand"
assert.equal(plainErrors(real), real, "a real PowerShell error stays")

for (const c of ["findstr /N foo a.txt", "cmd /d /s /c \"findstr /N /C:\"\"foo\"\" a.cpp\"", "ls; where.exe adb", "type a | findstr x"]) assert.ok(onlySearched(c), c)
for (const c of ["findstr x a; node b.js", "npm test", "node findstr.js"]) assert.ok(!onlySearched(c), c)

// "it still does not work" after work was done
const did = [{ role: "assistant", parts: [{ type: "tool_call", name: "edit", args: {} }] }]
for (const t of ["হয় নাই ভাই", "same prob", "ekhono kaj kore na", "still not working", "বাটনটা কাজ করছে না"]) { assert.equal(u.kindOf(t, { worked: true }), "again", t); assert.notEqual(u.kindOf(t), "again", "nothing was done yet: " + t) }
for (const t of ["কাজ হয়েছে, ধন্যবাদ", "আচ্ছা ঠিক আছে", "it works now"]) assert.equal(u.kindOf(t, { worked: true }), null, t)
const msg = (text) => ({ role: "user", parts: [{ type: "text", text }] })
const first = msg("হয় নাই ভাই"), w = u.createWatch({ enabled: true })
assert.ok(w.onPrompt(first, [...did, first]))
assert.match(first.parts[1].text, /Get evidence before the next change/)
w.note("read", { path: "a.cpp" }, false)
assert.match(w.note("edit", { path: "a.cpp" }, false), /changed the code again without having run it/)
assert.equal(w.note("edit", { path: "a.cpp" }, false), "", "said once")
const second = msg("same prob"), w2 = u.createWatch({ enabled: true })
w2.onPrompt(second, [...did, first, second])
assert.match(second.parts[1].text, /report number 2/)
w2.note("read", { path: "out/app.log" }, false)
assert.equal(w2.note("edit", { path: "a.cpp" }, false), "", "it looked at the log first")
console.log("PASS notes for every model, evidence before the next fix")

;(async () => {
  if (process.platform === "win32") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-weak-"))
    const bash = (command) => tools.byName("bash").run({ command }, { cwd: dir, session: { id: "ses_weak", messages: [] }, emit() {}, stats: {}, askPermission: async () => true })
    const text = (r) => String(r && r.output != null ? r.output : r)
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n")
    fs.writeFileSync(path.join(dir, "bad.js"), "console.log('start'); throw new Error('real cause')")
    const [doc, none, bad] = (await Promise.all([bash("node - <<'JS'\nconsole.log(\"বাংলা \\\"q\\\"\", 'x'.length)\nJS"), bash("cmd /d /s /c \"findstr /N zzz a.txt\""), bash("node bad.js 2>&1")])).map(text)
    assert.match(doc, /বাংলা "q" 1/)
    assert.match(none, /found nothing/)
    assert.match(bad, /real cause/)
    assert.match(bad, /exit code 1/)
    assert.doesNotMatch(bad, /NativeCommandError|CategoryInfo/)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
    console.log("PASS on real PowerShell")
  }
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
