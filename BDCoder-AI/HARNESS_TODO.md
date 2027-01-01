# BDCoder Harness — Implementation Tracker

> এই ফাইলটাই আমাদের main progress memory. Limit শেষ হলে বা নতুন session শুরু হলে
> প্রথমে এই ফাইল পড়বে, তারপর প্রথম unchecked phase থেকে কাজ শুরু করবে।
> প্রতিটা phase শেষে "Progress Log" আপডেট করবে।

Last updated: 2026-11-22
App root: `BDCoder-AI`
Git root: `C:\Users\farhan\Downloads\VibeCoderAI-live-provider-browser-fixed`
Git HEAD at start: `41bf358`

---

## 1. Goal

আমাদের app-এর agent যেন একটা proper agentic harness-এর মতো কাজ করে:

- নিজে নিজে step-by-step কাজ করে, শুধু chat করে না।
- tool ব্যবহার করে পড়ে, খোঁজে, লেখে, চালায়, যাচাই করে।
- বিপজ্জনক কাজের আগে permission চায়; hard lock কেউ ভাঙতে না পারে।
- long conversation নিজে compress করে চালিয়ে যায়।
- ভুল হলে থেমে না গিয়ে error পড়ে নতুন পথ নেয়।
- বড় কাজ ছোট helper (Crew) দিয়ে ভাগ করে।
- প্রতিটা step保存/audit হয়, তাই crash হলেও কাজ হারায় না।
- file change undo করা যায়।
- সবকিছু আমাদের নিজের নামে; কারও নাম, code, prompt, text, asset কপি নয়।

**সবচেয়ে বড় নিয়ম:** কোনো existing feature ভাঙা যাবে না। যা যোগ করব, সেটা
additive হবে। ডিফল্টে পুরোনো behaviour বদলাবে না।

---

## 2. Baseline (এটা আবার check করতে হবে)

শেষ full test run: **2026-11-18 — সব pass**

```text
npm test
shell-output-regression.cjs    PASS (100,000 chars, ordered)
core-test.mjs                 131 passed
agents-test.mjs                11 passed
skills-test.mjs                 8 passed
harness-test.mjs               23 passed
cli-test.mjs                   16 passed
electron-backend-smoke.cjs     138 IPC handlers
compaction-ui-regression       PASS
subagent-ui-regression         PASS
harness-ui-regression          PASS
app-update-ui-regression        PASS
app-updater-test                8 passed
```

প্রতিটি commit-এর আগে working tree inspect করতে হবে। User-এর unrelated local
file commit করা যাবে না; বিশেষ করে ignored local notes কখনও release tag-এ নয়।

---

## 3. Hard rules

1. `npm test` green না হলে commit নয়।
2. এক phase = এক commit (user বললে)।
3. নতুন runtime dependency নয়।
4. Unrelated dirty file touch/commit নয়।
5. পুরোনো session, tool, permission, update system ভাঙা যাবে না।
6. আমাদের code/UI/docs-এ কারও নাম/reference থাকবে না; clean-room naming।
7. প্রতিটা নতুন module-এর unit test থাকবে।
8. প্রতিটা phase-এর পর এই ফাইল আপডেট হবে।

---

## 4. Our naming (clean-room)

| Concept | Our name | Location |
|---|---|---|
| Whole harness | **BDCoder** | `core/harness/` |
| Agent loop | **Pulse** | `core/agent/loop.js` |
| Context builder | **Loom** | `core/harness/loom.js` |
| Default persona | **Pilot** | `.vibe/personas/pilot.md` |
| Planning persona | **Architect** | `.vibe/personas/architect.md` |
| Read-only explorer | **Scout** | `.vibe/personas/scout.md` |
| Coding helper | **Maker** | `.vibe/personas/maker.md` |
| Review helper | **Inspector** | `.vibe/personas/inspector.md` |
| Web helper | **Researcher** | `.vibe/personas/researcher.md` |
| Subagent system | **Crew** | `core/subagents/index.js` |
| Skills | **Playbooks** | `.vibe/playbooks/<id>/PLAYBOOK.md` |
| Slash commands | **Recipes** | `.vibe/recipes/*.md` |
| Permission rules | **Guardrails** | `core/harness/guard.js` |
| Hard deny rules | **Locks** | `core/harness/locks.js` |
| Snapshots | **Rewind** | `core/store/snapshots.js` |
| Compaction | **Weave** | `core/agent/compaction.js` |
| Project instructions | **Brief** | `BDCODER.md` (old name `VIBE.md` still read) + `.vibe/briefs/` |
| MCP | **Connectors** | `core/harness/connectors/` |
| Plugins | **Extensions** | `core/harness/extensions.js` |
| Event/audit log | **Trail** | `core/harness/trail.js` |

Project layout:

```text
BDCODER.md
.vibe/
  config.json
  personas/
  playbooks/<id>/PLAYBOOK.md
  recipes/
  briefs/
  locks.jsonc
```

---

## 5. Phase checklist

### Phase 0 — Baseline + clean-room inventory
- [x] `npm test` baseline আবার confirm
- [x] compatibility naming inventory reviewed (legacy provider IDs/paths stay internal)
- [x] built-in persona rename map (Pilot/Architect/Scout/Maker/Inspector/Researcher)
- [x] built-in IDs kept stable, so existing sessions/config remain compatible
- [x] tests green

**Phase 0 result:** done. BDCoder's model-facing additions use only our names.
Legacy provider/config identifiers remain solely where removing them would break
an existing integration or stored project.

### Phase 1 — Trail + Locks (foundation, zero default behaviour change)
- [x] `core/harness/trail.js` — append-only JSONL event log, per session, bounded
- [x] `core/harness/locks.js` — load `~/.bdcoder/locks.jsonc` + project `.vibe/locks.jsonc`
- [x] Lock shape: `{ action, resource, effect: "block" }`; last match wins
- [x] Locks evaluated before normal rules; `block` cannot be overridden by "always allow"
- [x] `Engine._ask` integration: lock check first, then existing `decide(...)`
- [x] Trail events: existing `tool.start`, `tool.end`, `permission.*`, `compaction.*`, `done`, `error` etc.
- [x] Trail: explicit `run.start` / `step.start` / `step.end` events (completed in Phase 3)
- [x] `test/harness-test.mjs` — locks precedence, project override, trail write/read, old rules unchanged
- [x] add `node test/harness-test.mjs` to `npm test`
- [x] full tests green
- [x] update this file

**Phase 1 result:** done (6 new tests). Default behaviour unchanged: no lock file = old rules exactly.
Deferred to Phase 3: explicit run/step events for richer timeline.

**Phase 1 exact next step:** Phase 2 — `core/harness/loom.js` + `VIBE.md` brief hierarchy, additive to the existing prompt builder.

### Phase 2 — Loom (context)
- [x] layered brief: global `~/.bdcoder/BDCODER.md` → project `BDCODER.md` → nested briefs
- [x] stable section order for prompt cache
- [x] per-file + total character budget
- [x] `.vibe/briefs/*.md` per-folder notes
- [x] duplicate file protection
- [x] prompt integration (additive; no brief = unchanged prompt)
- [x] tests

**Phase 2 result:** done (2 new tests). `buildBrief()` is additive and cannot grant
permissions or override a lock.

### Phase 3 — Pulse (loop)
- [x] explicit `run.start` event
- [x] explicit `step.start` / `step.end` events (step number, finish, tools, tokens)
- [x] hard-lock denial reaches the model with a clear "blocked by a hard lock" message
- [x] integration test: lock blocks a real loop, model receives the denial, no command runs
- [x] parallel read-only actions (`read`, `list`, `grep`, `glob`), serial side-effect actions
- [x] permission checks stay sequential; results keep the model's call order
- [x] final-step summary (already exists; kept)
- [x] abort/crash recovery (already exists; kept)
- [x] tests for parallel scheduling (2 concurrent reads, order + stored history)

**Phase 3 result:** done (2 new loop tests). Only pure reads with more than one
call use the parallel path; every side-effect tool and every mixed batch stays
sequential, so permission and ordering semantics are unchanged.

### Phase 4 — Guardrails
- [x] unified rule shape + last-match semantics (already exists)
- [x] per-persona → session → global precedence documented/tested (`core/harness/guard.js`)
- [x] path jail + shell segment check (already exists; kept)
- [x] secret-file detection + free-text token redaction (Trail uses it)
- [x] audit every decision to Trail (`permission.decision` with tool, action, layer)
- [x] tests

**Phase 4 result:** done (3 new tests). Precedence is
`project → inherited → session → agent`, last match wins; agent rules still win
over an old "always allow". Trail strings now redact bearer tokens, key=value
secrets and known token prefixes, and every permission decision is audited.

### Phase 5 — Actions
- [x] uniform action contract: `{ output, isError, stats, artifacts }`, clipped output (string returns still work)
- [x] duration measured for every tool and attached to `tool.end`
- [x] `step` exposed to tools (used by Rewind)
- [x] formatters/diagnostics after edit (already exists; kept)
- [x] internal aliases (no model-facing foreign names; already exists)
- [x] tests

**Phase 5 result:** done (1 new test). Existing string-returning tools are
unchanged; richer tools can now return stats/artifacts and every tool result
reports a duration.

### Phase 6 — Crew
- [x] fresh-context child sessions (already exists; kept)
- [x] foreground/background (already exists; kept)
- [x] hard depth=1 + configurable per-parent parallel cap (`crewMaxParallel`, default 4)
- [x] permission inheritance (already exists; kept)
- [x] result contract (`ok`, `status`, `result`, `error`, `durationMs`) + foreground failure propagation
- [x] tests

**Phase 6 result:** done (1 new test). A parent can run four helpers by default
(configurable from 1–16); nested helpers remain impossible. Completed results now
carry stable success/error and duration metadata without changing old fields.

### Phase 7 — Playbooks + Recipes
- [x] `.vibe/playbooks/<id>/PLAYBOOK.md` discovery (global + layered project)
- [x] lazy catalogue/load + supporting files; legacy formats stay compatible
- [x] model-facing `playbook` action; legacy `skill` remains internal compatibility
- [x] `.vibe/recipes/*.md`, `$ARGUMENTS`/`$1…$9`, persona/model override
- [x] shell fences are reference-only and never executed by the recipe loader
- [x] recipe override survives run resume metadata
- [x] tests

**Phase 7 result:** done (+2 playbook tests, +2 recipe tests). Native Vibe paths
win precedence while old installations continue to load. Recipes expand only a
known slash command; unknown `/text` remains ordinary chat.

### Phase 8 — Rewind + Weave
- [x] per-step snapshots inside each turn (`ctx.step` → `snapshots.capture`)
- [x] per-turn + per-step undo/redo stack; new edits invalidate stale redo
- [x] bounded, secret-redacted diff preview
- [x] local/remote SDK routes for steps, preview, undo-step, redo and redo list
- [x] token accounting, keep-tail, iterative summary (already exists; kept)
- [x] overflow recovery (already exists; kept)
- [x] tests

**Phase 8 result:** done (+2 tests total). Existing turn undo remains compatible;
step rewind now keeps conversation/tool history aligned, redo restores both files
and dropped messages, and previews never expose recognized secret-file values.

### Phase 9 — Connectors + Extensions
- [x] local/remote connectors (existing transports kept; explicit Engine home fixed)
- [x] paged resource + template discovery, lazy resource reads and Connector read actions
- [x] OAuth Authorization Code + PKCE, in-memory tokens and `tokenEnv` bearer support
- [x] Connector OAuth/resource local + remote SDK routes
- [x] native `.vibe/extensions/*.js` + compatibility plugin folders
- [x] extension load/unload/event + before/after action hooks
- [x] tool catalogue frozen and audited per step (`step.start.tools`)
- [x] tests

**Phase 9 result:** done (+4 tests). OAuth verifiers/tokens are never written to
connector config; SDK clients drive start/complete/clear. Binary resources expose
metadata only, while text resources are loaded lazily. Extension hook failures
are isolated from the run.

### Phase 10 — UI + hardening
- [x] unified live timeline (Pulse step badge + existing tools/permissions/Crew rows)
- [x] permission card with action scope + hard-Lock notice
- [x] Crew panel (existing panel kept and regression-tested)
- [x] context meter + cost (existing meter kept)
- [x] Rewind UI: preview summary, step undo, turn undo and redo
- [x] action duration survives live events and history reload
- [x] Electron/preload wiring + UI regression
- [x] security checklist
- [x] docs

**Phase 10 result:** done. See `docs/VIBECORE.md` and
`docs/VIBECORE_SECURITY.md`. The Electron backend now exposes Trail and complete
Rewind APIs; 138 IPC handlers pass preload coverage.

### Phase 11 — Live Shell + Project Diagnostics
- [x] stream bounded shell output to the UI in real time
- [x] safe stdin / newline / EOF controls for running shell jobs
- [x] agent-facing shell input action with normal Guardrails
- [x] optional project-local TypeScript semantic diagnostics
- [x] explicit diagnostics action with graceful syntax-only fallback
- [x] Electron/UI/core regression tests

**Constraint:** no new runtime dependency. This phase adds a safe pipe-based
interactive layer, not a terminal emulator. Full PTY semantics remain optional
until an audited native PTY dependency is explicitly approved.

**Phase 11 result:** done (+3 core tests; full suite green). Shell output is
coalesced and bounded, stdin is size/session/writable-checked, and both UI and
agent can send Enter or EOF. TypeScript semantic diagnostics run in an isolated
bounded worker only when that project already provides TypeScript and after the
normal Guardrail decision; VibeCoder installs no package.

### Phase 12 — Usage Details + Durable Background Results
- [x] provider usage normalization for reasoning/cache read/cache write
- [x] prevent OpenAI nested-detail and Anthropic cache double-counting
- [x] preserve complete usage through live events and session reload
- [x] persist background command intent, command, status, exit and output
- [x] deliver completion outside expired run queues and auto-resume safely
- [x] detect `Press any key` / Enter / Y-N / credential prompts before completion
- [x] never auto-enter secrets; route ordinary answers through `shellInput`
- [x] preserve the existing desktop visual design (redesign canceled)
- [x] core/Electron/UI regression tests

**Phase 12 result:** done (+2 core tests; full suite green). The five existing
context rows now receive normalized provider values without changing the UI.
Background jobs retain why they ran and cannot silently finish in an expired
queue; interactive prompts reach the agent while the process is still alive.

### Phase 13 — Agent-Readable Terminal Stream
- [x] `shellList` shows every running/recent shell with state and exact command
- [x] `shellOutput` reads live output/status, with incremental `sinceBytes`
- [x] every real user prompt carries a bounded live snapshot of running shells
- [x] long background jobs report bounded progress at safe model boundaries
- [x] blocking foreground commands waiting for input move to the background
- [x] returned tool result includes the terminal tail that caused the wait
- [x] agent is instructed to read the stream itself, never ask for copy/paste
- [x] secrets still require the user; no auto-answer of passwords/codes
- [x] core/UI regression tests
- [x] optional `skin.css` loaded after `theme.css` (visual only)
- [x] remove the last inline style attribute so CSP `style-src 'self'` passes
- [x] regression test forbids future inline styles in renderer HTML

**Phase 13 result:** done (+2 core tests; full suite green). The terminal stream
is now part of the model context: no user copy/paste is required to explain a
stuck or long-running process. The optional skin is a separate stylesheet, so
the renderer stays compliant with `style-src 'self'`.

---

## 6. Priority

```text
P0: Phase 0, 1, 2, 3, 4, 8
P1: Phase 5, 6, 7, 9
P2: Phase 10
```

Thin vertical slice first:
`Persona → Loom → Pulse → 4 core actions → Guardrails/Locks → Trail → UI`

---

## 7. Progress log

