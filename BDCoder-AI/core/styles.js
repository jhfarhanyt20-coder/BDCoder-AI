"use strict"
/**
 * Answer styles: a per-chat choice of how answers are written.
 *
 * Built-in: default (adds nothing), concise, detailed (teaching) and review.
 * Own styles: markdown files in ~/.bdcoder/styles/ and <project>/.vibe/styles/.
 * The file name is the id; an optional front matter block sets the name and
 * a one-line description:
 *
 *   ---
 *   name: Bangla first
 *   description: Answers in simple Bangla
 *   ---
 *   Write every answer in simple Bangla. Keep code and commands in English.
 *
 * A project style wins over a personal one with the same id, and both win over
 * a built-in one. The choice is saved on the session as `outputStyle`.
 */
const fs = require("node:fs")
const path = require("node:path")
const { homeDir } = require("./util")

const MAX_BODY = 4000
const BUILTIN = [
  { id: "default", name: "Default", description: "The normal answers", text: "" },
  {
    id: "concise", name: "Concise", description: "Short answers, result first",
    text: "Keep answers short. Start with the answer or the result, then stop. Leave out introductions, summaries of what you just did and offers of further help. Use a list only for several separate items, and full sentences everywhere else.",
  },
  {
    id: "detailed", name: "Detailed / Teaching", description: "Explains the why behind each step",
    text: "Teach while you work. For each step say what you are doing and why, name the ideas involved and how they fit together, and mention what the reader should look out for next time. Use short sections and small examples. Explanations never replace doing the task fully.",
  },
  {
    id: "review", name: "Review", description: "Looks for problems first",
    text: "Act as a careful reviewer. Check the work before agreeing with it. Put the problems first, most serious first, each with where it is (file and line when there is one), why it matters and a fix. Keep sure findings apart from guesses, and say plainly when nothing important turned up.",
  },
]

const cleanId = (value) => String(value || "").toLowerCase().replace(/\.md$/i, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)

function parseStyle(text, id, source) {
  let body = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n")
  const meta = {}
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(body)
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = /^\s*([A-Za-z]+)\s*:\s*(.*)$/.exec(line)
      if (m) meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, "")
    }
    body = body.slice(fm[0].length)
  }
  body = body.trim().slice(0, MAX_BODY)
  return { id, name: (meta.name || id).slice(0, 60), description: (meta.description || "").slice(0, 160), text: body, source }
}

function readDir(dir, source) {
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const entry of names) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
    const id = cleanId(entry.name)
    if (!id) continue
    try {
      const file = path.join(dir, entry.name)
      if (fs.statSync(file).size > 64 * 1024) continue
      const style = parseStyle(fs.readFileSync(file, "utf8"), id, source)
      if (style.text) out.push({ ...style, file })
    } catch {}
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** Every style for a project: built-in, then personal, then project (later wins). */
function listStyles({ home = homeDir(), dir } = {}) {
  const map = new Map(BUILTIN.map((s) => [s.id, { ...s, source: "builtin" }]))
  for (const s of readDir(path.join(home, "styles"), "user")) map.set(s.id, s)
  if (dir) for (const s of readDir(path.join(dir, ".vibe", "styles"), "project")) map.set(s.id, s)
  return [...map.values()]
}
function findStyle(id, options = {}) {
  const want = cleanId(id) || "default"
  return listStyles(options).find((s) => s.id === want) || null
}

/** The system prompt note for a style id ("" for default or an unknown id). */
function systemText(id, options = {}) {
  if (!id || id === "default") return ""
  const style = findStyle(id, options)
  if (!style || !style.text) return ""
  return `## Answer style: ${style.name}\n${style.text}\nThis only changes how answers are written. Tools, permissions and safety rules stay the same.`
}

module.exports = { BUILTIN, listStyles, findStyle, systemText, parseStyle, cleanId }
