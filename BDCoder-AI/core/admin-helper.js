"use strict"
/**
 * Admin helper (Windows): stop programs that run as administrator without a
 * Windows prompt every time.
 *
 * BDCoder runs as a normal user, and Windows does not let a normal program stop
 * a program that runs as administrator. The user can turn this helper on once
 * (one Windows UAC prompt, they click Yes): it registers a Task Scheduler task
 * for THIS user that runs with highest rights and can do exactly one thing,
 * stop programs, and refuses Windows' own processes and security software.
 *
 * Safety:
 *  - The helper's code lives inside the task (an encoded command), which only
 *    an administrator can change; nothing it runs can be swapped by a normal
 *    program. It only READS a small request file (names / process ids).
 *  - It never starts programs, never runs a command from the request, never
 *    touches files, the registry or settings. It answers in a result file.
 *  - Refused: processes under C:\Windows, the system/security list below,
 *    BDCoder itself and anything that is not a plain name.exe or a number.
 *  - Turning it off removes the task (one more Windows prompt).
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const crypto = require("node:crypto")
const { execFile, execFileSync } = require("node:child_process")

const TASK = "\\BDCoder\\StopProgram"
const NAME_OK = /^[A-Za-z0-9 _.()+-]{1,80}\.exe$/i
// never stopped by the helper (Windows itself, security, the shell, BDCoder)
const REFUSED = ["system", "idle", "registry", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso", "svchost", "fontdrvhost", "dwm", "sihost", "ctfmon", "explorer", "spoolsv", "msmpeng", "mssense", "nissrv", "securityhealthservice", "securityhealthsystray", "smartscreen", "taskmgr", "audiodg", "conhost", "runtimebroker", "searchhost", "startmenuexperiencehost", "shellexperiencehost", "textinputhost", "lockapp", "userinit", "bdcoder ai", "bdcoder"]

function dir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
  return path.join(base, "bdcoder", "admin-stop")
}

/** The PowerShell the task runs (elevated). Kept small and data-only. */
function helperScript() {
  return `$ErrorActionPreference='Stop'
$d = Join-Path $env:LOCALAPPDATA 'bdcoder\\admin-stop'
$req = Join-Path $d 'request.json'; $res = Join-Path $d 'result.json'
$refused = @(${REFUSED.map((n) => `'${n}'`).join(",")})
$out = @{ nonce = ''; stopped = @(); refused = @(); failed = @() }
try {
  if (-not (Test-Path -LiteralPath $req)) { exit 0 }
  $r = Get-Content -LiteralPath $req -Raw | ConvertFrom-Json
  Remove-Item -LiteralPath $req -Force
  $out.nonce = [string]$r.nonce
  $targets = @()
  foreach ($n in @($r.names)) {
    $n = [string]$n
    if ($n -notmatch '^[A-Za-z0-9 _.()+-]{1,80}\\.exe$') { $out.refused += $n; continue }
    $base = [IO.Path]::GetFileNameWithoutExtension($n)
    if ($refused -contains $base.ToLower()) { $out.refused += $n; continue }
    $found = @(Get-Process -Name $base -ErrorAction SilentlyContinue)
    if (-not $found.Count) { $out.failed += "$n (not running)"; continue }
    $targets += $found
  }
  foreach ($p in @($r.pids)) {
    $id = [int]$p
    $pr = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $pr) { $out.failed += "$id (not running)"; continue }
    if ($refused -contains $pr.ProcessName.ToLower()) { $out.refused += "$($pr.ProcessName).exe ($id)"; continue }
    $targets += $pr
  }
  foreach ($t in $targets) {
    $path = ''
    try { $path = [string]$t.Path } catch {}
    if ($path -and $path.ToLower().StartsWith(($env:SystemRoot + '\\').ToLower())) { $out.refused += "$($t.ProcessName).exe ($($t.Id))"; continue }
    try { Stop-Process -Id $t.Id -Force; $out.stopped += "$($t.ProcessName).exe ($($t.Id))" }
    catch { $out.failed += "$($t.ProcessName).exe ($($t.Id)): $($_.Exception.Message)" }
  }
} catch { $out.failed += "helper: $($_.Exception.Message)" }
$out | ConvertTo-Json -Compress | Set-Content -LiteralPath $res -Encoding UTF8`
}

function encoded(script) { return Buffer.from(script, "utf16le").toString("base64") }

function currentUser() {
  const domain = process.env.USERDOMAIN || os.hostname()
  return `${domain}\\${os.userInfo().username}`
}

