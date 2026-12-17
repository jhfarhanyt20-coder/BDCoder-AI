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
  for (const t of ["carbon", "mist"]) {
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
