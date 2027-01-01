"use strict"
/**
 * Auto access mode: what would this command delete?
 *
 * Found in a real chat (2027-01-01): `$d="..."; Remove-Item "$d\userdata.img"`
 * wiped data that was there before the chat, without a question. Auto now
 * deletes on its own only what is nobody's loss:
 *  - the scratch folder, caches and folders a build makes again, logs,
 *  - files the agent wrote itself in this chat,
 *  - files git can bring back unchanged, things that do not exist.
 * Anything else, and a target that cannot be worked out, asks once.
 * Full access and "Ask before changes" are not touched by this.
 */
const fs = require("fs")
const path = require("path")
const { execFileSync } = require("child_process")

const DELETE = /^(?:rm|rmdir|rd|del|erase|ri|remove-item|unlink|shred|trash)(?:\.exe)?$/i
const LIST = /^(?:get-childitem|gci|ls|dir|get-item|gi)$/i
const CD = /^(?:cd|chdir|set-location|sl|push-location|pushd)$/i
const WITH_WORD = /^-(?:erroraction|ea|warningaction|wa|include|exclude|depth|attributes|stream)$/i
const SCRATCH = /^\.(?:vibe|bdcoder)-scratch$/i
const REBUILT = new Set(["node_modules", "__pycache__", ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".parcel-cache", ".next", ".nuxt", ".turbo", ".gradle", "coverage", "dist", "build", "out", "target", "obj"])
const THROWAWAY = /\.(?:log|tmp|temp|pyc|pyo|o|obj|tsbuildinfo)$/i
const IN_CODE = /\bshutil\.rmtree\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\.unlink\(|\b(?:rmSync|unlinkSync|rmdirSync)\b|\bfs(?:\.promises)?\.(?:rm|unlink|rmdir)\b|\[(?:System\.)?IO\.(?:File|Directory)\]::Delete\b/i

const inside = (root, p) => { const r = path.relative(root, p); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)) }

/** The command cut into statements of words; quotes are taken off, `,` lists are split. */
function statements(command) {
  const s = String(command || ""), out = []
  let words = [], cur = "", has = false, q = ""
  const word = () => { if (has || cur) words.push(cur); cur = ""; has = false }
  const end = () => { word(); if (words.length) out.push(words); words = [] }
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      if (ch === "\\" && s[i + 1] === q && q === '"') { cur += '"'; i++ } else if (ch === q) q = ""
      else cur += ch
    } else if (ch === '"' || ch === "'") { q = ch; has = true }
    else if (ch === "$" && s[i + 1] === "{") { const e = s.indexOf("}", i); if (e < 0) { cur += ch } else { cur += s.slice(i, e + 1); i = e } }
    else if (ch === "\\" && process.platform !== "win32" && /\s/.test(s[i + 1] || "")) { cur += s[++i] }
    else if (/[;\n|&(){}]/.test(ch)) end()
    else if (/\s/.test(ch) || ch === ",") word()
    else cur += ch
  }
  end()
  return out
}

/** A word with its variables filled in: every value it can have, or null when one is unknown. */
function expand(word, vars, listed) {
  let all = [String(word)]
  for (let guard = 0; guard < 6; guard++) {
    const m = /\$\{?(env:)?(\w+)\}?(?:\.(?:FullName|Path|Name)\b)?|%(\w+)%/i.exec(all[0])
    if (!m) return all
    const name = (m[2] || m[3]).toLowerCase()
    const values = name === "_" || name === "psitem" ? listed : m[1] || m[3] ? (process.env[m[2] || m[3]] ? [process.env[m[2] || m[3]]] : null) : name === "home" ? [require("os").homedir()] : vars.get(name)
    if (!values || !values.length || all.length * values.length > 200) return null
    all = all.flatMap((t) => values.map((v) => t.replace(m[0], () => v)))
  }
  return null
}

