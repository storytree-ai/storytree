# A capability's panel lists its open work in order (rollout 2, step 4c; ADR-1253 D1)

The real desktop page on storytree's own live library, read with the app's own reads (the capture kit's `liveAnswers`), so
the open work shown is the library's as it stood at the capture: no stand-in arcs. The capture picks the top-level
capability with the most open increments (one with an active increment first; a nested part has no ground of its own until
its parent opens), clicks its island, waits for that capability's territory, faces the island and closes up, then clicks
inside the territory (the panel draws no tree to pick from, ADR-1285; the settlement symbol it once clicked is no longer
drawn, ADR-1339 D2) and opens the **Open work** fold.

What this step shows (contracts 5.19 and 4.38): under the capability's word, its reason and its parked line, an **Open work**
list of every open increment whose capabilities list names it, by title: the active ones first (in bold, marked "in
progress"), then the rest in parked order. A capability no open increment names lists none. The order is read here, not
drawn on the map, where the dot and the arc's ring stay as step 4b drew them.

At this capture (2026-11-10, on the Mint box) the library's busiest capability with active work was The library's
"4 · Work model", named by two open increments: the active one first, marked "in progress", then the other.

Pictures, 1440 x 960:

- `capability-open-work.png`: the whole page, The library's island selected, the panel on Work model.
- `capability-open-work-panel.png`: the panel alone.

Taken with `node --import tsx packages/map-renderer/testing/view/panel-open-work/capture.mjs --retake`, which asserts that the
panel lists exactly the increments, in the order, that the library's annotated tree gives, and writes both into
`measurements.json`.

In the evidence bucket for #673, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `673/capability-open-work.png`, `673/capability-open-work-panel.png`.

## On the Mint box's live library (increment_8e0e629411f4, 2026-12-09)

Retaken after the capture moved from the settlement to the territory and to top-level capabilities: it runs to both
pictures in about a minute from this computer's kept layouts. Its pick was Desktop app's "2 · Storytree projects", named by
two open increments, the active one first; the opened row named its arc, "Live-library captures reach ready on the Mint box".

## The opened row names its arc (contract 3.39, increment_99857e7fa4ba)

The capture's second step clicks the first open-work row, which puts the rail's Arcs tab on show with that increment's arc
selected and its row open. In a long expansion the arc's own row scrolls out above the opened row, so the row now names its
arc first ("Arc", then the arc's title, above its objective) until an arc is picked by hand; when the arc's row and the
opened row fit in the lanes together, the lanes scroll the arc's row to their top instead of only bringing the row into view.

At this capture (2026-11-12, on the Mint box) the opened increment, "Contracts the agent plans sit where its own diagnosis
puts each fault, unasked", sat far below its arc's row, which was out of view (`arcInView: false` in `measurements.json`),
and its row read "Arc · Storytree is hardened on a local setup" (`arcNamed`). The capture asserts the row names its arc.

- `open-work-row-opens.png`: the whole page after the row's click, the Arcs tab on show and the opened row naming its arc.

In the evidence bucket for #775, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `775/open-work-row-opens.png`.

In the evidence bucket for #1661, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1661/capability-open-work.png`, `1661/open-work-row-opens.png`.
