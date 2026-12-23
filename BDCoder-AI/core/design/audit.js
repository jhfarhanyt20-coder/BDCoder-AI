"use strict"
/**
 * What can be measured about a page's look. auditPage runs inside the page (it
 * is sent there as text, so it uses nothing from outside itself); report()
 * turns the numbers of one or more sizes into a short list for the agent.
 *   must   - faults: unreadable, cut off, broken, unusable
 *   polish - signs of an unfinished or generic design; the agent judges these
 */
function auditPage(opts) {
  const must = [], polish = [], facts = {}
  const phone = !!opts.phone
  const vw = document.documentElement.clientWidth
  const name = (el) => {
    let s = el.tagName.toLowerCase()
    if (el.id) s += "#" + el.id
    else if (typeof el.className === "string" && el.className.trim()) s += "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
    const t = (el.innerText || el.value || el.placeholder || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()
    return s + (t ? ` "${t.length > 34 ? t.slice(0, 34) + "…" : t}"` : "")
  }
  const add = (list, kind, text) => { if (list.filter((x) => x.kind === kind).length < 6) list.push({ kind, text }); else { const l = list.find((x) => x.kind === kind); l.more = (l.more || 0) + 1 } }
  const cache = new Map()
  const css = (el) => { let s = cache.get(el); if (!s) cache.set(el, (s = getComputedStyle(el))); return s }
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    for (let e = el; e; e = e.parentElement) { const s = css(e); if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return false }
    return !(css(el).clip === "rect(0px, 0px, 0px, 0px)" || (r.width <= 2 && r.height <= 2))
  }
  const cv = document.createElement("canvas"); cv.width = cv.height = 1
  const cx = cv.getContext("2d", { willReadFrequently: true })
  const colors = new Map()
  const rgba = (c) => {
    if (colors.has(c)) return colors.get(c)
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1)
    const d = cx.getImageData(0, 0, 1, 1).data, v = [d[0], d[1], d[2], d[3] / 255]
    colors.set(c, v); return v
  }
  const over = (a, b) => { const k = a[3] + b[3] * (1 - a[3]); return k ? [0, 1, 2].map((i) => (a[i] * a[3] + b[i] * b[3] * (1 - a[3])) / k).concat(k) : [0, 0, 0, 0] }
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  /** The solid colour behind an element, or null when a picture or gradient is there. */
  const behind = (el) => {
    const layers = []
    for (let e = el; e; e = e.parentElement) {
      const s = css(e)
      if (s.backgroundImage !== "none") return null
      const c = rgba(s.backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] > 0.99) break
    }
    const dark = /dark/.test(css(document.documentElement).colorScheme)
    let base = dark ? [18, 18, 18, 1] : [255, 255, 255, 1]
    for (const l of layers.reverse()) base = over(l, base)
    return base
  }
  const all = [...document.body.querySelectorAll("*")].filter((e) => !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR|WBR|SOURCE|TRACK|OPTION)$/.test(e.tagName) && !e.closest("svg *")).slice(0, 4000)
  const vis = all.filter(shown)
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" ").replace(/\s+/g, " ").trim()
  // ownText is needed by the layout checks below
  const texts = vis.map((el) => [el, ownText(el)]).filter(([, t]) => t)

  /* ---- layout ---- */
  if (document.documentElement.scrollWidth > vw + 1) {
    add(must, "sideways", `The page scrolls sideways: it is ${document.documentElement.scrollWidth}px wide on a ${vw}px screen.`)
    const wide = vis.filter((el) => { const r = el.getBoundingClientRect(); return r.right > vw + 1 && css(el).position !== "fixed" && ![...el.children].some((c) => c.getBoundingClientRect().right > vw + 1) })
    for (const el of wide.slice(0, 3)) add(must, "sideways", `Sticks out by ${Math.round(el.getBoundingClientRect().right - vw)}px: ${name(el)}`)
  }
  for (const [el] of texts) {
    const s = css(el)
    if (/hidden|clip/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 2 && s.textOverflow !== "ellipsis" && el.clientWidth > 0) add(must, "cut", `Text is cut off at the side: ${name(el)}`)
    else if (/hidden|clip/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4 && s.webkitLineClamp === "none" && el.clientHeight > 0) add(must, "cut", `Text is cut off at the bottom: ${name(el)}`)
  }
  for (const el of vis) {
    if (el === document.body || el === document.documentElement || el.matches("textarea, select, input, pre, code")) continue
    const s = css(el), r = el.getBoundingClientRect()
    if (/auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 24 && r.width > 200 && el.clientHeight < 260) add(polish, "peep", `Only ${el.clientHeight}px of a ${el.scrollHeight}px long list is visible, the rest hides behind an inner scroll: ${name(el)}`)
    const box = parseFloat(s.borderTopWidth) > 0 || s.boxShadow !== "none" || rgba(s.backgroundColor)[3] > 0.5
    if (box && r.height > 260 && r.width > 240 && el.children.length && !/center|end|between|around|evenly/.test(s.justifyContent + (/column/.test(s.flexDirection) ? "" : s.alignItems))) {
      let end = r.top
      const deep = (e) => { for (const c of e.children) { const b = c.getBoundingClientRect(); if (b.height && css(c).visibility !== "hidden") { if (ownText(c) || /^(IMG|SVG|CANVAS|VIDEO|INPUT|BUTTON|SELECT|TEXTAREA|IFRAME)$/i.test(c.tagName)) end = Math.max(end, Math.min(b.bottom, r.bottom)); if (c.tagName !== "svg") deep(c) } } }
      deep(el)
      const blank = r.bottom - end
      if (end > r.top && blank > 140 && blank > r.height * 0.22) add(polish, "blank", `The lower ${Math.round(blank)}px of this ${Math.round(r.height)}px box is empty: ${name(el)}`)
    }
  }
  for (const img of document.images) {
    if (img.complete && !img.naturalWidth && img.getAttribute("src")) add(must, "image", `Picture does not load: ${img.getAttribute("src").slice(0, 80)}`)
    else if (!img.hasAttribute("alt")) add(polish, "alt", `Picture without alt text: ${name(img)}`)
    else if (shown(img) && img.naturalWidth && css(img).objectFit === "fill") { const r = img.getBoundingClientRect(); const d = r.width / r.height / (img.naturalWidth / img.naturalHeight); if (d > 1.08 || d < 0.92) add(must, "image", `Picture is stretched: ${name(img)}`) }
  }

  /* ---- text ---- */
  const sizes = {}, fonts = {}, bangla = /[\u0985-\u09cc\u09dc-\u09e1]/ // letters; digits and the taka sign have no vowel signs
  let shaded = 0, hairy = 0
  for (const [el, t] of texts) {
    const s = css(el), px = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 600
    sizes[Math.round(px * 10) / 10] = (sizes[Math.round(px * 10) / 10] || 0) + 1
    fonts[s.fontFamily.split(",")[0].replace(/["']/g, "").trim()] = 1
    const off = el.closest("[disabled], [aria-disabled=true]")
    const bg = behind(el)
    if (!bg) shaded++
    else if (!off) {
      const c = over(rgba(s.color), bg)
      let fade = 1; for (let e = el; e; e = e.parentElement) fade *= Number(css(e).opacity)
      const k = ratio(over([c[0], c[1], c[2], fade], bg), bg), need = px >= 24 || (px >= 18.6 && bold) ? 3 : 4.5
      if (k < need - 0.05) add(must, "contrast", `Hard to read (${k.toFixed(1)}:1, needs ${need}:1): ${name(el)}`)
    }
    if (px < 11.5) add(must, "tiny", `Text is only ${px}px: ${name(el)}`)
    if (bangla.test(t)) {
      const lh = s.lineHeight === "normal" ? 1.5 : parseFloat(s.lineHeight) / px
      if (lh < 1.3) add(must, "bangla", `Bangla text with line height ${lh.toFixed(2)} is too tight for its vowel signs (use 1.4 or more): ${name(el)}`)
      if (parseFloat(s.letterSpacing) > 0.2 || parseFloat(s.letterSpacing) < -0.2) add(must, "bangla", `Letter-spacing breaks Bangla letters: ${name(el)}`)
      if (px < 13) add(polish, "banglasize", `Bangla at ${px}px is small, use 15-16px: ${name(el)}`)
    }
    if (t.length > 120) {
      const r = el.getBoundingClientRect(), per = r.width / (px * 0.5)
      if (per > 95) add(polish, "measure", `Lines are about ${Math.round(per)} characters long (45-75 reads best): ${name(el)}`)
      if (s.textAlign === "center") hairy++
      if (s.lineHeight !== "normal" && parseFloat(s.lineHeight) / px < 1.4) add(polish, "leading", `Paragraph line height is ${(parseFloat(s.lineHeight) / px).toFixed(2)}: ${name(el)}`)
    }
    if (/lorem ipsum|dolor sit amet/i.test(t)) add(must, "lorem", `Placeholder text left in: ${name(el)}`)
  }
  if (hairy) add(polish, "center", `${hairy} long paragraph(s) are centred; left aligned text is easier to read.`)

  /* ---- controls ---- */
  const controls = vis.filter((el) => el.matches("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=switch], summary"))
  for (const el of controls) {
    const r = el.getBoundingClientRect(), inText = el.tagName === "A" && css(el).display === "inline" && ownText(el.parentElement)
    const label = (el.innerText || "").trim() || el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.title || el.value || (el.querySelector("img[alt]") || {}).alt || (el.labels && el.labels.length)
    if (!label && !(el.placeholder && /INPUT|TEXTAREA/.test(el.tagName))) add(must, "name", `Control without a name (icon only? add aria-label): ${name(el)}`)
    if (/INPUT|SELECT|TEXTAREA/.test(el.tagName) && !(el.labels && el.labels.length) && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby") && !el.title) add(polish, "label", `Field without a label (a placeholder is not one): ${name(el)}`)
    const box = el.closest("label") ? el.closest("label").getBoundingClientRect() : r
    if (!inText && (Math.min(box.width, box.height) < 24 || (phone && box.height < 36))) add(phone ? must : polish, "target", `Small to ${phone ? "tap" : "click"} (${Math.round(box.width)}x${Math.round(box.height)}px): ${name(el)}`)
    if (r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= vw && !el.disabled) {
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (top && top !== el && !el.contains(top) && !top.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(top)))) add(must, "covered", `Covered by ${name(top)}, cannot be clicked: ${name(el)}`)
    }
  }
  const row = new Map()
  for (const el of controls.filter((e) => /^(BUTTON|INPUT|SELECT)$/.test(e.tagName) && !/checkbox|radio|range|color/.test(e.type))) { const p = el.parentElement; if (!row.has(p)) row.set(p, []); row.get(p).push(el) }
  for (const list of row.values()) { const h = [...new Set(list.map((e) => Math.round(e.getBoundingClientRect().height)))]; if (list.length > 1 && h.length > 1 && Math.max(...h) - Math.min(...h) > 1 && Math.max(...h) - Math.min(...h) < 14 && Math.abs(list[0].getBoundingClientRect().top - list[1].getBoundingClientRect().top) < 14) add(polish, "row", `Controls in one row have different heights (${h.join(", ")}px): ${name(list[0])}`) }

  /* ---- consistency and generic look ---- */
  const radii = {}, shadows = new Set(), offGrid = {}
  let grid = 0, gradients = 0, boxed = 0
  const emoji = /\p{Extended_Pictographic}/u
  for (const el of vis) {
    const s = css(el), r = el.getBoundingClientRect()
    const rad = parseFloat(s.borderTopLeftRadius)
    const surface = rgba(s.backgroundColor)[3] > 0.02 || parseFloat(s.borderTopWidth) > 0 || s.backgroundImage !== "none"
    if (surface && rad > 0 && rad < 60 && !s.borderTopLeftRadius.includes("%") && rad < Math.min(r.width, r.height) / 2 - 1) radii[Math.round(rad)] = (radii[Math.round(rad)] || 0) + 1
    if (s.boxShadow !== "none") shadows.add(s.boxShadow)
    if (/gradient/.test(s.backgroundImage)) {
      gradients++
      if (/text/.test(s.webkitBackgroundClip || "") || /text/.test(s.backgroundClip || "")) add(polish, "gradtext", `Gradient text: ${name(el)}`)
    }
    if (parseFloat(s.borderLeftWidth) >= 3 && parseFloat(s.borderRightWidth) < 1 && rad > 0) add(polish, "stripe", `Coloured stripe on the left of a rounded box: ${name(el)}`)
    if (surface && rad > 0 && r.width > 160 && r.height > 80) { let n = 0; for (let e = el.parentElement; e; e = e.parentElement) { const p = css(e); if (parseFloat(p.borderTopLeftRadius) > 0 && (parseFloat(p.borderTopWidth) > 0 || p.boxShadow !== "none") && e.getBoundingClientRect().width > 160) n++ } if (n >= 2) boxed++ }
    if (/flex|grid/.test(s.display) || /^(SECTION|MAIN|HEADER|FOOTER|ARTICLE|UL|FORM|DIV)$/.test(el.tagName)) for (const v of [s.paddingTop, s.paddingLeft, s.marginBottom, s.rowGap, s.columnGap]) { const px = parseFloat(v); if (px >= 4 && px <= 96) { grid++; if (Math.abs(px / 4 - Math.round(px / 4)) > 0.02 && Math.abs(px - 6) > 0.1 && Math.abs(px - 10) > 0.1 && Math.abs(px - 14) > 0.1) offGrid[Math.round(px * 10) / 10] = 1 } }
  }
  for (const [el, t] of texts) if (emoji.test(t) && el.matches("h1, h2, h3, h4, button, a, button *, a *, nav *, [class*=icon], [class*=Icon]")) add(polish, "emoji", `Emoji used as an icon: ${name(el)}`)
  if (boxed) add(polish, "boxes", `${boxed} box(es) inside boxes inside boxes; use space instead of one of the borders.`)
  const sizeList = Object.keys(sizes).map(Number).sort((a, b) => a - b), radList = Object.keys(radii).map(Number).sort((a, b) => a - b), off = Object.keys(offGrid)
  if (sizeList.length > 8) add(polish, "sizes", `${sizeList.length} different text sizes (${sizeList.join(", ")}px); 5-7 is enough.`)
  if (radList.length > 4) add(polish, "radii", `${radList.length} different corner radii (${radList.join(", ")}px); use one or two.`)
  if (shadows.size > 4) add(polish, "shadows", `${shadows.size} different shadows.`)
  if (off.length > 4) add(polish, "grid", `Spacing off the 4px scale: ${off.slice(0, 8).join(", ")}px.`)
  if (Object.keys(fonts).length > 3) add(polish, "fonts", `${Object.keys(fonts).length} font families: ${Object.keys(fonts).join(", ")}.`)
  if (gradients > 5) add(polish, "gradients", `${gradients} gradients on one page.`)
  const h1 = vis.filter((e) => e.tagName === "H1")
  const heading = h1.length ? parseFloat(css(h1[0]).fontSize) : 0, bodySize = Number((Object.entries(sizes).sort((a, b) => b[1] - a[1])[0] || [0])[0])
  if (heading && bodySize && heading / bodySize < 1.3) add(polish, "scale", `The main heading (${heading}px) is hardly bigger than the text (${bodySize}px).`)

  /* ---- styles that only show in use ---- */
  let hover = 0, focus = 0, noOutline = 0, motion = 0, reduced = 0, rules = 0
  const walk = (list) => { for (const r of list) { rules++; const t = r.selectorText || ""; if (/:hover/.test(t)) hover++; if (/:focus(-visible|-within)?\b/.test(t)) { focus++; } if (r.style && /^(none|0px)$/.test(r.style.outlineStyle || r.style.outline || "") && !/:focus/.test(t)) noOutline++; if (r.style && (r.style.transition || r.style.animation)) motion++; if (r.media && /prefers-reduced-motion/.test(r.media.mediaText)) reduced++; if (r.cssRules) try { walk(r.cssRules) } catch {} } }
  for (const s of document.styleSheets) try { walk(s.cssRules) } catch {}
  if (rules && controls.length && !phone) {
    if (!hover) add(polish, "hover", "No :hover style anywhere; controls do not react to the mouse.")
    if (!focus && noOutline) add(must, "focus", "Focus outlines are removed and no :focus-visible style replaces them; keyboard users cannot see where they are.")
    else if (!focus) add(polish, "focus", "No :focus-visible style.")
  }
  if (motion > 3 && !reduced && !phone) add(polish, "motion", "Animations without a prefers-reduced-motion rule.")
  if (phone && !document.querySelector("meta[name=viewport]")) add(must, "viewport", "No <meta name=viewport>: phones show a shrunken desktop page.")
  if (!document.documentElement.lang && !phone) add(polish, "lang", "<html> has no lang.")
  if (!document.title.trim() && !phone) add(polish, "title", "The page has no title.")
  if (!vis.length) add(must, "empty", "The page is empty.")
  facts.sizes = sizeList; facts.radii = radList; facts.fonts = Object.keys(fonts); facts.shaded = shaded; facts.controls = controls.length; facts.texts = texts.length
  return { must, polish, facts, title: document.title, height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) }
}

