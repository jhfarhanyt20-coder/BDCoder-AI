"use strict"
/**
 * A broken picture must not block a chat.
 *
 * Seen in a real chat: the agent took a screenshot with "adb ... > shot.png".
 * Windows PowerShell rewrites such output as text, so the file was no picture.
 * It went into the chat all the same, the provider refused the request, and
 * every retry and every new message sent the same broken picture again.
 *
 *  - kindOf(): what the bytes really are (PNG, JPEG, GIF, WebP, BMP), or null.
 *  - clean(): the messages for one request without pictures that are broken or
 *    that a provider refused, and with the right type for the others. The saved
 *    chat keeps them, so a chat that is already stuck works again.
 *  - refuse(): the provider said no to a picture: leave the ones in the chat out.
 */
const START = 48 // base64 characters that are enough for the first bytes
const seen = new WeakMap() // part -> { data, kind }

function kindOf(data) {
  const s = typeof data === "string" ? data : ""
  if (s.length < 16) return null
  const b = Buffer.from(s.slice(0, START), "base64")
  const text = b.toString("latin1")
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return Buffer.from(s.slice(-64), "base64").includes("IEND") || Buffer.from(s, "base64").includes("IEND") ? "image/png" : null
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
  if (/^GIF8[79]a/.test(text)) return "image/gif"
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp"
  if (text.startsWith("BM")) return "image/bmp"
  return null
}

function kindOfPart(holder) {
  const known = seen.get(holder)
  if (known && known.data === holder.data) return known.kind
  const kind = kindOf(holder.data)
  seen.set(holder, { data: holder.data, kind })
  return kind
}

const GONE = "[A picture was here. It is left out: the file is damaged or the provider refused it.]"
const shown = (p) => p && p.type === "tool_result" && p.screenshot && p.screenshot.data && p.screenshot.modelVisible !== false

function cleanPart(p) {
  if (p && p.type === "image" && p.data) {
    const kind = p.refused ? null : kindOfPart(p)
    return !kind ? { type: "text", text: GONE } : kind === p.mime ? p : { ...p, mime: kind }
  }
  if (!shown(p)) return p
  const shot = p.screenshot, kind = shot.refused ? null : kindOfPart(shot)
  if (!kind) return { ...p, output: `${String(p.output || "")}\n${GONE}`, screenshot: { ...shot, modelVisible: false } }
  return kind === (shot.mime || "image/png") ? p : { ...p, screenshot: { ...shot, mime: kind } }
}

function clean(messages) {
  return messages.map((m) => {
    if (!m || !Array.isArray(m.parts)) return m
    const parts = m.parts.map(cleanPart)
    return parts.some((p, i) => p !== m.parts[i]) ? { ...m, parts } : m
  })
}

/** Did the provider turn the request down because of a picture? */
const isRefusal = (error) => [400, 413, 415, 422].includes(Number(error && error.status)) && /\bimages?\b|image_url|\bpng\b|\bjpe?g\b|\bvision\b|multimodal|media[_ ]type/i.test(String((error && (error.body || error.message)) || ""))

/** Marks the pictures that are still being sent. Returns how many. */
function refuse(messages) {
  let n = 0
  for (const m of messages) for (const p of (m && m.parts) || []) {
    const holder = p && p.type === "image" && p.data ? p : shown(p) ? p.screenshot : null
    if (holder && !holder.refused) { holder.refused = true; n++ }
  }
  return n
}

/** A command that sends a picture, archive or program through PowerShell's ">": the file is damaged. */
const BINARY = /\.(?:png|jpe?g|gif|webp|bmp|ico|zip|7z|gz|tgz|apk|exe|dll|so|img|bin|dat|pdf|mp[34]|wav|db|sqlite)$/i

module.exports = { kindOf, clean, refuse, isRefusal, BINARY, GONE }
