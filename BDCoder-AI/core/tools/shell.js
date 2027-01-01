"use strict"
/** Shell tools: bash and the background shell jobs (shellList, shellOutput, shellInput). */
const fs = require("fs")
const path = require("path")
const { homeDir } = require("../util")
const jobs = require("../jobs")
const { redactText } = require("../harness/guard")
const { hasDynamicShell } = require("../perm/builtin")
const { clip } = require("./common")
const { onlySearched } = require("../ps-output")


/**
 * After a failed command on Windows PowerShell 5.1: one short line per
 * bash-only habit that appears in the command, so the next try works.
 */
function shellHint(command, output) {
  if (process.platform !== "win32") return ""
  const raw = String(command)
  // Text in quotes runs somewhere else (adb shell "ps | grep x", python code): grep and /dev/null are right there.
  const cmd = raw.replace(/"(?:\\"|`"|[^"])*"|'[^']*'/g, '""')
  const tips = []
  if (/\|\|/.test(cmd)) tips.push('use "a; if (-not $?) { b }" instead of "||"')
  if (/(^|[;&|]\s*)export\s+\w+=/.test(cmd) || /(^|[;&|]\s*)[A-Z_][A-Z0-9_]*=\S+\s+\w/.test(cmd)) tips.push('set variables with $env:NAME = "value"; (not export or NAME=value cmd)')
  if (/\/dev\/null/.test(cmd)) tips.push("use $null instead of /dev/null")
  if (/<<\s*['"]?\w+/.test(cmd)) tips.push("here-docs (<<EOF) do not exist; write the text to a file with the write tool first")
  if (/(^|[\s;|&(])head\s+-n?\s*\d|(^|[\s;|&(])head\b/.test(cmd)) tips.push("use Select-Object -First N instead of head")
  if (/(^|[\s;|&(])tail\b/.test(cmd)) tips.push("use Select-Object -Last N (or Get-Content -Tail N) instead of tail")
  if (/(^|[\s;|&(])grep\b/.test(cmd)) tips.push("use Select-String (or the grep tool) instead of grep")
  if (/(^|[\s;|&(])touch\b/.test(cmd)) tips.push("create files with the write tool or New-Item -ItemType File")
  if (/(^|[\s;|&(])which\b/.test(cmd)) tips.push("use (Get-Command name).Source instead of which")
  if (/(^|[\s;|&(])(sed|awk)\b/.test(cmd)) tips.push("edit files with the edit tool instead of sed/awk")
  if (/(^|[\s;|&(])rm\s+-rf?\b/.test(cmd)) tips.push("use Remove-Item -Recurse -Force path instead of rm -rf")
  if (/(^|[\s;|&(])mkdir\s+-p\b/.test(cmd)) tips.push("use New-Item -ItemType Directory -Force path instead of mkdir -p")
  if (inlineScript(raw)) tips.push("PowerShell changes the quotes and backslashes inside python -c / node -e code; write the code to a file in ./.vibe-scratch with the write tool and run that file instead")
  if (/\\"/.test(raw) && !inlineScript(raw)) tips.push('\\" does not escape a quote in PowerShell: put the path in single quotes, or use a PowerShell command (Get-ChildItem, Get-Item) instead of cmd.exe')
  if (/\\WindowsApps\\/i.test(raw) && /access is denied/i.test(String(output))) tips.push("programs inside C:\\Program Files\\WindowsApps cannot be started directly; copy the program's folder into ./.vibe-scratch and run the copy")
  if (!tips.length && /is not recognized as (the name of )?a cmdlet|is not recognized as an internal or external command/i.test(String(output))) {
    tips.push("that program is not installed or not on PATH; check with (Get-Command name) or use another tool")
  }
  return tips.length ? `\nHint (Windows PowerShell 5.1): ${tips.join("; ")}.` : ""
}

/**
 * `python - <<'EOF' ... EOF` is bash, but what it means is clear: the code goes
 * to a file and is read from there. Returns { command, files } or null.
 */
function hereDocs(command, dir) {
  if (process.platform !== "win32") return null
  const files = []
  const out = String(command || "").replace(/(^|[;\n|&]\s*)((?:"[^"\n]+"|'[^'\n]+'|[^\s"';|&<]+))((?:\s+-[A-Za-z]+)*)(?:\s+-)?\s*<<\s*(['"]?)([A-Za-z_]\w*)\4[ \t]*\r?\n([\s\S]*?)\r?\n\5[ \t]*(?=\r?\n|$)/g, (all, before, program, flags, quoted, _end, body) => {
    const name = program.replace(/^["']|["']$/g, "").replace(/^.*[\\/]/, "")
    if (!/^(?:python3?|py|node)(?:\.exe)?$/i.test(name)) return all
    if (!quoted && /[$`]/.test(body)) return all // bash would fill these in
    const file = path.join(dir, `code-${process.pid}-${Date.now().toString(36)}-${files.length}.${/^node/i.test(name) ? "js" : "py"}`)
    fs.writeFileSync(file, body.replace(/\r\n/g, "\n") + "\n")
    files.push(file)
    const exe = /^["']/.test(program) ? `"${program.slice(1, -1)}"` : program
    return `${before}cmd.exe /d /s /c '${exe}${flags} - < "${file}"'`
  })
  return files.length ? { command: out, files } : null
}

