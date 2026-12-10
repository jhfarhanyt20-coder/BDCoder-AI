#!/usr/bin/env node
"use strict"
/**
 * Turn `bdcoder review --output json` into one Markdown PR comment.
 *   node post-review.cjs <review.json> <body.md>
 * Prints "findings=<n>" and "worst=<high|medium|low|none>" for $GITHUB_OUTPUT.
 * No dependencies; posting itself is done by the action with gh.
 */
const fs = require("node:fs")

const MARKER = "<!-- bdcoder-review -->"
const ICON = { high: "🔴", medium: "🟠", low: "🟡" }
const RANK = { none: 0, low: 1, medium: 2, high: 3 }

/** Model text must not break out of the table / inject mentions or HTML. */
function clean(value, max = 2000) {
  return String(value == null ? "" : value)
    .slice(0, max)
    .replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/@(?=[A-Za-z0-9_-])/g, "@​")
}

function readReview(file) {
  const text = fs.readFileSync(file, "utf8").trim()
  const last = text.split(/\r?\n/).filter(Boolean).at(-1) || "{}"
  try { return JSON.parse(last) } catch { return { type: "error", message: "bdcoder review printed no JSON." } }
}

function render(review, { sha = "", runUrl = "" } = {}) {
  const lines = [MARKER, "### BDCoder review"]
  if (review.type !== "review") {
    lines.push("", `The review could not run: ${clean(review.message || review.error || "unknown error", 500)}`)
  } else {
    const findings = Array.isArray(review.findings) ? review.findings : []
    const where = [review.base ? `base \`${clean(review.base, 120)}\`` : "", sha ? `commit \`${clean(sha.slice(0, 12), 12)}\`` : ""].filter(Boolean).join(", ")
    lines.push("", `${findings.length ? `**${findings.length} finding${findings.length === 1 ? "" : "s"}**` : "**No bugs found.**"}${where ? ` (${where})` : ""}`)
    if (review.summary) lines.push("", clean(review.summary, 1000))
    if (review.status && review.status !== "done") lines.push("", `Status: \`${clean(review.status, 40)}\`${review.error ? ` — ${clean(review.error, 300)}` : ""}`)
    if (review.parsed === false && review.text) lines.push("", "<details><summary>Raw answer (no findings JSON)</summary>", "", clean(review.text, 6000), "", "</details>")
    for (const f of findings) {
      const at = `${clean(f.file, 300)}${f.line ? `:${Number(f.line)}` : ""}`
      lines.push("", `${ICON[f.severity] || "⚪"} **${clean(f.severity, 10)}** \`${at.replace(/`/g, "'")}\`${f.title ? ` — ${clean(f.title, 200)}` : ""}`)
      if (f.why) lines.push("", clean(f.why, 4000).split(/\r?\n/).map((l) => "> " + l).join("\n"))
    }
    if (review.truncated) lines.push("", "_The diff was too large and was cut; only the first part was reviewed._")
  }
  lines.push("", `<sub>Read-only review by BDCoder AI${runUrl ? ` · [run](${runUrl})` : ""}</sub>`)
  return lines.join("\n")
}

function worst(review) {
  let best = "none"
  for (const f of (review && review.findings) || []) if (RANK[f.severity] > RANK[best]) best = f.severity
  return best
}

if (require.main === module) {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) { console.error("usage: post-review.cjs <review.json> <body.md>"); process.exit(1) }
  const review = readReview(input)
  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : ""
  fs.writeFileSync(output, render(review, { sha: process.env.PR_HEAD_SHA || "", runUrl }))
  console.log(`findings=${(review.findings || []).length}`)
  console.log(`worst=${worst(review)}`)
}

module.exports = { MARKER, RANK, clean, readReview, render, worst }
