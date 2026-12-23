"use strict"
/**
 * Where the free "BDCoder AI" models are reached.
 *   RELAY    carries the conversations; it holds no keys and may be asleep at times.
 *   WEBSITE  signs people in, counts requests, and answers too when the relay cannot
 *            (its host refuses prompts with shell commands, so only simple ones pass).
 */
const WEBSITE = "https://bdcoderai.onrender.com"
const RELAY = "https://8790-agrftlnzlkdm3yn2ea2bxnev6u.instabox.tech"
// Up to 0.3.44: a Railway host that is gone; never send the user's token there.
const OLD_HOST = /^https:\/\/vibecoder-website-production\.up\.railway\.app(\/|$)/i

/** A saved free-model address -> the one to use now. */
function currentBase(baseURL) {
  const url = String(baseURL || "")
  return OLD_HOST.test(url) || url === WEBSITE + "/v1" ? RELAY + "/v1" : url
}

/** The relay's own answers are JSON errors with a code; anything else came from its host. */
function ownAnswer(body) {
  try { return typeof JSON.parse(body).error.code === "string" } catch { return false }
}

/** The website address for a request the relay's host could not deliver, or null. */
function fallbackFor(url, body) {
  if (!String(url).startsWith(RELAY + "/") || (body !== undefined && ownAnswer(body))) return null
  return WEBSITE + String(url).slice(RELAY.length)
}

const RESTING = "The server for the free models is resting right now. Try again in a few minutes, or choose another provider in the model list."

module.exports = { WEBSITE, RELAY, currentBase, fallbackFor, RESTING }
