"use strict"
/** File tools: read, write, edit, multiedit, apply_patch, list, grep, glob, diagnostics. */
const fs = require("fs")
const path = require("path")
const { resolvePath, walk, looksBinary, diffStats } = require("./fsutil")
const { globToRegExp, toPosix } = require("../util")
const { applyEdit, fileGuard } = require("./editkit")
const { isSecretFile } = require("../harness/guard")
const snapshots = require("../store/snapshots")
const { diagnose, inspect: inspectDiagnostics, format: formatDiagnostics } = require("./diagnostics")


/** Up to `max` existing files whose names look like `abs` (same folder first, then a short walk). */
function similarPaths(abs, cwd, max = 4) {
  const want = path.basename(abs).toLowerCase()
  const stem = want.replace(/\.[^.]+$/, "")
  const score = (name) => {
    const n = name.toLowerCase()
    if (n === want) return 0
    if (n.replace(/\.[^.]+$/, "") === stem) return 1
    if (n.includes(stem) || stem.includes(n.replace(/\.[^.]+$/, ""))) return 2
    return 9
  }
  const hits = []
  try {
    let dir = path.dirname(abs)
    while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir)
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const s = score(e.name)
      if (s < 9) hits.push({ p: path.join(dir, e.name) + (e.isDirectory() ? path.sep : ""), s })
    }
  } catch {}
  if (hits.length < max && cwd) {
    try {
      let seen = 0
      for (const f of walk(cwd)) {
        if (++seen > 4000) break
        const s = score(path.basename(f))
        if (s < 3 && !hits.some((h) => h.p === f)) hits.push({ p: f, s: s + 0.5 })
        if (hits.length >= max * 3) break
      }
    } catch {}
  }
  return hits.sort((a, b) => a.s - b.s).slice(0, max).map((h) => (cwd ? toPosix(path.relative(cwd, h.p)) || h.p : h.p))
}

/** A clear "what happened / nothing changed / what next" message for a path problem. */
function missingPathMessage(error, abs, cwd, verb) {
  const code = error && error.code
  if (code === "ENOENT" || code === "ENOTDIR") {
    const similar = similarPaths(abs, cwd)
    const next = verb === "edit" ? "Use write to create it, or glob to find the right path." : "Use glob or list to find the right path."
    return `File not found: ${abs}. Nothing was ${verb === "read" ? "read" : "changed"}.${similar.length ? ` Similar: ${similar.join(", ")}.` : ""} ${next}`
  }
  if (code === "EACCES" || code === "EPERM") return `No permission to ${verb} ${abs} (${code}). Nothing was ${verb === "read" ? "read" : "changed"}. It may be open in another program or protected; ask the user.`
  if (code === "EBUSY") return `${abs} is locked by another program (EBUSY). Nothing was changed. Close it or try again shortly.`
  return String((error && error.message) || error)
}

