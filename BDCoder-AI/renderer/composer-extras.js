/*
 * Composer extras: vim keys, custom shortcuts, voice input and answer styles.
 * Everything here is off or unchanged by default:
 *  - vim keys only when turned on (Settings → Keyboard Shortcuts, or /vim);
 *  - shortcuts from ~/.bdcoder/keybindings.json only where they differ from the
 *    defaults, so the built-in handlers keep doing what they did;
 *  - the mic asks for the microphone only when pressed, and the text lands in
 *    the box for review, never sent by itself;
 *  - the answer style is "Default" until a chat picks another one.
 * Shared logic lives in core/composer/vim.js (VibeVim) and keys.js (VibeKeys).
 */
;(() => {
  const $ = (id) => document.getElementById(id)
  const input = $("input")
  const V = window.VibeVim, K = window.VibeKeys
  if (!input || !V || !K) return

  const call = async (name, arg) => {
    if (!window.vibe || typeof window.vibe[name] !== "function") throw new Error("This build has no " + name + ".")
    const r = await window.vibe[name](arg)
    if (r && r.ok === false) throw new Error(r.error || "Failed")
    return r && Object.prototype.hasOwnProperty.call(r, "data") ? r.data : r
  }
  const err = (title, e, key) => { if (typeof showError === "function") showError(title, String(e && e.message || e), { key }) }
  const okay = (key) => { if (typeof hideError === "function") hideError(key) }
  const sessionID = () => (typeof state !== "undefined" && state ? state.activeSessionID : null)

  let prefs = { vim: false, voice: { language: "auto" }, keybindings: null }
  let bindings = K.resolve({}, "app").bindings

  /* ---------------- text helpers ---------------- */
  function changed() { input.dispatchEvent(new Event("input", { bubbles: true })) }
  function insertText(text) {
    input.focus()
    const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? a
    input.setRangeText(text, a, b, "end")
    changed()
  }

  /* ---------------- actions ---------------- */
  const ACT = {
    send: () => { if (typeof send === "function") send() },
    newLine: () => insertText("\n"),
    newTask: () => $("btn-new-task")?.click(),
    stop: () => { if (typeof state !== "undefined" && state.running) $("btn-send")?.click() },
    openSettings: () => { if (typeof openSettings === "function") openSettings() },
    toggleSidebar: () => { if (typeof applySidebarHidden === "function") applySidebarHidden(!sidebarIsHidden(), true) },
    permissionMenu: () => $("btn-access")?.click(),
    planMode: () => { if (typeof togglePlanMode === "function") togglePlanMode() },
    commandPalette: () => { input.focus(); if (!input.value) { input.value = "/"; changed() } },
    voice: () => toggleVoice(),
  }
  const DEFAULT = Object.fromEntries(K.ACTIONS.map((a) => [a.id, K.format(a.app || "")]))
  const isCustom = (id) => K.format(bindings[id] || "") !== DEFAULT[id]

  /* ---------------- vim ---------------- */
  let vim = null
  const badge = $("vim-badge")
  function paintVim() {
    if (!badge) return
    badge.hidden = !prefs.vim
    const mode = vim ? vim.mode : "insert"
    badge.textContent = V.BADGE[mode] || "INSERT"
    badge.dataset.mode = mode
    input.classList.toggle("vim-normal", !!prefs.vim && mode !== "insert")
  }
  function applyVim(out) {
    if (out.text !== input.value) input.value = out.text
    if (out.mode === "visual" && out.selection) input.setSelectionRange(out.selection[0], out.selection[1])
    else if (out.mode === "normal" && out.text.length && out.text[out.cursor] !== "\n" && out.cursor < out.text.length) input.setSelectionRange(out.cursor, V._internal.nextG(out.text, out.cursor))
    else input.setSelectionRange(out.cursor, out.cursor)
    changed()
    paintVim()
  }
  function setVim(on, save = true) {
    prefs.vim = !!on
    vim = prefs.vim ? V.create() : null
    const t = $("toggle-vim")
    if (t) { t.classList.toggle("on", prefs.vim); t.setAttribute("aria-checked", prefs.vim ? "true" : "false") }
    paintVim()
    if (save) call("composerSet", { vim: prefs.vim }).catch((e) => err("Vim keys", e, "vim"))
  }

  /* ---------------- local slash commands: /vim and /style ---------------- */
  function localCommand() {
    const text = input.value.trim()
    let m = /^\/vim(?:\s+(on|off))?$/i.exec(text)
    if (m) {
      setVim(m[1] ? m[1].toLowerCase() === "on" : !prefs.vim)
      input.value = ""; changed()
      if (typeof showToast === "function") showToast(prefs.vim ? "Vim keys on (Esc for normal mode)" : "Vim keys off")
      return true
    }
    m = /^\/style(?:\s+(\S+))?$/i.exec(text)
    if (m) {
      input.value = ""; changed()
      if (m[1]) void setStyle(m[1].toLowerCase())
      else $("btn-style")?.click()
      return true
    }
    return false
  }

  /* ---------------- one key listener, before the built-in ones ---------------- */
  let capturing = null // Settings: waiting for a new chord
  document.addEventListener("keydown", (e) => {
    if (e.isComposing) return
    if (capturing) { capturing(e); return }
    const inBox = e.target === input
    // vim keys
    if (inBox && prefs.vim && vim) {
      const out = V.handle(vim, { key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey }, { text: input.value, cursor: input.selectionStart ?? 0 })
      if (out.handled) {
        e.preventDefault(); e.stopImmediatePropagation()
        if (out.send) {
          if (!localCommand()) ACT.send()
          vim.mode = "insert"; paintVim()
          return
        }
        applyVim(out)
        return
      }
    }
    const chord = K.fromEvent(e)
    if (!chord) return
    const id = K.actionFor(bindings, chord)
    // /vim and /style typed in the box are handled here, never sent
    if (inBox && (id === "send" || !id && !isCustom("send") && e.key === "Enter" && !e.shiftKey) && /^\/(vim|style)\b/i.test(input.value.trim())) {
      if (localCommand()) { e.preventDefault(); e.stopImmediatePropagation(); return }
    }
    if (id && isCustom(id)) {
      if ((id === "send" || id === "newLine") && !inBox) return
      e.preventDefault(); e.stopImmediatePropagation()
      ACT[id]()
      return
    }
    // Enter was "send" and send moved elsewhere: Enter types a new line instead.
    if (inBox && isCustom("send") && K.same(K.parse(DEFAULT.send), chord)) { e.stopImmediatePropagation(); return }
  }, true)
  $("btn-send")?.addEventListener("click", (e) => {
    if (/^\/(vim|style)\b/i.test(input.value.trim()) && localCommand()) { e.preventDefault(); e.stopImmediatePropagation() }
  }, true)
  input.addEventListener("focus", paintVim)

  /* ---------------- voice ---------------- */
  const mic = $("btn-voice")
  let recordTimer = null
  function paintMic(mode) {
    if (!mic) return
    mic.dataset.state = mode
    mic.classList.toggle("recording", mode === "rec")
    mic.classList.toggle("busy", mode === "busy")
    mic.setAttribute("aria-pressed", mode === "rec" ? "true" : "false")
    mic.title = mode === "rec" ? "Listening… click to stop" : mode === "busy" ? "Turning speech into text…" : "Voice input: speak, then check the text before sending"
    mic.disabled = mode === "busy"
    paintVoiceBar(mode)
  }
  /* While listening (like Claude): a moving sound wave and a ■ Stop button sit
     next to Send; the words keep coming into the box. Stop leaves them there. */
  let voiceBar = null, waveTimer = null, waveCtx = null, waveAnalyser = null
  function ensureVoiceBar() {
    if (voiceBar) return voiceBar
    const send = $("btn-send")
    if (!send || !send.parentNode) return null
    voiceBar = document.createElement("span")
    voiceBar.className = "voice-bar"
    voiceBar.hidden = true
    const wave = document.createElement("span")
    wave.className = "vb-wave"
    wave.setAttribute("aria-hidden", "true")
    for (let i = 0; i < 9; i++) { const b = document.createElement("i"); b.className = "vb-dot"; wave.appendChild(b) }
    const stop = document.createElement("button")
    stop.type = "button"
    stop.className = "vb-stop"
    stop.title = "Stop listening (the words stay in the box)"
    stop.setAttribute("aria-label", "Stop listening")
    stop.innerHTML = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2" fill="currentColor"/></svg>'
    stop.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (voiceRun) voiceRun.stop() }
    voiceBar.append(wave, stop)
    send.parentNode.insertBefore(voiceBar, send)
    return voiceBar
  }
  function paintVoiceBar(mode) {
    const bar = ensureVoiceBar()
    if (!bar) return
    const on = mode === "rec" || mode === "busy"
    bar.hidden = !on
    bar.classList.toggle("finishing", mode === "busy")
    document.getElementById("composer")?.classList.toggle("voice-on", on)
    const stop = bar.querySelector(".vb-stop")
    if (stop) stop.disabled = mode === "busy"
    if (mode !== "rec") stopWave()
  }
  function startWave(stream) {
    stopWave()
    const dots = voiceBar ? [...voiceBar.querySelectorAll(".vb-dot")] : []
    if (!dots.length) return
    try {
      waveCtx = new (window.AudioContext || window.webkitAudioContext)()
      const src = waveCtx.createMediaStreamSource(stream)
      waveAnalyser = waveCtx.createAnalyser()
      waveAnalyser.fftSize = 256
      src.connect(waveAnalyser)
    } catch { waveAnalyser = null }
    const data = waveAnalyser ? new Uint8Array(waveAnalyser.fftSize) : null
    const level = []
    waveTimer = setInterval(() => {
      let v = 0
      if (waveAnalyser) {
        waveAnalyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) { const d = (data[i] - 128) / 128; sum += d * d }
        v = Math.min(1, Math.sqrt(sum / data.length) * 4)
      }
      level.push(v); if (level.length > dots.length) level.shift()
      // newest on the right, like a moving wave
      dots.forEach((d, i) => { const x = level[i - (dots.length - level.length)] || 0; d.style.height = Math.max(3, Math.round(3 + x * 15)) + "px" })
    }, 90)
  }
  function stopWave() {
    clearInterval(waveTimer); waveTimer = null
    if (waveCtx) { try { waveCtx.close() } catch {} waveCtx = null }
    waveAnalyser = null
    if (voiceBar) voiceBar.querySelectorAll(".vb-dot").forEach((d) => { d.style.height = "" })
  }
  /* Live text while speaking (default on): the audio so far is sent again
     every ~1.5 s and the box shows the words as they come (voice-live.js).
     Off = one request when the mic stops, as before. */
  const VOICE_LIVE_KEY = "vibecoder.voiceLive"
  const voiceLiveOn = () => { try { return localStorage.getItem(VOICE_LIVE_KEY) !== "0" } catch { return true } }
  let voiceRun = null
  async function toggleVoice() {
    if (voiceRun) { voiceRun.stop(); return }
    if (mic?.dataset.state === "busy") return
    let st
    try { st = await call("voiceStatus", { sessionID: sessionID() }) } catch (e) { return err("Voice input", e, "voice") }
    if (!st || !st.available) return err("Voice input", st ? st.message : "Speech-to-text is not available.", "voice")
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return err("Voice input", "This window cannot record audio.", "voice")
    let stream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) }
    catch (e) { return err("Microphone", "BDCoder could not use the microphone (" + (e && e.name || e) + "). Check that a microphone is connected and allowed in the system privacy settings.", "voice") }
    okay("voice")
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported?.(t)) || ""
    const VL = window.VoiceLive
    const live = !!VL && voiceLiveOn()
    input.focus()
    const region = VL ? VL.createRegion(input) : null
    const language = prefs.voice?.language || "auto"
    const transcribe = async (blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const r = await call("voiceTranscribe", { sessionID: sessionID(), bytes, mime: blob.type, language })
      return String(r && r.text || "").trim()
    }
    const pending = new Set()
    const plain = []                       // no region (voice-live.js missing): finals in order
    let seg = null, stopping = false, finished = false, heard = false, firstError = null, ticker = null
    // cancelled: the message was sent; nothing may write into the box any more
    let cancelled = false
    const waiters = []
    const release = () => { while (waiters.length) { try { waiters.shift()() } catch {} } }

    function startSegment() {
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
      const s = { rec, chunks: [], index: region ? region.begin() : plain.push("") - 1, startedAt: Date.now(), inflight: false, rotate: false }
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) s.chunks.push(ev.data) }
      rec.onstop = () => {
        if (s.rotate && !stopping) startSegment()      // the next part starts at once: no gap
        const blob = new Blob(s.chunks, { type: rec.mimeType || type || "audio/webm" })
        if (!blob.size) { maybeDone(); return }
        const p = transcribe(blob)
          .then((t) => {
            if (cancelled) return
            if (t) heard = true
            if (region) { if (region.final(s.index, t)) changed() }
            else plain[s.index] = t
          })
          .catch((e) => { firstError = firstError || e })
          .finally(() => { pending.delete(p); maybeDone() })
        pending.add(p)
      }
      rec.start(live ? 500 : undefined)
      seg = s
    }
    function tick() {
      const s = seg
      if (!s || stopping || !region) return
      if (Date.now() - s.startedAt >= VL.SEGMENT_MS && !s.inflight) { s.rotate = true; try { s.rec.stop() } catch {} return }
      if (s.inflight || !s.chunks.length) return
      s.inflight = true
      const blob = new Blob(s.chunks, { type: s.rec.mimeType || type || "audio/webm" })
      transcribe(blob)
        // a live guess that comes back after Stop must not replace the final words
        .then((t) => { if (cancelled || stopping) return; if (t) { heard = true; if (region.partial(s.index, t)) changed() } })
        .catch(() => {})                               // a live miss is fine: the final one counts
        .finally(() => { s.inflight = false })
    }
    function maybeDone() {
      if (cancelled) return
      if (!stopping || finished || pending.size || (seg && seg.rec.state !== "inactive")) return
      finished = true
      stream.getTracks().forEach((t) => t.stop())
      voiceRun = null
      paintMic("idle")
      if (!region) {
        const t = plain.filter(Boolean).join(" ")
        if (t) { const before = input.value.slice(0, input.selectionStart ?? input.value.length); insertText((before && !/\s$/.test(before) ? " " : "") + t) }
      } else {
        const rest = region.leftover()                 // you typed in the box meanwhile: add at the end
        if (rest) { input.setSelectionRange(input.value.length, input.value.length); insertText(rest) }
      }
      release()
      if (!heard) return err("Voice input", firstError || "No speech was heard. Try again a little closer to the microphone.", "voice")
      if (firstError) return err("Voice input", firstError, "voice")
      okay("voice")
    }
    voiceRun = {
      stop() {
        if (stopping) return
        stopping = true
        clearInterval(ticker)
        clearTimeout(recordTimer)
        paintMic("busy")
        try { if (seg && seg.rec.state !== "inactive") seg.rec.stop() } catch {}
        maybeDone()
      },
      /** Send pressed while the mic is on or still finishing: stop, wait for the
       *  last words (at most 8 s), then let nothing more into the box. */
      finish() {
        const self = voiceRun
        return new Promise((resolve) => {
          const timer = setTimeout(() => { if (self) self.cancel(); resolve() }, 8000)
          waiters.push(() => { clearTimeout(timer); resolve() })
          this.stop()
          if (finished) { clearTimeout(timer); resolve() }
        }).then(() => this.cancel())
      },
      cancel() {
        if (cancelled) return
        cancelled = true
        stopping = true
        clearInterval(ticker)
        clearTimeout(recordTimer)
        try { if (seg && seg.rec.state !== "inactive") seg.rec.stop() } catch {}
        stream.getTracks().forEach((t) => t.stop())
        if (voiceRun === this) voiceRun = null
        paintMic("idle")
        release()
      },
    }
    startSegment()
    paintMic("rec")
    startWave(stream)
    if (live) ticker = setInterval(tick, VL.LIVE_MS)
    recordTimer = setTimeout(() => voiceRun && voiceRun.stop(), 5 * 60 * 1000)
  }
  mic?.addEventListener("click", (e) => { e.preventDefault(); void toggleVoice() })
  // Sending while the mic is on or still turning speech into text: the last
  // words go in first, then the message is sent, and nothing more is added
  // to the box afterwards (it used to keep filling after Send).
  if (typeof window.send === "function" && !window.send.__voiceSafe) {
    const plainSend = window.send
    const voiceSafeSend = async function (...args) {
      if (voiceRun) { paintMic("busy"); try { await voiceRun.finish() } catch {} }
      return plainSend.apply(this, args)
    }
    voiceSafeSend.__voiceSafe = true
    window.send = voiceSafeSend
  }

  /* the mic's own settings: right-click it (or the small arrow) to give a
     speech-to-text API (base URL, key, model) right here, no Settings trip */
  const pop = $("voice-pop"), more = $("btn-voice-more")
  const vpErr = (text) => { const el = $("vp-err"); if (!el) return; el.textContent = text || ""; el.hidden = !text }
  let vpKeyShown = null // the saved key, once the eye fetched it
  function closeVoicePop() {
    if (!pop || pop.hidden) return
    pop.hidden = true
    more?.setAttribute("aria-expanded", "false")
    if ($("vp-key")) { $("vp-key").value = ""; $("vp-key").type = "password" }
    $("vp-key-toggle")?.classList.remove("revealed")
    vpKeyShown = null
  }
  $("vp-key-toggle")?.addEventListener("click", async (e) => {
    e.preventDefault(); e.stopPropagation()
    const input = $("vp-key"), eye = $("vp-key-toggle")
    if (!input) return
    if (input.type === "text") { input.type = "password"; eye.classList.remove("revealed"); if (vpKeyShown !== null && input.value === vpKeyShown) input.value = ""; return }
    if (!input.value) {
      try { const r = await call("voiceEndpointKey", {}); vpKeyShown = String(r && r.key || "") } catch { vpKeyShown = "" }
      if (vpKeyShown) input.value = vpKeyShown
      else if (/saved/.test(input.placeholder)) return vpErr("No saved key was found. Paste the key and Save.")
    }
    input.type = "text"; eye.classList.add("revealed"); input.focus()
  })
  async function openVoicePop() {
    if (!pop) return
    if (typeof closeAllMenus === "function") closeAllMenus()
    vpErr("")
    pop.hidden = false
    more?.setAttribute("aria-expanded", "true")
    let ep = null
    try { ep = await call("voiceEndpointGet", {}) } catch {}
    $("vp-base").value = ep && ep.baseURL || ""
    $("vp-model").value = ep && ep.model || ""
    $("vp-key").value = ""
    $("vp-key").type = "password"
    $("vp-key-toggle")?.classList.remove("revealed")
    vpKeyShown = null
    // like Model settings: the saved key shows masked; the eye reveals it
    $("vp-key").placeholder = ep && ep.hasKey ? `${ep.maskedKey || "••••••••"} (saved - click the eye to reveal)` : "paste the key"
    $("vp-status").textContent = ep && ep.active
      ? "In use for voice. The key stays encrypted on this computer."
      : "Not set: voice uses the chat's provider, an Audio provider or a local whisper. Any OpenAI-style whisper API works here."
    $("vp-auto").hidden = !(ep && ep.active)
    if ($("vp-live")) $("vp-live").checked = voiceLiveOn()
    ;(ep && ep.baseURL ? $("vp-model") : $("vp-base")).focus()
  }
  // right-click on the mic: whichever of the two signals arrives opens the box
  // (some mice / Windows setups send only the button release, not contextmenu)
  let lastRightOpen = 0
  const openFromRight = (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (Date.now() - lastRightOpen < 400) return     // both arrived: open once
    lastRightOpen = Date.now()
    if (pop && !pop.hidden) return
    void openVoicePop()
  }
  mic?.addEventListener("contextmenu", openFromRight)
  mic?.addEventListener("mouseup", (e) => { if (e.button === 2) openFromRight(e) })
  more?.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pop && !pop.hidden ? closeVoicePop() : void openVoicePop() })
  $("vp-cancel")?.addEventListener("click", (e) => { e.preventDefault(); closeVoicePop() })
  // saved at once (it is not part of the API settings)
  $("vp-live")?.addEventListener("change", (e) => { try { localStorage.setItem(VOICE_LIVE_KEY, e.target.checked ? "1" : "0") } catch {} })
  pop?.addEventListener("click", (e) => e.stopPropagation())
  pop?.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeVoicePop(); mic?.focus() } })
  document.addEventListener("click", (e) => { if (pop && !pop.hidden && !e.target.closest("#voice-wrap")) closeVoicePop() })
  pop?.addEventListener("submit", async (e) => {
    e.preventDefault()
    vpErr("")
    const save = $("vp-save")
    save.disabled = true
    try {
      await call("voiceEndpointSet", { baseURL: $("vp-base").value, apiKey: $("vp-key").value, model: $("vp-model").value })
      closeVoicePop()
      okay("voice")
      if (typeof showToast === "function") showToast("Voice now uses your speech-to-text API")
    } catch (x) { vpErr(String(x && x.message || x)) }
    finally { save.disabled = false }
  })
  $("vp-auto")?.addEventListener("click", async (e) => {
    e.preventDefault()
    try { await call("voiceEndpointClear", {}); closeVoicePop() } catch (x) { vpErr(String(x && x.message || x)) }
  })

  /* ---------------- answer styles ---------------- */
  let styles = [{ id: "default", name: "Default" }]
  let currentStyle = "default", pendingStyle = null, lastSession = undefined
  const styleName = (id) => (styles.find((s) => s.id === id) || { name: id }).name
  function paintStyle() {
    const label = $("style-label")
    if (label) label.textContent = styleName(currentStyle)
    $("btn-style")?.classList.toggle("on", currentStyle !== "default")
    const box = $("style-items")
    if (!box) return
    box.textContent = ""
    for (const s of styles) {
      const b = document.createElement("button")
      b.type = "button"
      b.className = "drop-item" + (s.id === currentStyle ? " selected" : "")
      b.dataset.style = s.id
      b.textContent = s.name
      const small = document.createElement("small")
      small.textContent = s.description || (s.source === "project" ? "This project's style" : s.source === "user" ? "Your style" : "")
      b.appendChild(small)
      b.addEventListener("click", (ev) => { ev.stopPropagation(); void setStyle(s.id); if (typeof closeAllMenus === "function") closeAllMenus() })
      box.appendChild(b)
    }
  }
  async function loadStyles() {
    try { const list = await call("stylesList", {}); if (Array.isArray(list) && list.length) styles = list } catch {}
    paintStyle()
  }
  async function setStyle(id) {
    if (!styles.some((s) => s.id === id)) await loadStyles()
    if (!styles.some((s) => s.id === id)) return err("Answer style", `There is no style "${id}". Styles: ${styles.map((s) => s.id).join(", ")}`, "style")
    const sid = sessionID()
    if (!sid) { pendingStyle = id; currentStyle = id; paintStyle(); return }
    try { const r = await call("sessionStyle", { sessionID: sid, style: id }); currentStyle = r && r.style || id; okay("style") }
    catch (e) { err("Answer style", e, "style") }
    paintStyle()
  }
  $("btn-style")?.addEventListener("click", (e) => {
    e.stopPropagation()
    const menu = $("style-menu")
    const wasHidden = menu.hidden
    if (typeof closeAllMenus === "function") closeAllMenus()
    menu.hidden = !wasHidden
    if (!menu.hidden) void loadStyles()
  })
  // follow the open chat: its saved style, or the one picked before it existed
  setInterval(async () => {
    const sid = sessionID()
    if (sid === lastSession) return
    lastSession = sid
    if (!sid) { if (!pendingStyle) { currentStyle = "default"; paintStyle() } return }
    if (pendingStyle) { const want = pendingStyle; pendingStyle = null; await setStyle(want); return }
    try { const r = await call("sessionStyle", { sessionID: sid }); if (sid === sessionID()) { currentStyle = r && r.style || "default"; paintStyle() } } catch {}
  }, 600)

  /* ---------------- Settings → Keyboard Shortcuts ---------------- */
  const RESERVED = { "Ctrl+Shift+L": "Open or close the side panel", "Ctrl+Shift+E": "Show the project files", "Ctrl+Shift+G": "Show the changes", "Ctrl+Shift+B": "Open or close the browser", "Ctrl+Shift+T": "New browser tab", "Ctrl+Alt+Escape": "Stop Computer Use", "Ctrl+C": "Copy", "Ctrl+V": "Paste", "Ctrl+X": "Cut", "Ctrl+Z": "Undo", "Ctrl+A": "Select all", "Escape": "Close a menu or dialog" }
  function warnings(kb) {
    const out = [...(kb.problems || [])]
    for (const c of kb.clashes || []) out.push(`${c.chord} is set for both ${label(c.actions[0])} and ${label(c.actions[1])}; only the first one runs.`)
    for (const a of K.ACTIONS) { const ch = K.format(bindings[a.id] || ""); if (ch && RESERVED[ch] && isCustom(a.id)) out.push(`${ch} for ${label(a.id)} also means "${RESERVED[ch]}".`) }
    return out
  }
  const label = (id) => (K.ACTIONS.find((a) => a.id === id) || { label: id }).label
  function chordView(text) {
    const span = document.createElement("span")
    span.className = "kbd-combo"
    if (!text) { span.textContent = "—"; return span }
    text.split("+").forEach((part, i) => {
      if (i) { const plus = document.createElement("span"); plus.className = "kbd-plus"; plus.textContent = "+"; span.appendChild(plus) }
      const k = document.createElement("kbd"); k.textContent = part; span.appendChild(k)
    })
    return span
  }
  function paintKeyboard() {
    const list = $("kb-list"), warn = $("kb-warn")
    const kb = prefs.keybindings
    if (!list || !kb) return
    if ($("kb-file")) $("kb-file").textContent = `Saved in ${kb.file} (the CLI reads the same file). Actions not listed there keep their default.`
    const w = warnings(kb)
    if (warn) { warn.hidden = !w.length; warn.textContent = w.join(" ") }
    list.textContent = ""
    for (const a of kb.actions || []) {
      const row = document.createElement("div")
      row.className = "kbd-row kb-row"
      const left = document.createElement("div")
      const name = document.createElement("div"); name.className = "kbd-name"; name.textContent = a.label
      const desc = document.createElement("div"); desc.className = "kbd-desc"; desc.textContent = `${a.id}${a.default ? ` · default ${a.default}` : " · no default"}${a.custom ? " · changed" : ""}`
      left.append(name, desc)
      const right = document.createElement("div"); right.className = "kb-right"
      right.appendChild(chordView(a.chord))
      const change = document.createElement("button"); change.type = "button"; change.className = "save-btn ghost"; change.textContent = "Change"
      change.addEventListener("click", () => startCapture(a, change))
      right.appendChild(change)
      if (a.custom) {
        const reset = document.createElement("button"); reset.type = "button"; reset.className = "save-btn ghost"; reset.textContent = "Default"
        reset.addEventListener("click", () => void saveBinding(a.id, null))
        right.appendChild(reset)
      }
      row.append(left, right)
      list.appendChild(row)
    }
  }
  function startCapture(action, button) {
    button.textContent = "Press keys… (Esc cancels, Backspace turns off)"
    capturing = (e) => {
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return
      e.preventDefault(); e.stopImmediatePropagation()
      capturing = null
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey) { paintKeyboard(); return }
      if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.shiftKey) { void saveBinding(action.id, ""); return }
      const chord = K.format(K.fromEvent(e))
      const other = K.actionFor(bindings, K.parse(chord))
      if (other && other !== action.id && typeof showToast === "function") showToast(`${chord} is also ${label(other)}`)
      void saveBinding(action.id, chord)
    }
  }
  async function saveBinding(id, chord) {
    try { applyPrefs(await call("composerSet", { keybinding: { id, chord } })); okay("keybindings") }
    catch (e) { err("Keyboard shortcut", e, "keybindings") }
  }
  $("kb-reset")?.addEventListener("click", async () => {
    try { applyPrefs(await call("composerSet", { resetKeybindings: true })) } catch (e) { err("Keyboard shortcut", e, "keybindings") }
  })
  const vimToggle = $("toggle-vim")
  vimToggle?.addEventListener("click", () => setVim(!prefs.vim))
  vimToggle?.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); setVim(!prefs.vim) } })
  $("voice-language")?.addEventListener("change", async (e) => {
    try { applyPrefs(await call("composerSet", { voice: { language: e.target.value } })) } catch (er) { err("Voice input", er, "voice") }
  })
  async function paintVoiceStatus() {
    const el = $("voice-status")
    if (!el) return
    try { const st = await call("voiceStatus", { sessionID: sessionID() }); el.textContent = (st.available ? st.message + ". " : st.message + " ") + "The text lands in the box for you to check; it is never sent by itself." } catch {}
  }
  document.querySelector('.settings-nav .nav-item[data-page="keyboard"]')?.addEventListener("click", () => { void refresh(); void paintVoiceStatus() })

  function applyPrefs(p) {
    if (!p) return
    prefs = { ...prefs, ...p }
    if (p.keybindings) bindings = p.keybindings.bindings || bindings
    if (p.vim !== undefined && !!p.vim !== !!vim) { vim = p.vim ? V.create() : null }
    const t = $("toggle-vim")
    if (t) { t.classList.toggle("on", !!prefs.vim); t.setAttribute("aria-checked", prefs.vim ? "true" : "false") }
    const lang = $("voice-language")
    if (lang && prefs.voice) lang.value = prefs.voice.language || "auto"
    paintVim()
    paintKeyboard()
  }
  async function refresh() { try { applyPrefs(await call("composerGet", {})) } catch {} }

  window.vcLoadStyles = loadStyles
  window.vcComposer = { setVim, setStyle, toggleVoice, refresh, get vim() { return vim }, get bindings() { return { ...bindings } } }
  paintMic("idle")
  void refresh()
  void loadStyles()
})()

