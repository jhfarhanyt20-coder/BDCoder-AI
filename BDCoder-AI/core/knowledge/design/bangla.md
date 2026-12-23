# Bangla in the interface
- Font: `"Segoe UI", "Nirmala UI", "Noto Sans Bengali", "Hind Siliguri", system-ui, sans-serif`. The Latin font first, then a Bangla one, so mixed text stays even. ImGui, canvas and PDF need a font file with Bangla glyphs AND text shaping (HarfBuzz or the system's text engine), or joined letters break.
- Bangla letters are taller and look smaller: 15-16px where Latin has 14, line height 1.65-1.8, and never below 1.4 in buttons or headings (the top line and the vowel signs get cut).
- No letter-spacing, no uppercase, no fake italic on Bangla.
- Leave 30% more room for labels; let buttons wrap or grow, do not cut words.
- Everyday words over dictionary words: "সেভ করুন", "মুছুন", "আবার চেষ্টা করুন". Keep common English product words if the user does. One form of address (আপনি) everywhere.
- Digits: Bangla or Latin, not mixed in one view.