/** python -c / node -e with quotes or backslashes in the code: PowerShell 5.1 mangles those. */
function inlineScript(command) {
  const m = /(?:^|[\s;|&(])(?:python3?|py|node)(?:\.exe)?\s+(?:-[A-Za-z]+\s+)*-(?:c|e)\s+([\s\S]+)/i.exec(String(command || ""))
  if (!m) return false
  const code = m[1]
  return /\\/.test(code) || (code.match(/"/g) || []).length > 2 || /'[^']*"|"[^"]*'/.test(code)
}

/** Files a command sends its own output to (*> f, > f, 2>> f, Out-File f, Tee-Object f, Start-Transcript f). */
function redirectTargets(command, cwd) {
  const cmd = String(command || "")
  const found = []
  const add = (raw) => {
    let p = String(raw || "").trim().replace(/^['"]|['"]$/g, "")
    if (!p || /^\$null$/i.test(p) || /^&\d$/.test(p) || p.startsWith("$") || p.startsWith("-")) return
    if (/^nul$/i.test(p) || p === "/dev/null") return
    try { p = path.resolve(cwd || process.cwd(), p) } catch { return }
    if (!found.includes(p)) found.push(p)
  }
  const target = String.raw`("[^"]+"|'[^']+'|[^\s;|&()<>]+)`
  for (const m of cmd.matchAll(new RegExp(String.raw`(?:^|[^-=<>&\w])(?:\*|[1-6])?>>?(?!&)\s*` + target, "g"))) add(m[1])
  for (const m of cmd.matchAll(new RegExp(String.raw`\b(?:Out-File|Tee-Object|Start-Transcript|Set-Content|Add-Content)\b(?:\s+-(?:FilePath|Path|LiteralPath))?\s+` + target, "gi"))) add(m[1])
  return found
}

/** The last part of a log file, decoded (PowerShell 5.1 writes *> files as UTF-16). */
function fileTail(file, max = 4000) {
  const st = fs.statSync(file)
  const len = Math.min(st.size, max * 2)
  const buf = Buffer.alloc(len)
  const head = Buffer.alloc(2)
  const fd = fs.openSync(file, "r")
  try {
    fs.readSync(fd, buf, 0, len, st.size - len)
    fs.readSync(fd, head, 0, 2, 0)
  } finally { fs.closeSync(fd) }
  let zeros = 0
  for (let i = 1; i < buf.length; i += 2) if (buf[i] === 0) zeros++
  const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (len > 8 && zeros > len / 4)
  let text = utf16 ? buf.subarray((st.size - len) % 2 ? 1 : 0).toString("utf16le") : buf.toString("utf8")
  text = text.replace(/^﻿/, "").replace(/\r\n/g, "\n")
  return { size: st.size, mtime: st.mtimeMs, text: text.length > max ? text.slice(-max) : text }
}

/**
 * Log files a command only names (boot.ps1 -Log boot.log): the script writes
 * them itself, so the live stream stays empty. Only inside the work folder and
 * only when written since the command started.
 */
function namedLogs(shell) {
  const cwd = path.resolve(shell.cwd || process.cwd()), out = []
  for (const m of String(shell.command || "").matchAll(/"([^"\r\n]+\.log)"|'([^'\r\n]+\.log)'|([^\s"'=;|&()<>]+\.log)(?![\w.])/gi)) {
    try {
      const file = path.resolve(cwd, m[1] || m[2] || m[3]), rel = path.relative(cwd, file)
      if (rel.startsWith("..") || path.isAbsolute(rel) || out.includes(file)) continue
      const st = fs.statSync(file)
      if (st.isFile() && (!shell.started || st.mtimeMs >= shell.started - 1000)) out.push(file)
    } catch {}
  }
  return out
}

/** For a shell whose own output is empty: the file it really writes to, with its latest lines. */
function quietNote(shell, output) {
  if (String(output || "").trim()) return ""
  const direct = redirectNote(shell)
  if (direct || !shell) return direct
  return namedLogs(shell).slice(0, 2).map((file) => {
    const t = fileTail(file, 3000), ago = Math.max(0, Math.round((Date.now() - t.mtime) / 1000))
    return `Nothing is printed here because the script writes to ${file} (${t.size} bytes, last written ${ago}s ago). Latest lines of that file:\n${t.text.trimEnd().split("\n").slice(-15).map((l) => l.slice(0, 300)).join("\n")}`
  }).join("\n\n")
}

/** PowerShell's ">" turns a picture, apk or zip into text: say that the file is damaged, and the right way. */
function binaryNote(command, cwd) {
  if (process.platform !== "win32" || /\bcmd(?:\.exe)?\b[^\n]*\/c/i.test(String(command || ""))) return ""
  const bad = redirectTargets(command, cwd).filter((f) => require("../llm/image-check").BINARY.test(f))
  return bad.length ? `\n[${bad.map((f) => path.basename(f)).join(", ")} is damaged: PowerShell's ">" rewrites the bytes as text. Let the program write the file itself (adb: shell screencap -p /sdcard/shot.png, then pull), or run the line through cmd.exe /d /s /c "...".]` : ""
}

/** Where a command's redirected output really goes, with that file's latest lines. */
function redirectNote(shell) {
  if (!shell || !shell.command) return ""
  const notes = []
  for (const file of redirectTargets(shell.command, shell.cwd).slice(0, 3)) {
    try {
      if (!fs.existsSync(file)) { notes.push(`This command sends its output to ${file} (not created yet).`); continue }
      if (!fs.statSync(file).isFile()) continue
      const t = fileTail(file)
      const ago = Math.max(0, Math.round((Date.now() - t.mtime) / 1000))
      const lines = t.text.trimEnd().split("\n").slice(-20).join("\n")
      notes.push(`This command sends its output to ${file} (${t.size} bytes, last written ${ago}s ago), so the live stream stays empty.` + (lines ? ` Latest lines of that file:\n${lines}` : " The file is still empty."))
    } catch {}
  }
  return notes.join("\n\n")
}

/** Running shells that still use ./.vibe-scratch when a command is about to delete it. */
function scratchDeleteConflict(command, sessionID) {
  const cmd = String(command || "")
  if (!/vibe-scratch/i.test(cmd) || !/(?:Remove-Item|\brm\b|\brmdir\b|\brd\b|\bdel\b|\berase\b|\bri\b)/i.test(cmd)) return null
  const busy = jobs.list(sessionID).filter((j) => j.status === "running" && /vibe-scratch/i.test(String(j.command || "")))
  return busy.length ? busy : null
}

const WAIT_FRONT_MS = 45000
/** Sleeps for a minute or more, or loops with a sleep until something happens. */
function isLongWait(command) {
  const cmd = String(command || "")
  if (/\b(?:while|until|for|do)\b[\s\S]{0,400}?\b(?:Start-Sleep|sleep)\b/i.test(cmd)) return true
  let total = 0
  for (const m of cmd.matchAll(/\b(?:Start-Sleep|sleep)\s+(-(?:Milliseconds|m|ms)\s+)?(?:-(?:Seconds|s)\s+)?(\d+(?:\.\d+)?)/gi)) total += Number(m[2]) / (m[1] ? 1000 : 1)
  return total >= 60
}

const bash = {
  name: "bash",
  description:
    "Execute a shell command and return its output. " +
    (process.platform === "win32"
      ? "Commands run on Windows using PowerShell with UTF-8 output. Use `;` as a command separator (`&&` is supported at top level; avoid `||`, `<<EOF` and other bash-only syntax). For CMD-only built-ins or batch syntax, explicitly use `cmd.exe /d /s /c \"your command\"`. For anything multi-step or script-like, write the script to a file in `./.vibe-scratch/` with the write tool and run it (`python file.py`) instead of chaining shell commands. Avoid `python -c \"...\"` and `node -e` when the code has quotes or backslashes: PowerShell changes them. Do not redirect a background command's output to a file (`*>`, `>`); let it stream so shellOutput can show it. stderr is captured already: do not add `2>&1`, least of all to a command that leaves a server behind (adb start-server), because PowerShell then waits for that server for ever. " +
        "PowerShell aliases: `curl` = Invoke-WebRequest, `ls` = Get-ChildItem, `cat` = Get-Content, `rm` = Remove-Item. " +
        "Use the full cmdlet names when you need certainty. The result includes stdout, stderr, and the real process exit status; inspect all of them before deciding a build or command succeeded. "
      : "") +
    "Quote file paths containing spaces or special characters. " +
    "Prefer dedicated tools over shell commands when possible. " +
    "When output is large, the full result is saved to a file and a truncated preview is returned. " +
    "Rely on automatic truncation unless filtering the output is more useful. " +
    "Commands accept an optional timeout; background commands have no timeout by default. " +
    "Background commands return immediately, and you will be notified when they complete.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command string to execute" },
      timeout: {
        type: "integer",
        description: "Timeout in milliseconds. Set to 0 to disable the timeout. Defaults to 120000 for foreground commands. Background commands have no timeout by default.",
      },
      background: {
        type: "boolean",
        description:
          "Run the command in the background and return immediately (useful for dev servers and long-running builds). " +
          "You do not need to use '&' at the end of the command when using this parameter. " +
          "You will be notified when it completes. DO NOT poll for completion.",
      },
      description: { type: "string", description: "Short human description of what this does" },
    },
    required: ["command"],
  },
  perm: (a) => {
    const command = String(a.command || "")
    // Dynamic command substitution can hide a second command after an
    // allow-listed prefix. Ask even when a loose allow rule matches.
    // PowerShell sub-expressions / script blocks (`(calc)`, `@(..)`, `& {..}`),
    // Start-Process and nested shells (`cmd /c`, `powershell -enc`) count too.
    // The loop carries this flag into every split segment.
    const dynamic = /\$\(|`|\$\{|(?:^|[\s;|])iex(?:\s|$)|Invoke-Expression/i.test(command) || hasDynamicShell(command)
    return { tool: "bash", subject: command, ...(dynamic ? { forceAsk: true } : {}) }
  },
  paths: () => [],
  run(a, c) {
    const busyScratch = scratchDeleteConflict(a.command, c.session && c.session.id)
    if (busyScratch) {
      return `Not run: this deletes ./.vibe-scratch while a running shell still uses it:\n${busyScratch.map(describeShell).join("\n")}\nWait for it to finish (or stop it with the user's OK), read its results, then clean up.`
    }
    const background = a.background === true
    const latestUserIntent = [...(c.session?.messages || [])].reverse().map((message) => {
      if (message?.role !== "user") return ""
      return (message.parts || []).filter((part) => part?.type === "text" && !part.agentOnly).map((part) => part.text || "").join("\n").trim()
    }).find(Boolean) || ""
    const intent = (latestUserIntent || a.description || a.command || "Run the requested background command").slice(0, 2000)
    const durableCompletion = !!(c.engine && typeof c.engine.recordShellResult === "function")
    // Every temporary file an agent command creates belongs in the task's scratch
    // folder, never the system temp: when `./.vibe-scratch/` exists its `tmp/`
    // subfolder becomes TMP/TEMP/TMPDIR for the child shell. Without a scratch
    // folder the normal OS temp is used (quick questions leave no folder behind).
    const env = { AGENT: "1", BDCODER_AGENT: "1", VIBE_AGENT: "1" } // VIBE_AGENT: old name, kept for existing scripts
    try {
      const scratch = path.join(c.cwd || process.cwd(), ".vibe-scratch")
      if (fs.existsSync(scratch)) {
        const tmp = path.join(scratch, "tmp")
        fs.mkdirSync(tmp, { recursive: true })
        Object.assign(env, { BDCODER_SCRATCH: scratch, VIBE_SCRATCH: scratch, TMP: tmp, TEMP: tmp, TMPDIR: tmp })
      }
    } catch {}
    let doc = null
    try { doc = hereDocs(a.command, env.TMP || require("os").tmpdir()) } catch {}
    const h = jobs.createShell({
      sessionID: c.session && c.session.id,
      command: doc ? doc.command : a.command,
      cwd: c.cwd,
      background,
      env,
      emit: c.emit,
      toolCallId: c.toolCallId,
      description: a.description,
      intent,
      onSettled: durableCompletion
        ? (info, output) => c.engine.recordShellResult(c.session?.id, info, output)
        : null,
      onWaiting: durableCompletion && typeof c.engine.recordShellWaiting === "function"
        ? (info, prompt, output) => c.engine.recordShellWaiting(c.session?.id, info, prompt, output)
        : null,
      onProgress: durableCompletion && typeof c.engine.recordShellProgress === "function"
        ? (info, output) => c.engine.recordShellProgress(c.session?.id, info, output)
        : null,
    })
    if (doc) h.done.then(() => doc.files.forEach((f) => { try { fs.unlinkSync(f) } catch {} }))
    let ms = a.timeout === 0 ? 0 : Math.min(a.timeout || 120000, 600000)
    // A command that only sleeps or watches for something must not hold the agent
    // for minutes: it goes on in the background and wakes the agent when it ends.
    // (A helper's chat and a one-shot command line run have nobody to wake them: the usual limit stays.)
    const waits = !background && durableCompletion && !c.session?.parentId && !c.engine.oneShot && isLongWait(a.command)
    if (waits) ms = ms > 0 ? Math.min(ms, WAIT_FRONT_MS) : WAIT_FRONT_MS
    // Every shell is announced when it starts (background or blocking), so the
    // UI can show it and offer "Move to background" while it runs.
    if (c.emit) c.emit({ type: "shell.started", shell: { ...h.info(), background } })
    const bgNotice =
      "You will be notified automatically when the command finishes. The notification will include the command's output. " +
      "Unless the user explicitly asks otherwise, DO NOT poll for completion, even if you need the final result to continue. " +
      "Repeatedly sleeping and reading or searching the output file is polling, not useful work. " +
      "You may read the current output if it lets you do useful work now, but do not repeatedly check it while waiting for the command to finish. " +
      "Keep working on anything that does not depend on the result. " +
      "If you have nothing else to do, end your response; you will be resumed automatically when the command finishes. " +
      "The terminal stream belongs to you: use shellOutput / shellList to inspect it yourself, and never ask the user to copy terminal output."
    const backgroundText = (why) => {
      const live = h.info()
      const read = jobs.readOutput(h.id, { max: 12000 })
      const tail = read && read.text ? read.text.trimEnd() : ""
      const waiting = live.waitingForInput
        ? `The process is waiting for input. Use shellInput with this shell ID. Never enter passwords, API keys or verification codes yourself - ask the user.`
        : ""
      return `${why ? why + "\n\n" : ""}` +
        `Command moved to the background (shell ID: ${h.id}).\nOutput is streaming to: ${h.file}\n\n` +
        (tail ? `Live output so far:\n${tail}\n\n` : "") +
        (redirectNote(live) ? `${redirectNote(live)}\n\n` : "") +
        (waiting ? `${waiting}\n\n` : "") +
        bgNotice
    }

    return new Promise((resolve) => {
      let settled = false
      let note = ""
      let timer = null
      const finish = (out) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (c.signal) c.signal.removeEventListener("abort", onAbort)
        resolve(out)
      }
      const onAbort = () => {
        note = "\n[interrupted by user]"
        h.cancel()
      }
      if (!background && c.signal) c.signal.addEventListener("abort", onAbort, { once: true })

      // One completion path for both foreground and background jobs. A
      // backgrounded job keeps emitting after this tool call has returned.
      h.done.then((info) => {
        if (!info.backgrounded || !durableCompletion) c.emit({ type: "shell.ended", shell: info })
        if (info.backgrounded) {
          // Engine-backed runs deliver this from recordShellResult(), outside
          // the old run queue. Direct/library tool calls retain the fallback.
          if (!durableCompletion) c.emit({ type: "shell.completed", shell: info, output: jobs.output(h.id, 30000) || "" })
          return
        }
        const code = info.status === "completed" ? 0 : info.exit != null ? info.exit : "?"
        // lightweight audit trail (rotating): what ran, where, how it ended
        try {
          // The running engine's own data folder (a test or SDK engine with its own home never writes to the user's).
          const f = path.join((c.engine && c.engine.home) || homeDir(), "audit.log")
          try {
            if (fs.existsSync(f) && fs.statSync(f).size > 256 * 1024) fs.writeFileSync(f, "")
          } catch {}
          fs.appendFileSync(f, `[${new Date().toISOString()}] ${c.cwd} :: ${redactText(String(a.command).replace(/\s+/g, " ").slice(0, 300))} :: exit ${code}${note ? " (killed)" : ""}\n`, { encoding: "utf8", mode: 0o600 })
        } catch {}
        const statusLine =
          info.status === "completed" || (note && info.status === "cancelled") ? "" : info.exit != null && info.exit !== 0 ? `\n[exit code ${info.exit}. Not always an error: some programs use non-zero codes for warnings or partial results, so read the output above before deciding]` : note ? "" : info.signal ? `\n[process ended by signal ${info.signal}]` : "\n[the command did not finish normally]"
        let text = jobs.output(h.id) || ""
        // jobs keeps the last 30k chars: say so, and where the full log is.
        let head = ""
        try {
          const logFile = info.file || h.file
          const size = logFile && fs.existsSync(logFile) ? fs.statSync(logFile).size : Number(info.size) || 0
          if (size > 30000 && text.length >= 29000) head = `[earlier output omitted; full log: ${logFile}. Use grep or read on that file to see it.]\n`
        } catch {}
        const empty = !text.trim() && !note && info.status === "completed" ? "(no output; the command succeeded with exit code 0)" : ""
        const noMatch = info.exit === 1 && !note && !/error|denied|cannot|not recognized|no such/i.test(text) && onlySearched(a.command) ? "\n[the last search found nothing: exit code 1 means \"no match\" here, the command itself worked]" : ""
        const hint = noMatch ? "" : info.status !== "completed" && !note ? shellHint(String(a.command || ""), text) : ""
        finish(head + clip(text) + empty + note + (noMatch || statusLine) + hint + binaryNote(a.command, c.cwd))
      })

      // The job was moved to the background (explicitly or by timeout).
      h.backgrounded.then(() => {
        if (settled) return
        if (c.signal) c.signal.removeEventListener("abort", onAbort)
        if (c.emit) c.emit({ type: "shell.backgrounded", shell: h.info() })
        finish(backgroundText(note.trim()))
      })

      if (background) {
        h.background()
        return
      }
      if (ms > 0) {
        timer = setTimeout(() => {
          if (settled) return
          note = `[still running after ${ms} ms - moved to the background]${waits ? "\n[This command waits. Do not start another wait for the same thing: go on with other work, or end your reply in one line; its end wakes you.]" : ""}`
          h.background()
        }, ms)
        if (timer.unref) timer.unref()
      }
    })
  },
}