/** Task Scheduler XML: this user, highest rights, on demand only, never on a schedule. */
function taskXml() {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>BDCoder admin helper: stops programs that run as administrator when you ask BDCoder to close them. It cannot do anything else. Remove it from BDCoder Settings.</Description></RegistrationInfo>
  <Principals><Principal id="Author"><UserId>${esc(currentUser())}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>Queue</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>false</StartWhenAvailable><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><Hidden>false</Hidden><ExecutionTimeLimit>PT1M</ExecutionTimeLimit><Priority>7</Priority></Settings>
  <Actions Context="Author"><Exec><Command>powershell.exe</Command><Arguments>-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${encoded(helperScript())}</Arguments></Exec></Actions>
</Task>
`
}

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: opts.timeout || 120000 }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout || ""), stderr: String(stderr || "") }))
  })
}

function supported(platform = process.platform) { return platform === "win32" }

/** { supported, installed } */
function status() {
  if (!supported()) return { supported: false, installed: false }
  try { execFileSync("schtasks", ["/Query", "/TN", TASK], { windowsHide: true, stdio: "ignore", timeout: 10000 }); return { supported: true, installed: true } }
  catch { return { supported: true, installed: false } }
}

/** Run an elevated schtasks through Windows' admin prompt (the user clicks Yes). */
async function elevatedSchtasks(args) {
  const list = args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(",")
  const ps = `try { $p = Start-Process schtasks -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${list}; exit $p.ExitCode } catch { Write-Output $_.Exception.Message; exit 1223 }`
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 180000 })
}

/** Turn the helper on: one Windows prompt. */
async function install() {
  if (!supported()) throw new Error("The admin helper is for Windows only.")
  fs.mkdirSync(dir(), { recursive: true })
  const xmlFile = path.join(os.tmpdir(), `bdcoder-admin-helper-${process.pid}.xml`)
  fs.writeFileSync(xmlFile, "\ufeff" + taskXml(), "utf16le")
  try {
    const r = await elevatedSchtasks(["/Create", "/TN", TASK, "/XML", xmlFile, "/F"])
    if (!status().installed) throw new Error(/1223|cancel/i.test(r.stdout + r.code) ? "Windows asked for permission and it was not given, so the helper was not turned on." : "The admin helper could not be turned on." + (r.stdout.trim() ? " " + r.stdout.trim() : ""))
    return status()
  } finally { try { fs.rmSync(xmlFile, { force: true }) } catch {} }
}

/** Turn the helper off: one Windows prompt. */
async function remove() {
  if (!supported()) return status()
  await elevatedSchtasks(["/Delete", "/TN", TASK, "/F"])
  if (status().installed) throw new Error("The admin helper is still on: Windows asked for permission and it was not given.")
  return status()
}

/** Which of these the helper would refuse right away (before asking it). */
function checkTargets({ names = [], pids = [] } = {}) {
  const ok = { names: [], pids: [] }
  const refused = []
  for (const raw of names) {
    let n = String(raw || "").trim()
    if (n && !/\.exe$/i.test(n)) n += ".exe"
    if (!NAME_OK.test(n) || REFUSED.includes(n.replace(/\.exe$/i, "").toLowerCase())) refused.push(n || String(raw))
    else ok.names.push(n)
  }
  for (const raw of pids) {
    const id = Number(raw)
    if (Number.isInteger(id) && id > 4 && id !== process.pid) ok.pids.push(id)
    else refused.push(String(raw))
  }
  return { ok, refused }
}

/** Ask the helper to stop these. Resolves { stopped, refused, failed }. */
async function stop(targets, { timeoutMs = 15000 } = {}) {
  if (!status().installed) throw new Error("The admin helper is off.")
  const { ok, refused } = checkTargets(targets)
  if (!ok.names.length && !ok.pids.length) return { stopped: [], refused, failed: [] }
  fs.mkdirSync(dir(), { recursive: true })
  const nonce = crypto.randomUUID()
  const resFile = path.join(dir(), "result.json")
  try { fs.rmSync(resFile, { force: true }) } catch {}
  fs.writeFileSync(path.join(dir(), "request.json"), JSON.stringify({ nonce, names: ok.names, pids: ok.pids }))
  const r = await run("schtasks", ["/Run", "/TN", TASK], { timeout: 15000 })
  if (r.code !== 0) throw new Error("The admin helper could not be started: " + (r.stderr || r.stdout).trim())
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    await new Promise((res) => setTimeout(res, 250))
    try {
      const out = JSON.parse(fs.readFileSync(resFile, "utf8").replace(/^\ufeff/, ""))
      if (out && out.nonce === nonce) {
        const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String)
        return { stopped: arr(out.stopped), refused: [...refused, ...arr(out.refused)], failed: arr(out.failed) }
      }
    } catch {}
  }
  throw new Error("The admin helper did not answer in time.")
}

module.exports = { TASK, REFUSED, status, install, remove, stop, checkTargets, helperScript, taskXml, supported }
