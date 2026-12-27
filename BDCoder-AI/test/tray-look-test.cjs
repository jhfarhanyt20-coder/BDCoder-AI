"use strict"
// The tray icon: colour while the window is open, grey when hidden and idle, a dot while it works hidden.
const assert = require("node:assert/strict")
const { grey, dotted, lookFor, follow } = require("../electron/tray-look.cjs")

assert.equal(lookFor({ visible: true, working: true }), "open")
assert.equal(lookFor({ visible: false, working: false }), "idle")
assert.equal(lookFor({ visible: false, working: true }), "working")

const W = 16
const orange = Buffer.alloc(W * W * 4)
for (let i = 0; i < orange.length; i += 4) orange.set([47, 137, 240, 255], i)
const g = grey(orange)
assert.ok(g[0] === g[1] && g[1] === g[2], "no colour left")
assert.ok(g[3] < 200 && g[0] <= g[3], "dimmed, and valid premultiplied pixels")
assert.deepEqual([...grey(Buffer.alloc(4))], [0, 0, 0, 0], "empty stays empty")
const blue = Buffer.alloc(W * W * 4)
for (let i = 0; i < blue.length; i += 4) blue.set([255, 0, 0, 255], i)
const d = dotted(blue, W, W)
const at = (x, y) => [...d.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]
assert.deepEqual(at(12, 12), [47, 137, 240, 255], "the dot is orange")
assert.deepEqual(at(2, 2), [255, 0, 0, 255], "the rest of the icon is as it was")

let visible = true, working = false
const seen = []
const img = { getSize: () => ({ width: W, height: W }), toBitmap: () => orange }
const nativeImage = { createFromBitmap: (b) => ({ made: b.equals(grey(orange)) ? "idle" : "working" }) }
const tray = { setImage: (i) => seen.push(i.made || "open"), setToolTip: () => {} }
const check = follow(tray, img, { nativeImage, visible: () => visible, working: () => working })
check(); visible = false; check(); check(); working = true; check(); working = false; check(); visible = true; check()
assert.deepEqual(seen, ["idle", "working", "idle", "open"], "changes only when something changed")
follow(tray, { getSize: () => { throw new Error("no") } }, { nativeImage, visible: () => false, working: () => false })()
assert.equal(seen.length, 4, "without pixels the icon stays as it is")
console.log("PASS tray icon: colour, grey when idle, dot while it works")