const read = {
  name: "read",
  description: "Read a file (line-numbered) or list a directory. Use offset/limit for big files. Also reads Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and text PDFs as plain text, and shows pictures (.png .jpg .gif .webp) to you when the model can see images.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File or directory path" },
      offset: { type: "integer", description: "1-based first line (default 1)" },
      limit: { type: "integer", description: "Max lines (default 2000)" },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: "read", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const abs = resolvePath(c.cwd, a.path)
    let st
    try { st = fs.statSync(abs) } catch (e) { throw new Error(missingPathMessage(e, abs, c.cwd, "read")) }
    if (st.isDirectory())
      return fs
        .readdirSync(abs, { withFileTypes: true })
        .map((e) => e.name + (e.isDirectory() ? "/" : ""))
        .sort()
        .join("\n")
    const docs = require("./docs")
    const mime = docs.imageMime(abs)
    if (mime) {
      if (st.size > 8 * 1024 * 1024) throw new Error("Picture larger than 8 MB; make a smaller copy first")
      fileGuard.noteRead(c, abs)
      const data = fs.readFileSync(abs).toString("base64")
      const real = mime === "image/svg+xml" ? mime : require("../llm/image-check").kindOf(data)
      if (!real) {
        throw new Error(`${path.basename(abs)} is not a readable picture: the file is ${st.size ? "damaged or cut off" : "empty"}. ` +
          "If a command wrote it with \">\" in PowerShell, that is the reason: PowerShell rewrites the bytes as text. Let the program write the file itself. " +
          "Android screenshot: adb shell screencap -p /sdcard/shot.png, then adb pull /sdcard/shot.png <file>.")
      }
      return {
        __vibeStructuredToolResult: "file-image",
        text: `Picture ${path.basename(abs)} (${Math.round(st.size / 1024)} KB) is attached below.`,
        screenshot: { mime: real, data, caption: "Picture" },
      }
    }
    if (docs.DOC_EXT.has(path.extname(abs).toLowerCase())) {
      if (st.size > 25 * 1024 * 1024) throw new Error("Document larger than 25 MB")
      fileGuard.noteRead(c, abs)
      return docs.documentText(abs, fs.readFileSync(abs))
    }
    if (st.size > 5 * 1024 * 1024) throw new Error("File larger than 5 MB; use grep or a bash command instead")
    const buf = fs.readFileSync(abs)
    if (looksBinary(buf)) throw new Error("Binary file, cannot display")
    const lines = buf.toString("utf8").split(/\r?\n/)
    const start = Math.max(1, Math.trunc(Number(a.offset)) || 1)
    const limit = Math.max(1, Math.trunc(Number(a.limit)) || 2000)
    fileGuard.noteRead(c, abs)
    if (start > lines.length) return `offset ${start} is past the end of the file (${lines.length} lines). Nothing more to read.`
    // Stay well under the result size cap, so nothing is cut from the middle;
    // the model gets an exact offset to continue from instead.
    const out = []
    let chars = 0
    let i = start - 1
    for (; i < Math.min(lines.length, start - 1 + limit); i++) {
      const l = lines[i]
      const row = `${i + 1}\t${l.length > 2000 ? l.slice(0, 2000) + "… [line cut at 2000 chars]" : l}`
      if (chars + row.length > 50000 && out.length) break
      out.push(row)
      chars += row.length + 1
    }
    const more = i < lines.length ? `\n\n[Showing lines ${start}-${i} of ${lines.length}. ${lines.length - i} more lines: use offset=${i + 1}]` : ""
    return out.join("\n") + more
  },
}

/**
 * Small models sometimes believe the code they just sent was cut or garbled and
 * write the same file again and again. True when the call right before this one
 * wrote this file and exactly that text is on disk.
 */
function rewrittenUnseen(c, a, abs, before) {
  const calls = []
  for (const m of ((c.session && c.session.messages) || []).slice(-8)) {
    if (m && m.role === "assistant") for (const p of m.parts || []) if (p.type === "tool_call") calls.push(p)
  }
  const last = calls[calls.length - 1]
  if (last && last.name === "write" && last.args && (last.args === a || last.args.content === a.content)) calls.pop() // this call itself
  const prev = calls[calls.length - 1]
  return !!(prev && prev.name === "write" && prev.args && prev.args.path && prev.args.content === before && resolvePath(c.cwd, prev.args.path) === abs)
}

