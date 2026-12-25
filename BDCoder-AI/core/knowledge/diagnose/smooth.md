# A window that stutters or feels heavy
- A time alone does not show stutter. Capture what appears on the screen during the change (a page switch, scroll, resize), and look at the pictures in between. Half-drawn or mixed content is felt as "heavy" even when the total time is short.
- Count the steps of a scroll: a jump of three rows per wheel notch is not smooth at any speed.
- Usual causes: controls painted one after the other, a list that builds every row instead of the visible ones, layout done several times for one change, work on the interface thread, redrawing everything when one value changed, new fonts/brushes/buffers on every paint.
- Fixes in the order to try: move work off the interface thread; draw only visible rows; change everything first and paint once; keep buffers, fonts and measured text; show a finished picture while the real controls draw under it.
- **WinForms**: `DataGridView` scrolls only by whole rows, a small own-drawn list scrolls by pixels. Controls larger than about 225x96 allocate a new buffer on every paint until `BufferedGraphicsManager.Current.MaximumBuffer` is raised. `TextRenderer` per cell is slow, one device context for all text is several times faster. `WS_EX_COMPOSITED` alone does not stop scroll bars and child windows from appearing early.
- **WPF / Qt / Electron / mobile**: virtualised lists, no layout inside a scroll handler, animate only position and opacity.
- **Web**: record frames with `requestAnimationFrame` while scrolling, find long tasks with `PerformanceObserver`. Avoid reading layout (`offsetHeight`) after writing styles in a loop; use `transform`/`opacity`, `content-visibility` and list windowing; in React check what re-renders and why.
- Ease a scroll or movement by elapsed time, not by a fixed step per tick, so that slow computers finish at the same time.
- Keep the look the same unless the user asked for a change: compare pictures of old and new.
