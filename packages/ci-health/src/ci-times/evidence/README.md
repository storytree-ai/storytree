# The rail's lower section: CI, Friction and Usage bars holding the median time to merge, CI and review cycle counts, friction count and one plan-usage gauge per engine, and the checks and queue legs (contracts 6.6, 6.22, 6.19, 6.20, 6.21, 6.12, 2.55; ADR-1535)

CI health's figures no longer float over the map's bottom-left corner. They sit in the left rail's lower section, in
normal flow below the Sessions and Arcs tab panels, as three stacked bars filling the rail's width, each a header with
a disclosure marker over its figures, one to a line, in dim monospace. A bar opens or collapses to its header with a click;
all three are open at first, and a bar the user collapses or expands stays so through the minute's redraw. With the rail
collapsed or absent the figures are not shown. Last week's median, CI run time and slowest system, queue reds, and the
in-CI / in-queue count are not shown (ADR-1444); they remain in the CI times reading and `storytree health times`.

The real desktop page on storytree's own map (the code-rows snapshot and its survey), its bridge answering a CI times
reading shaped like storytree's own on 2026-11-10 (research_34ce87f80d67's median: to merge 42 min this week).

The **CI** bar is one row: the label `To merge` said once in a first column, and beside it, one to a line in a second
column, its values: `42 min` with a bar for each day's median over two weeks and last week's bars dimmed (the median
from ready for review to merged, this week); `Checks 19 min · Queue 19 min` (contract 6.22), the
median passing pull-request run and the median passing merge-queue run over the last 7 days (the reading's `legs.checks`
and `legs.queue`), `—` for a leg with no passing run and no line with neither, its hover line saying they are independent
medians that do not add up to time to merge; `2.3 CI cycles, 0.6 failed` (contract 6.19), the
mean, per pull request merged in the last 7 days, of the CI cycles it took (one per push to the pull request and one per
merge-queue entry, all its workflows together, re-runs counted) and how many of them failed, each to one decimal and shown when zero; and `1.3 code reviews` and `1.7 test reviews`
(contract 6.20), the mean, per pull request merged in the last 7 days whose landed increment the QA ledger reviewed, of the
reviews taken in that slice, each shown only when the slice has a reading. No value repeats "to merge". The ledger does not
record the builder's and test writer's answering turns between reviews, so they are not counted. With no cycle or review
count there is no such line; with nothing recorded there are no bars.

The **Friction** bar (contract 6.21) holds `Friction 7 this week`: the friction reports filed in the last 7 days, read
through session-management's `frictionWeek` over the project's library, shown at 0 too. With the friction unreadable there
is no Friction bar.

The **Usage** bar (contract 6.12, plan usage 1.2) holds one small gauge per engine with a live headline reading, Claude
before Kimi: the engine's name and a 34 x 5 px bar filled to the percent used, Claude's week and Kimi's month, with no window
name, number or reset day written on it (the gauge is `role="meter"`, labelled by its engine, with its percent as
`aria-valuenow`). An engine whose headline window is not live shows no gauge, and with none there is no Usage bar.

The figures' hover (the whole section's title) gives the repository and comparison window, then the meaning of each figure
shown, then one line per live window after the count explanations, Claude week, Kimi month, Kimi five hours: the percent of
that window's limit, its reset, source, machine and how long ago it was seen.

The capture's reading carries `legs: { checks: 19, queue: 19, pulls: [] }`, `cycles: { runs: 2.3, failed: 0.6 }`, `reviews` with a code mean of 1.3 and a test mean of 1.7,
`friction: { filed: 7, recurrences: 12 }`, a Claude week reading (42%, seen 5 minutes ago on `mint`), a Kimi month one (7%,
resets in 20 days, seen 3 hours ago) and a Kimi five-hour one (61%). It asserts the figures sit inside `.side-rail-lower`,
none over the map and not absolutely or fixed positioned, the CI bar's `To merge` label said once and no figure repeating it, three bars in order (CI, Friction, Usage) with the bars' figures
four, one and two, each bar's header and every figure whole and within the rail's width, the section below the tab panel
and inside the window, one figure to a line, a nine-line hover; that clicking the Friction header collapses that bar alone
to its header, its figures still carried; and that with the rail collapsed from its toggle the figures take no room over the
map.

Pictures, 1440 x 960:

- `rail-with-ci-bars.png`: the rail beside the map with all three bars expanded in its lower section.
- `rail-with-friction-bar-collapsed.png`: the same with the Friction bar collapsed to its header.
- `ci-times-close.png`: the lower section alone.
- `map-with-rail-collapsed.png`: the rail collapsed; the figures go with it and the map has nothing over it.

Taken with `node --import tsx packages/ci-health/testing/view/ci-times/capture.mjs` (scratch folder; `--retake` writes into
this folder), which measures the section's, each bar's and each figure's box into the JSON beside each picture. Captures are
evidence, uploaded to the evidence bucket with their pull request and never committed (ADR-1234).

In the evidence bucket for #1412, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1412/map-with-ci-times.png`, `1412/ci-times-close.png`, `1412/map-with-ci-times-rail-collapsed.png`.

In the evidence bucket for #1426, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1426/map-with-ci-times.png`, `1426/ci-times-close.png`, `1426/map-with-ci-times-rail-collapsed.png`.

In the evidence bucket for #1446, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1446/map-with-ci-times.png`, `1446/map-with-ci-times-rail-collapsed.png`, `1446/ci-times-close.png`.

In the evidence bucket for #1456, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1456/map-with-ci-times.png`, `1456/map-with-ci-times-rail-collapsed.png`, `1456/ci-times-close.png`.

In the evidence bucket for #1470, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1470/map-with-ci-times.png`, `1470/map-with-ci-times-rail-collapsed.png`, `1470/ci-times-close.png`.

In the evidence bucket for #1801, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1801/rail-with-ci-bars.png`, `1801/rail-with-friction-bar-collapsed.png`, `1801/ci-times-close.png`, `1801/map-with-rail-collapsed.png`.

In the evidence bucket for #1802, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1802/rail-with-ci-bars.png`, `1802/ci-times-close.png`, `1802/rail-with-friction-bar-collapsed.png`, `1802/map-with-rail-collapsed.png`.
