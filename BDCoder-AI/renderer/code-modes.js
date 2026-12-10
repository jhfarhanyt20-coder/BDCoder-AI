"use strict"
// Extra highlighting for file types CodeMirror has no mode for: Windows batch
// files (.bat / .cmd) and ini-style settings files (.ini / .cfg / .conf /
// .properties / .env). Built on the simple-mode addon already loaded.
;(function () {
  const CM = window.CodeMirror
  if (!CM || typeof CM.defineSimpleMode !== "function") return

  const BATCH_WORDS = "if|else|not|exist|defined|errorlevel|for|in|do|goto|call|exit|set|setlocal|endlocal|shift|equ|neq|lss|leq|gtr|geq|nul"
  const BATCH_COMMANDS = "echo|cd|chdir|pushd|popd|start|pause|title|cls|copy|xcopy|robocopy|move|del|erase|rd|rmdir|md|mkdir|ren|rename|type|find|findstr|where|timeout|choice|chcp|color|mode|attrib|tasklist|taskkill|ping|powershell|cmd|reg|sc|net|assoc|ftype|path|prompt|ver|vol|dir"
  CM.defineSimpleMode("batch", {
    start: [
      // comments: REM ... and :: ...
      { regex: /^\s*@?rem(?:\s.*|$)/i, token: "comment" },
      { regex: /^\s*::.*/, token: "comment" },
      // labels  :name
      { regex: /^\s*:[A-Za-z_][\w.-]*/, token: "def" },
      { regex: /"(?:[^"\n])*"?/, token: "string" },
      // %VAR%, %~dp0, %1, !VAR!, %%i
      { regex: /%%~?[A-Za-z]|%~[A-Za-z]*\d|%\d|%[^%\s"]+%|![^!\s"]+!/, token: "variable-2" },
      { regex: /@/, token: "meta" },
      { regex: new RegExp(`\\b(?:${BATCH_WORDS})\\b`, "i"), token: "keyword" },
      { regex: new RegExp(`\\b(?:${BATCH_COMMANDS})\\b`, "i"), token: "builtin" },
      { regex: /\/[A-Za-z?]\b/, token: "attribute" },
      { regex: /\b\d+\b/, token: "number" },
      { regex: /[<>|&()=]+/, token: "operator" },
    ],
    meta: { lineComment: "REM " },
  })

  CM.defineSimpleMode("ini", {
    start: [
      { regex: /^\s*[;#].*/, token: "comment" },
      { regex: /^\s*\[[^\]\n]*\]/, token: "header" },
      { regex: /^\s*[^=:\s;#][^=:\n]*?(?=\s*[=:])/, token: "property" },
      { regex: /[=:]/, token: "operator", next: "value" },
    ],
    value: [
      { regex: /"(?:[^"\\\n]|\\.)*"?|'[^'\n]*'?/, token: "string" },
      { regex: /\b(?:true|false|yes|no|on|off|null)\b/i, token: "atom" },
      { regex: /-?\d+(?:\.\d+)?\b/, token: "number" },
      { regex: /\$\{[^}\n]*\}|%[^%\s]+%/, token: "variable-2" },
      { regex: /$/, token: null, next: "start" },
      { regex: /[^"'\s]+|\s+/, token: "string-2" },
    ],
    meta: { lineComment: ";" },
  })
})()
