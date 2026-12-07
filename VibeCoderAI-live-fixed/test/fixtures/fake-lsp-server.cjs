"use strict"
// A tiny fake language server for test/lsp-test.cjs. Speaks JSON-RPC over
// stdio with Content-Length framing and answers from the opened text:
//   definition  -> first line containing "function <word>" or "const <word>"
//   references  -> every whole-word occurrence
//   hover       -> "word: fake type"
//   documentSymbol -> one function symbol per "function name"
//   workspace/symbol -> matches among opened documents
//   diagnostics -> a warning on every line containing "TODO" (pushed on open/change)
// FAKE_LSP_MODE=slow never answers hover (timeout test); =pull offers pull diagnostics.
const mode = process.env.FAKE_LSP_MODE || ""
const docs = new Map()
let buf = Buffer.alloc(0)

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8")
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`)
  process.stdout.write(body)
}

function wordAt(text, pos) {
  const line = text.split(/\r?\n/)[pos.line] || ""
  let s = pos.character, e = pos.character
  while (s > 0 && /\w/.test(line[s - 1])) s--
  while (e < line.length && /\w/.test(line[e])) e++
  return line.slice(s, e)
}

function occurrences(uri, text, word) {
  const out = []
  text.split(/\r?\n/).forEach((l, i) => {
    const re = new RegExp(`\\b${word}\\b`, "g")
    let m
    while ((m = re.exec(l))) out.push({ uri, range: { start: { line: i, character: m.index }, end: { line: i, character: m.index + word.length } } })
  })
  return out
}

function diags(text) {
  const out = []
  text.split(/\r?\n/).forEach((l, i) => {
    const c = l.indexOf("TODO")
    if (c >= 0) out.push({ range: { start: { line: i, character: c }, end: { line: i, character: c + 4 } }, severity: 2, source: "fake", code: "T1", message: "TODO left in code" })
  })
  return out
}

function handle(m) {
  const p = m.params || {}
  switch (m.method) {
    case "initialize":
      return send({ jsonrpc: "2.0", id: m.id, result: { capabilities: { definitionProvider: true, referencesProvider: true, hoverProvider: true, documentSymbolProvider: true, workspaceSymbolProvider: true, ...(mode === "pull" ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } : {}) } } })
    case "initialized": {
      // ask the client something, like real servers do
      send({ jsonrpc: "2.0", id: 9001, method: "workspace/configuration", params: { items: [{ section: "fake" }] } })
      return
    }
    case "textDocument/didOpen":
      docs.set(p.textDocument.uri, p.textDocument.text)
      if (mode !== "pull") send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: p.textDocument.uri, diagnostics: diags(p.textDocument.text) } })
      return
    case "textDocument/didChange":
      docs.set(p.textDocument.uri, p.contentChanges[0].text)
      if (mode !== "pull") send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: p.textDocument.uri, diagnostics: diags(p.contentChanges[0].text) } })
      return
    case "textDocument/diagnostic":
      return send({ jsonrpc: "2.0", id: m.id, result: { kind: "full", items: diags(docs.get(p.textDocument.uri) || "") } })
    case "textDocument/definition": {
      const text = docs.get(p.textDocument.uri) || ""
      const w = wordAt(text, p.position)
      const hit = text.split(/\r?\n/).findIndex((l) => new RegExp(`(function|const|class)\\s+${w}\\b`).test(l))
      if (hit < 0) return send({ jsonrpc: "2.0", id: m.id, result: null })
      const ch = text.split(/\r?\n/)[hit].indexOf(w)
      // LocationLink form, like typescript-language-server with linkSupport
      return send({ jsonrpc: "2.0", id: m.id, result: [{ targetUri: p.textDocument.uri, targetRange: { start: { line: hit, character: 0 }, end: { line: hit, character: 1 } }, targetSelectionRange: { start: { line: hit, character: ch }, end: { line: hit, character: ch + w.length } } }] })
    }
    case "textDocument/references": {
      const text = docs.get(p.textDocument.uri) || ""
      return send({ jsonrpc: "2.0", id: m.id, result: occurrences(p.textDocument.uri, text, wordAt(text, p.position)) })
    }
    case "textDocument/hover": {
      if (mode === "slow") return // never answers
      const w = wordAt(docs.get(p.textDocument.uri) || "", p.position)
      return send({ jsonrpc: "2.0", id: m.id, result: w ? { contents: { kind: "markdown", value: "```ts\n" + w + ": fake type\n```" } } : null })
    }
    case "textDocument/documentSymbol": {
      const text = docs.get(p.textDocument.uri) || ""
      const out = []
      text.split(/\r?\n/).forEach((l, i) => {
        const mm = /function\s+(\w+)/.exec(l)
        if (mm) out.push({ name: mm[1], kind: 12, range: { start: { line: i, character: 0 }, end: { line: i, character: l.length } }, selectionRange: { start: { line: i, character: mm.index }, end: { line: i, character: mm.index } }, children: [] })
      })
      return send({ jsonrpc: "2.0", id: m.id, result: out })
    }
    case "workspace/symbol": {
      const out = []
      for (const [uri, text] of docs) text.split(/\r?\n/).forEach((l, i) => {
        const mm = /function\s+(\w+)/.exec(l)
        if (mm && mm[1].includes(p.query)) out.push({ name: mm[1], kind: 12, location: { uri, range: { start: { line: i, character: 0 }, end: { line: i, character: 1 } } } })
      })
      return send({ jsonrpc: "2.0", id: m.id, result: out })
    }
    case "shutdown":
      return send({ jsonrpc: "2.0", id: m.id, result: null })
    case "exit":
      process.exit(0)
    default:
      if (m.id != null && m.method) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } })
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    const end = buf.indexOf("\r\n\r\n")
    if (end < 0) return
    const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.slice(0, end).toString())[1])
    if (buf.length < end + 4 + len) return
    const msg = JSON.parse(buf.slice(end + 4, end + 4 + len).toString("utf8"))
    buf = buf.slice(end + 4 + len)
    handle(msg)
  }
})
process.stdin.on("end", () => process.exit(0))