/* ---------- simple composer (like Claude) ----------
   Under the box: folder, branch and the model only. Effort and Style live in
   the model menu; the permission mode sits inside the box; the context ring
   shows only when the chat is getting full. The box starts one line high and
   grows with the text up to a limit. */
;(() => {
  const $ = (id) => document.getElementById(id)
  const modelBtn = $("btn-model"), modelMenu = $("model-menu")
  if (!modelBtn || !modelMenu) return
  const modelWrap = modelBtn.closest(".menu-wrap")
  const thinkMenu = $("thinking-menu"), styleMenu = $("style-menu")
  document.getElementById("composer")?.classList.add("vc-simple")
  // permission mode (Auto) into the box, after +; the mic sits on the right, just left of Send (like Claude)
  const accWrap = $("btn-access")?.closest(".menu-wrap"), voice = $("voice-wrap"), attach = $("btn-attach"), sendBtn = $("btn-send")
  if (accWrap && attach && attach.parentNode) { accWrap.classList.add("in-box"); attach.parentNode.insertBefore(accWrap, attach.nextSibling) }
  if (voice && sendBtn && sendBtn.parentNode) {
    voice.classList.add("at-right")
    const bar = sendBtn.parentNode.querySelector(".voice-bar")
    sendBtn.parentNode.insertBefore(voice, bar || sendBtn)
  }
  // Effort / Style open beside the model menu
  for (const m of [thinkMenu, styleMenu]) if (m && modelWrap) { m.classList.add("mm-flyout"); modelWrap.appendChild(m) }
  const flyouts = () => [thinkMenu, styleMenu].filter(Boolean)
  const openFly = (menu, row) => {
    for (const m of flyouts()) m.hidden = m !== menu
    for (const r of [$("mm-effort"), $("mm-style")]) r?.classList.toggle("on", r === row)
    if (menu === styleMenu && typeof window.vcLoadStyles === "function") void window.vcLoadStyles()
  }
  const closeFly = () => { for (const m of flyouts()) m.hidden = true; for (const r of [$("mm-effort"), $("mm-style")]) r?.classList.remove("on") }
  for (const [rowId, menu] of [["mm-effort", thinkMenu], ["mm-style", styleMenu]]) {
    const row = $(rowId)
    if (!row || !menu) continue
    row.addEventListener("mouseenter", () => openFly(menu, row))
    row.addEventListener("focus", () => openFly(menu, row))
    row.addEventListener("click", (e) => { e.stopPropagation(); if (menu.hidden) openFly(menu, row); else closeFly() })
  }
  // moving into the model list closes the side menu
  $("model-results")?.addEventListener("mouseenter", closeFly)
  $("model-search")?.addEventListener("focus", closeFly)
  // a style pick closes the whole model menu, like an effort pick
  styleMenu?.addEventListener("click", (e) => { if (e.target.closest(".drop-item, button") && typeof closeAllMenus === "function") setTimeout(closeAllMenus, 0) })
  // the values shown in the button and the menu rows follow the real settings
  const mirror = () => {
    const eff = ($("thinking-label")?.textContent || "").trim()
    const sty = ($("style-label")?.textContent || "").trim()
    if ($("mm-effort-val")) $("mm-effort-val").textContent = eff
    if ($("mm-style-val")) $("mm-style-val").textContent = sty
    if ($("model-effort")) $("model-effort").textContent = eff && eff !== "Off" ? eff : ""
  }
  for (const id of ["thinking-label", "style-label"]) { const el = $(id); if (el) new MutationObserver(mirror).observe(el, { childList: true, characterData: true, subtree: true }) }
  mirror()
  // context ring: always there (where the INSERT tag was), just the ring; the % is on hover
  const under = $("composer-under"), pct = $("ctx-pct")
  const paintCtx = () => {
    const n = parseFloat((pct?.textContent || "").replace(/[^\d.]/g, ""))
    under?.classList.toggle("ctx-high", Number.isFinite(n) && n >= 60)
    const btn = $("btn-ctx")
    if (btn) btn.title = Number.isFinite(n) ? `Context window: ${n}% used` : "Context window usage"
  }
  if (pct) new MutationObserver(paintCtx).observe(pct, { childList: true, characterData: true, subtree: true })
  paintCtx()
  // the box: one line to start, grows with the text up to a limit
  const ta = $("input")
  if (ta) {
    ta.rows = 1
    const fit = () => {
      const max = Math.max(120, Math.min(320, Math.round(window.innerHeight * 0.4)))
      ta.style.height = "auto"
      const h = Math.min(ta.scrollHeight, max)
      ta.style.height = h + "px"
      ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden"
    }
    ta.addEventListener("input", fit)
    window.addEventListener("resize", fit)
    // value changes made by code (send, draft switch, voice) refit too
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")
    if (desc && desc.set) Object.defineProperty(ta, "value", { configurable: true, get() { return desc.get.call(this) }, set(v) { desc.set.call(this, v); requestAnimationFrame(fit) } })
    fit()
    window.vcFitComposer = fit
  }
})()