const shellInput = {
  name: "shellInput",
  description:
    "Send text, Enter, or EOF to a running shell job that is waiting for input. " +
    "Use the shell ID returned by bash. This is live stdin over a safe pipe, not a full terminal emulator; " +
    "do not use it to poll for output.",
  parameters: {
    type: "object",
    properties: {
      shellId: { type: "string", description: "Running shell ID (for example sh_abc123)" },
      text: { type: "string", description: "Text to send. May be empty when sending Enter or EOF." },
      enter: { type: "boolean", description: "Append a newline (press Enter). Defaults to true." },
      eof: { type: "boolean", description: "Close stdin after this send (Ctrl+D / end of input)." },
    },
    required: ["shellId"],
  },
  // The prompt shows WHAT will be typed (secret-looking values redacted,
  // truncated), and the approval is never saved: an "always" for
  // `input sh_x` used to let every later keystroke into that job through unseen.
  perm: (a) => ({ tool: "bash", subject: shellInputSubject(a), neverPersist: true }),
  paths: () => [],
  run(a, c) {
    if (!c.engine || typeof c.engine.shellInput !== "function") throw new Error("Live shell input is unavailable in this context.")
    // Never type a secret for the user: a job stopped at a password / code
    // prompt gets only Enter/EOF from the agent; the user answers it themselves.
    if (a.text && secretPromptWaiting(a.shellId)) throw new Error(`Not sent: ${a.shellId} is waiting for a password, passphrase or verification code. Never enter secrets yourself - ask the user to type it into the shell.`)
    const result = c.engine.shellInput(c.session && c.session.id, a.shellId, a.text || "", { newline: a.enter !== false, eof: a.eof === true })
    return `Sent ${result.bytes} byte${result.bytes === 1 ? "" : "s"} to ${a.shellId}${result.eof ? " and closed stdin" : ""}.`
  },
}

