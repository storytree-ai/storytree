import assert from "node:assert/strict";
import { test } from "node:test";

import type { ProjectSelection } from "../projects/selection.js";
import { deferred, page, settled, story, tree, type PageAnswers } from "./testing/page-fixture.js";

test("13.2 · the factory's stand-in views are mounted, each while its surface is on, and none is asked for when the factory offers none", async (t) => {
  const asked: string[][] = [];
  const views = (on: (surface: string) => boolean) => {
    asked.push(["arcs", "standin"].filter(on));
    return Promise.resolve({ stop() {}, failed: [] as [] });
  };
  page(t, { plugins: views });
  await settled();
  assert.deepEqual(asked, [], "a factory with no views is not asked");
  page(t, { pluginViews: 2, plugins: views, readSurfaces: async () => ({ ok: true, value: [{ id: "standin", on: false, settings: [] }] as never }) });
  await settled();
  assert.deepEqual(asked, [["arcs"]], "each view mounts while its surface is on");
});

test("13.4 · a page opened with a problem says the library could not be opened, and why, and reads no projects", async (t) => {
  const on = page(t, { problem: "the database refused the password" });
  await settled();
  assert.equal(on.body.dataset.state, "error");
  assert.equal(on.heading(), "The library could not be opened");
  assert.equal(on.line(), "the database refused the password");
  assert.equal(on.selections, 0);
});

test("13.24 · a page opened while the app waits for the library says it is waiting, and why, and reads no projects", async (t) => {
  const on = page(t, { waiting: "The library cannot be reached yet: the box did not answer" });
  await settled();
  assert.equal(on.body.dataset.state, "waiting");
  assert.equal(on.heading(), "Waiting for the library");
  assert.equal(on.line(), "The library cannot be reached yet: the box did not answer");
  assert.equal(on.selections, 0);
});

test("13.5 · a failed projects read is said only while nothing is on show; a drawn forest or the empty page stays", async (t) => {
  let fail = true;
  let selection: ProjectSelection = { projects: ["site"], current: "site" };
  const on = page(t, { projectSelection: async () => { if (fail) throw new Error("the library stopped answering"); return selection; } });
  await settled();
  assert.equal(on.body.dataset.state, "error");
  assert.equal(on.heading(), "The projects could not be read");
  assert.equal(on.line(), "the library stopped answering");

  fail = false;
  await on.page.refresh();
  await settled();
  on.land();
  assert.equal(on.body.dataset.state, "ready");
  fail = true;
  await on.page.refresh();
  assert.equal(on.body.dataset.state, "ready", "a drawn forest stays on show");
  assert.equal(on.last().stopped.length, 0);

  fail = false;
  selection = { projects: [], current: undefined };
  await on.page.refresh();
  assert.equal(on.body.dataset.state, "empty");
  fail = true;
  await on.page.refresh();
  assert.equal(on.body.dataset.state, "empty", "the empty page stays");
  assert.equal(on.failures.filter((line) => line.startsWith("the projects could not be read")).length, 3);
});

test("13.6 · a failed choice is said in place of the project and the projects are read again; a failed surfaces read mounts every surface", async (t) => {
  const on = page(t, { readSurfaces: async () => { throw new Error("the main process did not answer"); } });
  await settled();
  on.heard();
  assert.deepEqual(on.last().mounted.sort(), ["arcs", "ci-times", "library", "sessions"]);
  assert.ok(on.failures.some((line) => line === "the surfaces could not be read, so every surface is on: the main process did not answer"));

  const before = on.selections;
  on.page.choiceFailed(new Error("that project's library is not reachable"));
  assert.equal(on.body.dataset.state, "error");
  assert.equal(on.heading(), "The project could not be selected");
  assert.equal(on.line(), "that project's library is not reachable");
  await settled();
  assert.equal(on.selections, before + 1, "the projects are read again");
  assert.equal(on.drawn.length, 2, "the unchanged project is drawn again over the message");
  assert.equal(on.body.dataset.state, "loading");
});