/** One list for the agent: a fault seen at both sizes is named once. */
function report(results, problems = []) {
  const merge = (key) => {
    const seen = new Map()
    for (const [view, r] of Object.entries(results)) for (const item of r[key]) {
      const known = seen.get(item.text)
      if (known) known.views.push(view)
      else seen.set(item.text, { ...item, views: [view] })
    }
    const count = Object.keys(results).length
    return [...seen.values()].map((x) => `- ${x.text}${count > 1 && x.views.length < count ? ` [${x.views.join(", ")}]` : ""}${x.more ? ` (and ${x.more} more like this)` : ""}`)
  }
  const must = [...problems.map((p) => `- ${p}`), ...merge("must")]
  const polish = merge("polish").slice(0, 18)
  const f = Object.values(results)[0].facts
  return {
    must: must.length,
    polish: polish.length,
    text: [
      must.length ? `## Must fix (${must.length})\n${must.join("\n")}` : "## Must fix: nothing measured",
      polish.length ? `\n## Polish: decide for each (${polish.length})\n${polish.join("\n")}` : "",
      `\n## Measured\nText sizes: ${f.sizes.join(", ") || "-"}px. Radii: ${f.radii.join(", ") || "-"}px. Fonts: ${f.fonts.join(", ") || "-"}.${f.shaded ? ` ${f.shaded} text(s) lie on a picture or gradient: check by eye that they are readable.` : ""}`,
    ].filter(Boolean).join("\n"),
  }
}

module.exports = { auditPage, report }
