# The map's bottom-left strip: median time to merge (contracts 6.6, 2.55)

ADR-1444 trims the map's bottom-left corner to the factory's median time to merge and its sparkline: one small dim
figure, read when wanted and never asking for attention. Last week's median, CI run time and slowest system, queue reds,
and the in-CI / in-queue count no longer appear in the strip or its hover. They remain in the CI times reading and
`storytree health times`, which are unchanged.

The real desktop page on storytree's own map (the code-rows snapshot and its survey), its bridge answering a CI times
reading shaped like storytree's own on 2026-11-10 (research_34ce87f80d67's median: to merge 42 min this week).

The strip shows **To merge:** this week's median from ready for review to merged, with a bar for each day's median over
two weeks and last week's bars dimmed. Its hover gives only the repository and comparison window, then what the median
and bars mean and how many pull requests the median covers. With nothing recorded there is no strip.

Why one line: the first drive's four-line block (review 1's reading, failed) covered the southmost island and its name
with the rail open. The map opens with a 45 px band clear below its south edge (forest's sheet-navigation, CLEAR_BOTTOM);
the single figure sits in that band, so at rest it covers nothing.

Pictures, 1440 x 960:

- `map-with-ci-times.png`: the map with the rail beside it; the strip runs along the map's bottom edge from the rail.
- `map-with-ci-times-rail-collapsed.png`: the rail collapsed; the strip follows the map's left edge.
- `ci-times-close.png`: the strip alone.

Taken with `node --import tsx packages/ci-health/testing/view/ci-times/capture.mjs --retake`, which measures the strip's
box (inside the clear band) and its one figure into the JSON beside each picture. Captures are evidence, uploaded to the
evidence bucket with their pull request and never committed (ADR-1234).

In the evidence bucket for #1412, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1412/map-with-ci-times.png`, `1412/ci-times-close.png`, `1412/map-with-ci-times-rail-collapsed.png`.
