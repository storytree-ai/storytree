# Sea lanes: one solid resting line by story pairs, a selected story's lanes opening into strands (ADR-1524, contracts 4.44 and 4.8)

Mick, 2026-12-13, over the real-map mocks of question_865eb7a523d9: "Fable's, opens". Recorded as ADR-1524, replacing
ADR-1502 D1 (the dashed resting line) and D2 (the selection's share fill). The look is judged against the picked mock,
`fable-open.png` (source `fable-page.html`, kept with the question), on ADR-1524: at rest one solid line in the lane blue,
wider where more linked story pairs share a stretch, forking and thinning where lanes leave; a selected story's lanes
one pale strand per linked story, standing apart only where the zoom gives the bundle room, merging at each dock.

The real desktop page on the code-rows snapshot and its survey (15 stories: the live library's 37 would not lay out in
the capture's time), the sidebar and the story panel hidden. Three zooms taken as the mock takes them, 0.36, 0.9 and 2.2 CSS
pixels a ground unit, facing The knowledge core (nothing selected), then with The knowledge core selected and with The
library selected. Measured from the scene in `measurements.json`: one mesh (`lane-rest`) over 29 stretches at rest and no
dashes object at all, opacity 0.78 at rest and 0.38 under a selection, the least width 1.2 px at every zoom, a selection's
strands one tone (#d2ecf5) with the same 1.2 px floor, every lane size scaled 32, 16 and 8 times at the three zooms.

Pictures, 1440 x 960:

- `rest-opening.png`, `rest-middle.png`, `rest-closer.png`
- `knowledge-core-opening.png`, `knowledge-core-middle.png`, `knowledge-core-closer.png` (two strands, one to each linked story)
- `library-opening.png`, `library-middle.png`, `library-closer.png` (three strands, sixteen links, merging at the dock)

Taken with `node --import tsx packages/map-renderer/testing/view/sea-dashes/capture.mjs` (append `--retake` to write here).
Not committed: the pictures go up with `pnpm evidence:upload` and are linked from the pull request (ADR-1234).

In the evidence bucket for #1770, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1770/knowledge-core-closer.png`, `1770/knowledge-core-middle.png`, `1770/knowledge-core-opening.png`, `1770/library-closer.png`, `1770/library-middle.png`, `1770/library-opening.png`, `1770/rest-closer.png`, `1770/rest-middle.png`, `1770/rest-opening.png`, `1770/measurements.json`.
