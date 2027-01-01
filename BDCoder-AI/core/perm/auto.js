"use strict"
/**
 * Auto access mode: a fast, rule-based risk check for one permission prompt.
 *
 * assess({ tool, subject, cwd, perm, segments }) -> { allow, reason }
 *   allow: true  -> low risk, the engine approves it without a prompt
 *   allow: false -> risky or unknown, the user is asked as in "Ask before changes"
 *
 * This runs only for prompts that the rules would ask about. Hard Locks, deny
 * rules and critical prompts are decided before it and never reach it. When a
 * call the rules do not name runs: Auto asks only for what can do real damage.
 */
const path = require("path")
const { isSecretFile } = require("../harness/guard")
const { hasDynamicShell } = require("./builtin")
const { riskyDelete } = require("./deletes")

const ask = (reason) => ({ allow: false, reason })
const ok = (reason) => ({ allow: true, reason })

/** Tools that only look or only talk to the user. */
const LOW_TOOLS = new Set([
  "read", "list", "grep", "glob", "todowrite", "question", "skill", "playbook",
  "bdcoder_help", "vibecoder_help", "plan_enter", "plan_exit", "new_session", "webfetch", "websearch", "lsp",
  "tool_search", "design_check",
])

function inside(dir, p) {
  if (!dir || !p) return false
  const rel = path.relative(path.resolve(dir), path.resolve(dir, String(p)))
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel))
}

/** A project file the agent may change on its own: inside the folder, not a secret, not git's own data. */
function safeProjectFile(cwd, file) {
  if (!inside(cwd, file)) return false
  const rel = path.relative(path.resolve(cwd), path.resolve(cwd, String(file))).replace(/\\/g, "/")
  if (/(^|\/)\.git(\/|$)/.test(rel)) return false
  if (isSecretFile(path.resolve(cwd, String(file)))) return false
  return true
}

/* ---------------------------------------------------------------- shell */
/*
 * Auto mode works like a careful colleague, not a gatekeeper: ordinary work
 * runs on its own (builds, tests, scripts, reading, downloading a page,
 * installing the project's own packages, moving files inside the project), and
 * only the commands that can do real damage or leave the computer ask first.
 * A command nobody listed is NOT a reason to ask.
 */

