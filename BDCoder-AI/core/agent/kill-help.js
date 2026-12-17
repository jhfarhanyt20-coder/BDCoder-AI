"use strict"
/**
 * Stopping a program that runs as administrator.
 *
 * BDCoder runs as a normal user. Windows does not let a normal program stop a
 * program that runs as administrator (many games, tools and key/mouse apps
 * restart themselves "as administrator"): taskkill / Stop-Process answer
 * "Access is denied" in every access mode. When that happens this adds a short
 * note to the command's output with the way that works: the same command run
 * through Windows' own admin prompt (UAC), which the user confirms with Yes.
 * BDCoder never gets admin rights itself and never clicks that prompt.
 * On macOS / Linux the note says it needs sudo and the user must run it.
 */

const KILL_CMD = /\b(taskkill(?:\.exe)?|Stop-Process|kill|pkill|killall)\b/i
const DENIED = /access (?:is )?denied|operation not permitted|could not be terminated|cannot stop process/i

/** What the command tried to stop: { names: ["x.exe"], pids: ["123"] } */
function killTargets(cmd) {
  const s = String(cmd || "")
  const names = new Set()
  const pids = new Set()
  for (const m of s.matchAll(/\/IM\s+("[^"]+"|\S+)/gi)) names.add(m[1].replace(/"/g, ""))
  for (const m of s.matchAll(/\/PID\s+(\d+)/gi)) pids.add(m[1])
  for (const m of s.matchAll(/-Name\s+("[^"]+"|'[^']+'|[^\s;|&]+)/gi)) for (const n of m[1].replace(/["']/g, "").split(",")) if (n.trim()) names.add(/\.exe$/i.test(n.trim()) ? n.trim() : n.trim() + ".exe")
  for (const m of s.matchAll(/-Id\s+([\d,\s]+)/gi)) for (const p of m[1].split(/[,\s]+/)) if (/^\d+$/.test(p)) pids.add(p)
  for (const m of s.matchAll(/\b(?:pkill|killall)\s+(?:-\S+\s+)*("[^"]+"|\S+)/gi)) names.add(m[1].replace(/"/g, ""))
  for (const m of s.matchAll(/\bkill\s+(?:-\S+\s+)*(\d+(?:\s+\d+)*)/gi)) for (const p of m[1].split(/\s+/)) pids.add(p)
  return { names: [...names], pids: [...pids] }
}

function quoteArgs(list) { return list.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(",") }

/** The note to add after a failed stop, or "" when this is not that case. */
function killHint(toolName, args, output, platform = process.platform) {
  if (!/^(bash|shell)$/i.test(String(toolName || ""))) return ""
  const cmd = String((args && (args.command || args.cmd)) || "")
  if (!KILL_CMD.test(cmd) || !DENIED.test(String(output || ""))) return ""
  if (/-Verb\s+RunAs/i.test(cmd)) return "" // already the admin way
  const { names, pids } = killTargets(cmd)
  if (platform === "win32") {
    const target = pids.length ? pids.flatMap((p) => ["/PID", p]) : names.length ? names.flatMap((n) => ["/IM", n]) : ["/IM", "<name>.exe"]
    return `
(note: "Access is denied" means this program runs as administrator, so a normal command cannot stop it, in any access mode. Stop it through Windows' admin prompt instead:
  Start-Process taskkill -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${quoteArgs(["/F", "/T", ...target])}
Tell the user first: a Windows prompt (UAC) appears and they must click Yes. Then check with Get-Process that it is gone. If they click No, say it was not stopped.
Better next time: the stop_program tool, which uses the Admin helper when the user turned it on (Settings > Computer Use, or bdcoder admin-helper on) and then needs no prompt.)`
  }
  const what = pids.length ? `kill ${pids.join(" ")}` : names.length ? `pkill ${names[0]}` : "kill <pid>"
  return `
(note: this program belongs to another user or root, so it needs sudo. Do not type any password. Ask the user to run it themselves: sudo ${what})`
}

module.exports = { killHint, killTargets }
