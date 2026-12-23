"use strict"
// Taskbar / Start menu icon: one fixed identity, and our shortcuts always carry the icon.
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const id = require("../electron/shortcut-identity.cjs")
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bdc-lnk-"))
const appData = path.join(root, "a"), desktop = path.join(root, "d")
const pins = path.join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")
fs.mkdirSync(pins, { recursive: true }); fs.mkdirSync(desktop)
const links = new Map()
const put = (file, link) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ""); links.set(file, link) }
const shell = { readShortcutLink: (f) => ({ ...links.get(f) }), writeShortcutLink: (f, op, o) => { if (op === "create") put(f, o); else links.set(f, { ...links.get(f), ...o }); return true } }
const exe = "C:\\Apps\\BDCoder AI.exe"
const icon = id.stableIcon(path.join(__dirname, "..", "build", "icon.ico"), path.join(root, "ud"))
assert.ok(icon.startsWith(path.join(root, "ud", "icon")) && fs.existsSync(icon), "the icon lives outside the install folder")
const start = id.shortcutPlaces({ appData, desktop }).start
put(start, { target: exe, appUserModelId: "electron.app.BDCoder AI", toastActivatorClsid: "{RANDOM}", icon: "" })
put(path.join(pins, "BDCoder AI.lnk"), { target: exe })
put(path.join(pins, "BDCoder CLI.lnk"), { target: exe, args: "--cli" })
put(path.join(pins, "Other.lnk"), { target: "C:\\other.exe" })
const run = () => id.repairShortcuts({ shell, exe, icon, places: id.shortcutPlaces({ appData, desktop }) })
assert.equal(run().length, 2)
const fixed = links.get(start)
assert.deepEqual([fixed.appUserModelId, fixed.toastActivatorClsid, fixed.icon], [id.APP_ID, id.TOAST_CLSID, icon])
assert.deepEqual([links.get(path.join(pins, "BDCoder CLI.lnk")), links.get(path.join(pins, "Other.lnk"))], [{ target: exe, args: "--cli" }, { target: "C:\\other.exe" }], "the CLI's and other apps' shortcuts are left alone")
assert.equal(run().length, 0, "nothing is rewritten when all is right")
fs.rmSync(start); assert.deepEqual(run(), [start], "a missing Start menu shortcut is made with the icon (Electron would make one without)")
const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n")
assert.ok(main.indexOf("identity.applyIdentity(app)") > 0 && main.indexOf("identity.applyIdentity(app)") < main.indexOf("function createWindow"), "set before any window")
assert.match(main, /app\.isPackaged === true && !envGet\("USER_DATA"\)/, "a test copy never touches the user's shortcuts")
fs.rmSync(root, { recursive: true, force: true })
console.log("PASS shortcut identity: fixed id, icon always set, only our own shortcuts, no needless writes")