// The last line of the prompt names a secret ("Enter passphrase for key 'x':").
const SECRET_PROMPT = /\b(?:password|passphrase|passcode|pin|verification code|one[- ]time (?:code|password)|otp|2fa|mfa|api[- ]?key|token|secret)\b[^\n]*[:?]\s*$/i
function secretPromptWaiting(shellId) {
  try {
    const job = jobs.get(shellId)
    const last = String((job && job.waitingPrompt) || "").trimEnd().split("\n").pop()
    return !!(job && job.waitingForInput && SECRET_PROMPT.test(last))
  } catch {
    return false
  }
}

/** `input sh_1: "y" + Enter` - visible, redacted and bounded. */
function shellInputSubject(a) {
  const raw = String((a && a.text) || "")
  const max = 120
  let shown = redactText(raw)
  if (shown.length > max) shown = `${shown.slice(0, max)}… (${raw.length} chars)`
  const keys = [a && a.enter === false ? "" : "Enter", a && a.eof === true ? "EOF" : ""].filter(Boolean)
  // JSON.stringify makes newlines / control characters visible (\n, \u0003).
  const what = raw ? JSON.stringify(shown) : "(no text)"
  return `input ${a && a.shellId}: ${what}${keys.length ? ` + ${keys.join(" + ")}` : ""}`
}