const write = {
  name: "write",
  description: "Create or overwrite a file with the given content. Creates parent folders.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  // preview: the proposed change, read only when an editor shows it (Tether diff view).
  perm: (a, c) => ({ tool: "write", subject: resolvePath(c.cwd, a.path), preview: () => {
    const abs = resolvePath(c.cwd, a.path)
    let before = ""
    try { before = fs.readFileSync(abs, "utf8") } catch {}
    const after = a.content != null && typeof a.content === "object" ? JSON.stringify(a.content, null, 2) + "\n" : String(a.content == null ? "" : a.content)
    return { file: abs, before, after }
  } }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const abs = resolvePath(c.cwd, a.path)
    fileGuard.beforeModify(c, abs) // overwriting an existing file requires reading it first (+ undo snapshot)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    let before = null // the previous content (when overwriting) drives the diff card
    try {
      before = fs.readFileSync(abs, "utf8")
    } catch {}
    // A JSON object sent as content (package.json, tsconfig…) is written as JSON text.
    if (a.content != null && typeof a.content === "object") a.content = JSON.stringify(a.content, null, 2) + "\n"
    else if (typeof a.content !== "string") a.content = String(a.content == null ? "" : a.content)
    try { if (fs.statSync(abs).isDirectory()) throw new Error(`${abs} is a folder, not a file. Nothing was written. Give a file path inside it.`) } catch (e) { if (e.code !== "ENOENT") throw e }
    const unseen = before != null && rewrittenUnseen(c, a, abs, before)
    fs.writeFileSync(abs, a.content, "utf8")
    const saved = Buffer.from(a.content, "utf8").equals(fs.readFileSync(abs))
    fileGuard.afterWrite(c, abs)
    if (c.stats) Object.assign(c.stats, diffStats(before, a.content), { file: abs })
    const lines = a.content ? a.content.split("\n").length - (a.content.endsWith("\n") ? 1 : 0) : 0
    return `Wrote ${Buffer.byteLength(a.content)} bytes (${lines} line${lines === 1 ? "" : "s"}) to ${abs}. ` +
      (saved ? "Checked on disk: exactly the content you sent." : "Warning: the file on disk differs from the content you sent (another program may have changed it). Read it before you go on.") +
      (unseen && before === a.content ? "\nThe file already had exactly this content; nothing changed. Go on with the next step."
        : unseen ? "\nNote: your previous write of this file was also saved exactly as you sent it. If you wrote it again because it looked cut or garbled, it was not. Read or run the file before you write it another time." : "") +
      diagnose(abs)
  },
}

const edit = {
  name: "edit",
  description: "Replace text in a file. Read the file first. oldString should match exactly once (small whitespace/indent differences are tolerated); add surrounding context if it matches several places, or set replaceAll.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      oldString: { type: "string" },
      newString: { type: "string" },
      replaceAll: { type: "boolean" },
    },
    required: ["path", "oldString", "newString"],
  },
  perm: (a, c) => ({ tool: "edit", subject: resolvePath(c.cwd, a.path), preview: () => {
    const abs = resolvePath(c.cwd, a.path)
    const before = fs.readFileSync(abs, "utf8")
    return { file: abs, before, after: applyEdit(before, a.oldString, a.newString, a.replaceAll === true).out }
  } }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const abs = resolvePath(c.cwd, a.path)
    if (a.oldString === a.newString) throw new Error("oldString and newString are identical; nothing to change.")
    if (!fs.existsSync(abs)) throw new Error(missingPathMessage({ code: "ENOENT" }, abs, c.cwd, "edit"))
    fileGuard.beforeModify(c, abs)
    const src = fs.readFileSync(abs, "utf8")
    const r = applyEdit(src, a.oldString, a.newString, a.replaceAll === true)
    fs.writeFileSync(abs, r.out, "utf8")
    fileGuard.afterWrite(c, abs)
    if (c.stats) Object.assign(c.stats, diffStats(src, r.out), { file: abs })
    const via = r.strategy === "exact" ? "" : ` [matched via ${r.strategy} matching]`
    return `Edited ${abs} (${r.count} replacement${r.count > 1 ? "s" : ""})${via}` + diagnose(abs)
  },
}


const diagnostics = {
  name: "diagnostics",
  description:
    "Run targeted syntax and type diagnostics for one file. Use this after editing TypeScript/JavaScript when type correctness matters. " +
    "For TypeScript it uses the project's own installed compiler without installing packages or running project source. " +
    "Loading a project compiler still goes through normal command Guardrails; unsupported projects return a clear fallback message.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to diagnose" },
      semantic: { type: "boolean", description: "Include project TypeScript semantic/type diagnostics when available. Defaults to true." },
    },
    required: ["path"],
  },
  perm: (a, c) => ({ tool: a.semantic === false ? "read" : "bash", subject: `diagnostics ${resolvePath(c.cwd, a.path)}` }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  run(a, c) {
    const abs = resolvePath(c.cwd, a.path)
    const semantic = a.semantic !== false
    const fallback = () => formatDiagnostics(inspectDiagnostics(abs, { semantic }), abs)
    // Compass: a real language server when one is installed for this file type
    // (same output shape); otherwise today's tsc / syntax path, unchanged and synchronous.
    let compass = null
    try { compass = semantic && fs.existsSync(abs) ? require("./lsp") : null } catch {}
    if (!compass || !compass.hasServerFor(abs)) return fallback()
    return compass.compassDiagnostics(abs, { cwd: c.cwd })
      .then((report) => (report ? formatDiagnostics(report, abs) : fallback()))
      .catch(() => fallback())
  },
}