test("13.7 · a surface switched in the Surfaces menu draws the project on show again, as the settings now say", async (t) => {
  const on = page(t);
  await settled();
  on.heard();
  const first = on.last();
  assert.ok(first.mounted.includes("arcs"));
  on.surfaces({ ok: true, value: [{ id: "arcs", on: false, settings: [] }] as never });
  await on.page.surfacesChanged();
  assert.equal(on.drawn.length, 2);
  assert.ok(first.stopped.includes("arcs") && first.view.disposed, "the old drawing is let go");
  assert.ok(!on.last().mounted.includes("arcs"), "the switched-off surface is not mounted again");
  assert.ok(on.last().mounted.includes("sessions"));

  on.surfaces({ ok: true, value: [{ id: "capability-details", on: false, settings: [] }] as never });
  await on.page.surfacesChanged();
  on.land();
  on.last().view.onSelect({ kind: "story", id: story.id });
  assert.deepEqual(on.last().details, [false], "the story panel draws without its capability's details");
});

test("13.8 · what lands after the page left the project's drawing changes nothing on show, and what it mounted is let go", async (t) => {
  const views: ReturnType<typeof deferred<void>>[] = [];
  const plugins = deferred<{ stop(): void; failed: [] }>();
  let pluginStops = 0;
  let pluginsAsked = 0;
  const on = page(t, {
    openView: () => { const wait = deferred<void>(); views.push(wait); return wait.promise; },
    pluginViews: 1,
    plugins: () => ++pluginsAsked === 1 ? plugins.promise : Promise.resolve({ stop() {}, failed: [] }),
  });
  await settled();
  const opening = on.last();
  const again = on.page.surfacesChanged();
  await settled();
  views[0]!.resolve();
  await settled();
  assert.equal(opening.view.disposed, true, "a globe opened too late is disposed");
  assert.equal(opening.reading, undefined, "and never reads");
  assert.equal(on.drawn.length, 2);

  views[1]!.resolve();
  await settled();
  on.page.choiceFailed(new Error("that project's library is not reachable"));
  plugins.resolve({ stop: () => { pluginStops++; }, failed: [] });
  await again;
  assert.equal(pluginStops, 1, "plugin views mounted too late are stopped");
  assert.equal(on.drawn[1]!.reading, undefined);

  await settled();
  views.at(-1)!.resolve();
  await settled();
  const shown = on.last();
  on.land(shown);
  assert.equal(on.body.dataset.state, "ready");
  void on.page.surfacesChanged();
  await settled();
  const scenes = shown.view.scenes;
  const failures = on.failures.length;
  on.land(shown);
  shown.reading!.onError(new Error("too late"));
  assert.equal(shown.view.scenes, scenes);
  assert.equal(on.body.dataset.state, "loading", "the new drawing is still loading, whatever the old reading says");
  assert.equal(on.failures.length, failures);
});

test("13.13 · a start with a kept forest is marked settled only once the globe has drawn a frame of what is on show after the fresh tree", async (t) => {
  const kept = page(t, { kept: tree });
  await settled();
  const project = kept.last();
  await kept.land();
  project.reading!.onSettled!();
  await settled();
  assert.notEqual(kept.body.dataset.start, "settled", "the forest reading settled, but the globe has drawn no frame of it yet");
  project.view.painted.resolve();
  await settled();
  assert.equal(kept.body.dataset.start, "settled");

  const fresh = page(t);
  await settled();
  await fresh.land();
  fresh.last().reading!.onSettled!();
  await settled();
  assert.equal(fresh.body.dataset.start, "settled", "a start with nothing kept settles with its reading, as before");
});

test("13.15 · the arcs read nothing until the page's start is settled, or until the forest's first read fails", async (t) => {
  const told = (start: PromiseLike<unknown> | undefined) => {
    let heard = false;
    void start?.then(() => { heard = true; });
    return () => heard;
  };
  const kept = page(t, { kept: tree });
  await settled();
  const project = kept.last();
  kept.heard();
  const started = told(project.arcsStart);
  await kept.land();
  project.reading!.onSettled!();
  await settled();
  assert.equal(started(), false, "the forest reading settled, but the globe has drawn no frame of it yet");
  project.view.painted.resolve();
  await settled();
  assert.equal(kept.body.dataset.start, "settled");
  assert.equal(started(), true, "told once the start is settled");

  const failing = page(t);
  await settled();
  failing.heard();
  const fails = told(failing.last().arcsStart);
  await settled();
  assert.equal(fails(), false);
  failing.last().reading!.onError(new Error("the library is away"));
  await settled();
  assert.equal(fails(), true, "a first read that fails lets the arcs read for themselves");
});

