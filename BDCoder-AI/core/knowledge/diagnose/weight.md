# Slow start, much memory, slow action
- **Start**: time from launch to a usable window, then list what runs before it. Move update checks, scans, clean-up and network calls after the first picture; load rarely used parts on first use.
- **Memory**: look at private memory and at the working set, freshly opened, after use and idle in the tray. Growth that repeats with every same action is a leak; a high but steady number is a cache or a loaded library. An idle tray program can give its drawing memory back.
- **Idle CPU** should be about 0. If not, look for timers, polling and animations that keep running while hidden.
- **One slow action**: time its parts. Usual causes are one query or file read per item, no index, the same work repeated inside a loop, everything loaded to show ten rows, waiting for things in turn that could run together.
- **Backend**: measure on the server and at the client; the difference is network and size. Look at the slowest requests, not at the average.
- **Another language or framework** helps only when measured time is spent in the program's own computing. Before you propose a rewrite, say what it would gain in numbers, how many lines it touches and what could break. Most of the time a small change to the existing program gets most of the gain.
