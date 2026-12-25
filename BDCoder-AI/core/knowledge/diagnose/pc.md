# The whole computer is slow or the CPU jumps to 100%
- Moments pass before you look, so watch over time: `usage_watch` for 30-60 seconds while the user does what they normally do. It names the programs on top at each busy moment.
- A program near the top once is noise; one that is there at every busy moment is the cause. Usual ones: emulators and games, browsers with many tabs, virus scans, search indexing, Windows compatibility telemetry (`CompatTelRunner`), updates, a build left running.
- Two programs together often fill the CPU although each alone would be fine. Say both.
- High share of `System` or drivers: look at disk, network or a device, not at a program. Low CPU but slow: look at free memory and disk use. High CPU only when warm: compare the clock speed with its maximum.
- Leave your own measuring out of the result: the shell, WMI and this app cost CPU too.
- Nothing found: say so, and offer to watch longer or to have the user's program note busy moments. Never invent a cause.
- Advice the user can follow: close it when not needed, lower its cores or frame rate, turn off its start with the system. Ending a program or changing a start entry only when they ask.
