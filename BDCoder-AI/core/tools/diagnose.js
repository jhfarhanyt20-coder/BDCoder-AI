"use strict"
/**
 * Finding out why something is slow (app and CLI):
 *   diagnose_guide - how to find the real cause by measuring, loaded only for such work
 *   usage_watch    - watch CPU and memory of all programs for a while and name
 *                    the ones on top at each busy moment. Reads only.
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawn } = require("node:child_process")

const TOPICS = {
  pc: "the whole computer is slow, CPU at 100%",
  smooth: "a window or page stutters, scrolling or resizing is not smooth",
  weight: "slow start, much memory, one slow action, backend, \"should we rewrite it?\"",
}

const diagnose_guide = {
  name: "diagnose_guide",
  description:
    "How to find the real cause when something is slow, heavy, not smooth or uses too much CPU or memory: measure first, then fix. Load it BEFORE you explain, optimise or rewrite anything for speed. Topics: " +
    Object.entries(TOPICS).map(([k, v]) => `${k} (${v})`).join("; ") + ". Give the ones that fit.",
  parameters: { type: "object", properties: { topics: { type: "array", items: { type: "string", enum: Object.keys(TOPICS) }, description: "What the complaint is about" } } },
  perm: () => ({ tool: "bdcoder_help", subject: "diagnose guide" }), // the app's own text, like design_guide
  paths: () => [],
  async run(a) {
    const wanted = [].concat((a && a.topics) || []).filter((t) => Object.hasOwn(TOPICS, t))
    return ["core", ...new Set(wanted)].map((id) => fs.readFileSync(path.join(__dirname, "..", "knowledge", "diagnose", `${id}.md`), "utf8").replace(/\r\n/g, "\n").trim()).join("\n\n---\n\n")
  },
}

/* ---------------- samples: { t: seconds, procs: Map(pid -> { name, cpu: seconds, mem: bytes }), idle?: seconds } ---------------- */
const STEP = 2

/** One PowerShell for the whole watch; the Idle entry gives the true total, so nothing is missed. */
const winScript = (seconds) => `$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$w=[Diagnostics.Stopwatch]::StartNew()
while($true){$t=$w.Elapsed.TotalSeconds;$l=New-Object Text.StringBuilder;[void]$l.AppendLine('T '+[int64]($t*1000))
foreach($p in Get-CimInstance Win32_Process -Property ProcessId,Name,KernelModeTime,UserModeTime,WorkingSetSize){[void]$l.AppendLine('P '+$p.ProcessId+' '+([uint64]$p.KernelModeTime+[uint64]$p.UserModeTime)+' '+$p.WorkingSetSize+' '+$p.Name)}
[Console]::Out.Write($l.ToString()+"E\`n");[Console]::Out.Flush();if($t -ge ${seconds}){break};Start-Sleep -Milliseconds ${STEP * 1000}}`

function parseWindows(text) {
  const samples = []
  let cur = null
  for (const line of String(text).split(/\r?\n/)) {
    let m
    if ((m = /^T (\d+)$/.exec(line))) cur = { t: Number(m[1]) / 1000, procs: new Map() }
    else if (cur && (m = /^P (\d+) (\d+) (\d*) (.*)$/.exec(line))) {
      const cpu = Number(m[2]) / 1e7
      if (m[1] === "0") cur.idle = cpu
      else cur.procs.set(m[1], { name: m[4].replace(/\.exe$/i, ""), cpu, mem: Number(m[3]) || 0 })
    } else if (cur && line === "E") { samples.push(cur); cur = null }
  }
  return samples
}

/** "1-02:03:04", "2:03.45" -> seconds */
const clock = (s) => { const [d, r] = s.includes("-") ? s.split("-") : [0, s]; return r.split(":").reduce((n, x) => n * 60 + Number(x), 0) + Number(d) * 86400 }

