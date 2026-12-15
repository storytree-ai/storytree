# Smooth lanes: one heading through every junction, no kink onto a dock (contract 4.48)

Mick, 2026-12-16, on a screenshot near Plugin loader with a story selected: "the shipping lanes can still look rather
messy, with the lines not showing as smooth." Each stretch of a lane was smoothed on its own with both ends pinned, so
two stretches meeting at a junction arrived at their own headings and the route had a corner there (and a strand
bundle pinched inside it and splayed outside); a lane's last few units into its dock jogged.

What changed (`packages/forest-world/src/planet/pathways.ts`): every stretch end meeting at a junction leaves it along
one shared heading (the mean of the headings arriving, the stretches a lane passes between taken as the two sides of
the junction), each stretch's curve is clamped to that heading, and a stretch's dock end is clamped to the route's own
heading there.

Measured on the contract's scenes (turn between steps half a unit long): before, a route turned up to 71 degrees at a
junction and its strands up to 133 degrees at lane scale 4, and short lanes kinked 10 to 35 degrees within 1.5 units of
a dock; after, none turns more than 10 degrees (worst 8.9 degrees).

Measured on 40 seeded crowded layouts of 6 to 11 islands (408 lanes, strands at scale 1 and 4 alike, so one lane counted
three times): lanes with a step turning 30 degrees or more went from 349 to 144, 60 degrees or more from 213 to 91, the
median lane's sharpest turn from 63 to 22 degrees. What is left is almost all at a junction or a dock reached by a
stretch shorter than about 8 units, where the router's junction clusters leave no length to turn in (not fixed here).

The real desktop page on storytree's own map (the code-rows snapshot and its survey), sidebar hidden, centred on Plugin
loader at 2.2 and 4.5 CSS pixels a ground unit, at rest and with Plugin loader selected. Pictures, 1440 x 960:

- `before-rest-2.2.png`, `before-rest-4.5.png`, `before-selected-2.2.png`, `before-selected-4.5.png`: main's lane drawing.
- `after-rest-2.2.png`, `after-rest-4.5.png`, `after-selected-2.2.png`, `after-selected-4.5.png`: this change.

Taken with `SMOOTH_LANES_LABEL=before|after node --import tsx packages/forest-world/testing/smooth-lanes/capture.mjs --retake`
(the before pictures with `pathways.ts` as on main).

In the evidence bucket for #1839, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1839/after-rest-2.2.png`, `1839/after-rest-4.5.png`, `1839/after-selected-2.2.png`, `1839/after-selected-4.5.png`, `1839/before-rest-2.2.png`, `1839/before-rest-4.5.png`, `1839/before-selected-2.2.png`, `1839/before-selected-4.5.png`.