function describeShell(shell) {
  const elapsed = shell?.started ? Math.max(0, Math.round((Date.now() - shell.started) / 1000)) : 0
  const when = elapsed ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : "just now"
  const state = shell?.status === "running"
    ? `running${shell.backgrounded ? ", background" : ""}${shell.waitingForInput ? ", waiting for input" : ""}`
    : `${shell?.status || "unknown"}${shell?.exit !== undefined ? `, exit ${shell.exit}` : ""}`
  return `${shell?.id || "?"} - ${state} - ${when} - ${shell?.command || "(unknown command)"}`
}

const shellList = {
  name: "shellList",
  description:
    "List the shell jobs of this session (running first, then recently finished). " +
    "Each row shows the shell ID, live state, elapsed time and exact command. " +
    "Use it before shellOutput/shellInput when you do not know the shell ID, and whenever the user asks what is running.",
  parameters: {
    type: "object",
    properties: {
      includeFinished: { type: "boolean", description: "Include recently finished jobs (default true)." },
    },
  },
  perm: () => ({ tool: "read", subject: "shell:list" }),
  paths: () => [],
  run(a, c) {
    if (!c.engine || typeof c.engine.listShells !== "function") throw new Error("Shell jobs are unavailable in this context.")
    let list = c.engine.listShells(c.session && c.session.id) || []
    if (a.includeFinished === false) list = list.filter((shell) => shell.status === "running")
    if (!list.length) return "No shell jobs for this session."
    list = [...list].sort((x, y) => {
      if (x.status === "running" && y.status !== "running") return -1
      if (y.status === "running" && x.status !== "running") return 1
      return (y.started || 0) - (x.started || 0)
    })
    return list.map(describeShell).join("\n")
  },
}

