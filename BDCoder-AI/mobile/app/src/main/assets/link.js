"use strict"
/**
 * The phone's side of the locked channel (the computer's side is
 * core/remote/secure.js). Only Web Crypto and WebSocket: nothing to download.
 */
;(function (root) {
  const VERSION = 1
  const enc = new TextEncoder(), dec = new TextDecoder()
  const subtle = root.crypto.subtle
  const b64 = (buf) => { let s = ""; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s) }
  const unb64 = (s) => Uint8Array.from(atob(String(s || "")), (c) => c.charCodeAt(0))
  const join = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) { out.set(p, at); at += p.length }
    return out
  }
  const iv = (n) => { const b = new Uint8Array(12); new DataView(b.buffer).setBigUint64(4, BigInt(n)); return b }

  async function codeSecret(code) {
    const clean = String(code || "").toUpperCase().replace(/[^0-9A-Z]/g, "")
    const key = await subtle.importKey("raw", enc.encode(clean), "PBKDF2", false, ["deriveBits"])
    return new Uint8Array(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("bdcoder remote pairing"), iterations: 200000 }, key, 256))
  }

  async function trafficKeys(mine, theirPub, secret, nonceC, nonceS, pubC, pubS) {
    const pub = await subtle.importKey("raw", theirPub, { name: "ECDH", namedCurve: "P-256" }, false, [])
    const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: pub }, mine, 256))
    const base = await subtle.importKey("raw", join(shared, secret), "HKDF", false, ["deriveBits"])
    const bits = new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: join(nonceC, nonceS), info: join(enc.encode("bdcoder remote 1"), pubC, pubS) }, base, 512))
    const aes = (raw, use) => subtle.importKey("raw", raw, "AES-GCM", false, [use])
    return { send: await aes(bits.slice(0, 32), "encrypt"), open: await aes(bits.slice(32), "decrypt") }
  }

  /**
   * One connection. who: "pair" or this phone's id; secret: 32 bytes.
   * Resolves when the computer has proved that it knows the secret too:
   * { request(method, params), onNotify, onClose, close() }.
   */
  function connect(url, who, secret, { timeoutMs = 6000 } = {}) {
    return new Promise((resolve, reject) => {
      const ws = new root.WebSocket(url)
      ws.binaryType = "arraybuffer"
      const waiting = new Map()
      let keys = null, sent = 0, opened = 0, seq = 0, open = false, ended = false
      let out = Promise.resolve(), inbox = Promise.resolve()
      let mine, nonceC, pubC
      const link = { onNotify: null, onClose: null, url, request, close: () => finish(new Error("closed")) }
      const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs)

      function finish(error) {
        if (ended) return
        ended = true
        clearTimeout(timer)
        try { ws.close() } catch {}
        for (const w of waiting.values()) w.reject(error)
        waiting.clear()
        if (!open) reject(error)
        else if (link.onClose) link.onClose(error)
      }
      function send(obj) {
        out = out.then(async () => {
          const data = await subtle.encrypt({ name: "AES-GCM", iv: iv(sent++) }, keys.send, enc.encode(JSON.stringify(obj)))
          if (!ended) ws.send(data)
        }).catch(finish)
      }
      function request(method, params = {}, { timeoutMs: limit = 60000 } = {}) {
        if (ended) return Promise.reject(new Error("closed"))
        const id = ++seq
        return new Promise((res, rej) => {
          const t = setTimeout(() => { waiting.delete(id); rej(new Error("The computer did not answer.")) }, limit)
          waiting.set(id, { resolve: (v) => { clearTimeout(t); res(v) }, reject: (e) => { clearTimeout(t); rej(e) } })
          send({ id, method, params })
        })
      }

      ws.onopen = async () => {
        try {
          const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
          mine = pair.privateKey
          pubC = new Uint8Array(await subtle.exportKey("raw", pair.publicKey))
          nonceC = root.crypto.getRandomValues(new Uint8Array(16))
          ws.send(JSON.stringify({ v: VERSION, who, n: b64(nonceC), k: b64(pubC) }))
        } catch (e) { finish(e) }
      }
      ws.onmessage = (ev) => {
        inbox = inbox.then(async () => {
          if (ended) return
          if (!keys) {
            const reply = JSON.parse(ev.data)
            if (reply.error) return finish(Object.assign(new Error(reply.error), { code: reply.error }))
            const nonceS = unb64(reply.n), pubS = unb64(reply.k)
            keys = await trafficKeys(mine, pubS, secret, nonceC, nonceS, pubC, pubS)
            // the first locked question: only the right computer can answer it
            request("remote.hello").then((info) => { open = true; clearTimeout(timer); link.info = info; resolve(link) }, finish)
            return
          }
          const text = dec.decode(await subtle.decrypt({ name: "AES-GCM", iv: iv(opened++) }, keys.open, ev.data))
          const msg = JSON.parse(text)
          if (msg.id != null) {
            const w = waiting.get(msg.id)
            waiting.delete(msg.id)
            if (w) msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result)
          } else if (link.onNotify) link.onNotify(msg.method, msg.params || {})
        }).catch((e) => finish(e))
      }
      ws.onerror = () => finish(new Error("unreachable"))
      ws.onclose = (ev) => finish(Object.assign(new Error(ev.reason || "closed"), { code: ev.reason === "removed" ? "unknown" : "" }))
    })
  }

  /** The first address that answers wins. An "unknown" answer (this phone was removed) is final. */
  async function connectAny(addresses, port, who, secret, opts) {
    if (!addresses.length) throw new Error("unreachable")
    const tries = addresses.map((a) => connect(`ws://${a}:${port}/remote`, who, secret, opts))
    try {
      const link = await Promise.any(tries)
      for (const t of tries) t.then((l) => { if (l !== link) l.close() }, () => {})
      return link
    } catch (e) {
      const list = e.errors || [e]
      throw list.find((x) => x.code) || list.find((x) => x.message === "refused") || list[0]
    }
  }

  /** What a pairing QR code holds. */
  function readLink(text) {
    const m = /^bdcoder:\/\/pair\?(.*)$/.exec(String(text || "").trim())
    if (!m) return null
    const q = new URLSearchParams(m[1])
    const addresses = (q.get("a") || "").split(",").filter((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a))
    const port = Number(q.get("p"))
    if (!addresses.length || !(port > 0 && port < 65536) || !q.get("c")) return null
    return { addresses, port, code: q.get("c"), id: q.get("i") || "", name: q.get("n") || "BDCoder" }
  }

  root.BDLink = { connect, connectAny, codeSecret, readLink, b64, unb64 }
})(typeof window !== "undefined" ? window : globalThis)
