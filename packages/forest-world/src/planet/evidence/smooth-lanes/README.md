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

## Trunk junctions and dock stubs on storytree's own map (contracts 4.48 and 4.49)

Mick, 2026-12-16, after 4.48 and 4.49 landed: "the shipping lanes can still look rather messy, with the lines not showing
as smooth." The two contracts held on their synthetic scenes but not on storytree's own map (fixture
`src/planet/fixtures/storytree-map.json.gz`, the code-rows snapshot's scene and spots). With Context and Plugin loader
selected, lit routes turned 24 to 46 degrees in one half-unit step at the junctions of the east-west trunk (near
(-318,281), (-308,281), (-96,282), (-82,281)), their strands doubled back 130 to 178 degrees there, and the stub off
Context's east dock into a fork turned about 58 degrees over 4 units.

What was wrong: a junction of three stretches that lanes run across in every pairing was spread 120 degrees apart, so the
trunk itself turned about 55 degrees in the junction, a corner too shallow for the 50-degree bridge to round, with a
10-unit stretch between two such junctions left to zigzag; and the bridge that rounds a sharp corner could take only
45 percent of either stretch, so a corner beside a 6 to 12 unit stub had no room to turn gently.

What changed: in `src/planet/pathways.ts`, a junction of three stretch ends that are all run across, or where one side
holds two ends pointing almost opposite ways, now runs its through pair straight on and meets the third square on to
them, the third keeping its own heading, choosing the arrangement that bends the short stretches there least (a short
stretch is never bent more than the 0.03 radians a unit it may turn); any other junction keeps the heading rules of 4.48.
In `src/planet/lanes.ts`, a bridge may take up to 90 percent of a stretch (45 percent where the stretch's far end needs a
bridge too), and a straight junction between stretches no longer ends a bridge's reach, so one bridge can run from a stub
across the next stretch.

Measured on the fixture, Context and Plugin loader lit (24 lanes, each counted as route and strands at scale 1 and 4,
so 72 lines, steps half a unit long): steps turning over 10 degrees went from 366 to 0, the sharpest from 173 to 9
degrees. The 48 ends of stretches under 16 units at a dock of those lanes: over 10 degrees in one step 1 before, 0
after; over 30 degrees over 4 units 8 before (worst 59), 0 after (worst 26).

Pictures, 1440 x 960, the real desktop page on storytree's own map, sidebar hidden, a story selected, taken with
`SMOOTH_LANES_LABEL=after node --import tsx packages/forest-world/testing/smooth-lanes/capture.mjs --retake` (Plugin loader
at 2.2 and 4.5) and `SMOOTH_LANES_LABEL=after-context SMOOTH_LANES_STORY=Context SMOOTH_LANES_ZOOMS=2.2,6,12 node --import
tsx packages/forest-world/testing/smooth-lanes/capture.mjs --retake` (Context): `after-selected-2.2.png`,
`after-selected-4.5.png`, `after-rest-2.2.png`, `after-rest-4.5.png`, `after-context-selected-2.2.png`,
`after-context-selected-6.png`, `after-context-selected-12.png`, `after-context-rest-2.2.png`,
`after-context-rest-6.png`, `after-context-rest-12.png`. Main's, for comparison, were taken the same way as `main-*.png`:
the bundle north of Plugin loader had a corner and a jog near its top bend (`main-selected-4.5.png`), the fork off
Context's east dock a sharp hook (`main-context-selected-12.png`). After, that bend is one round arc with its strands
kept apart, the dock fork two gentle arcs leaving the dock, and the junction south of Plugin loader a straight trunk with a
thin branch.

In the evidence bucket for #1854, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1854/after-context-rest-12.png`, `1854/after-context-rest-2.2.png`, `1854/after-context-rest-6.png`, `1854/after-context-selected-12.png`, `1854/after-context-selected-2.2.png`, `1854/after-context-selected-6.png`, `1854/after-rest-2.2.png`, `1854/after-rest-4.5.png`, `1854/after-selected-2.2.png`, `1854/after-selected-4.5.png`, `1854/main-selected-2.2.png`, `1854/main-selected-4.5.png`, `1854/main-rest-2.2.png`, `1854/main-context-selected-12.png`, `1854/main-context-selected-6.png`.

## At rest, the trunk runs through a junction (contract 4.51)

What was left after #1854: with nothing selected, the rest drawing (one thick line per stretch, drawn as routed) turned
in an elbow at three junctions of storytree's own map: south of Plugin loader (pairs 30, 20 and 14 on its three
stretches), west of Surface feedback (30, 27 and 5) and south of Context (16, 14 and 6). #1854's three-way rule ran the
pair that bent the short stretches least straight through, so a thinner stretch could take the through pair and the
busiest two met at about a right angle.

What changed (`src/planet/junction-headings.ts`, moved out of `pathways.ts`): at a junction of three, the squarings whose
third arm is strictly the lightest (fewest linked story pairs across it) are tried first, and the third arm may turn up
to 60 degrees so the busiest pair runs straight with the third square on; the bend limits on short stretches are
unchanged.

Measured on the fixture at rest (54 three-way junctions whose second-busiest stretch outweighs the third, the busiest two
chained within 8 units either side, steps half a unit long): the sharpest step was 90 degrees, 4 degrees after.

Pictures, 1440 x 960, at 2.2, taken with `SMOOTH_LANES_LABEL=plugin SMOOTH_LANES_ZOOMS=2.2 node --import tsx
packages/forest-world/testing/smooth-lanes/capture.mjs` and `SMOOTH_LANES_LABEL=junction-context SMOOTH_LANES_STORY=Context
SMOOTH_LANES_ZOOMS=2.2 …`: `plugin-rest-2.2.png`, `plugin-selected-2.2.png`, `junction-context-rest-2.2.png`,
`junction-context-selected-2.2.png`. Main's are #1854's `after-rest-2.2.png` and `after-context-rest-2.2.png`.

In the evidence bucket for #1866, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1866/plugin-rest-2.2.png`, `1866/plugin-selected-2.2.png`, `1866/junction-context-rest-2.2.png`, `1866/junction-context-selected-2.2.png`.
