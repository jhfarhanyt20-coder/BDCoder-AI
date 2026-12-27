"use strict"
// Writes assets/preview.html, the page live previews run in, from core/visual.js.
//   node mobile/sync.cjs
const fs = require("node:fs")
const path = require("node:path")
const { framePage, CSP } = require("../core/visual")
const page = framePage().replace('<meta charset="utf-8">', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP.replace(/; webrtc 'block'/, "")}">`)
if (require.main === module) fs.writeFileSync(path.join(__dirname, "app/src/main/assets/preview.html"), page)
module.exports = { page }