function parsePs(text, t) {
  const procs = new Map()
  for (const line of String(text).split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+?)\s*$/.exec(line)
    if (m) procs.set(m[1], { name: path.posix.basename(m[4]), cpu: clock(m[3]), mem: Number(m[2]) * 1024 })
  }
  return { t, procs }
}

/** /proc has 10 ms steps, ps on Linux only whole seconds. */
function readProc(t) {
  const procs = new Map(), page = 4096
  for (const pid of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue
    try {
      const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8"), end = s.lastIndexOf(")"), f = s.slice(end + 2).split(" ")
      procs.set(pid, { name: s.slice(s.indexOf("(") + 1, end), cpu: (Number(f[11]) + Number(f[12])) / 100, mem: Number(f[21]) * page })
    } catch { /* ended meanwhile */ }
  }
  const c = fs.readFileSync("/proc/stat", "utf8").split("\n")[0].trim().split(/\s+/).slice(1).map(Number)
  return { t, procs, idle: (c[3] + (c[4] || 0)) / 100 }
}

function capture(cmd, args, { signal, ms }) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], signal, timeout: ms })
    let out = "", err = ""
    p.stdout.setEncoding("utf8").on("data", (d) => { out += d })
    p.stderr.setEncoding("utf8").on("data", (d) => { err += d })
    p.on("error", reject)
    p.on("close", () => (out ? resolve(out) : reject(new Error("Could not read the running programs. " + err.trim().slice(0, 300)))))
  })
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error("Stopped"))
  const stop = () => { clearTimeout(t); reject(new Error("Stopped")) }
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve() }, ms)
  signal?.addEventListener("abort", stop, { once: true })
})

async function collect(seconds, signal) {
  if (process.platform === "win32") {
    const encoded = Buffer.from(winScript(seconds), "utf16le").toString("base64")
    return parseWindows(await capture("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { signal, ms: (seconds + 45) * 1000 }))
  }
  const samples = [], start = process.hrtime.bigint(), now = () => Number(process.hrtime.bigint() - start) / 1e9
  while (true) {
    const t = now()
    samples.push(process.platform === "linux" ? readProc(t) : parsePs(await capture("ps", ["-axo", "pid=,rss=,time=,comm="], { signal, ms: 15000 }), t))
    if (t >= seconds) return samples
    await pause(STEP * 1000, signal)
  }
}

/** Shares are of the whole CPU (all cores = 100%). */
function summarize(samples, cores, filter = "") {
  if (samples.length < 2) throw new Error("Too few measurements; try a longer time")
  const want = String(filter || "").trim().toLowerCase().replace(/\.exe$/, "")
  const hit = (pid, name) => !want || pid === want || name.toLowerCase().includes(want)
  const all = new Map(), moments = []
  const row = (name) => { if (!all.has(name)) all.set(name, { name, used: 0, peak: 0, first: null, last: 0, count: 0 }); return all.get(name) }
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i], dt = b.t - a.t
    if (!(dt > 0)) continue
    const now = new Map()
    for (const [pid, p] of b.procs) {
      const old = a.procs.get(pid)
      // a number that went to a new program starts at 0
      const used = Math.max(0, p.cpu - (old && old.name === p.name && old.cpu <= p.cpu ? old.cpu : 0))
      now.set(p.name, (now.get(p.name) || 0) + used)
    }
    const sum = [...now.values()].reduce((n, x) => n + x, 0)
    const total = b.idle != null && a.idle != null ? 100 - (b.idle - a.idle) / dt / cores * 100 : sum / dt / cores * 100
    for (const [name, used] of now) { const r = row(name), pct = used / dt / cores * 100; r.used += used; r.peak = Math.max(r.peak, pct) }
    moments.push({ t: b.t, total: Math.max(0, Math.min(100, total)), top: [...now].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([name, used]) => [name, used / dt / cores * 100]).filter((x) => x[1] >= 1) })
  }
  const span = samples.at(-1).t - samples[0].t
  const memory = (s) => { const m = new Map(); for (const p of s.procs.values()) { const o = m.get(p.name) || { mem: 0, count: 0 }; o.mem += p.mem; o.count++; m.set(p.name, o) } return m }
  const first = memory(samples[0]), last = memory(samples.at(-1))
  for (const [name, m] of last) { const r = row(name); r.last = m.mem; r.count = m.count; r.first = first.get(name)?.mem ?? null }
  const wantedNames = new Set()
  for (const s of samples) for (const [pid, p] of s.procs) if (hit(pid, p.name)) wantedNames.add(p.name)
  const rows = [...all.values()].map((r) => ({ ...r, avg: r.used / span / cores * 100 })).filter((r) => wantedNames.has(r.name))
  return { span, cores, moments, rows, want }
}

