# Wordmark animations, first round

Four hover animations for the Tabglutton wordmark, drawn on 2026-12-24 and kept for ideas.
Open `index.html` in a browser and hover over any of them.

- **Bitten:** the logo's cookie bite stays in the n; on hover the word is eaten from the end.
- **Jaws:** the first version, where the teeth appear all at once as a bar. A reworked Jaws, with
  teeth that grow out of the letters, is the one that went into the extension.
- **Gulp:** the o swallows the n, gets fat, and spits it out.
- **Stuffed:** thin "Tab", fat "glutton"; on hover it slims down and eats its way back up.

`generate.py` holds one function per animation, which returns its SVG, and the shared CSS.
`glyphs.json` holds the letter outlines from `popup/fonts/YoungSerif.woff2`.

This branch is an archive. It is not meant to be merged.
