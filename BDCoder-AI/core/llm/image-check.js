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
 *  - learnBlind() / isBlind(): a model that reads pictures is sometimes served by
 *    a provider that takes none ("No endpoints found that support image input").
 *    That provider's model gets no pictures for a week; other providers still do.
 */
const fs = require("fs")
const path = require("path")
const { homeDir } = require("../util")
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

const BLIND = "[A picture is here, but this model's provider takes no pictures, so you cannot see it. Do not guess what it shows: use text instead (logs, dumps, file sizes).]"

/** The same messages without any picture, for a provider that takes none. The saved chat keeps them. */
function withoutPictures(messages) {
  return messages.map((m) => {
    if (!m || !Array.isArray(m.parts) || !m.parts.some((p) => (p && p.type === "image" && p.data) || shown(p))) return m
    return { ...m, parts: m.parts.map((p) => p && p.type === "image" && p.data ? { type: "text", text: BLIND } : shown(p) ? { ...p, output: `${String(p.output || "")}\n${BLIND}`, screenshot: { ...p.screenshot, modelVisible: false } } : p) }
  })
}

const WEEK = 7 * 24 * 3600 * 1000
const lists = new Map() // file -> { "address model": time }
const listFile = (home) => path.join(home || homeDir(), "no-pictures.json")
const keyOf = (profile) => `${String((profile && profile.baseURL) || "").replace(/[?#].*$/, "").replace(/\/\/[^/@]*@/, "//").replace(/\/+$/, "").toLowerCase()} ${String((profile && profile.model) || "").toLowerCase()}`
function list(home) {
  const file = listFile(home)
  if (!lists.has(file)) {
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(file, "utf8")) || {} } catch {}
    lists.set(file, saved)
  }
  return lists.get(file)
}
/** Is it known that this provider's model takes no pictures? */
const isBlind = (profile, home) => Date.now() - (Number(list(home)[keyOf(profile)]) || 0) < WEEK
function learnBlind(profile, home) {
  const all = list(home)
  all[keyOf(profile)] = Date.now()
  try { fs.writeFileSync(listFile(home), JSON.stringify(all, null, 1), { mode: 0o600 }) } catch {}
}
const forModel = (messages, profile, home) => (isBlind(profile, home) ? withoutPictures(messages) : messages)

/** The provider takes no pictures at all for this model (not: this one picture is bad). */
const isUnsupported = (error) => [400, 404, 415, 422].includes(Number(error && error.status)) && /support[^.\n]{0,40}\b(?:images?|vision|image_url|multimodal)\b|\b(?:images?|vision|image_url|multimodal)\b[^.\n]{0,40}\b(?:not|un)[ -]?(?:be )?support|not (?:a )?(?:vision|multimodal)/i.test(String((error && (error.body || error.message)) || "")) && !/support(?:ed)? (?:image )?(?:formats?|types?|sizes?)|unsupported image|image (?:format|type|size)/i.test(String((error && (error.body || error.message)) || ""))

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

module.exports = { withoutPictures, isBlind, learnBlind, forModel, isUnsupported, kindOf, clean, refuse, isRefusal, BINARY, GONE }