| Date | Phase | Result | Tests |
|---|---|---|---|
| 2026-11-04 | Baseline | সব pass | 110 + 11 + 6 + 7 |
| 2026-11-04 | Tracker created | `HARNESS_TODO.md` | — |
| 2026-11-04 | Phase 1 (part) | `locks.js` + `trail.js` + engine wiring | +6 harness tests, full suite green |
| 2026-11-04 | Phase 2 | `loom.js` + `VIBE.md` hierarchy + prompt integration | +2 tests, full suite green |
| 2026-11-04 | Phase 3 (part) | `run.start` / `step.start` / `step.end` + lock denial message | +1 test, full suite green |
| 2026-11-04 | Phase 3 | parallel read-only batch + ordering test | +1 test, full suite green |
| 2026-11-04 | Phase 4 | `guard.js` precedence + secret redaction + Trail decision audit | +3 tests, full suite green |
| 2026-11-04 | Phase 5 | `actions.js` uniform result contract + tool duration | +1 test, full suite green |
| 2026-11-04 | Phase 8 (part) | per-step snapshots + `listSteps` / `undoStep` | +1 test, full suite green |
| 2026-11-04 | Phase 6 | Crew depth + parallel cap + result metadata | +1 test, full suite green |
| 2026-11-04 | Phase 7 | native Playbooks + layered Recipes + run overrides | +4 tests, full suite green |
| 2026-11-04 | Phase 8 | step-aligned undo/redo stack + redacted diff preview + SDK routes | +1 test, full suite green |
| 2026-11-04 | Phase 9 | Connector resources/OAuth + Extension lifecycle + per-step tool snapshot | +4 tests, full suite green |
| 2026-11-04 | Phase 10 | Pulse/Lock UI + scoped permissions + Rewind menu + docs | +1 UI regression, full suite green |
| 2026-11-05 | Release | `v0.2.0` published to GitHub Releases | CI green; installer + `latest.yml` + blockmap uploaded; auto-update verified |
| 2026-11-05 | Release | `v0.3.0` App Updates manual check/download/install + release-page fallback | CI green; installer + `latest.yml` + blockmap uploaded; manual flow verified |
| 2026-11-05 | Release | `v0.3.1` corrected manual update to stay entirely in-app | CI green; installer + `latest.yml` + blockmap uploaded |
| 2026-11-05 | Phase 11 | bounded live shell + safe stdin + project TypeScript diagnostics | +3 core tests; 125 IPC handlers; full suite green |
| 2026-11-05 | Release | `v0.3.2` live shell + project diagnostics | CI green; installer + `latest.yml` + blockmap uploaded |
| 2026-11-05 | Phase 12 | detailed context usage + durable background completion/input prompts | +2 core tests; full suite green |
| 2026-11-05 | Release | `v0.3.3` usage details + durable/intelligent background shell results | CI green; installer + `latest.yml` + blockmap uploaded |
| 2026-11-06 | Phase 13 | agent-readable live terminal stream + blocking-prompt takeover | +2 core tests; full suite green |
| 2026-11-06 | Release | `v0.3.4` terminal output reaches the agent without copy/paste | CI green; installer + `latest.yml` + blockmap uploaded |
| 2026-11-06 | Hotfix | optional Graphite skin + CSP-safe update bar | no inline styles; full suite green |
| 2026-11-06 | Release | `v0.3.5` skin + CSP fix | CI green; installer + `latest.yml` + blockmap uploaded |
| 2026-11-07 | Hardening + UI | lossless UTF-8/large shell stream + real exit codes; English-only UI; Obsidian as an additive theme; sidebar collapse; semantic warnings; font slider persistence | 120 core; 11 agents; 8 skills; 23 harness; 125 IPC; full suite green |
| 2026-11-07 | Release | `v0.3.6` reliable shell output + Obsidian/UI hardening | CI green; installer (115,673,926 bytes) + `latest.yml` + blockmap uploaded; latest updater metadata verified |
| 2026-11-15 | UI + CLI | Obsidian UI font slider scales every size (`--fs-scale`); sidebar history scroll containment kept; terminal `bdcoder` gets full event renderer, question forms, subagent/shell rows, `@file`, `--json` and `skills/agents/mcp/plugins/tools/doctor/usage` commands | +12 CLI tests; 23 harness tests; full `npm test` green |
| 2026-11-15 | Full terminal workbench | same-store controls, Crew/shell lifecycle, shared-client form replies, private history, themes/pickers/multiline, safe installs, Rewind, per-session model keys, standalone CLI archive; provider heading de-duplicated without changing the desktop composer | final 19 suites green: 120 core, 11 agents, 8 skills, 23 harness, 14 controls, 14 CLI commands + 23 runtime tests, 129 IPC; real Electron fonts/provider/sidebar checks passed; review archive built; owner acceptance pending |
| 2026-11-18 | Desktop providers + Fallback model | cross-provider ordered fallback chain with sticky cursor/wrap, per-model context and compaction, Popular providers stay green in place, AgentRouter Responses + client compatibility, clear content-filter errors, faster provider switching | +5 core tests; 125 core; full suite green |
| 2026-11-18 | Release | `v0.3.12` Fallback model + provider upgrades | workflow run `44148751825` succeeded; installer `115730294` bytes, blockmap, `latest.yml`, CLI `0.3.12`; installer SHA-512 matched |
| 2026-11-18 | Repo + website | professional README, screenshots, issue/security/support templates, GitHub description/topics/homepage, website Fallback section + SEO/robots/sitemap | website `721f4ed`; website tests 18/18 |
| 2026-11-18 | Security hardening | project plugins/extensions/MCP trust gate with per-workspace approval; shell newline/`&`/dynamic-syntax permission checks; grep secret-file guard; frameless window IPC/navigation/webview hardening; provider-key origin separation; IPC sender checks; updater no longer installs silently on quit | core 128; control 14; Electron smoke 136 IPC; full suite green |
| 2026-11-18 | Secret-at-rest + trust UI | owner-only session/snapshot/trail/shell/audit files; secret files skipped in snapshots; 50 MB shell log cap; attachment allowlist cleared on session switch; origin-scoped browser approvals with one-shot unknown origins; HTTPS-only remote MCP; Settings trusted-workspace list with Revoke; inert settings marked coming soon | core 131; Electron smoke 138 IPC; full suite green |
| 2026-11-18 | Build toolchain | `electron-builder` 25.1.8 → 26.18.0 (dev/build only; runtime dependencies unchanged); audit has no critical issues; `win dir` and NSIS installer builds verified locally | package/lock updated; nsis `VibeCoderAI-v2-0.3.12.exe` built; signing still skipped (no certificate) |
| 2026-11-18 | CLI parity | `bdcoder fallback` (show/add/remove/use/set/clear) and `-m group:fallback`; `bdcoder trust list` and `bdcoder trust revoke`; help/chat help and README updated | cli-test 16 (2 new); all 131 core green |
| 2026-11-18 | Sign in with VibeCoder | sidebar account button opens the website `/connect` page (device code, Allow); encrypted app token; free VibeCoder models kept as the "VibeCoder AI" provider (real model names, FREE and image badges, searchable), refreshed at start and every 30 min; Logout revokes the token on the website; existing `authStatus`/`authConnect`/`authDisconnect` IPC made real (no new IPC names). Sign-in/account on the website (Render); chat and model list via the gateway host (Railway, `electron/vibecoder-account.cjs` `DEFAULT_GATEWAY_URL`), because Render's edge firewall blocks some coding-agent request bodies | new `test/vibecoder-account-test.cjs` 8/8; Electron smoke 138 IPC; full suite green; live chat verified through the gateway |

---

## 8. Resume instructions (limit শেষ হলে)

1. এই ফাইল পড়ো।
2. `npm test` চালাও — baseline green কিনা দেখো।
3. সব numbered phase complete হলে নিচের hardening backlog থেকে প্রথম item নাও।
4. ওই phase-এর ছোট ছোট sub-task শেষ করো।
5. Test green হলে phase tick + Progress Log update।
6. User-কে Bengali-তে সংক্ষেপে জানাও: কী হয়েছে, test result, পরের ধাপ।
7. কোনো unrelated dirty file commit করো না।

---

## 9. Follow-up hardening backlog

- [ ] Manual packaged-Electron click-through on Windows (Rewind menu, OAuth callback, extension reload).
- [ ] Persist Connector refresh tokens only after an OS-backed encrypted store is available; keep in-memory until then.
- [ ] Add richer per-file diff expansion to the Rewind menu (the bounded backend preview already exists).
- [ ] Retire legacy provider/config labels only in a dedicated migration that preserves stored IDs and paths.

---

## 10. What NOT to do

- একবারে পুরো harness rewrite নয়।
- existing `runLoop`, `tools`, `skills`, `subagents`, `snapshots` delete/rename নয় —
  আগে wrapper/adapter, পরে ধীরে ধীরে move।
- নতুন dependency নয়।
- foreign code/prompt/text/asset কপি নয়।
- test না চালিয়ে "done" বলা নয়।

## 11. Approved timeline and pending attachment release — 2026-11-12

- Unified activity summary with chronological mixed tool/thinking rows; saved per-category grouping/collapse preferences. No category-by-category summary headers.
- Pending composer messages carry image/file snapshots through the trusted backend and safe model boundary; attachment-only messages are supported.
- Jump-to-latest control lives in the gutter to the right of the composer.
- The no-compiler diagnostics fixture is isolated from ancestor TypeScript installs; production compiler resolution is unchanged.
- Owner reviewed the running app and explicitly approved desktop/website push and release. Next patch is 0.3.9; public desktop update feed and private website source remain separate.
- Full desktop tests and isolated Electron timeline checks passed before approval. Release verification is repeated after the version bump; release success still requires verifying the workflow and published installer/update assets.
- See the latest separate verified changes backup for final verification results. The original recovery snapshot is not overwritten.
- Release completed: desktop `5d5a5c0`, tag `v0.3.9`, Actions run `43275999969` succeeded; installer, blockmap and latest.yml verified, including the downloaded installer's SHA-512.
- Private website `58e62f6` deployed successfully on Render (`dep-dbr0130ae00c739op0hg`); 17 tests and live browser smoke passed. Website uses the current 0.3.9 fallback when upstream metadata is unavailable. Real Google sign-in still requires an owner check; no credentials were used by automation.
- Owner asked for the next patch in the main desktop project only, including the existing local prompt-style change. Version is 0.3.10. Local ZIP files stay uncommitted and are excluded from the installer. No files are written to `D:\All Product`.
- Release completed in the main project: commit `bb044c9`, tag `v0.3.10`, Actions run `43600427906` succeeded. Installer, blockmap and `latest.yml` were verified, including the downloaded installer's SHA-512.

## 12. Terminal CLI and small UI fixes — 2026-11-15

- Main task: standalone full-feature terminal access to the same BDCoder engine.
  Durable parity/architecture/runbook: `docs/CLI.md`. Resume that file for this
  task rather than guessing from the older harness backlog.
- Obsidian font slider now scales all skin text; earlier history/footer fix stays.
- Owner explicitly said to keep the current composer/model list: remove only
  duplicated provider name/ID headings, not model IDs or selection behaviour.
- No new runtime dependency. Core/SDK changes are additive; original commands,
  API routes, tool IDs, permission/Locks, updater and renderer bindings remain.
- CLI themes/prefs live in `cli.json`, not desktop UI state. `bdcoder attach` uses
  the real host/browser and encrypted private local connection records.
- The public tag-only release workflow adds an independent Node CLI `.tgz`;
  desktop installer, blockmap, latest.yml and manual in-app updates remain.
- The first full regression caught a lightweight Engine host compatibility
  issue; `targetProfile()` fallback fixed it and the full suite subsequently passed.
  Real Electron QA used isolated mock data, not owner credentials.
- Owner review is still required. **No commit/push/tag/version bump was performed.**
  Version stays 0.3.10; next approved release is exactly 0.3.11.
- Final `npm test`: all 19 suites green (14 CLI command + 23 runtime + 14 control
  tests, archive/provider checks and every existing core/Electron/UI/updater suite).
- Source app left open for review (`sh_1e02095d1001quffzx0t3iTHz0`); separate CLI
  attached in Desktop (PowerShell 9848 / Node 6368). Real host doctor succeeded;
  no paid prompt or credential disclosure. Review archive/evidence locations and
  checksum are in `docs/CLI.md`.
- Owner rejected the initial console look (blue PowerShell/log-like layout) and
  approved a CLI-only full-screen visual pass. Active plan is `docs/CLI_TUI.md`.
  Preserve all the verified feature/API paths and the desktop design. Keep the
  old review terminal/messages; show the new UI in a separate window.
- 2026-11-16 full-screen pass: dark cell canvas, fixed composer, contextual
  panel, centered pickers/forms, mouse scroll, saved Full Access, and Windows
  paste (Ctrl+V clipboard fallback, right-click, bracketed paste one draft).
  `/provider` and `bdcoder provider` manage providers end-to-end without desktop.
  Final `npm test`: 21 suites green (15 screen + 5 provider cases added).
  Live review window: PowerShell 7268 / Node 5832.
- 2026-11-16 owner approved push/release and the website update. Version is
  exactly **0.3.11** (from 0.3.10); tag `v0.3.11`. `npm test` green after the
  bump (21 suites). The website gained a CLI page (`/cli`), a public
  `/download-cli` route backed by the tagged `VibeCoder-CLI-0.3.11.tgz` asset,
  new-feature copy, and a GitHub issue/ complaint path for users. Website source
  stays in the separate private `VibeCoder-AI-Website` repo; the local
  `website/` folder is not committed here.
- Release verified: commit `199dd2f`, tag `v0.3.11`, Actions run
  `43834310078` succeeded. Published assets: installer `115721226` bytes,
  blockmap, `latest.yml` and `VibeCoder-CLI-0.3.11.tgz` (`209472` bytes);
  both download URLs return HTTP 200.
- Website verified live at `https://vibecoderai.onrender.com`: `/cli` serves
  the CLI page, `/download-cli` redirects to the tagged `.tgz`, and the
  footer/FAQ/CLI support section links users to GitHub Issues for problems and
  complaints. Website commit `703f2bb` pushed to `main`.

## 13. Releases 0.3.19 and 0.3.20 — 2026-11-22

- **0.3.19** (commit `17bd868`, tag `v0.3.19`, run `44913166157`): all four assets
  uploaded by the workflow. See VIBE.md "Release history notes" for 0.3.15 (tag
  without a release), the hand-uploaded 0.3.17/0.3.18 assets and the removed
  duplicate releases.
- **0.3.20** (commit `5119d2e`, tag `v0.3.20`, run `44936878289`, owner approved):
  - chat: one wheel step up stops following until the user scrolls back to the
    very bottom or presses the jump arrow; the steady chat never puts back a
    scroll the user made; its spare space closes by itself (no blank screen after
    a folding Thinking box or a finished run) and only while nothing is arriving,
    so the chat no longer goes down and up while text streams
    (`renderer/app.js`, `renderer/chat-steady.js`);
  - Facebook: `facebook_edit_post`, `facebook_delete` (never the Page or the
    account), `facebook_hide_comment`, `facebook_upload_photo`,
    `facebook_update_page`, Messenger replies up to 7 days with the Human Agent
    tag; every public change or deletion asks first.
- Meta Login configuration (checked 2026-11-22): `pages_messaging`,
  `pages_manage_engagement` and `pages_manage_metadata` are already in the
  configuration. `human_agent` cannot be added there: it needs Meta App Review.
  Until then Messenger replies work only within 24 hours of the person's last
  message.

### 0.3.20 release checklist (done)
- [x] Owner approved the release.
- [x] `package.json` and both root entries of `package-lock.json` 0.3.19 → **0.3.20**.
- [x] `npm test` green from `BDCoder-AI`.
- [x] Only the intended files committed; `master` pushed.
- [x] Tag `v0.3.20` pushed.
- [x] Release run `44936878289` succeeded.
- [x] One release with `.exe` (122122916 bytes), `.exe.blockmap` (129390),
      `latest.yml` and `VibeCoder-CLI-0.3.20.tgz` (307420), all by
      `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.20`.
- [x] VIBE.md "Current release" and this section updated.
- [x] Website "What's new" updated (website commit `4413ec5`).

## 14. Releases 0.3.21 (not published) and 0.3.22 — 2026-11-22

- **0.3.21** (commit `bdac845`, tag `v0.3.21`, run `45032801303` failed in the test
  step): no GitHub Release. Cause: `test/tool-audit-fixes-test.cjs` and
  `test/shell-review-fixes-test.cjs` read `core/tools/index.js` and matched `
}
`;
  the Windows runner checks files out with CRLF. Fixed by normalising `
`; the
  whole suite was then run once on a CRLF copy of the tree before tagging again.
