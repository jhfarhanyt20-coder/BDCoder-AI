# BDCoder AI — Project Rules (read this first)

Last updated: 2026-11-30
Current release: **0.3.30** (tag `v0.3.30`, commit `b91f6cd`, run `46495045817`, published 2026-12-01; all four assets by `github-actions[bot]`, `latest.yml` = 0.3.30; website `cd49cdf`) — one provider lists its chat, video and audio
models together and the picked model chooses its endpoint by itself; a video / audio model picked in the composer
makes the file from the message; Agnes video live-tested (mode + busy retry); ElevenLabs preset; no more
"Unknown model profile group". Details: HARNESS_TODO.md section 21.
Previous: 0.3.29 (`c4f91cf`, run `46475498113`, complete and bot-uploaded) — video and audio provider formats and tools.
Previous: 0.3.28 (`ae57245`, run `46439996172`, complete and bot-uploaded) — Full Access never prompts, Claude thinking
summaries, steadier chat, .bat/.ini highlighting.
Previous: 0.3.27 (`660edc5`, run `45992858217`, complete and bot-uploaded) — BDCoder AI rebrand; technical IDs kept
(appId `ai.vibecoder.app`, package `vibe-core`, provider id `vibecoder`, User-Agent `BDCoderAI/<ver>`).
Previous: 0.3.26 (`9204481`, run `45611178814`, complete and bot-uploaded).
Previous: 0.3.25 (`56f7843`, run `45433400354`, complete and bot-uploaded).
Before that: 0.3.24 (`9229f7e`, run `45167261565`, complete and bot-uploaded).
Previous: 0.3.23 (`a89caf9`, run `45154487271`, also complete and bot-uploaded).
Resolved: the blockmap gap of 0.3.13 (differential updates work again since 0.3.14).

