// Build build/icon.png (512 x 512) from build/icon-256.png for the macOS and
// Linux packages (electron-builder needs at least 512 px there). No
// dependencies: decodes the PNG with zlib, doubles each pixel, encodes again.
// Run: node scripts/make-png-512.cjs
"use strict"
const fs = require("fs")
const path = require("path")
const zlib = require("zlib")

const SRC = path.join(__dirname, "..", "build", "icon-256.png")
const OUT = path.join(__dirname, "..", "build", "icon.png")

function crc32(buf) {
  let c, crc = 0xffffffff
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}

function decode(png) {
  if (png.slice(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a PNG")
  let off = 8, w = 0, h = 0, depth = 0, type = 0, palette = null, trns = null
  const idat = []
  while (off < png.length) {
    const len = png.readUInt32BE(off), kind = png.toString("ascii", off + 4, off + 8)
    const data = png.slice(off + 8, off + 8 + len)
    if (kind === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; if (data[12]) throw new Error("interlaced PNG not supported") }
    else if (kind === "PLTE") palette = data
    else if (kind === "tRNS") trns = data
    else if (kind === "IDAT") idat.push(data)
    else if (kind === "IEND") break
    off += 12 + len
  }
  if (depth !== 8) throw new Error("only 8-bit PNG supported")
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = w * chans
  const px = Buffer.alloc(w * h * chans)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]
    const line = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const cur = Buffer.alloc(stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= chans ? cur[i - chans] : 0, b = prev[i], c = i >= chans ? prev[i - chans] : 0
      let v = line[i]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      cur[i] = v & 0xff
    }
    cur.copy(px, y * stride)
    prev = cur
  }
  // to RGBA
  const rgba = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const s = i * chans
    let r, g, b, a = 255
    if (type === 6) { r = px[s]; g = px[s + 1]; b = px[s + 2]; a = px[s + 3] }
    else if (type === 2) { r = px[s]; g = px[s + 1]; b = px[s + 2] }
    else if (type === 4) { r = g = b = px[s]; a = px[s + 1] }
    else if (type === 0) { r = g = b = px[s] }
    else { const k = px[s]; r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2]; a = trns && k < trns.length ? trns[k] : 255 }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a
  }
  return { w, h, rgba }
}

function encode(w, h, rgba) {
  const raw = Buffer.alloc(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4) }
  const chunk = (kind, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(kind, "ascii"), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))])
}

function upscale2x({ w, h, rgba }) {
  const W = w * 2, H = h * 2, out = Buffer.alloc(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.copy(out, (y * W + x) * 4, ((y >> 1) * w + (x >> 1)) * 4, ((y >> 1) * w + (x >> 1)) * 4 + 4)
  return { w: W, h: H, rgba: out }
}

if (require.main === module) {
  const img = upscale2x(decode(fs.readFileSync(SRC)))
  const png = encode(img.w, img.h, img.rgba)
  fs.writeFileSync(OUT, png)
  console.log(`icon.png ${img.w}x${img.h}, ${png.length} bytes`)
}

module.exports = { decode, encode, upscale2x }
