"use strict"
// Before the shared parts load: their words in the phone's language, and the page previews run in.
window.longTextWords = (s) => (window.phoneLang && window.phoneLang() === "bn" && window.WORDS_BN[s]) || s
window.visualFrameUrl = "preview.html"
