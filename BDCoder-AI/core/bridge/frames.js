"use strict"
// Tether wire: a small, self-contained WebSocket (RFC 6455) frame codec.
// Written by hand on Node's `crypto` only, so the app gains no dependency.
// The VS Code extension carries an identical copy (ide/vscode/lib/frames.js);
// test/bridge-test.cjs checks the two stay the same.
const crypto = require("crypto")

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11" // fixed by RFC 6455 section 1.3
const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xA }
const MAX_MESSAGE = 16 * 1024 * 1024

/** Sec-WebSocket-Accept for a client key. */
function acceptKey(key) {
  return crypto.createHash("sha1").update(String(key) + GUID).digest("base64")
}

/** One frame. `mask` true for client-to-server frames (RFC 6455 5.3). */
function encodeFrame(opcode, payload, { mask = false, fin = true } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? "" : String(payload), "utf8")
  const len = data.length
  const head = len < 126 ? 2 : len < 65536 ? 4 : 10
  const out = Buffer.alloc(head + (mask ? 4 : 0) + len)
  out[0] = (fin ? 0x80 : 0) | (opcode & 0x0f)
  if (len < 126) out[1] = len
  else if (len < 65536) { out[1] = 126; out.writeUInt16BE(len, 2) }
  else { out[1] = 127; out.writeUInt32BE(Math.floor(len / 0x100000000), 2); out.writeUInt32BE(len >>> 0, 6) }
  if (mask) {
    out[1] |= 0x80
    const key = crypto.randomBytes(4)
    key.copy(out, head)
    for (let i = 0; i < len; i++) out[head + 4 + i] = data[i] ^ key[i & 3]
  } else data.copy(out, head)
  return out
}

/**
 * Incremental frame reader. Feed it bytes with push(); it calls
 * onMessage(opcode, Buffer) for each complete data message (fragments joined)
 * and onControl(opcode, Buffer) for close/ping/pong, which may arrive between
 * fragments. A protocol error calls onError(code, reason) and stops reading.
 */
class FrameParser {
  constructor({ requireMask = false, forbidMask = false, maxMessage = MAX_MESSAGE, onMessage, onControl, onError } = {}) {
    this.requireMask = requireMask
    this.forbidMask = forbidMask
    this.maxMessage = maxMessage
    this.onMessage = onMessage || (() => {})
    this.onControl = onControl || (() => {})
    this.onError = onError || (() => {})
    this.buf = Buffer.alloc(0)
    this.fragOp = null
    this.frags = []
    this.fragLen = 0
    this.dead = false
  }
  fail(code, reason) { this.dead = true; this.buf = Buffer.alloc(0); this.onError(code, reason) }
  push(chunk) {
    if (this.dead) return
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    while (!this.dead) {
      const b = this.buf
      if (b.length < 2) return
      const fin = (b[0] & 0x80) !== 0
      if (b[0] & 0x70) return this.fail(1002, "reserved bits set")
      const opcode = b[0] & 0x0f
      const masked = (b[1] & 0x80) !== 0
      let len = b[1] & 0x7f
      let off = 2
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4 }
      else if (len === 127) {
        if (b.length < 10) return
        const hi = b.readUInt32BE(2)
        if (hi > 0x1fffff) return this.fail(1009, "frame too large")
        len = hi * 0x100000000 + b.readUInt32BE(6); off = 10
      }
      if (this.requireMask && !masked) return this.fail(1002, "client frames must be masked")
      if (this.forbidMask && masked) return this.fail(1002, "server frames must not be masked")
      const control = opcode >= 0x8
      if (control && (!fin || len > 125)) return this.fail(1002, "bad control frame")
      if (!control && ![OP.CONT, OP.TEXT, OP.BINARY].includes(opcode)) return this.fail(1002, "unknown opcode")
      if (len > this.maxMessage) return this.fail(1009, "message too large")
      const total = off + (masked ? 4 : 0) + len
      if (b.length < total) return
      let payload = b.subarray(off + (masked ? 4 : 0), total)
      if (masked) {
        const key = b.subarray(off, off + 4)
        const plain = Buffer.alloc(len)
        for (let i = 0; i < len; i++) plain[i] = payload[i] ^ key[i & 3]
        payload = plain
      } else payload = Buffer.from(payload)
      this.buf = b.subarray(total)
      if (control) { this.onControl(opcode, payload); continue }
      if (opcode === OP.CONT) {
        if (this.fragOp === null) return this.fail(1002, "continuation without a first frame")
      } else if (this.fragOp !== null) return this.fail(1002, "new message inside a fragmented one")
      else this.fragOp = opcode
      this.fragLen += len
      if (this.fragLen > this.maxMessage) return this.fail(1009, "message too large")
      this.frags.push(payload)
      if (fin) {
        const op = this.fragOp
        const whole = this.frags.length === 1 ? this.frags[0] : Buffer.concat(this.frags)
        this.fragOp = null; this.frags = []; this.fragLen = 0
        this.onMessage(op, whole)
      }
    }
  }
}

/** Close frame payload: 2-byte code + UTF-8 reason. */
function closePayload(code = 1000, reason = "") {
  const r = Buffer.from(String(reason).slice(0, 120), "utf8")
  const out = Buffer.alloc(2 + r.length)
  out.writeUInt16BE(code, 0)
  r.copy(out, 2)
  return out
}

module.exports = { GUID, OP, MAX_MESSAGE, acceptKey, encodeFrame, FrameParser, closePayload }