Release history notes (so a fresh session does not misread the feed):
- **0.3.21 has a tag but no GitHub Release.** Tag `v0.3.21` (commit `bdac845`) exists;
  its workflow run `45032801303` failed on 2026-11-22 in the test step (two new tests
  matched `
}
` in source read from the runner's CRLF checkout), so nothing was
  published. 0.3.22 (`a52b0c8`) carries the same features with the tests fixed;
  users went 0.3.20 → 0.3.22. New tests that read source text must normalise
  `
` first.
- **0.3.15 has a tag but no GitHub Release.** Tag `v0.3.15` (commit `5c14d16`) exists;
  its workflow run `44579360831` failed on 2026-11-19, so nothing was published and
  0.3.16 followed. No patch number was skipped; users went 0.3.14 → 0.3.16.
- **0.3.17 and 0.3.18: the installer, blockmap and `latest.yml` were uploaded by hand**
  (by the repository owner's account) after electron-builder's `--publish always`
  raced, created a second release and lost the uploads. They were built locally
  from the exact tag commit with a clean tracked tree and uploaded with
  `gh release upload --clobber`; `latest.yml` matches those installers.
- **2026-11-20: duplicate release copies of 0.3.13, 0.3.14, 0.3.16, 0.3.17 and 0.3.18
  were deleted with the user's approval** after every asset was moved into the
  kept copy. The tags and one complete release per version remain. See §2.7.
- Commit `76e4b91` changed the workflow (build with `--publish never`, one `gh`
  step uploads all four assets, a verify step fails the job if one is missing).
  0.3.19 was the first release made this way and came out complete; 0.3.20 too.
BDCoder account: sign-in/account on the website (Render); AI requests through the
gateway host (Railway, `electron/bdcoder-account.cjs` `DEFAULT_GATEWAY_URL`).
Repository: https://github.com/jhfarhanyt20-coder/BDCoder-AI — **PUBLIC**
Application directory: `BDCoder-AI/`
Website: https://vibecoderai.onrender.com (private source repository
`VibeCoder-AI-Website`)
License: proprietary, all rights reserved. See `LICENSE`.

This file is the persistent contract for every future session. If a model
context limit resets, read this file and `BDCoder-AI/HARNESS_TODO.md`
before changing anything.

## 1. Non-negotiable: users must keep receiving updates

Installed apps use the auto-updater, which downloads GitHub Releases from this
same repository. Therefore:

- **Keep this repository public.** A private repository makes its release
  assets private too; the app ships no GitHub token, so every existing install
  would lose auto-update permanently.
- If source privacy is ever required, move the source to a separate private
  repository and keep this repository public **only as the release feed**.
  Never flip this repository itself to private.
- Never publish a release only as a source commit. Users receive an update only
  when a GitHub Release with the installer and `latest.yml` is published.
- **A manual update path must always exist.** The App Updates page must keep
  working when both automatic settings are off:
  1. **Check for Updates** works purely on demand;
  2. when a release is available, **Update Now** starts the download inside the
     app and never changes the saved auto-download preference;
  3. after the download, **Install & Restart** completes the update.
  Manual update means one click in the app that starts the download — never a
  detour to a website. Never ship a build where the only update path depends
  on auto-update.

## 2. Release contract

1. The version lives in `BDCoder-AI/package.json` and the two root
   entries of `BDCoder-AI/package-lock.json`. Keep them identical.
2. For every release:
   - increment **only the patch number by exactly one** (for example
     `0.3.1` → `0.3.2` → `0.3.3` → `0.3.4` → `0.3.5`). Do not skip a patch and do not bump the
     minor/major number unless the user explicitly changes this rule;
   - run `npm test` from `BDCoder-AI`;
   - commit the intended files and push `master`;
   - create tag `v<version>` on that commit and push the tag.
3. `.github/workflows/release.yml` runs only on `v*` tags. It validates that the
   tag matches `package.json`, runs `npm ci`, `npm test`, then builds with
   `electron-builder --win nsis --x64 --publish never` and packs the standalone
   CLI. One `gh release create/upload` step publishes all four assets (NSIS
   installer, `.exe.blockmap`, `latest.yml`, CLI `.tgz`) to a single release, and
   a verify step fails the job if any of them is missing. Do not go back to
   `--publish always`: it raced and created duplicate releases (0.3.17, 0.3.18).
4. The tag and the `package.json` version must match exactly. Never reuse or
   move an already published tag.
5. Do not commit when tests are red. Leave the working tree uncommitted instead.
6. After pushing a tag, verify the Actions run succeeded and that the release
   contains the `.exe`, `latest.yml`, `.blockmap` and CLI `.tgz` assets (check
   `gh release view v<version> --json assets` and that
   `releases/latest/download/latest.yml` shows the new version). A green run is
   not enough on its own.
7. Never force-push `master` and never delete a previously published release.
   The only exception so far was removing duplicate copies of the same tag
   (2026-11-20, user-approved, every asset kept); ask the user before any
   release deletion.
8. Release assets are uploaded by the workflow. A manual upload is allowed only
   to repair a release the workflow left incomplete, only with the user's OK,
   and only from a local build of the exact tag commit (clean tracked tree);
   record it in the release history notes above. If a tag's run fails, fix the
   cause and release the next patch number; never move or reuse the tag.

## 3. Repository hygiene

- Never commit: `node_modules/`, `release/`, `dist/`, `.env`, `.env.local`,
  `*.log`, `*.tmp`, and `BDCoder-AI/core/llm/http.zip` (stale).
- Never commit API keys, tokens, passwords or credentials.
- Do not add a runtime dependency unless the user explicitly approves it.
- Prefer additive changes. Do not remove or weaken an existing feature.
- Keep compatibility paths such as `.opencode`, `SKILL.md` and `plugins` only
  where removing them would break existing users. Do not surface those names
  as product branding.
- Keep the current desktop visual design unless the user gives fresh explicit
  approval for a redesign. The user approved a look-only redesign on 2026-11-07:
  the visual layer may change, the wiring may not (see 3a).
- A background shell result must never depend on an expired run queue. Persist
  its user intent, description, command, status, exit code and bounded output;
  attach it at the next safe model boundary and resume the agent when idle.
  Dependent background work must not proceed without that result.
- A running background process that asks for input (`Press any key`, Enter,
  Y/N, password/code prompts) must be surfaced to the agent before completion.
  The agent may use `shellInput` for non-secret answers, but must ask the user
  for every password, passphrase, API key or verification code.
- The terminal stream belongs to the agent, not just the UI. `shellList` and
  `shellOutput` expose live output/status, every real user prompt carries a
  bounded snapshot of running shells, and long jobs report progress. The agent
  must read that stream itself and must never ask the user to copy terminal
  output. A blocking foreground command that waits for input is moved to the
  background so the tool call can return with its output.
- Context usage keeps provider-reported reasoning/cache categories separate and
  avoids counting them once inside input/output and again as detail fields.
- The renderer CSP is `style-src 'self'`. Never add inline `style="..."` attributes
  or inline `<style>` blocks to renderer HTML; put rules in `theme.css`/`skin.css`
  and update dynamic values through element CSSOM (`el.style.width = ...`).
  Optional visual skins are separate stylesheets linked after `theme.css`.

### 3a. UI contract — look may change, wiring may not

The desktop redesign is **visual only**. These are fixed contracts:

- Keep every `id="..."` used by `renderer/app.js`, `renderer/theme.js` or the
  preload bridge. Do not rename, remove or duplicate IDs.
- Keep every event binding and every `vibe.*` / preload / IPC method name. Do
  not rename Electron channels or change their payload shape for a redesign.
- Keep the DOM structure and class names that logic queries (`querySelector`,
  `closest`, `data-*`, tool/message cards, composer controls). New wrappers are
  allowed only when they do not change a selector used by code.
- Change the look through CSS: `theme.css` variables (or a stylesheet linked
  after it), spacing, type scale, colour, radius, shadow and motion. Prefer
  additive rules; do not rewrite feature logic.
- Never use inline `style="..."` or `<style>` blocks (CSP `style-src 'self'`).
  Set dynamic values through the element's CSSOM.
- The redesign must keep `npm test` green, especially
  `test/harness-ui-regression.mjs`, `test/compaction-ui-regression.mjs`,
  `test/subagent-ui-regression.mjs` and `test/app-update-ui-regression.mjs`.
- Show the design and get approval before switching the live UI. Then apply it
  behind a separate stylesheet where possible, so reverting is one link.

The user selected the **Obsidian** direction on 2026-11-07. Its production
visual layer is `renderer/obsidian.css`, linked after the existing `skin.css`
and scoped only to `data-theme="obsidian"`. Obsidian is an additional Appearance
option; Dark, AMOLED, Light and System keep their previous CSS and behaviour.
Removing the one link removes Obsidian without changing renderer wiring or
stored user data.

**Baseline backup (never commit, never ship):**
`BDCoder-AI/renderer-backups/pre-redesign-2026-11-07/`
plus `pre-redesign-2026-11-07.zip` and `MANIFEST.txt` (SHA-256 of every file).
The folder is gitignored. Restoring a file from the backup must reproduce the
pre-redesign look and wiring exactly.

## 3a. App and CLI parity

- Whatever the desktop app's agent can do, the CLI agent (`cli/`) must also be
  able to do. Update both in the same change: engine option, saved setting,
  `vibe <command>` plus `/command`, terminal rendering, and tests. Pieces that
  rely on Electron (badges, global hotkeys) need a fallback that works without
  Electron. Not everyone runs the app.

## 4. Naming and clean-room rules

- New product code, UI text and documentation use only BDCoder
  naming: BDCoder, Pulse, Loom, Pilot, Architect, Scout, Maker, Crew,
  Playbooks, Recipes, Guardrails, Locks, Rewind, Trail, Connectors,
  Extensions, Brief.
- Do not copy another product's names, prompts, text, code or assets.
- Existing stored IDs (`build`, `plan`, `explore`, `general`) stay stable for
  backward compatibility even though their display names differ.

### 4a. Technical rename (2026-12-10, ships as 0.3.36)

One name everywhere: folder `BDCoder-AI/` (was `VibeCoderAI-live-fixed/`, moved
with `git mv`), package `bdcoder-ai` (was `vibe-core`), appId `ai.bdcoder.app`
(was `ai.vibecoder.app`), CLI `bdcoder` (was `vibe`), data `~/.bdcoder` (was
`~/.vibe`), Electron data `<appData>/bdcoder-ai` (was `vibe-core`), env
`BDCODER_*` (was `VIBE_*` / `VIBECODER_*`), User-Agent `BDCoderAI/<ver>` and
header `x-bdcoder-client`. The release feed (`publish` owner/repo
`jhfarhanyt20-coder/BDCoder-AI`) and the artifact names did not change, so old
installs still find the update.

Compatibility that must stay:
- `core/home.js` copies `~/.vibe` and `<appData>/vibe-core(-cli)` once into the
  new folders on first start (copy, never move; marker `.migrated-from-vibe.json`;
  `BDCODER_MIGRATE=off` skips it). The old folders are never deleted.
- `core/env.js` `envGet(name)` reads `BDCODER_<name>`, then `VIBE_<name>`, then
  `VIBECODER_<name>`. Read env vars through it, never `process.env.VIBE_*`.
- `cli/vibe.js` (the `vibe` command, also in the CLI package) runs the same CLI.
- `build/installer.nsh` uninstalls the old `%LOCALAPPDATA%\Programs\vibe-core`
  silently after installing (data kept) and restores the shared shortcuts.
- The VS Code extension reads Tether locks from `~/.bdcoder/ide` and the old
  `~/.vibe/ide`; it finds `bdcoder` or `vibe` on PATH and both install folders.
- Second pass (same release): the rules file is `BDCODER.md` (was `VIBE.md`);
  project briefs are `BDCODER.md`, an old `VIBE.md` is still read where no
  `BDCODER.md` exists and `project.init` never adds a second brief next to it.
  The guide tool is `bdcoder_help` (`core/tools/bdcoderhelp.js`,
  `core/knowledge/bdcoder.md`); the old name `vibecoder_help` resolves to it
  (TOOL_ALIASES) and keeps its permission rule. `docs/ENGINE.md`,
  `docs/ENGINE_SECURITY.md`, `electron/bdcoder-account.cjs`.
- Kept on purpose (public compatibility paths): project folders `.vibe/`
  (agents, recipes, mcp.json, extensions, …) in users' repositories,
  `.vibe-scratch/`, the old brief name `VIBE.md` (read only), the provider id `vibecoder`
  (saved model choices use it), the old tool name `vibecoder_help`, the renderer
  bridge `window.vibe` (also exposed as `window.bdcoder`), the SDK's
  `createVibe` (alias `createBDCoder`), the key-store prefix `vibe-dpapi-v1:`.

## 5. Architecture map

- `core/harness/` — Locks, Trail, Loom, Guardrails, Actions, Playbooks,
  Recipes, Extensions, Connectors and OAuth.
- `core/store/snapshots.js` — Rewind turn/step snapshots and the redo stack.
- `core/agent/loop.js` — Pulse run/step events, action contract, parallel reads.
- `core/jobs.js` — bounded live shell output, background lifecycle and safe stdin.
- `core/tools/diagnostics*.js` — syntax checks plus Guardrail-protected,
  project-local TypeScript semantic diagnostics.
- `core/subagents/index.js` — Crew limits and the result contract.
- `core/engine.js` — wiring for every harness subsystem.
- `electron/backend.cjs`, `electron/preload.cjs` — IPC bridge.
- `renderer/` — desktop UI (Pulse badge, permission scope, Rewind menu).
- `sdk/index.js`, `cli/server.js` — local and remote API.
- `HARNESS_TODO.md` — phase tracker, progress log, hardening backlog.
- `docs/VIBECORE.md`, `docs/VIBECORE_SECURITY.md` — harness and security docs.

## 6. Verification gate

Run from `BDCoder-AI`:

```text
npm test
```

Expected baseline: core 131, agents 11, skills/playbooks 8, harness 23,
control 14, CLI 16, CLI runtime 23, CLI screen 15, provider 5,
Electron backend smoke 138 IPC handlers, compaction/subagent/harness UI
regressions, updater 8. The suite must be fully green before a release commit.

## 7. Resume after a context-limit reset

1. Read this file and `BDCoder-AI/HARNESS_TODO.md`.
2. Inspect state: `git log --oneline -5`, `git status --short`,
   `git tag --list`, and compare with `git ls-remote --tags origin`.
3. Run `npm test` before making new changes.
4. Continue from the first unchecked item in `HARNESS_TODO.md`, or from the
   hardening backlog at the bottom of that file.
5. Update `HARNESS_TODO.md` after each completed phase so the next reset can
   resume without guessing.
