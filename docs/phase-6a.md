# Phase 6a: UI redesign (Stitch "Seshat Academic Workspace")

CSS-first. Every colour, surface, border, radius and font role maps to an Obsidian variable, so light, dark and community themes are inherited. No fonts are bundled or fetched (the design's Alata / Instrument Sans / Spline Sans Mono are prototype fonts; the plugin uses `--font-interface`, `--font-text`, `--font-monospace` as the design system specifies).

What changed
- styles.css: one marked block (`seshat-redesign:start` ... `end`), generated from `scripts/phase6a_styles.css`. Re-running the apply script refreshes it.
- ChatView / StudyView: header gets a brand icon (two lines each). No other markup or logic changed.
- Chat: status pill, tonal user bubble, citations as chips, one-card composer whose mode and scope selectors share a row, caret while streaming.
- Study: underlined single-row tab strip (scrolls instead of wrapping), aligned label/control form grids at 560px+, tonal cards with hairline outlines, centred flashcards, slimmer mastery bars.
- Motion honours prefers-reduced-motion.

Not done: Stitch's ready-made component sticker sheets were not in the export; the full-width "expanded chat workspace" screen needs a new pane type and is left for a later phase.