/** Git has exactly this content and can bring it back. */
function gitHasIt(root, abs) {
  const git = (...args) => execFileSync("git", ["-C", root, ...args, "--", abs], { encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim()
  try { return !!git("ls-files") && !git("status", "--porcelain", "--ignored") } catch { return false }
}

/** Why deleting this path needs a question, or "". */
function judge(abs, root, made) {
  const rel = path.relative(root, abs)
  if (!inside(root, abs)) return `deletes outside the project (${abs})`
  if (!rel) return "deletes the whole project"
  const parts = rel.split(/[\\/]/)
  if (parts.some((p) => p.toLowerCase() === ".git")) return "deletes git history"
  if (SCRATCH.test(parts[0]) || parts.some((p) => REBUILT.has(p.toLowerCase())) || THROWAWAY.test(rel)) return ""
  const last = parts.at(-1)
  if (/[*?]/.test(rel)) {
    if (/[*?]/.test(path.dirname(rel))) return `deletes files chosen by a pattern (${rel})`
    const re = new RegExp("^" + last.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i")
    let hits = []
    try { hits = fs.readdirSync(path.dirname(abs)).filter((n) => re.test(n) || last === "*.*") } catch { return "" }
    if (hits.length > 60) return `deletes many files (${rel})`
    for (const n of hits) { const why = judge(path.join(path.dirname(abs), n.replace(/[*?]/g, "_")), root, made); if (why) return why }
    return ""
  }
  let st
  try { st = fs.lstatSync(abs) } catch { return "" } // nothing there
  if (st.isDirectory()) { try { if (!fs.readdirSync(abs).length) return "" } catch {} }
  if (made && made(abs, st)) return ""
  return gitHasIt(root, abs) ? "" : `deletes something that was there before (${rel})`
}

/** Why this command's deletions need a question, or "". made(abs, stat): did the agent write this file in this chat? */
function riskyDelete(command, cwd, { made = null, depth = 0 } = {}) {
  const text = String(command || "")
  if (!cwd || depth > 2) return ""
  const root = path.resolve(cwd)
  let here = root, listed = null
  const vars = new Map()
  for (const words of statements(text)) {
    const first = words[0].replace(/^.*[\\/]/, "")
    // $d = "..."   d=...   foreach ($f in "a","b")
    const set = /^\$?(\w+)=([\s\S]*)$/.exec(words[0])
    if (set && !/^(?:[A-Za-z]:|[\\/])/.test(words[0])) { vars.set(set[1].toLowerCase(), words.length === 1 && set[2] ? expand(set[2], vars, listed) : !set[2] && words.length > 1 ? list(words.slice(1)) : null); continue }
    if (/^\$\w+$/.test(words[0]) && (words[1] === "=" || /^in$/i.test(words[1] || ""))) { vars.set(words[0].slice(1).toLowerCase(), LIST.test(words[2] || "") ? null : list(words.slice(2))); continue }
    if (CD.test(first)) {
      const to = words.slice(1).find((w) => !/^(?:-|\/d$)/i.test(w)), full = to && expand(to, vars, listed)
      here = full && full.length === 1 && here ? path.resolve(here, full[0]) : to ? null : here
      continue
    }
    // a shell inside the shell
    if (/^(?:cmd|powershell|pwsh|bash|sh|zsh)(?:\.exe)?$/i.test(first)) {
      const at = words.findIndex((w) => /^(?:\/c|\/k|-c|-command)$/i.test(w))
      const rest = at < 0 ? [] : words.slice(at + 1)
      const why = rest.length ? riskyDelete(rest.length === 1 ? rest[0] : rest.map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" "), here || root, { made, depth: depth + 1 }) : ""
      if (why) return why
      continue
    }
    // a phone or emulator: its apps and their data cannot be brought back
    const line = words.join(" ")
    if (/\b(?:adb(?:\.exe)?|shell|emulator(?:\.exe)?)\b/i.test(line)) {
      if (/\bpm\s+(?:clear|uninstall)\b|\badb(?:\.exe)?\b.*\suninstall\s|\s-s\s+\S+\s+uninstall\s|\s-wipe-data\b/i.test(line)) return "removes an app or its data from a device"
      if (/\bshell\b/i.test(line) && /(?:^|[\s;&|"'])rm\s+(?!(?:-\w+\s+)*\/(?:data\/local\/tmp|sdcard\/(?:shot|screen|tmp|dump|ui)[\w.-]*)(?:\/|\b))/i.test(line)) return "deletes files on a device"
    }
    if (/^robocopy/i.test(first) && /\s\/(?:mir|purge)\b/i.test(line)) return "deletes files that are not in the source folder"
    if (/^find$/i.test(first) && words.includes("-delete")) { const why = check([words[1] || "."]); if (why) return why; continue }
    if (LIST.test(first)) {
      const filter = words.findIndex((w) => /^-(?:filter|include)$/i.test(w)), of = words.slice(1).filter((w, i, a) => !/^-/.test(w) && !/^-(?:filter|include|exclude|erroraction|ea|depth)$/i.test(a[i - 1] || ""))
      const dirs = list(of.length ? of : ["."])
      listed = dirs && dirs.map((d) => (filter > 0 && words[filter + 1] ? path.join(d, words[filter + 1]) : d))
      continue
    }
    if (!DELETE.test(first)) continue
    const targets = words.slice(1).filter((w, i, a) => w && !/^-/.test(w) && !/^\/[a-z]$/i.test(w) && !WITH_WORD.test(a[i - 1] || ""))
    const why = check(targets.length ? targets : ["$_"])
    if (why) return why
  }
  if (IN_CODE.test(text) && /\b(?:python3?|py|node|deno|bun)(?:\.exe)?["']?\s+(?:-\w+\s+)*(?:-[ce]\b|-?\s*<<)|^\s*\[|[;{|]\s*\[/i.test(text) && !/\.(?:vibe|bdcoder)-scratch/i.test(text)) return "deletes files from inside a script"
  return ""

  function list(words) {
    const all = words.map((w) => expand(w, vars, listed))
    return all.some((x) => !x) ? null : all.flat()
  }
  function check(targets) {
    for (const t of targets) {
      const full = expand(t, vars, listed)
      if (!full) return `deletes something that cannot be worked out beforehand (${t === "$_" ? "a list" : t})`
      for (let p of full) {
        if (/^~(?=$|[\\/])/.test(p)) p = require("os").homedir() + p.slice(1)
        if (!here && !path.isAbsolute(p)) return `deletes something that cannot be worked out beforehand (${t})`
        const why = judge(path.resolve(here || root, p), root, made)
        if (why) return why
      }
    }
    return ""
  }
}

/** made() for a chat: files its agent wrote with the write tools, and that did not exist before the chat. */
function madeIn(session) {
  let wrote = null
  return (abs, st) => {
    if (!session || !st.isFile() || !(st.birthtimeMs >= (Number(session.createdAt) || Infinity))) return false
    if (!wrote) {
      wrote = new Set()
      for (const m of session.messages || []) for (const p of (m && m.parts) || []) if (p && p.type === "tool_call" && p.name === "write" && p.args) wrote.add(path.resolve(session.dir || ".", String(p.args.path || p.args.file_path || p.args.filePath || "")).toLowerCase())
    }
    return wrote.has(abs.toLowerCase())
  }
}

module.exports = { riskyDelete, madeIn, statements }
