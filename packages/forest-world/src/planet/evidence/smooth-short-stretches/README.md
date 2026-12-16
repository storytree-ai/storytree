# Smooth short stretches: a lane bends gently where a stretch under 16 units meets a junction or a dock (contract 4.49)

Residue of the smooth-lanes change (contract 4.48), on Mick's 2026-12-16 report that the shipping lanes can still look
messy: where the router leaves a stretch shorter than about 16 ground units between a junction and a dock or between
two junctions, both its ends were clamped to different headings and the stretch turned within a few units. On
storytree's own map Plugin loader's east dock stub (13 units) swung about 77 degrees over 4 units (a horn), and stubs of
6 to 10 units near Context and the Code map kinked 18 to 22 degrees in one half-unit step.

What changed (`packages/forest-world/src/planet/pathways.ts`):

- A stretch no longer bends its curve to a heading with a short tangent at each end. It is drawn as its natural curve
  (a short stretch: the straight line between its ends) with the angle between that line and the end's heading
  turned out gradually: the difference fades to nothing over 16 units from the end (half the stretch where it is
  shorter than 32), so a turn is spread over the stretch rather than made in the last few units. The small drift the
  turning leaves is eased out over the whole stretch, ending on its own ends exactly.
- The shared heading at a junction weights each stretch by how much room it has to turn in (a stretch of 48 units or
  more counts once, a short one more), so the heading follows the short stretch and the long ones absorb the turn.
- A junction moves a little toward the inside of the corner its stretches make (0.7 of the mean direction of the
  stretches leaving it, times the shortest of their lengths up to 24 units), the move fading out along each stretch
  over 16 units, so a route can round a sharp corner at a junction without an S-bend to arrive on it.

Measured on the contract's scenes (the lane route's worst turn within 8 units of an end of a stretch shorter than 16
units; half-unit step / over 4 units, degrees):

| scene | before | after |
| --- | --- | --- |
| stub off a trunk, b1 to a1 | 7.1 / 38.1 | 2.0 / 10.8 |
| stub off a trunk, c1 to a1 | 7.1 / 38.1 | 2.5 / 19.2 |
| fork between four islands | 14.4 / 58.0 | 4.1 / 23.5 |
| chain to a fourth island | 10.6 / 39.9 | 4.5 / 26.4 |
| five links between four islands | 10.0 / 60.1 | 4.0 / 29.6 |

The limits are 10 and 30. The last scene's 29.6 holds only in a narrow band of the corner move (0.65 to 0.78) and
passes with less than a degree to spare: it is a bound met on these scenes, not a general guarantee.

Measured on 40 seeded crowded layouts of 5 to 9 islands (397 lanes, every end of every stretch under 16 units
counted): windows turning more than 30 degrees over 4 units went from 931 of 1382 to 819 of 1394, windows turning more
than 10 degrees in a half-unit step from 859 to 643, and the mean of the worst 4-unit turn per window from 48.7 to 42.8
degrees. What is left is almost all at junction clusters whose stretches are 1 to 4 units long, which have no length to
turn in (not fixed here); even among windows whose stretches are all 8 units or longer, a bit under half still turn
more than 30 degrees over 4 units.

The real desktop page on storytree's own map (the code-rows snapshot and its survey), sidebar hidden, centred on Plugin
loader at 2.2 and 4.5 CSS pixels a ground unit, at rest and with Plugin loader selected. Pictures, 1440 x 960:

- `before-rest-2.2.png`, `before-rest-4.5.png`, `before-selected-2.2.png`, `before-selected-4.5.png`: main's lane drawing.
- `after-rest-2.2.png`, `after-rest-4.5.png`, `after-selected-2.2.png`, `after-selected-4.5.png`: this change.

Read against "a connector that does not connect is a defect" and "legible at the resting view":

- East dock of Plugin loader (`*-selected-4.5.png`, around 640, 450): before, the strands hook out of the long vertical
  run and double back into a blob before running into the dock; after, they sweep into the dock in one curve. The
  horn is gone. The strands still taper to a point at the dock, as in 4.48.
- Context (`*-selected-2.2.png`, around 215, 175): before, the lane down from Context kinks at the T with the east lane
  and the east lane wiggles twice beside it; after, both run smoothly through the junction. A short hook remains at the
  very end of the lane where it meets Context's coast.
- Code map (`*-selected-2.2.png`, around 450 to 600, 300 to 340): before, the strand bundle bumps twice where it turns
  east; after, it is one sweep.

Taken with `SMOOTH_LANES_FOLDER=smooth-short-stretches SMOOTH_LANES_LABEL=before|after node --import tsx packages/forest-world/testing/smooth-lanes/capture.mjs --retake`
(the before pictures with `pathways.ts` as on main).

The pictures are in the evidence bucket for the pull request, linked from its body (ADR-1234; deleted after 90 days or when its arc closes), never committed.

In the evidence bucket for #1846, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1846/after-rest-2.2.png`, `1846/after-rest-4.5.png`, `1846/after-selected-2.2.png`, `1846/after-selected-4.5.png`, `1846/before-rest-2.2.png`, `1846/before-rest-4.5.png`, `1846/before-selected-2.2.png`, `1846/before-selected-4.5.png`.
