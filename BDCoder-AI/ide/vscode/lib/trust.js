"use strict"
// The chat view while VS Code has the window in Restricted Mode: it says why
// BDCoder waits and offers VS Code's own trust page. Nothing else of BDCoder
// runs then: no engine, no connection, no file or setting is read.
const crypto = require("crypto")

const TEXT = "BDCoder is waiting: trust this folder first (VS Code has it in Restricted Mode)."

function lockedHtml(webview, css) {
  const nonce = crypto.randomBytes(16).toString("base64")
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${css}"><title>BDCoder</title></head>
<body data-mode="locked"><div class="locked"><b>Trust this folder first</b>
<p>VS Code opened it in Restricted Mode. Until you trust it, BDCoder reads no files and runs nothing.</p>
<button class="btn" id="trust" type="button">Trust this folder…</button>
<p class="locked-note">Only trust folders from people you know.</p></div>
<script nonce="${nonce}">const vs = acquireVsCodeApi(); document.getElementById("trust").onclick = () => vs.postMessage({ type: "trust" })</script></body></html>`
}

/** Shows the page in `view`; returns a function that hands the view back. */
function showLocked(vscode, view, extensionUri) {
  const media = vscode.Uri.joinPath(extensionUri, "media")
  view.webview.options = { enableScripts: true, localResourceRoots: [media] }
  const sub = view.webview.onDidReceiveMessage((m) => { if (m && m.type === "trust") manageTrust(vscode) })
  view.webview.html = lockedHtml(view.webview, view.webview.asWebviewUri(vscode.Uri.joinPath(media, "chat.css")))
  return () => { sub && sub.dispose && sub.dispose() }
}

function manageTrust(vscode) { return vscode.commands.executeCommand("workbench.trust.manage") }

module.exports = { TEXT, lockedHtml, showLocked, manageTrust }
