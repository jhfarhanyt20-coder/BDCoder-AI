"use strict"
/**
 * A short chat name from the first message (3-6 words, the user's language),
 * instead of the first 60 characters: greetings and filler ("Bro,", "hi",
 * "ভাই", "একটা প্রশ্ন ছিল") are left out. No model call, so it is free and instant.
 */
const GREETING = /^(?:hi+|hello|hey|yo|bro|bhai|vai|vaiya|dear|please|pls|ok(?:ay)?|assalamu? ?alaikum|salam|ভাই|ব্রো|ভাইয়া|হাই|হ্যালো|আসসালামু আলাইকুম|সালাম|আচ্ছা|শোনো|শুনো)(?=[\s,!.।:-]|$)[\s,!.।:-]*/i
const FILLER = /^(?:i have a question|a question|quick question|i need help|need help|can you help( me)?|আমার একটা প্রশ্ন|আমাদের একটা প্রশ্ন|একটা প্রশ্ন|একটা কথা|একটা জিনিস|একটু সাহায্য|help)(?=[\s,!.।:-]|$)|প্রশ্ন ছিল$|জানতে চাই$/i
const MAX_WORDS = 6
const MAX_CHARS = 48

function chatTitle(text, fallback = "New session") {
  let s = String(text || "").replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim()
  if (!s) return fallback
  for (let i = 0; i < 4; i++) { const t = s.replace(GREETING, "").trim(); if (t === s) break; s = t }
  // the first real sentence (skip one that is only filler)
  const sentences = s.split(/(?<=[.?!।])\s+/).map((x) => x.replace(/[.?!।]+$/, "").trim()).filter(Boolean)
  let pick = sentences.find((x) => x.split(" ").length >= 2 && !FILLER.test(x)) || sentences[0] || s
  pick = pick.replace(GREETING, "").replace(/^[,;:\-\s]+/, "").trim()
  let words = pick.split(" ").filter(Boolean)
  let out = words.slice(0, MAX_WORDS).join(" ")
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS).replace(/\s+\S*$/, "")
  out = out.replace(/[,;:\-–—]+$/, "").trim()
  // no dangling little words at the end ("… slider to the")
  for (let i = 0; i < 3; i++) out = out.replace(/\s+(?:to|the|a|an|of|for|and|or|with|on|at|by|from|is|are|e|ki|ke|কি|যে|আর|ও|এর)$/i, "")
  if (!out) return String(text || "").replace(/\s+/g, " ").trim().slice(0, 60) || fallback
  return out
}

module.exports = { chatTitle }
