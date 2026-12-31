"use strict"
// The words of the agent's steps in a chat: what a command really runs, a short
// time, and one line that says what a run of steps did. Used by the app, the
// VS Code panel and the phone. Nothing is lost: the full command stays in the
// row's tooltip and opens with a click.
;(function (root) {
  const VALUE = `(?:"[^"]*"|'[^']*'|[^\\s;&|()"']+)`
  const END = `\\s*(?:;|&&|\\r?\\n)\\s*`
  // only plain values: "$x = Get-Date" is work, not preparation
  const ASSIGN = new RegExp(`^\\$([\\w:]+)\\s*=\\s*("[^"]*"|'[^']*'|\\$\\w+|\\d+)${END}`)
  const LEAD = [
    /^#[^\n]*\n\s*/,
    new RegExp(`^(?:cd|chdir|pushd|Set-Location|Push-Location)(?:\\s+(?:/d|-LiteralPath|-Path))?\\s+${VALUE}${END}`, "i"),
    /^\[[\w.]+\]::\w+\s*=\s*[^;\n]+[;\n]\s*/,
    /^chcp\s+\d+[^;&\n]*(?:;|&&|\n)\s*/i,
  ]
  const exeName = (v) => { const m = /([^\\/"']+)\.exe["']?$/i.exec(v); return m ? m[1] : "" }

  /** "cd D:\x; $py="C:\…\python.exe"; & $py a.py" -> "python a.py": the part that does the work. */
  function shortCommand(command) {
    const full = String(command == null ? "" : command).trim()
    let s = full
    const programs = {}
    for (let i = 0; i < 40; i++) {
      const set = ASSIGN.exec(s)
      if (set) {
        const exe = exeName(set[2])
        if (exe) programs[set[1]] = exe
        s = s.slice(set[0].length)
        continue
      }
      const lead = LEAD.find((re) => re.test(s))
      if (!lead) break
      s = s.replace(lead, "")
    }
    if (!s.trim()) s = full
    s = s.replace(/&\s*\$(\w+)/g, (all, name) => programs[name] || all)
    s = s.replace(/^(?:&\s*)?(["'])[^"'\n]*[\\/]([^\\/"'\n]+)\.exe\1/i, (_all, _q, name) => name)
    return s.replace(/\s+/g, " ").trim()
  }

  /** 98 -> "1m 38s". */
  function seconds(n) {
    const s = Math.max(0, Math.round(Number(n) || 0))
    if (s < 60) return `${s}s`
    if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`
    return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)}m` : ""}`
  }
  /** How long a step took; steps under a second say nothing. */
  function stepTime(ms) {
    const n = Number(ms)
    if (ms == null || !Number.isFinite(n) || n < 1000) return ""
    return n < 9950 ? `${(n / 1000).toFixed(1)}s` : seconds(n / 1000)
  }

  /** "src/app/a.js" -> ["src/app/", "a.js"]. */
  function pathParts(p) {
    const s = String(p || ""), at = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")) + 1
    return at && at < s.length ? [s.slice(0, at), s.slice(at)] : ["", s]
  }

  /** The exit code a finished command reported, when it is not 0. */
  function exitCode(output) {
    const m = /\[(?:exit code |process \w+ · exit )(-?\d+)/.exec(String(output || "").slice(-600))
    return m && Number(m[1]) !== 0 ? Number(m[1]) : null
  }

  const KIND = {}
  for (const n of ["edit", "write", "patch", "multiedit", "apply_patch", "write_file"]) KIND[n] = "Edited"
  for (const n of ["bash", "shell", "terminal", "exec", "command"]) KIND[n] = "Ran"
  for (const n of ["grep", "glob", "list", "ls"]) KIND[n] = "Searched"
  KIND.read = "Read"
  const many = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

  /**
   * What a run of steps did: [["Edited", "a.js"], ["Ran", "3 commands"], ["Read", "2 files"]].
   * steps: [{ name, file, label }]. The same file twice counts once.
   */
  function summary(steps) {
    const files = { Edited: new Set(), Read: new Set() }, count = {}, others = []
    for (const s of steps) {
      const kind = KIND[s.name]
      if (!kind) { if (s.label && !others.includes(s.label)) others.push(s.label); continue }
      count[kind] = (count[kind] || 0) + 1
      if (files[kind]) files[kind].add(s.file ? String(s.file).toLowerCase().split("\\").join("/") : `#${count[kind]}`)
    }
    const out = []
    for (const kind of ["Edited", "Ran", "Read", "Searched"]) {
      if (!count[kind]) continue
      if (kind === "Ran") out.push([kind, many(count[kind], "command")])
      else if (kind === "Searched") out.push([kind, many(count[kind], "time")])
      else {
        const only = files[kind].size === 1 && steps.find((s) => KIND[s.name] === kind && s.file)
        out.push([kind, only ? pathParts(only.file)[1] : many(files[kind].size, "file")])
      }
    }
    if (others.length) out.push(["Used", others.slice(0, 3).join(", ") + (others.length > 3 ? ` +${others.length - 3}` : "")])
    return out
  }

  const api = { shortCommand, seconds, stepTime, pathParts, exitCode, summary, isShell: (n) => KIND[n] === "Ran" }
  if (typeof module === "object" && module.exports) module.exports = api
  else root.StepWords = api
})(typeof window !== "undefined" ? window : globalThis)
