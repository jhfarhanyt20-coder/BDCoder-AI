"use strict"
// Find the BDCoder bridge for a workspace: read <home>/ide/<port>.json lock
// files (written by BDCoder, owner-only), skip dead owners, prefer the one
// whose workspace folders overlap ours, newest first. No vscode API here, so
// the same logic is testable from plain Node.
const fs = require("fs")
const os = require("os")
const path = require("path")

function homeDir(setting) {
  if (setting) return path.resolve(setting)
  return process.env.VIBE_HOME || path.join(os.homedir(), ".vibe")
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" }
}

const norm = (p) => {
  const r = path.resolve(String(p || ""))
  return process.platform === "win32" ? r.toLowerCase() : r
}
function within(root, file) {
  const a = norm(root), b = norm(file)
  if (a === b) return true
  const rel = path.relative(a, b)
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel)
}
function overlaps(lockFolders, ours) {
  if (!ours.length) return true
  return (lockFolders || []).some((l) => ours.some((o) => within(l, o) || within(o, l)))
}

/** Live lock files, best match for `folders` first. */
function findBridges(home, folders = []) {
  const dir = path.join(home, "ide")
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)) } catch { return [] }
  const rows = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const lock = JSON.parse(fs.readFileSync(file, "utf8"))
      if (!lock.port || !lock.token || !alive(lock.pid)) continue
      rows.push({ ...lock, file, mtime: fs.statSync(file).mtimeMs, match: overlaps(lock.workspaceFolders, folders) })
    } catch {}
  }
  return rows.sort((a, b) => (b.match - a.match) || (b.mtime - a.mtime))
}

module.exports = { homeDir, findBridges, overlaps, within }
