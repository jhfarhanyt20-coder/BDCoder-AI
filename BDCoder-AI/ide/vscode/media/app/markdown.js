// Safe markdown rendering for the sandboxed renderer.
//
// marked + DOMPurify are loaded as plain <script> tags from renderer/vendor,
// because the preload runs with sandbox: true and cannot require npm modules.
// Everything user/model generated is sanitized before it reaches innerHTML.
//
// The renderer CSP is style-src 'self': no inline style attributes anywhere.
// DOMPurify's default string output re-serializes style attributes it stripped
// nothing from (e.g. white-space on code blocks), which the CSP blocks and
// logs. So sanitize straight into a detached DOM fragment and insert that —
// all styling comes from the stylesheets.
;(function () {
  const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ESCAPES[c])
  }

  // URL attributes in model/user HTML. This page is file://, so a scheme-
  // relative "//host/x.png" (or "\\host\x") resolves to file://host/... - a
  // Windows UNC path that makes the OS try SMB and leak the NTLM hash. Only
  // plain web links survive: http(s)/mailto for links, http(s)/data:image for
  // images, and relative paths that stay on this page's own (empty) host.
  const URL_ATTRS = new Set(["src", "href", "srcset", "xlink:href", "poster", "action", "formaction", "background", "cite", "data"])
  const LINK_SCHEMES = new Set(["http", "https", "mailto"])
  const IMAGE_SCHEMES = new Set(["http", "https"])
  const IMAGE_TAGS = new Set(["img", "image", "source", "picture", "video", "audio", "track", "input"])

  function unsafeUrlValue(value, isImage) {
    // browsers drop ASCII whitespace/control characters inside URLs
    const v = String(value == null ? "" : value).replace(/[\u0000-\u0020\u007f]/g, "")
    if (!v) return false
    if (/^[\\/]{2}/.test(v)) return true // //host or \\host: network path
    if (/^%5c/i.test(v) || /^[\\/]%5c/i.test(v)) return true
    const m = v.match(/^([a-z][a-z0-9+.-]*):/i)
    if (!m) return false // relative to this page: no host
    const scheme = m[1].toLowerCase()
    if (isImage) {
      if (scheme === "data") return !/^data:image\/(png|gif|jpe?g|webp|bmp|avif)[;,]/i.test(v)
      return !IMAGE_SCHEMES.has(scheme)
    }
    return !LINK_SCHEMES.has(scheme)
  }

  /** true when attribute `name` on tag `tag` carries a URL that must be dropped */
  function unsafeUrlAttribute(tag, name, value) {
    const attr = String(name || "").toLowerCase()
    if (!URL_ATTRS.has(attr)) return false
    const isImage = IMAGE_TAGS.has(String(tag || "").toLowerCase()) && attr !== "href"
    if (attr === "srcset") {
      return String(value == null ? "" : value)
        .split(",")
        .some((part) => unsafeUrlValue(part.trim().split(/\s+/)[0], true))
    }
    return unsafeUrlValue(value, isImage || attr === "poster" || attr === "background")
  }

  let hooked = false
  function installHooks(purify) {
    if (hooked || !purify || typeof purify.addHook !== "function") return
    hooked = true
    purify.addHook("uponSanitizeAttribute", (node, data) => {
      if (data && unsafeUrlAttribute(node && node.nodeName, data.attrName, data.attrValue)) data.keepAttr = false
    })
    // second line of defence after DOMPurify's own URI checks
    purify.addHook("afterSanitizeAttributes", (node) => {
      if (!node || !node.attributes) return
      for (const attr of Array.from(node.attributes)) {
        if (unsafeUrlAttribute(node.nodeName, attr.name, attr.value)) node.removeAttribute(attr.name)
      }
    })
  }

  function renderMarkdown(text) {
    if (text === null || text === undefined) return ""
    const src = String(text)
    if (!src) return ""

    try {
      if (window.marked && window.DOMPurify) {
        installHooks(window.DOMPurify)
        const html = window.marked.parse(src, { async: false, breaks: true })
        // RETURN_DOM_FRAGMENT: never serialize back to a string, so no
        // style="…" attribute can reach the DOM and trip style-src 'self'.
        return window.DOMPurify.sanitize(html, {
          RETURN_DOM_FRAGMENT: true,
          // Keep links useful but harmless: they are opened externally by main.
          ADD_ATTR: ["target", "rel"],
          FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed"],
          // id/name: model HTML must not clobber the app's own element ids
          // (marked v14 emits no heading ids, so nothing in chat relies on them)
          FORBID_ATTR: ["style", "onerror", "onload", "id", "name"],
        })
      }
    } catch {
      // Fall through to plain text below.
    }

    return escapeHtml(src).replace(/\r?\n/g, "<br>")
  }

  // The text the user has selected stays selected while the model writes on:
  // remember it as positions in the text, and select the same text again.
  function keepSelection(el) {
    const s = typeof window.getSelection === "function" ? window.getSelection() : null
    // a drag that has only just begun is still empty, but its start counts
    if (!s || !s.rangeCount || (s.isCollapsed && !document.body.classList.contains("chat-selecting"))) return null
    const at = (node, offset) => {
      if (!el.contains(node)) return { node, offset } // outside: it does not change
      const r = document.createRange()
      r.selectNodeContents(el)
      r.setEnd(node, offset)
      return { chars: r.toString().length }
    }
    if (!el.contains(s.anchorNode) && !el.contains(s.focusNode)) return null
    const a = at(s.anchorNode, s.anchorOffset)
    const f = at(s.focusNode, s.focusOffset)
    const find = (p) => {
      if (p.node) return p
      const walk = document.createTreeWalker(el, 4 /* text */)
      let left = p.chars
      let last = null
      while (walk.nextNode()) {
        last = walk.currentNode
        if (left <= last.length) return { node: last, offset: left }
        left -= last.length
      }
      return last ? { node: last, offset: last.length } : { node: el, offset: 0 }
    }
    return () => {
      const x = find(a)
      const y = find(f)
      try { s.setBaseAndExtent(x.node, x.offset, y.node, y.offset) } catch {}
    }
  }

  // Insert renderMarkdown() output. Callers must use this instead of
  // `.innerHTML =` so the DOM-fragment result is inserted without a
  // serialize/reparse round-trip (which is where inline styles reappear).
  // live: the text is still being written, so long blocks stay open (long-text.js).
  function renderMarkdownInto(el, text, { live = false } = {}) {
    const out = renderMarkdown(text)
    const kept = keepSelection(el)
    if (out instanceof window.Node) el.replaceChildren(out)
    else el.innerHTML = out
    addCopyButtons(el)
    if (!live && window.foldLongCode) window.foldLongCode(el)
    if (kept) kept()
  }

  /* A Copy button on every code block (commands, errors, paths, config…).
     Made here, after sanitizing, so the model's own HTML can never add one. */
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text))
    }
    return Promise.resolve(fallbackCopy(text))
  }
  function fallbackCopy(text) {
    const ta = document.createElement("textarea")
    ta.value = text
    ta.setAttribute("readonly", "")
    ta.className = "code-copy-buffer"
    document.body.appendChild(ta)
    ta.select()
    try { document.execCommand("copy") } catch {}
    ta.remove()
  }
  // icon-only, like Claude: two squares to copy, a tick once copied
  const COPY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.3"/></svg>'
  const DONE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>'
  function addCopyButtons(root) {
    if (!root || typeof root.querySelectorAll !== "function") return
    for (const pre of root.querySelectorAll("pre")) {
      if (pre.querySelector(":scope > .code-copy")) continue
      const code = pre.querySelector("code") || pre
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = "code-copy"
      btn.title = "Copy"
      btn.setAttribute("aria-label", "Copy this code")
      btn.innerHTML = COPY_ICON
      btn.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        const text = String(code.innerText || code.textContent || "").replace(/\n$/, "")
        copyText(text).then(() => {
          btn.innerHTML = DONE_ICON
          btn.title = "Copied"
          btn.classList.add("done")
          clearTimeout(btn._t)
          btn._t = setTimeout(() => { btn.innerHTML = COPY_ICON; btn.title = "Copy"; btn.classList.remove("done") }, 1500)
        })
      })
      pre.classList.add("has-copy")
      pre.appendChild(btn)
    }
  }

  window.renderMarkdown = renderMarkdown
  window.renderMarkdownInto = renderMarkdownInto
  window.addCodeCopyButtons = addCopyButtons
  window.__vibeMarkdownUrlGuard = { unsafeUrlAttribute, unsafeUrlValue }
})()