/** Things that are dangerous wherever they appear in a command. */
const DANGER_SHELL = [
  // git: publishing and throwing work away
  [/\bgit\s+push\b/i, "publishes to a git remote"],
  [/\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f[a-z]*|filter-branch|filter-repo|update-ref|reflog\s+expire|branch\s+-D|tag\s+-d|stash\s+(?:drop|clear)|remote\s+(?:add|remove|rm|set-url))\b/i, "rewrites git history or throws away work"],
  [/\bgit\s+(?:checkout|restore)\s+(?:(?!--staged)[^;|&]*\s)?(?:--\s|\.(?:\s|$)|--source\b)/i, "throws away uncommitted changes"],
  [/\bgit\b[^;|&]*\s(?:--force|--force-with-lease|-f)(?=\s|$)[^;|&]*\b(?:push)\b|\bgit\s+push\b[^;|&]*(?:--force|-f\b)/i, "force-pushes"],
  // publishing / posting
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:publish|unpublish|deprecate|owner|dist-tag\s+(?:add|rm))\b/i, "publishes a package"],
  [/\b(?:cargo\s+publish|twine\s+upload|gem\s+push|dotnet\s+nuget\s+push|poetry\s+publish|flit\s+publish|vsce\s+publish|ovsx\s+publish)\b/i, "publishes a package"],
  [/\b(?:gh|glab|hub)\s+(?:release\s+(?:create|delete|upload|edit)|pr\s+(?:create|merge|close|comment|review|edit)|issue\s+(?:create|close|comment|edit|delete)|repo\s+(?:create|delete|edit|rename|archive)|secret\s+set|workflow\s+run|gist\s+create)\b/i, "posts to a code host"],
  [/\b(?:gh|glab)\s+api\b[^;|&]*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--method\s+(?:POST|PUT|PATCH|DELETE)|\s-[fF]\s|--field|--raw-field|--input)/i, "changes something on a code host"],
  // software on the whole machine
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|remove|uninstall|rm|update|upgrade)\b[^;|&]*\s(?:-g|--global|--location[= ]global)(?=\s|$)/i, "installs software for the whole computer"],
  [/\b(?:choco|winget|scoop|apt|apt-get|brew|dnf|yum|pacman|snap|zypper|port|flatpak)\s+(?:install|uninstall|remove|upgrade|update|purge|reinstall|-S|-R|-U)\b/i, "installs or removes system software"],
  [/\b(?:pip3?|python3?\s+-m\s+pip)\s+(?:install|uninstall)\b[^;|&]*\s(?:--user|--break-system-packages|--target\s+[A-Za-z]:|--prefix)(?=\s|$)/i, "installs Python packages outside the project"],
  // download and run in one go, hidden commands
  [/\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^;&]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|fish|iex|Invoke-Expression|python3?|node|pwsh|powershell|cmd)\b/i, "downloads a script and runs it"],
  [/(?:^|[\s;|&(])(?:iex|Invoke-Expression)(?=\s|$|\()/i, "runs a hidden command"],
  [/\b(?:pwsh|powershell)(?:\.exe)?\b[^;|&]*\s-(?:e|ec|enc|encodedcommand)\s/i, "runs an encoded command"],
  // sending data out
  [/\bcurl\b[^;|&]*\s(?:-d|--data(?:-[a-z]+)?|-F|--form|-T|--upload-file|-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE))(?=[\s=]|$)/i, "sends data to a server"],
  [/\bwget\b[^;|&]*\s--(?:post-data|post-file|method=(?:POST|PUT|DELETE))/i, "sends data to a server"],
  [/\b(?:Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\b[^;|&]*\s-(?:Method\s+(?:Post|Put|Patch|Delete)|Body|InFile)\b/i, "sends data to a server"],
  [/(?:^|[\s;|&(])(?:ssh|scp|sftp|ftp|telnet|nc|ncat|socat)(?:\.exe)?(?=\s|$)/i, "connects to another computer"],
  [/\brsync\b[^;|&]*\s[\w.-]+@?[\w.-]+:/i, "copies to another computer"],
  // the operating system
  [/(?:^|[;|&(]\s*)(?:reg(?:\.exe)?\s+(?:add|delete|import|load|unload|restore|copy)|regedit|bcdedit(?:\.exe)?\s+\/(?:set|delete|deletevalue|create|copy|import|default|bootsequence|displayorder|timeout|toolsdisplayorder|sysstore|store)|diskpart|format(?:\.com)?\s+[A-Za-z]:|takeown|icacls|cacls|netsh|vssadmin|wmic\s+[^;|&]*\s(?:delete|call|set)|cipher\s+\/w|shutdown|logoff|sudo|runas|su\s|doas|mkfs[\w.]*|fdisk|parted|launchctl|systemctl|crontab\s+-[er]|chown|chgrp|mount|umount)\b/i, "changes system settings"],
  [/(?:^|[;|&(]\s*)(?:sc(?:\.exe)?\s+(?:create|delete|config|stop|start|failure)|schtasks(?:\.exe)?\s+\/(?:create|delete|change|run|end)|setx|net(?:\.exe)?\s+(?:user|localgroup)\b[^;|&]*\/(?:add|delete|del|active)|net(?:\.exe)?\s+(?:share|stop|start|use)|service\s+\S+\s+(?:stop|start|restart))\b/i, "changes system settings"],
  [/\bdd\b[^;|&]*\bof=/i, "writes a raw disk or device"],
  [/\bchmod\b[^;|&]*(?:-R\s+[0-7]*7[0-7]*7|777|\s\/(?:\s|$))/i, "opens up file permissions"],
  [/\b(?:Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|Set-ExecutionPolicy|Set-Service|New-Service|Remove-Service|Stop-Service|Start-Service|Restart-Service|Suspend-Service|Restart-Computer|Stop-Computer|Set-Acl|Add-MpPreference|Set-MpPreference|Remove-MpPreference|Register-ScheduledTask|Unregister-ScheduledTask|Set-ScheduledTask|New-LocalUser|Remove-LocalUser|Add-LocalGroupMember|Disable-NetFirewallRule|New-NetFirewallRule|Set-NetFirewallProfile|Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|Set-Partition|Enable-WindowsOptionalFeature|Disable-WindowsOptionalFeature|Uninstall-Package|Install-Package|Install-Module|Uninstall-Module)\b/i, "changes system settings"],
  [/\b(?:Set-Content|Add-Content|New-Item|Remove-Item|Clear-Content)\b[^;|&]*\s-Path\s+["']?(?:HK(?:LM|CU|CR|U|CC)|Registry|Env|Cert):/i, "changes the registry or system environment"],
  // cloud and deployment
  [/\b(?:docker|podman)\s+(?:push|login|rm|rmi|system\s+prune|volume\s+(?:rm|prune)|network\s+rm|image\s+(?:rm|prune)|container\s+(?:rm|prune))\b/i, "removes containers or publishes images"],
  [/\bkubectl\s+(?:apply|create|delete|replace|patch|edit|scale|rollout|drain|cordon|taint|set|annotate|label|exec)\b/i, "changes a cluster"],
  [/\bhelm\s+(?:install|upgrade|uninstall|delete|rollback)\b/i, "changes a cluster"],
  [/\b(?:terraform|tofu)\s+(?:apply|destroy|import|state\s+(?:rm|mv|push)|taint)\b|\bpulumi\s+(?:up|destroy|import|cancel)\b/i, "changes cloud infrastructure"],
  [/\b(?:aws|az|gcloud|gsutil|doctl|oci)\b[^;|&]*\s(?:delete|remove|rm|rb|create|deploy|put|update|set|attach|detach|terminate|stop|start|reboot|run-instances|cp\s+\S+\s+s3:|sync\s+\S+\s+s3:)(?=\s|$|-)/i, "changes cloud resources"],
  [/\b(?:firebase\s+deploy|vercel(?:\s+[^;|&]*)?\s(?:--prod|deploy|rm|remove|alias)|netlify\s+deploy|heroku\s+(?:create|destroy|apps:destroy|config:set|releases:rollback|run)|fly(?:ctl)?\s+(?:deploy|destroy|apps\s+destroy|secrets\s+set)|railway\s+(?:up|down|delete)|wrangler\s+(?:deploy|publish|delete))\b/i, "deploys or deletes an online service"],
  // credentials
  [/(?:^|[\\/\s"'=])(?:\.env(?:\.[\w.-]+)?|id_rsa|id_ed25519|id_ecdsa|[\w.-]+\.pem|[\w.-]+\.key|[\w.-]+\.pfx|[\w.-]+\.p12|credentials(?:\.json)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|secrets?\.(?:json|ya?ml|toml)|\.ssh[\\/]|\.aws[\\/]credentials|\.kaggle[\\/]kaggle\.json)(?=$|[\s"';|&\\/])/i, "touches a credentials file"],
]

/** Commands that delete. */
const DELETE_CMD = /(?:^|[\s;|&(])(?:rm|rmdir|rd|del|erase|ri|Remove-Item|unlink|shred|trash)(?:\.exe)?(?=\s|$)/i

/** Commands that copy (only the destination is written). */
const COPY_CMD = /(?:^|[\s(])(?:cp|copy|xcopy|robocopy|Copy-Item|cpi)(?:\.exe)?(?=\s|$)/i
/** Commands that write or move (every path they name may change). */
const WRITE_CMD = /(?:^|[\s(])(?:mv|move|Move-Item|mi|ren|rename|Rename-Item|rni|mkdir|md|New-Item|ni|Set-Content|sc|Add-Content|ac|Out-File|tee|Tee-Object|touch|ln|mklink|Expand-Archive|tar\s+-?[a-z]*x|unzip|7z\s+x)(?=\s|$)/i
const HOME_VAR = /^(?:~|\$HOME|\$env:USERPROFILE|%USERPROFILE%|\$env:APPDATA|%APPDATA%|\$env:LOCALAPPDATA|%LOCALAPPDATA%|\$env:ProgramData|%ProgramData%|\$env:windir|%windir%|\$env:SystemRoot|%SystemRoot%)(?=$|[\\/])/i
const NOT_A_FILE = /^(?:&\d|\$null|nul|NUL|\/dev\/null|\/dev\/stderr|\/dev\/stdout)$/i

/** Words of a command, keeping "quoted paths with spaces" whole. */
function words(s) {
  return (String(s).match(/"[^"]*"|'[^']*'|[^\s"']+/g) || []).map((t) => t.replace(/^["']|["']$/g, "")).filter(Boolean)
}

/** A path written as absolute (C:\..., /usr/..., \\server\..., ~/..., %USERPROFILE%\...). */
function absolutish(t) {
  // `/x/...` paths and the POSIX system roots; a short `/d` or `/enum` is a command switch, not a path
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/(?!dev\/(?:null|stderr|stdout)$)[^\s/]+\/|\/(?:etc|usr|bin|sbin|var|opt|private|System|Library|Applications|Users|home|root|boot|proc|sys|srv|mnt|Volumes|tmp)$)/.test(t) || HOME_VAR.test(t)
}

function expandHome(t) {
  const m = HOME_VAR.exec(t)
  if (!m) return t
  const os = require("os")
  const key = m[0].replace(/^[$%]|%$/g, "").replace(/^env:/i, "").toLowerCase()
  const base = key === "~" || key === "home" || key === "userprofile" ? os.homedir()
    : key === "appdata" ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : key === "localappdata" ? (process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"))
    : key === "programdata" ? (process.env.ProgramData || "C:\\ProgramData")
    : (process.env.SystemRoot || "C:\\Windows")
  return path.join(base, t.slice(m[0].length))
}

function outsideOne(t, cwd) {
  if (!absolutish(t)) return false
  const p = expandHome(t)
  // A Windows drive or UNC path is never inside a macOS / Linux project
  if (process.platform !== "win32" && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p)) return true
  return !inside(cwd, p)
}

/** Absolute paths named in a command that lie outside the project (reading them is fine; see writtenOutside). */
function outsidePaths(cmd, cwd) {
  return words(cmd).filter((t) => outsideOne(t, cwd))
}

/** The first place OUTSIDE the project that a command writes, moves, deletes or redirects to ("" if none). */
function writtenOutside(cmd, cwd) {
  for (const part of String(cmd).split(/;|&&|\|\||\|/)) {
    // redirects: `> file`, `>> file`, `2> file` (not 2>&1, > $null, > /dev/null)
    for (const m of part.matchAll(/(?:^|[^\w>-])[12*]?>>?\s*("[^"]*"|'[^']*'|[^\s;|&]+)/g)) {
      const t = m[1].replace(/^["']|["']$/g, "")
      if (!NOT_A_FILE.test(t) && outsideOne(t, cwd)) return t
    }
    const list = words(part).filter((t) => !/^-/.test(t))
    if (COPY_CMD.test(part)) {
      const dest = list[list.length - 1]
      if (dest && list.length > 2 && outsideOne(dest, cwd)) return dest
    }
    if (WRITE_CMD.test(part) || DELETE_CMD.test(part)) {
      const hit = list.slice(1).find((t) => outsideOne(t, cwd))
      if (hit) return hit
    }
  }
  return ""
}

/**
 * Programs that are never stopped by name without asking: Windows / macOS /
 * Linux's own parts (stopping them freezes or logs out the computer), security
 * software, and BDCoder itself. Every other app (browsers, editors, chat apps,
 * games, emulators) is closed without asking in Auto: the owner wants "close X"
 * to just happen, with one line in the chat saying what was closed.
 */
const PROTECTED_PROCESS = /^(?:explorer|svchost|csrss|lsass|lsaiso|winlogon|wininit|services|smss|dwm|system|idle|registry|fontdrvhost|sihost|ctfmon|spoolsv|conhost|audiodg|runtimebroker|msmpeng|mssense|nissrv|securityhealthservice|securityhealthsystray|smartscreen|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|lockapp|userinit|bdcoder ai|bdcoder|launchd|kernel_task|windowserver|finder|dock|loginwindow|systemd|init|gnome-shell|xorg|plasmashell)(?:\.exe)?$/i

/** Stopping programs by name: asks only for the system's own parts, security software, BDCoder itself, or "everything". */
function killsProtected(text) {
  const names = []
  for (const m of text.matchAll(/\btaskkill(?:\.exe)?\b[^;|&]*?\/IM\s+("[^"]*"|\S+)/gi)) names.push(m[1])
  // the admin-prompt form: Start-Process taskkill -Verb RunAs -ArgumentList '/F','/IM','name.exe'
  for (const m of text.matchAll(/['"]\/IM['"]\s*,\s*['"]([^'"]+)['"]/gi)) names.push(m[1])
  for (const m of text.matchAll(/\b(?:killall|pkill)\s+(?:-\S+\s+)*("[^"]*"|\S+)/gi)) names.push(m[1])
  for (const m of text.matchAll(/\bStop-Process\b[^;|&]*?-Name\s+("[^"]*"|[^\s;|&]+)/gi)) names.push(...m[1].replace(/["']/g, "").split(","))
  for (const raw of names) {
    const n = String(raw).replace(/["']/g, "").trim()
    if (!n || /[*?]/.test(n) || PROTECTED_PROCESS.test(n)) return n || "*"
  }
  // `Get-Process | Stop-Process` with no name filter stops everything it lists
  if (/\bGet-Process\s*\|\s*Stop-Process\b/i.test(text)) return "every program"
  return ""
}


/** The things a delete command points at (relative names included), without its flags. */
function deleteTargets(text) {
  const m = DELETE_CMD.exec(text)
  if (!m) return []
  const rest = text.slice(m.index + m[0].length).split(/[;|&]/)[0]
  return (rest.match(/"[^"]*"|'[^']*'|\S+/g) || [])
    .map((t) => t.replace(/^["']|["']$/g, ""))
    .filter((t) => t && !/^-/.test(t) && !/^\/[a-z]$/i.test(t) && !/^(?:-Recurse|-Force|-Path|-LiteralPath|-ErrorAction|SilentlyContinue|Stop|Continue)$/i.test(t))
}

/** A delete that could wipe the project, its git data, or something outside it. */
function wideDelete(text, cwd) {
  if (/--no-preserve-root\b/.test(text)) return "deletes everything"
  for (const t of deleteTargets(text)) {
    const clean = t.replace(/[\\/]+$/, "")
    if (/^(?:\.|\*|\.\/\*|\.\\\*|\*\.\*|~|\/|[A-Za-z]:|\.\.(?:[\\/].*)?)$/.test(clean) || /^(?:\$HOME|%USERPROFILE%|\$env:USERPROFILE)/i.test(clean)) return "deletes the whole project or more"
    const abs = path.resolve(cwd || ".", clean.startsWith("~") ? path.join(require("os").homedir(), clean.slice(2)) : clean)
    if (cwd && !inside(cwd, abs)) return `deletes outside the project (${t})`
    if (cwd && path.resolve(abs) === path.resolve(cwd)) return "deletes the whole project"
    if (/(^|[\\/])\.git([\\/]|$)/.test(clean)) return "deletes git history"
  }
  return ""
}

/** Risk of one shell command segment. */
function shellSegment(cmd, cwd) {
  const text = String(cmd || "").trim()
  if (!text) return ok("empty")
  for (const [re, why] of DANGER_SHELL) if (re.test(text)) return ask(why)
  if (DELETE_CMD.test(text)) {
    const why = wideDelete(text, cwd)
    if (why) return ask(why)
  }
  const killed = killsProtected(text)
  if (killed) return ask(`stops ${killed === "every program" ? killed : "a part of the system the computer needs (" + killed + ")"}`)
  const outside = writtenOutside(text, cwd)
  if (outside) return ask(`changes something outside the project (${outside})`)
  return ok("ordinary work inside the project")
}

/* ---------------------------------------------------------------- tools */
const LOOK_BROWSER = /^(?:snapshot|list|wait|screenshot|current)\b/i
/** A tool name or subject that only reads (MCP servers, connectors). */
const READ_NAME = /(?:^|[_.\-\s])(?:get|list|search|read|fetch|query|describe|view|find|show|status|info|lookup|count|check|inspect|browse|download|export|preview|history|stats?|whoami|me)(?:[_.\-\s]|$)/i
/** Connector / tool names that publish, send or spend. */
const ACT_NAME = /(?:^|[_.\-\s])(?:post|publish|send|create|delete|remove|update|edit|write|upload|merge|close|comment|reply|approve|pay|purchase|order|transfer|invite|share|schedule|deploy|archive|trash|ban|kick|follow|like|react)(?:[_.\-\s]|$)/i
const COSTS_MONEY = /^(?:video_generate|image_generate|audio_generate|music_generate|voice_generate|speech_generate)$/i

function assess({ tool, subject, cwd, perm = {}, segments, made } = {}) {
  const name = String(tool || "")
  const subj = subject == null ? "" : String(subject)
  if (perm && perm.critical === true) return ask("risky action that always needs a click")
  if (name === "bash") {
    // shellInput types into a running program (it may be answering "Delete all? y/n"): the user decides.
    if (perm && perm.neverPersist === true) return ask("types into a running program")
    const list = Array.isArray(segments) && segments.length ? segments : [subj]
    for (const seg of list) {
      // diagnostics runs the project's type checker on a project file
      const diag = /^diagnostics (.+)$/.exec(seg)
      if (diag) { if (!safeProjectFile(cwd, diag[1])) return ask("checks a file outside the project"); continue }
      if (/^stop sh_\w+$/.test(seg)) continue // shellStop: ends a shell this chat started itself
      const r = shellSegment(seg, cwd)
      if (!r.allow) return r
    }
    // the whole command: a variable set in one part names what the next part deletes
    const gone = riskyDelete(subj, cwd, { made })
    if (gone) return ask(gone)
    return ok("ordinary work inside the project")
  }
  if (perm && perm.forceAsk === true) return ask("this tool asked for a confirmation")
  if (name === "read") {
    if (/^shell:|^crew changes$/.test(subj)) return ok("reads output")
    if (subj && isSecretFile(subj)) return ask("reads a credentials file")
    return ok("reads a file")
  }
  if (name === "http_request") {
    const [method, host] = subj.split(" ")
    if (/^(GET|HEAD|OPTIONS)$/i.test(method || "GET")) return ok("reads a web address")
    if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(host || "") || /\.(localhost|test)(:\d+)?$/i.test(host || "")) return ok("talks to a server on this computer")
    return ask("sends data to a website")
  }
  if (LOW_TOOLS.has(name)) return ok("reads or asks only")
  if (name === "write" || name === "edit") {
    if (/^crew merge /.test(subj)) return ok("applies a helper's work to the project")
    if (safeProjectFile(cwd, subj)) return ok("changes a file inside the project")
    if (subj && isSecretFile(subj)) return ask("changes a credentials file")
    return ask("changes a file outside the project")
  }
  if (name === "external_directory") return ask("works in a folder outside the project")
  if (name === "memory") return ok("saves a note the user asked to keep")
  if (name === "subagent") return subj === "discard" ? ask("drops a helper's work") : ok("starts or reads a helper (its own actions are checked one by one)")
  if (name === "browser") {
    if (LOOK_BROWSER.test(subj)) return ok("reads a page")
    if (/^evaluate\b/i.test(subj)) return ask("runs a script inside a signed-in page")
    // opening pages, clicking, typing and scrolling are ordinary browsing; risky
    // clicks (pay, delete, send...) arrive as critical prompts and still ask
    return ok("browses a page")
  }
  // looking and ordinary clicks/typing; risky actions arrive as critical prompts
  if (name === "computer") return ok("uses the computer (risky actions still ask)")
  if (name === "audio_transcribe") return ok("turns speech into text with the user's provider")
  if (COSTS_MONEY.test(name)) return ask("costs money at the provider")
  // connectors (github, facebook...) and MCP tools: reading runs, acting asks
  const both = `${name} ${subj}`
  if (ACT_NAME.test(both)) return ask("posts, sends or changes something outside this computer")
  if (READ_NAME.test(both)) return ok("reads from a connected service")
  return ok("ordinary tool call")
}


module.exports = { assess, shellSegment, safeProjectFile, outsidePaths, writtenOutside }
