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
 * call cannot be placed by the rules the answer is always "ask".
 */
const path = require("path")
const { isSecretFile } = require("../harness/guard")
const { hasDynamicShell } = require("./builtin")

const ask = (reason) => ({ allow: false, reason })
const ok = (reason) => ({ allow: true, reason })

/** Tools that only look or only talk to the user. */
const LOW_TOOLS = new Set([
  "read", "list", "grep", "glob", "todowrite", "question", "skill", "playbook",
  "vibecoder_help", "plan_enter", "plan_exit", "new_session", "webfetch", "websearch", "lsp",
  "tool_search",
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
const DYNAMIC = /\$\(|`|\$\{|(?:^|[\s;|])iex(?:\s|$)|Invoke-Expression/i

/** Anything in a command that deletes, publishes, installs, downloads or changes the system. */
const RISKY_SHELL = [
  [/(?:^|[\s;|&(])(?:rm|rmdir|rd|del|erase|ri|Remove-Item|Clear-Content|shred|unlink)(?:\.exe)?(?=\s|$)/i, "deletes files"],
  [/\bgit\s+(?:push|reset\s+--hard|clean\b|filter-branch|filter-repo|rebase|branch\s+-D|checkout\s+--|restore\b|stash\s+(?:drop|clear)|tag\s+-d|remote\s+(?:add|remove|set-url)|update-ref|reflog\s+expire|gc\b)/i, "rewrites or publishes git history"],
  [/\bgit\b[^;|&]*\s(?:--force\b|-f\b|--force-with-lease\b)/i, "forces a git change"],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|uninstall|remove|rm|update|upgrade|publish|link|unpublish|exec|dlx|x)\b/i, "installs or publishes packages"],
  [/\b(?:pip3?|pipx|uv|poetry|conda|gem|cargo|go|choco|winget|scoop|apt|apt-get|brew|dnf|yum|pacman|snap|dotnet)\s+(?:install|add|remove|uninstall|update|upgrade|publish|get|tool\s+install)\b/i, "installs or removes software"],
  [/(?:^|[\s;|&(])(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm|Start-BitsTransfer|bitsadmin|certutil|ssh|scp|sftp|rsync|ftp|nc|ncat|telnet)(?:\.exe)?(?=\s|$)/i, "uses the network"],
  [/(?:^|[;|&(]\s*|\b(?:sudo|runas)\s+)(?:reg|regedit|sc|schtasks|setx|bcdedit|diskpart|format|takeown|icacls|cacls|attrib|netsh|net|wmic|vssadmin|cipher|shutdown|logoff|sudo|runas|su|chmod|chown|chgrp|mount|umount|mkfs|dd|launchctl|systemctl|service|crontab)(?:\.exe)?(?=\s|$)/i, "changes system settings"],
  [/\b(?:Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|Set-ExecutionPolicy|Set-Service|New-Service|Stop-Service|Start-Service|Restart-Service|Stop-Process|Restart-Computer|Stop-Computer|Set-Acl|Add-MpPreference|Set-MpPreference|Register-ScheduledTask|Unregister-ScheduledTask|New-LocalUser|Add-LocalGroupMember|Set-Content\s+-Path\s+(?:HK|Env:)|Start-Process)\b/i, "changes system settings"],
  [/(?:^|[\s;|&(])(?:kill|killall|pkill|taskkill)(?:\.exe)?(?=\s|$)/i, "stops processes"],
  [/(?:^|[\s;|&(])(?:mv|move|Move-Item|ren|rename|Rename-Item)(?:\.exe)?(?=\s|$)/i, "moves or renames files"],
  [/(?:^|[\s;|&(])(?:npx|bunx|pnpx)\s+(?!(?:--no-install\s+)?(?:tsc|eslint|prettier|jest|vitest|mocha|tsx|ts-node|playwright\s+test|biome|stylelint)\b)/i, "may download and run a package"],
  [/\b(?:gh|glab|hub)\s+(?:pr\s+(?:create|merge|close|comment)|issue\s+(?:create|close|comment)|release|repo\s+(?:create|delete|edit)|api)\b/i, "posts to a code host"],
  [/\b(?:docker|podman|kubectl|helm|terraform|pulumi|aws|az|gcloud|firebase|vercel|netlify|heroku|fly|railway|render)\b/i, "changes infrastructure or deploys"],
  [/(?:^|[\\/\s"'])(?:\.env(?:\.[\w.-]+)?|id_rsa|id_ed25519|[\w.-]+\.pem|[\w.-]+\.key|credentials(?:\.json)?|\.npmrc|\.pypirc|\.netrc|secrets?\.(?:json|ya?ml|toml))(?=$|[\s"';|&])/i, "touches a credentials file"],
]

/** Ordinary build, test, lint, read and local-git commands. */
const SAFE_SHELL = [
  /^git\s+(?:status|diff|log|show|branch(?:\s+(?:-a|-r|-v|-vv|--list|--show-current))*|rev-parse|ls-files|ls-tree|blame|shortlog|describe|remote(?:\s+-v)?|fetch|add|commit|stash(?:\s+(?:list|show|push|save))?|switch\s+-c|checkout\s+-b|config\s+--get|grep|cat-file|merge-base|tag(?:\s+(?:-l|--list))?)(?=\s|$)/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:test|t|run|start|ls|list|outdated|audit(?!\s+fix)|why|explain|view|-v|--version|pack\s+--dry-run)(?=\s|$)/i,
  /^(?:npm|pnpm|yarn)(?:\s+-s)?\s+[\w:-]+$/i,
  /^npx\s+(?:--no-install\s+)?(?:tsc|eslint|prettier|jest|vitest|mocha|tsx|ts-node|playwright\s+test|biome|stylelint)(?=\s|$)/i,
  /^(?:node|deno|bun|python3?|py|ruby|php|java|go\s+run)\s+(?![-]{1,2}(?:e|eval|c|p|print)\b)[^\s]+/i,
  /^(?:node|python3?|py|ruby|php|java|go|rustc|cargo|dotnet|deno|bun|tsc|gcc|g\+\+|clang|make|cmake)\s+(?:-v|--version|-V|version)$/i,
  /^(?:python3?|py)\s+-m\s+(?:pytest|unittest|mypy|ruff|black\s+--check|flake8|pylint|compileall|py_compile|pip\s+(?:list|show|freeze))(?=\s|$)/i,
  /^(?:pytest|mypy|ruff(?:\s+check)?|flake8|pylint|black\s+--check|tsc|eslint|prettier\s+(?:--check|-c)|jest|vitest|mocha|biome\s+(?:check|lint)|stylelint|shellcheck)(?=\s|$)/i,
  /^go\s+(?:build|test|vet|fmt|list|mod\s+(?:tidy|verify|graph))(?=\s|$)/i,
  /^cargo\s+(?:build|test|check|clippy|fmt|run|doc|tree|metadata)(?=\s|$)/i,
  /^dotnet\s+(?:build|test|run|format|restore|list)(?=\s|$)/i,
  /^(?:mvn|mvnw|\.\/mvnw|gradle|gradlew|\.\/gradlew|\.\\gradlew(?:\.bat)?)\s+(?:test|build|compile|package|verify|check|assemble|lint)(?=\s|$)/i,
  /^(?:make|cmake|ninja|msbuild)(?=\s|$)/i,
  /^(?:ls|dir|pwd|cd|Set-Location|Get-Location|cat|type|head|tail|wc|echo|Write-Output|Write-Host|Get-Content|Get-ChildItem|gci|Get-Item|Test-Path|Resolve-Path|Select-String|sls|findstr|find|where|where\.exe|which|Get-Command|tree|stat|file|du|Measure-Object|Sort-Object|Select-Object|Format-Table|Format-List|Get-Date|date|whoami|hostname|uname|Get-Process|ps|env|printenv|Get-ChildItem\s+Env:|diff|cmp|fc|Compare-Object|sort|uniq|cut|tr|grep|rg|ag|jq|less|more)(?=\s|$)/i,
  /^(?:mkdir|md|New-Item|touch|cp|copy|Copy-Item)(?=\s|$)/i,
]

/** Absolute paths (C:\..., /home/..., ~/...) named in a command that lie outside the project. */
function outsidePaths(cmd, cwd) {
  const found = []
  // POSIX system folders count even with nothing after them (`ls /etc`, `cp x /usr`).
  const re = /(?:^|[\s"'=(,])((?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?!dev\/null\b)[\w.-]+\/|\/(?:etc|usr|bin|sbin|var|opt|private|System|Library|Applications|Users|home|root|boot|proc|sys|srv|mnt|Volumes)(?=$|[\s"';|&<>)]))[^\s"';|&<>)]*)/g
  for (const m of String(cmd).matchAll(re)) {
    let p = m[1]
    if (p.startsWith("~")) p = path.join(require("os").homedir(), p.slice(2))
    // A Windows drive or UNC path is never inside a macOS / Linux project
    // (path.resolve would read it there as a relative name).
    if (process.platform !== "win32" && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p)) { found.push(p); continue }
    if (!inside(cwd, p)) found.push(p)
  }
  return found
}

/** Risk of one shell command segment. */
function shellSegment(cmd, cwd) {
  const text = String(cmd || "").trim()
  if (!text) return ok("empty")
  if (DYNAMIC.test(text) || hasDynamicShell(text)) return ask("runs a hidden or nested command")
  for (const [re, why] of RISKY_SHELL) if (re.test(text)) return ask(why)
  const outside = outsidePaths(text, cwd)
  if (outside.length) return ask(`touches a path outside the project (${outside[0]})`)
  // `a > file` inside the project is fine; a redirect somewhere else was caught above.
  const head = text.replace(/\s+[12*]?>>?\s*\S+/g, "").trim()
  if (SAFE_SHELL.some((re) => re.test(head))) return ok("ordinary build, test, read or local git command")
  return ask("not a known safe command")
}

/* ---------------------------------------------------------------- tools */
const LOW_BROWSER = /^(?:snapshot|list|wait|screenshot|navigate\s|scroll\s)/i
const LOW_COMPUTER = /^(?:screenshot|zoom|windows|wait|done|ui)\b/i

function assess({ tool, subject, cwd, perm = {}, segments } = {}) {
  const name = String(tool || "")
  const subj = subject == null ? "" : String(subject)
  if (perm && perm.critical === true) return ask("risky action that always needs a click")
  if (name === "bash") {
    // shellInput types into a running program: the user decides.
    if (perm && perm.neverPersist === true) return ask("types into a running program")
    const list = Array.isArray(segments) && segments.length ? segments : [subj]
    for (const seg of list) {
      // diagnostics runs the project's type checker on a project file
      const diag = /^diagnostics (.+)$/.exec(seg)
      if (diag) { if (!safeProjectFile(cwd, diag[1])) return ask("checks a file outside the project"); continue }
      const r = shellSegment(seg, cwd)
      if (!r.allow) return r
    }
    return ok("ordinary build, test, read or local git command")
  }
  if (perm && perm.forceAsk === true) return ask("this tool asked for a confirmation")
  if (name === "external_directory") return ask("outside the project folder")
  if (name === "read") {
    if (/^shell:|^crew changes$/.test(subj)) return ok("reads output")
    if (subj && isSecretFile(subj)) return ask("reads a credentials file")
    return ok("reads a file")
  }
  if (LOW_TOOLS.has(name)) return ok("reads or asks only")
  if (name === "write" || name === "edit") {
    if (/^crew merge /.test(subj)) return ok("applies a helper's work to the project")
    if (safeProjectFile(cwd, subj)) return ok("changes a file inside the project")
    if (subj && isSecretFile(subj)) return ask("changes a credentials file")
    return ask("changes a file outside the project")
  }
  if (name === "memory") return ok("saves a note the user asked to keep")
  if (name === "subagent") return subj === "discard" ? ask("drops a helper's work") : ok("starts or reads a helper (its own actions are checked one by one)")
  if (name === "browser") return LOW_BROWSER.test(subj) ? ok("reads or moves around a page") : ask("acts on a web page (click, type, script)")
  if (name === "computer") return LOW_COMPUTER.test(subj) ? ok("looks at the screen") : ask("acts on the computer")
  if (name === "audio_transcribe") return safeProjectFile(cwd, subj) ? ask("sends a file to a provider") : ask("sends a file outside the project to a provider")
  // github, facebook, media generation (costs money), connectors and anything unknown
  return ask("not placed by the rules")
}

module.exports = { assess, shellSegment, safeProjectFile, outsidePaths }
