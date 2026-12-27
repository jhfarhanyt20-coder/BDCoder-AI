"use strict"
/** A small QR code maker (ISO 18004, byte mode, level M, versions 1-12). No dependency. */

// per version: [error correction bytes per block, [blocks, data bytes], [blocks, data bytes]]
const BLOCKS = [null,
  [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]],
  [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]], [30, [1, 50], [4, 51]], [22, [6, 36], [2, 37]]]
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58]]

const EXP = new Uint8Array(512), LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)

function correction(data, count) {
  let gen = [1]
  for (let i = 0; i < count; i++) {
    const next = new Array(gen.length + 1).fill(0)
    gen.forEach((g, j) => { next[j] ^= g; next[j + 1] ^= mul(g, EXP[i]) })
    gen = next
  }
  const rest = [...data, ...new Array(count).fill(0)]
  for (let i = 0; i < data.length; i++) { const f = rest[i]; if (f) gen.forEach((g, j) => { rest[i + j] ^= mul(g, f) }) }
  return rest.slice(data.length)
}

function codewords(bytes) {
  for (let v = 1; v < BLOCKS.length; v++) {
    const [ec, ...groups] = BLOCKS[v]
    const room = groups.reduce((n, [c, d]) => n + c * d, 0)
    const countBits = v < 10 ? 8 : 16
    if (4 + countBits + bytes.length * 8 > room * 8) continue
    let bits = "0100" + bytes.length.toString(2).padStart(countBits, "0")
    for (const b of bytes) bits += b.toString(2).padStart(8, "0")
    bits += "0".repeat(Math.min(4, room * 8 - bits.length))
    bits += "0".repeat((8 - (bits.length % 8)) % 8)
    const data = bits.match(/.{8}/g).map((x) => parseInt(x, 2))
    for (let i = 0; data.length < room; i++) data.push(i % 2 ? 17 : 236)
    const blocks = []
    let at = 0
    for (const [c, d] of groups) for (let i = 0; i < c; i++) { blocks.push(data.slice(at, at + d)); at += d }
    const checks = blocks.map((b) => correction(b, ec))
    const out = []
    for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i++) for (const b of blocks) if (i < b.length) out.push(b[i])
    for (let i = 0; i < ec; i++) for (const c of checks) out.push(c[i])
    return { version: v, out }
  }
  throw new Error("Too much text for a QR code")
}

const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0]

function bch(value, poly, bits) {
  let v = value << bits
  const top = poly.toString(2).length
  while (v.toString(2).length >= top && v) v ^= poly << (v.toString(2).length - top)
  return (value << bits) | v
}

function penalty(m) {
  const n = m.length
  let p = 0, dark = 0
  const line = (get) => {
    let run = 1, s = String(get(0))
    for (let i = 1; i < n; i++) {
      s += get(i)
      if (get(i) === get(i - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p++ } else run = 1
    }
    for (let i = s.indexOf("1011101"); i >= 0; i = s.indexOf("1011101", i + 1)) if (s.slice(Math.max(0, i - 4), i) === "0000" || s.slice(i + 7, i + 11) === "0000") p += 40
  }
  for (let i = 0; i < n; i++) { line((j) => m[i][j]); line((j) => m[j][i]) }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    dark += m[r][c]
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3
  }
  return p + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10
}

/** The code as rows of 0 and 1 (without the quiet border). */
function matrix(text) {
  const { version, out } = codewords(Buffer.from(String(text), "utf8"))
  const n = 17 + version * 4
  const m = Array.from({ length: n }, () => new Array(n).fill(null))
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) m[r][c] = v ? 1 : 0 }
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) {
    const edge = Math.max(Math.abs(r - 3), Math.abs(c - 3))
    set(r0 + r, c0 + c, edge !== 2 && edge !== 4)
  }
  for (const r of ALIGN[version]) for (const c of ALIGN[version]) {
    if (m[r][c] !== null) continue
    for (let y = -2; y < 3; y++) for (let x = -2; x < 3; x++) set(r + y, c + x, Math.max(Math.abs(y), Math.abs(x)) !== 1)
  }
  for (let i = 8; i < n - 8; i++) { if (m[6][i] === null) set(6, i, i % 2 === 0); if (m[i][6] === null) set(i, 6, i % 2 === 0) }
  const info = (mask, grid) => {
    const f = bch(mask, 0b10100110111, 10) ^ 0b101010000010010 // level M = 00
    for (let i = 0; i < 15; i++) {
      const b = (f >> i) & 1
      grid[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = b
      grid[8][i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i] = b
    }
    grid[n - 8][8] = 1
  }
  info(0, m)
  if (version >= 7) {
    const v = bch(version, 0b1111100100101, 12)
    for (let i = 0; i < 18; i++) { const b = (v >> i) & 1, r = Math.floor(i / 3), c = n - 11 + (i % 3); m[r][c] = b; m[c][r] = b }
  }
  const free = m.map((row) => row.map((v) => v === null))
  let bit = 0
  for (let c = n - 1, up = true; c > 0; c -= 2, up = !up) {
    if (c === 6) c--
    for (let i = 0; i < n; i++) for (const x of [c, c - 1]) {
      const r = up ? n - 1 - i : i
      if (free[r][x]) { m[r][x] = bit < out.length * 8 ? (out[bit >> 3] >> (7 - (bit & 7))) & 1 : 0; bit++ }
    }
  }
  let best = null
  for (let k = 0; k < 8; k++) {
    const g = m.map((row, r) => row.map((v, c) => (free[r][c] && MASKS[k](r, c) ? v ^ 1 : v)))
    info(k, g)
    const p = penalty(g)
    if (!best || p < best.p) best = { p, g }
  }
  return best.g
}

/** SVG, always dark on white so that every camera reads it. */
function svg(text, size = 220) {
  const m = matrix(text), n = m.length + 8
  let d = ""
  m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + 4} ${r + 4}h1v1h-1z` }))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#000" d="${d}"/></svg>`
}

/** For a terminal: two rows in one line of half blocks, white border included. */
function text(value) {
  const m = matrix(value), n = m.length
  const at = (r, c) => (r >= 0 && c >= 0 && r < n && c < n ? m[r][c] : 0)
  const lines = []
  for (let r = -2; r < n + 2; r += 2) {
    let s = ""
    for (let c = -2; c < n + 2; c++) s += at(r, c) ? (at(r + 1, c) ? " " : "▄") : at(r + 1, c) ? "▀" : "█"
    lines.push(s)
  }
  return lines.join("\n")
}

module.exports = { matrix, svg, text }
