#!/usr/bin/env node
"use strict"
// Old name of the BDCoder CLI (`vibe`), kept so existing scripts, shortcuts and
// older VS Code extensions keep working. Same program as cli/bdcoder.js.
const cli = require("./bdcoder")
if (require.main === module) cli.run()
module.exports = cli
