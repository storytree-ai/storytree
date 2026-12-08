# The map's bottom-left strip: median time to merge, CI and review cycle counts, friction count and one plan-usage gauge per engine (contracts 6.6, 6.19, 6.20, 6.21, 6.12, 2.55)

ADR-1444 trims the map's bottom-left corner to the factory's median time to merge and its sparkline: one small dim
figure (since joined by the cycle count and plan usage), read when wanted and never asking for attention. Last week's median, CI run time and slowest system, queue reds,
and the in-CI / in-queue count no longer appear in the strip or its hover. They remain in the CI times reading and
`storytree health times`, which are unchanged.

The real desktop page on storytree's own map (the code-rows snapshot and its survey), its bridge answering a CI times
reading shaped like storytree's own on 2026-11-10 (research_34ce87f80d67's median: to merge 42 min this week).

The strip shows **To merge:** this week's median from ready for review to merged, with a bar for each day's median over
two weeks and last week's bars dimmed. Its hover gives only the repository and comparison window, then what the median
and bars mean and how many pull requests the median covers. With nothing recorded there is no strip.

After it the strip shows the CI cycle count (contract 6.19), `2.3 runs to merge, 0.6 failed`: the mean, per pull request
merged in the last 7 days, of every CI run it took (checks and merge-queue runs, re-runs counted) and how many of them
failed, each to one decimal and shown when zero. Its hover line says the same in words. With no pull request merged in
the last 7 days there is no cycle count and the strip is as before. The capture's reading carries `cycles: { runs: 2.3,
failed: 0.6 }`.

After the CI cycle count the strip shows the review cycle count (contract 6.20), `3.4 reviews to merge`: the mean, per pull
request merged in the last 7 days whose landed increment the QA ledger reviewed, of the reviews taken, code and test
slices both, read through the QA ledger's project-records part. The ledger does not record the builder's and test
writer's answering turns between reviews, so they are not counted, and its hover line says so, with how many pull
requests it covers and the most one took. With no such part mounted or no reviewed pull request there is no review
count. The capture's reading carries `reviews: { mean: 3.4, pulls: 31, most: 9 }`.

After the review cycle count the strip shows the friction count (contract 6.21), `Friction 7 this week`: the friction
reports filed in the last 7 days, read through session-management's `frictionWeek` over the project's library (its
factory's, for a product project) and shown at 0 too. Its hover line gives both figures, the reports filed and the
recurrences added in the same 7 days. With the friction unreadable there is no friction count and the strip is as before.
The capture's reading carries `friction: { filed: 7, recurrences: 12 }`.

After the friction count the strip shows one small gauge per engine with a live headline reading (contract 6.12, plan usage 1.2),
Claude before Kimi: the engine's name and a 34 x 5 px bar filled to the percent used, Claude's week and Kimi's month, with no
window name, number or reset day written on the strip (the gauge is `role="meter"`, labelled by its engine, with its percent as
`aria-valuenow`). An engine whose headline window is not live shows no gauge. The hover gives one line per live window after
the count explanations, Claude week, Kimi month, Kimi five hours: the percent of that window's limit, its reset (a date for the
month, a day and time for the others), source, machine and how long ago it was seen. The capture's CI times answer carries a
Claude week reading (42%, seen 5 minutes ago on `mint`), a Kimi month one (7%, resets in 20 days, seen 3 hours ago) and a
Kimi five-hour one (61%); it asserts the strip has six items (time to merge, cycles, reviews, friction, Claude, Kimi), one row,
every figure whole (none clipped), an eight-line hover (repository, the median's meaning, the runs-to-merge meaning, the
reviews-to-merge meaning, the friction meaning, and one line per live window) and sits inside the clear band (top at or below
the window's height minus 45, bottom within the window). The close-up and both maps are taken in one run.

Why one line: the first drive's four-line block (review 1's reading, failed) covered the southmost island and its name
with the rail open. The map opens with a 45 px band clear below its south edge (forest's sheet-navigation, CLEAR_BOTTOM);
the strip sits in that band, so at rest it covers nothing.

Pictures, 1440 x 960:

- `map-with-ci-times.png`: the map with the rail beside it; the strip runs along the map's bottom edge from the rail.
- `map-with-ci-times-rail-collapsed.png`: the rail collapsed; the strip follows the map's left edge.
- `ci-times-close.png`: the strip alone.

Taken with `node --import tsx packages/ci-health/testing/view/ci-times/capture.mjs` (scratch folder; `--retake` writes into
this folder), which measures the strip's box (inside the clear band), its row count and each figure into the JSON beside
each picture. Captures are evidence, uploaded to the
evidence bucket with their pull request and never committed (ADR-1234).

In the evidence bucket for #1412, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1412/map-with-ci-times.png`, `1412/ci-times-close.png`, `1412/map-with-ci-times-rail-collapsed.png`.

In the evidence bucket for #1426, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1426/map-with-ci-times.png`, `1426/ci-times-close.png`, `1426/map-with-ci-times-rail-collapsed.png`.

In the evidence bucket for #1446, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1446/map-with-ci-times.png`, `1446/map-with-ci-times-rail-collapsed.png`, `1446/ci-times-close.png`.

In the evidence bucket for #1456, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1456/map-with-ci-times.png`, `1456/map-with-ci-times-rail-collapsed.png`, `1456/ci-times-close.png`.

In the evidence bucket for #1470, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1470/map-with-ci-times.png`, `1470/map-with-ci-times-rail-collapsed.png`, `1470/ci-times-close.png`.
