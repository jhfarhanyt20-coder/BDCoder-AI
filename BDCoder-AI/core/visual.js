"use strict"
/**
 * Live previews in the chat (tool show_visual).
 *
 * The model's HTML never touches the app's own page. The app shows it in a
 * sandboxed frame with an address of its own (SCHEME://frame/): no access to
 * the app, to files, to storage or to the network. The frame first loads the
 * fixed page below; the chat then hands it the code with postMessage.
 * Outside the app the same code is saved as one .html file with the same rules.
 */
const SCHEME = "bdcoder-visual"
const FRAME_URL = `${SCHEME}://frame/`
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; webrtc 'block'"
const MAX_CODE = 150000

const STYLE = `
:root{color-scheme:light dark;--bg:#0b0b0c;--panel:#161618;--panel-2:#1f1f22;--text:#ececee;--muted:#9b9ba3;--line:#2c2c31;--accent:#e0913a;--ok:#4caf6e;--warn:#e0a63a;--bad:#e0605a}
html,body{margin:0;padding:0}
body{padding:14px;background:var(--bg);color:var(--text);font:14px/1.6 "Segoe UI","Nirmala UI",system-ui,sans-serif;overflow-wrap:anywhere}
*,*::before,*::after{box-sizing:border-box}
img,svg,canvas,video{max-width:100%}
button,input,select,textarea{font:inherit;color:var(--text);background:var(--panel-2);border:1px solid var(--line);border-radius:8px;padding:6px 12px}
input[type=range],input[type=checkbox],input[type=radio]{padding:0;accent-color:var(--accent)}
button{cursor:pointer}button:hover{border-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
table{border-collapse:collapse}td,th{border-bottom:1px solid var(--line);padding:6px 10px;text-align:left}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`

// Runs inside the frame. Puts the code in, runs its scripts in order and tells the chat its height.
const RUNTIME = `(()=>{
const up=(m)=>{try{parent.postMessage(Object.assign({bdVisual:1},m),"*")}catch{}}
const theme=(t)=>{for(const k in t||{})if(/^[a-z0-9-]+$/.test(k)){if(k==="scheme")document.documentElement.style.colorScheme=t[k];else document.documentElement.style.setProperty("--"+k,t[k])}}
addEventListener("error",(e)=>up({error:String(e.message||"error").slice(0,300)}))
addEventListener("unhandledrejection",(e)=>up({error:String(e.reason&&e.reason.message||e.reason||"error").slice(0,300)}))
addEventListener("click",(e)=>{const a=e.target&&e.target.closest&&e.target.closest("a[href]");if(a&&!(a.getAttribute("href")||"").startsWith("#"))e.preventDefault()},true)
addEventListener("wheel",(e)=>{if(e.deltaY<0)up({wheelUp:1})},{passive:true})
window.askChat=(text)=>up({ask:String(text==null?"":text).slice(0,2000)})
window.bdVisualRun=(code)=>{
if(document.readyState!=="complete"){addEventListener("load",()=>setTimeout(()=>window.bdVisualRun(code)),{once:true});return}
const px=String(code).replace(/(\\d+(?:\\.\\d+)?)(?:[sld]?vh)\\b/g,(_,n)=>Math.round(n*4.2)+"px")
const d=new DOMParser().parseFromString(px,"text/html")
for(const a of [...d.body.attributes])try{document.body.setAttribute(a.name,a.value)}catch{}
for(const n of [...d.head.childNodes])if(n.nodeName==="STYLE"||n.nodeName==="SCRIPT")document.head.appendChild(document.importNode(n,true))
document.body.replaceChildren(...[...d.body.childNodes].map((n)=>document.importNode(n,true)))
let last=0
const size=()=>{const h=Math.ceil(document.body.getBoundingClientRect().height);if(Math.abs(h-last)>1){last=h;up({height:h})}}
new ResizeObserver(size).observe(document.body);size()
for(const old of [...document.querySelectorAll("script")]){if(old.dataset.bd)continue;const s=document.createElement("script");for(const a of old.attributes)s.setAttribute(a.name,a.value);s.dataset.bd="1";s.textContent=old.textContent;old.replaceWith(s)}
document.dispatchEvent(new Event("DOMContentLoaded",{bubbles:true}));dispatchEvent(new Event("load"));size();up({ready:1})}
addEventListener("message",(e)=>{if(e.source!==parent||parent===window||!e.data)return;if(e.data.theme)theme(e.data.theme);if(typeof e.data.code==="string"&&!window.bdDone){window.bdDone=1;window.bdVisualRun(e.data.code)}})
if(parent!==window)up({hello:1})
})()`

const page = (title, extra = "", meta = "") =>
  `<!doctype html><html><head><meta charset="utf-8">${meta}<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style><script data-bd="1">${RUNTIME}</script></head><body>${extra}</body></html>`

/** The fixed page every preview frame starts with. */
const framePage = () => page("Preview")

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
/** One stand-alone file with the same look and the same limits (CLI, VS Code). */
function filePage(title, code) {
  const json = JSON.stringify(String(code)).replace(/</g, "\\u003c")
  return page(esc(title || "Preview"), `<script data-bd="1">bdVisualRun(${json})</script>`, `<meta http-equiv="Content-Security-Policy" content="${CSP.replace(/; webrtc 'block'/, "")}">`)
}

/** What is wrong with the code, in words the model can act on. "" when nothing is. */
function problem(code) {
  const s = String(code || "")
  if (!s.trim()) return "code is empty. Send the HTML to show."
  if (s.length > MAX_CODE) return `code is ${s.length} characters; the limit is ${MAX_CODE}. Make a smaller example.`
  if (!/<[a-z!][^>]*>/i.test(s)) return "code has no HTML in it. Send HTML (or an <svg>), not Markdown or plain text."
  const outside = /<(?:script|link|img|iframe|video|audio|source)\b[^>]*?\b(?:src|href)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/i.exec(s) || /@import\s+(?:url\()?["']?((?:https?:)?\/\/[^"')\s]+)/i.exec(s) || /\b(?:import|from)\s*\(?["'](https?:\/\/[^"']+)/.exec(s)
  if (outside) return `it loads ${outside[1].slice(0, 120)}. A preview has no internet: no CDN, library, web font or web picture. Write it with plain HTML, CSS, SVG or canvas, and draw pictures as inline SVG.`
  const opens = (s.match(/<script\b/gi) || []).length
  if (opens > (s.match(/<\/script\s*>/gi) || []).length) return "a <script> is not closed; the code looks cut off. Send the whole code again, shorter if needed."
  const vm = require("node:vm")
  for (const m of s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\btype\s*=\s*["']?(?!text\/javascript|application\/javascript)[\w/+-]+/i.test(m[1])) continue
    try { new vm.Script(m[2], { filename: "preview.js" }) } catch (e) {
      const line = /preview\.js:(\d+)/.exec(String(e.stack || ""))
      return `its script does not run: ${e.message}${line ? ` (line ${line[1]} of the script)` : ""}. Fix it and call show_visual again.`
    }
  }
  return ""
}

module.exports = { SCHEME, FRAME_URL, CSP, MAX_CODE, framePage, filePage, problem }
