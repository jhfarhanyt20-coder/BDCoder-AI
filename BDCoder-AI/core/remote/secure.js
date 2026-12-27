"use strict"
/**
 * The locked channel between a phone and this BDCoder.
 *
 * Both sides know a secret (the key made when the phone was paired, or the
 * one-time pairing code). Each connection makes fresh P-256 keys; the two
 * traffic keys come from both, so a recorded connection cannot be opened later
 * and only someone who knows the secret can talk. Everything after the two
 * hello lines is AES-256-GCM with a counter: nothing can be read, changed,
 * repeated or left out by the network, or later by a relay in between.
 * mobile/app/src/main/assets/link.js is the other side (Web Crypto).
 */
const crypto = require("node:crypto")

const VERSION = 1
const INFO = "bdcoder remote 1"
const PAIR_SALT = "bdcoder remote pairing"
const PAIR_ROUNDS = 200000
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ" // no 0 O 1 I L
const CODE_LENGTH = 10

const b64 = (b) => Buffer.from(b).toString("base64")
const unb64 = (s, size) => {
  const b = Buffer.from(String(s || ""), "base64")
  if (b.length !== size) throw new Error("bad hello")
  return b
}

/** A pairing code such as "7KQ2M-XW9TB" (about 49 bits, good once and for minutes). */
function newCode() {
  let s = ""
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)]
  return s
}
const cleanCode = (s) => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "")
const showCode = (s) => `${s.slice(0, 5)}-${s.slice(5)}`
const codeSecret = (code) => new Promise((resolve, reject) => crypto.pbkdf2(cleanCode(code), PAIR_SALT, PAIR_ROUNDS, 32, "sha256", (e, k) => (e ? reject(e) : resolve(k))))

function trafficKeys(shared, secret, nonceC, nonceS, pubC, pubS) {
  const out = Buffer.from(crypto.hkdfSync("sha256", Buffer.concat([shared, secret]), Buffer.concat([nonceC, nonceS]), Buffer.concat([Buffer.from(INFO), pubC, pubS]), 64))
  return { c2s: out.subarray(0, 32), s2c: out.subarray(32) }
}

class Box {
  constructor(sendKey, openKey) { this.sendKey = sendKey; this.openKey = openKey; this.sent = 0; this.opened = 0 }
  static iv(n) { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b }
  seal(text) {
    const c = crypto.createCipheriv("aes-256-gcm", this.sendKey, Box.iv(this.sent++))
    return Buffer.concat([c.update(text, "utf8"), c.final(), c.getAuthTag()])
  }
  open(data) {
    if (data.length < 16) throw new Error("bad message")
    const d = crypto.createDecipheriv("aes-256-gcm", this.openKey, Box.iv(this.opened))
    d.setAuthTag(data.subarray(data.length - 16))
    const text = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString("utf8")
    this.opened++
    return text
  }
}

/** The computer's side: the phone's hello in, our hello and the locked box out. */
function answerHello(hello, secret) {
  const nonceC = unb64(hello.n, 16), pubC = unb64(hello.k, 65)
  const ecdh = crypto.createECDH("prime256v1")
  const pubS = ecdh.generateKeys()
  const nonceS = crypto.randomBytes(16)
  const k = trafficKeys(ecdh.computeSecret(pubC), secret, nonceC, nonceS, pubC, pubS)
  return { reply: { v: VERSION, n: b64(nonceS), k: b64(pubS) }, box: new Box(k.s2c, k.c2s) }
}

/** The phone's side in Node (tests and other clients). */
function startHello(who) {
  const ecdh = crypto.createECDH("prime256v1")
  const pubC = ecdh.generateKeys()
  const nonceC = crypto.randomBytes(16)
  return {
    hello: { v: VERSION, who, n: b64(nonceC), k: b64(pubC) },
    finish(reply, secret) {
      const nonceS = unb64(reply.n, 16), pubS = unb64(reply.k, 65)
      const k = trafficKeys(ecdh.computeSecret(pubS), secret, nonceC, nonceS, pubC, pubS)
      return new Box(k.c2s, k.s2c)
    },
  }
}

module.exports = { VERSION, newCode, cleanCode, showCode, codeSecret, answerHello, startHello, Box, CODE_LENGTH }
