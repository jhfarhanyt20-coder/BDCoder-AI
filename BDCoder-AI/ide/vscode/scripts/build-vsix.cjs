#!/usr/bin/env node
"use strict"
// Dev step only: sync the shared Tether wire code into lib/, write the
// Settings pages (contributes.configuration) from lib/settings-map.js, then
// build a .vsix with `npx @vscode/vsce package`. vsce is fetched by npx at
// build time; it is never a dependency of the extension or of the BDCoder app.
//   node scripts/build-vsix.cjs              sync + package (bdcoder-tether-<version>.vsix)
//   node scripts/build-vsix.cjs --sync-only  only refresh lib/frames.js, lib/peer.js, media/app/* and package.json settings
const fs = require("fs")
const path = require("path")
const { spawnSync } = require("child_process")

const ext = path.resolve(__dirname, "..")
const core = path.resolve(ext, "..", "..", "core", "bridge")
for (const name of ["frames.js", "peer.js"]) {
  const from = path.join(core, name)
  if (!fs.existsSync(from)) { console.error(`Missing ${from}; run this from the BDCoder repository.`); process.exit(1) }
  fs.copyFileSync(from, path.join(ext, "lib", name))
  console.log(`synced lib/${name}`)
}
// The desktop app's own chat helpers, used unchanged in the panel: line icons,
// safe markdown, and the marked / DOMPurify copies the app ships in renderer/vendor.
const renderer = path.resolve(ext, "..", "..", "renderer")
const APP_FILES = [["icons.js", "icons.js"], ["markdown.js", "markdown.js"], ["long-text.js", "long-text.js"], ["thought-line.js", "thought-line.js"], ["step-words.js", "step-words.js"], ["visual-card.js", "visual-card.js"], ["vendor/marked.min.js", "marked.min.js"], ["vendor/purify.min.js", "purify.min.js"]]
fs.mkdirSync(path.join(ext, "media", "app"), { recursive: true })
for (const [from, to] of APP_FILES) {
  fs.copyFileSync(path.join(renderer, from), path.join(ext, "media", "app", to))
  console.log(`synced media/app/${to}`)
}
// The page a live preview runs in (core/visual.js), served by lib/visual-frame.js
fs.copyFileSync(path.resolve(core, "..", "visual.js"), path.join(ext, "lib", "visual.js"))
console.log("synced lib/visual.js")
const pkgFile = path.join(ext, "package.json")
const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"))
pkg.contributes.configuration = require("../lib/settings-map").contribution()
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n")
console.log("synced package.json contributes.configuration")
if (process.argv.includes("--sync-only")) process.exit(0)
const npx = process.platform === "win32" ? "npx.cmd" : "npx"
const r = spawnSync(npx, ["--yes", "@vscode/vsce@4.1.1", "package", "--no-dependencies", "--skip-license"], { cwd: ext, stdio: "inherit", shell: process.platform === "win32" })
process.exit(r.status == null ? 1 : r.status)
