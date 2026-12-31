# Desktop capture kit

A new look supplies a seed and views to `runCapture`; the runner owns the typed
stand-in bridge, ready wait, frame settling, pictures and measurements. The static
server, the Playwright/Chromium launch, the contact sheet, the output folders and
their cleanup are Browser pictures' (`packages/browser-pictures`), which knows nothing
of the app; this kit's `index.ts` hands its names on. See the working
[rows capture](../../../../packages/map-renderer/src/map/evidence/rows/capture.mjs).

```js
const dist = buildFolder(folder); // or buildFolder(folder, 'after') for one of several builds
await buildCapture({ dist });
await runCapture({
  folder, dist, seed, survey,
  prepare: async ({ page }) => {
    // Wait for this look's scene.
  },
  views: [
    { name: 'opening' },
    {
      name: 'detail',
      prepare: async ({ page }) => { /* select the view */ },
      measure: async ({ page }) => page.evaluate(() => document.body.dataset.state),
      expect: state => assert.equal(state, 'ready'),
    },
  ],
});
```

Run scripts with `node --import tsx`. The seed holds `projects`, `tree`, `changes`,
`lines` and `covers`; `survey` is optional. A typed `answers` object can override
bridge reads. The page opens with the first-run guide already seen, on the globe;
a capture of the guide itself passes `guide: 'unseen'` (also `fakeBridge(answers,
{ guide: 'unseen' })`). Every teaching card is hidden as it appears, so none
intercepts a capture's clicks; a capture of the cards themselves passes `teaching: 'shown'`. Unseeded known reads receive the bridge's quiet defaults; an unknown
method fails with its name. The quiet defaults answer updates as a copy that installs no releases; a capture of
the gear's Updates section as an installed user sees it passes `answers: installedUpdates('idle')`, or
`installedUpdates('waiting')` for a build waiting to install (see the
[Updates capture](../../../../packages/app/testing/view/updates-at-rest/capture.mjs)). A view writes `<name>.png` and, when measured,
`<name>.json`; `picture: false` omits the picture and `measurement` changes the JSON
filename. The return value is the array of measured values.

To photograph the app on a real library instead, omit `seed` and pass the answers of
`liveAnswers({ storytree, project, lines })` from `live.ts` (imported on its own, so
the kit's other captures do not reach the app's reads), closing them after:

```js
const live = await liveAnswers({ storytree }); // storytree: a connection the script opened, e.g. connect(route(checkout).library)
try { await runCapture({ folder, dist, answers: live.answers, views }); } finally { await live.close(); }
```

The page's reads are then the app's own `pageReads` on that library, so it opens as
the app does, with two first reads bounded to fit a busy library: the first activity
read holds only the newest `lines` (5,000 by default), later reads following on from
its cursor, and the changes come back folded, each record's creation and only its
latest later change. `project` is the library's first when not named. The code survey
is read from the project's checkout on this computer as the app reads it (`{}` for a
project with no checkout here), so no `survey` is passed by hand, and one passed is
overridden by the live answer. Every other
bridge method keeps the stand-in's quiet answer, so no change the page asks for
reaches the library.

Hand `runCapture` the whole of `live` (`{ answers: live.answers, live, ... }`) and the
page also opens with the island layouts and roads the last live captures of that
project settled to, kept per computer in `captures/layouts/<project>.json` under the
storytree home (`liveLayoutsFile`), and each settling writes its territory and road
entries back to it; a live settling waits up to an hour, not three minutes.

Shared seeds: `captureSeed('code-rows')` returns storytree's own library snapshot
and its code survey; `captureSeed('forest')` returns the eight-story forest
snapshot. Each call is a fresh copy. Refresh one with the script beside it:
`seed.mts` in `code-rows`, `export.mjs` in `library-dots-clickable` (both in packages/forest/testing/view). Each also
returns `layouts`, the island layouts and roads its map kept once settled. Every
`fakeBridge` (and so every `runCapture`) opens the page with the layouts of the shared
seed the process read last kept, unless handed its own (`layouts: {}` for none), so a
shared seed's islands search nothing (never two seeds' at once: they lay out the
stories they share differently, and a story keeps one arrangement) (a fresh browser keeps nothing, and the searches run one at a time, minutes
each). Then `await settledMap(page)` in a `prepare` waits until the map says
every island is laid out (`data-layout="settled"`) and keeps saying so over 12 frames;
it fails after `timeoutMs` (180 s) naming the map's progress. `settle(page)`, which
`runCapture` runs before each view and a `withCapture` script before its pictures, does
the same whenever the map says it is laying out (`data-layout="laying-out"`), so a
picture never shows an island mid-layout. Refresh a seed's
`layouts.json.gz` after the seed itself, or after a change to the territory search's
score, with `node --import tsx layouts.mts code-rows|forest` in `code-rows`; until
then an island whose kept layout no longer fits searches again, as without it. Name a
story's file with `seedFile(seed, 'The agent link', 'src/readings.ts')`, never a
hand-written `packages/<name>/…`. The path follows the seed's own story title, as
the globe keys its files, so renaming the live package cannot desync it. A story
the seed lacks fails, and the error names the stories the seed has.

The `code-rows` snapshot falls behind the library. A capture of islands named on
its command line takes `await seedHolding(islands)` from `fresh-seed.ts` (imported
on its own, as `live.ts` is) instead of `captureSeed('code-rows')`: it returns the
committed pair when that holds every island named (by story id or title), and
otherwise builds a fresh seed and code survey from storytree's library and this
checkout into a scratch folder, read-only, leaving the committed files as they
were. An island the library lacks too fails, naming the stories it has. Refresh
the committed pair only when the shared snapshot itself should move.