test("13.9 · the kept forest is drawn at once, marked not fresh; a first read that fails says so over it or over the page, and once drawn a failure changes nothing", async (t) => {
  const kept = page(t, { kept: tree });
  await settled();
  const project = kept.last();
  assert.equal(project.view.scenes, 1, "the kept forest is drawn before any read");
  assert.equal(kept.body.dataset.fresh, "no");
  assert.equal(kept.body.dataset.state, "loading");
  project.reading!.onError(new Error("the tree could not be read"));
  assert.equal(kept.document.getElementById("freshness")?.textContent, "The forest could not be read: the tree could not be read. Showing it as last read; retrying…");
  assert.equal(kept.body.dataset.state, "loading", "the kept forest stays on show");

  const none = page(t);
  await settled();
  none.last().reading!.onError(new Error("the tree could not be read"));
  assert.equal(none.body.dataset.state, "error");
  assert.equal(none.document.getElementById("read-error")?.textContent, "The forest could not be readthe tree could not be read. Retrying…");
  project.reading!.onError(new Error("the tree could not be read."));
  const stopped = page(t);
  await settled();
  stopped.last().reading!.onError(new Error("the tree could not be read."));
  assert.deepEqual(
    { kept: kept.document.getElementById("freshness")?.textContent, stopped: stopped.document.getElementById("read-error")?.textContent },
    {
      kept: "The forest could not be read: the tree could not be read. Showing it as last read; retrying…",
      stopped: "The forest could not be readthe tree could not be read. Retrying…",
    },
  );
  none.land();
  assert.equal(none.body.dataset.state, "ready");
  assert.ok(none.document.getElementById("read-error") === null, "no read error is said");
  assert.equal(none.body.dataset.fresh, undefined);
  assert.equal(none.last().kept, tree, "the fresh tree is kept for the next start");
  none.last().reading!.onError(new Error("the library stopped answering"));
  assert.equal(none.body.dataset.state, "ready");
  assert.ok(none.document.getElementById("read-error") === null, "no read error is said");
  assert.equal(none.failures.filter((line) => line.startsWith("the forest of site could not be read")).length, 2);
});

test("13.10 · a territory click opens its story on that capability and hands the drawn panel to its folds; a redraw keeps the capability and hands them nothing new", async (t) => {
  const on = page(t);
  await settled();
  on.land();
  const project = on.last();
  const [, second] = story.capabilities;
  project.view.onSelect({ kind: "story", id: story.id, capability: second!.id });
  assert.equal(on.body.dataset.selected, story.id);
  assert.equal(project.rendered.at(-1), second!.id, "the panel opens on the capability clicked");

  assert.equal(project.folded.at(-1), second!.id, "the panel is handed to its folds once drawn");
  const handed = project.folded.length;
  const drawn = project.rendered.length;
  on.land();
  assert.ok(project.rendered.length > drawn, "the open story's panel is drawn again from the news");
  assert.equal(project.rendered.at(-1), second!.id, "the redraw keeps the capability chosen");
  assert.deepEqual(project.folded.slice(handed), [], "news that draws the panel the same touches nothing, so nothing is handed to the folds again");
});

