"use strict"
/** show_visual: a small live example (HTML, CSS, SVG, JavaScript) right in the chat. See core/visual.js. */
const fs = require("node:fs")
const path = require("node:path")
const crypto = require("node:crypto")
const { homeDir } = require("../util")
const { filePage, problem } = require("../visual")

const show_visual = {
  name: "show_visual",
  description:
    "Show the user a small live example in the chat: a design idea, two or three variants to choose from, an animation, a chart, a diagram, a small calculator. " +
    "Use it when the user asks for an example, demo or preview of how something looks or moves, and before a visible change to an interface; not for files of the project (write those) and not for plain facts. " +
    "code is one HTML fragment with its own <style> and <script>; everything inside it, no internet (no CDN, library, web font or web picture). " +
    "The colours of the app are ready as CSS variables: --bg --panel --panel-2 --text --muted --line --accent --ok --warn --bad; use them, so it fits the light and dark themes. " +
    "Width is about 700px and can be narrow; height follows the content (no vh, no position:fixed). Animate transform and opacity only, so it stays smooth. " +
    "Buttons and sliders work; onclick=\"askChat('...')\" puts a sentence in the user's message box, for a choice such as 'Use design 2'. " +
    "The card already shows the title: do not repeat it as a heading inside. " +
    "Write every label in the language and script of the user's last message (Bangla in Bangla letters, never in Latin letters). Say in your answer what to look at; do not repeat the code there.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "A few words, in the user's language" },
      code: { type: "string", description: "The HTML fragment, complete" },
    },
    required: ["title", "code"],
  },
  perm: () => ({ tool: "bdcoder_help", subject: "show a preview" }), // only draws in the chat, in a closed frame
  paths: () => [],
  async run(a, c = {}) {
    const bad = problem(a.code)
    if (bad) throw new Error(`Not shown: ${bad}`)
    // Kept beside the chat's command output, so it goes when the chat is deleted.
    const sid = String((c.session && c.session.id) || "global").replace(/[^\w.-]+/g, "_").slice(0, 80)
    const dir = path.join((c.engine && c.engine.home) || homeDir(), "shell", sid)
    const file = path.join(dir, `preview-${crypto.randomBytes(4).toString("hex")}.html`)
    let saved = true
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, filePage(a.title, a.code)) } catch { saved = false }
    if (c.engine && c.engine.showsVisuals) return `Shown to the user in the chat, live. You have not seen it yourself.${saved ? ` (Only when the user reads this chat in VS Code or a terminal: they can open the copy ${file})` : ""}`
    if (!saved) throw new Error("Not shown: the preview file could not be saved.")
    return `This chat window cannot draw it, so it is saved as a file. Tell the user to open this file in their browser: ${file}`
  },
}

module.exports = { show_visual }