/* ---------- the sidebar runs the full height (its edge goes through the title bar) ---------- */
;(() => {
  const side = document.getElementById("app-sidebar"), bar = document.getElementById("window-drag")
  if (!side || !bar) return
  const root = document.documentElement
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 40 && r.height > 40 && cs.display !== "none" && cs.visibility !== "hidden" }
  const paint = () => {
    // the left column on screen: the Settings menu while Settings is open, else the sidebar
    const settings = document.getElementById("settings")
    const nav = settings && !settings.hidden ? settings.querySelector(".settings-nav") : null
    const col = visible(nav) ? nav : side
    const shown = visible(col)
    const r = col.getBoundingClientRect()
    root.style.setProperty("--side-edge", shown ? Math.round(r.right) + "px" : "0px")
    root.style.setProperty("--side-bg", getComputedStyle(col).backgroundColor || "transparent")
    bar.classList.toggle("side-split", shown)
  }
  bar.classList.add("vc-split-bar")
  try { new ResizeObserver(paint).observe(side) } catch {}
  new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ["data-theme", "class"] })
  const shell = side.parentElement
  if (shell) new MutationObserver(paint).observe(shell, { attributes: true, attributeFilter: ["class"] })
  const settingsPage = document.getElementById("settings")
  if (settingsPage) {
    new MutationObserver(() => requestAnimationFrame(paint)).observe(settingsPage, { attributes: true, attributeFilter: ["hidden", "class"] })
    const nav = settingsPage.querySelector(".settings-nav")
    if (nav) try { new ResizeObserver(paint).observe(nav) } catch {}
  }
  window.addEventListener("resize", paint)
  paint(); setTimeout(paint, 300)
})()