test("13.23 · a gate picked on the map opens its story's panel on the pair it joins, kept on a redraw, and with the contracts the opened arc's open work links; a territory pick after it opens on that capability", async (t) => {
  const on = page(t);
  await settled();
  on.land();
  const project = on.last();
  const [first, second] = story.capabilities;
  project.view.onSelect({ kind: "story", id: story.id, gate: [first!.id, second!.id] });
  assert.equal(on.body.dataset.selected, story.id);
  assert.deepEqual(project.gates.at(-1), [first!.id, second!.id], "the panel is handed the pair the gate joins");
  on.land();
  assert.deepEqual(project.gates.at(-1), [first!.id, second!.id], "a redraw keeps the gate");
  on.heard();
  await settled();
  const drawn = project.rendered.length;
  project.opened!([first!.id], ["contract_a"]);
  assert.ok(project.rendered.length > drawn, "an arc opened in the Arcs tab draws the panel again");
  assert.deepEqual([project.gates.at(-1), project.opens.at(-1)], [[first!.id, second!.id], ["contract_a"]], "on the same gate, with the contracts its open work links");
  project.opened!(undefined, undefined);
  assert.equal(project.opens.at(-1), undefined, "and closing it hands none");
  project.view.onSelect({ kind: "story", id: story.id, capability: second!.id });
  assert.equal(project.gates.at(-1), undefined, "a territory click puts the gate down");
  assert.equal(project.rendered.at(-1), second!.id);
});


const settleMarks = (on: ReturnType<typeof page>) => on.marks.filter((mark) => mark.startsWith("start settled"));

async function settleShown(on: ReturnType<typeof page>): Promise<void> {
  await on.land();
  on.last().reading!.onSettled!();
  on.last().view.painted.resolve();
  await settled();
  assert.equal(on.body.dataset.start, "settled");
}

test("13.33 · a start that drew a kept forest first marks its start settled as kept, only once the body's start is settled, and no later switch or redraw marks it again", async (t) => {
  const answers: PageAnswers = { kept: tree };
  const on = page(t, answers);
  await settled();
  await on.land();
  on.last().reading!.onSettled!();
  await settled();
  assert.deepEqual(settleMarks(on), [], "the globe has drawn no frame of the fresh tree yet");
  on.last().view.painted.resolve();
  await settled();
  assert.deepEqual(settleMarks(on), ["start settled kept"]);

  delete answers.kept;
  on.choose({ projects: ["site", "shop"], current: "shop" });
  await on.page.refresh();
  await settled();
  assert.equal(on.last().name, "shop");
  await settleShown(on);
  await on.page.surfacesChanged();
  await settleShown(on);
  assert.deepEqual(settleMarks(on), ["start settled kept"]);
});

test("13.33 · a start with nothing kept marks its start settled as fresh once, and a later switch to a kept forest marks no more", async (t) => {
  const answers: PageAnswers = {};
  const on = page(t, answers);
  await settled();
  await on.land();
  assert.deepEqual(settleMarks(on), [], "the forest reading has not settled");
  await settleShown(on);
  on.last().reading!.onSettled!();
  await settled();
  assert.deepEqual(settleMarks(on), ["start settled fresh"]);

  answers.kept = tree;
  on.choose({ projects: ["site", "shop"], current: "shop" });
  await on.page.refresh();
  await settled();
  assert.equal(on.last().name, "shop");
  await settleShown(on);
  assert.deepEqual(settleMarks(on), ["start settled fresh"]);
});

test("13.33 · a start with no projects marks its start settled as fresh once; a page showing a problem or waiting for the library marks neither", async (t) => {
  let selection: ProjectSelection = { projects: [], current: undefined };
  const none = page(t, { projectSelection: async () => selection });
  await settled();
  assert.equal(none.body.dataset.state, "empty");
  assert.deepEqual(settleMarks(none), ["start settled fresh"]);
  selection = { projects: ["site"], current: "site" };
  await none.page.refresh();
  await settled();
  await settleShown(none);
  assert.deepEqual(settleMarks(none), ["start settled fresh"]);

  const problem = page(t, { problem: "the database refused the password" });
  const waiting = page(t, { waiting: "The library cannot be reached yet" });
  const unread = page(t, { projectSelection: async () => { throw new Error("the library stopped answering"); } });
  await settled();
  assert.deepEqual([problem, waiting, unread].map((on) => on.body.dataset.state), ["error", "waiting", "error"]);
  assert.deepEqual([problem, waiting, unread].map(settleMarks), [[], [], []]);
});