Globe captures built with `buildCapture` can call `visibleGlobeTargets(page)` once
the globe is ready. It returns the eye's `zoom` (CSS pixels per ground unit at the
middle of the view, as the sheet measures it: `sheetEyeZoom`) and sorted `dots` and `islands`,
each with an `id` and page coordinates `x`, `y`. It conservatively chooses centres
nearer the eye than the globe's centre, excluding hidden objects and centres
outside the canvas. Pass `{ x: 0.5, y: 0.6 }` to choose
only the middle half-width and 60% half-height. This is a scene observation, so an
HTML panel may still cover a target; dismiss panels before using its coordinates.

`await zoomGlobe(page, opening.zoom * 1.5)` sends real wheel events over the canvas
until the eye's zoom (the same measure, which `captureSequence`'s `pose.zoom` reads too)
is within 3% of the target (the wheel moves in notches), and returns the attained zoom.
Pass a target's coordinates as a third argument to place the pointer there.
`zoomGlobe(page, opening.zoom)` returns to the opening scale. It refuses targets
outside the controls' range and fails if the wheel does not move the eye.

Claude reads no video, so a turn, tilt or zoom reaches it as a frame sequence and one
contact sheet. Once the map is ready, `await captureSequence(page, { kind: 'turn', from: 0,
to: 150, out, view: 'spin' })` poses the map in code at `frames` (6 unless asked) evenly
spaced steps, settles each, and writes `spin-01.png` … and `spin-sheet.png`: the frames in
order in one picture 2576 px wide, each under its step and value, drawn as an HTML grid in
the same browser. `turn` spins the sheet about its upright axis through the middle of the
view, anticlockwise on its top face; `tilt` tips it from straight down (0°) through edge-on
(90°) to its underside (180°), as the app's own tilt is measured; both in degrees, the
sheet posed as the map's navigation poses it. `zoom` moves the eye along its line of sight,
in CSS pixels per unit at the middle of the view (each frame's returned `pose.zoom` reads it,
not the camera's own `zoom`); one outside the wheel's range is refused. Each step changes only its own part of the pose,
and the map is put back as it was afterwards. The pose is set past the page's own
navigation, so the compass keeps its opening reading. Read the sheet with the Read tool; the
frames stay beside it for a closer look. It returns each frame's file and the pose read back
from the map, and each cell's place on the sheet.

Existing interaction journeys and performance probes use `withCapture` with a
callback receiving `{ browser, origin, out, settle }` (Browser pictures' `withCapture`
with the map's `settle` added). They keep their local
expectations while sharing server/browser lifetime; this form does not create a
page or settle automatically during a timed measurement. Omit `dist` for
`setContent` previews, and use `softwareGL: false` for pure HTML/SVG: ANGLE flags
can prevent those previews from taking screenshots. Electron captures use
`loadPlaywright` for their existing CDP flow.

A capture that names no drawing (`withCapture`, `runCapture`, `launch`) draws in
software, unless the environment holds `CAPTURE_GRAPHICS=card`: then it draws on the
computer's graphics card. Unset, or any other value, is software. A caller that
names `softwareGL` wins over the variable: `true` draws in software and `false` passes
no drawing flags. `pnpm lag:desktop --chromium` and browser tests (`browserTests`)
ask for software, so both stay in software whatever the variable says.

Close a browser with `closeBrowser(browser)`, not `browser.close()`: once the
browser has disconnected, a close that has not returned within five seconds is
abandoned and the browser's process killed, so a slow shutdown on a loaded runner
cannot hold the run open. `withCapture` closes its own browser this way.

Outputs go through `captureOutput`: scratch by default, the evidence folder only
with `--retake`. A retake's pictures are uploaded with `pnpm evidence:upload --pr <n>`
and linked, never committed (check:evidence refuses them, ADR-1234 D1). A capture's bundled page goes to `buildFolder(folder, …)`, under the
checkout's ignored `.evidence-builds/`, never to a `dist/` beside the evidence, so a
build leaves nothing untracked in a package's source or evidence folders. `CAPTURE_PLAYWRIGHT` and `CAPTURE_CHROMIUM` override the workspace
module and installed browser; older `PLANET_*` and `STORYTREE_PLAYWRIGHT` names are
retained. When the Chromium Playwright pins is not installed (a cloud container's
browsers folder holds another revision), the newest one in that folder is launched and
named on stderr; when none is, the launch fails naming `CAPTURE_CHROMIUM` and what the
folder holds. No script needs a home-directory path or another server/launcher copy.

A drive of the real app (Electron and the embedded Postgres it starts) launches it through
`driveApp({ timeoutMs }, async app => { ... })` (`import { driveApp } from '.../capture/drive.ts'`, imported on its
own so the kit's other captures do not reach the app's Postgres), never with a bare `spawn`: it runs the app in its own
process group on a scratch `STORYTREE_HOME` (or the `home` you pass), and however the drive ends, by
returning, throwing, passing `timeoutMs` (rejected naming the limit) or the app exiting first (rejected at
that exit, naming its exit code or signal), it ends that group and stops the Postgres on the home's `pgdata`,
so nothing outlives the drive. An app closes its page before its process exits, so a drive that throws is given up to
3 s for the app to exit by itself before it is stopped: if it does, the drive is rejected naming the exit code or
signal, with the drive's own error as its `cause`; if the app stays up, the drive's own error rejects unchanged.
