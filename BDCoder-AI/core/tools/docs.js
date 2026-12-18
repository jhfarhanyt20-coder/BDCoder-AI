"use strict"
/**
 * Text out of documents the user hands over, with no new dependency:
 *   .docx / .xlsx / .pptx  - ZIP files of XML (read with node:zlib)
 *   .pdf                   - plain-text PDFs (Flate streams, Tj/TJ text); scanned
 *                            PDFs (pictures only) report that there is no text
 * and pictures (.png .jpg .jpeg .gif .webp) for models that can see.
 * Used by the read tool.
 */
const zlib = require("node:zlib")
const path = require("node:path")

const DOC_EXT = new Set([".docx", ".xlsx", ".pptx", ".pdf"])
const IMG_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }
const MAX_CHARS = 60000

/* ---------------- ZIP ---------------- */
function unzip(buf) {
  // end of central directory: last 22..65557 bytes
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error("Not a valid Office file (no ZIP directory)")
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const files = new Map()
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8")
    p += 46 + nameLen + extraLen + commentLen
    files.set(name, () => {
      const lNameLen = buf.readUInt16LE(local + 26)
      const lExtraLen = buf.readUInt16LE(local + 28)
      const start = local + 30 + lNameLen + lExtraLen
      const raw = buf.slice(start, start + csize)
      if (method === 0) return raw
      if (method === 8) return zlib.inflateRawSync(raw)
      throw new Error(`Unsupported compression in ${name}`)
    })
  }
  return files
}
const xmlOf = (files, name) => (files.has(name) ? files.get(name)().toString("utf8") : "")
function decode(s) {
  return String(s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&")
}

function docxText(buf) {
  const files = unzip(buf)
  const xml = xmlOf(files, "word/document.xml")
  if (!xml) throw new Error("No document body found in this .docx")
  const body = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<\/w:tc>/g, "\t")
    .replace(/<\/w:tr>/g, "\n")
    .replace(/<[^>]+>/g, "")
  return decode(body).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
}

function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || "")
  if (!m) return 0
  let n = 0
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}
function xlsxText(buf, { maxRows = 2000 } = {}) {
  const files = unzip(buf)
  const shared = []
  const ss = xmlOf(files, "xl/sharedStrings.xml")
  for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(decode((si.match(/<t[^>]*>[\s\S]*?<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, "")).join("")))
  const wb = xmlOf(files, "xl/workbook.xml")
  const rels = xmlOf(files, "xl/_rels/workbook.xml.rels")
  const relTarget = {}
  for (const r of rels.match(/<Relationship\b[^>]*>/g) || []) {
    const id = /Id="([^"]+)"/.exec(r), t = /Target="([^"]+)"/.exec(r)
    if (id && t) relTarget[id[1]] = t[1].replace(/^\/?xl\//, "")
  }
  const sheets = []
  for (const s of wb.match(/<sheet\b[^>]*>/g) || []) {
    const name = /name="([^"]*)"/.exec(s), rid = /r:id="([^"]+)"/.exec(s)
    sheets.push({ name: decode(name ? name[1] : "Sheet"), file: rid && relTarget[rid[1]] ? "xl/" + relTarget[rid[1]] : null })
  }
  if (!sheets.length) for (const k of files.keys()) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) sheets.push({ name: path.basename(k, ".xml"), file: k })
  const out = []
  for (const sh of sheets) {
    const xml = sh.file ? xmlOf(files, sh.file) : ""
    out.push(`## Sheet: ${sh.name}`)
    let rows = 0
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) || []) {
      if (++rows > maxRows) { out.push(`… more rows not shown (first ${maxRows})`); break }
      const cells = []
      for (const c of row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
        const ref = /\br="([A-Z]+\d+)"/.exec(c), type = /\bt="([^"]+)"/.exec(c)
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)
        let val = ""
        if (type && type[1] === "s" && v) val = shared[Number(v[1])] ?? ""
        else if (type && type[1] === "inlineStr") val = decode((c.match(/<t[^>]*>[\s\S]*?<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, "")).join(""))
        else if (v) val = decode(v[1])
        cells[ref ? colIndex(ref[1]) : cells.length] = String(val).replace(/[\t\r\n]+/g, " ")
      }
      out.push(Array.from(cells, (x) => x ?? "").join("\t"))
    }
  }
  return out.join("\n").trim()
}

