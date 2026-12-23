# Native windows (ImGui, Qt, WinForms, WPF, Tkinter, Electron, mobile)
- The same rules in another toolkit: set the theme once (colours, spacing, rounding, font) and never style single widgets by hand.
- The default look is what reads as unfinished. First changes that matter most: a real font (Segoe UI, Inter) at 15-16px instead of the bitmap default, more padding (8x6 in buttons, 12-16 in the window), one rounding (6), a neutral dark or light background, one accent.
- Dear ImGui: load a TTF with the glyph ranges you need; set `ImGuiStyle` (WindowPadding, FramePadding, ItemSpacing, FrameRounding, ScrollbarSize) and the colours in one function; a left list for sections and `BeginChild` panels instead of stacked collapsing headers; labels on the left in a fixed column, controls aligned on the right; `PushItemWidth` so that sliders have one width; tooltips for anything not obvious.
- Tkinter: use `ttk` with a theme or customtkinter if the project has it; `grid` with weights, not `pack` by eye. Turn on DPI awareness. WinForms/WPF: anchors or a Grid, never fixed positions.
- High DPI: scale the font and spacing together and try 100% and 150%.
- Group settings by what the user wants to do, the common ones first. Show the live effect of a setting next to it.
- Check with a real screenshot of the running program: `design_check` reads web pages only.
