"use strict"
/**
 * The tray icon's three looks:
 *   open   - the window is on screen: in colour, as always
 *   idle   - hidden and nothing runs: light grey, so it does not call for attention
 *   working- hidden while the agent works: in colour with a small orange dot
 * The pictures are made from the app's own icon, no extra files.
 */
const DOT = [240, 137, 47]

/** pixels: 4 bytes each, blue green red alpha, colours already multiplied by alpha (nativeImage.toBitmap). */
function grey(pixels) {
  const out = Buffer.from(pixels)
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3] * 0.62
    // brighter than a plain grey: the icon's dark plate would vanish on a dark taskbar
    const light = Math.min(255, (0.114 * out[i] + 0.587 * out[i + 1] + 0.299 * out[i + 2]) * 1.35) * 0.62
    out[i] = out[i + 1] = out[i + 2] = Math.min(Math.round(light), Math.round(a))
    out[i + 3] = Math.round(a)
  }
  return out
}

/** A dot at the bottom right, with a clear ring around it so it stands off the icon. */
function dotted(pixels, width, height) {
  const out = Buffer.from(pixels)
  const r = width * 0.15
  const cx = width - r, cy = height - r
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
    const i = (y * width + x) * 4
    const clear = Math.max(0, Math.min(1, r + width * 0.08 - d + 0.5)) // the ring: the icon is cut away here
    const on = Math.max(0, Math.min(1, r - d + 0.5))
    for (let c = 0; c < 4; c++) out[i + c] = Math.round(out[i + c] * (1 - clear) + (c === 3 ? 255 : DOT[2 - c]) * on)
  }
  return out
}

const lookFor = ({ visible, working }) => (visible ? "open" : working ? "working" : "idle")

/** Keeps a tray icon in the right look. visible() and working() are asked again every second. */
function follow(tray, img, { nativeImage, visible, working, every = 1000 }) {
  const pictures = { open: img }
  try {
    const { width, height } = img.getSize()
    const pixels = img.toBitmap()
    if (pixels.length === width * height * 4) {
      pictures.idle = nativeImage.createFromBitmap(grey(pixels), { width, height })
      pictures.working = nativeImage.createFromBitmap(dotted(pixels, width, height), { width, height })
    }
  } catch {}
  if (!pictures.working) return () => {} // no pixels to work with: the icon stays as it is
  let now = "open"
  const check = () => {
    try {
      if (tray.isDestroyed && tray.isDestroyed()) return clearInterval(timer)
      const seen = !!visible()
      const next = lookFor({ visible: seen, working: !seen && !!working() })
      if (next === now) return
      now = next
      tray.setImage(pictures[next])
      tray.setToolTip(next === "working" ? "BDCoder AI is working" : "BDCoder AI")
    } catch {}
  }
  const timer = setInterval(check, every)
  if (timer.unref) timer.unref()
  check()
  return check
}

module.exports = { grey, dotted, lookFor, follow }