const grep = {
  name: "grep",
  description: "Search file contents with a regular expression. Returns file:line:text.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "JavaScript regular expression" },
      path: { type: "string", description: "Directory to search (default: workspace)" },
      include: { type: "string", description: 'Glob filter, e.g. "**/*.js"' },
      ignoreCase: { type: "boolean", description: "Case-insensitive match" },
    },
    required: ["pattern"],
  },
  perm: (a, c) => ({ tool: "grep", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const root = resolvePath(c.cwd, a.path)
    let rootStat
    try { rootStat = fs.statSync(root) } catch (e) { throw new Error(missingPathMessage(e, root, c.cwd, "read").replace("File not found", "Path not found").replace("Nothing was read", "Nothing was searched")) }
    let re
    let literalNote = ""
    try { re = new RegExp(a.pattern, a.ignoreCase ? "i" : "") } catch {
      // Code such as "foo(" or "a[0]" is not a valid regex: search it as plain text.
      re = new RegExp(String(a.pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), a.ignoreCase ? "i" : "")
      literalNote = "(The pattern was not a valid regular expression, so it was searched as plain text.)\n"
    }
    const inc = a.include ? globToRegExp(String(a.include).replace(/^\.\//, "")) : null
    const hits = []
    let searched = 0
    const files = rootStat.isFile() ? [root] : walk(root)
    for (const f of files) {
      searched++
      const rel = toPosix(path.relative(root, f))
      if (inc && !inc.test(rel) && !inc.test(path.basename(f))) continue
      // `read` asks before opening .env/key files; grep must not be a free
      // content dump of the same secrets.
      if (isSecretFile(f)) {
        let allowed = false
        try { allowed = typeof c.askPermission === "function" ? await c.askPermission({ tool: "read", subject: f }) : false } catch {}
        if (!allowed) continue
      }
      let buf
      try {
        if (fs.statSync(f).size > 1024 * 1024) continue
        buf = fs.readFileSync(f)
      } catch {
        continue
      }
      if (looksBinary(buf)) continue
      const lines = buf.toString("utf8").split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push(`${toPosix(f)}:${i + 1}:${lines[i].slice(0, 300)}`)
          if (hits.length >= 200) return literalNote + hits.join("\n") + "\n[stopped at 200 matches: narrow the search with include or path]"
        }
      }
    }
    if (hits.length) return literalNote + hits.join("\n")
    return `${literalNote}No matches for /${a.pattern}/${a.ignoreCase ? "i" : ""} in ${searched} file${searched === 1 ? "" : "s"} under ${root}${a.include ? ` (include: ${a.include})` : ""}. Skipped: node_modules, .git, build folders, files over 1 MB and binary files. Try ${a.ignoreCase ? "" : "ignoreCase: true, "}a shorter pattern, or another path.`
  },
}

