"use strict"
// Tether: BDCoder <-> editor bridge. See ide/PROTOCOL.md.
const { TetherServer, listLocks, lockDir, PROTOCOL } = require("./server")
const { Peer, connectClient } = require("./peer")
const { expandMentions, hasMention } = require("./context")

// Tools whose permission prompt can be answered in the editor's diff view.
const DIFF_TOOLS = new Set(["edit", "write"])

/** A short label for status lines: "VS Code connected" / "2 editors connected". */
function statusLabel(status) {
  const eds = status && Array.isArray(status.editors) ? status.editors : []
  if (!eds.length) return ""
  if (eds.length > 1) return `${eds.length} editors connected`
  const kind = String(eds[0].kind || "")
  return `${kind === "vscode" ? "VS Code" : eds[0].name || "Editor"} connected`
}

module.exports = { TetherServer, Peer, connectClient, listLocks, lockDir, PROTOCOL, expandMentions, hasMention, DIFF_TOOLS, statusLabel }
