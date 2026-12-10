/**
 * Key chords for custom keybindings (~/.bdcoder/keybindings.json).
 *
 * File format: one entry per action, the value is a key chord written as
 * modifiers and a key joined by "+", e.g.
 *
 *   { "send": "Ctrl+Enter", "newLine": "Enter", "openSettings": "Ctrl+," }
 *
 * An empty string ("") turns an action's shortcut off. Actions that are not in
 * the file keep their default. Pure logic shared by the desktop app (window.VibeKeys)
 * and the CLI (require).
 */
;(function (root, factory) {
  const api = factory()
  if (typeof module === "object" && module.exports) module.exports = api
  else root.VibeKeys = api
})(typeof self !== "undefined" ? self : this, function () {
  "use strict"

  /** Defaults are exactly today's shortcuts; "" means no shortcut yet. */
  const ACTIONS = [
    { id: "send", label: "Send the message", app: "Enter", cli: "Enter" },
    { id: "newLine", label: "New line", app: "Shift+Enter", cli: "Alt+Enter" },
    { id: "newTask", label: "New chat", app: "", cli: "" },
    { id: "stop", label: "Stop the agent", app: "", cli: "Ctrl+C" },
    { id: "openSettings", label: "Open settings", app: "Ctrl+,", cli: "" },
    { id: "toggleSidebar", label: "Show or hide the left bar", app: "Ctrl+B", cli: "" },
    { id: "permissionMenu", label: "Permission mode menu", app: "", cli: "F4" },
    { id: "planMode", label: "Turn plan mode on or off", app: "", cli: "" },
    { id: "commandPalette", label: "Command list", app: "", cli: "Ctrl+P" },
    { id: "voice", label: "Voice input (start / stop)", app: "", cli: "" },
  ]
  const IDS = ACTIONS.map((a) => a.id)
  const MODS = ["Ctrl", "Alt", "Shift", "Meta"]
  const ALIAS = { control: "Ctrl", ctrl: "Ctrl", cmd: "Meta", command: "Meta", meta: "Meta", win: "Meta", super: "Meta", option: "Alt", alt: "Alt", shift: "Shift" }
  const KEY_ALIAS = { return: "Enter", enter: "Enter", esc: "Escape", escape: "Escape", space: "Space", " ": "Space", tab: "Tab", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight", backspace: "Backspace", delete: "Delete", del: "Delete", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown", plus: "+", comma: "," }

  /** "ctrl + shift + p" -> { ctrl, shift, alt, meta, key: "P" } or null. */
  function parse(chord) {
    const text = String(chord == null ? "" : chord).trim()
    if (!text) return null
    const parts = text === "+" ? ["+"] : text.replace(/\+\+$/, "+plus").split(/\s*\+\s*/).filter(Boolean)
    const out = { ctrl: false, alt: false, shift: false, meta: false, key: "" }
    for (const raw of parts) {
      const low = raw.toLowerCase()
      if (ALIAS[low] && parts.length > 1 && raw !== parts[parts.length - 1]) { out[ALIAS[low].toLowerCase()] = true; continue }
      if (ALIAS[low] && raw === parts[parts.length - 1] && parts.length > 1) return null
      if (out.key) return null
      out.key = KEY_ALIAS[low] || (/^f([1-9]|1[0-2])$/i.test(raw) ? raw.toUpperCase() : raw.length === 1 ? raw.toUpperCase() : null)
      if (!out.key) return null
    }
    return out.key ? out : null
  }
  function format(chord) {
    const p = typeof chord === "string" ? parse(chord) : chord
    if (!p) return ""
    return [p.ctrl && "Ctrl", p.alt && "Alt", p.shift && "Shift", p.meta && "Meta", p.key].filter(Boolean).join("+")
  }
  const same = (a, b) => !!a && !!b && a.key === b.key && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta

  /** A browser KeyboardEvent -> chord. */
  function fromEvent(e) {
    if (!e || ["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null
    let key = String(e.key || "")
    if (key === " ") key = "Space"
    else if (key.length === 1) key = key.toUpperCase()
    // Shift changes the printed key ("<" for ","): use the physical key then.
    if (e.code && /^(Digit|Key)/.test(e.code) && key.length === 1 && (e.shiftKey || e.altKey)) key = e.code.replace(/^(Digit|Key)/, "")
    if (e.code === "Comma") key = ","
    return { ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey, meta: !!e.metaKey, key }
  }
  /** A Node readline keypress (text, key) -> chord. */
  function fromKeypress(text, key = {}) {
    let name = String(key.name || "")
    const map = { return: "Enter", enter: "Enter", escape: "Escape", space: "Space", tab: "Tab", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", backspace: "Backspace", delete: "Delete", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" }
    if (map[name]) name = map[name]
    else if (/^f\d+$/.test(name)) name = name.toUpperCase()
    else if (name.length === 1) name = name.toUpperCase()
    else if (!name && text && text.length === 1) name = text.toUpperCase()
    if (!name) return null
    return { ctrl: !!key.ctrl, alt: !!key.meta, shift: !!key.shift, meta: false, key: name }
  }

  /**
   * The bindings in effect: defaults for `where` ("app" | "cli") with the user's
   * file on top. Unknown actions and bad chords are reported, never fatal.
   */
  function resolve(user, where = "app") {
    const bindings = {}, problems = []
    for (const a of ACTIONS) bindings[a.id] = a[where] || ""
    const src = user && typeof user === "object" && !Array.isArray(user) ? user : {}
    for (const [id, value] of Object.entries(src)) {
      if (id.startsWith("$") || id === "comment") continue
      if (!IDS.includes(id)) { problems.push(`Unknown action "${id}"`); continue }
      if (value === "" || value === null || value === false) { bindings[id] = ""; continue }
      if (typeof value !== "string" || !parse(value)) { problems.push(`"${id}": "${value}" is not a key chord`); continue }
      bindings[id] = format(value)
    }
    return { bindings, problems, clashes: clashes(bindings) }
  }
  /** Pairs of actions that share one chord. */
  function clashes(bindings) {
    const seen = new Map(), out = []
    for (const [id, chord] of Object.entries(bindings || {})) {
      const f = format(chord)
      if (!f) continue
      if (seen.has(f)) out.push({ chord: f, actions: [seen.get(f), id] })
      else seen.set(f, id)
    }
    return out
  }
  /** Which action a chord triggers, or "". */
  function actionFor(bindings, chord) {
    if (!chord) return ""
    for (const [id, value] of Object.entries(bindings || {})) if (same(parse(value), chord)) return id
    return ""
  }
  /** Only the entries that differ from the defaults (what gets saved). */
  function diff(bindings, where = "app") {
    const out = {}
    for (const a of ACTIONS) {
      const now = format(bindings[a.id] || "")
      if (bindings[a.id] !== undefined && now !== format(a[where] || "")) out[a.id] = now
    }
    return out
  }
  return { ACTIONS, IDS, MODS, parse, format, same, fromEvent, fromKeypress, resolve, clashes, actionFor, diff }
})
