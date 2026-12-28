# Live news keeps the reader's zoom and place (increment_cb6fb78b3847)

Mick, 2026-12-26, by voice, reading the map in the desktop app: it "zoomed out by itself", "not the first time".

## The cause

A wheel's zoom lives only in the camera. The canvas set the eye again by the last framing its host had given it whenever
the glass sheet's size changed, so news that added or removed an island put the opening's zoom back.

## The check

The desktop page, built by the capture kit (`buildCapture`, `runCapture`), on the eight-story `forest` seed with its kept
layouts and the story The knowledge core held back; 1440 by 960, settled before each picture. The camera is turned to
one island (`story_7722ddb5461e`) and wheeled in, then the held-back story arrives through the page's own live reading.
That adds an island, packs the rows again and changes the sheet's size.

| | main (d2aff3f41): zoom | main: the island, px | with the fix, on that main merged: zoom | with the fix: the island, px |
|---|---|---|---|---|
| opening | 1.391 | 811, 451 | 1.391 | 811, 451 |
| zoomed in | 3.503 | 504, 456 | 3.503 | 504, 456 |
| the story has arrived | **1.391** | **504, 727** | **3.503** | **504, 456** |

Zoom is CSS pixels per ground unit at the middle of the view. The other islands move round the one being read, because
the rows are packed again.

Pictures, uploaded under the pull request: `main-before.png`, `main-after.png`, `fixed-before.png`, `fixed-after.png`.

In the evidence bucket for #2224, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `2224/fixed-after.png`, `2224/fixed-before.png`, `2224/main-after.png`, `2224/main-before.png`.
