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

## Short stretches at a junction or a dock (contract 4.49)

What was left after 4.48: where the router leaves a stretch under about 16 units between a junction and a dock, or
between two junctions, both ends of that stretch were clamped to different headings and it turned within a few units.
On storytree's own map Plugin loader's east dock stub (12 units) swung about 77 degrees over 4 units, and stubs of 6 to
10 units near Context and Shown words kinked 18 to 22 degrees in one half-unit step.

What changed (`packages/forest-world/src/planet/pathways.ts`): a stretch under 16 units runs along its own chord and
steers the shared heading of any junction it meets, so the longer stretches there take the turn; each stretch eases from
its end headings over up to 34 units of its length instead of a fixed short reach, keeping both ends where they were;
where that wide turn would cross land, narrower ones are tried before falling back to the routed line (4.41).

Measured on storytree's own map (the code-rows snapshot's scene rebuilt in node, all 133 lane routes, steps half a unit
long): steps turning 10 degrees or more at a dock went from 20 to 0, at a junction from 186 to 4 (all at one 7.7-unit
stretch, at most 17 degrees); dock approaches turning 30 degrees or more over 4 units from 100 of 266 to 11. Lit routes
that U-turn at a fork (37) are a separate fault, parked as increment_2404c9615566.

Pictures, taken in a cloud lane with `SMOOTH_LANES_LABEL=before|after node --import tsx packages/forest-world/testing/smooth-lanes/capture.mjs`
(the before ones on main at 158d523): the corners where stretches met and the hook at Plugin loader's east dock are
gone; lanes now swing wider through a few junctions (east of Context, the trunk east of Plugin loader). Not yet in the
evidence bucket: a cloud lane cannot upload them (pnpm evidence:upload runs on the Mint box).