/* ---------- click a picture (in the chat or in the message box) to see it large ---------- */
;(() => {
  let veil = null
  const close = () => { if (!veil) return; veil.remove(); veil = null; document.removeEventListener("keydown", onKey, true) }
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close() } }
  function open(src, alt) {
    close()
    veil = document.createElement("div")
    veil.className = "img-view"
    veil.setAttribute("role", "dialog")
    veil.setAttribute("aria-modal", "true")
    veil.setAttribute("aria-label", "Picture")
    const img = document.createElement("img")
    img.className = "img-view-pic"
    img.src = src
    img.alt = alt || "picture"
    const x = document.createElement("button")
    x.type = "button"
    x.className = "img-view-x"
    x.setAttribute("aria-label", "Close")
    x.textContent = "✕"
    x.onclick = (e) => { e.stopPropagation(); close() }
    veil.append(img, x)
    veil.addEventListener("click", (e) => { if (e.target !== img) close() })
    document.addEventListener("keydown", onKey, true)
    document.body.appendChild(veil)
    x.focus()
  }
  document.addEventListener("click", (e) => {
    const img = e.target.closest && e.target.closest(".msg-imgs img, #attach-tray img.thumb")
    if (!img || !img.src) return
    e.preventDefault(); e.stopPropagation()
    open(img.currentSrc || img.src, img.alt)
  }, true)
  window.vcOpenImage = open
})()