- **0.3.22** (commit `a52b0c8`, tag `v0.3.22`, run `45033548888`, owner approved):
  - close button hides the app in the Windows tray; tray menu Open / Quit
    (`electron/main.cjs`, `test/tray-close-test.cjs`);
  - shell: `exit code N` label, python -c / node -e quoting hint, shellOutput shows
    a redirected log's tail (UTF-16 aware), no deleting `./.vibe-scratch` while a
    running shell uses it (`test/shell-review-fixes-test.cjs`);
  - Computer Use: shifted element numbers reported, Enter in chat/mail apps asks,
    cursor drift without input does not pause, idle-off and `computer_done`;
  - browser: per-tab permission host (unknown site always asks, never saved),
    actions report URL/title/generation, evaluate/snapshot clipped
    (`test/browser-tools-test.cjs`; `test/core-test.mjs` updated for the new rule);
  - Facebook/GitHub: tokens redacted, 30 s / 10 min timeouts, `github_api` asks before
    merge/ref/content writes (query strings no longer bypass), ad money in real
    units, new insights metrics, `github_files` line ranges and binary detection;
  - apply_patch reads `patch`/`input`, webfetch head/`<link>` cleanup, Bangla help
    topics, `memory` asks unless the user asked to remember, clearer hints
    (`test/tool-audit-fixes-test.cjs`);
  - Running panel: shell commands only, collapsible terminal cards; Shell chip.

### 0.3.22 release checklist (done)
- [x] Owner approved the release.
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.22**.
- [x] `npm test` green from `BDCoder-AI` (and on a CRLF copy).
- [x] Only the intended files committed; `master` pushed.
- [x] Tag `v0.3.22` pushed.
- [x] Release run `45033548888` succeeded.
- [x] One release with `.exe` (122135396 bytes), `.exe.blockmap` (129544),
      `latest.yml` (348) and `VibeCoder-CLI-0.3.22.tgz` (318431), all by
      `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.22`.
- [x] VIBE.md "Current release" and this section updated.
- [x] Website "What's new" updated (website commits `cf3d5fd`, `ac47512`); `/api/release` shows 0.3.22.
- [x] README (root and engine) updated.

## 15. Release 0.3.23 — 2026-11-23

