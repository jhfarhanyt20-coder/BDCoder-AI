"use strict"
/**
 * Interface design for the agent (app and CLI):
 *   design_guide - how to design well, loaded only for interface work
 *   design_check - open the page hidden, photograph it on a desktop and a phone
 *                  size and measure its faults (core/design/)
 * core/agent/design-guard.js asks for a look when the agent changed an
 * interface and wants to finish without one.
 */
const fs = require("node:fs")
const path = require("node:path")
const { VIEWS, openTarget, launch } = require("../design/page")
const { auditPage, report } = require("../design/audit")

const TOPICS = {
  app: "apps, tools, dashboards, forms, settings",
  site: "websites, landing pages",
  desktop: "native windows: ImGui, Qt, WinForms, WPF, Tkinter, mobile",
  bangla: "Bangla text in the interface",
}
const guideFile = (id) => path.join(__dirname, "..", "knowledge", "design", `${id}.md`)

const design_guide = {
  name: "design_guide",
  description:
    "How to design an interface that looks professional. Load it BEFORE you create or restyle any user interface (page, app screen, dashboard, component, native window, game menu). Topics: " +
    Object.entries(TOPICS).map(([k, v]) => `${k} (${v})`).join("; ") + ". Give the ones that fit.",
  parameters: { type: "object", properties: { topics: { type: "array", items: { type: "string", enum: Object.keys(TOPICS) }, description: "What you are designing" } } },
  perm: () => ({ tool: "bdcoder_help", subject: "design guide" }), // reads the app's own text, like the product guide
  paths: () => [],
  async run(a) {
    const wanted = [].concat(a.topics || []).filter((t) => TOPICS[t])
    return ["core", ...new Set(wanted)].map((id) => fs.readFileSync(guideFile(id), "utf8").replace(/\r\n/g, "\n").trim()).join("\n\n---\n\n")
  },
}

const MAX_TALL = { desktop: 2400, phone: 3200 }
const selectors = (v) => [].concat(v || []).map(String).filter(Boolean).slice(0, 8)