const mb = (n) => `${Math.round(n / 1048576)} MB`
const pc = (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)}%`

function report({ span, cores, moments, rows, want }) {
  const totals = moments.map((m) => m.total), avg = totals.reduce((n, x) => n + x, 0) / totals.length, busy = moments.filter((m) => m.total >= 70)
  const line = (r) => `- ${r.name}${r.count > 1 ? ` (${r.count} processes)` : r.count ? "" : " (ended)"}: CPU ${pc(r.avg)} on average, ${pc(r.peak)} at most; memory ${mb(r.last)}${r.first != null && Math.abs(r.last - r.first) >= 5 * 1048576 ? ` (${r.last > r.first ? "+" : "-"}${mb(Math.abs(r.last - r.first))} during the watch)` : ""}`
  const out = [`Watched ${Math.round(span)} seconds, ${cores} logical cores. 100% = the whole CPU.`, `Whole computer: CPU ${pc(avg)} on average, ${pc(Math.max(...totals))} at most. Memory free: ${mb(os.freemem())} of ${mb(os.totalmem())}.`]
  if (want) out.push("", `## Programs matching "${want}"`, ...(rows.length ? [...rows].sort((a, b) => b.avg - a.avg).slice(0, 10).map(line) : ["None is running."]))
  else out.push("", "## Most CPU", ...[...rows].sort((a, b) => b.avg - a.avg).slice(0, 8).filter((r) => r.peak >= 0.5).map(line), "", "## Most memory", ...[...rows].sort((a, b) => b.last - a.last).slice(0, 5).map(line))
  out.push("", `## Busy moments (70% and more): ${busy.length} of ${moments.length}`)
  out.push(...[...busy].sort((a, b) => b.total - a.total).slice(0, 8).sort((a, b) => a.t - b.t).map((m) => `- after ${Math.round(m.t)} s: ${pc(m.total)}: ${m.top.map(([n, p]) => `${n} ${pc(p)}`).join(", ") || "short-lived programs"}`))
  if (!busy.length) out.push("None. The cause was not active now: repeat it while the problem is there, or watch longer.")
  return out.join("\n")
}

const usage_watch = {
  name: "usage_watch",
  description:
    "Watch how much CPU and memory all running programs use for some seconds. Names the programs that caused each busy moment, the biggest users of CPU and memory, and memory that grew. Use it when the computer is slow, the CPU jumps to 100%, or to measure your own program idle and under load (give `program`). It only reads. Use this instead of writing a script with tasklist, ps or Get-Process.",
  parameters: {
    type: "object",
    properties: {
      seconds: { type: "integer", description: "How long to watch: 4 to 90, default 20" },
      program: { type: "string", description: "Show only this program (part of its name, or a process id)" },
    },
  },
  perm: () => ({ tool: "bdcoder_help", subject: "usage watch" }), // reads names and numbers only
  paths: () => [],
  async run(a = {}, c = {}) {
    const seconds = Math.max(4, Math.min(90, Math.round(Number(a.seconds)) || 20))
    return report(summarize(await collect(seconds, c.signal), os.cpus().length || 1, a.program))
  },
}

module.exports = { diagnose_guide, usage_watch, TOPICS, _internal: { parseWindows, parsePs, summarize, report } }
