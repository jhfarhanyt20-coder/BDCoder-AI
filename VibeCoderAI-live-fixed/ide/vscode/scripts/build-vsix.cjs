#!/usr/bin/env node
"use strict"
// Dev step only: sync the shared Tether wire code into lib/, then build a .vsix
// with `npx @vscode/vsce package`. vsce is fetched by npx at build time; it is
// never a dependency of the extension or of the BDCoder app.
//   node scripts/build-vsix.cjs            sync + package (bdcoder-tether-<version>.vsix)
//   node scripts/build-vsix.cjs --sync-only  only refresh lib/frames.js and lib/peer.js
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
if (process.argv.includes("--sync-only")) process.exit(0)
const npx = process.platform === "win32" ? "npx.cmd" : "npx"
const r = spawnSync(npx, ["--yes", "@vscode/vsce", "package", "--no-dependencies", "--skip-license"], { cwd: ext, stdio: "inherit", shell: process.platform === "win32" })
process.exit(r.status == null ? 1 : r.status)
