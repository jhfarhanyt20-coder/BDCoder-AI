# How to make an interface that looks designed

Work in this order. Skipping step 1 or step 5 is why most generated screens look the same.

## 1. Decide before you write code
- Existing product: read its styles first (variables, theme file, two real components). Its fonts, colours, radii and spacing win over everything below. Reuse its components; add a new token only when none fits.
- The user gave a picture: write down what is really in it (layout columns and widths, background and text colours, font size steps, radius, border or shadow, spacing, icon style) and match that, not your memory of the product in it. Use the user's own name, text and logo, never another product's.
- New design: settle four things in one or two lines each:
  1. Who uses it, and the one thing they came to do. That thing gets the strongest place on the screen.
  2. The mood, with a reason from the subject (a clinic: calm and exact; a game tool: dense and dark; a bakery: warm and plain).
  3. Colour: one hue taken from the subject, not the default blue or purple.
  4. One detail people will remember: a type choice, a data view, a layout idea. One, not five.
- Then write the tokens, and build only from them.

## 2. Tokens (a skeleton: pick your own hue, chroma, radius and font)
```css
:root {
  --h: 24;                               /* the subject's hue */
  --bg: oklch(98.5% .004 var(--h));      /* neutrals carry a trace of the hue */
  --surface: oklch(100% 0 0);
  --line: oklch(90% .008 var(--h));
  --text: oklch(24% .015 var(--h));
  --muted: oklch(48% .015 var(--h));     /* still 4.5:1 on --bg */
  --accent: oklch(55% .15 var(--h));
  --on-accent: oklch(99% 0 0);
  --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 24px; --s6: 32px; --s7: 48px; --s8: 72px;
  --r: 8px;                              /* one radius; inner = outer minus the padding between */
  --ease: cubic-bezier(.2, .7, .3, 1);
}
```
Dark theme: not inverted. Background around 16-20% lightness, higher surfaces lighter (+3-4% each step), text about 92% (not pure white), accent lighter and less saturated. Separate with lightness and a thin line, not with big shadows.

## 3. Rules that carry most of the quality
**Hierarchy.** One primary action per screen. Show importance with size, weight and space; reach for a box, a border or a colour last. Squint: the first thing you notice must be the most important one.

**Space.** Only values from the scale. Things that belong together sit close (8-12px), separate groups sit far apart (24-48px); the gap inside a group is always smaller than the gap around it. Few left edges, and everything lines up on them. Text lines 45-75 characters long.

**Type.** One family, two at most. Sizes from a short scale, for example 12, 13, 14, 16, 20, 28, 40; body 14-16. Two or three weights. Line height 1.5-1.65 for text, 1.1-1.25 for big headings. Numbers in tables: `font-variant-numeric: tabular-nums`, right aligned.

**Colour.** Neutrals for about 90% of the screen, the accent for the primary action, the selected item and links, nothing else. Red, amber and green mean error, warning and success only. Text contrast 4.5:1, large text and icons 3:1.

**Icons.** One inline SVG set, one stroke width (1.5-1.75), `currentColor`, 16 or 20px, centred on the text. Emoji are not icons.

**States.** Every control: default, hover, `:focus-visible`, pressed, disabled, and loading if it waits. Every list or data view: empty (say what to do next), loading, error (say how to fix it), one item, very many items, very long text. Controls keep their size when their state changes.

**Words.** Buttons say what happens ("Save changes", not "Submit"). Short, concrete, in the user's language. Real-looking content, never lorem ipsum, and never made-up customers, numbers or reviews presented as true.

**Motion.** 120-200ms, only opacity and transform, for a reason (something opened, moved or finished). Respect `prefers-reduced-motion`.

**Phone.** Works at 360px without sideways scrolling; touch targets 40px or more; hover is never the only way to reach something.

## 4. What makes a screen look cheap or machine-made
Leave these out unless the user asks for them or the subject calls for them:
- purple-to-blue gradients, gradient text, glowing blobs, glass blur on everything
- emoji in headings and buttons
- a card for everything, cards inside cards, a border and a shadow on the same box
- three equal feature cards with an icon on top; a small pill badge above the headline; everything centred
- a coloured stripe on the left of each card; many different radii, shadows or greys
- tiny grey text on grey; UPPERCASE labels everywhere
- decoration that says nothing: fake charts, fake logos, "trusted by 10,000+"

## 5. Look at it, then fix it (always)
1. Run `design_check` on the page (or, for a native app, start it and take a computer screenshot).
2. Fix everything under "Must fix".
3. Look at the picture as a strict designer would. What do I see first, and is it the right thing? Do the edges line up? Is any gap random? Is anything crowded, empty, or there without a reason? Would I recognise this screen among ten others?
4. Name the two or three weakest things, change them, and check again. The first version is never the last: do at least one such round, more for a new design. Open menus, dialogs and the empty state too (`click`).
5. You cannot see pictures with this model? Go by the measured list, and by reading your own CSS against section 3.
6. Say plainly in the answer what you checked and at which sizes. Never say it looks good without having looked.

## 6. Working with the user
- A small fix: just do it well.
- Changing how an existing screen looks in a big way: first make a preview (a separate HTML file or a picture), show it, and build it in after a yes.
- "I don't like it" is about something specific: change the one or two things that cause it (too yellow, too crowded, too big), not the whole design. Keep what they already liked.