const shellOutput = {
  name: "shellOutput",
  description:
    "Read the live output and exact status of a shell job started by bash. " +
    "This is the same terminal stream the user sees, captured automatically: never ask the user to copy terminal output. " +
    "Use it when a background job is slow or looks stuck, before answering questions about it, and to follow a long build. " +
    "For incremental reads pass the returned `next` byte offset as sinceBytes. " +
    "This is a read, not a poll loop: call it when you need the current state, then wait for the completion notice.",
  parameters: {
    type: "object",
    properties: {
      shellId: { type: "string", description: "Shell ID from bash or shellList" },
      max: { type: "integer", description: "Maximum characters to return (default 12000, max 30000)" },
      sinceBytes: { type: "integer", description: "Only return output after this byte offset (from a previous read's next value)" },
    },
    required: ["shellId"],
  },
  perm: (a) => ({ tool: "read", subject: `shell:${a.shellId}` }),
  paths: () => [],
  run(a, c) {
    if (!c.engine || typeof c.engine.readShellOutput !== "function") throw new Error("Shell output is unavailable in this context.")
    const result = c.engine.readShellOutput(c.session && c.session.id, a.shellId, {
      max: a.max,
      since: a.sinceBytes,
    })
    const header = [
      `Shell: ${describeShell(result.shell)}`,
      `Bytes: ${result.bytes}${a.sinceBytes != null ? ` (read from ${a.sinceBytes})` : ""}`,
      `Next: shellOutput({ shellId: "${a.shellId}", sinceBytes: ${result.offset} })`,
      result.shell?.waitingForInput ? "This process is waiting for input. Use shellInput; never enter secrets." : "",
    ].filter(Boolean).join("\n")
    const body = result.text ? result.text : "(no new output)"
    const truncated = result.truncated ? "\n[... more output available; call again with the Next offset]" : ""
    const redirected = redirectNote(result.shell) || (a.sinceBytes == null ? quietNote(result.shell, result.text) : "")
    return `${header}\n\n${body}${truncated}${redirected ? `\n\n${redirected}` : ""}`
  },
}