- **0.3.23** (commit `a89caf9`, tag `v0.3.23`, run `45154487271`, owner approved):
  - security audit fixes: `core/perm/builtin.js` (anchored built-in bash rules,
    scratch-clean), `core/agent/loop.js` (`checkPermissions`: flags per segment,
    one prompt per compound command via engine `precheck`/`persistAs`, block-aware
    `splitCommand`), `core/agents` + `core/plugins` + `core/harness/trust.js`
    (repo files confined until trusted), `core/computer` + `core/tools/computer.js`
    (Win+R/console/launch/unnamed-click checks), `core/tools/browser.js` (risky
    clicks, secret fields), `core/store/secrets.js` (stdin), `core/harness/guard.js`
    (redaction), `core/llm/*` (no key on redirect/origin change, http only for
    LAN), `electron/vibecoder-account.cjs` (gateway allow-list),
    `renderer/markdown.js` + `electron/main.cjs` (no //host or file: URLs);
  - Electron 45.4.1, electronFuses (runAsNode kept: diagnostics uses
    ELECTRON_RUN_AS_NODE; cookie encryption NOT enabled: one-way), dev scripts
    excluded from the installer; release.yml least privilege, persist-credentials
    false, actions pinned to SHAs;
  - `renderer/chat-steady.js`: peakTotal is the real height (a big fold no longer
    leaves the chat stuck at the top);
  - `test/renderer-app-source.cjs`: tests read the renderer source through it
    (prepares splitting `renderer/app.js` into ordered parts).
- Verified before tagging: `npm test` green, the suite on a CRLF copy, a local
  installer build started with the fuses, and the dev app driven with a scripted
  local model (one prompt per command, risky delete asked, //host image dropped).
- Open: old PowerShell 4104 events from before 0.3.23 may still hold key
  material; clearing that log needs the owner's approval.

### 0.3.23 release checklist (done)
- [x] Owner approved the release.
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.23**.
- [x] `npm test` green (and on a CRLF copy); local installer build OK.
- [x] Only the intended files committed; `master` pushed.
- [x] Tag `v0.3.23` pushed; release run `45154487271` succeeded.
- [x] One release with `.exe` (122168389), `.exe.blockmap` (129114), `latest.yml`
      (348) and `VibeCoder-CLI-0.3.23.tgz` (340716), all by `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.23`.
- [x] VIBE.md "Current release" and this section updated; README (root + engine).
- [x] Website "What's new" (`0ed96e6`) and sign-in page (`3e1ecca`) updated.

## 16. Release 0.3.24 — 2026-11-23

- **0.3.24** (commit `9229f7e`, tag `v0.3.24`, run `45167261565`, owner approved):
  - `core/llm/cache.js`: caching rules by API format only (no provider/model
    names). Anthropic (`anthropic.js`: tools, system, newest block) and OpenAI
    Chat (`openai-chat.js`: system, newest message) send `cache_control`; a 400
    while marked is retried once without marks unless it is clearly a
    context/rate/key/model error (`mayBeAboutMarks`), and an endpoint that
    only works without marks is remembered for the app session. Responses:
    automatic prefix caching. `quirks.promptCache: false` opts a profile out.
  - `core/agent/loop.js`: the final step keeps system prompt and tools, sends no
    tool_choice (measured: it breaks Gemini's cache; Anthropic documents the
    same) and adds the closing note at the end of the request only
    (`withFinalNote`). Adapters still accept `toolChoice` for callers.
  - Real-endpoint check of the final step: AMD Anthropic 8448/8578, AMD OpenAI
    8448/8580, Agnes 8960/9065, AgentRouter Responses 6105/6108, Gemini 3987
    (implicit, partial). A reasoning model needs a normal output limit for the
    closing summary (a 400-token test limit gave empty replies).
  - `core/perm/remember.js`: "Always allow" remembers command families
    (`prefix` rules, matched on clean tokens via core/perm/builtin.js tokenize);
    the prompt carries `remembers` (app card + CLI dialog).
  - `core/tools/editkit.js`: typography-normalized matcher (1:1 char map).
  - `renderer/app.js` split into `renderer/app/*.js` (same code, load order in
    index.html; `startNewProvider` listener looked up on click);
    `test/renderer-app-source.cjs` joins the parts for tests.
- Verified before tagging: `npm test` green and on a CRLF copy; local installer
  build contains renderer/app/* and core/llm/cache.js and starts with no
  startup errors.

### 0.3.24 release checklist (done)
- [x] Owner approved the release.
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.24**.
- [x] `npm test` green (and on a CRLF copy); local installer build OK.
- [x] Only the intended files committed; `master` pushed.
- [x] Tag `v0.3.24` pushed; release run `45167261565` succeeded.
- [x] One release with `.exe` (122172965), `.exe.blockmap` (129270), `latest.yml`
      (348) and `VibeCoder-CLI-0.3.24.tgz` (346092), all by `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.24`.
- [x] VIBE.md "Current release" and this section updated; README (root + engine).
- [x] Website "What's new" updated.

### Next release (0.3.25): see section 17.

## 17. Release 0.3.25 — 2026-11-24

- **Computer Use works like a person at the desk** (checked live with Agnes 2.5
  Flash on Notepad: open, type, verify by screenshot, close without saving):
  - `electron/backend.cjs`: during computer use the window becomes a narrow
    always-on-top side panel (`sideWindowBegin`/`sideWindowEnd`) and gets its
    exact size, position and maximized state back after computer_done / run end.
    `computerUse.windowMode: "minimize"` keeps the old taskbar behaviour. The
    overlay covers the whole screen: a soft edge glow plus the label a little
    above the middle; `beforeCapture`/`afterCapture` hide it for the moment of
    an agent screenshot.
  - `core/tools/computer.js`: screenshots are plain pictures (`draw: false`, the
    helper still scans); each numbered element lists `at (x, y)` in the image.
    A click/drag on VibeCoder's own panel is refused; a screenshot first brings
    the worked-on app back to the front when the panel is in front.
  - `core/agent/loop.js` + GUIDE: the plan → open → look → batch → verify →
    handle dialogs → final screenshot → computer_done loop; a program started
    with bash must be seen with computer_screenshot before reporting on it.
  - `renderer`: `body.computer-side` hides the left bar in the panel.
- **One prompt per thing** (`core/engine.js`): two calls for the same tool and
  subject at once share one permission prompt (seen: two parallel edits of one
  file asked twice). Test: `test/one-prompt-test.cjs` case 5.
- **Shells chip**: "1 shell / 2 shells" chip, transparent blurred panel, one row
  per command (terminal icon, command, time, ×). Rows carry their `sessionID`:
  another chat or a new task never shows them, and Stop all only stops this
  chat's commands. New Task resets the running state (its first message was
  queued: "Session is not running").
- **Scroll**: the wheel over the empty space beside the chat column scrolls the
  chat (it did nothing while the left bar was open).
- `npm test`: 404 PASS.
- **Notifications like a professional tool** (`renderer/app.js` notifyAgent):
  only while the user is away from the app, and only for `done`, `permission`,
  `question`, `error` and `attention` (paused); progress ("finished a step",
  "retrying", owner verified) never notifies. The same message within 8 s shows
  once. Toasts are `silent` (no Windows sound); the app plays its own soft
  two-note Web Audio chime (`playChime`, Settings → Notification sound, with
  Play). Clicking a toast focuses the window and opens that chat
  (`notification.clicked`).
- **Ember theme** (default for new users; a saved choice is kept): warm dark
  surfaces, cream text, terracotta accent; VibeCoder's own palette
  (`theme.css`, `skin.css`, picker, `theme.js`, THEMES).
- Toasts slide away by themselves: `timeoutType: "default"` plus `close()` after
  3 s (task toasts) / 2.5 s (the one-time "still running in the tray" note, now
  a silent Notification with the app chime instead of the Windows balloon; the
  balloon stays as the fallback).
- Settings pages rebuilt from real data: **Keyboard Shortcuts** (grouped rows
  with key caps; Ctrl+, now opens settings; Ctrl+B no longer also toggles the
  left bar when it moved a blocking command), **Commands** (`commandsList`:
  recipes from `<home>/recipes` and `.vibe/recipes`, Open folder, how-to) and
  **Hooks** (`hooksList`: extensions with their declared hooks, the five hook
  moments, how-to).
- Provider icons: one style everywhere (`provMonogram` / `setProvIcon` in
  `renderer/app/models.js`, `.prov-ic.mono` in polish.css): two letters on a
  rounded tile (OpenAI → OA, Google Gemini → GG), no third-party logos; the
  preset `icon` field stays for compatibility but is no longer drawn.
- Built-in provider list: **AMD** (`https://developer.amd.com.cn/radeon/api/v1`, chat) added after Agnes AI; an existing custom AMD profile is matched by its base URL and now shows there as configured.
- Agnes AI preset base URL fixed to `https://apihub.agnes-ai.com/v1` (the old `api.agnes-ai.com/api/v1` answered 401 "Login expired" for API keys; checked: /models 200 on the new URL).
- VibeCoderAI account panel: Log in / Log out sits on the right of its header; when logged in the account's models are listed below (`renderVibecoderModels`, from the `vibecoder` profile or the picker). The `vibecoder` profile no longer shows under Custom providers.
- Connectors hub (left bar → Connectors): a "← Back" button at the top returns to the chat (the hub hides the settings menu with its Back to workspace); Esc does the same.
- Performance measured for the README/website (same PC, Task Manager memory):
  VibeCoder ~120 MB idle / ~130 MB working, ~0.5% CPU working (6% peak at the
  start); another AI coding desktop app ~540 MB idle; an AI chat/coding desktop
  app ~1,080 MB working.

### 0.3.25 release checklist
- [x] Owner approved the release (2026-11-24).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.25**.
- [x] `npm test` green.
- [x] Commit `56f7843`, push `master`, tag `v0.3.25`, push the tag; run `45433400354` succeeded.
- [x] One release with `.exe` (122181108), `.exe.blockmap` (129408), `latest.yml` (348) and `VibeCoder-CLI-0.3.25.tgz` (347764), all by `github-actions[bot]`; notes with the RAM/CPU table.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.25`.
- [x] Website "What's new" + performance comparison (site commit `10d7d87`).

## 18. Release 0.3.26 — 2026-11-25

- Model picker (app `renderModelList`, CLI `modelChoices`): Fallback model first,
  then the signed-in VibeCoder account's models, then every other provider.
  Test: `test/picker-order-test.cjs`.
- Owner named everywhere: LICENSE "Copyright (c) 2026 Jamil Hussain (JH Farhan),
  trading as VibeCoder AI" with an "Owner and proof of authorship" section;
  electron-builder `copyright` (shown in the installer's file properties).
- No AI attribution in commits, release notes, docs or the website from now on.

### 0.3.26 release checklist
- [x] Owner approved the release (2026-11-25).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.26**.
- [x] `npm test` green (405); commit `9204481`, push `master`, tag `v0.3.26`; run `45611178814` succeeded.
- [x] One release with `.exe` (122181628), `.exe.blockmap` (129200), `latest.yml` (348) and `VibeCoder-CLI-0.3.26.tgz` (348229), all by `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.26`.
- [x] Website "What's new".

## 19. Release 0.3.27 — 2026-11-27 (BDCoder rebrand)

- Display name BDCoder AI everywhere (app, CLI, installer, docs); solid "B" icon set.
- Repo `BDCoder-AI`, website `bdcoderai.onrender.com`; `DEFAULT_ACCOUNT_URL` points there.
- `userData` pinned to `%APPDATA%ibe-core` so settings and sign-in survive the rename.
- Kept: appId, package name, provider id, `BDCoderAI/` User-Agent.

### 0.3.27 release checklist
- [x] Owner approved the release (2026-11-27).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.27**.
- [x] `npm test` green (405 PASS).
- [x] Commit, push `master`, tag `v0.3.27`, push the tag (`660edc5`, run `45992858217`).
- [x] One release with `BDCoderAI-0.3.27.exe` (122235130), `.exe.blockmap` (129563), `latest.yml` (338), `BDCoder-CLI-0.3.27.tgz` (348219), all by `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.27`; the old repo name still serves it.
- [x] Same day: BD Route 1.3.12, BD All-in-One Tools 2.5.6, BD Downloader 2.7.3, BD Downloader for Android 1.0.3; Google, Facebook and GitHub sign-in accept bdcoderai.onrender.com; the old site 301s pages there (`REDIRECT_TO`).

### Next release (0.3.28): same checklist, one patch up, never skip.

## 19. Release 0.3.28 — 2026-11-30

- Full Access is a real chat mode (`session.fullAccess`, set by `setPermissions`
  with `full: true`; helpers inherit it): no prompt and no notification for any
  non-critical request, including compound/dynamic shell commands (`forceAsk`) and
  tools outside the five basic actions. Waiting prompts are answered when Full
  Access is switched on. Locks, deny rules and critical prompts stay.
  Test: `test/full-access-test.cjs`.
- Claude thinking is shown: on Opus/Sonnet/Haiku 5.x, Fable and Mythos the
  Anthropic adapter sends `thinking: {type: "adaptive", display: "summarized"}`
  and maps effort to `output_config.effort`; OpenAI-format gateways get
  `reasoning: {enabled: true}` plus the same `thinking`, and `reasoning_details`
  is read. Gateways that reject the fields get the old request. Older models
  unchanged. Test: `test/claude-thinking-test.cjs`.
- Chat no longer shakes lightly during a run: the steady spare space waits for a
  2.5 s pause and closes slowly while live (`renderer/chat-steady.js`).
- Deleting a chat deletes its saved command output; output folders of chats
  deleted earlier are pruned after 7 days. Test: `test/shell-output-cleanup-test.cjs`.
- Code panel: `.bat`/`.cmd` and ini-style files are highlighted
  (`renderer/code-modes.js`), more extensions mapped, and "No file open" no longer
  covers an open file. Test: `test/code-modes-test.cjs`.
- The "1 shell" chip is hidden on the Settings page. Test: `test/settings-chip-test.cjs`.

### 0.3.28 release checklist
- [x] Owner approved the release (2026-11-30).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.28**.
- [x] `npm test` green (410 PASS); commit, push `master`, tag `v0.3.28`, push the tag (`ae57245`, run `46439996172`).
- [x] One release with `BDCoderAI-0.3.28.exe` (122238157), `.exe.blockmap` (129501), `latest.yml` (338), `BDCoder-CLI-0.3.28.tgz` (350045), by `github-actions[bot]`.
- [x] `releases/latest/download/latest.yml` shows `version: 0.3.28`.

## 20. Release 0.3.29 — 2026-11-30

- Two new provider API formats, for custom providers (app Add provider, CLI
  `bdcoder provider add`, control `profiles.save`): **video** (`/videos`: create a
  job, poll `polling_url` / `/videos/{id}` / Agnes `/agnesapi?video_id=`, download
  the link or `/videos/{id}/content`) and **audio** (`/audio/speech` text to
  speech, `/audio/transcriptions` speech to text). Client: `core/llm/media.js`.
- Agent tools `video_generate`, `audio_speech`, `audio_transcribe`
  (`core/tools/media.js`), offered only while an enabled provider of that format
  exists; files are saved in the project (`videos/`, `audio/`); normal permission
  mode (they may cost credit).
- Video/audio providers never chat: kept out of the app and CLI model pickers,
  and `llm.stream` refuses them with a clear message.
  Test: `test/media-providers-test.cjs`.

### 0.3.29 release checklist
- [x] Owner approved the release (2026-11-30).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.29**.
- [x] `npm test` green (411 PASS).
- [x] Commit, push `master`, tag `v0.3.29`, push the tag (`c4f91cf`, run `46475498113`).
- [x] One release with `BDCoderAI-0.3.29.exe` (122243717), `.exe.blockmap` (129524), `latest.yml` (338), `BDCoder-CLI-0.3.29.tgz` (356601), by `github-actions[bot]`; `latest.yml` = 0.3.29.

## 21. Release 0.3.30 — 2026-12-01

- One provider, every kind of model: chat, video and audio models of the same
  provider are all listed in the composer (video / audio marked), and the picked
  model chooses its own endpoint (chat -> /chat/completions, video -> /videos,
  audio -> /audio/speech or /audio/transcriptions). The kind comes from the model
  id (`core/llm/media.js` `modelKind` / `effectiveKind`; an explicit row `kind`
  wins). A video / audio model picked in the composer turns the message into the
  prompt and saves the file in the project (`media.chatStream`; the loop passes
  `cwd`). Switching a provider's API format never breaks chat or the Fallback model.
- Live-tested with Agnes AI: `mode` is added when the video API asks for it, and a
  busy provider (429 / 503 "queue is full") is retried for up to 3 minutes.
- ElevenLabs: preset in Add provider (Audio, https://api.elevenlabs.io/v1); key in
  `xi-api-key`; `/text-to-speech/{voice}` (the account's first voice by default),
  `/speech-to-text` (scribe); model list reads `model_id`.
- A new chat never starts with the bare provider id "group" (the Fallback row).
- `BDCODER_USER_DATA` (testing only) runs a copy from source next to the installed app.
  Tests: `test/media-providers-test.cjs`, `test/elevenlabs-test.cjs`.

### 0.3.30 release checklist
- [x] Owner approved the release (2026-12-01).
- [x] `package.json` and both root entries of `package-lock.json` → **0.3.30**.
- [x] `npm test` green (412 PASS).
- [x] Commit, push `master`, tag `v0.3.30`, push the tag (`b91f6cd`, run `46495045817`).
- [x] One release with `BDCoderAI-0.3.30.exe` (122247321), `.exe.blockmap` (129612), `latest.yml` (338), `BDCoder-CLI-0.3.30.tgz` (360842), by `github-actions[bot]`; `latest.yml` = 0.3.30.
- [x] Website "What's new" for 0.3.28-0.3.30 (site commit `cd49cdf`, live).

### Next release (0.3.31): same checklist, one patch up, never skip.

## 22. Release 0.3.31 — Schedules

Released and verified 2026-12-01: tag v0.3.31, CI green, assets BDCoderAI-0.3.31.exe,
.exe.blockmap, latest.yml (version 0.3.31) and BDCoder-CLI-0.3.31.tgz.

Also in 0.3.31: running chats get a pulsing dot in the app's session list and a
"●" in the CLI sidebar (redrawn when a run starts or stops); Stop follows the open
chat; long video/audio jobs stream progress lines (no "No output for 2 minutes");
the CLI title reads BDCoder.

- **Schedules**: run a task by itself at a set time. Sidebar "Schedules" (next to
  Connectors) opens its own page in the hub with Back, the same cards as Connectors:
  name, kind, when in plain words ("Every day at 9:00"), next run, last run, on/off
  switch, Run now, Edit, History (last 20 runs, each opens its chat), Delete (asks).
  "+ New schedule": Task / Facebook post / YouTube upload, name, project folder,
  model (the composer's list, or the default), access (Ask / Full Access), when
  (once at a date+time, daily HH:MM, weekly days + HH:MM, every N hours).
- Store and timing: `core/schedules.js` (`~/.bdcoder/schedules.json`; pure `nextRun`
  rebuilds daily/weekly times from local wall-clock, so month ends, leap days and
  DST need no special case). Runner in the engine (`engine.startScheduler()`,
  30 s timer): each due schedule starts once in a new chat titled "⏰ <name>" in
  its folder, Full Access sets `session.fullAccess`; result in `lastRun`/`runs`.
  Missed while closed: runs once on start, marked late (never once per slot).
  Never two copies: in-process map plus a lock file
  `~/.bdcoder/schedules-running/<id>.lock` (app and CLI); a slot that comes while the
  previous run still works is recorded as skipped. One-time schedules switch off.
- Desktop backend starts the runner in `initBackend` (`BDCODER_SCHEDULES=0` turns it
  off) and stops it on shutdown; `schedule.started` streams into its chat;
  `schedule.finished` / `schedule.waiting` notify through `notifyAgent` + chime.
  IPC: `schedulesList`, `scheduleSave`, `scheduleDelete`, `scheduleRun`,
  `scheduleToggle`, `scheduleHistory`, `schedulePick` (folder/images, never changes
  the open workspace); renderer preview mocks in `renderer/app.js`.
  Control actions `schedules.list|show|save|remove|enable|history|run` (CLI, SDK,
  `bdcoder serve`).
- **Facebook post** kind: saving it asks "Approve this post" in a native dialog
  showing the exact Page, text and images; stores `approvedAt` + a hash of
  Page+text+image list. At run time the hash must still match and Facebook must be
  connected, or the run fails with the reason (nothing posted). The engine then
  auto-approves only that run's own session, only `facebook_create_post` /
  `facebook_upload_photo` for that Page with that exact text / those images, each
  once (`grantAllows`; the Facebook tools now pass `{ action, page, message|file }`
  with their critical prompt). Any other critical prompt still waits and the
  schedule shows "Needs your answer". A run that never posted is failed.
- **YouTube upload** kind: shown, "Connect YouTube first (coming soon)", Save
  disabled; stored switched off and refused by the runner. A YouTube connector
  plugs in via `PLATFORMS.youtube_upload` in `core/schedules.js`.
- CLI parity: `bdcoder schedule list|add|edit|show|history|run|enable|disable|remove`
  (same control actions; `add` flags --name, --kind, --prompt, --dir, --model,
  --access, --once/--daily/--weekly/--every; facebook_post needs --approve).
  `bdcoder serve` and `bdcoder chat` start the runner; `closeEngine` stops it.
  Test: `test/cli-schedule-test.cjs`.
- Test: `test/schedules-test.cjs` (nextRun for every kind incl. weekly wrap and
  once in the past, catch-up once, no double start, one-time off, approval hash
  match/mismatch and scope, YouTube refused, IPC/UI source checks).
- Needs a visual check in the app: the Schedules page layout, form inputs, the
  approval dialog, notification on finish.

## 23. Release 0.3.32 — BDCoder CLI window, schedule notices

Released and verified 2026-12-01: tag v0.3.32, CI green, assets BDCoderAI-0.3.32.exe,
.exe.blockmap, latest.yml (version 0.3.32) and BDCoder-CLI-0.3.32.tgz. Installer built
locally with build/installer.nsh before tagging.

- **BDCoder CLI window** (`BDCoder AI.exe --cli`, Start menu and desktop
  shortcut "BDCoder CLI" from `build/installer.nsh`, `npm run cli:window` from
  source). Windows consoles cannot draw Bangla, so the CLI also runs in its own
  frameless window: `electron/cli-window.cjs` starts `cli/bdcoder.js chat` as a
  child (`ELECTRON_RUN_AS_NODE=1`, `BDCODER_HOST=window`, own userData
  `vibe-core-cli`, no app lock). `cli/host.js` makes the pipes act as a terminal
  of the window's size and sends each screen frame (styled runs) over IPC;
  `renderer/cli-window.js` draws runs with Nirmala UI so Bangla is shaped, draws
  block/line glyphs as shapes, lets text after Bangla flow into spare room, and
  sends keys/IME/paste/mouse back as terminal input. The CLI's own title bar
  buttons min/max/close/drag the window. Bangla takes two cells in the window
  only (consoles keep one).
- Classic console: ⏰ ✓ ✗ ⚠ and similar draw as plain look-alikes instead of boxes.
- Schedules: a "started" notification as well as "done"; schedule toasts stay in
  the notification centre; Schedules button shows how many are on (pulses while
  one runs) and workspaces with a schedule get a ⏰ with the next run; the list
  refreshes every 20 s and on focus; runs start on time (exact timer for the
  next run within 30 s).
- Tests: `test/cli-window-test.cjs` (real CLI child in window mode: frames,
  Bangla typing and width, resize), schedules-test additions.
- Tasks (todo) list: round markers (open ring, pulsing current dot, green check;
  the check no longer shows on open steps), the list folds to its strip 2.5 s
  after every step is done, and the chat keeps only the newest "Plan" row of a run.
- CLI: `bdcoder chat` reuses the folder's newest empty chat instead of adding a new
  empty "New session" on every start.
- Subagents: the request carries each tool name once (`core/agent/loop.js`
  dedupes; a subagent's catalog repeated the built-ins and the opencode gateway
  answered HTTP 400 "duplicate tool name 'read'"). Rows, the subagent view and
  the list show the agent asked for (explore) instead of the old profile name
  (general); the subagent view no longer shows its result twice.
- Tests: `test/subagent-tools-test.cjs`.
- Subagent system: each agent gets its own tool list (`tools` in agent files,
  "mcp__*" prefixes; explore = read-only tools; an action denied everywhere is
  not offered; general = every parent tool incl. MCP/connectors/media) through
  the loop's new `toolCatalog`; the subagent tool lists the available agents and
  when to use them; several subagent calls in one reply run side by side;
  `context: "fork"` passes the conversation so far (words only); `model` picks a
  model for one helper; looking at a helper (status/result) never asks; several
  background helpers continue the parent once, after the last one is done, and a
  result the agent already read is not attached again (no repeated answer).
- Chat rows: internal tool names read as words (Subagent status, Shell output,
  Browser tabs open…), reads say "first 5 lines" / "lines 40–80" instead of
  offset=/limit=, a List/Find card without a folder says "project folder".
- Tests: `test/subagent-system-test.cjs`.

## 24. Release 0.3.33 — full browser hands, folder sidebar, new-session offer

Released and verified 2026-12-04: tag v0.3.33, CI green, assets BDCoderAI-0.3.33.exe,
.exe.blockmap, latest.yml (version 0.3.33) and BDCoder-CLI-0.3.33.tgz. Website news updated to 0.3.33.

- **Agent browser like a person**: `browser.click_at` (x/y from the latest
  screenshot or a snapshot's (x,y)), `browser.type` (keyboard insert at the
  focus: code cells, editors, rich text), `browser.press` takes combos
  (Ctrl+Enter, Shift+Enter). `browser.snapshot` walks open shadow roots and
  same-origin iframes and keeps refs by element (`window.__vibeRefMap`), and
  reports the page title/URL. `browser.tabs.open` reuses a tab already showing
  the page (`newTab` for a second copy). `browser.evaluate` is described as the
  last resort. Live check (DeepSeek): Colab new notebook → Runtime → T4 GPU →
  `!nvidia-smi` and torch cells ran, "True Tesla T4".
- **One approval per site**: allowing one browser action on a host lets the
  agent navigate/click/fill/press/scroll there for the rest of the chat (card:
  "Allow this site"). Risky clicks, scripts and passwords still ask. Reading the
  agent's own browser (wait, snapshot, screenshot, tab list) never asks.
- **Sign-in safety**: the agent never fills sign-in fields (email/username on a
  sign-in page) nor types in sign-in windows with Computer Use; `computer_launch`
  refuses web URLs unless the user asked for their desktop browser
  (`desktopBrowser`). Logins made in the in-app browser stay saved.
- **Sidebar**: chats sit under their folder (collapsible groups, other folders
  show their newest chats), Pinned block on top, Ctrl/Shift+click to pick
  several chats and delete them from the right-click menu (one confirm).
  Fixed: rebuilding the folder list no longer loses the chat list.
- **New-session offer** (`new_session` tool, app and CLI): one-click card "New
  session / Do it here"; a picked new session runs the brief in a new chat of the
  same folder and leaves a note (with Open) in the first chat when done.
- Composer: drag-and-drop files/images and paste screenshots (`dropAttachments`,
  paths read in the preload). Chat no longer lifts into the spare space while a
  run works; a permission card always scrolls into view.
- Settings: Browser Use page shows the built-in browser (Playwright card hidden,
  dead third-party card removed, honest web-search line); App Updates is the last
  tab.
- Tests: `side-session-test`, `signin-guard-test`, `browser-site-approval-test`.

## 25. Unreleased (next: 0.3.34) — tool split, Blueprint plan mode, Auto access

Local commits on master, not pushed, not tagged; release only on the user's word.

- **Tool registry split** (pure move): `core/tools/index.js` is now only requires +
  `ALL` (same order) + `byName`/`specs` + the same exports. Families: `common.js`
  (clip), `files.js`, `shell.js`, `todo.js`, `question.js`, `web.js`, `playbooks.js`,
  `memory.js`, `subagent.js`, `session.js`, `plan.js`. A new tool family = its own
  file + one require and one `ALL` entry in `index.js`.
- **Blueprint (hard plan mode)**: tools `plan_enter` / `plan_exit` (`core/tools/plan.js`),
  policy `core/perm/blueprint.js`. `session.planMode` is saved on the chat; the loop
  refuses every non-read tool before any permission prompt (Full Access cannot lift
  it; helpers of that chat too; only read-only helpers may start). `plan_exit` shows
  a one-click card with the plan (forms `detail`, markdown) and "Approve & run" /
  "Keep planning". App: 📐 Plan chip in the composer (`#btn-plan`, IPC `planMode`).
  CLI: `/plan [on|off]`, status label "Plan mode ·". SDK `session.planMode`, control
  `session.plan`.
- **Auto access mode** (third mode; default stays Ask): `core/perm/auto.js` rule
  check runs only for prompts the rules would ask about. Low risk (reads, edits
  inside the project, ordinary build/test/lint/local git) runs without a prompt;
  deletes, outside paths, push/force/reset --hard, installs/downloads/network,
  system/registry/services, credential files, browser clicks/typing, posting,
  media generation and anything unknown ask. Locks, deny rules and critical prompts
  unchanged. Trail `permission.decision` with `source: "auto"`; tool rows show
  "auto-approved" (app + CLI). App: access menu "⚡ Auto". CLI: `--access auto`,
  `bdcoder access auto`, `/access auto`. SDK `session.setAccess`, control `session.access`.
  Not done (optional): asking a cheap model to score calls the rules cannot place;
  those still ask.
- Tests: `test/blueprint-test.cjs`, `test/auto-access-test.cjs` (in `npm test`).

## 26. Unreleased — Tether (VS Code bridge)

Branch only, not merged, not pushed; release only on the user's word.

- **Bridge** `core/bridge/`: `frames.js` (hand-written RFC 6455 codec: masking,
  7/16/64-bit lengths, fragments, ping/pong, close), `peer.js` (JSON-RPC 2.0 over one
  socket, both sides; `connectClient`), `server.js` (`TetherServer` on the http
  `upgrade` event, 127.0.0.1, random port; token = nonce + HMAC-SHA256 under a
  per-process secret, constant-time check; Origin present → 403, Host not loopback:port
  → 403; lock file `<home>/ide/<port>.json` {port, token, pid, workspaceFolders,
  editors}, 0600, removed on stop/exit, dead owners pruned), `context.js`
  (`@selection`, `@diagnostics`, `@file:line`, `@file:a-b` → agentOnly context parts).
  No `ws` package, no new dependency.
- **Engine**: `startTether/stopTether/tetherStatus/tetherAttach/tetherOpenFile/tetherShowMessage`;
  `prompt()` expands the mentions; `_ask` opens an `openDiff` in the attached editor for
  `edit`/`write` (perm `preview()` in files.js gives before/after); Accept = once,
  Reject = deny, a card answer sends `closeDiff`; editor disconnect leaves the card.
  `BDCODER_TETHER=off` disables. Control: `tether.status|start|attach|bridges` (no tokens).
- **App**: backend starts Tether in `initBackend` (stops in shutdown), IPC
  `tetherStatus`/`tetherAttach`, composer chip `#tether-chip` ("VS Code connected",
  `renderer/tether.js`, event `tether.status`).
- **CLI**: `bdcoder chat` starts Tether; status line "VS Code connected · …"; `bdcoder ide`
  (+ `/ide`) lists editors or the machine's bridges, `bdcoder ide attach <id>`;
  `cli/attachments.js` leaves Tether mentions to the engine.
- **Extension** `ide/vscode/` (publisher jhfarhanyt20-coder, name bdcoder-tether,
  plain JS, only `vscode` + Node built-ins): lock finder, connect + reconnect,
  selection/active file/diagnostics, diff view with Accept/Reject (title bar +
  notification), openFile/showMessage, commands "BDCoder: Open in BDCoder" /
  "BDCoder: Send selection". `lib/frames.js` + `lib/peer.js` are copies of
  core/bridge (test checks). `.vsix`: `node scripts/build-vsix.cjs` (npx @vscode/vsce,
  dev step only). Not published.
- Protocol: `ide/PROTOCOL.md` (editor-neutral; JetBrains later).
- Not done: multiedit/apply_patch prompts still answer only on the card; the extension
  was not run inside a real VS Code here (protocol tested with a fake client).
- Tests: `test/bridge-test.cjs` (in `npm test`, last).

## 27. macOS and Linux (unreleased)

- `core/platform.js`: shell (bash, `/bin/sh` fallback), kill, PATH lookup, npm
  shims, links, app data folders, Bangla fonts, Ctrl/Cmd labels, Computer Use
  gating. Windows behaviour unchanged. Details: `docs/PLATFORMS.md`.
- Updater: Windows keeps electron-updater + `latest.yml`; macOS / Linux check the
  GitHub latest-release API and Update Now opens the release page (no in-app
  install path there yet). `BDCODER_UPDATER_MODE` overrides (tests).
- Electron: macOS app/Edit/Window menu, `build/icon.png` (512 px) off Windows.
- Packaging: `build.mac` (dmg + zip, x64 + arm64, unsigned), `build.linux`
  (AppImage + deb, x64); `.github/workflows/build-mac-linux.yml` runs `npm test`
  and builds on macos-latest + ubuntu-latest, artifacts only, never releases.
- Tests: `test/platform-test.cjs` (in `npm test`).

## 28. Release 0.3.34 — Claude-Code-level gaps closed (phases 1-3) and fixes

Released and verified 2026-12-07: tag v0.3.34, Windows release CI green, assets BDCoderAI-0.3.34.exe, .exe.blockmap, latest.yml (version 0.3.34) and BDCoder-CLI-0.3.34.tgz. Website news updated to 0.3.34. First macOS/Linux build run (artifacts only) failed: Linux = a Windows-path expectation in auto-access-test; macOS = the symlink write guard refuses paths under /var -> /private/var. Fix in progress; nothing for mac/linux is attached to releases.

Contents: sections 25-27 (tool split, Blueprint plan mode in the permission menu, Auto access, websearch, notebook, config migration, Compass LSP, Index tool search, headless run/review + PR GitHub Action, Tether VS Code bridge, Vim keys, keybindings, voice input, answer styles, macOS/Linux support) plus:
- Busy chat: a message sent while the chat works waits in the queue (no "Session is already running").
- Repeat guard (`core/agent/repeat-guard.js`): a reply stuck in a word loop is stopped mid-stream, never saved, asked again once; looping or very long old replies are shortened before they are sent back.
- Running-commands chip fixed right above the composer; AMOLED is the default theme on first start.
- Live checks: Colab T4 GPU run through the agent browser (0.3.33 tools); Tether in real VS Code 1.148 (connect, diff accept, selection). Not live-checked: Reject in VS Code, voice with a real mic, a real language server, macOS/Linux (CI artifacts only, not attached to releases).

## 29. Unreleased — BDCoder for VS Code (chat client)

Branch only, not merged, not pushed; the extension is not published.

- **Agent channel on Tether** (`core/bridge/agent.js`, PROTOCOL §6): after `hello` an
  editor may run chats on the same engine: `agent.info/models/sessions/open/create/
  prompt/stop/permission/answer/dismiss/model/mode/rename/delete/settings.get/
  settings.set/call` and the `agent.event` / `agent.settings` notifications. Same
  token and socket as Tether; lock file and hello say `agent: true`;
  `BDCODER_TETHER_AGENT=off` turns it off. A prompt to a busy chat is queued and runs when
  free. Tool output in events is cut to 24 000 characters, image data left out.
- **Shared settings** (`core/bridge/settings.js`): 18 settings written through the
  existing helpers (config.js compaction/toolIndex, cli.json model/thinking/view/
  computerUse, composer.json vim/voice, websearch.json backend, Crew on the running engine).
  No keys.
- **CLI**: `bdcoder ide host` = headless engine with only Tether; prints
  `{port, token, pid, version, agent}` and exits when stdin closes.
- **Extension** `ide/vscode/` 0.2.0 (id unchanged `jhfarhanyt20-coder.bdcoder-tether`):
  Activity Bar view "BDCoder" (webview `media/chat.js` + `chat.css`, theme variables, strict
  CSP), `lib/client.js` (attach or start the engine), `lib/engine.js` (discovery: setting,
  PATH, installed app via ELECTRON_RUN_AS_NODE), `lib/panel.js`, `lib/render.js` (markdown,
  labels, reducer; shared by webview and tests), `lib/settings-map.js` (generates
  `contributes.configuration`), `lib/sync.js` (two-way sync, offline changes kept).
  Commands: New chat, Open chat, Ask about selection, Explain file, Fix diagnostics in file,
  Switch model, Switch permission mode, Manage keys (BDCoder key store), Manage MCP servers,
  Skills, Memory, Settings. Tether editor features unchanged.
- Live check 2026-12-07 in VS Code 1.148 (scratch BDCODER_HOME with copied providers):
  engine started by VS Code, reply from google-gemini/gemini-3.5-flash-lite, write
  permission card + diff, Allow clicked on the card and Accept clicked in the diff (both
  wrote the file), model switch to agness/agnes-2.5-flash, VS Code → config.json and
  cli.json → VS Code. Not live-checked: attaching to a running app (installed 0.3.34 has no
  agent channel; the panel then says to update), the Plan / question cards with a real model,
  images, light/high-contrast themes (only dark seen), macOS/Linux.
- Tests: `test/vscode-client-test.cjs` (in `npm test`, last).
- **BDCoder Settings in VS Code** (user request "সেটিংসটা আমাদের অ্যাপের মতো করে দিও"):
  the app's Settings navigation, page names, order, texts and controls
  (`ide/vscode/lib/settings-pages.js`, `settings-view.js`, `media/settings.js`), drawn from
  `agent.page` / `agent.pageAction` (`core/bridge/pages.js`). In the chat panel (⚙: list,
  then page) and in an editor tab (BDCoder: Settings; nav on the left). App-only parts
  (notifications, terminal, connectors sign-in, Marketplace, add provider, Playwright, app
  updates, persistent-memory switch) say so with an "Open BDCoder" button. Provider keys are
  typed in VS Code's password box and go to BDCoder's key store; web search keys likewise;
  nothing secret in VS Code settings. The VS Code Settings UI mapping stays; both write the
  same files. Live 2026-12-07: nav, Model settings, Keyboard (Vim switch wrote composer.json
  and VS Code's setting followed), Usage, MCP Servers, wide editor tab.
- **Panel polish to the app's level** (user: "not professional yet"): the panel now uses the app's
  own `renderer/icons.js`, `renderer/markdown.js` and its vendored marked / DOMPurify (synced
  unchanged into `ide/vscode/media/app/`, test-checked), the app's markup (`.msg`/`.bubble`,
  `.thought`, `.act` rows, `.session-list`) and its animations ported to VS Code colours:
  live Thinking box (newest 3 lines rising, top fade, label shimmer, seconds counter) that folds
  to "Thought for Ns"; running rows get the title sweep and a moving highlight; working dots;
  all off under reduced motion. History: folder match ignores drive-letter case (VS Code says
  `c:\`, the app saves `C:\`) — that is why the list was empty; new chats are saved with `C:\`.
  Mic: `agent.voice.status/start/stop` record on this computer (sox/ffmpeg) and transcribe with
  the chat's provider or a local whisper, with the same "not set up" message as the app.
  Checked in the browser pane with the real webview code (thinking live → Thought for 10s,
  running Shell row, markdown + Copy, tasks, history list). Not re-checked in real VS Code: a
  VS Code update was pending and blocked new windows; the mic was not tried with a real microphone.
- **Recent chats on the empty panel** + a "☰ Chats" button in the header (the full list was
  already there behind ☰). **Files the agent opens** (`ide/vscode/lib/follow.js`): an edited or
  written file opens beside the chat as a preview tab without taking focus, the changed lines
  light up and fade after 4 s; reads too when set. Setting `bdcoder.chat.showAgentFiles`
  off / readsAndEdits / edits (default edits), also on the Appearance settings page. Approvals
  still use the diff view. Not yet seen in real VS Code (update pending); unit-tested with a fake vscode.
- **Live editor on the right** (`lib/follow.js` rewritten): when the agent creates or edits a
  file, a read-only `bdcoder-live:` editor opens beside the chat (preserveFocus), the new text is
  written in step by step (a new file fills in, an edit grows into the new text) with the changed
  lines lit, the real file is shown when the tool ends, and the editor closes by itself 2.5 s later.
  Settings: `bdcoder.chat.showAgentFiles` (Creates and edits / Also reads / Off) and
  `bdcoder.chat.agentFilesAfter` (Close / Keep), both on the Appearance page.
- **App timeline in the panel**: runs of steps are one "N steps · Shell · Read · Edit" group with
  the app's rail, row icons on the rail, the app's row words (`TOOL_ROW_LABEL`, test-checked) and
  subtitles ("src/a.js · first 5 lines · 42ms"), ✓ / ✕, "Show N earlier steps" past 6, collapsible.
- Live 2026-12-07 in real VS Code (MiMo-V2.6-Flash): working dots, live Thinking box → "Thought for
  7s", "3 steps · Shell · Read · Edit", math.js opened on the right with the added lines lit and
  closed by itself, the agent then ran node math.js. Not compared pixel-for-pixel with the running app.
- **Thoughts fold like the app**: the moment thinking ends (text, a tool, a permission or
  question card, a new step, run end, stop or error) the live box becomes one line "Thought for
  Ns ▸" and opens only on a click (clicks on the live box are ignored; the old "Show thinking"
  default no longer opens finished thoughts); saved chats load with thoughts folded. Checked in
  real VS Code: three thoughts in one turn all folded, a click opened one.
- **Delete chats** from the panel (user request): a trash button on hover in the chats list and the
  recent list; VS Code's modal "Delete the chat …?" first (nothing is deleted without "Delete"),
  then `agent.delete` (removes it for the app and CLI too); deleting the open chat starts a new one.
  Note: VS Code does not show modal dialogs in extension-test mode; checked in a normal dev host.
- **Running-commands chip** like the app (user request): "1 shell" / "N shells" right above the
  composer, opening upward into the app's terminal cards (command, time, live output, move to the
  background, stop, an input line when the command waits, "Stop all"). Fed by `shells.list` /
  `shells.output` (every 1.5 s while one runs); cards update in place so a click is never lost.
  Live: a background `node -e` ticker showed in the chip and cards, ✕ stopped it and the chip went away.

## 30. Release 0.3.35 — VS Code chat panel, careful Auto mode, fixes

Released and verified 2026-12-08: tag v0.3.35, Windows release CI green, assets BDCoderAI-0.3.35.exe, .exe.blockmap, latest.yml (version 0.3.35) and BDCoder-CLI-0.3.35.tgz. Website news updated to 0.3.35. macOS/Linux build (artifacts only) failed in vscode-client-test engine discovery (Windows paths resolved with POSIX rules); fixed after the tag (engine.js uses the searched platform's path rules), next CI run checks the rest.

- **Fix**: `renderer/tether.js` crashed at load ("use strict" is not a function); `test/script-start-test.cjs` checks every file for that pattern and loads the chip script.
- **Auto mode reworked** (`core/perm/auto.js`): asks only for real damage (git push / force / reset --hard / clean / discarding changes, publishing and posting, system-wide installs, download-and-run, sending data out, ssh/scp, registry/services/shutdown/admin users, credentials files, deploys and cloud deletes, stopping system/browser/editor/BDCoder processes by name, writes or deletes outside the project, wiping the project or .git, paid generation, scripts in signed-in pages); everything else runs, unknown commands included. Quoted paths with spaces, `2>&1`, running programs outside the project and read-only system queries no longer ask. Replay of 1,115 real commands: 189 prompts down to 9.
- **macOS/Linux fixes**: scoped-write guard ignores system links above the scope (/var -> /private/var); Auto treats POSIX system folders and Windows drive paths correctly.
- **VS Code client** (`ide/vscode`, `core/bridge/agent.js|pages.js|settings.js`): chat panel on the same engine (Tether agent channel or `bdcoder ide host`), the app's step timeline, Thinking box (folds to "Thought for Ns"), running sweeps, mic, recent chats + Chats, chat delete, running-commands chip, permission/plan/question cards, model/mode/thinking/style pickers, live side editor for files the agent writes (closes when done), app-like Settings (panel + editor tab) with two-way config sync (keys never in VS Code settings), context ring (`contextUsage`, pushed after every step).
- **App**: running-commands chip breathes with a light sweep while commands run.
- Tests: script-start, vscode-client, vscode-context-ring, auto-access (new corpus).

## 31. Unreleased (next: 0.3.36) — technical rename to BDCoder

Owner's decision 2026-12-10: one name everywhere; users may reinstall, but no data is lost.
Branch only, not merged, not pushed; release only on the owner's word.

- Folder `VibeCoderAI-live-fixed/` → `BDCoder-AI/` (`git mv`, history kept); workflows
  (`APP_DIR`), `action/`, `.gitignore`, docs updated.
- Package `bdcoder-ai`, appId `ai.bdcoder.app`, productName and artifact names unchanged,
  `publish` (jhfarhanyt20-coder/BDCoder-AI) unchanged so 0.3.35 installs find the update.
- CLI `bdcoder` (`cli/bdcoder.js`); `vibe` stays as an alias (`cli/vibe.js`, both in `bin`,
  in the CLI package `bdcoder-cli` and `vibe.cmd`/`bdcoder.cmd`). Help, completion and docs say
  `bdcoder`; completion scripts cover both names.
- Data: `core/home.js` — `BDCODER_HOME` / old `VIBE_HOME` / `~/.bdcoder`; on first use
  `~/.vibe` is copied (not moved) once, through a temp folder and a rename, marker
  `.migrated-from-vibe.json`; an existing non-empty `~/.bdcoder` is never touched;
  `BDCODER_MIGRATE=off` skips it. Electron userData `<appData>/bdcoder-ai` and the CLI window's
  `bdcoder-ai-cli` are copied once from `vibe-core` / `vibe-core-cli` (Chromium caches and
  lock files skipped). Key store: DPAPI is bound to the Windows account, not the path, so
  copied keys still decrypt.
- Env: `core/env.js` `envGet()` — `BDCODER_*` first, then `VIBE_*`, then `VIBECODER_*`. All app
  code reads env through it (test checks). Agent shells get `BDCODER_AGENT` / `BDCODER_SCRATCH`
  and still the old `VIBE_AGENT` / `VIBE_SCRATCH`. Headless env profile id `bdcoder-env`.
- User-Agent `BDCoderAI/<ver>`, header `x-bdcoder-client`, MCP client name `bdcoder-ai`. The
  website/auth server (private repo VibeCoder-AI-Website) has no check on the UA, the header or
  the provider id, so nothing to change there.
- Installer (`build/installer.nsh`): after installing, a leftover
  `%LOCALAPPDATA%\Programs\vibe-core` is uninstalled silently with the flags electron-builder
  itself uses (`/S /currentuser --keep-shortcuts --updated _?=`; no `--delete-app-data`), the
  folder removed, and the shared shortcuts restored if the old uninstaller removed them; the
  CLI shortcuts are made after it.
- VS Code: locks read from `<home>/ide` and the old `~/.vibe/ide` (one entry per engine);
  engine search: `bdcoder` then `vibe` on PATH, installs `bdcoder-ai` (cli/bdcoder.js) and
  `vibe-core` (cli/vibe.js); `bdcoder.home` passes both env names.
- Renderer: `window.bdcoder` exposed next to `window.vibe`; SDK `createBDCoder` next to `createVibe`.
- Crew git branches are now `bdcoder/crew-<id>` (stored per workspace, so old ones still clean up).
- Kept on purpose: project `.vibe/` folders, `.vibe-scratch/`, provider id `vibecoder`, key
  prefix `vibe-dpapi-v1:`, internal JS names such as `window.vibe`, `createVibe`, `vibe:event`
  IPC channel; `VIBE.md` and `vibecoder_help` only as old names (second pass below). See
  BDCODER.md §4a.
- **Second pass (same release)**: rules file `BDCODER.md` (git mv from `VIBE.md`); briefs
  `BDCODER.md` first, an old `VIBE.md` read where no `BDCODER.md` exists (`loom.js`
  `briefFile`), prompt label "Project brief (BDCODER.md)", `project.init` creates
  `BDCODER.md` but skips when a `VIBE.md` is there. Guide tool `bdcoder_help`
  (`core/tools/bdcoderhelp.js`, `core/knowledge/bdcoder.md`); `vibecoder_help` is an alias in
  `TOOL_ALIASES` with its own allow rule, Auto/Plan lists and UI labels, so old chats replay.
  Renamed `docs/ENGINE.md`, `docs/ENGINE_SECURITY.md`, `electron/bdcoder-account.cjs`, tests
  `bdcoder-account-test.cjs`, `bdcoderhelp-test.cjs`. Visible VibeCoder/VibeCore text in
  README, docs, UI, CLI help changed to BDCoder.
- Fixed while testing: agent shell audit lines went to the user's home even for an engine with
  its own home (tests wrote into the real `~/.vibe/audit.log`); they now go to the engine's home.
- Tests never touch the developer's real data folder: `test/isolate-home.cjs` (loaded first by the
  tests that run engine code without their own home) sets a temp `BDCODER_HOME`; otherwise a
  plain `npm test` would copy the real `~/.vibe` into `~/.bdcoder` too early.
- Tests: `test/rename-migration-test.cjs` (in `npm test`, last).
- Not checked here: a real upgrade 0.3.35 → 0.3.36 with the built installer on Windows
  (old install removed, data copied, shortcuts), macOS/Linux userData copy in a real app.

## 32. Release 0.3.36 — BDCoder names everywhere

- Technical names are BDCoder now: repo folder BDCoder-AI, package bdcoder-ai, appId ai.bdcoder.app, CLI bdcoder (vibe kept as an alias), data home ~/.bdcoder (BDCODER_* env; VIBE_* still read), User-Agent BDCoderAI/<ver>, project brief BDCODER.md (VIBE.md still read), guide tool bdcoder_help (vibecoder_help kept as an alias), docs ENGINE.md / ENGINE_SECURITY.md.
- First start copies the old ~/.vibe and old Electron userData once (marker file); the new installer removes the old vibe-core install after installing. Release feed unchanged (jhfarhanyt20-coder/BDCoder-AI).
- Live check before release: dev app copied 137 chats, keys, login and settings to ~/.bdcoder; old ~/.vibe untouched. Not checked live: the installer replacing an installed 0.3.35, macOS/Linux packages of this version (CI builds them).

- Released and verified 2026-12-11: v0.3.36 assets are the Windows exe, blockmap, latest.yml (0.3.36) and CLI tgz, plus macOS arm64/x64 dmg+zip and Linux deb+AppImage from the green Mac/Linux run 48582765436. Website news for 0.3.36 is live. Repo description now names Windows, macOS and Linux.

## 33. Release 0.3.37 — installer cleanup after the rename

- Live check of 0.3.36 over an installed 0.3.35 on Windows found two leftovers: the old uninstaller runs with --updated and keeps its "BDCoder AI 0.3.35" Apps entry (HKCU Uninstall + Software key d80edfce-df9d-5b06-98e5-7bc7479cc4dd, the UUID v5 of ai.vibecoder.app), and a kept shortcut could still aim at the deleted vibe-core folder.
- Fix in build/installer.nsh: once the old folder is gone the installer deletes those two keys (also on PCs already on 0.3.36), and kept shortcuts are always re-created pointing at the new app. Tested with a local build: 0.3.35 then 0.3.37 leaves one Apps entry and four shortcuts into bdcoder-ai; data and login kept. rename-migration-test checks both.

- Released and verified 2026-12-11: v0.3.37 assets are the Windows exe, blockmap, latest.yml (0.3.37) and CLI tgz, plus macOS arm64/x64 dmg+zip and Linux deb+AppImage from the green Mac/Linux run 48732094040. Website news for 0.3.37 is live.

## 34. Check before done (verify guard)

- core/agent/verify-guard.js + loop: the prompt rule "never call a task done from the edit alone" is now enforced. The watch follows a run's tool calls; when the model ends the run after changing files (write/edit/multiedit/apply_patch/notebook_edit) with nothing run since (tests, build, lint, running the program, curl, browser/computer look, lsp, notebook_run), it gets one agent-only note and continues. A check that failed after the change (non-zero exit) gets a "fix it or say it fails" note. One note per set of changes, at most 2 per run; a model that explains why it cannot check is believed. Docs-only and .vibe-scratch changes are skipped. Off: BDCODER_VERIFY_GUARD=off. Shared loop, so app and CLI both have it.
- Live check (CLI headless, scratch folder): Gemini flash checked by itself (no note); AMD MiMo flash wrote calc.js and tried to finish, got the note, then ran node and finished. test/verify-guard-test.cjs covers the watch and three real-loop runs.
- Shipped in 0.3.38.
- Released and verified 2026-12-11: v0.3.38 assets are the Windows exe, blockmap, latest.yml (0.3.38) and CLI tgz, plus macOS arm64/x64 dmg+zip and Linux deb+AppImage from the green Mac/Linux run 48793390442. Website news for 0.3.38 is live.

## 35. Release 0.3.39 — live writing, live task list, themes, mic API box, tray fix

- Long tool calls show live: providers (openai-chat, anthropic) yield tool_progress while the arguments stream; the loop turns it into throttled tool.draft events (file + line count); the app shows a "file · writing… N lines" row that becomes the real tool row, the CLI screen and plain output show it too. test/tool-draft-test.cjs.
- core/agent/todo-guard.js: a run with 4+ work calls and no list is reminded to write one; a message sent mid-run while a list is open is added to it; open items at the end get one agent-only note. Off: BDCODER_TODO_GUARD=off. The top task panel opens when a step is added and flashes added/ticked rows. test/todo-guard-test.cjs.
- Git branch chip follows the selected folder (live git check, stale answers dropped). Sidebar folder/chat names one size larger.
- renderer/themes-pro.css: Midnight, Slate, Forest, Royal, Paper (light); Paper gets a light title bar.
- Composer defaults: Auto permission mode, Medium reasoning (app); CLI defaults the same and can now save Auto.
- Mic: line icon + arrow; right-click opens a speech-to-text API box (base URL, key, model). Saved as the Audio provider voice-whisper, key encrypted, dropped when the server changes; Use automatic goes back. CLI /voice api, /voice auto. test/voice-endpoint-test.cjs.
- Tray click opened BrowserWindow.getAllWindows()[0], which could be the hidden Computer Use badge: now only the remembered app window. Tray menu: Stop Computer Use; leftover in-control state is swept. test/computer-tray-test.cjs.
- Shipped in 0.3.39.

## 36. Release 0.3.40 — fast long chats, per-chat drafts, live voice

- electron/messages.cjs tailMessages + getMessages({ tail }): a chat opens with its last 10 user turns; the renderer's "Show earlier messages" asks for 20 more (scroll kept). Ids come from the full conversion, so edit/revert stay right; resolveUserMessageId anchors on bubbles that know their id. Largest local chat: draw ~500-800 ms -> ~140 ms.
- renderer/app/chat.js: composer drafts per chat (vibecoder.composerDrafts, newest 100; __new__ = New task); switchComposerDraft before every change of the open chat, forgetComposerDraft on delete and when New task text becomes a chat. The old single draft migrates to __new__.
- renderer/voice-live.js + composer-extras.js: live voice text. While recording, the audio so far is transcribed every 1.5 s into a region of the box; parts rotate every 12 s; finals win over late partials; edits inside the region detach it and the final text is appended. Toggle in the mic box (localStorage vibecoder.voiceLive). Right-click also opens on mouseup button 2.
- test/open-draft-voice-test.cjs.
- Shipped in 0.3.40.
- Released and verified 2026-12-17: v0.3.40 assets are the Windows exe, blockmap, latest.yml (0.3.40), CLI tgz and Linux deb+AppImage from the green Mac/Linux run 49790298345. macOS files are not attached on purpose (owner: not needed until there are more users; the Mac code stays current). Website news for 0.3.40 is live.

## 37. Open — reported 2026-12-17, fix when the user says (UI first)

### A. The agent cannot stop running programs
- User: asking the agent to kill a running program (one in the taskbar, or any process) fails, in Auto and in Full Access too. A coding agent should be able to end a process the user names.
- Found so far (not fixed): core/perm/auto.js `killsProtected` only makes Auto ASK for system processes, browsers, editors, chat apps and BDCoder itself (PROTECTED_PROCESS); no hard lock for taskkill / Stop-Process was found in core/perm or the prompt. So the real cause is still to find: try it live (app + CLI, Auto and Full) and check for (1) the model refusing, (2) the bash tool's process / job setup, (3) admin-owned processes needing elevation (then say so plainly), (4) taskkill without /F on GUI apps, (5) a permission prompt that never shows.
- Done when: "close <program>" ends it in Full Access and in Auto (after one ask for protected ones), the agent reports what it stopped, and a test covers it.
- FIXED 2026-12-17 (not released yet): cause confirmed live - the programs run as administrator (e.g. keytrigger restarts itself with runas), and a normal-user taskkill / Stop-Process gets "Access is denied" in every mode; an ordinary Notepad closed fine. core/agent/kill-help.js adds a note to a failed stop with the admin-prompt way (Start-Process taskkill -Verb RunAs ...; the user clicks Yes on UAC; sudo by the user on macOS/Linux), the prompt has the rule, and auto.js also protects names in the -ArgumentList form. Live: the CLI closed an admin Notepad after one UAC Yes. test/kill-help-test.cjs.

### B. The desktop UI looks less professional than Claude's
- User compared BDCoder with the Claude desktop app side by side (needs explicit approval before any redesign, rule 10 — the user asked for this one, start it when they say).
- Composer foot is crowded: +, mic + arrow, INSERT badge, Auto, model, Medium, Default, usage ring, Rewind and send all in one row. Claude keeps the box to + on the left and mic / voice / send on the right, and puts folder, Local/branch, model and effort in a quiet line under the box.
- The INSERT (vim) badge shows all the time; it should only appear when vim keys are on.
- Mixed accents: the send button is teal while the brand and other accents are orange; one accent colour.
- Folder and branch chips inside the box (top) add borders and noise; move them to the line under the box like Claude, plain text with small icons.
- Empty state: big "B" logo, title, subtitle and four bordered suggestion chips; Claude's new-chat screen is calmer (lighter type, fewer borders).
- Overall: too many borders/pills, uneven sizes and weights, emoji-like icons in places; use one icon set, one radius scale, fewer outlines, more spacing.
- Done when: side-by-side screenshots look as clean as Claude's, every control still works, app and CLI unaffected, tests green.
- B DONE 2026-12-17 (not released): composer restructured: #composer is a plain wrapper; .composer-box holds input, attach tray, +, mic, run badge, send; .composer-under holds project, branch, permission mode (+ plan/tether), model, reasoning, style, Rewind, usage, vim badge. Styles in polish.css ("composer, Claude-style"); one accent on send; hero chips without outlines. Checked in AMOLED, Paper and Obsidian, menus still open upward. test/composer-layout-test.cjs.
- Admin helper (Windows, 2026-12-17, not released): core/admin-helper.js registers a Task Scheduler task for this user with highest rights and no trigger (one UAC); its stop-only PowerShell is sealed in the task as -EncodedCommand; it reads %LOCALAPPDATA%\bdcoder\admin-stop\request.json (names / pids) and refuses Windows, security, the shell, BDCoder and anything under C:\Windows. New built-in tool stop_program (core/tools/process.js) tries a normal stop, then the helper when on, else explains the UAC way. Settings > Computer Use > Admin helper, CLI `bdcoder admin-helper on|off|status`. Not yet turned on live (auto mode blocked the install step; the owner turns it on). test/admin-helper-test.cjs.
- Todo for small tasks too (owner's rule): prompt + todowrite description say every task that changes files or runs commands gets a list; todo-guard reminds after 2 work calls (was 4).
- More, 2026-12-17 (not released): Auto closes any app without asking (auto.js PROTECTED_PROCESS now only the system's own parts, security software and BDCoder; the prompt says to name what is closed in one line). Task list sits higher and opens narrow and tall. The chat follows the agent on any change (MutationObserver) and only the user's own move up (wheel, keys, scroll bar, touch) stops it. Code blocks get an icon-only Copy button (markdown.js, also synced to the VS Code panel). Sidebar Filter (sort folders, hide empty ones) and Search (every chat and folder) work. Computer Use screenshots are always the whole screen, taskbar included (helper.ps1 `full`). Themes Carbon and Mist; the Appearance theme list previews each theme live while the mouse moves down it, a click keeps it. webfetch: a 401/403/429/503 or bot-check page is opened and read in the built-in browser (engine.browserCreateTab/Evaluate), with advice where there is no browser. Tests: composer-layout-test, webfetch-browser-test.

## 38. Release 0.3.41 — cleaner UI, folder trust, close any app, full-screen Computer Use

- Everything in §37 (A fixed, B done) and the items listed after it ships in 0.3.41: Claude-style composer and messages, Copy on code, task list and auto-follow, sidebar Filter/Search, Carbon/Mist with live theme preview (Obsidian removed), folder trust on adding a folder, close any app in Auto, stop_program + optional Admin helper, todo for small tasks, full-screen Computer Use screenshots, browser fallback for blocked pages.
- Shipped in 0.3.41.

## 39. Next (2026-12-18, not released)

Done in source after 0.3.41: folder list backup (~/.bdcoder/workspaces-backup.json, restored when the app storage is lost, e.g. right after an update), simple composer (folder/branch/model under the box, Effort and Style in the model menu, permission mode in the box, box starts one line and grows to a limit), context ring always shown in place of the INSERT tag (NORMAL still shows in Vim), theme Jet Black, sidebar edge through the title bar, pictures open large on click (chat and box), Rewind to here under every user message (code undo under the latest one).

### Tools to add (owner approved the plan; checked against the real tool list)
1. Test runner (run_tests): runs the project's tests (npm/jest/vitest/node --test, pytest, go test, cargo test) and returns pass/fail counts and each failure with file, line and message, short. Faster fix loop.
2. Document reader: read gives text for .docx / .xlsx (zip + XML, no new dependency) and plain-text PDFs; read shows .png/.jpg/.gif/.webp files to the model as pictures.
3. HTTP request (http_request): any method, headers, JSON/text body, timeout; returns status, headers and body (trimmed). Same permission rules as webfetch plus asking for non-GET to non-local hosts.
Not now: structured git (bash git is enough), database (needs drivers = new dependency), semantic search (embedding cost), debugger, deploy/docker/audit tools (bash CLIs cover them), visual regression (later, on browser screenshots).
All of these go to the app and the CLI (shared core/tools).
- DONE 2026-12-18 (not released): core/tools/devtools.js (run_tests: npm/jest/vitest/node --test incl. the newer spec output, pytest, go, cargo; http_request: GET/HEAD/OPTIONS and anything to localhost run, other sends ask in Auto), core/tools/docs.js (docx/xlsx/pptx via a small ZIP reader, text PDFs; read shows .png/.jpg/.gif/.webp as a picture, loop.js treats it like a screenshot). test/devtools-test.cjs.

### UI polish list from a review (15 points; check each in code, demo first, build on the owner's yes)
P0: chat auto-titles + rename + no empty chats; short placeholder "Ask BDCoder…"; model chip shows only the model name, effort labelled; idle icons get tooltips / hidden when idle; send button grey when empty, orange when ready, Stop while running.
P1: one timestamp format on every chat row; clear sidebar levels (section, project, chat, strong active bar); same "Show more" rule for every folder; title bar: app buttons apart from window buttons, same size/colour, red close hover; thin scrollbars shown on hover; lighter inline code; Bengali font + line-height 1.7.
P2: bigger settings gear / open settings from the avatar row; message actions on hover with keyboard access; muted text contrast AA; one 4/8px spacing scale.
- DONE 2026-12-18 (owner: "সব বসাও", not released): core/title.js chat names (greeting/filler left out, max 6 words, no model call); one time format via relDay + chatTime (the open folder read only time.updated, so it showed no time); empty New session chats hidden unless open; Show more (4 rows) in every folder; placeholder "Ask BDCoder…" with the @ / $ # hints while focused; model button shows the model name (provider kept in a hidden span + tooltip, label text unchanged for tests); send grey while the box is empty; accent bar on the open chat; window buttons drawn as SVG with a divider; 6px scrollbars on hover; light inline code; Nirmala UI for Bangla + line-height 1.7; bigger gear. Skipped: contrast (already AA), spacing scale (large, later), assistant message actions (later).
- Shipped in 0.3.42 (everything in §39 marked done, plus the title bar line following the Settings menu).

## 40. Voice like Claude (2026-12-19)

- The mic sits just left of Send; while listening a sound wave (real mic level) and a Stop button take its place; Stop keeps the words in the box. Send while listening or finishing waits for the last words (max 8 s), then nothing more is written into the box (late live guesses are ignored after Stop). The mic API key shows masked like Model settings, the eye reveals and hides it (voiceEndpointKey). test: composer-layout-test, voice-endpoint-test.
- Shipped in 0.3.43.

## 41. Release 0.3.44 — taskbar icon

- The frameless window now uses the real app icon; the transparent title-bar icon (from the framed days, 0.3.6) left a blank white icon in the taskbar and Alt+Tab. Owner's PC: the Start menu shortcut had an empty icon path and the Desktop one pointed at the removed vibe-core folder; both repointed to bdcoder-ai\BDCoder AI.exe (AppUserModelID electron.app.BDCoder AI kept). Shipped in 0.3.44.

## 42. Icon identity, chats as files, messages in the middle of work (2026-12-23, shipped in 0.3.45)

- Blank taskbar / Start menu icon, the real cause: no AppUserModelID was set, so Electron made up "electron.app.BDCoder AI" with a random toast id per run and wrote both into the Start menu shortcut at the first notification, without an icon; Windows then cached the blank page for that id. electron/shortcut-identity.cjs: fixed ids (ai.bdcoder.app + toast CLSID) before any window, own shortcuts repaired at start only when something differs, icon copied to <userData>/icon. Installed app only (never dev or BDCODER_USER_DATA copies). 0.3.44 had fixed only the window icon.
- Chats as files: right-click a chat = Export / Import, a free spot of the sidebar = Import, several picked chats go into one file. core/session-file.js is shared with `bdcoder session export / import`. No secrets, permission rules or full access in the file; an import always adds a new chat.
- A message during work (core/agent/midrun.js): every one carries an agent-only note with the run's earlier requests (do both, say you saw it); a shell command still in front after 3 s moves to the background so the message is read.
- Open: a real terminal panel (run any AI CLI such as Claude Code, Codex, Gemini in it) needs node-pty + @xterm/xterm = new dependencies, waits for the owner's yes. The "Terminal font" / "Integrated terminal shell" rows in Settings do nothing today.

## 43. Interface design like a designer, several chats at once (2026-12-23, shipped in 0.3.45)

- design_guide (core/knowledge/design/*.md, own words: core + app / site / desktop / bangla) loads only for interface work. design_check (core/design/page.js + audit.js) opens a local .html or a localhost app in a hidden Edge/Chrome/Brave/Chromium with a throw-away profile (DevTools connection, no dependency), returns desktop + phone in one picture and a measured list (contrast, cut text, targets, script errors, Bangla line height, blank boxes, generic look). It works for models that cannot see pictures too. Only the project's own web files are served; internet addresses are refused. CLI outside the app needs Node 22+.
- design-guard.js: changed the look and did not look = one note before finishing; must-fix faults left = one more. Off: BDCODER_DESIGN_GUARD=off. verify-guard now also reads run_tests results.
- Compared with the same prompt and model before/after: agnes-2.5-flash 13 must-fix faults -> 0 (it checked 4 times by itself); deepseek-v4.1-flash 9 kinds -> 2 (cut short by a provider stall).
- Several chats ran in parallel already (engine runs are per session). New: another chat that waits for a permission or an answer shows "Needs you" on its row and notifies once; a chat that finished shows a green dot until opened (renderer/chat-marks.js).

## 44. Free models: the Railway host is gone (2026-12-23, shipped in 0.3.45)

- https://vibecoder-website-production.up.railway.app answers "Application not found", so "BDCoder AI" free models failed for every user up to 0.3.44 (old versions ignore a website that names itself as gateway: only an update fixes them). The default gateway is now the website; a separate gateway that is down falls back to the website; saved profiles are moved on read (app and CLI). The old host is removed from the allow-list, because anyone could claim the name and receive tokens.
- Through the website (Render) only Auto and Agnes 3.0 Flash answer; every Kilo model gives 503 there while the same models answer directly from a home connection without a key. Likely the shared server address is limited. Next: a free Kilo account key as KILO_API_KEY on Render (owner enters it), then test the list again.
- NOT FIXED YET for real work: Render puts a web firewall in front of the website that answers 403 "Blocked" (HTML page) to any request body with shell or script text (curl ..., /etc/passwd, <script>, rm -rf). Every real agent prompt has such text, so only small test messages get through. Tested 2026-12-23: plain, stream, tools and 40 KB prompts pass, a prompt with shell examples is blocked. The gateway needs its own host without that filter (as Railway was): run website/server.mjs there with the same database, set PROVIDER_GATEWAY_URL on the website and DEFAULT_GATEWAY_URL in electron/bdcoder-account.cjs, then test with a real `bdcoder run -m vibecoder/vibecoder/free`, never only with "ok".

## 45. Heavier look: rounded panel on a dark frame (2026-12-23, shipped in 0.3.45)

- renderer/frame.css, loaded last: title bar and sidebar are one frame, the chat / Settings / side panels lie on it as rounded bordered panels (12px), so the sidebar line no longer runs up through the title bar. Medium type weight with bundled fonts (renderer/fonts: Inter and Noto Sans Bengali, SIL OFL, licences included; "Inter" was named in skin.css all along but never shipped). Checked in all 12 themes, Settings and the side panel.

## 46. Free models work again, straight from the user's computer (shipped in 0.3.46)

- core/llm/free-gateway.js. Order: DIRECT (this computer -> the free upstream, no key), RELAY (owner's VPS, website repo website/relay.mjs), WEBSITE. The website only checks the sign-in and counts (/v1/relay/start, /v1/relay/finish); it never sees the conversation and the app token never goes to the upstream.
- Auto leaves a model that is silent for 9 s (tried last for 10 minutes) or busy (1 minute).
- Checked with real `bdcoder run` jobs (read, edit, run a test), several at once: 13-19 s with a chosen model, about 40 s with Auto; no VPS use. The VPS is an instabox free machine that sleeps, so it is only a backup.
- Open: Agnes needs its key, which lives on the website, whose host refuses real agent prompts. The user gets a clear message.

## 47. Notes from split-off chats scroll up with the chat (shipped in 0.3.46)

- A redraw (end of every run) used to append the "New session finished" cards at the end, so they stayed at the bottom for good. Messages now carry `sentAt` / `dataset.when`; a card is put where its note came (sidebar-groups.js placeFor).
- Engine._watchSide: any later run in a split-off chat reports to the chat it came from (side.working, side.finished with again: true); the card returns to the bottom then. One note per chat is kept, the latest. CLI prints the same.

## 48. BDCoder finds the real cause of a slow, heavy or unsmooth program (shipped in 0.3.47)

- core/knowledge/diagnose (core, pc, smooth, weight): measure first, find each part's share, compare fixes with numbers, prove it, tell the user in plain words. Written from the work on BD All-in-One Tools 2.5.12.
- core/tools/diagnose.js: diagnose_guide (the pages) and usage_watch (which program uses the CPU over 4-90 seconds, reads only; Windows, Linux, macOS). App and CLI. Prompt section "Slow, heavy or not smooth".

## 49. Split view: two chats side by side in one window (shipped in 0.3.47)

- The right half is the app's own page again in a <webview> (electron/pane.cjs: one-time ticket, only that page gets the preload). renderer/pane-mode.js gives it its own open folder and model; renderer/split-view.js owns the split; backend.cjs keeps folder, chat, model and picked files per half (AsyncLocalStorage, `view`).
- Open: title bar button, Ctrl+\, right-click "Open side by side", or drag a chat from the list. The half used last gets the next chat or New task; a chat is never open in both. Settings, browser and side panels always open in the left page.
- Each chat now remembers its exact model (session.modelPick, Engine._sessionTarget), so two chats on one provider no longer change each other's model. App and CLI use the same engine; the split itself is app only.
- Second page: about 70 MB, only while the split is open.

## 50. VS Code panel brought up to the app (shipped in 0.3.48)

- One message box (＋, mic, round Send / Stop), quiet line under it, own menus; Rewind to here and file undo / redo; pictures in the chat and a viewer; export / import; sound wave while listening. Colours still come only from the VS Code theme.
- core/bridge/agent.js: agent.rewind, changes, undo, export, import, voice levels; user items carry id and images. An older engine answers "Unknown method": the panel says to update the app.
- core/voice-windows.js: Windows records with its own waveIn through PowerShell, so /voice in the CLI and the VS Code mic need no sox or ffmpeg. The microphone is found and the code compiles; the owner tried a real recording on 2026-12-25 and it works.
- The .vsix is attached to every release since 0.3.48.

## 51. VS Code panel in Restricted Mode (extension 0.3.1, shipped in 0.3.49)

- VS Code switched the extension off in folders that are not trusted, so it looked like it was not installed. It now declares "limited" support: the icon, a note and a trust button show; no engine, connection, file or setting is used until the folder is trusted, then the chat opens in the same view (lib/trust.js).

## 52. No blind rewrites of a file that is fine (shipped in 0.3.50)

- Seen with a free model (DeepSeek-V4-Flash, 2026-12-27): it believed its own clean file was garbled and wrote it three times. The saved chat and the request sent back were both clean.
- core/tools/files.js: write reads the file back and says "exactly the content you sent" with the line count; a second write right after the first, without a look in between, gets a note that the first one was fine. One line in the system prompt says the same. It never blocks a write.

## 53. Command output no longer gets lost on Windows (shipped in 0.3.50)

- Our own fault, not the model's: core/jobs.js ended PowerShell with "exit", which stops it before a table (Get-Item | Select-Object, Get-ChildItem) is printed. The model was told "no output". Now the exit code is set with $host.SetShouldExit and everything is printed first.
- "program 2>&1" was reported as failed when a good program wrote to stderr (PyInstaller builds). It now counts as failed only when the program's own exit code is not 0.
- A hint for \" inside a PowerShell command. Test: test/shell-output-test.cjs.

## 54. The thinking clock stops when the answer begins (extension 0.3.2, shipped in 0.3.50)

- The app kept counting "Thinking 54s" while the model was already writing: electron/backend.cjs only ended the thought at a tool call or at the end of the run. It now ends with the first real text. Thinking again after text gets its own row below it.
- VS Code already stopped at text; it now also stops when the model starts writing a tool call (tool.draft).

## 55. Long texts fold, selecting stays in the chat (shipped in 0.3.50)

- renderer/long-text.js: a long message of the user (over 14 shown lines) and a long code block in an answer (over 20 lines) fold with Show more / Show less. Copy always takes everything. A block stays open while the model writes it. App only; the VS Code panel does not have it yet.
- Dragging a selection down over the message box selected its buttons and pushed the page up, when the window lost focus during the drag. renderer/chat-select.js now keeps the selection inside the chat; buttons and labels around the box are never selectable.
- Text can be selected while the model writes: the chat stops following, the bubble being written keeps the selection through each redraw (markdown.js keepSelection), and the redraw at the end of a run waits (vibeAfterSelect). It follows again when nothing is selected.
- Step text is a little larger and clearer, less empty space under the user's message.

## 56. A shell is really stopped (shipped in 0.3.50)

- The agent had no tool to end its own background shell. It killed only the program inside, the shell's script started it again, and it told the user "killed". New tool shellStop (app, CLI, VS Code: same engine) ends the shell with its whole tree and checks that it is gone. A kill command that leaves a background shell running now gets a note saying so. Test: test/shell-stop-test.cjs.

## 57. Thinking on one line, with a light (shipped in 0.3.50)

- While the model thinks, its text runs on one line: it fills from the left, then glides left as new words come in on the right (chat.js thoughtLinePush). A click opens the whole text below; the setting Thinking > collapse off keeps it open as before.
- The orange light over "Thinking" moves two layers only (no repaint): 60 frames a second measured with about 60 words a second. App only; the VS Code panel keeps its own three-line box.

## 58. Live previews in the chat: show_visual (shipped in 0.3.50)

- The agent can show a small live example (HTML, CSS, SVG, JavaScript) in the chat. core/visual.js holds the frame page, its CSP, the check of the code (outside files, cut off code, script errors go back to the model) and the saved copy.
- Closed frame: own address bdcoder-visual://frame/, sandbox without same-origin, no network, no storage, no preload. renderer/visual-card.js draws the card; a frame lives only near the screen, and one that never answers is stopped after 8 seconds.
- askChat('...') in a preview puts text in the message box after the user's own click; it never sends.
- CLI and VS Code: the same tool saves an .html file beside the chat's output (removed with the chat) and gives its path. Tests: test/visual-test.cjs.
- Not tried yet with a real free model.

## 59. BDCoder's own notice instead of the Windows toast (shipped in 0.3.51)

- electron/notice.cjs: a slim card (316 x 68 window, chosen by the owner) at the bottom right of the screen the mouse is on. It never takes the focus, one card at a time, click opens the chat, the mouse on it stops its clock. Green done, orange needs you, red error.
- Results of scheduled runs wait on screen until the user is back at the computer (they no longer go to the Windows notification centre).
- Windows only; macOS and Linux keep the system notification. If the card cannot open, the system toast is used. A game in exclusive fullscreen may cover it; the chime still plays.
- Tests: test/notice-test.cjs.

## 60. The update arrow (shipped in 0.3.51)

- renderer/update-button.js: a small orange arrow beside the settings button, only there when a new version is out. One click downloads (ring), installs and opens the app again. It waits while a run is active or the user types; nothing is installed without the click. Settings > App Updates is unchanged.
- updater.cjs gives `busy` in its status and in a refused install. Tests: test/update-button-test.cjs. The real download, install and restart can only be seen with the release after the one that brings the arrow.
- show_visual was used by a real free model (agnes-2.5-flash) and worked. Its description now says: do not repeat the title inside, write labels in the user's own script.
- The system prompt now also asks for the proper script (Bangla in Bangla letters) and plain, correct sentences. Not measured yet with real models.

## 61. BDCoder on the phone, same Wi-Fi (shipped in 0.3.51)

- core/remote/: secure.js (one-time code or device key + ephemeral ECDH, AES-256-GCM, counters), qr.js (own QR encoder), server.js (port 41934 TCP and UDP, state in ~/.bdcoder/remote.json). It reuses the editor bridge's agent.* methods, only those in CHAT_METHODS and only for projects in the sidebar. Off by default; stays on once turned on.
- Work started from the phone belongs to the engine: it goes on when the phone leaves. The computer is kept awake while the phone remote is on. Both sides see each other's messages live (event prompt.sent).
- Settings > Phone (app), `bdcoder remote` (CLI), BDCoder Settings > Phone (VS Code).
- mobile/: the Android app BDCoder Remote. The chat is drawn by the same code as the VS Code panel (render.js, thought-line.js, long-text.js, visual-card.js, parts.css), copied at build time. assets/preview.html is written by mobile/sync.cjs. Kotlin does scanning, speech, finding the computer, notifications. window.BDNative needs a key that only the app's own page gets, because Android shows it to preview frames too.
- .github/workflows/phone-app.yml builds the APK (branch phone-app or by hand) and walks through it on Android emulators against the real engine (mobile/check/).
- Not known if tried: the camera scan (or the typed code). Not checked: Bangla speech and finding the computer by itself in a real Wi-Fi.
- The APK is its own pre-release, never on the desktop release: push master, then tag phone-v<mobile/version.txt, its own number, one patch up each time> and push the tag. The workflow builds, signs, walks through it (walk.cjs = test APK, signed.cjs = the signed one) and publishes BDCoder-Remote-<version>.apk. The website's Products page picks up the newest phone-v release by itself. Key: C:\Users\farhan\VibeCoderAI-secrets\bdcoder-remote-android and GitHub secrets PHONE_SIGNING_*; never replace it. It stays a test version until the owner has tried it on a real phone.
- 0.3.52 of the phone app (owner: "like the Claude app on the phone"): it opens straight in the chat that is working, else the last used one; all projects and chats are in a list at the left (button or swipe), an orange dot marks what works. No project or chat pages any more. The owner paired a real phone with the app on 2026-12-28 and it works.
- Tests: test/remote-test.cjs.

## 62. The VS Code panel catches up (extension 0.3.3, shipped in 0.3.51)

- One-line thinking, folding of long texts and live previews now work in the panel as in the app, from the same files (synced by scripts/build-vsix.cjs). Previews run in a page served on 127.0.0.1 (lib/visual-frame.js).
- Rule from the owner: what the Windows app gets, the CLI, VS Code, Mac, Linux and the phone get in the same round.

## 63. The tray icon shows what is going on (shipped in 0.3.51)

- electron/tray-look.cjs: in colour while the window is open, light grey when hidden and idle, in colour with an orange dot while the agent works hidden. Chosen by the owner from a demo. Windows, macOS and Linux. Tests: test/tray-look-test.cjs.

## 64. Small agent faults found in real chats (shipped in 0.3.52)

Found by reading the failed steps in the owner's own chats, 2026-12-30.

- A command that leaves a server behind (`adb start-server`) looked busy for ever and shellStop failed: `close` only comes when nobody holds the output. core/jobs.js now also listens to `exit`; after 4 s of silence (0.5 s after a stop) the shell is over (`leftRunning`). The server's pipes stay open and are read on, so it does not break.
- PowerShell prints one table layout per run, so the second list of a command came out as blank lines and the agent believed there was nothing. core/ps-output.js prints each such list by itself; anything it does not clearly understand stays untouched.
- A quiet lookup (`-ErrorAction SilentlyContinue`) that finds nothing at the end of a command is exit 0, not 1. Not with `&&`, where an earlier step may have failed.
- Tool arguments that miss only the last `}` are repaired, never when the output limit cut the call.
- Changing an unread file is still refused, but the refusal brings the file (up to 24,000 bytes, read permission asked, never key files), so the next try works.
- Input to an ended shell says how it ended and shows its last output. subagentStop with a shell id points to shellStop.
- The first letters of an answer wait up to 0.3 s, so a thought in between no longer cuts it ("H" / "oudini").
- Tests: test/shell-left-running-test.cjs, test/ps-output-test.cjs.

## 65. Where the agent lost the thread in real chats (shipped in 0.3.52)

Found by reading all saved chats of the owner (443 final answers), 2026-12-30.

- A shortened chat could lose the goal: the fallback summary took the app's own reminder ("# Task list still open") as the user's objective, and listed "[Old tool output cleared ...]" as blockers. App notes are now skipped, an older checkpoint's goal is carried on, and the last 8 wishes are kept. For the summary model, app notes are marked as such.
- The summary model got 30 s of silence and then the rule-made summary was used. On a very long chat it is now asked once more with 24,000 tokens first.
- core/agent/speech-guard.js: a reply that only announces work ("now I am looking at ...") without a tool call is sent back once per run; 10 silent steps, or 4 minutes, bring a reminder to say one short line (seen: 69 steps, 23 minutes, no word). Off: BDCODER_SPEECH_GUARD=off.
- The open-list reminder is not sent while the agent's own background command runs and it says it waits (about half of 45 reminders in one chat, each a whole request).
- repeat-guard.js also sees the same one or two long sentences repeated (sentenceLoop): asked again once with a hint, then cut.
- Not measured with a real free model yet. Tests: test/speech-guard-test.cjs.

## 66. A reply cut off by the provider goes on by itself (shipped in 0.3.52)

- Seen in the owner's chats with several providers: the reply stops in the middle of a word and the run counts as finished. The adapters said "stop" even when the stream just closed. They now say `cut` when no ending came (no finish_reason/[DONE], message_stop/stop_reason, response.completed), and /responses reports `length` for response.incomplete.
- core/agent/cutoff.js + loop.js: on `length`, on `cut` with an open sentence, on a connection error after the first words, or when a "finished" text clearly breaks off (open Bangla letter, open bracket), the rest is asked for in the same step, up to 4 parts, joined without the words the model repeats. One bubble on every screen, one saved message.
- If the rest cannot be fetched, the text stays and a notice says so. A tool call cut in the middle is never completed by guesswork.
- Tests: test/cutoff-test.cjs (real HTTP, all three formats). Not seen yet with a real provider.

## 67. Long chats stay light, waits do not block, search has a second way (shipped in 0.3.52)

Measured over the owner's chats: 180,000 tokens per step on average, up to 870,000; 101 waiting commands (1 h 40 min); 5 of 14 web searches failed.

- core/agent/lean-history.js: tool results far back are sent with their start and end only (newest ~24,000 tokens whole; the border moves in 24,000 steps because of the prompt cache). Request only, the saved chat never changes. Calls, the user's words, skills and guides stay whole.
- core/agent/focus.js: past `compaction.softLimit` (160,000; 0 = off; VS Code settings or config.json) the model gets a summary of the older part + the current request + the newest steps. **The saved chat stays complete**, unlike a checkpoint (compaction.js), which still runs only near the model's own limit. After a rewind the summary no longer fits (fingerprint) and is ignored. If no good summary comes, the run goes on and tries again 25 steps later.
- A command that only waits (sleep loop, or 60 s and more of sleep) moves to the background after 45 s and wakes the agent when it ends. Not for helpers and one-shot `bdcoder run`: nobody would wake them.
- websearch: when DuckDuckGo refuses (its human check is never bypassed), a backend with a saved key is used, else the public search services of Stack Overflow, GitHub, Wikipedia and Hacker News, with a note that this is not the whole web.
- One to three letters at the start of an answer wait up to 2.5 s for the rest (seen: "এ" / "কটাই").
- Tests: test/long-chat-test.cjs. Simulated on the saved chats; not measured with a real free model yet.

## 68. Understand first, and no promise without a look (shipped in 0.3.53)

Found in the owner's chats, 2026-12-31: an .exe was asked for and a .dll delivered; "it works now" after a mere build was answered with "it does not".

- core/agent/understand.js: a long wish gets an agent-only note (say in one line what you understood, ask only when two readings give different results); "you got it wrong" (Bangla, Latin-letter Bangla, English) gets a stronger one; the first file changed without a word brings a reminder in the tool result. Nothing is blocked. Not for helpers. Off: BDCODER_UNDERSTAND_GUARD=off.
- core/agent/claim-guard.js: when the answer says it works or is fixed, but since the last change there was only a build, only the agent's own small test program, or nothing, it is sent back once: try it, or say plainly that it was not tried. An answer that says so already is left alone. session.unproven keeps this for the run that a background build wakes. Off: BDCODER_VERIFY_GUARD=off.
- verify-guard.js: g++ and clang++ now count as a build, Test-Path no longer counts as a check, tools named browser.x count as a look.
- prompt.js: "# Understand first", and "compiled is not tried".
- On the saved chats: 6 corrections found, 133 of 605 messages get the first note, 8 of 446 final answers would have been sent back. Not measured with a real free model yet. Tests: test/understand-claim-test.cjs.

## 69. Weaker models work better, and a chat is compacted at a share you choose (shipped in 0.3.53)

Measured on the owner's chats (mostly DeepSeek and Agnes): DeepSeek fails 6% of its tool calls, Agnes 12%. The hands are fine; the habits and our own tool output were the problem.

- After "it still does not work" the agent often patched again on the next guess. understand.js: kind "again" (only after work was done in the chat) asks for evidence first, counts the reports, and reminds once when code is changed without a run or a log.
- prompt.js modelHints: Agnes, MiMo, Nemotron and every unknown or free gateway model got no notes at all. They now get the DeepSeek block, with new lines: several calls in one reply (87% of the steps held one call), grep/read instead of the shell, no guessed facts, name the proof before a fix.
- ps-output.js: plainErrors drops PowerShell's own six lines around a program's stderr (NativeCommandError, 95 results); hereDocs turns `python - <<'PY'` into a here-string pipe; a last search without a match says "found nothing" instead of a bare exit code 1.
- compaction.percent (20-95, 0 = automatic): buttons in the app's and the VS Code panel's context box, VS Code setting, `bdcoder config set compaction.percent 60`. It goes before softLimit. The ring's tooltip says how much is left until then. The saved chat stays complete.
- VS Code extension 0.3.5 is built (ide/vscode/bdcoder-tether-0.3.5.vsix, not in git); went out with 0.3.53.
- Not measured with a real free model yet, and the new buttons were not looked at inside a real VS Code. Tests: test/weak-model-test.cjs, long-chat-test.cjs, vscode-context-ring-test.cjs.

## 70. Steps that blend into the chat, soft black themes (2026-12-31, approved by the owner 2027-01-01, shipped in 0.3.53)

- `renderer/step-words.js` (app, VS Code panel, phone): the part of a command that does the work (`cd …;` and `$py="…"` in front are left out of the row, the full command is the tooltip and the first thing a click opens), short times, exit codes, one summary line "Edited a.js · Ran 3 commands · Read 2 files".
- Rows: no icon, tick or box per step; kind and folder dim, file or command clear; only "Exit 1" / "Failed" is coloured. No "BDCoder" above the agent's words (a subagent's name still shows).
- Compaction is a thin line with "Compacted"; a click opens the summary. Failure or over budget still opens by itself. The VS Code panel now shows it too, from `compaction.end`.
- AMOLED is pure black including the chat panel (`frame.css`, owner's choice from two pictures); Jet keeps the slightly raised panel. Both: softer white, grey sidebar, weight 400 instead of 450. Other themes keep their colours.
- Checked in a separate copy of the app (AMOLED, Jet, light; finished and running turn) and on the panel's own page outside VS Code. Not tried inside a real VS Code or on the phone.

## 71. What was read is not forgotten, quiet shells show their log (shipped in 0.3.53)

Seen in the owner's chat, 2027-01-01: make_ext4fs crashed; "empty dirs crash make_ext4fs" stood in a script the agent had read twice. It searched elsewhere, dropped the test and did not say so.

- core/agent/recall.js noteFor: when a command breaks, comments in files read in this chat and the user's own words that name the broken program next to a reason or rule are added to the result (up to 3, with file and line; not again for 60 messages). Never the agent's own guesses, never plain code. Also for a background shell that failed. Off: BDCODER_RECALL=off.
- createAttemptWatch: a test that crashed and never ran through, and the final answer is silent about it: asked once to finish it or say it. Only real crashes; "any exit code" gave 3 false alarms out of 3 on the saved chats.
- shell.js quietNote: a shell whose output is empty because its script writes a log (boot.ps1 -Log boot.log) now shows that log's last lines in shellOutput, in the live snapshot and in the result. Only inside the work folder, only when written since the command started.
- prompt.js notes for weaker models: recall what was read about a program that crashed; only Bangla and Latin letters in Bangla text (seen: Arabic letters inside a Bangla word).
- On the saved chats: 285 broken commands, the note appears on 3, including the case above: rare, but right when it comes. A first, looser rule matched 25 with mostly useless lines. Not measured with a real free model. Tests: test/recall-test.cjs.

- Fault in 0.3.53, found by the owner the same night: the live thought's one moving line had no room (the row was as wide as its content, line width 0). Fixed in polish.css on master, goes out with 0.3.54. **The owner wants this one line kept in every redesign.** VS Code panel and phone were not affected by that rule.

## 72. A damaged picture no longer blocks a chat (shipped in 0.3.54)

Seen in the owner's chat, 2027-01-01: "adb exec-out screencap -p > shot.png" in Windows PowerShell rewrites the bytes as text. The file was read as a picture, the run stopped there, and every retry sent the same broken picture again. The exact provider error was not saved.

- core/llm/image-check.js: clean() leaves damaged pictures out of each request (the saved chat stays as it is, so a stuck chat works again) and sends a JPEG named .png as JPEG. When the provider refuses a picture (400/413/415/422 about an image), the pictures in the chat are marked and the step is asked once more without them.
- read refuses a damaged picture and says why, with the right adb way; a command that sends a picture, zip, apk ... through ">" gets a note that the file is damaged (shell.js binaryNote).
- Rewind works while a failed message is being retried (the retry is stopped first). A message sent during work gets its edit and rewind buttons as soon as it is in the chat; before, only after the chat was opened again.
- Tests: test/broken-picture-test.cjs.
- The real answer, seen later the same day: HTTP 404 "No endpoints found that support image input". The provider serves a picture model without pictures, whatever the model's own entry says. image-check.js remembers such a provider + model for a week (<data>/no-pictures.json), leaves all pictures out for it, and the model list drops its Vision badge; other providers of the same model still get the pictures.
- Model list: a model's own image entry decides over its provider's default, as in the engine.
- Rewind: the words are back in the box at once. Measured on a copy of a 1100-message chat: 1364 ms before, 34 ms now; only the dropped messages are taken off the screen instead of drawing the whole chat again.

## 73. One straight line beside the steps (shipped in 0.3.54)

Approved by the owner from a before/after picture, 2027-01-01. The line beside the steps no longer breaks at the agent's words; words and steps start on the same edge, rows are evenly spaced, and "Resuming where it stopped..." is a row on the same line. App: renderer/polish.css; VS Code panel: same spacing (its line was unbroken already); the phone has no line, nothing to change.

## 74. Thoughts stay in the chat (on master, goes out with the next release)

Found by the owner, 2027-01-01: every thought was gone from a finished turn. The chat is drawn again from the saved file after each turn, and thoughts were never saved (0 of 629 steps in that chat, 425 of which had thinking tokens).

- core/agent/thoughts.js: each step's thinking is saved as `message.thoughts` beside `parts` (at most 20,000 characters per step), so no provider request, token count or compaction sees it. App, VS Code panel and phone draw it folded as "Thought for Ns"; the CLI window shows it when /reasoning is on.
- A chat opened while the model is already thinking shows the live line from there on.
- Thoughts from before this change were never stored and cannot come back. Tests: test/thoughts-test.cjs.

## 75. A question to the user ends the turn; the window button tells the truth (on master, goes out with the next release)

Found by the owner, 2027-01-01.

- After "tell me which way to go" the agent went on by itself: the note about open task-list items woke it. todo-guard.js now stays quiet when the reply ends by asking the user (speech-guard.js asksUser: a question, a choice, a permission, "test it and tell me"). On the 72 times this note appears in the saved chats: 25 now stay stopped, 47 ("I will report when it is done", nothing asked) go on as before.
- The title strip's button said "Maximize" on a window that was already full, so a click made it smaller. It now asks the real state at the start and after every size change. Measured: the window opens full from a normal start, tray, restore and after Computer Use; starting minimized did not and now does; a second side panel begin no longer overwrites the saved size.

## 76. The app never speaks for the user (on master, goes out with the next release)

Found while reading the owner's chat of 2027-01-01. With open task-list items and the window in the background, the app sent "Continue automatically ... do not wait for confirmation, finish every pending item". The agentOnly mark was lost in electron/backend.cjs, so the model read it as the user's own order, 3 seconds after it had asked the user for permission. 10 times in the saved chats, twice that day.

- The mark reaches the engine now; the note says it comes from the app and gives no permission.
- It is not sent when the agent's last reply asks the user something; the user gets a notification instead. Tests: test/auto-continue-test.cjs.

## 77. Faults of the agent in the chat of 2027-01-01 (on master, goes out with the next release)

- Auto access asks before it deletes what was there before the chat (core/perm/deletes.js). It follows variables, `cd`, lists and nested shells. Without a question: scratch, caches and build folders, logs, files the agent wrote in this chat, files git can bring back. App data on a phone or emulator asks. Full access and "Ask before changes" stay as they were (the owner's wish).
- core/agent/honest-guard.js: a cause named as found is a fact only with proof, and a changed cause is put beside the earlier ones; nearly the same sentence three times; stray Korean, Hindi, Arabic words (a closing answer is written again once). Off with BDCODER_HONEST_GUARD=off.
- Shell on Windows: no more wrong advice about grep or /dev/null inside `adb shell "..."`; `python - <<'EOF'` and `node - <<'EOF'` run.
- A list of what is left is no ending when the agent can do it itself; before a big download it looks whether the computer already has it.
- Tests: auto-delete-test, honest-guard-test. Replayed read-only on all saved chats (6018 steps, 3296 commands): the deletion of that night is caught.
