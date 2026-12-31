"use strict"
/**
 * Windows PowerShell prints one table layout per run: after
 *   Get-PSDrive | Select-Object Used,Free; Get-ChildItem | Select-Object Name
 * the second list comes out as empty lines, because it has other columns. The
 * agent then believes there is nothing there. Each such list is therefore
 * turned into text by itself. Only plain statements are touched; anything that
 * is not clearly understood stays exactly as it was written.
 */

/** Top-level statements: [{ start, end, pipe }] - end is behind the last code character, pipe the last top-level "|". */
function statements(cmd) {
  const out = []
  const open = []
  let start = 0, end = 0, pipe = -1, code = false
  const push = (next) => {
    if (code) out.push({ start, end, pipe })
    start = end = next
    pipe = -1
    code = false
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i], two = cmd.slice(i, i + 2)
    if (two === "@'" || two === '@"') { // here-string: ends with '@ at the start of a line
      const stop = cmd.indexOf("\n" + two[1] + "@", i)
      if (stop < 0) return null
      i = stop + 2
      end = i + 1
      code = true
      continue
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1
      for (; j < cmd.length; j++) {
        if (ch === '"' && cmd[j] === "`") { j++; continue }
        if (ch === '"' && cmd[j] === "$" && cmd[j + 1] === "(") return null // code inside a text: leave it all alone
        if (cmd[j] === ch) { if (cmd[j + 1] === ch) j++; else break }
      }
      if (j >= cmd.length) return null
      i = j
      end = i + 1
      code = true
      continue
    }
    if (two === "<#") { const stop = cmd.indexOf("#>", i); if (stop < 0) return null; i = stop + 1; continue }
    if (ch === "#" && (i === 0 || /[\s;|({]/.test(cmd[i - 1]))) { const stop = cmd.indexOf("\n", i); if (stop < 0) break; i = stop - 1; continue }
    if (ch === "`") { i++; if (cmd[i] === "\r") i++; end = Math.min(cmd.length, i + 1); code = true; continue }
    if ("({[".includes(ch)) open.push(ch)
    else if (")}]".includes(ch)) { if (!open.length) return null; open.pop() }
    else if (!open.length) {
      if (ch === ";") { push(i + 1); continue }
      if (ch === "\n") { if (!/[|,]\s*$/.test(cmd.slice(start, end))) push(i + 1); continue }
      if (two === "&&" || two === "||") { push(i + 2); i++; continue }
      if (ch === "|") pipe = i
    }
    if (!/\s/.test(ch)) { end = i + 1; code = true }
  }
  if (open.length) return null
  push(cmd.length)
  return out
}

const KEYWORD = /^\s*(?:if|else|elseif|foreach|for|while|do|until|switch|try|catch|finally|function|filter|param|return|throw|exit|break|continue|begin|process|end|class|enum|trap|data|using|dynamicparam)\b/i
const ASSIGNS = /^\s*(?:\[[^\]]*\]\s*)*\$[\w:]+(?:\.\w+|\[[^\]]*\])*\s*[-+*/%]?=/
const QUIET = /\s-(?:ErrorAction|EA)(?::|\s+)["']?(?:SilentlyContinue|Ignore|0)\b/i

/** Does this last pipeline step make rows with columns of its own? */
function makesRows(step) {
  const m = /^\s*(Select-Object|select|Measure-Object|measure|Group-Object|group|Compare-Object|compare|diff)(?=\s|$)([\s\S]*)$/i.exec(step)
  if (!m) return false
  if (/[<>]/.test(m[2])) return false
  if (!/^select/i.test(m[1])) return true
  if (/\s-exp/i.test(m[2])) return false // -ExpandProperty gives plain values
  const rest = m[2].replace(/\s-(?:First|Last|Skip|SkipLast|Index)(?::|\s+)[\w$.,]+/gi, " ").replace(/\s-(?:Unique|Wait)\b/gi, " ").trim()
  return !!rest // without named columns the lines pass through as they are
}

/** The command with every list of its own printed by itself. */
function separateTables(command) {
  const cmd = String(command || "")
  if (!/\b(?:select|measure|group|compare|diff)\b|-Object\b/i.test(cmd)) return cmd
  const list = statements(cmd)
  if (!list || list.length < 2) return cmd
  let out = cmd
  for (const s of list.reverse()) {
    const text = cmd.slice(s.start, s.end)
    if (s.pipe < 0 || KEYWORD.test(text) || ASSIGNS.test(text) || !makesRows(cmd.slice(s.pipe + 1, s.end))) continue
    out = `${out.slice(0, s.end)} | Out-String -Stream -Width 300 | ForEach-Object { $_.TrimEnd() }${out.slice(s.end)}`
  }
  return out
}

/** "Get-Process x -ErrorAction SilentlyContinue" at the end: nothing found is an answer, not a failed command. */
function quietEnd(command) {
  const list = statements(String(command || ""))
  if (!list || !list.length) return false
  if (/&&|\|\|/.test(command)) return false // an earlier step may be the one that failed
  const last = list[list.length - 1]
  const text = String(command).slice(last.start, last.end)
  return !KEYWORD.test(text) && QUIET.test(text.replace(/'[^']*'|"[^"]*"/g, "''")) && /^\s*(?:Get|Select|Test|Resolve|Find|Stop|Remove)-\w+/i.test(text)
}

/**
 * python - <<'PY' ... PY does not exist in PowerShell, but models write it all
 * the time. The same thing here is a literal here-string piped to the program.
 * Only a text that bash would not have changed either is taken over.
 */
function hereDocs(command) {
  const cmd = String(command || "")
  const m = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\r?\n([\s\S]*?)\r?\n?^[ \t]*\2[ \t]*$/m.exec(cmd)
  if (!m) return cmd
  const body = m[4]
  if ((!m[1] && /[$`\\]/.test(body)) || /^'@/m.test(body) || /^\s*[|<>&]/.test(m[3]) || cmd.lastIndexOf("@'", m.index) > cmd.lastIndexOf("'@", m.index)) return cmd
  const head = cmd.slice(0, m.index)
  const and = head.lastIndexOf("&&")
  const start = Math.max(head.lastIndexOf(";"), and < 0 ? -1 : and + 1, head.lastIndexOf("\n")) + 1
  const program = head.slice(start).trim()
  if (!/^(?:&\s*)?["']?(?:[^"'|<>]*[\\/])?(?:python[\d.]*|py|node|ruby|perl|php|bash|sh|sqlite3|psql|mysql)(?:\.exe)?["']?(?:\s[^|<>]*)?$/i.test(program)) return cmd
  const after = cmd.slice(m.index + m[0].length)
  const utf8 = /python|\bpy\b/i.test(program) ? "$env:PYTHONIOENCODING = 'utf-8'\n" : ""
  // "cd x && python - <<PY": the text has to start on a line of its own
  const before = head.slice(0, start).replace(/&&\s*$/, ";")
  return hereDocs(`${before}${before.trim() ? "\n" : ""}${utf8}@'\n${body}\n'@ | ${program}${m[3]}${after}`)
}

/**
 * PowerShell wraps the first line a program writes to stderr in six lines of its
 * own ("At line:6 char:69 ... FullyQualifiedErrorId : NativeCommandError"). That
 * looks like a fault of the command and hides the real message: only the
 * program's own words stay.
 */
function plainErrors(text) {
  const s = String(text || "")
  if (!s.includes("NativeCommandError")) return s
  const lines = s.split("\n")
  const out = []
  for (const line of lines) {
    if (!/^\s*\+ FullyQualifiedErrorId : NativeCommandError(?:Message)?\s*$/.test(line)) { out.push(line); continue }
    let from = -1
    for (let i = out.length - 1; i >= 0 && i >= out.length - 14; i--) if (/^At (?:line|[A-Za-z]:\\.*):\d+ char:\d+\s*$/.test(out[i])) { from = i; break }
    if (from < 0) { out.push(line); continue }
    out.length = from
    // "python.exe : Traceback ..." -> "Traceback ..."
    for (let i = from - 1; i >= 0 && i >= from - 4; i--) {
      const own = /^\S[^:\n]{0,200}? : (?=\S)/.exec(out[i])
      if (own && /^(?:[^\s:]|[A-Za-z]:(?=\\)| )+$/.test(own[0].slice(0, -3))) { out[i] = out[i].slice(own[0].length); break }
    }
  }
  return out.join("\n")
}

/** The last step only searched ("findstr x f", "a | Select-String b", where.exe): exit 1 without an error means "no match". */
function onlySearched(command) {
  const list = statements(String(command || ""))
  const text = list && list.length ? String(command).slice(list[list.length - 1].start, list[list.length - 1].end) : ""
  return /^\s*(?:cmd(?:\.exe)?\s+(?:\/\w\s+)*"?\s*)?(?:findstr|grep|rg|where\.exe|git\s+grep)\b[^|&]*$/i.test(text) || /\|\s*(?:findstr|grep|rg)\b[^|&]*$/i.test(text)
}

module.exports = { statements, separateTables, quietEnd, hereDocs, plainErrors, onlySearched }
