"use strict"
/**
 * "It will work now" needs a look.
 *
 * verify-guard.js asks for a check after a change, and a build counts as one.
 * But a program that compiles does not have to work: in real chats "BUILD OK,
 * it works now" was answered with "no, it does not". So: when the last thing
 * after a change was only a build (or nothing at all) and the answer still
 * promises success, the agent is sent back once: start it and try the changed
 * part, or say plainly that it was not tried.
 *
 * An answer that already says so is left alone. The state is kept in
 * session.unproven, because a background build reports back in a new run.
 * Off with BDCODER_VERIFY_GUARD=off, like verify-guard.js.
 */
const { guardOn, editedPaths, needsCheck, isCheckCommand } = require("./verify-guard")

const EDIT = /^(?:write|edit|multiedit|apply_patch|notebook_edit)$/
const LOOK = /^(?:browser[._](?:snapshot|screenshot|navigate|open_?tab|tabs\.open|click|type|evaluate|wait)|computer_(?:screenshot|zoom|click|key|type))|^(?:run_tests|notebook_run|http_request|design_check)$/i
const MAX_NOTES = 2

const TEST = /\b(?:tests?|spec|pytest|unittest|jest|vitest|mocha|ctest|playwright|cypress)\b/i
const BUILD = /\b(?:build|rebuild|compile|py_compile|compileall|tsc|lint|eslint|prettier|ruff|flake8|mypy|pyright|clippy|vet|msbuild|cmake|ninja|make|gcc|clang|cl(?:\.exe)?|link|windres|javac|rustc|dumpbin|install|restore|publish)\b|\b(?:g|clang)\+\+|\.(?:sln|vcxproj|csproj)\b|--(?:check|version)\b|\bnode\s+(?:-c|--check)\b/i
// & "C:\x\app.exe", .\app.exe, C:\x\app.exe, & $exe, Start-Process app
const STARTS = /^\s*(?:&\s*)?(?:"[^"]+\.(?:exe|bat|cmd|ps1)"|'[^']+\.(?:exe|bat|cmd|ps1)'|[^\s"'=]+\.(?:exe|bat|cmd|ps1))(?:\s|$)|^\s*&\s*\$\w+(?:\s|$)|\bStart-Process\b/i
// looking at files, version control, stopping things: never a run of the program
const NOT_IT = /^\s*(?:&\s*)?["']?(?:git|gh|taskkill|stop-process|get-\w+|test-path|remove-item|copy-item|where|findstr|select-string)\b/i
const HARMLESS = /^\s*(?:cd|set-location|\$[\w:]+\s*=\s*["'][^"']*["']\s*$)/i

/** The single commands of a line, without commit messages. */
const parts = (command) => String(command || "").replace(/\s-m\s+(?:"[^"]*"|'[^']*'|@'[\s\S]*?'@)/g, " ").split(/&&|\|\||[;\n|]|\s&\s(?=\w)/).filter((p) => p.trim())

function runsPart(part) {
  if (HARMLESS.test(part) || NOT_IT.test(part)) return false
  if (TEST.test(part.replace(/\bTest-\w+/gi, ""))) return true
  if (BUILD.test(part)) return false
  return isCheckCommand(part) || STARTS.test(part.replace(/^\s*\$\w+\s*=\s*/, ""))
}

/** Does this command really run the thing (a test, the program), not only build it? */
const reallyRuns = (command) => parts(command).some(runsPart)

// A small program the agent wrote itself to try an idea ("holdtest.cpp"): useful,
// but it is not the user's program. Files in a test folder are the project's tests.
const PROBE = /test|probe|check|verif|try|sim|demo|repro/i
function probeName(file) {
  const f = String(file).replace(/\\/g, "/")
  if (/(^|\/)(?:tests?|spec|__tests__)\//i.test(f)) return ""
  const stem = f.split("/").pop().replace(/\.[^.]*$/, "")
  return PROBE.test(stem) || /(^|\/)\.(?:vibe|bdcoder)-scratch\//i.test(f) ? stem.toLowerCase() : ""
}

const PROMISE = new RegExp([
  "কাজ করবে(?!\\s*(?:না|কি|কিনা|তো\\s*\\?))", "কাজ করছে(?!\\s*না)", "(?:এবার|এখন)\\s*(?:ঠিকমতো\\s*|ঠিক\\s*)?(?:হবে|চলবে|খুলবে|আসবে)(?!\\s*না)",
  "ঠিক হয়ে (?:গেছে|গেল)", "ঠিক হয়েছে", "ঠিক করে (?:দিয়েছি|দিলাম|ফেলেছি)", "সমাধান (?:হয়ে|করে|হয়েছে)", "সম্পন্ন",
  "\\bkaj kor(?:be|che|tese)\\b(?!\\s*na)", "\\b(?:ebar|ekhon|ekn)\\s+(?:hobe|cholbe|thik)\\b", "\\bthik (?:kore dis|kore dil|hoye g|korechi)",
  "\\b(?:should|will) (?:now )?work\\b", "\\b(?:now works|works now|is (?:now )?(?:fixed|working)|all (?:done|fixed)|fixed (?:and|now))\\b",
].map((s) => s.normalize("NFC")).join("|"), "i")
const ADMITS = /(?:চালিয়ে|চালাই|চালানো|খুলে|রান|টেস্ট|পরীক্ষা|যাচাই)[^।\n]{0,40}(?:করিনি|করি নি|করি নাই|করা হয়নি|দেখিনি|দেখি নি|দেখি নাই|পারিনি|পারি নাই)|\b(?:run|test|check|try|chaliye|calaye)\w*\s+(?:kore\s+)?(?:korini|kori nai|dekhini|dekhi nai|parini)\b|\b(?:untested|unverified|not (?:yet )?(?:been )?(?:tested|verified|tried)|(?:have not|haven't|did not|didn't|could not|couldn't|cannot|can't) (?:yet )?(?:actually )?(?:tested|tried|verified|run it|test|try|verify|start it|check it)|(?:have not|haven't) run)\b/i
const norm = (s) => String(s || "").normalize("NFC")

const plain = (text) => norm(text).replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ")
const promises = (text) => PROMISE.test(plain(text))
const admits = (text) => ADMITS.test(plain(text))

function createClaimWatch({ enabled = guardOn(), carry = null } = {}) {
  let open = carry && Array.isArray(carry.files) && carry.files.length ? { files: carry.files.slice(-8), built: !!carry.built, probe: !!carry.probe } : null
  const probes = new Set() // own small test programs of this run
  let notes = 0
  let noted = false
  return {
    note(name, args, isError, output) {
      if (!enabled) return
      const n = String(name || "")
      if (EDIT.test(n)) {
        if (isError) return
        const all = editedPaths(n, args)
        for (const f of all) if (probeName(f)) probes.add(probeName(f))
        const files = all.filter((f) => needsCheck(f) && !probes.has(probeName(f)))
        if (!files.length) return
        open = { files: [...new Set([...(open ? open.files : []), ...files])].slice(-8), built: false }
        noted = false
        return
      }
      if (!open) return
      if (n === "bash" || n === "shell") {
        const command = args && args.command
        const runs = parts(command).filter(runsPart)
        if (runs.length && !isError && !/^Not run:/.test(String(output || ""))) {
          if (runs.every((p) => [...probes].some((x) => p.toLowerCase().includes(x)))) open.probe = true
          else open = null
        } else if (BUILD.test(command) || isCheckCommand(command)) open.built = true
      } else if (LOOK.test(n) && !isError) open = null
    },
    /** Agent-only note when the answer promises what nobody has seen, or null. */
    beforeDone(text) {
      if (!enabled || !open || noted || notes >= MAX_NOTES || !promises(text) || admits(text)) return null
      noted = true
      notes++
      const names = open.files.map((f) => String(f).replace(/\\/g, "/").split("/").pop()).slice(0, 4).join(", ")
      return [
        "# You promise more than you have seen",
        `Your answer says that it works or is fixed. After the last change (${names}) ${open.probe ? "you only ran your own small test program, not the user's program" : open.built ? "you only built it: that it compiles does not show that it works" : "nothing was run"}.`,
        "If you can start it here, do that now and try exactly the part the user asked for. If it fails, go on fixing.",
        "If only the user can try it (their game, device, login, or they told you not to open it), do not start it. Then correct your answer in one or two short lines, in their language: what is done, that you have NOT tried it, and the one thing they should try. Do not repeat the rest and never say it will work.",
      ].join("\n")
    },
    /** What a later run must still know (a background build reports there), or null. */
    state() { return open },
  }
}

module.exports = { createClaimWatch, reallyRuns, promises, admits, MAX_NOTES }