const shellStop = {
  name: "shellStop",
  description:
    "Stop (kill, cancel) one running shell job that bash started, by its shell ID, with every program it started. " +
    "This is the only right way to end a stuck or no longer needed shell: killing a program inside it with Stop-Process or taskkill leaves the shell itself running, and its script may start the program again. " +
    "It waits until the shell has really ended and says so; if it says the shell is still running, it was not stopped.",
  parameters: {
    type: "object",
    properties: { shellId: { type: "string", description: "Shell ID from bash or shellList" } },
    required: ["shellId"],
  },
  perm: (a) => ({ tool: "bash", subject: `stop ${a.shellId}` }),
  paths: () => [],
  async run(a, c) {
    if (!c.engine || typeof c.engine.cancelShell !== "function") throw new Error("Shell jobs are unavailable in this context.")
    const sid = c.session && c.session.id
    const find = () => (c.engine.listShells(sid) || []).find((shell) => shell.id === a.shellId)
    const before = find()
    if (!before) throw new Error(`No shell ${a.shellId} in this session. Use shellList to see the running ones.`)
    if (before.status !== "running") return `Nothing to stop: this shell had already ended.\n${describeShell(before)}`
    c.engine.cancelShell(sid, a.shellId)
    let now = before
    for (const end = Date.now() + 8000; Date.now() < end; ) {
      now = find()
      if (now && now.leftRunning) return `Stopped ${a.shellId}: the shell has ended. But a program it had started on its own (a server or daemon) still runs; end that one with its own command (for example "adb kill-server") only if it is not needed.\nCommand: ${before.command || "(unknown)"}`
      if (!now || now.status !== "running") return `Stopped ${a.shellId} and the programs it started. Checked: it is no longer running.\nCommand: ${before.command || "(unknown)"}`
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`${a.shellId} is STILL running after 8 seconds. It was not stopped; tell the user so.\n${describeShell(now)}`)
  },
}

const STOP_COMMAND = /\b(taskkill(?:\.exe)?|Stop-Process|pkill|killall)\b|(?:^|[;&|\s])(?:kill|spps)\s+\S/i
/** After a kill command: the session's shells that still run, so "I stopped it" is never said about them. */
function stillRunningNote(toolName, args, shells) {
  if (!/^(bash|stop_program)$/.test(String(toolName || ""))) return ""
  if (toolName === "bash" && !STOP_COMMAND.test(String((args && args.command) || ""))) return ""
  const live = (shells || []).filter((shell) => shell.status === "running" && shell.backgrounded)
  if (!live.length) return ""
  return `\n(note: this did not end your background shell${live.length > 1 ? "s" : ""}, still running now:
${live.slice(0, 5).map((shell) => "  " + describeShell(shell).slice(0, 220)).join("\n")}
If you meant to stop one of these, call shellStop with its ID. Do not tell the user it is stopped before that.)`
}

module.exports = { isLongWait, WAIT_FRONT_MS, bash, shellList, shellOutput, shellInput, shellStop, stillRunningNote, inlineScript, redirectTargets, redirectNote, quietNote, binaryNote, fileTail, shellHint, scratchDeleteConflict }
