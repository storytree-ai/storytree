# A planned top part keeps the place its capability had (contract 3.94, after 3.126)

What this shows: after #1608 a planned island whose capabilities nest draws a top part `top:<story>:<capability>` in place of
`<capability>`. Every install had kept the library island's arrangement under the 23 capability ids, so only the lone
un-nested capability still had a seed: the island awaited a whole fresh territory search ("laying out capabilities…"),
which on the owner's laptop never finished before the renderer ran out of memory. Now a top part with no seed of its own is
placed by the kept seed of the capability it is named after, so the island draws at once from its kept arrangement and asks
no search.

Seed: storytree's own live library, whole globe (37 islands), read through the app's own page reads (`liveAnswers`), with the
code survey of this branch's checkout. Every island opens with the arrangement a previous capture settled to, except the
library, which opens with an arrangement kept under its 23 flat capability ids, as an install that ran 0.3.3570 has. Headless
Chromium on the Mint box, 1600 × 1000, the camera turned to the library (`storytreeGlobe.face`).

| build | library island | whole globe settled | renderer while laying out (peak) | renderer for two minutes after |
|---|---|---|---|---|
| origin/main (before) | searching from 10 s to 72 s, drawn grey with "laying out capabilities…" | 82 s | 979 MB | 601-767 MB, ends 601 MB |
| this branch (after) | never searches; drawn from its kept seeds | 16 s | 838 MB | 519-844 MB, ends 548 MB (JS heap 291-500 MB, ends 296 MB) |

Renderer: the resident size of the page's renderer process (its workers included); JS heap: the page's `JSHeapUsedSize`.

The pictures go to the evidence bucket under the pull request and are linked from its body (ADR-1234):
`before-library-laying-out.png`, `before-library-settled-whole-globe.png`, `after-library-settled-whole-globe.png`,
`after-library-close-x3.png`, `after-library-close-x6.png`, `before-readings.json`, `after-readings.json`.

In the evidence bucket for #1654, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1654/before-library-laying-out.png`, `1654/before-library-settled-whole-globe.png`, `1654/after-library-settled-whole-globe.png`, `1654/after-library-close-x3.png`, `1654/after-library-close-x6.png`, `1654/before-readings.json`, `1654/after-readings.json`.
