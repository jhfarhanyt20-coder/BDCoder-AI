"use strict"
/** Shared helpers for the built-in tools (output clipping). */

const MAX_OUT = 30000
const clip = (s, n = MAX_OUT) => (s.length <= n ? s : s.slice(0, n / 2) + `\n\n... [${s.length - n} chars truncated] ...\n\n` + s.slice(-n / 2))

module.exports = { MAX_OUT, clip }
