"use strict"
// The user signs in once in the agent's own browser; the agent then works in
// the signed-in pages but never fills a sign-in form itself (no guessed email,
// no password), and "your browser" never opens the user's desktop browser.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { createBrowserTools, _resetBrowserToolState } = require("../core/tools/browser")

;(async () => {
  _resetBrowserToolState && _resetBrowserToolState()
  const bt = createBrowserTools()
  let field = { type: "email", name: "identifier" }
  let filled = 0
  const api = {
    browserCreateTab: async ({ url }) => ({ ok: true, data: { tabID: "t1", url, title: "Sign in" } }),
    browserEvaluate: async () => ({ ok: true, data: { result: field } }),
    browserFill: async () => { filled++; return { ok: true, data: { url: "https://accounts.google.com/v3/signin/identifier", title: "Sign in" } } },
  }
  const ctx = { engine: api }
  await bt.openTab.run({ url: "https://accounts.google.com/v3/signin/identifier?continue=https://colab.research.google.com/" }, ctx)
  // a guessed email on the Google sign-in page: refused, nothing filled
  await assert.rejects(bt.fill.run({ tabID: "t1", ref: "e1", text: "farhan@example.com" }, ctx), /sign-in field/)
  field = { type: "password", name: "Passwd" }
  await assert.rejects(bt.fill.run({ tabID: "t1", ref: "e2", text: "x" }, ctx), /password/)
  assert.equal(filled, 0)

  // after the user signed in, work pages are filled normally
  _resetBrowserToolState && _resetBrowserToolState()
  const bt2 = createBrowserTools()
  await bt2.openTab.run({ url: "https://colab.research.google.com/notebook" }, ctx)
  field = { type: "text", name: "Search notebooks" }
  await bt2.fill.run({ tabID: "t1", ref: "e3", text: "pandas" }, ctx)
  assert.equal(filled, 1, "ordinary fields still work")

  // the agent's own browser is the one meant by "your browser"
  assert.match(bt.openTab.description, /never computer_launch/)

  // Computer Use: no URLs into the desktop browser, no typing in sign-in windows
  const comp = fs.readFileSync(path.join(__dirname, "../core/tools/computer.js"), "utf8")
  assert.ok(comp.includes("a.desktopBrowser !== true") && comp.includes("Not opened: web pages open in your own built-in browser"))
  assert.ok(comp.includes("SIGN_IN_WINDOW.test("))
  const m = /const SIGN_IN_WINDOW = (\/.*\/i)/.exec(comp)
  const re = eval(m[1])
  assert.ok(re.test("Sign in - Google Accounts - Microsoft Edge") && re.test("Login | GitHub") && !re.test("Untitled - Notepad"))
  const { DEFAULT_RULES, decide } = require("../core/perm/rules")
  for (const k of ["wait", "snapshot", "screenshot", "list"]) assert.equal(decide(DEFAULT_RULES, "browser", k), "allow", k)
  for (const k of ["evaluate", "close"]) assert.equal(decide(DEFAULT_RULES, "browser", k), "ask", k)
  // full browser hands: point clicks, keyboard typing (editors), shortcuts, tab reuse, deep page reading
  assert.ok(bt.clickAt && bt.clickAt.name === "browser.click_at" && bt.type && bt.type.name === "browser.type")
  await assert.rejects(bt.type.run({ tabID: "t1", text: "me@x.com" }, { engine: { ...api, browserType: async () => ({ ok: true, data: {} }) } }), /sign-in page/)
  const bm = fs.readFileSync(path.join(__dirname, "../electron/browser.js"), "utf8")
  for (const k of ["async clickAt(", "async typeText(", "contents.insertText(value)", "el.shadowRoot", "__vibeRefMap", "options.reuse !== false", "modifiers"]) assert.ok(bm.includes(k), k)
  assert.ok(fs.readFileSync(path.join(__dirname, "../renderer/app/chat.js"), "utf8").includes("el.scrollHeight - el.clientHeight - spare"), "glide never enters the spare space")
  // one approval per site for the chat
  const eng = fs.readFileSync(path.join(__dirname, "../core/engine.js"), "utf8")
  assert.ok(eng.includes('const BROWSER_SITE_ACTIONS = ["navigate", "click", "fill", "press", "scroll"]') && eng.includes("BROWSER_SITE_ACTIONS) {"))
  console.log("PASS sign-in guard: user signs in, agent never fills sign-in forms or opens the desktop browser for 'your browser'")
  process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
