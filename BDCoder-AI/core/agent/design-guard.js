"use strict"
/**
 * Look before done, for interfaces.
 *
 * Good design comes from looking at the result and improving it. Models rarely
 * do that by themselves: they write the CSS and answer "done". This watch
 * follows one run: when a file that decides how something looks was changed and
 * nobody looked afterwards, the model gets one agent-only note before it may
 * finish; when its last design_check still had must-fix faults, one more.
 * A model that says it cannot look is believed. Off: BDCODER_DESIGN_GUARD=off.
 */
const path = require("node:path")
const { envGet } = require("../env")
const { editedPaths } = require("./verify-guard")

const EDIT = new Set(["write", "edit", "multiedit", "apply_patch"])
const WEB = new Set([".html", ".htm", ".css", ".scss", ".sass", ".less", ".vue", ".svelte", ".astro", ".jsx", ".tsx"])
const NATIVE = /\bImGui::|\bImGuiStyle\b|\bcustomtkinter\b|\btkinter\b|\bttk\.|\bPyQt[56]\b|\bPySide[26]\b|\bQWidget\b|\bSystem\.Windows\.Forms\b|\.xaml\b/
const LOOK = /^(design_check|browser_screenshot|computer_(screenshot|zoom))$/i

const on = (env = process.env) => !["off", "0", "false", "no"].includes(String(envGet("DESIGN_GUARD", env) || "").trim().toLowerCase())

function createDesignWatch({ enabled = on() } = {}) {
  let unseen = [], native = false, faults = 0
  let askedLook = false, askedFix = false
  return {
    note(name, args, isError, output) {
      if (!enabled || isError) return
      const n = String(name || "").replace(/\./g, "_")
      if (EDIT.has(n)) {
        const files = editedPaths(n, args).filter((f) => !/(^|[\\/])\.(vibe|bdcoder)-scratch[\\/]/i.test(f))
        const web = files.filter((f) => WEB.has(path.extname(f).toLowerCase()))
        if (web.length) unseen.push(...web)
        else if (files.length && NATIVE.test(JSON.stringify(args || {}).slice(0, 400000))) { unseen.push(...files); native = true }
        return
      }
      if (!LOOK.test(n)) return
      unseen = []; native = false
      if (n === "design_check") faults = Number((/^## Must fix \((\d+)\)/m.exec(String(output || "")) || [])[1] || 0)
    },
    beforeDone() {
      if (!enabled) return null
      if (unseen.length && !askedLook) {
        askedLook = true
        const names = [...new Set(unseen.map((f) => String(f).replace(/\\/g, "/").split("/").pop()))].slice(0, 4).join(", ")
        const how = native ? "Start the program and look at a screenshot of its window (computer_screenshot)" : "Run design_check on the page (the .html file or the running app's localhost address)"
        return `# Look at it before you finish\nYou changed how something looks (${names}) and have not seen the result. ${how}, fix what is wrong, then improve the two or three weakest things and look once more. If the change does not affect the look, or it cannot be opened here, finish and say in your answer that the look was not checked.`
      }
      if (faults && !askedFix) {
        askedFix = true
        return `# Faults left in the design\nYour last design_check still listed ${faults} must-fix fault${faults > 1 ? "s" : ""}. Fix them and check again. If one is intended or not yours to change, say which and why in your answer.`
      }
      return null
    },
  }
}

module.exports = { createDesignWatch, on }
