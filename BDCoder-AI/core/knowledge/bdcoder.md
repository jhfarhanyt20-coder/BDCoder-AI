# BDCoder AI — product guide

This is the official guide the agent reads to answer questions about BDCoder AI itself.
If something is not written here, say you are not sure instead of guessing, and point the
user to the website or GitHub.

## Overview
keywords: what is vibecoder, about, product, who made, company, website, github, download, platform, windows, version
BDCoder AI is a local-first AI coding workspace for Windows 10 and Windows 11 (64-bit). An agent
plans, edits files, runs commands, tests the result and reports back — in a desktop app and in a
terminal CLI that share the same engine.
- Website: https://bdcoderai.onrender.com (downloads, Products, CLI guide, privacy, terms).
- Source and releases: https://github.com/jhfarhanyt20-coder/BDCoder-AI
- Bug reports and ideas: GitHub Issues of that repository.
- The desktop installer is downloaded from the website after Google sign-in; it updates itself from
  GitHub Releases.
- Other products from the same team (Products page on the website): Vibe Stop Processing (shut the
  PC down cleanly, clean junk, stop it waking up) and VibeDownloader (download manager).

## Models and providers
keywords: model, provider, api key, custom header, header, headers, proxy, request body, openai, anthropic, claude, gemini, openrouter, groq, deepseek, kilo, agentrouter, base url, format, chat completions, responses, custom provider, local model, ollama
- Bring your own provider and API key: Settings → Model settings → Add provider (or `bdcoder provider` in the CLI).
- Formats: OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages. Most services
  (OpenRouter, Groq, DeepSeek, Gemini's OpenAI endpoint, Kilo, local servers) use **OpenAI Chat**.
- Base URL examples: OpenAI `https://api.openai.com/v1`, OpenRouter `https://openrouter.ai/api/v1`,
  Groq `https://api.groq.com/openai/v1`, DeepSeek `https://api.deepseek.com`, Anthropic `https://api.anthropic.com`.
  If someone pastes a dashboard address, the app corrects it to the API address automatically.
- Keys are stored encrypted with the Windows account (DPAPI) on the user's own PC. The website never
  asks for model API keys.
- Custom request headers and body fields are supported, so no proxy is needed: Add/Edit provider →
  "Advanced (optional) — extra headers & request body" → Request headers, one `Name: value` per line
  (for example `X-Tenant-ID: team-a`). CLI: `bdcoder profile` (the profile JSON has `headers`). Put the API
  key in the key field, not in a header. Custom headers override the defaults.
- Headers BDCoder sends by itself: `User-Agent: BDCoderAI/<version>`; `Authorization: Bearer <key>`
  for OpenAI-compatible APIs; `api-key` for Azure OpenAI; `x-api-key` + `anthropic-version` for
  Anthropic; `HTTP-Referer` + `X-Title` for OpenRouter.
- Switch model from the model button in the composer (models show Free and Vision tags). Vision models
  can see attached images and screenshots.
- Reasoning effort (None / Low / Medium / High) is the gauge button next to the model.

## Free BDCoder models
keywords: free, sign in with vibecoder, vibecoder account, daily limit, quota, free models, training
- Click "Sign in with BDCoder" in the sidebar account menu (the browser opens; press Allow). A
  provider called "BDCoder AI" then appears with free models.
- The daily request limit resets at 00:00 UTC (6:00 AM in Bangladesh); the account line and the
  limit message show the reset time in the user's own clock time.
- Free models have a daily request limit, may change or disappear at any time, and are powered by
  third-party AI providers. Those providers may use free-model prompts and outputs to improve their
  models — do not send secrets, credentials, personal data or code you may not share.
- Usage and connected apps are visible on the website profile page; disconnect an app there.

## Fallback model
keywords: fallback, failover, rate limit, 429, chain, group, backup model
- A Fallback model is an ordered chain of models across providers. If one hits a rate limit (429),
  a server error or a timeout, the next model answers automatically.
- Set it up in Settings → Model settings (Fallback) or with `bdcoder fallback`. Pick "Fallback model" in
  the model menu to use it.

## Permissions, Locks and safety
keywords: permission, ask before changes, full access, allow, deny, lock, guardrails, approve, safe, yes
- "Ask before changes" (default): the agent asks before edits, commands and other changes. Reading is free.
- "Full Access": requests are approved automatically. Hard Locks, agent deny rules and critical
  questions (risky Computer Use clicks, merging on GitHub, publishing, spending money) still ask.
- Locks are hard rules the agent can never break (`bdcoder locks`, `bdcoder permissions`).
- The CLI: `bdcoder access ask|full`, or `--yes` for one run (never bypasses Locks).

## Rewind (undo)
keywords: rewind, undo, redo, revert, restore, steps, snapshot, mistake
- Every turn and step keeps a snapshot of changed files. Use the Rewind button in the composer, or
  `bdcoder undo`, `bdcoder redo`, `bdcoder steps`, `bdcoder diff` in the CLI.

## Computer Use
keywords: computer use, screen, mouse, keyboard, click, screenshot, test app, desktop, ctrl+alt+esc, stop
- The agent can see the screen and use the mouse and keyboard to open and test what it built, like a person.
- Turn it on/off in Settings → Computer Use (on by default) or `bdcoder computer on|off`.
- Press **Ctrl+Alt+Esc** at any time to stop it. It also pauses the moment you move the mouse or type.
- A badge "BDCoder is using your computer" is shown while it works (hidden from its own screenshots).
- Risky actions (send, delete, install, pay, confirm, sign out, format, …) always ask first. It never
  types passwords, one-time codes or card numbers and never solves CAPTCHAs.
- A log of actions is kept in `~/.bdcoder/computer-actions.log`. Windows only.
- After every click, key or typed text the agent is told what really changed in the window, so it
  does not report success when nothing happened. Controls that exist but are covered or off-screen
  are marked "NOT visible". It can zoom into part of the screen to read small text.
- Works best with a model that can see images and is good at multi-step work; a model that cannot
  see images only gets the list of controls and says what it could not check.

## Browser Use
keywords: browser, web, website, chrome, page, ctrl+shift+b, scrape, test website
- The built-in browser lets the agent open pages, click, type and take screenshots. Open it with
  Ctrl+Shift+B or the globe button. Settings → Browser Use. In the CLI use `bdcoder attach` to share the
  desktop app's real browser.

## Connectors
keywords: connector, connectors, github, facebook, sign in with github, repository, pull request, issue, integration
- Connectors (left sidebar) let the agent work with your accounts. Each user signs in with their own account.
- GitHub: "Sign in with GitHub" → the browser opens → press Authorize. The agent can list repositories,
  read files, search code, read and open issues and pull requests, comment, create branches, commit
  files and open pull requests. Merging, committing to the default branch, deleting and repository
  settings always ask first. CLI: `bdcoder connectors github connect|status|disconnect`.
- Facebook: coming soon (Pages, posts, Messenger, Business and ads), after Meta approves the app.
- The Connectors page has tabs: Connectors, Marketplace, Skills, MCP servers, Plugins.

## Marketplace, MCP, plugins and skills
keywords: marketplace, mcp, mcp server, plugin, extension, skill, playbook, recipe, agent definition, install
- Marketplace (inside Connectors): install free MCP servers, plugins and skills; add custom registries.
- MCP servers add tools from other programs (`bdcoder mcp list|add|remove|status`).
- Plugins/extensions are reviewed local JavaScript (`bdcoder plugins`), trusted per project (`bdcoder trust`).
- Skills / Playbooks are reusable instructions (`$` in the composer, `bdcoder skills`, `bdcoder playbooks`).
- Recipes are prompt templates (`/` in the composer, `bdcoder recipes`). Agents: `bdcoder agents`.
- Built-in skills (Skills tab, or `bdcoder marketplace`): bug-fixer, app-tester, project-explainer, safe-refactor, security-check, docs-writer, commit-helper, code-reviewer, test-writer.
- Built-in MCP servers (one-click, need Node.js): Playwright browser, Context7 docs, Sequential thinking, Memory graph, Filesystem, Everything (test).
- Built-in plugins (read-only tools): project_overview (languages, folders, run/test/build commands), find_todos (TODO/FIXME notes), env_check (.env vs .env.example, names only), ports_in_use (which local dev ports answer).
- Media tools plugin: media_check (FFmpeg, Node, installed voices) and voice_over (free offline WAV voice-over from the voices installed in Windows; a language works only if Windows has a voice for it). The video-maker skill makes animated videos with Remotion and can post them.
- Facebook video: facebook_upload_video (a normal Page video or a Reel: 9:16, 3-90 s; draft by default, publishing always asks) and facebook_video_status. Works on Pages only, not personal profiles.
- Facebook Page control: facebook_edit_post, facebook_delete (post, comment, photo, video; never the Page or account), facebook_hide_comment, facebook_upload_photo, facebook_update_page (about, description, phone, website...). Messenger: replies within 24 h of the person's last message, or up to 7 days with human_agent=true. Sending from a personal profile is not possible through Facebook's API. Every public change or deletion asks the user first.

## Memory, subagents and background work
keywords: memory, remember, subagent, crew, parallel, background, shell, terminal, long command, todo, plan
- Say "remember this" and the agent saves it to persistent memory (Settings → Memory, `bdcoder memory`).
- Subagents (Crew) can work on parts of a task in parallel (Settings → Subagents, `bdcoder crew`).
- Helpers that change files work in their OWN workspace — a git worktree on its own branch
  (`bdcoder/crew-<id>`) for git projects, or a private copy otherwise — so parallel helpers never
  overwrite each other or your files. Read-only helpers share the folder. When a helper finishes,
  review and merge or discard its work: in the app open the helper and use Review changes / Merge
  into project / Discard; in the CLI `bdcoder crew changes|merge|discard <id>`. Merging is three-way:
  files you did not touch take the helper's version, both-changed lines are merged or clearly marked
  as conflicts, nothing is silently overwritten, and Rewind can undo a merge. Workspaces are deleted
  when merged, discarded, or when the chat is deleted.
- Long commands run in the background; their output and finish are reported back automatically.
  Ctrl+B moves a running command to the background. `bdcoder shells` / `bdcoder shell` in the CLI.
- The agent keeps temporary files in `./.vibe-scratch/` and removes them when the task ends.

## Live previews in the chat

- Ask for an example, a demo or a few variants ("show me how it would look") and the agent draws it in the chat, live: animations, charts, diagrams, small calculators. Buttons and sliders in it work.
- **Restart** plays it again, **Copy code** copies its HTML. If a preview has an error, **Ask to fix** writes that in the message box.
- A preview runs in a closed frame: it cannot reach your files, keys, the app or the internet.
- The VS Code panel and the phone app show it live too. In the CLI it is saved as an .html file; the agent gives the path to open in a browser.

## Work from the phone (BDCoder Remote)
- The Android app (test version, Android 8 or newer): https://bdcoderai.onrender.com/download/bdcoder-remote, or Products on the website.
- An Android app for the same Wi-Fi: open the projects and chats of this computer, give work by typing or speaking (Bangla or English), watch it live, answer permissions and questions, change the model, stop the work. No account, no server, no cost.
- Turn it on: Settings → Phone → Phone remote, then **Show code** and scan the code with the app (or type it). In the CLI: `bdcoder remote` (also `code`, `phones`, `remove <phone>`, `off`). In VS Code: BDCoder Settings → Phone.
- The work runs on the computer, so it goes on when the phone app is closed. The computer must be on and BDCoder open. It does not work from outside the home Wi-Fi.
- A code works once and for 5 minutes. **Remove** in Settings → Phone shuts a phone out at once. Everything between the two is encrypted.
- A phone sees only the projects shown in BDCoder's sidebar. It cannot change settings, keys or other files.
- "Computer not found": both on the same Wi-Fi? BDCoder open? Did Windows Firewall ask, and was private network allowed? A guest Wi-Fi often keeps devices apart.

## Composer and keyboard shortcuts
keywords: shortcut, keyboard, hotkey, enter, composer, attach, file, image, @, /, $, #, chat, link chats
- Enter sends · Shift+Enter new line · Ctrl+Enter saves an edited message · Esc closes menus and dialogs
  · Ctrl+, opens Settings · Ctrl+Shift+B browser · Ctrl+B moves a command to the background ·
  Ctrl+Alt+Esc stops Computer Use.
- In the composer: `@` adds files, `/` recipes, `$` playbooks, `#` links other chats; `+` attaches files and images.
- The left sidebar can be resized by dragging its edge, hidden by dragging it to the left, and toggled
  with the button at the top-left of the title bar.

## CLI
keywords: cli, terminal, command line, bdcoder command, install cli, npm, bdcoder chat, bdcoder run, headless
- Install from the website's CLI page. `bdcoder` opens the full-screen chat in the current folder;
  `bdcoder run "…"` runs one task; `bdcoder attach` uses the running desktop app; `bdcoder serve` hosts HTTP/SSE.
- Everything the desktop agent can do, the CLI agent can do too (same engine and settings in `~/.bdcoder`).
- Useful: `bdcoder help`, `bdcoder doctor`, `bdcoder models`, `bdcoder provider`, `bdcoder usage`, `bdcoder theme`,
  `bdcoder computer`, `bdcoder connectors`. Inside chat: `/help` or Ctrl+P.
- Typing `/` in the chat shows every command with a short description (↑↓ choose, Tab complete,
  Enter run). The left sidebar lists this project's sessions: click one to continue it,
  "+ New session" starts fresh, right-click a session to Open, Rename or Delete it.
- In a classic Windows console the CLI uses its own title bar (─ □ × buttons, drag to move,
  double-click to maximize); the window gets its normal title bar back when the CLI exits.
  Set `BDCODER_WINDOW_CHROME=0` to keep the Windows title bar.

## Updates
keywords: update, upgrade, new version, auto update, install update, release
- A small orange arrow beside the settings button (bottom left) appears when a new version is out: one
  click downloads it, installs it and opens the app again; running work is finished first.
- Settings → App Updates: Check for Updates, Update Now (downloads inside the app even when automatic
  download is off), then Install & Restart. Updates come from GitHub Releases.

## Privacy and data
keywords: privacy, data, policy, terms, telemetry, tracking, where is my data, delete data, security, keys stored
- Projects, chats, keys and settings stay on the user's PC (`~/.bdcoder`). Prompts go only to the model
  provider the user selected (or, for free models, through BDCoder's server to its AI providers).
- The website uses an encrypted session cookie for Google sign-in and stores no model API keys.
- Connector tokens are kept encrypted on the user's PC; the website only swaps the one-time sign-in code.
- Full texts: https://bdcoderai.onrender.com/privacy and /terms.

## Usage and cost
keywords: usage, tokens, cost, price, context, ring, percent, billing, money
- The ring in the composer shows how full the context window is. Settings → Usage (and `bdcoder usage`)
  shows tokens, cache and estimated cost. Costs are charged by your provider, not by BDCoder.

## Troubleshooting
keywords: error, not working, problem, fix, help, 401, 403, 404, 429, rate limit, empty reply, slow, crash, log
- 401/403: the API key is wrong or lacks access — re-add it in Model settings.
- 404: wrong base URL or format (most services need OpenAI Chat).
- 429: rate limit — wait, or use a Fallback model.
- "content filter blocked" (HTTP 400): the provider refused the message. AgentRouter in particular
  blocks chats that start in Bangla, Banglish or Hindi (English, mixed Bangla+English and most other
  languages pass). Its filter looks at the whole chat: start in English and ask the model to reply in
  Bangla — after the model has written Bangla once, Bangla and Banglish messages usually pass. Or use
  another model, or pick the Fallback model — it moves to the next provider automatically on a
  content-filter block. BDCoder free models and Kilo accept Bangla from the first message.
- Empty replies: raise "Max output tokens" or lower reasoning effort for that model.
- `bdcoder doctor` checks paths, keys and the host. App errors are logged to `~/.bdcoder/app-error.log`.
- Still stuck: open an issue on GitHub with the steps and the error text (never paste API keys).