const glob = {
  name: "glob",
  description: 'Find files by glob pattern (e.g. "**/*.ts"). Newest first.',
  parameters: {
    type: "object",
    properties: { pattern: { type: "string" }, path: { type: "string" } },
    required: ["pattern"],
  },
  perm: (a, c) => ({ tool: "glob", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const root = resolvePath(c.cwd, a.path)
    if (!fs.existsSync(root)) throw new Error(missingPathMessage({ code: "ENOENT" }, root, c.cwd, "read").replace("File not found", "Folder not found").replace("Nothing was read", "Nothing was searched"))
    // "./src/*.js" and absolute patterns are made relative to the search folder.
    let pattern = toPosix(String(a.pattern)).replace(/^\.\//, "")
    if (path.isAbsolute(String(a.pattern))) {
      const rel = toPosix(path.relative(root, String(a.pattern)))
      if (!rel.startsWith("..")) pattern = rel
    }
    const re = globToRegExp(pattern)
    const baseOnly = !pattern.includes("/") // "*.js" also finds files in subfolders, as most tools do
    const found = []
    let searched = 0
    for (const f of walk(root)) {
      searched++
      const rel = toPosix(path.relative(root, f))
      if (re.test(rel) || (baseOnly && re.test(path.basename(f)))) {
        let m = 0
        try { m = fs.statSync(f).mtimeMs } catch {}
        found.push({ f, m })
      }
    }
    found.sort((x, y) => y.m - x.m)
    const list = found.slice(0, 200).map((x) => toPosix(x.f))
    return list.length ? list.join("\n") + (found.length > 200 ? `\n[${found.length - 200} more: use a narrower pattern]` : "") : `No files matched "${a.pattern}" under ${root} (${searched} files searched; node_modules, .git and build folders are skipped). ${/^\*\*\/\*\.[\w]+$/.test(pattern) ? `No ${path.extname(pattern)} files exist here: check the path (list the folder) or search another folder.` : `Try a broader pattern such as "**/*${path.extname(pattern) || ".js"}", or list the folder.`}`
  },
}


/* ---------------------------------------------------------------- list */
const LIST_SKIP = new Set(["node_modules", ".git", ".vibe-scratch", "__pycache__", ".next", ".cache", "dist", "build", "target", ".venv", "venv"])
const list = {
  name: "list",
  description:
    "List files and directories as a tree (default depth 2, max 6). Skips node_modules, .git, dist, build and similar. Use it to get a quick map of the project before reading files.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory to list (default: workspace)" },
      depth: { type: "integer", description: "How many levels to show (default 2, max 6)" },
    },
    required: [],
  },
  perm: (a, c) => ({ tool: "list", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    const root = resolvePath(c.cwd, a.path)
    const st = fs.statSync(root)
    if (!st.isDirectory()) throw new Error(`${root} is not a directory`)
    const maxDepth = Math.min(6, Math.max(1, Number(a.depth) || 2))
    const LIMIT = 400
    const out = []
    let total = 0
    const visit = (dir, depth) => {
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      ents.sort((x, y) => (x.isDirectory() === y.isDirectory() ? x.name.localeCompare(y.name) : x.isDirectory() ? -1 : 1))
      for (const e of ents) {
        if (e.isDirectory() && LIST_SKIP.has(e.name)) { total++; if (out.length < LIMIT) out.push("  ".repeat(depth) + e.name + "/ (skipped)"); continue }
        total++
        if (out.length < LIMIT) out.push("  ".repeat(depth) + e.name + (e.isDirectory() ? "/" : ""))
        if (e.isDirectory() && !e.isSymbolicLink() && depth + 1 < maxDepth) visit(path.join(dir, e.name), depth + 1)
      }
    }
    visit(root, 0)
    const more = total > out.length ? `\n\n[${total - out.length} more entries not shown; narrow the path or lower depth]` : ""
    return `${root}/\n` + (out.join("\n") || "(empty)") + more
  },
}

