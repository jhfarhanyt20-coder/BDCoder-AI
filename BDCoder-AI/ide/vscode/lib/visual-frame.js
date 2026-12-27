"use strict"
/**
 * Serves the one fixed page that live previews (show_visual) run in, on this
 * computer only. The page is empty: the panel hands it the code with
 * postMessage. A page with an address of its own is what keeps the preview
 * apart from the panel, VS Code and the network (rules: CSP in lib/visual.js).
 */
const http = require("node:http")
const visual = require("./visual")

let ready = null
/** "http://127.0.0.1:<port>/", or "" when it cannot start. One server for all panels. */
function frameUrl() {
  if (ready) return ready
  ready = new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method !== "GET" || req.url !== "/") { res.writeHead(404); return res.end() }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": visual.CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" })
      res.end(visual.framePage())
    })
    server.on("error", () => { ready = null; resolve("") })
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}/`))
    server.unref()
  })
  return ready
}
module.exports = { frameUrl }
