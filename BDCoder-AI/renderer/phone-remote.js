"use strict"
/**
 * Settings → Phone: turn the phone remote on, show the pairing code, and the
 * list of phones that may connect (core/remote does the work).
 */
;(function () {
  const $ = (id) => document.getElementById(id)
  const api = async (name, arg) => {
    if (!window.vibe || typeof window.vibe[name] !== "function") throw new Error("The phone remote needs the BDCoder app.")
    const r = await window.vibe[name](arg)
    if (r && r.ok === false) throw new Error(r.error || "Failed")
    return r && "data" in r ? r.data : r
  }
  let status = { on: false, devices: [], addresses: [] }
  let pairing = null
  let known = 0
  let clock = null

  const fail = (e) => { $("pr-error").textContent = e ? String(e.message || e) : ""; $("pr-error").hidden = !e }
  const seen = (d) => (d.online ? "Connected now" : `Last used ${new Date(d.lastSeen || d.addedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`)

  function paint() {
    const t = $("pr-toggle")
    t.classList.toggle("on", status.on)
    t.setAttribute("aria-checked", String(status.on))
    $("pr-state").textContent = status.on
      ? "On. Phones you added can connect while BDCoder is open. This computer stays awake; the screen may turn off."
      : "Off. No phone can connect."
    $("pr-pair").hidden = !status.on
    const left = pairing ? Math.ceil((pairing.until - Date.now()) / 1000) : 0
    if (left <= 0) pairing = null
    $("pr-code").hidden = !pairing
    $("pr-code-btn").textContent = pairing ? "New code" : "Show code"
    if (pairing) {
      const src = "data:image/svg+xml;base64," + btoa(pairing.svg)
      if ($("pr-qr").src !== src) $("pr-qr").src = src
      $("pr-code-value").textContent = pairing.code
      $("pr-address").textContent = status.addresses.length ? `${status.addresses[0]}:${status.port}` : "no network found"
      $("pr-left").textContent = `Works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} more.`
    }
    $("pr-devices-card").hidden = !status.devices.length
    $("pr-devices").replaceChildren(...status.devices.map((d) => {
      const row = document.createElement("div")
      row.className = "s-row"
      row.innerHTML = '<div class="s-col"><div class="s-name"></div><div class="s-desc"></div></div><button class="save-btn ghost" type="button">Remove</button>'
      row.querySelector(".s-name").textContent = d.name
      row.querySelector(".s-desc").textContent = seen(d)
      row.querySelector("button").addEventListener("click", () => { api("phoneRemoteForget", { id: d.id }).then(take).catch(fail) })
      return row
    }))
    clearInterval(clock)
    if (pairing) clock = setInterval(paint, 1000)
  }
  function take(next) {
    if (!next) return
    status = { ...next, devices: next.devices || [], addresses: next.addresses || [] }
    if (status.devices.length > known || !status.on) pairing = null // the phone came in: the code is used
    known = status.devices.length
    if (next.pairing) pairing = next.pairing
    paint()
  }
  async function load() { try { take(await api("phoneRemoteStatus")); fail() } catch (e) { fail(e) } }
  async function code() { try { pairing = await api("phoneRemoteCode"); fail(); paint() } catch (e) { fail(e) } }
  async function flip() {
    const t = $("pr-toggle")
    if (t.classList.contains("busy")) return
    t.classList.add("busy")
    try {
      take(await api("phoneRemoteSet", { on: !status.on }))
      fail()
      if (status.on && !status.devices.length) await code()
    } catch (e) { fail(e) }
    t.classList.remove("busy")
  }

  function start() {
    if (!$("pr-toggle")) return
    $("pr-toggle").addEventListener("click", flip)
    $("pr-toggle").addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); flip() } })
    $("pr-code-btn").addEventListener("click", code)
    document.querySelector('.settings-nav .nav-item[data-page="phone"]')?.addEventListener("click", load)
    window.vibe?.onEvent?.((ev) => { if (ev && ev.type === "remote.status") take((ev.data && ev.data.status) || ev.status) })
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start)
  else start()
})()
