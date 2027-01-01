"use strict"
// Claude-style composer: the box holds what you type with + / mic / send; the
// quiet line under it holds project, branch, permission mode, model,
// reasoning, style, Rewind and usage. Every control keeps its id.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const html = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8").replace(/\r\n/g, "\n")
const css = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8").replace(/\r\n/g, "\n")

const start = html.indexOf('<div class="composer vc-split" id="composer">')
assert.ok(start > 0, "composer wrapper")
const boxAt = html.indexOf('id="composer-box"', start)
const underAt = html.indexOf('id="composer-under"', start)
const end = html.indexOf("</main>", start)
assert.ok(boxAt > start && underAt > boxAt && end > underAt)
const box = html.slice(boxAt, underAt)
const under = html.slice(underAt, end)
for (const id of ["input", "attach-tray", "btn-attach", "voice-wrap", "btn-voice", "voice-pop", "run-badge", "btn-send"]) {
  assert.match(box, new RegExp(`id="${id}"`), `${id} is in the box`)
}
for (const id of ["chip-project", "chip-branch", "btn-access", "access-menu", "btn-plan", "tether-chip", "btn-model", "btn-thinking", "btn-style", "btn-rewind", "btn-ctx", "ctx-menu", "vim-badge"]) {
  assert.match(under, new RegExp(`id="${id}"`), `${id} is in the line under the box`)
}
for (const id of ["btn-send", "btn-model", "btn-access", "chip-project", "vim-badge", "btn-voice"]) {
  assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `${id} exists once`)
}
assert.match(css, /#composer\.vc-split \{ display: block !important; background: transparent !important; border: 0 !important;/, "the wrapper draws nothing")
assert.match(css, /#composer\.vc-split > \.composer-box \{ background: var\(--panel\); border: 1px solid var\(--border\); border-radius: 18px;/, "the box is the card")
assert.match(css, /\.composer-under \.chip,\nhtml\[data-theme\] \.composer-under \.mode-pill,\nhtml\[data-theme\] \.composer-under \.ctx-btn \{ background: transparent !important; border: 0 !important;/, "no outlines under the box")
assert.match(css, /#composer\.vc-split #btn-send \{[^}]*background: var\(--accent\);/, "send uses the one accent colour")
console.log("PASS composer layout: box with + / mic / send, quiet line under it, every control kept once")

// The chat comes along with the agent; only the user's own move up stops it.
{
  const chat = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "chat.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(chat, /new MutationObserver\(\(\) => \{\n\s*if \(queued \|\| chatUserAway \|\| !chatFollowing\) return/, "anything added to the chat brings it along")
  assert.match(chat, /\} else \{\n[^}]*chatFollowing = true\n\s*\}/, "a scroll the user did not make never stops following")
  assert.match(chat, /el\.addEventListener\("wheel", \(event\) => \{ if \(event\.deltaY < 0 && !innerScroller\(event\.target\)\) stop\(\) \}/, "the wheel up stops it")
  assert.match(chat, /el\.addEventListener\("touchmove", \(\) => stop\(\), \{ passive: true \}\)/)
  const features = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "features.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(features, /panel\.style\.top = under \? "44px" : "6px"/, "the task list sits a little higher")
  assert.match(css, /\.todo-panel\.open \{ width: 260px;/, "open task list is narrow")
  assert.match(css, /\.todo-panel\.open \.todo-list \{ max-height: min\(64vh, 560px\);/, "and tall")
  console.log("PASS chat follows the agent until the user scrolls up; task list higher, narrow and tall")
}

// Every code block in the chat gets a Copy button (made after sanitizing).
{
  const md = fs.readFileSync(path.join(__dirname, "..", "renderer", "markdown.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(md, /else el\.innerHTML = out\n\s*addCopyButtons\(el\)/, "added every time markdown is drawn")
  assert.match(md, /for \(const pre of root\.querySelectorAll\("pre"\)\) \{\n\s*if \(pre\.querySelector\(":scope > \.code-copy"\)\) continue/, "one button per block")
  assert.match(md, /FORBID_TAGS: \["style", "form", "input", "button"/, "the model's own HTML still cannot add buttons")
  assert.match(css, /pre\.has-copy > \.code-copy \{ position: absolute; top: 6px; right: 6px;/)
  assert.match(css, /\.composer-under > \.chip \{ flex: 0 0 auto; max-width: 200px; \}/, "folder and branch names stay whole")
  console.log("PASS code blocks have a Copy button; names under the box stay whole")
}

// Sidebar: the Filter and Search buttons next to "Workspace" do something.
{
  const sg = fs.readFileSync(path.join(__dirname, "..", "renderer", "sidebar-groups.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(html, /id="btn-ws-filter"/)
  assert.match(html, /id="btn-ws-search"/)
  assert.match(sg, /\$\("btn-ws-filter"\)\?\.addEventListener\("click", \(e\) => \{ e\.stopPropagation\(\); openViewMenu\(e\.currentTarget\) \}\)/)
  assert.match(sg, /\$\("btn-ws-search"\)\?\.addEventListener\("click", \(e\) => \{ e\.stopPropagation\(\); openSearch\(e\.currentTarget\) \}\)/)
  assert.match(sg, /item\("Most recent chat first"[\s\S]*item\("Name A–Z"[\s\S]*item\("Hide folders with no chats"/)
  assert.match(sg, /const chats = all\.filter\(\(s\) => String\(s\.title \|\| ""\)\.toLowerCase\(\)\.includes\(q\)\)/, "search looks through every chat")
  assert.match(sg, /openChatIn\(dirOf\(s\), s\.id\)/, "a result opens that chat")
  assert.match(sg, /!sameDir\(li\.dataset\.dir, curDir\(\)\) && !chatsIn\(li\.dataset\.dir\)\.length/, "the open folder is never hidden")
  console.log("PASS sidebar Filter (sort, hide empty) and Search (chats and folders) work")
}

// Themes: Carbon and Mist added; cards preview on hover, click keeps.
{
  const act = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "activity.js"), "utf8").replace(/\r\n/g, "\n")
  const pro = fs.readFileSync(path.join(__dirname, "..", "renderer", "themes-pro.css"), "utf8").replace(/\r\n/g, "\n")
  for (const t of ["carbon", "mist", "jet"]) {
    assert.match(html, new RegExp(`<option value="${t}">`))
    assert.match(pro, new RegExp(`html\\[data-theme="${t}"\\] \\{`))
    assert.match(act, new RegExp(`const THEMES = \\[[^\\]]*"${t}"`))
  }
  assert.match(act, /LIGHT_THEMES = new Set\(\["light", "paper", "mist"\]\)/)
  assert.match(html, /<div class="theme-pick" id="theme-pick"><\/div>/, "a theme list in place of the plain dropdown")
  assert.match(act, /li\.addEventListener\("mouseenter", \(\) => previewTheme\(t\)\)/, "moving down the open list shows each theme live")
  assert.match(act, /list\.addEventListener\("mouseleave", endThemePreview\)/, "leaving the list puts the kept theme back")
  assert.match(act, /li\.addEventListener\("click", \(e\) => \{ e\.stopPropagation\(\); themePreviewing = false; closeThemeList\(false\); applyTheme\(t\); paintThemeGrid\(\) \}\)/, "a click keeps it")
  const cu = fs.readFileSync(path.join(__dirname, "..", "core", "tools", "computer.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(cu, /captureClean\(ctx, ex, \{ hwnd: a\.window \|\| "", full: true, marks: true,/, "Computer Use screenshots are always the whole screen")
  const helper = fs.readFileSync(path.join(__dirname, "..", "core", "computer", "helper.ps1"), "utf8").replace(/\r\n/g, "\n")
  assert.match(helper, /bool wholeScreen = Bool\(a, "full"\);\s*Rectangle area = !wholeScreen && h != IntPtr\.Zero/)
  console.log("PASS themes Carbon + Mist, live-preview theme list, full-screen Computer Use screenshots")
}

// Your messages, Claude-style: pictures above, plain bubble, time + edit + copy under it.
{
  const chat = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "chat.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(chat, /if \(role === "user"\) \{ box\.classList\.add\("msg-imgs-above"\); el\.insertBefore\(box, bubble\) \}/, "pictures sit above your message")
  assert.match(chat, /if \(role === "user"\) el\.appendChild\(userMetaRow\(text\)\)/)
  assert.match(chat, /function sentAgo\(at\)/)
  assert.match(chat, /if \(m\.sentAt\) row\.dataset\.at = String\(m\.sentAt\)/, "history shows the real send time")
  assert.match(css, /\.msg\.user:not\(\.pending-prompt\) > \.who \{ display: none !important; \}/, "no \"You\" label (Pending still shows)")
  assert.match(css, /\.msg\.user > \.bubble \{ border: 0 !important;/, "no outline on your bubble")
  const engine = fs.readFileSync(path.join(__dirname, "..", "core", "engine.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(engine, /turn: session\.turnSeq, at: Date\.now\(\) \}/, "each new prompt keeps when it was sent")
  const { convertMessages } = require("../electron/messages.cjs")
  const rows = convertMessages({ updatedAt: 1, messages: [{ role: "user", parts: [{ type: "text", text: "hi" }], at: 1700000000000 }, { role: "user", parts: [{ type: "text", text: "old" }] }] })
  assert.equal(rows[0].sentAt, 1700000000000)
  assert.equal(rows[1].sentAt, undefined, "older messages have no time (only the icons show)")
  console.log("PASS your messages: pictures above, plain bubble, time + edit + copy")
}

// "Do you trust the files in this folder?" — asked once when a new folder is added.
{
  const os = require("node:os")
  const t = require("../core/harness/trust")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-trust-"))
  const a = path.join(home, "new-folder"); fs.mkdirSync(a)
  const old = path.join(home, "old-folder"); fs.mkdirSync(old)
  assert.equal(t.isFolderTrusted(a, home), false, "a new folder is not trusted yet")
  assert.equal(t.seedTrustedFolders([old], home).seeded, 1, "folders already in the list count as trusted")
  assert.equal(t.isFolderTrusted(old, home), true)
  assert.equal(t.seedTrustedFolders([a], home).seeded, 0, "seeding happens once only")
  assert.equal(t.isFolderTrusted(a, home), false)
  t.trustFolder(a, home)
  assert.equal(t.isFolderTrusted(a, home), true)
  t.revokeProject(a, home)
  assert.equal(t.isFolderTrusted(a, home), false, "removing it from Settings takes the trust away")
  const models = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "models.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(models, /if \(!workspaces\.find\(\(w\) => w\.dir === directory\) && !\(await folderTrustGate\(directory\)\)\) return/, "a new folder is only added after Trust")
  assert.match(models, /title\.textContent = "Do you trust the files in this folder\?"/)
  assert.match(fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "startup.js"), "utf8").replace(/\r\n/g, "\n"), /loadWorkspaces\(\)\s*\n\s*void seedFolderTrust\(\)/)
  const backend = fs.readFileSync(path.join(__dirname, "..", "electron", "backend.cjs"), "utf8").replace(/\r\n/g, "\n")
  assert.match(backend, /"folderTrustStatus","folderTrustSet","folderTrustSeed"/)
  console.log("PASS folder trust: asked once for each new folder, old folders kept, Don't trust adds nothing")
}

// The sidebar folder list survives a lost app storage (locked or cleared right after an update).
{
  const models = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "models.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(models, /workspacesReady = restoreWorkspacesFromBackup\(raw === null\)/, "only a missing list (not an emptied one) is restored")
  assert.match(models, /function saveWorkspaces\(\) \{\n  localStorage\.setItem\(WS_KEY, JSON\.stringify\(workspaces\)\)\n  backupWorkspaces\(\)/, "every save also updates the backup file")
  assert.match(models, /async function restoreActiveProject\(\) \{\n  await workspacesReady/, "the open folder waits for the restored list")
  assert.match(models, /if \(!workspaceBackupOn \|\| !vibe\.workspaceBackupSet\) return/, "nothing overwrites the backup before the restore check")
  const backend = fs.readFileSync(path.join(__dirname, "..", "electron", "backend.cjs"), "utf8").replace(/\r\n/g, "\n")
  assert.match(backend, /"workspaceBackupGet","workspaceBackupSet"/)
  assert.match(backend, /path\.join\(home, "workspaces-backup\.json"\)/)
  console.log("PASS folder list: kept in ~/.bdcoder/workspaces-backup.json and restored when the app storage is lost")
}

// Simple composer: folder, branch and model under the box; Effort/Style inside the model menu; the box grows with the text.
{
  const h = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8").replace(/\r\n/g, "\n")
  assert.match(h, /id="model-menu-foot"[\s\S]*id="mm-effort"[\s\S]*id="mm-style"/, "Effort and Style rows sit in the model menu")
  assert.match(h, /id="model-label">Select model<\/span><span class="mdl-eff" id="model-effort"><\/span>/, "the model button also shows the effort")
  assert.match(h, /id="btn-thinking"/, "the old effort menu stays (it is reused)")
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(x, /m\.classList\.add\("mm-flyout"\); modelWrap\.appendChild\(m\)/, "Effort/Style menus open beside the model menu")
  assert.match(x, /attach\.parentNode\.insertBefore\(accWrap, attach\.nextSibling\)/, "the permission mode sits in the box, after +")
  assert.match(x, /sendBtn\.parentNode\.insertBefore\(voice, bar \|\| sendBtn\)/, "the mic sits just left of Send")
  assert.match(x, /ta\.rows = 1/, "the box starts one line high")
  assert.match(x, /Math\.min\(320, Math\.round\(window\.innerHeight \* 0\.4\)\)/, "and grows only up to a limit")
  assert.match(x, /btn\.title = Number\.isFinite\(n\) \? `Context window: \$\{n\}% used`/, "the context ring is always there, its % on hover")
  const c0 = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8")
  assert.match(c0, /#composer\.vc-simple #vim-badge\[data-mode="insert"\] \{ display: none !important; \}/, "the INSERT tag is gone; NORMAL still shows in Vim mode")
  assert.doesNotMatch(c0, /menu-wrap:has\(> #btn-ctx\) \{ display: none; \}/, "the ring is not hidden")
  const c = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8").replace(/\r\n/g, "\n")
  assert.match(c, /#composer\.vc-simple #btn-thinking, html\[data-theme\] #composer\.vc-simple #btn-style \{ display: none !important; \}/)
  console.log("PASS simple composer: folder, branch, model under the box; Effort/Style in the model menu; box grows with the text")
}

// The sidebar edge runs through the title bar; pictures (chat and message box) open large on click.
{
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(x, /root\.style\.setProperty\("--side-edge", shown \? Math\.round\(r\.right\) \+ "px" : "0px"\)/, "the title bar knows where the sidebar ends")
  assert.match(x, /bar\.classList\.toggle\("side-split", shown\)/, "a hidden sidebar draws no line")
  assert.match(x, /e\.target\.closest\("\.msg-imgs img, #attach-tray img\.thumb"\)/, "pictures in the chat and in the box can be opened")
  assert.match(x, /if \(e\.key === "Escape"\)/, "Esc closes the picture")
  const c = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8").replace(/\r\n/g, "\n")
  assert.match(c, /\.window-drag\.vc-split-bar\.side-split::after \{[^}]*left: calc\(var\(--side-edge, 0px\) - 1px\)/)
  assert.match(c, /\.img-view-pic \{ max-width: min\(92vw, 1600px\); max-height: 88vh; object-fit: contain;/, "big pictures fit the screen")
  console.log("PASS sidebar edge through the title bar; click a picture to see it large")
}

// Rewind to here: under each of your messages (edit, rewind, copy); the code undo moved there from under the box.
{
  const chat = fs.readFileSync(path.join(__dirname, "..", "renderer", "app", "chat.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(chat, /if \(meta\) meta\.insertBefore\(rewindHere\(msg\), copy \|\| null\)/, "the rewind button sits between edit and copy")
  assert.match(chat, /const res = await vibe\.revertSession\(\{ sessionID: sid, messageID \}\)\n  if \(!res \|\| res\.ok === false\)/, "rewind takes the message and everything after it out")
  assert.match(chat, /input\.value = text\n  input\.dispatchEvent\(new Event\("input"\)\)/, "your words go back into the box")
  assert.ok(chat.indexOf("input.value = text", chat.indexOf("async function rewindChatTo")) < chat.indexOf("await renderSessionHistory(sid)", chat.indexOf("async function rewindChatTo")), "before the slow redraw of a long chat")
  assert.match(chat, /users\[users\.length - 1\] === msg && typeof refreshRewindMenu === "function"/, "the latest message also offers the code undo")
  assert.match(chat, /applyRewind\("step"\)[\s\S]*applyRewind\("turn"\)[\s\S]*applyRewind\("redo"\)/, "no code undo option is lost")
  const c = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8").replace(/\r\n/g, "\n")
  assert.match(c, /#composer\.vc-simple \.composer-under \.menu-wrap:has\(> #btn-rewind\) \{ display: none !important; \}/)
  console.log("PASS Rewind to here under your messages; code undo kept under the latest one")
}

// Polish pass: chat names, one time format, empty chats hidden, Show more everywhere, short box text, model name only, grey send when empty, window buttons, scrollbars, light inline code, Bangla font, bigger gear.
{
  const { chatTitle } = require("../core/title")
  assert.equal(chatTitle("Bro, আমাদের একটা প্রশ্ন ছিল। তুমি যেই app-এ running আছো বর্তমানে, ধরো সেটা কয়েকটা tool আছে।"), "তুমি যেই app-এ running আছো বর্তমানে", "greeting and filler are left out")
  assert.equal(chatTitle("ব্রো আমার একটা অ্যাপ বানাতে হবে যেটা ছবি থেকে লেখা বের করে").split(" ").length <= 6, true, "at most six words")
  assert.equal(chatTitle("Add headshot % slider to the settings page please"), "Add headshot % slider", "no dangling little words")
  assert.equal(chatTitle("hi"), "hi", "a bare greeting stays as it is")
  assert.equal(chatTitle(""), "New session")
  const engine = fs.readFileSync(path.join(__dirname, "..", "core", "engine.js"), "utf8")
  assert.match(engine, /if \(session\.title === "New session"\) session\.title = require\("\.\/title"\)\.chatTitle\(text, session\.title\)/)
  const app = fs.readFileSync(path.join(__dirname, "..", "renderer", "app.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(app, /const chatTime = \(s\) => s\?\.time\?\.updated \?\? s\?\.time\?\.created \?\? s\?\.updatedAt \?\? s\?\.createdAt/, "every time field is read (the open folder showed no time)")
  assert.match(app, /if \(d === 1\) return "Yesterday"/)
  assert.match(app, /if \(isEmptyChat\(s\)\) continue/, "an empty New session is not listed")
  const sg = fs.readFileSync(path.join(__dirname, "..", "renderer", "sidebar-groups.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(sg, /const chats = moreOpen\.has\(dir\) \? every : every\.slice\(0, PREVIEW\)/, "every folder gets Show more")
  const h = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8")
  assert.match(h, /placeholder="Ask BDCoder…" data-hint="Ask BDCoder…   @ files · \/ recipes · \$ playbooks · # link chats"/)
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8")
  assert.match(x, /prov\.className = "mdl-prov"/, "the provider name is kept in the label, only hidden")
  const c = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8").replace(/\r\n/g, "\n")
  for (const re of [/#composer\.vc-split:has\(#input:placeholder-shown\) #btn-send:not\(\.stop\)/, /\.session-list li\.active, html\[data-theme\] \.sg-chat\.active \{ box-shadow: inset 2px 0 0 var\(--accent\)/, /::-webkit-scrollbar \{ width: 6px !important;/, /:not\(pre\) > code \{ border: 0 !important;/, /"Nirmala UI"/, /line-height: 1\.7 !important/, /#btn-settings \{ font-size: 17px/, /#btn-side-panel::after/]) assert.match(c, re)
  console.log("PASS polish: chat names, one time format, no empty chats, Show more everywhere, short box text, model name, grey send, window buttons, thin scrollbars, light code, Bangla font, bigger gear")
}

// The title bar line follows the Settings menu while Settings is open.
{
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(x, /const nav = settings && !settings\.hidden \? settings\.querySelector\("\.settings-nav"\) : null\n    const col = visible\(nav\) \? nav : side/)
  assert.match(x, /observe\(settingsPage, \{ attributes: true, attributeFilter: \["hidden", "class"\] \}\)/)
  console.log("PASS title bar line matches the Settings menu")
}

// Voice: sending while the mic is on (or still finishing) puts the last words in first, then nothing more lands in the box.
{
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(x, /if \(voiceRun\) \{ paintMic\("busy"\); try \{ await voiceRun\.finish\(\) \} catch \{\} \}\n      return plainSend\.apply\(this, args\)/, "send waits for the last words")
  assert.match(x, /const timer = setTimeout\(\(\) => \{ if \(self\) self\.cancel\(\); resolve\(\) \}, 8000\)/, "never waits more than 8 s")
  assert.match(x, /\.then\(\(t\) => \{ if \(cancelled \|\| stopping\) return; if \(t\) \{ heard = true; if \(region\.partial/, "a late live guess cannot replace the final words")
  assert.match(x, /\.then\(\(t\) => \{\n            if \(cancelled\) return/, "after Send no more text is written")
  console.log("PASS voice: Send keeps the spoken words and nothing is added afterwards")
}

// Voice like Claude: while listening a moving sound wave and a ■ Stop sit next to Send; Stop keeps the words.
{
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8").replace(/\r\n/g, "\n")
  assert.match(x, /send\.parentNode\.insertBefore\(voiceBar, send\)/, "wave + Stop sit right before Send")
  assert.match(x, /stop\.onclick = \(e\) => \{ e\.preventDefault\(\); e\.stopPropagation\(\); if \(voiceRun\) voiceRun\.stop\(\) \}/, "Stop ends listening (the words stay)")
  assert.match(x, /paintMic\("rec"\)\n    startWave\(stream\)/, "the wave follows the real microphone level")
  const c = fs.readFileSync(path.join(__dirname, "..", "renderer", "polish.css"), "utf8")
  assert.match(c, /#composer\.voice-on #voice-wrap \{ display: none !important; \}/)
  console.log("PASS voice: sound wave and Stop beside Send while listening")
}

// The mic's API key shows masked like in Model settings; the eye reveals and hides it.
{
  const voice = require("../core/voice")
  assert.equal(typeof voice.voiceEndpointKey, "function")
  const os = require("node:os")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-vkey-"))
  assert.deepEqual(voice.voiceEndpointKey(home), { key: "" }, "no saved endpoint: no key")
  assert.equal(voice.voiceEndpoint(home).maskedKey, "")
  const h = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8")
  assert.match(h, /<input id="vp-key" type="password"[^>]*\/><button class="vp-eye" id="vp-key-toggle"/)
  const x = fs.readFileSync(path.join(__dirname, "..", "renderer", "composer-extras.js"), "utf8")
  assert.match(x, /\(saved - click the eye to reveal\)/)
  assert.match(x, /const r = await call\("voiceEndpointKey", \{\}\)/)
  const b = fs.readFileSync(path.join(__dirname, "..", "electron", "backend.cjs"), "utf8")
  assert.match(b, /"voiceEndpointClear","voiceEndpointKey",/)
  console.log("PASS voice API key: masked, the eye shows and hides it")
}

// One dark frame, the work on a raised rounded panel; the design's own fonts ship with the app.
{
  const f = fs.readFileSync(path.join(__dirname, "..", "renderer", "frame.css"), "utf8").replace(/\r\n/g, "\n")
  const h = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8")
  assert.ok(h.indexOf('href="frame.css"') > h.indexOf('href="themes-pro.css"'), "the frame has the last word")
  assert.match(f, /\.shell > \.main,[\s\S]*?border-radius: var\(--frame-r\)/)
  assert.match(f, /side-split::before, [^{]*side-split::after \{ display: none; \}/, "no line runs up through the title bar")
  for (const m of f.matchAll(/url\("(fonts\/[^"]+)"\)/g)) assert.ok(fs.statSync(path.join(__dirname, "..", "renderer", m[1])).size > 10000, m[1])
  for (const l of ["Inter", "NotoSansBengali"]) assert.match(fs.readFileSync(path.join(__dirname, "..", "renderer", "fonts", `LICENSE-${l}.txt`), "utf8"), /SIL Open Font License/)
  console.log("PASS frame: rounded panel on a dark frame, bundled Inter and Noto Sans Bengali with licences")
}
