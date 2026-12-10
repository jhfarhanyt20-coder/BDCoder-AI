"use strict"
/**
 * Environment variables of BDCoder. The names are BDCODER_<NAME>; the names
 * used before the rename (VIBE_<NAME>, VIBECODER_<NAME>) are still accepted so
 * existing scripts, CI files and shortcuts keep working. The new name wins
 * when both are set. An empty value counts as not set.
 */
const PREFIXES = Object.freeze(["BDCODER_", "VIBE_", "VIBECODER_"])

/** Value of BDCODER_<name> (or an old alias), read at call time. */
function envGet(name, env = process.env) {
  const src = env || {}
  for (const prefix of PREFIXES) {
    const value = src[prefix + name]
    if (value !== undefined && value !== null && value !== "") return String(value)
  }
  return undefined
}

/** The variable name that is set (new name first), for messages and profile apiKeyEnv. */
function envName(name, env = process.env) {
  const src = env || {}
  for (const prefix of PREFIXES) {
    const value = src[prefix + name]
    if (value !== undefined && value !== null && value !== "") return prefix + name
  }
  return PREFIXES[0] + name
}

module.exports = { envGet, envName, PREFIXES }
