# How to find the real cause of "slow", "heavy" or "not smooth"

People name a cure ("rewrite it in C++", "add a cache") when they feel a symptom. Measure first; the cure often would not have touched the cause.

1. **Split the complaint.** One question per symptom: is the computer busy, does the window stutter, does it start slowly, does it take too much memory, does one action take long? They usually have different causes.
2. **Get the plain numbers** before opening the code: size on disk, time until the window or first answer, memory open and idle, CPU while nothing happens (`usage_watch`), time of the slow action.
3. **Work on a safe copy** when the user already uses the program: its own data folder, port and single-instance name; no updater, no start with the system. Do not stop or change their running copy or its settings.
4. **Put the timer where the user feels it.** Time the whole action, then its parts (load, compute, layout, draw, network, disk). Repeat it: the first run is different, so give first, average and worst.
5. **Find the share of each part.** Switch one part off at a time and measure again. A part that saves nothing when it is gone is not the cause, however ugly its code is.
6. **Explain the number.** Read that part of the code until you can say why it costs this much. "It is slow because X runs 160 times per redraw" is a cause; "it could be the list" is not.
7. **Try the fixes side by side**, same test, same data. Keep the one that measures better, remove the others. A fix that sounds right but changes nothing goes out again.
8. **Prove it**: old and new through the same test. Also check that it looks and behaves as before (pictures, tests, one run of each feature near the change).
9. **Doubt your own test.** Was something else using the CPU at that moment? Did a helper loop never stop? Was the optimiser on? Run a surprising result twice.

Then tell the user, in their language and in plain words: the cause, the numbers before and after, what you changed, what did not get as good as hoped, and whether their own idea would have helped and what it would cost. If the cause is another program, name it and say what they can do; do not close it unasked.

Stop when the user cannot feel the difference any more: 16 ms per frame is smooth, below 100 ms an action feels instant.
