"use strict"
/**
 * Built-in tools. Each tool:
 *   { name, description, parameters (JSON schema),
 *     perm(args, ctx) -> { tool, subject }   what to ask permission for (tool name used in rules)
 *     paths(args, ctx) -> [abs paths]        used for the external_directory guard
 *     run(args, ctx) -> string }             ctx: { cwd, signal, session, emit }
 *
 * Each tool family lives in its own file; this file only collects them into
 * ALL (the order models see) and exports the shared helpers.
 *   files.js     read, write, edit, multiedit, apply_patch, list, grep, glob, diagnostics
 *   shell.js     bash, shellList, shellOutput, shellInput
 *   todo.js      todowrite
 *   question.js  question
 *   web.js       webfetch
 *   playbooks.js playbook, skill
 *   memory.js    memory
 *   subagent.js  subagentResult, subagentStatus, subagentStop
 *   session.js   new_session
 *   plan.js      plan_enter, plan_exit (Blueprint, hard plan mode)
 *   lsp.js       lsp (Compass code intelligence over the Language Server Protocol)
 *   diagnose.js  diagnose_guide, usage_watch
 *   toolindex.js tool_search (Index: deferred tool loading)
 * To add a tool family: create its file, require it here and add its tools to ALL.
 */
const { clip } = require("./common")
const { read, write, edit, multiedit, apply_patch, list, grep, glob, diagnostics } = require("./files")
const { bash, shellList, shellOutput, shellInput, shellStop, inlineScript, redirectTargets, redirectNote, fileTail, shellHint, scratchDeleteConflict } = require("./shell")
const { todowrite } = require("./todo")
const { question } = require("./question")
const { webfetch, isPrivateAddr } = require("./web")
const { playbook, skill } = require("./playbooks")
const { memory } = require("./memory")
const { subagentResult, subagentStatus, subagentStop } = require("./subagent")
const { newSession } = require("./session")
const { planEnter, planExit } = require("./plan")
const { websearch } = require("./websearch")
const { notebook_read, notebook_edit, notebook_run } = require("./notebook")
const { lsp } = require("./lsp")
const { tool_search } = require("./toolindex")
const { stop_program } = require("./process")
const { http_request, run_tests } = require("./devtools")
const { design_guide, design_check } = require("./design")
const { show_visual } = require("./visual")
const { diagnose_guide, usage_watch } = require("./diagnose")

const ALL = [read, write, edit, multiedit, apply_patch, list, bash, shellList, shellOutput, shellInput, shellStop, diagnostics, grep, glob, todowrite, question, webfetch, websearch, playbook, skill, memory, subagentResult, subagentStatus, subagentStop, newSession, planEnter, planExit, notebook_read, notebook_edit, notebook_run, lsp, tool_search, stop_program, run_tests, http_request, design_guide, design_check, show_visual, diagnose_guide, usage_watch]

// Browser tools (optional - require electron backend)
try {
  const { createBrowserTools } = require("./browser")
  const bt = createBrowserTools()
  Object.values(bt).forEach(t => ALL.push(t))
} catch (e) {
  // Browser tools not available in this context
}

const byName = (n) => ALL.find((t) => t.name === n)
const specs = (tools = ALL) => tools.filter((t) => t.modelVisible !== false).map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))

module.exports = { ALL, byName, specs, clip, isPrivateAddr, _internal: { inlineScript, redirectTargets, redirectNote, fileTail, shellHint, scratchDeleteConflict } }
