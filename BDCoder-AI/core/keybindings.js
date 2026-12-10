"use strict"
/**
 * Composer preferences shared by the desktop app and the CLI:
 *   ~/.bdcoder/keybindings.json  custom shortcuts (action -> key chord, see core/composer/keys.js)
 *   ~/.bdcoder/composer.json     { "vim": false } and other message-box options
 * Both files are optional; a missing or broken file means "defaults".
 */
const fs = require("node:fs")
const path = require("node:path")
const keys = require("./composer/keys")
const { homeDir } = require("./util")

const keybindingsFile = (home = homeDir()) => path.join(home, "keybindings.json")
const composerFile = (home = homeDir()) => path.join(home, "composer.json")

function readJson(file) {
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "")
    const value = JSON.parse(text)
    return { value: value && typeof value === "object" && !Array.isArray(value) ? value : {}, error: "" }
  } catch (error) {
    if (error.code === "ENOENT") return { value: {}, error: "" }
    return { value: {}, error: `${path.basename(file)} could not be read: ${error.message}` }
  }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n")
  fs.renameSync(tmp, file)
}

/** The bindings in effect for "app" or "cli", plus problems and clashes. */
function loadKeybindings(home = homeDir(), where = "app") {
  const file = keybindingsFile(home)
  const { value, error } = readJson(file)
  const out = keys.resolve(value, where)
  if (error) out.problems.unshift(error)
  return { file, user: value, ...out, actions: keys.ACTIONS.map((a) => ({ id: a.id, label: a.label, default: a[where] || "", chord: out.bindings[a.id] || "", custom: Object.prototype.hasOwnProperty.call(value, a.id) })) }
}

/**
 * Change one action. chord "" turns the shortcut off; chord null (or the
 * default) removes the entry so the default applies again. Other entries in the
 * file (also ones for the other host) are kept.
 */
function setKeybinding(home = homeDir(), id, chord, where = "app") {
  if (!keys.IDS.includes(id)) throw new Error(`Unknown action "${id}". Actions: ${keys.IDS.join(", ")}`)
  const file = keybindingsFile(home)
  const { value, error } = readJson(file)
  if (error) throw new Error(error + " Fix or delete the file first.")
  const action = keys.ACTIONS.find((a) => a.id === id)
  if (chord === null || chord === undefined || keys.format(chord) === keys.format(action[where] || "") && chord !== "") delete value[id]
  else if (chord === "") value[id] = ""
  else {
    const parsed = keys.parse(chord)
    if (!parsed) throw new Error(`"${chord}" is not a key chord. Example: Ctrl+Shift+P`)
    value[id] = keys.format(parsed)
  }
  writeJson(file, value)
  return loadKeybindings(home, where)
}
function resetKeybindings(home = homeDir()) {
  try { fs.unlinkSync(keybindingsFile(home)) } catch (error) { if (error.code !== "ENOENT") throw error }
  return loadKeybindings(home)
}

function loadComposer(home = homeDir()) {
  const { value } = readJson(composerFile(home))
  return { vim: value.vim === true }
}
function setComposer(home = homeDir(), patch = {}) {
  const file = composerFile(home)
  const { value } = readJson(file)
  if (patch.vim !== undefined) value.vim = patch.vim === true
  writeJson(file, value)
  return loadComposer(home)
}

module.exports = { keybindingsFile, composerFile, loadKeybindings, setKeybinding, resetKeybindings, loadComposer, setComposer }