/* ---------------------------------------------------------------- multiedit */
const multiedit = {
  name: "multiedit",
  description:
    "Apply several edits to ONE file in a single call. Edits run in order on the result of the previous one; if any edit fails nothing is written. Read the file first. Prefer this over many edit calls on the same file.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to edit" },
      edits: {
        type: "array",
        description: "Edits applied in order",
        items: {
          type: "object",
          properties: {
            oldString: { type: "string" },
            newString: { type: "string" },
            replaceAll: { type: "boolean" },
          },
          required: ["oldString", "newString"],
        },
      },
    },
    required: ["path", "edits"],
  },
  // permission rules (and the plan/explore deny rules) treat it exactly like `edit`
  perm: (a, c) => ({ tool: "edit", subject: resolvePath(c.cwd, a.path) }),
  paths: (a, c) => [resolvePath(c.cwd, a.path)],
  async run(a, c) {
    if (!Array.isArray(a.edits) || !a.edits.length) throw new Error('"edits" must be a non-empty JSON array of {"oldString": "...", "newString": "..."} objects. Nothing was changed.')
    const abs = resolvePath(c.cwd, a.path)
    if (!fs.existsSync(abs)) throw new Error(missingPathMessage({ code: "ENOENT" }, abs, c.cwd, "edit"))
    fileGuard.beforeModify(c, abs)
    const src = fs.readFileSync(abs, "utf8")
    let cur = src
    const notes = []
    a.edits.forEach((e, i) => {
      try {
        const r = applyEdit(cur, String(e.oldString ?? ""), String(e.newString ?? ""), e.replaceAll === true)
        cur = r.out
        if (r.strategy !== "exact") notes.push(`edit ${i + 1}: matched via ${r.strategy} matching`)
      } catch (err) {
        throw new Error(`Edit ${i + 1} of ${a.edits.length} failed (nothing was written): ${err.message}`)
      }
    })
    fs.writeFileSync(abs, cur, "utf8")
    fileGuard.afterWrite(c, abs)
    if (c.stats) Object.assign(c.stats, diffStats(src, cur), { file: abs })
    return `Applied ${a.edits.length} edit${a.edits.length > 1 ? "s" : ""} to ${abs}` + (notes.length ? `\n${notes.join("\n")}` : "") + diagnose(abs)
  },
}

/* ---------------------------------------------------------------- apply_patch */
/** Parse the "*** Begin Patch" envelope into [{type, path, ...}]. */
function parsePatch(text) {
  if (!String(text || "").trim()) throw new Error('apply_patch got no patch: put the whole patch in "patchText" (from \'*** Begin Patch\' to \'*** End Patch\'). Nothing was changed.')
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n")
  let i = lines.findIndex((l) => l.trim() === "*** Begin Patch")
  if (i < 0) {
    // A git/unified diff ("--- a/x", "+++ b/x", "@@ -1,3 +1,4 @@") is a different format.
    if (lines.some((l) => /^(---|\+\+\+) /.test(l)) || lines.some((l) => /^@@ -\d/.test(l))) {
      throw new Error("This looks like a git/unified diff, which apply_patch does not read. Nothing was changed. Use the '*** Begin Patch' … '*** End Patch' envelope, or make the change with edit / multiedit.")
    }
    throw new Error("Invalid patch: it must start with '*** Begin Patch' and end with '*** End Patch'. Nothing was changed.")
  }
  i++
  const ops = []
  let ended = false
  while (i < lines.length) {
    const l = lines[i]
    if (l.trim() === "*** End Patch") { ended = true; break }
    let m
    if ((m = /^\*\*\* Add File:\s*(.+)$/.exec(l))) {
      i++
      const body = []
      while (i < lines.length && !lines[i].startsWith("*** ")) {
        if (!lines[i].startsWith("+")) throw new Error(`Invalid patch: every line of an added file must start with '+' (got: ${lines[i].slice(0, 60)})`)
        body.push(lines[i].slice(1))
        i++
      }
      ops.push({ type: "add", path: m[1].trim(), content: body.length ? body.join("\n") + "\n" : "" })
      continue
    }
    if ((m = /^\*\*\* Delete File:\s*(.+)$/.exec(l))) { ops.push({ type: "delete", path: m[1].trim() }); i++; continue }
    if ((m = /^\*\*\* Update File:\s*(.+)$/.exec(l))) {
      i++
      let move = null
      const mv = lines[i] && /^\*\*\* Move to:\s*(.+)$/.exec(lines[i])
      if (mv) { move = mv[1].trim(); i++ }
      const hunks = []
      let cur = null
      while (i < lines.length && (!lines[i].startsWith("*** ") || lines[i].startsWith("*** End of File"))) {
        const h = lines[i]
        i++
        if (h.startsWith("*** End of File")) continue
        if (h.startsWith("@@")) { cur = { old: [], neu: [] }; hunks.push(cur); continue }
        if (!cur) { cur = { old: [], neu: [] }; hunks.push(cur) }
        if (h === "") { cur.old.push(""); cur.neu.push(""); continue }
        const tag = h[0], body = h.slice(1)
        if (tag === " ") { cur.old.push(body); cur.neu.push(body) }
        else if (tag === "-") cur.old.push(body)
        else if (tag === "+") cur.neu.push(body)
        else throw new Error(`Invalid patch line (must start with ' ', '+' or '-'): ${h.slice(0, 60)}`)
      }
      ops.push({ type: "update", path: m[1].trim(), move, hunks })
      continue
    }
    if (l.trim() === "") { i++; continue }
    throw new Error(`Invalid patch: unexpected line "${l.slice(0, 60)}"`)
  }
  if (!ended) throw new Error("Invalid patch: missing '*** End Patch'")
  if (!ops.length) throw new Error("Invalid patch: it contains no file operations")
  return ops
}

