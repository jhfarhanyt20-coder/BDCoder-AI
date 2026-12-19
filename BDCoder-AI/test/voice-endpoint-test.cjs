"use strict"
// The mic's right-click box: your own speech-to-text API (base URL, key,
// model) saved as an Audio provider; the key is encrypted and bound to its
// server. Also: the new themes and the composer defaults (Auto, Medium).
require("./isolate-home.cjs") // never the real data folder
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const voice = require("../core/voice")

let passed = 0
const ok = (name) => { passed++; console.log("PASS " + name) }
const root = path.join(__dirname, "..")
const read = (p) => fs.readFileSync(path.join(root, p), "utf8")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-voice-"))
const fails = (fn, re) => assert.throws(fn, re)

// 1. Saving an endpoint.
{
  assert.equal(voice.cleanVoiceURL("api.groq.com/openai/v1/audio/transcriptions/"), "https://api.groq.com/openai/v1")
  fails(() => voice.cleanVoiceURL("http://example.com/v1"), /https/)
  fails(() => voice.setVoiceEndpoint(home, { baseURL: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" }), /API key/)
  fails(() => voice.setVoiceEndpoint(home, { baseURL: "https://api.groq.com/openai/v1", apiKey: "k", model: "" }), /model name/)
  assert.equal(voice.voiceEndpoint(home).active, false, "a failed save changes nothing")
  const ep = voice.setVoiceEndpoint(home, { baseURL: "https://api.groq.com/openai/v1", apiKey: "Bearer fake-test-key-123", model: "whisper-large-v3-turbo" })
  assert.deepEqual({ ...ep }, { active: true, baseURL: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", hasKey: true, maskedKey: "••••••••", language: "auto" })
  assert.equal(JSON.stringify(ep).includes("fake-test-key"), false, "the key is never sent back")
  for (const f of fs.readdirSync(home)) if (f !== "auth.json") assert.equal(fs.readFileSync(path.join(home, f), "utf8").includes("fake-test-key"), false, `${f} has no plain key`)
  const picked = voice.pickProvider({ home, profileId: "some-chat-model" })
  assert.equal(picked.profile.id, voice.VOICE_PROFILE)
  assert.equal(picked.model, "whisper-large-v3-turbo", "voice uses this endpoint first")
  ok("voice endpoint: saved, key encrypted and never returned, used first for voice")
}

// 2. The key belongs to its server.
{
  assert.equal(voice.setVoiceEndpoint(home, { baseURL: "https://api.groq.com/openai/v1", model: "whisper-large-v3" }).hasKey, true, "same server: an empty key keeps the saved one")
  fails(() => voice.setVoiceEndpoint(home, { baseURL: "https://api.openai.com/v1", model: "whisper-1" }), /API key/)
  assert.equal(voice.voiceEndpoint(home).baseURL, "https://api.groq.com/openai/v1", "refused: nothing moved")
  assert.equal(voice.setVoiceEndpoint(home, { baseURL: "http://127.0.0.1:9000/v1", model: "base" }).active, true, "a local whisper server needs no key")
  fails(() => voice.setVoiceEndpoint(home, { baseURL: "https://api.groq.com/openai/v1", model: "x" }), /API key/, "the old key did not follow to the local server and back")
  assert.equal(voice.clearVoiceEndpoint(home).active, false)
  assert.equal(voice.voiceConfig(home).provider, "", "Use automatic goes back to the chat's provider / local whisper")
  ok("voice endpoint: a saved key never follows the endpoint to another server; Use automatic")
}

// 3. App + CLI wiring.
{
  const html = read("renderer/index.html")
  assert.match(html, /id="btn-voice"[^>]*>\s*<svg class="mic-ic"/, "the mic is a line icon, not an emoji")
  assert.doesNotMatch(html, /id="btn-voice"[^>]*>🎤/)
  for (const id of ["btn-voice-more", "voice-pop", "vp-base", "vp-key", "vp-model", "vp-save", "vp-auto"]) assert.match(html, new RegExp(`id="${id}"`), id)
  assert.match(html, /id="vp-key" type="password"/, "the key field hides what is typed")
  const extras = read("renderer/composer-extras.js")
  assert.match(extras, /mic\?\.addEventListener\("contextmenu"/, "right-click on the mic opens the box")
  assert.match(extras, /call\("voiceEndpointSet", \{ baseURL: \$\("vp-base"\)\.value, apiKey: \$\("vp-key"\)\.value, model: \$\("vp-model"\)\.value \}\)/)
  assert.match(extras, /if \(\$\("vp-key"\)\) \{ \$\("vp-key"\)\.value = ""; \$\("vp-key"\)\.type = "password" \}/, "the typed key is cleared (and hidden again) when the box closes")
  const backend = read("electron/backend.cjs")
  for (const m of ["voiceEndpointGet", "voiceEndpointSet", "voiceEndpointClear"]) {
    assert.match(backend, new RegExp(`"${m}"`), `${m} is allowed`)
    assert.match(read("electron/preload.cjs"), new RegExp(`${m}: call\\("${m}"\\)`))
  }
  assert.match(read("cli/chat.js"), /\/voice api[\s\S]*setVoiceEndpoint\(home, \{ baseURL, apiKey, model \}\)/, "the CLI has the same setting")
  assert.match(read("cli/chat.js"), /"API key: ", \{ secret: true \}/, "the CLI hides the key while typing")
  ok("voice endpoint: mic icon, right-click box, bridge and CLI parity")
}

// 4. Themes and composer defaults.
{
  const html = read("renderer/index.html")
  const css = read("renderer/themes-pro.css")
  const activity = read("renderer/app/activity.js")
  const boot = read("renderer/theme.js")
  assert.match(html, /<link rel="stylesheet" href="themes-pro\.css" \/>/)
  for (const t of ["midnight", "slate", "forest", "royal", "paper"]) {
    assert.match(html, new RegExp(`<option value="${t}">`), `${t} in Appearance`)
    assert.match(css, new RegExp(`html\\[data-theme="${t}"\\] \\{`), `${t} colours`)
    assert.match(activity, new RegExp(`const THEMES = \\[[^\\]]*"${t}"`), `${t} accepted`)
    assert.match(boot, new RegExp(`"${t}"`), `${t} applied before the first paint`)
    const block = css.slice(css.indexOf(`html[data-theme="${t}"] {`))
    for (const v of ["--bg", "--bg-main", "--panel", "--border", "--text", "--muted", "--accent", "--accent-contrast", "--code-bg", "--err-bg"]) assert.match(block.slice(0, block.indexOf("\n}")), new RegExp(`\\n  ${v}: `), `${t} sets ${v}`)
  }
  assert.match(activity, /LIGHT_THEMES = new Set\(\[[^\]]*"paper"[^\]]*\]\)/, "Paper (and every light theme) gets a light title bar")
  const account = read("renderer/app/account.js")
  assert.match(account, /access: "auto",\s*thinking: "Medium",/)
  assert.match(account, /setAccess\("auto"\)\s*setThinking\("Medium"\)/)
  assert.match(html, /<span id="access-label">Auto<\/span>/)
  assert.match(html, /<span id="thinking-label">Medium<\/span>/)
  const settings = require("../cli/settings")
  const h2 = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-cli-"))
  assert.equal(settings.loadSettings(h2).access, "auto", "the CLI starts in Auto too")
  assert.equal(settings.loadSettings(h2).thinking, "medium")
  assert.equal(settings.saveSettings({ access: "auto" }, h2).access, "auto", "Auto can be saved")
  assert.equal(settings.saveSettings({ thinking: null }, h2).thinking, null, "a saved provider default stays")
  ok("themes: Midnight, Slate, Forest, Royal, Paper; defaults Auto + Medium in app and CLI")
}
console.log(`voice-endpoint: ${passed} passed`)
