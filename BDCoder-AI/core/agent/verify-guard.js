"use strict"
/**
 * Check before done.
 *
 * The system prompt already says "never call a task done from the edit alone".
 * Strong models follow it; weaker ones often change files and answer "done"
 * without running anything. This watch enforces the rule at the harness level:
 *
 *  - It follows one run's tool calls: which files were changed, and whether
 *    anything that checks the work ran after the last change (tests, build,
 *    lint, running the program, a browser/computer look, LSP diagnostics).
 *  - When the model is about to end the run, `beforeDone()` returns a short
 *    note (or null). The loop adds it as an agent-only message and lets the
 *    model continue, so it checks the work, or fixes a failed check, or says
 *    plainly what could not be checked.
 *  - It never loops: one note per set of new changes, at most MAX_NOTES per
 *    run. A model that answers "this cannot be checked here" is believed.
 *  - Docs-only changes (.md, .txt, ...) and scratch files need no check.
 *
 * Off with BDCODER_VERIFY_GUARD=off (the old VIBE_ name also works).
 */
const path = require("path")
const { envGet } = require("../env")

const MAX_NOTES = 2

const EDIT_TOOLS = new Set(["write", "edit", "multiedit", "apply_patch", "notebook_edit"])
// Tools whose call is itself a look at the result.
const CHECK_TOOLS = new Set(["notebook_run", "lsp", "design_check", "http_request"])
const LOOK_TOOL = /^(browser[._](snapshot|screenshot|navigate|open_?tab|tabs\.open|click|type)|computer_(screenshot|zoom))/i

// A shell command that runs, builds or tests something counts as a check.
const CHECK_CMD = new RegExp(
  [
    "\\b(test|tests|spec|pytest|unittest|jest|vitest|mocha|ava|tap|playwright|cypress)\\b",
    "\\b(build|compile|tsc|lint|eslint|prettier\\s+--check|ruff|flake8|mypy|pyright|clippy|vet|check|analy[sz]e)\\b",
    "\\b(npm|pnpm|yarn|bun|npx|deno)\\s+(run|test|start|exec|x)\\b",
    "\\b(node|python3?|py|ruby|php|java|dotnet|go|cargo|swift|kotlin|dart|flutter|electron|perl|Rscript|lua)\\b\\s+\\S",
    "\\b(make|cmake|ninja|msbuild|gradle|gradlew|mvn|ant|bazel|meson|gcc|clang|cl\\.exe|javac|rustc)\\b",
    "\\b(g|clang)\\+\\+", // no \\b after a plus sign
    "(^|[\\s;&|(])\\.{1,2}[\\\\/][\\w.\\\\/-]+",
    "\\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Start-Process)\\b",
  ].join("|"),
  "i",
)

const DOC_EXT = new Set([".md", ".markdown", ".txt", ".rst", ".adoc"])

function guardOn(env = process.env) {
  const v = String(envGet("VERIFY_GUARD", env) || "").trim().toLowerCase()
  return !["off", "0", "false", "no"].includes(v)
}

/** Paths a file-changing call touched (best effort; "" entries dropped). */
function editedPaths(name, args) {
  const a = args && typeof args === "object" ? args : {}
  if (name === "apply_patch") {
    const text = String(a.patch || a.input || a.diff || "")
    const out = []
    for (const m of text.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)) out.push(m[1].trim())
    for (const m of text.matchAll(/^\+\+\+ (?:b\/)?(.+)$/gm)) if (m[1].trim() !== "/dev/null") out.push(m[1].trim())
    return out.length ? out : ["(patch)"]
  }
  const p = a.path || a.file_path || a.filePath || a.notebook_path || a.file || ""
  return [String(p || "(file)")]
}

function needsCheck(file) {
  const f = String(file).replace(/\\/g, "/")
  if (/(^|\/)\.(vibe|bdcoder)-scratch\//i.test(f)) return false
  return !DOC_EXT.has(path.extname(f).toLowerCase())
}

/** The exit status a shell result reports, or null when it does not say. */
function exitCode(output) {
  const m = String(output || "").match(/\[exit code (-?\d+)/i) || String(output || "").match(/\bexit(?:ed with)? code[:\s]+(-?\d+)/i)
  return m ? Number(m[1]) : null
}

function isCheckCommand(command) {
  // Test-Path only looks whether a file is there
  return CHECK_CMD.test(String(command || "").replace(/\bTest-(?:Path|Connection|NetConnection)\b/gi, ""))
}

function short(list) {
  const names = [...new Set(list)].map((f) => String(f).replace(/\\/g, "/").split("/").slice(-2).join("/"))
  return names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ")
}

function createWatch({ enabled = guardOn() } = {}) {
  let changed = [] // files changed since the last check
  let changeSeq = 0 // bumps on every change, so one note covers one set of changes
  let notedSeq = -1
  let notes = 0
  let failed = null // { command, code } of a check that failed after the last change

  return {
    /** Feed every finished tool call (name as resolved, args, error flag, output text). */
    note(name, args, isError, output) {
      if (!enabled) return
      const n = String(name || "")
      if (EDIT_TOOLS.has(n)) {
        if (isError) return // nothing was written
        const files = editedPaths(n, args).filter(needsCheck)
        if (!files.length) return
        changed.push(...files)
        changeSeq++
        failed = null
        return
      }
      if (!changed.length && !failed) return
      if (n === "bash" || n === "shell") {
        const command = args && args.command
        if (!isCheckCommand(command)) return
        if (args && args.background) { changed = []; failed = null; return } // its result arrives later
        const code = exitCode(output)
        if (isError || (code != null && code !== 0)) failed = { command: String(command).slice(0, 200), code }
        else failed = null
        changed = []
        return
      }
      if (n === "run_tests") { // "Result: PASSED | FAILED | STOPPED ..."
        const passed = !isError && /^Result: PASSED/.test(String(output || ""))
        failed = passed ? null : { command: "run_tests", code: null }
        changed = []
        return
      }
      if (CHECK_TOOLS.has(n) || LOOK_TOOL.test(n)) {
        if (n === "notebook_run" && isError) { failed = { command: "notebook_run", code: null }; changed = []; return }
        changed = []
        if (!isError) failed = null
      }
    },

    /** Called when the model ends the run. Returns an agent-only note, or null to let it finish. */
    beforeDone() {
      if (!enabled || notes >= MAX_NOTES || notedSeq === changeSeq) return null
      if (failed) {
        notes++
        notedSeq = changeSeq
        const what = failed.command === "notebook_run" ? "the notebook run" : `\`${failed.command}\`${failed.code != null ? ` (exit code ${failed.code})` : ""}`
        return [
          "# Check failed",
          `The last check after your change failed: ${what}.`,
          "Do not report the task as done. Read that output, fix the cause and run the check again.",
          "If it cannot be fixed now, say clearly in your answer that it still fails, why, and what is left.",
        ].join("\n")
      }
      if (!changed.length) return null
      notes++
      notedSeq = changeSeq
      return [
        "# Check before you finish",
        `You changed ${short(changed)} and nothing has run since the last change.`,
        "Before you say it is done, check it the way a careful engineer would: run the project's tests, build or lint, or start the program and try the changed part, then read the real result.",
        "If it truly cannot be checked here (no way to run it, needs the user's login, device or key), do not invent a check: say in your answer exactly what was not checked and what the user should try.",
      ].join("\n")
    },
  }
}

module.exports = { createWatch, isCheckCommand, editedPaths, needsCheck, exitCode, guardOn, MAX_NOTES }
