"use strict"
/**
 * stop_program: close a running program the user names.
 *
 * 1. A normal stop (taskkill /F /T on Windows, kill on macOS/Linux).
 * 2. Windows "Access is denied" = the program runs as administrator. With the
 *    admin helper on (core/admin-helper.js, turned on once in Settings or with
 *    `bdcoder admin-helper on`) it is stopped through the helper, no prompt.
 *    Without it the answer says how: the admin prompt (UAC, the user clicks
 *    Yes) or turning the helper on.
 * The permission check is the same as the shell command it stands for, so
 * Auto still asks before stopping system programs, browsers, editors, chat apps.
 */
const { execFile } = require("node:child_process")
const helper = require("../admin-helper")

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 20000 }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, out: `${stdout || ""}${stderr || ""}`.trim() }))
})

function targetsOf(a = {}) {
  const names = [].concat(a.name || [], a.names || []).map((n) => String(n).trim()).filter(Boolean)
  const pids = [].concat(a.pid || [], a.pids || []).map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0)
  return { names, pids }
}

function commandFor({ names, pids }) {
  if (process.platform === "win32") return `taskkill /F /T ${[...names.map((n) => `/IM ${/\.exe$/i.test(n) ? n : n + ".exe"}`), ...pids.map((p) => `/PID ${p}`)].join(" ")}`
  return [...pids.map((p) => `kill ${p}`), ...names.map((n) => `pkill -x ${n}`)].join("; ")
}

const stop_program = {
  name: "stop_program",
  description:
    "Close (end, kill) a running program the user names: by name (notepad, game.exe) or process id. Tries a normal stop; if Windows says Access is denied the program runs as administrator, and the Admin helper (when the user turned it on) stops it without a prompt. Use this instead of taskkill/Stop-Process. Check the answer: it says what was stopped.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Program name, e.g. keytrigger.exe or notepad" },
      pid: { type: "integer", description: "Process id instead of a name" },
      names: { type: "array", items: { type: "string" } },
      pids: { type: "array", items: { type: "integer" } },
    },
  },
  // same check as the shell command it stands for (Auto asks for protected programs)
  perm: (a) => ({ tool: "bash", subject: commandFor(targetsOf(a)) }),
  paths: () => [],
  async run(a) {
    const t = targetsOf(a)
    if (!t.names.length && !t.pids.length) throw new Error("Give the program name or its process id.")
    const lines = []
    const denied = { names: [], pids: [] }
    if (process.platform === "win32") {
      for (const n of t.names) {
        const exe = /\.exe$/i.test(n) ? n : n + ".exe"
        const r = await run("taskkill", ["/F", "/T", "/IM", exe])
        if (r.code === 0) lines.push(`Stopped ${exe}.`)
        else if (/access is denied/i.test(r.out)) denied.names.push(exe)
        else if (/not found/i.test(r.out)) lines.push(`${exe} is not running.`)
        else lines.push(`${exe}: ${r.out}`)
      }
      for (const p of t.pids) {
        const r = await run("taskkill", ["/F", "/T", "/PID", String(p)])
        if (r.code === 0) lines.push(`Stopped process ${p}.`)
        else if (/access is denied/i.test(r.out)) denied.pids.push(p)
        else lines.push(`Process ${p}: ${r.out}`)
      }
    } else {
      for (const p of t.pids) {
        const r = await run("kill", [String(p)])
        lines.push(r.code === 0 ? `Stopped process ${p}.` : /not permitted/i.test(r.out) ? `Process ${p} belongs to another user or root: the user must run sudo kill ${p} themselves (never type a password).` : `Process ${p}: ${r.out}`)
      }
      for (const n of t.names) {
        const r = await run("pkill", ["-x", n])
        lines.push(r.code === 0 ? `Stopped ${n}.` : r.code === 1 ? `${n} is not running.` : `${n}: ${r.out || "needs sudo (the user must run it)"}`)
      }
    }
    if (denied.names.length || denied.pids.length) {
      const what = [...denied.names, ...denied.pids.map((p) => `process ${p}`)].join(", ")
      if (helper.status().installed) {
        try {
          const r = await helper.stop(denied)
          if (r.stopped.length) lines.push(`Stopped through the Admin helper (it runs as administrator): ${r.stopped.join(", ")}.`)
          if (r.refused.length) lines.push(`The Admin helper refused (Windows or security programs are never stopped): ${r.refused.join(", ")}.`)
          if (r.failed.length) lines.push(`Not stopped: ${r.failed.join("; ")}.`)
        } catch (e) { lines.push(`${what} runs as administrator and the Admin helper failed: ${e.message}`) }
      } else {
        const args = [...denied.names.flatMap((n) => [`'/IM'`, `'${n}'`]), ...denied.pids.flatMap((p) => [`'/PID'`, `'${p}'`])].join(",")
        lines.push(`${what} runs as administrator, so it was NOT stopped (Windows: Access is denied).
Either tell the user to turn on the Admin helper once (Settings > Computer Use > Admin helper, or \`bdcoder admin-helper on\`: one Windows prompt, then programs like this close without asking), or stop it now through the admin prompt with the shell tool:
  Start-Process taskkill -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/F','/T',${args}
and tell the user to click Yes on the Windows prompt.`)
      }
    }
    return lines.join("\n")
  },
}

module.exports = { stop_program, targetsOf, commandFor }