function applyHunks(src, hunks, label) {
  let cur = src
  hunks.forEach((h, n) => {
    const oldB = h.old.join("\n"), newB = h.neu.join("\n")
    if (oldB === newB) return
    if (!h.old.length || (h.old.length === 1 && h.old[0] === "")) {
      // pure addition without context: append at the end of the file
      cur = cur + (cur.endsWith("\n") || !cur ? "" : "\n") + newB + "\n"
      return
    }
    try {
      try { cur = applyEdit(cur, oldB + "\n", newB + "\n").out } // whole-line match first
      catch (e1) {
        if (!/not found/.test(e1.message)) throw e1
        cur = applyEdit(cur, oldB, newB).out
      }
    } catch (e) {
      throw new Error(`${label}: hunk ${n + 1} failed: ${e.message}`)
    }
  })
  return cur
}

/** Distinct absolute paths a patch touches, in patch order (move targets included). */
function patchTargets(patchText, cwd) {
  const out = []
  for (const op of parsePatch(patchText)) {
    for (const p of [op.path, op.move]) {
      if (!p) continue
      const abs = resolvePath(cwd, p)
      if (!out.includes(abs)) out.push(abs)
    }
  }
  return out
}

const apply_patch = {
  name: "apply_patch",
  description:
    "Edit, create, move or delete SEVERAL files in one atomic call using a patch envelope:\n" +
    "*** Begin Patch\n*** Update File: path\n@@ optional context line\n context line\n-old line\n+new line\n*** Add File: path\n+line 1\n+line 2\n*** Delete File: path\n*** End Patch\n" +
    "Lines in an Update hunk start with ' ' (unchanged context), '-' (remove) or '+' (add). Include 2-3 lines of context so the hunk matches one place. Nothing is written unless every operation succeeds. Read files you update first.",
  parameters: {
    type: "object",
    properties: { patchText: { type: "string", description: "The full patch, from '*** Begin Patch' to '*** End Patch'" } },
    required: ["patchText"],
  },
  // Every distinct file the patch touches (Update/Add/Delete targets and Move
  // destinations) gets its own permission check: `subject` is the first one
  // (unchanged shape), `more` lists the rest and the loop asks for each before
  // anything runs. Asking only for ops[0] let a patch whose first file was in
  // an allowed folder write anywhere else unasked.
  perm: (a, c) => {
    const targets = patchTargets(a.patchText, c.cwd)
    return { tool: "edit", subject: targets[0], ...(targets.length > 1 ? { more: targets.slice(1).map((subject) => ({ tool: "edit", subject })) } : {}) }
  },
  paths: (a, c) => {
    const out = []
    for (const op of parsePatch(a.patchText)) {
      out.push(resolvePath(c.cwd, op.path))
      if (op.move) out.push(resolvePath(c.cwd, op.move))
    }
    return out
  },
  async run(a, c) {
    const ops = parsePatch(a.patchText)
    const plan = [] // { abs, before, after|null, move }
    // Paths the loop already approved (perm().subject + perm().more). A direct
    // caller without that set still gets one check per extra file here.
    const granted = c.grantedPaths instanceof Set ? c.grantedPaths : new Set(ops.length ? [resolvePath(c.cwd, ops[0].path)] : [])
    const ensure = async (abs) => {
      if (granted.has(abs) || typeof c.askPermission !== "function") return true
      if (!(await c.askPermission({ tool: "edit", subject: abs }))) return false
      granted.add(abs)
      return true
    }
    // 1) validate + compute everything in memory (no writes yet)
    for (const [idx, op] of ops.entries()) {
      const abs = resolvePath(c.cwd, op.path)
      if (idx > 0 && !(await ensure(abs))) throw new Error(`The user denied permission to change ${abs}. Nothing was written.`)
      if (op.type === "add") {
        if (fs.existsSync(abs)) fileGuard.assertReadable(c, abs)
        plan.push({ abs, before: fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null, after: op.content })
      } else if (op.type === "delete") {
        if (!fs.existsSync(abs)) throw new Error(`Cannot delete ${abs}: it does not exist`)
        fileGuard.assertReadable(c, abs)
        plan.push({ abs, before: fs.readFileSync(abs, "utf8"), after: null })
      } else {
        if (!fs.existsSync(abs)) throw new Error(`Cannot update ${abs}: it does not exist (use *** Add File to create it)`)
        fileGuard.assertReadable(c, abs)
        const before = fs.readFileSync(abs, "utf8")
        const after = applyHunks(before, op.hunks, op.path)
        const target = op.move ? resolvePath(c.cwd, op.move) : null
        if (target && !(await ensure(target)))
          throw new Error(`The user denied permission to write ${target}. Nothing was written.`)
        plan.push({ abs, before, after, move: target })
      }
    }
    // 2) snapshot + write
    const summary = []
    for (const p of plan) {
      fileGuard.beforeModify(c, p.abs)
      if (p.move) snapshots.capture(c, p.move)
    }
    for (const p of plan) {
      if (p.after === null) {
        fs.rmSync(p.abs, { force: true })
        summary.push(`Deleted ${p.abs}`)
      } else if (p.move) {
        fs.mkdirSync(path.dirname(p.move), { recursive: true })
        fs.writeFileSync(p.move, p.after, "utf8")
        if (p.move !== p.abs) fs.rmSync(p.abs, { force: true })
        fileGuard.afterWrite(c, p.move)
        summary.push(`Moved ${p.abs} -> ${p.move}`)
      } else {
        fs.mkdirSync(path.dirname(p.abs), { recursive: true })
        fs.writeFileSync(p.abs, p.after, "utf8")
        fileGuard.afterWrite(c, p.abs)
        summary.push(`${p.before === null ? "Created" : "Updated"} ${p.abs}`)
      }
    }
    for (const p of plan) if (p.after !== null) summary.push(diagnose(p.move || p.abs).trim())
    const first = plan.find((p) => p.after !== null)
    if (c.stats && first) Object.assign(c.stats, diffStats(first.before, first.after), { file: first.move || first.abs })
    return summary.filter(Boolean).join("\n")
  },
}