const design_check = {
  name: "design_check",
  description:
    "Look at an interface you made: opens a local .html file or your running app (http://localhost...) in a hidden browser, returns a picture (desktop 1280 and phone 390 side by side) and a measured list of faults: unreadable contrast, cut or overflowing text, small targets, broken pictures, script errors, missing names, inconsistent sizes, generic look. Use it after every change to how something looks, fix what it finds and look again. `click` opens a menu, dialog or tab first; `selector` takes one part closer.",
  parameters: {
    type: "object",
    properties: {
      target: { type: "string", description: "Path of an .html file, or a http://localhost address" },
      view: { type: "string", enum: ["both", "desktop", "phone"], description: "Default both" },
      theme: { type: "string", enum: ["light", "dark"], description: "The system theme the page sees" },
      click: { type: "array", items: { type: "string" }, description: "CSS selectors to click in this order before the picture" },
      hover: { type: "string", description: "CSS selector to rest the mouse on" },
      selector: { type: "string", description: "Photograph only this element, larger" },
      wait: { type: "integer", description: "Extra milliseconds to wait for data (default 0, max 10000)" },
    },
    required: ["target"],
  },
  perm: (a, c) => (/^https?:/i.test(String(a.target)) ? { tool: "design_check", subject: String(a.target).slice(0, 200) } : { tool: "read", subject: path.resolve(c.cwd || ".", String(a.target || "")) }),
  paths: (a, c) => (/^https?:/i.test(String(a.target)) ? [] : [path.resolve(c.cwd || ".", String(a.target || ""))]),
  async run(a, c = {}) {
    const target = await openTarget(String(a.target || "").trim(), c.cwd || process.cwd())
    let page = null
    try {
      page = await launch(c.signal)
      const views = VIEWS[a.view] ? [a.view] : Object.keys(VIEWS)
      const problems = new Set(), results = {}, shots = []
      page.on((method, p) => {
        if (method === "Runtime.exceptionThrown") problems.add(`Script error: ${(p.exceptionDetails.exception?.description || p.exceptionDetails.text || "").split("\n")[0].slice(0, 200)}`)
        else if (method === "Runtime.consoleAPICalled" && p.type === "error") problems.add(`Console error: ${p.args.map((x) => x.value ?? x.description ?? "").join(" ").split("\n")[0].slice(0, 200)}`)
        else if (method === "Network.responseReceived" && p.response.status >= 400 && !/favicon\.ico$/.test(p.response.url)) problems.add(`Not found (${p.response.status}): ${p.response.url.replace(/^https?:\/\/127\.0\.0\.1:\d+/, "").slice(0, 160)}`)
      })
      for (const d of ["Runtime", "Network", "Page"]) await page.send(`${d}.enable`)
      if (a.theme) await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: a.theme }] })
      for (const view of views) {
        const v = VIEWS[view]
        await page.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.mobile })
        await page.send("Emulation.setTouchEmulationEnabled", { enabled: v.mobile })
        let off
        const loaded = new Promise((resolve) => { const t = setTimeout(resolve, 12000); off = page.on((m) => { if (m === "Page.loadEventFired") { clearTimeout(t); resolve() } }) })
        const nav = await page.send("Page.navigate", { url: target.url })
        if (nav.errorText) throw new Error(`The page did not open (${nav.errorText}). Is the app running at ${a.target}?`)
        await loaded
        off()
        // fonts, late pictures and entrance animations settle; pictures below the fold load
        await page.evaluate(`(async () => { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]); for (const i of document.images) i.loading = "eager"; await new Promise((r) => setTimeout(r, ${500 + Math.min(10000, Math.max(0, Number(a.wait) || 0))})) })()`)
        for (const s of selectors(a.click)) {
          const hit = await page.evaluate(`(async () => { const el = document.querySelector(${JSON.stringify(s)}); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); await new Promise((r) => setTimeout(r, 450)); return true })()`)
          if (!hit) problems.add(`click: nothing matches ${s}`)
        }
        if (a.hover) {
          const at = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(String(a.hover))}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
          if (at) { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] }); await new Promise((r) => setTimeout(r, 350)) } else problems.add(`hover: nothing matches ${a.hover}`)
        }
        const r = (results[view] = await page.evaluate(`(${auditPage})(${JSON.stringify({ phone: v.mobile })})`))
        let clip = { x: 0, y: 0, width: v.width, height: Math.min(Math.max(r.height, v.height), MAX_TALL[view]), scale: 1 }
        if (a.selector) {
          const box = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(String(a.selector))}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height } })()`)
          if (!box || box.width < 1 || box.height < 1) problems.add(`selector: nothing visible matches ${a.selector}`)
          else clip = { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: box.width + 24, height: Math.min(box.height + 24, MAX_TALL[view]), scale: box.width < 640 ? 2 : 1 }
        }
        const shot = await page.send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true }, 30000)
        shots.push({ view, data: shot.data, width: Math.round(clip.width * clip.scale), height: Math.round(clip.height * clip.scale), cut: !a.selector && r.height > MAX_TALL[view] ? r.height : 0 })
      }
      const out = report(results, [...problems])
      const picture = shots.length === 1 ? shots[0].data : await sideBySide(page, shots)
      const sizes = shots.map((s) => `${s.view} ${VIEWS[s.view].width}px${s.cut ? ` (first ${MAX_TALL[s.view]} of ${s.cut}px)` : ""}`).join(" | ")
      if (c.designChecks) c.designChecks.last = { must: out.must }
      return {
        __vibeStructuredToolResult: "file-image",
        text: [`Checked ${a.target} at ${sizes}. The picture is attached below${shots.length > 1 ? " (desktop left, phone right)" : ""}.`, "", out.text, "", out.must ? "Fix the must-fix list, then look at the picture yourself: what is weakest? Change that too and run design_check again." : "Nothing measurable is broken. Now judge the picture itself (hierarchy, alignment, spacing, is it generic?) and improve the weakest two or three things before you finish."].join("\n"),
        screenshot: { mime: "image/png", data: picture, caption: "Design check" },
      }
    } finally {
      try { await page?.close() } finally { target.close() }
    }
  },
}

/** Both sizes in one picture, drawn by the same hidden browser. */
async function sideBySide(page, shots) {
  const gap = 32, width = shots.reduce((n, s) => n + s.width, gap * (shots.length + 1)), height = Math.max(...shots.map((s) => s.height)) + gap * 2
  await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.send("Page.navigate", { url: "about:blank" })
  await page.evaluate(`(async () => { document.body.style.cssText = "margin:0;background:#8d8d8d;display:flex;align-items:flex-start;gap:${gap}px;padding:${gap}px"; for (const d of ${JSON.stringify(shots.map((s) => s.data))}) { const i = new Image(); i.src = "data:image/png;base64," + d; await i.decode(); document.body.append(i) } })()`)
  return (await page.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: true }, 30000)).data
}

module.exports = { design_guide, design_check, TOPICS }
