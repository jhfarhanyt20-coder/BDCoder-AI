"use strict"
// Load first in a test that runs engine code without its own data folder: the
// test then never writes into (or copies) the developer's real ~/.bdcoder / ~/.vibe.
const fs = require("fs")
const os = require("os")
const path = require("path")
if (!process.env.BDCODER_HOME && !process.env.VIBE_HOME) process.env.BDCODER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-test-home-"))
