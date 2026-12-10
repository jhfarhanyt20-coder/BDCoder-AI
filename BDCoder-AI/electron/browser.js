"use strict"
/**
 * Browser bridge for the app's visible in-app <webview> dock.
 *
 * The old implementation created hidden BrowserWindows, so browser.* tools
 * operated on pages the user could not see. This manager now asks the trusted
 * renderer to manage its actual dock tabs, then controls those guest webContents
 * directly from the Electron main process.
 */
const electron = require("electron")
const { BrowserWindow } = electron
const getDefaultWebContents = (id) => {
  try { return electron.webContents && electron.webContents.fromId(Number(id)) } catch { return null }
}

const NO_BROWSER = "No browser available: the in-app browser only works inside the Electron app."
const ALLOWED_RESULT_CHANNEL = "vibe:browser-command-result"

class BrowserManager {
  constructor(options = {}) {
    this.tabs = new Map()
    this.activeTabID = null
    this.nextId = 1
    this.pending = new Map()
    this.commandTimeoutMs = Number(options.commandTimeoutMs) || 15000
    this.getHostWindow = options.getHostWindow || (() => {
      try {
        if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== "function") return null
        const windows = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed())
        return windows.find((w) => {
          try { return /renderer[\\/]index\.html/i.test(decodeURIComponent(new URL(w.webContents.getURL()).pathname)) } catch { return false }
        }) || windows[0] || null
      } catch { return null }
    })
    this.getWebContents = options.getWebContents || getDefaultWebContents
  }

  _request(action, args = {}) {
    const win = this.getHostWindow()
    if (!win || win.isDestroyed?.() || !win.webContents || win.webContents.isDestroyed?.()) {
      return Promise.reject(new Error(NO_BROWSER))
    }
    const requestId = `br_${Date.now().toString(36)}_${this.nextId++}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`In-app browser command timed out: ${action}`))
      }, this.commandTimeoutMs)
      this.pending.set(requestId, { resolve, reject, timer, action })
      try {
        win.webContents.send("vibe:browser-command", { requestId, action, args })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(new Error(`Could not send browser command: ${error?.message || error}`))
      }
    })
  }

  /** Called only by the trusted app renderer through the result IPC handler. */
  resolveCommand(payload = {}) {
    const requestId = String(payload.requestId || "")
    const entry = this.pending.get(requestId)
    if (!entry) return { ok: false, error: "Unknown or expired browser command" }
    clearTimeout(entry.timer)
    this.pending.delete(requestId)
    if (payload.ok === false) entry.reject(new Error(String(payload.error || `Browser command failed: ${entry.action}`)))
    else entry.resolve(payload.data)
    return { ok: true }
  }

  async listTabs() {
    const rows = await this._request("listTabs")
    const list = Array.isArray(rows) ? rows : []
    const next = new Map()
    for (const row of list) {
      if (!row || !row.id) continue
      const contentsId = Number(row.contentsId) || 0
      const contents = contentsId ? this.getWebContents(contentsId) : null
      let url = String(row.url || "about:blank")
      let title = String(row.title || "")
      try { if (contents && !contents.isDestroyed?.()) url = contents.getURL() || url } catch {}
      try { if (contents && !contents.isDestroyed?.()) title = contents.getTitle() || title } catch {}
      next.set(String(row.id), {
        id: String(row.id),
        url,
        title,
        active: !!row.active,
        generation: Number(row.generation) || 0,
        contentsId,
        refs: this.tabs.get(String(row.id))?.refs || new Map(),
      })
    }
    // Older renderer bundles may not advertise `active`; preserve the previous
    // active selection when possible, otherwise choose the first visible tab.
    if (next.size && ![...next.values()].some((tab) => tab.active)) {
      const previous = [...next.values()].find((tab) => tab.id === this.activeTabID)
      const chosen = previous || next.values().next().value
      if (chosen) chosen.active = true
    }
    this.tabs = next
    this.activeTabID = [...next.values()].find((tab) => tab.active)?.id || null
    return [...next.values()].map(({ id, url, title, active, generation }) => ({ id, url, title, active, generation }))
  }

  async currentTab() {
    const tabs = await this.listTabs()
    const active = tabs.find((tab) => tab.active) || tabs[0]
    if (!active) throw new Error("No in-app browser tab is open. Open a page in the Browser panel first.")
    return active
  }

  async createTab(options = {}) {
    if (options.reuse !== false && options.url && options.url !== "about:blank") {
      try {
        const want = new URL(String(options.url))
        const same = (u) => { try { const h = new URL(String(u)); return h.origin === want.origin && h.pathname.replace(/\/+$/, "") === want.pathname.replace(/\/+$/, "") } catch { return false } }
        const tabs = await this.listTabs()
        const hit = tabs.find((t) => same(t.url))
        if (hit) {
          await this._getTab(hit.id)
          const tab = this.tabs.get(hit.id)
          if (tab) { tab.reused = true; return tab }
        }
      } catch {}
    }
    const id = `agent_${Date.now().toString(36)}_${this.nextId++}`
    const row = await this._request("createTab", { id, url: String(options.url || "about:blank") })
    if (!row || !row.id || !Number(row.contentsId)) throw new Error("In-app browser tab was created but its page is not attached yet")
    const tab = { id: String(row.id), url: String(row.url || options.url || "about:blank"), title: String(row.title || ""), active: row.active !== false, generation: 0, contentsId: Number(row.contentsId), refs: new Map() }
    this.tabs.set(tab.id, tab)
    if (tab.active) this.activeTabID = tab.id
    return tab
  }

  async closeTab(tabID) {
    await this._request("closeTab", { tabID: String(tabID) })
    this.tabs.delete(String(tabID))
    if (this.activeTabID === String(tabID)) this.activeTabID = null
    return true
  }

  async _getTab(tabID, { activate = true } = {}) {
    let id = String(tabID || "").trim()
    let tab = id ? this.tabs.get(id) : null
    let wc = tab && tab.contentsId ? this.getWebContents(tab.contentsId) : null

    if (!id || !tab || !wc || wc.isDestroyed?.()) {
      const tabs = await this.listTabs()
      if (!id) {
        const selected = tabs.find((item) => item.active) || tabs[0]
        id = selected?.id || ""
      }
      tab = this.tabs.get(id)
      wc = tab && tab.contentsId ? this.getWebContents(tab.contentsId) : null
    }

    if (!tab || !wc || wc.isDestroyed?.()) {
      throw new Error(`Browser tab ${id || "(no active tab)"} not found. Open a page in the Browser panel or call browser.tabs.list.`)
    }
    if (activate) {
      await this._request("activateTab", { tabID: id })
      this.activeTabID = id
      for (const item of this.tabs.values()) item.active = item.id === id
    }
    return { tab, contents: wc }
  }

  async navigate(tabID, url) {
    const target = String(url || "").trim()
    if (!target) throw new Error("A URL is required")
    if (/^javascript:/i.test(target)) throw new Error("javascript: URLs are not allowed")
    const { tab, contents } = await this._getTab(tabID)
    await contents.loadURL(target)
    // Record the final URL after redirects, not just the requested one.
    let finalUrl = target
    try { finalUrl = contents.getURL() || target } catch {}
    tab.url = finalUrl
    try { tab.title = contents.getTitle() || tab.title || "" } catch {}
    tab.refs.clear()
    return true
  }

  /** Current URL/title of a tab's page (falls back to the cached values). */
  _pageInfo(tab, contents) {
    let url = tab.url || ""
    let title = tab.title || ""
    try { url = contents.getURL() || url } catch {}
    try { title = contents.getTitle() || title } catch {}
    tab.url = url
    tab.title = title
    return { url, title }
  }

  /**
   * Additive: decorate an action result with the tab's page state after the
   * action (tabID, url, title, urlBefore, navigated, generation). When the
   * action may start a navigation (click / key press), give it a short moment
   * to begin and then wait (bounded) for the load to settle.
   */
  async _afterAction(tab, contents, urlBefore, result, { settleMs = 0, maxMs = 3000 } = {}) {
    if (settleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleMs))
      const deadline = Date.now() + maxMs
      try {
        while (typeof contents.isLoading === "function" && contents.isLoading() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      } catch {}
    }
    const { url, title } = this._pageInfo(tab, contents)
    const base = result && typeof result === "object" && !Array.isArray(result) ? result : { value: result }
    return { ...base, tabID: tab.id, url, title, urlBefore, navigated: !!urlBefore && !!url && url !== urlBefore, generation: tab.generation || 0 }
  }

  async captureScreenshot(tabID, options = {}) {
    const { tab, contents } = await this._getTab(tabID)
    // Capture the actual visible webContents, shrink very large desktops to keep
    // history/provider requests bounded, and prefer JPEG to avoid huge base64 PNGs.
    const captured = await contents.capturePage()
    const size = captured?.getSize?.() || { width: 0, height: 0 }
    const image = size.width > 1440 && typeof captured.resize === "function"
      ? captured.resize({ width: 1440 })
      : captured
    const shotSize = image?.getSize?.() || size
    tab.shotScale = shotSize.width ? size.width / shotSize.width : 1
    tab.shotSize = shotSize
    const buffer = typeof image.toJPEG === "function" ? image.toJPEG(76) : image.toPNG()
    if (!buffer || !buffer.length) throw new Error("The browser returned an empty screenshot.")
    if (buffer.length > 3 * 1024 * 1024) throw new Error("The screenshot is larger than 3 MB even after compression. Reduce the page size and retry.")
    let url = tab.url || "about:blank"
    let title = tab.title || ""
    try { url = contents.getURL() || url } catch {}
    try { title = contents.getTitle() || title } catch {}
    tab.url = url
    tab.title = title
    return { buffer, tabID: tab.id, url, title, width: shotSize.width, height: shotSize.height, mime: typeof image.toJPEG === "function" ? "image/jpeg" : "image/png" }
  }

  async screenshot(tabID, options = {}) {
    const shot = await this.captureScreenshot(tabID, options)
    return shot.buffer
  }

  async evaluate(tabID, script) {
    if (typeof script !== "string" || !script.trim()) throw new Error("JavaScript expression is required")
    const { contents } = await this._getTab(tabID)
    return contents.executeJavaScript(script)
  }

  /**
   * V-09: wait until a condition holds in the tab instead of a fixed sleep.
   * Polls every 150 ms for a CSS selector or a visible text substring, and
   * optionally waits for the next did-finish-load (network idle). Page JS is
   * bounded by the same deadline, so a stuck page cannot hang the run.
   */
  async wait(tabID, options = {}) {
    const { tab, contents } = await this._getTab(tabID)
    const selector = options.selector ? String(options.selector) : ""
    const text = options.text ? String(options.text) : ""
    const networkIdle = !!options.networkIdle
    const timeoutMs = Math.max(50, Math.min(30000, Number(options.timeoutMs) || 10000))
    const started = Date.now()
    const deadline = started + timeoutMs
    const probe = selector || text
      ? `(() => {
          const sel = ${JSON.stringify(selector)};
          const wanted = ${JSON.stringify(text)};
          if (sel) { const el = document.querySelector(sel); if (el) return true; }
          if (wanted) { const body = document.body ? document.body.innerText : ''; if (String(body).includes(wanted)) return true; }
          return false;
        })()`
      : ""

    let idleDone = !networkIdle
    let onIdle = null
    if (networkIdle) {
      onIdle = () => { idleDone = true }
      try {
        contents.once("did-finish-load", onIdle)
        if (typeof contents.isLoading === "function" && !contents.isLoading()) idleDone = true
        else if (typeof contents.isLoading !== "function") idleDone = true
      } catch {
        idleDone = true
      }
    }

    const withTimeout = (promise, ms) => {
      const p = Promise.resolve(promise)
      p.catch(() => {})
      let timer
      const guard = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(1, ms)) })
      return Promise.race([p, guard]).finally(() => clearTimeout(timer))
    }

    try {
      while (true) {
        const remaining = deadline - Date.now()
        if (probe && remaining > 0) {
          // race the page probe against the remaining budget
          const found = await withTimeout(contents.executeJavaScript(probe), remaining)
          if (found && idleDone) {
            return { elapsedMs: Date.now() - started, selector, text, networkIdle, tabID: tab.id, ...this._pageInfo(tab, contents) }
          }
        } else if (!probe && idleDone) {
          return { elapsedMs: Date.now() - started, selector, text, networkIdle, tabID: tab.id, ...this._pageInfo(tab, contents) }
        }
        if (Date.now() >= deadline) {
          const what =
            [selector && `selector ${selector}`, text && `text ${JSON.stringify(text)}`, networkIdle && "network idle"]
              .filter(Boolean)
              .join(" / ") || "condition"
          throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`)
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(150, Math.max(1, deadline - Date.now()))))
      }
    } finally {
      if (onIdle) {
        try { contents.removeListener("did-finish-load", onIdle) } catch {}
      }
    }
  }

  async snapshot(tabID, options = {}) {
    const { tab, contents } = await this._getTab(tabID)
    const depth = Math.max(1, Math.min(16, Number(options.depth) || 8))
    // V-03: each snapshot is a new generation. The model must pass back the
    // generation it saw; a stale ref is rejected before we ever touch the page.
    tab.generation = (tab.generation || 0) + 1
    // Pages built from web components (Colab, many Google apps) keep their
    // buttons inside shadow roots and iframes: walk those too, remember every
    // ref by the element itself (querySelector cannot reach into a shadow
    // root) and give each control its on-screen centre for browser.click_at.
    const nodes = await contents.executeJavaScript(`(() => {
      const nodes = [];
      const selectors = 'a,button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="tab"],[role="checkbox"],[role="option"],[role="combobox"],[tabindex],[contenteditable="true"],[contenteditable=""]';
      const refMap = new Map();
      window.__vibeRefMap = refMap;
      window.__vibeNextRef = 1;
      const roots = [];
      (function collect(root, ox, oy) {
        roots.push({ root, ox, oy });
        const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
        for (const el of all) {
          if (el.hasAttribute && el.hasAttribute('data-vibe-ref')) el.removeAttribute('data-vibe-ref');
          if (el.shadowRoot) collect(el.shadowRoot, ox, oy);
          if (el.tagName === 'IFRAME') { try { const d = el.contentDocument; if (d && d.body) { const r = el.getBoundingClientRect(); collect(d, ox + r.left, oy + r.top) } } catch (e) {} }
        }
      })(document, 0, 0);
      const offsets = new Map();
      for (const { root, ox, oy } of roots) {
        for (const el of root.querySelectorAll(selectors)) {
          if (!el.getBoundingClientRect) continue;
          const view = el.ownerDocument.defaultView || window;
          const style = view.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || el.hidden || el.getAttribute('aria-hidden') === 'true') continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          const ref = 'e' + (window.__vibeNextRef++);
          el.setAttribute('data-vibe-ref', ref);
          refMap.set(ref, el);
          offsets.set(el, { x: Math.round(ox + r.left + r.width / 2), y: Math.round(oy + r.top + r.height / 2) });
        }
      }
      const seen = new Set();
      function label(node) {
        const own = node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('alt') || node.getAttribute('placeholder') || '';
        const text = own || node.innerText || node.textContent || (node.shadowRoot ? node.shadowRoot.textContent : '') || '';
        return String(text).replace(/\\s+/g, ' ').trim().slice(0, 140);
      }
      function walk(node, level) {
        if (!node || level > ${depth} || seen.has(node) || !node.tagName) return;
        seen.add(node);
        const tag = node.tagName.toLowerCase();
        const ref = node.getAttribute('data-vibe-ref') || '';
        const role = node.getAttribute('role') || tag;
        const name = ref || level === 0 ? label(node) : String(node.getAttribute('aria-label') || '').trim().slice(0, 140);
        const value = ('value' in node && typeof node.value === 'string' ? node.value : node.getAttribute('value')) || '';
        const at = ref ? offsets.get(node) : null;
        if (level === 0 || ref || name || ['main','nav','form','header','footer','h1','h2','h3'].includes(tag)) {
          nodes.push({ level, role, name: name || (['h1','h2','h3'].includes(tag) ? label(node) : ''), value: String(value).slice(0, 120), ref, tag, at });
        }
        if (node.shadowRoot) for (const child of node.shadowRoot.children) walk(child, level + 1);
        if (tag === 'iframe') { try { const d = node.contentDocument; if (d && d.body) walk(d.body, level + 1) } catch (e) {} }
        for (const child of node.children || []) walk(child, level + 1);
      }
      walk(document.body, 0);
      return nodes.slice(0, 2500);
    })()`)
    const refs = new Map()
    for (const node of Array.isArray(nodes) ? nodes : []) if (node.ref) refs.set(node.ref, node)
    tab.refs = refs
    const lines = (Array.isArray(nodes) ? nodes : []).map((node) => `${"  ".repeat(node.level)}[${node.role}] ${node.name || node.tag}${node.value ? ` = ${node.value}` : ""}${node.ref ? ` @${node.ref}` : ""}${node.at ? ` (${node.at.x},${node.at.y})` : ""}`)
    return lines.join("\n")
  }

  async click(tabID, ref, generation) {
    const { tab, contents } = await this._getTab(tabID)
    const curGen = tab.generation || 0
    if (!tab.refs.has(String(ref))) throw new Error(`Element ref ${ref} not found. Call browser.snapshot first.`)
    const gen = Number.isFinite(Number(generation)) ? Number(generation) : curGen
    if (gen !== curGen) {
      throw new Error(`Element ref ${ref} is from an older snapshot (generation ${gen}, current ${curGen}). Call browser.snapshot again.`)
    }
    const safeRef = JSON.stringify(String(ref))
    const urlBefore = this._pageInfo(tab, contents).url
    const result = await contents.executeJavaScript(`(() => {
      const el = (window.__vibeRefMap && window.__vibeRefMap.get(${safeRef})) || document.querySelector('[data-vibe-ref=' + ${safeRef} + ']');
      if (!el || !el.isConnected) throw new Error('Element ref is stale; take a new snapshot');
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return { clicked: ${safeRef}, tag: el.tagName.toLowerCase(), generation: ${curGen} };
    })()`)
    return this._afterAction(tab, contents, urlBefore, result, { settleMs: 250 })
  }

  async fill(tabID, ref, text, generation) {
    const { tab, contents } = await this._getTab(tabID)
    const curGen = tab.generation || 0
    if (!tab.refs.has(String(ref))) throw new Error(`Element ref ${ref} not found. Call browser.snapshot first.`)
    const gen = Number.isFinite(Number(generation)) ? Number(generation) : curGen
    if (gen !== curGen) {
      throw new Error(`Element ref ${ref} is from an older snapshot (generation ${gen}, current ${curGen}). Call browser.snapshot again.`)
    }
    const safeRef = JSON.stringify(String(ref))
    const safeText = JSON.stringify(String(text ?? ""))
    const urlBefore = this._pageInfo(tab, contents).url
    const result = await contents.executeJavaScript(`(() => {
      const el = (window.__vibeRefMap && window.__vibeRefMap.get(${safeRef})) || document.querySelector('[data-vibe-ref=' + ${safeRef} + ']');
      if (!el || !el.isConnected) throw new Error('Element ref is stale; take a new snapshot');
      if (el.matches('input,textarea,select')) {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${safeText}); else el.value = ${safeText};
      } else if (el.isContentEditable) {
        el.textContent = ${safeText};
      } else {
        throw new Error('Target is not an editable element');
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${safeText} }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { filled: ${safeRef} };
    })()`)
    return this._afterAction(tab, contents, urlBefore, result)
  }

  async press(tabID, key) {
    const { tab, contents } = await this._getTab(tabID)
    const normalized = String(key || "").trim()
    if (!normalized || normalized.length > 32) throw new Error("A valid key is required")
    const keys = { Enter: "ENTER", Escape: "ESC", Esc: "ESC", Tab: "TAB", Space: "SPACE", Backspace: "BACKSPACE", Delete: "DELETE", ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", Home: "HOME", End: "END", PageUp: "PAGEUP", PageDown: "PAGEDOWN" }
    const parts = normalized.split("+").map((x) => x.trim()).filter(Boolean)
    const last = parts.pop() || normalized
    const modMap = { ctrl: "control", control: "control", cmd: "meta", meta: "meta", shift: "shift", alt: "alt", option: "alt" }
    const modifiers = parts.map((m) => modMap[m.toLowerCase()]).filter(Boolean)
    const keyCode = keys[last] || keys[last[0].toUpperCase() + last.slice(1).toLowerCase()] || (last.length === 1 ? last.toUpperCase() : last.toUpperCase())
    const urlBefore = this._pageInfo(tab, contents).url
    let result
    try {
      contents.sendInputEvent({ type: "keyDown", keyCode, modifiers })
      if (!modifiers.length && last.length === 1) contents.sendInputEvent({ type: "char", keyCode: last, modifiers })
      contents.sendInputEvent({ type: "keyUp", keyCode, modifiers })
      result = { pressed: normalized }
    } catch {
      const safeKey = JSON.stringify(normalized)
      result = await contents.executeJavaScript(`(() => { const t = document.activeElement || document.body; for (const type of ['keydown','keypress','keyup']) t.dispatchEvent(new KeyboardEvent(type, {key:${safeKey}, bubbles:true, cancelable:true})); return {pressed:${safeKey}} })()`)
    }
    return this._afterAction(tab, contents, urlBefore, result, { settleMs: 250 })
  }

  /**
   * Click a point like a real mouse (x/y in the latest screenshot's pixels, or
   * the (x,y) a snapshot printed). Works on canvases, editors and controls the
   * page builds without normal buttons.
   */
  async clickAt(tabID, x, y, options = {}) {
    const { tab, contents } = await this._getTab(tabID)
    const scale = options.fromSnapshot ? 1 : (Number(tab.shotScale) || 1)
    const px = Math.round(Number(x) * scale)
    const py = Math.round(Number(y) * scale)
    if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0) throw new Error("x and y must be positive numbers from the latest screenshot")
    const button = ["left", "right", "middle"].includes(options.button) ? options.button : "left"
    const clickCount = options.double ? 2 : 1
    const urlBefore = this._pageInfo(tab, contents).url
    contents.sendInputEvent({ type: "mouseMove", x: px, y: py })
    for (let i = 1; i <= clickCount; i++) {
      contents.sendInputEvent({ type: "mouseDown", x: px, y: py, button, clickCount: i })
      contents.sendInputEvent({ type: "mouseUp", x: px, y: py, button, clickCount: i })
    }
    return this._afterAction(tab, contents, urlBefore, { clickedAt: { x: px, y: py }, button, double: !!options.double }, { settleMs: 300 })
  }

  /** Type text where the focus is, like a keyboard (code editors, rich text, any field). */
  async typeText(tabID, text) {
    const { tab, contents } = await this._getTab(tabID)
    const value = String(text ?? "")
    if (!value) throw new Error("text is required")
    if (value.length > 100000) throw new Error("Text is too long (100,000 characters at most)")
    const urlBefore = this._pageInfo(tab, contents).url
    const focus = await contents.executeJavaScript(`(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a ? { tag: a.tagName.toLowerCase(), type: String(a.type || ''), editable: !!(a.isContentEditable || /^(input|textarea)$/i.test(a.tagName)), autocomplete: String(a.getAttribute && a.getAttribute('autocomplete') || '') } : null })()`).catch(() => null)
    if (focus && (focus.type.toLowerCase() === "password" || /password|one-time-code|cc-/i.test(focus.autocomplete))) throw new Error("The focused field is a password, one-time code or card field. Nothing was typed; ask the user to type it themselves.")
    await contents.insertText(value)
    return this._afterAction(tab, contents, urlBefore, { typed: value.length, focus: focus ? focus.tag : "" }, { settleMs: 150 })
  }

  async scroll(tabID, deltaY) {
    const { tab, contents } = await this._getTab(tabID)
    const amount = Math.max(-10000, Math.min(10000, Math.trunc(Number(deltaY) || 0)))
    const urlBefore = this._pageInfo(tab, contents).url
    const result = await contents.executeJavaScript(`(() => { window.scrollBy({ top: ${amount}, left: 0, behavior: 'auto' }); return { scrollY: window.scrollY }; })()`)
    return this._afterAction(tab, contents, urlBefore, result)
  }

  async activateTab(tabID) {
    return this._request("activateTab", { tabID: String(tabID) })
  }
}

module.exports = { BrowserManager, NO_BROWSER }