/**
 * A change to a file the model has not read (or that changed meanwhile) is
 * refused, as before. The refusal now brings the file along when it is small,
 * so the next try can be right: one wasted step less for every such slip.
 * Reading keeps its own permission; key files are never shown this way.
 */
const UNREAD_MAX = 24000
async function withUnreadFile(error, c) {
  const abs = error && error.unread
  if (!abs || !c || typeof c.askPermission !== "function" || isSecretFile(abs)) return error
  try {
    if (fs.statSync(abs).size > UNREAD_MAX) return error
    if (!(await c.askPermission({ tool: "read", subject: abs }))) return error
    const buf = fs.readFileSync(abs)
    if (looksBinary(buf)) return error
    fileGuard.noteRead(c, abs)
    const rows = buf.toString("utf8").split(/\r?\n/).map((l, i) => `${i + 1}\t${l}`).join("\n")
    return new Error(`${error.message}\nNothing was changed. To save you a step, here is the file as it is now; it counts as read. Check your change against it, then send it again:\n${rows}`)
  } catch { return error }
}
for (const tool of [write, edit, multiedit, apply_patch]) {
  const run = tool.run
  tool.run = async function (a, c) {
    try { return await run.call(this, a, c) }
    catch (e) { throw await withUnreadFile(e, c) }
  }
}

module.exports = { read, write, edit, multiedit, apply_patch, list, grep, glob, diagnostics, similarPaths, missingPathMessage, parsePatch }
