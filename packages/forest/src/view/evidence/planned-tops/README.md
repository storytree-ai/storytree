# A planned island's nested capabilities drawn as top parts (contract 3.126)

What this draws: a planned island (a story of the plan, not an imported package) draws one territory per top capability.
A top capability with capabilities nested inside it (each capability's `parent`) is one top part, `top:<story>:<capability>`:
titled by that capability, sized by every line inside it, its word rolled up the way an imported island's top part's is
(3.50), and opening, when the eye comes close, into its own share plus one per child, a grandchild's lines counted in the
child it sits in. Roads, contract edges and pins of the capabilities inside roll onto the top part. A story with nothing
nested draws exactly as before.

The library story (`story_754e87e7d531`) of storytree's own plan, read live from the library with the code survey built from
this branch's checkout, drawn alone (its seed is the committed `code-rows` seed with only this story's tree replaced by the
live one, since the committed snapshot predates the nesting: none of its capabilities has a parent).

Counted from the scene and the page (`after-measurements.json`):

| view | territories drawn | named on the map | top parts opened | parts named |
|---|---|---|---|---|
| the library, closed (2 × near zoom) | 8: 7 top parts and 1 lone capability | Coordinate the work, Keep the memory graph, Host project libraries, Tend the library, Keep records, Keep the map, Offer the front door, Define the command shape | 0 | none |
| 33 · Keep the memory graph opened | 8 | as above, the open one replaced by its parts | 1 | 4: 33 · Keep the memory graph (its own share), 6 · Keep notes, 14 · Rank records by meaning and words, 31 · Record decisions |

Lines per top part: Coordinate the work 2,340, Keep the memory graph 3,083, Host project libraries 2,709, Tend the library 585,
Keep records 2,825, Keep the map 1,692, Offer the front door 1,082; the lone Define the command shape 109. Before this change the
same island drew 23 territories, one per capability, 15 of them nested inside the other 8.

Taken by the capture script of this change against the live library (`node --import tsx <capture.mjs> after`, the kit's scratch
folder, `--retake` to write here).

The pictures go to the evidence bucket under the pull request and are linked from its body (ADR-1234): `after-the-library-closed.png`,
`after-33-keep-the-memory-graph-opened.png`, `after-measurements.json`.

In the evidence bucket for #1608, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1608/after-the-library-closed.png`, `1608/after-33-keep-the-memory-graph-opened.png`, `1608/after-measurements.json`.
