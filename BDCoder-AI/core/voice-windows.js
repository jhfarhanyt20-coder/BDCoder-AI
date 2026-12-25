"use strict"
/**
 * Records the default microphone on Windows with what Windows already has
 * (waveIn through PowerShell), so voice input in the CLI and in VS Code needs
 * no sox or ffmpeg. 16 kHz, mono, 16-bit wav; the file grows while you speak,
 * which is also where the sound level for the wave comes from.
 */
const fs = require("node:fs")
const path = require("node:path")
const { spawn } = require("node:child_process")

const SOURCE = `
using System; using System.IO; using System.Threading; using System.Diagnostics; using System.Runtime.InteropServices;
public static class BdMic {
  [StructLayout(LayoutKind.Sequential, Pack = 1)] struct Format { public ushort tag, channels; public uint rate, bytesPerSec; public ushort align, bits, extra; }
  [StructLayout(LayoutKind.Sequential)] struct Header { public IntPtr data; public uint length, recorded; public IntPtr user; public uint flags, loops; public IntPtr next, reserved; }
  [DllImport("winmm.dll")] static extern uint waveInGetNumDevs();
  [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint device, ref Format f, IntPtr callback, IntPtr instance, uint flags);
  [DllImport("winmm.dll")] static extern int waveInOpen(IntPtr none, uint device, ref Format f, IntPtr callback, IntPtr instance, uint flags);
  [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);
  static Format Speech() { var f = new Format(); f.tag = 1; f.channels = 1; f.rate = 16000; f.bits = 16; f.align = 2; f.bytesPerSec = 32000; return f; }
  static void Head(FileStream s, int bytes) {
    var w = new BinaryWriter(s); s.Position = 0;
    w.Write(0x46464952); w.Write(36 + bytes); w.Write(0x45564157); w.Write(0x20746d66); w.Write(16); w.Write((short)1); w.Write((short)1);
    w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write(0x61746164); w.Write(bytes); w.Flush();
  }
  // Is there a microphone that takes this format? Asks only; nothing is opened.
  public static int Check() { if (waveInGetNumDevs() == 0) return -1; var f = Speech(); return waveInOpen(IntPtr.Zero, 0xFFFFFFFF, ref f, IntPtr.Zero, IntPtr.Zero, 1); }
  public static int Record(string file, int parent, int maxSeconds) {
    if (waveInGetNumDevs() == 0) { Console.Error.WriteLine("No microphone was found."); return 2; }
    var f = Speech(); IntPtr h; var filled = new AutoResetEvent(false);
    int e = waveInOpen(out h, 0xFFFFFFFF, ref f, filled.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, 0x50000);
    if (e != 0) { Console.Error.WriteLine("The microphone could not be opened (code " + e + "). Check Windows Settings > Privacy > Microphone."); return 3; }
    const int N = 6, SIZE = 1600; int hs = Marshal.SizeOf(typeof(Header)); var heads = new IntPtr[N]; int total = 0;
    int flagsAt = (int)Marshal.OffsetOf(typeof(Header), "flags"), recAt = (int)Marshal.OffsetOf(typeof(Header), "recorded");
    using (var s = new FileStream(file, FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) {
      Head(s, 0);
      for (int i = 0; i < N; i++) {
        var b = new Header(); b.data = Marshal.AllocHGlobal(SIZE); b.length = SIZE;
        heads[i] = Marshal.AllocHGlobal(hs); Marshal.StructureToPtr(b, heads[i], false);
        waveInPrepareHeader(h, heads[i], hs); waveInAddBuffer(h, heads[i], hs);
      }
      waveInStart(h); Console.WriteLine("ready"); Console.Out.Flush();
      var clock = Stopwatch.StartNew(); var buf = new byte[SIZE]; int at = 0; long looked = 0; bool stop = false;
      while (!stop) {
        filled.WaitOne(100);
        stop = File.Exists(file + ".stop") || clock.Elapsed.TotalSeconds > maxSeconds;
        if (clock.ElapsedMilliseconds - looked > 1000) { looked = clock.ElapsedMilliseconds; try { using (var p = Process.GetProcessById(parent)) { } } catch { stop = true; } }
        if (stop) waveInReset(h);
        for (int n = 0; n < N && (Marshal.ReadInt32(heads[at], flagsAt) & 1) != 0; n++) {
          int got = Math.Min(SIZE, Marshal.ReadInt32(heads[at], recAt));
          if (got > 0) { Marshal.Copy(Marshal.ReadIntPtr(heads[at], 0), buf, 0, got); s.Write(buf, 0, got); total += got; }
          if (!stop) { Marshal.WriteInt32(heads[at], flagsAt, Marshal.ReadInt32(heads[at], flagsAt) & ~1); waveInAddBuffer(h, heads[at], hs); }
          at = (at + 1) % N;
        }
        s.Flush();
      }
      for (int i = 0; i < N; i++) waveInUnprepareHeader(h, heads[i], hs);
      waveInClose(h); Head(s, total);
    }
    return 0;
  }
}`

const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'"
const program = (tail) => `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Add-Type -TypeDefinition @'\n${SOURCE}\n'@\n${tail}`
function start(tail) {
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  return spawn(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(program(tail), "utf16le").toString("base64")], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
}
const plain = (text) => String(text || "").replace(/#< CLIXML[\s\S]*/, "").trim().split(/\r?\n/).pop() || ""

/** 0 = a microphone is there and takes speech; it is not opened. */
function check() {
  return new Promise((resolve) => {
    const child = start("[Console]::Out.Write([BdMic]::Check())")
    let out = "", err = ""
    child.stdout.on("data", (d) => { out += d }); child.stderr.on("data", (d) => { err += d })
    child.on("error", (e) => resolve({ ok: false, code: null, error: e.message }))
    child.on("close", () => resolve({ ok: out.trim() === "0", code: out.trim() === "" ? null : Number(out), error: plain(err) }))
  })
}

/** Starts recording into `file`; resolves once the microphone is really on. */
function record(file, { maxSeconds = 1800, launch = start } = {}) {
  const child = launch(`exit [BdMic]::Record(${quote(file)}, ${process.pid}, ${Math.floor(maxSeconds)})`)
  let err = ""
  child.stderr.on("data", (d) => { err = (err + d).slice(-4000) })
  const exited = new Promise((resolve) => child.on("close", resolve))
  const stop = async () => {
    try { fs.writeFileSync(file + ".stop", "") } catch {}
    const timer = setTimeout(() => { try { child.kill() } catch {} }, 4000)
    await exited
    clearTimeout(timer)
  }
  return new Promise((resolve, reject) => {
    let out = "", done = false
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v) }
    const timer = setTimeout(() => { stop(); finish(reject, new Error("The microphone did not start. Try again.")) }, 30000)
    child.stdout.on("data", (d) => { out += d; if (/ready/.test(out)) finish(resolve, { stop }) })
    child.on("error", (e) => finish(reject, e))
    child.on("close", () => finish(reject, new Error(plain(err) || "The microphone could not be opened.")))
  })
}

module.exports = { record, check }