/* ---------- polish: short box text, model name only, window buttons ---------- */
;(() => {
  const $ = (id) => document.getElementById(id)
  // the box says "Ask BDCoder…"; the @ / $ # hints show while it is focused and empty
  const ta = $("input")
  if (ta && ta.dataset.hint) {
    const short = ta.getAttribute("placeholder") || "Ask BDCoder…"
    ta.addEventListener("focus", () => { ta.placeholder = ta.dataset.hint })
    ta.addEventListener("blur", () => { ta.placeholder = short })
  }
  // the model button shows the model's name; the provider stays in its tooltip and the menu
  const label = $("model-label"), btn = $("btn-model")
  const split = () => {
    if (!label || label.querySelector(".mdl-prov")) return
    const t = label.textContent || ""
    const at = t.indexOf(" · ")
    if (btn) btn.title = t ? "Model: " + t : "Model"
    if (at <= 0) return
    const prov = document.createElement("span")
    prov.className = "mdl-prov"
    prov.textContent = t.slice(0, at + 3)
    label.textContent = t.slice(at + 3)
    label.prepend(prov)
  }
  if (label) { new MutationObserver(split).observe(label, { childList: true, characterData: true, subtree: true }); split() }
  // window buttons: drawn icons, same size and colour (close turns red on hover)
  const min = $("win-min"), close = $("win-close"), max = $("win-max")
  if (min) min.innerHTML = '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><path d="M0 5.5h10"/></svg>'
  if (close) close.innerHTML = '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.1" aria-hidden="true"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9"/></svg>'
  if (max && /^[□❐]$/.test((max.textContent || "").trim())) max.innerHTML = '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="0.5" y="0.5" width="9" height="9"/></svg>'
  // settings button: a label for screen readers too
  $("btn-settings")?.setAttribute("aria-label", "Settings")
})()

