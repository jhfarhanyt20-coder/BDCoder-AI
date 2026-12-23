"use strict"
/**
 * Open a page the agent made in a hidden browser, photograph it and measure it.
 * Uses the Edge / Chrome / Brave / Chromium already on the computer through its
 * DevTools connection (no new dependency), with a throw-away profile: no
 * cookies, no sign-ins, nothing of the user's browser is touched. Local files
 * are served from a small server on 127.0.0.1 that only gives out the project's
 * own files, so module scripts and absolute paths work.
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const http = require("node:http")
const { spawn } = require("node:child_process")
const { envGet } = require("../env")

const VIEWS = { desktop: { width: 1280, height: 800, mobile: false }, phone: { width: 390, height: 844, mobile: true } }

function findBrowser() {
  const own = envGet("BROWSER_PATH")
  if (own && fs.existsSync(own)) return own
  const list = []
  if (process.platform === "win32") {
    for (const root of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean))
      list.push(path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(root, "Google", "Chrome", "Application", "chrome.exe"), path.join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"), path.join(root, "Chromium", "Application", "chrome.exe"))
  } else if (process.platform === "darwin") {
    for (const n of ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"]) list.push(`/Applications/${n}.app/Contents/MacOS/${n}`)
  } else {
    for (const dir of String(process.env.PATH || "").split(path.delimiter)) for (const n of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]) list.push(path.join(dir, n))
  }
  return list.find((p) => { try { return fs.statSync(p).isFile() } catch { return false } }) || null
}

const MIME = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm" }

/** Serve one folder on 127.0.0.1 (reads only, no hidden files, nothing outside it). */
function serveFolder(root, pageDir) {
  const real = fs.realpathSync(root)
  const inside = (p) => p === real || p.startsWith(real + path.sep)
  const pick = (rel) => {
    if (rel.split(/[\\/]/).some((part) => part.startsWith("."))) return null
    for (const base of [real, pageDir]) {
      try {
        let p = fs.realpathSync(path.join(base, rel))
        if (fs.statSync(p).isDirectory()) p = fs.realpathSync(path.join(p, "index.html"))
        if (inside(p) && MIME[path.extname(p).toLowerCase()]) return p
      } catch {}
    }
    return null
  }
  const server = http.createServer((req, res) => {
    let file = null
    try { file = req.method === "GET" ? pick(decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "")) : null } catch {}
    if (!file) { res.writeHead(404); return res.end() }
    res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()], "cache-control": "no-store" })
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res)
  })
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server)) })
}

/** The page's address: a localhost URL as it is, or a local file through serveFolder. */
async function openTarget(target, cwd) {
  if (/^https?:\/\//i.test(target)) {
    const u = new URL(target)
    if (!/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname) && !/\.localhost$/i.test(u.hostname)) throw new Error("design_check opens your own pages only: a local file or a http://localhost address. For a website on the internet use the browser tools.")
    return { url: u.href, close() {} }
  }
  const file = path.resolve(cwd, target)
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`)
  if (!/\.(html?|svg)$/i.test(file)) throw new Error("Give an .html (or .svg) file, or the http://localhost address of the running app.")
  const rel = path.relative(path.resolve(cwd), file)
  const root = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? path.resolve(cwd) : path.dirname(file)
  const server = await serveFolder(root, path.dirname(file))
  const at = path.relative(root, file).split(path.sep).map(encodeURIComponent).join("/")
  return { url: `http://127.0.0.1:${server.address().port}/${at}`, close() { server.closeAllConnections?.(); server.close() } }
}

/** A DevTools connection to one tab of a hidden browser. */
async function launch(signal) {
  if (typeof WebSocket !== "function") throw new Error("design_check needs Node.js 22 or newer when the CLI runs outside the BDCoder app.")
  const exe = findBrowser()
  if (!exe) throw new Error("No Edge, Chrome, Brave or Chromium was found on this computer, so the page cannot be photographed. Use the browser tools in the desktop app, or say that the look was not checked.")
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bdcoder-look-"))
  const child = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-gpu", "--mute-audio", "--hide-scrollbars", ...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore", windowsHide: true })
  let gone = false
  child.once("error", () => { gone = true })
  child.once("exit", () => { gone = true })
  let ws = null
  const close = async () => {
    signal?.removeEventListener?.("abort", close)
    try { ws?.close() } catch {}
    if (!gone) {
      const ended = new Promise((r) => { child.once("exit", r); setTimeout(r, 2500).unref?.() })
      try { if (process.platform === "win32") spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => {}); else child.kill("SIGKILL") } catch {}
      await ended
    }
    for (let i = 0; i < 5; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break } catch { await new Promise((r) => setTimeout(r, 200)) } }
  }
  signal?.addEventListener?.("abort", close, { once: true })
  try {
    const portFile = path.join(profile, "DevToolsActivePort")
    let port = 0
    for (let i = 0; i < 150 && !port && !gone; i++) {
      try { port = Number(fs.readFileSync(portFile, "utf8").split("\n")[0]) || 0 } catch {}
      if (!port) await new Promise((r) => setTimeout(r, 100))
    }
    if (!port) throw new Error("The hidden browser did not start.")
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    const tab = tabs.find((t) => t.type === "page")
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("Could not connect to the hidden browser.")) })
    let id = 0
    const waiting = new Map(), listeners = new Set()
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data)
      if (d.id) { const w = waiting.get(d.id); waiting.delete(d.id); if (w) d.error ? w.reject(new Error(d.error.message)) : w.resolve(d.result) }
      else for (const l of listeners) l(d.method, d.params)
    }
    ws.onclose = () => { for (const w of waiting.values()) w.reject(new Error("The hidden browser closed.")); waiting.clear() }
    const send = (method, params = {}, ms = 20000) => new Promise((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { waiting.delete(n); reject(new Error(`The page did not answer in time (${method}).`)) }, ms)
      const done = (fn) => (v) => { clearTimeout(timer); fn(v) }
      waiting.set(n, { resolve: done(resolve), reject: done(reject) })
      try { ws.send(JSON.stringify({ id: n, method, params })) } catch (e) { waiting.delete(n); done(reject)(e) }
    })
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    }
    return { send, evaluate, on: (l) => { listeners.add(l); return () => listeners.delete(l) }, close, exe }
  } catch (error) { await close(); throw error }
}

module.exports = { VIEWS, findBrowser, serveFolder, openTarget, launch }