function pptxText(buf) {
  const files = unzip(buf)
  const slides = [...files.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]))
  const out = []
  slides.forEach((k, i) => {
    const xml = xmlOf(files, k)
    const paras = (xml.match(/<a:p>[\s\S]*?<\/a:p>/g) || []).map((p) => decode((p.match(/<a:t>[\s\S]*?<\/a:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, "")).join(""))).filter(Boolean)
    out.push(`## Slide ${i + 1}`, ...paras)
  })
  return out.join("\n").trim()
}

/* ---------------- PDF (text-based) ---------------- */
function pdfString(s) {
  // the body of a (...) string, with its escapes
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e) => {
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8))
    return { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" }[e]
  })
}
function textOps(content) {
  const out = []
  // strings in (...) with balanced parentheses, and <hex> strings, followed by Tj/TJ/'/"
  const re = /\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:[^()\\]|\\.|\((?:[^()\\]|\\.)*\))*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]+)>\s*Tj|(T\*|Td|TD|ET)/g
  let m
  while ((m = re.exec(content))) {
    if (m[1] != null) {
      let line = ""
      const inner = /\(((?:[^()\\]|\\.)*)\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g
      let n
      while ((n = inner.exec(m[1]))) {
        if (n[1] != null) line += pdfString(n[1])
        else if (n[2] != null) line += hexText(n[2])
        else if (n[3] != null && Number(n[3]) < -200) line += " "
      }
      out.push(line)
    } else if (m[2] != null) out.push(pdfString(m[2]))
    else if (m[3] != null) out.push(hexText(m[3]))
    else if (m[4]) out.push("\n")
  }
  return out.join("")
}
function hexText(h) {
  const hex = h.replace(/\s+/g, "")
  if (hex.length % 4 === 0 && /^(00|FE)/i.test(hex)) { // two-byte text
    let s = ""
    for (let i = 0; i < hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
    return s
  }
  let s = ""
  for (let i = 0; i + 1 < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
  return s
}
function pdfText(buf) {
  const src = buf.toString("latin1")
  if (!src.startsWith("%PDF")) throw new Error("Not a PDF file")
  const parts = []
  const re = /<<([\s\S]{0,600}?)>>\s*stream\r?\n/g
  let m
  while ((m = re.exec(src))) {
    const dict = m[1]
    const start = m.index + m[0].length
    const end = src.indexOf("endstream", start)
    if (end < 0) break
    re.lastIndex = end
    if (/\/Subtype\s*\/Image|\/Type\s*\/XObject|\/FontFile|\/Length1/.test(dict)) continue
    let data = buf.slice(start, end)
    if (/\/FlateDecode/.test(dict)) {
      try { data = zlib.inflateSync(data) } catch { try { data = zlib.inflateSync(data.slice(0, data.length - 2)) } catch { continue } }
    } else if (/\/Filter/.test(dict)) continue
    const text = data.toString("latin1")
    if (!/T[Jj]/.test(text)) continue
    parts.push(textOps(text))
  }
  const text = parts.join("\n").replace(/[^\S\n]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim()
  if (!text) return "(This PDF has no readable text: it is probably scanned pictures or uses an encoding that cannot be read without an extra tool. Ask the user for a text copy, or open it in the browser.)"
  return text
}

/** Plain text of a document, or null when the extension is not a document. */
function documentText(file, buf) {
  const ext = path.extname(file).toLowerCase()
  if (!DOC_EXT.has(ext)) return null
  let text
  if (ext === ".docx") text = docxText(buf)
  else if (ext === ".xlsx") text = xlsxText(buf)
  else if (ext === ".pptx") text = pptxText(buf)
  else text = pdfText(buf)
  const kind = ext.slice(1).toUpperCase()
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + `\n… [cut at ${MAX_CHARS} characters; ask for a part with grep or open it another way]`
  return `[${kind} document: text only, layout and pictures left out]\n\n${text || "(no text found)"}`
}

const imageMime = (file) => IMG_MIME[path.extname(file).toLowerCase()] || null

module.exports = { documentText, imageMime, DOC_EXT, _internal: { unzip, docxText, xlsxText, pptxText, pdfText, textOps } }
