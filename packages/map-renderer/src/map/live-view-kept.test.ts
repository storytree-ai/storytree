import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Page } from "playwright-core";
import { waitUntil } from "@storytree/test-waits";
import { endChrome } from "./end-chrome.js";
import { launched, openedMap, server, settled } from "./testing/map-page.js";

after(async () => { endChrome(await server, await launched); });

type View = { zoom: number; x: number; y: number; heading: number; tilt: number; sheet: number[]; onSheet: number[] };
type Controls = { stop(stop: object): boolean; moving(): boolean };

const viewOf = (page: Page, story: string) => page.evaluate(story => {
  type Point = { x: number; y: number; z: number; set(x: number, y: number, z: number): Point; project(camera: unknown): Point };
  type Plate = { position: Point & { clone(): Point }; localToWorld(point: Point): Point };
  type Scene = { updateMatrixWorld(force: boolean): void; getObjectByName(name: string): unknown };
  const { __globe: globe, __zoom: zoom } = window as unknown as { __globe: { scene: Scene; camera: unknown; size: { width: number; height: number } }; __zoom(): number };
  globe.scene.updateMatrixWorld(true);
  const plate = globe.scene.getObjectByName(`planet:${story}`) as Plate;
  const [here, east, south] = [[0, 0], [20, 0], [0, 20]].map(([x, z]) => {
    const at = plate.localToWorld(plate.position.clone().set(x!, 0, z!)).project(globe.camera);
    return { x: (at.x + 1) / 2 * globe.size.width, y: (1 - at.y) / 2 * globe.size.height };
  }) as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
  const { width, height } = (globe.scene.getObjectByName("sheet:pane") as { geometry: { parameters: { width: number; height: number } } }).geometry.parameters;
  return {
    zoom: zoom(), x: here.x, y: here.y,
    heading: Math.atan2(east.y - here.y, east.x - here.x) * 180 / Math.PI,
    tilt: Math.hypot(south.x - here.x, south.y - here.y) / Math.hypot(east.x - here.x, east.y - here.y),
    sheet: [width, height], onSheet: [plate.position.x / plate.position.z * 200_000, plate.position.y / plate.position.z * 200_000],
  };
}, story) as Promise<View>;

async function stillView(page: Page, story: string, what: string): Promise<View> {
  await waitUntil(() => page.evaluate(() => (window as unknown as { __controls: Controls }).__controls.moving() === false), 20_000, `${what}: the view to stop gliding`);
  return settled(page, () => viewOf(page, story), `${what}: the view to stand still`);
}

async function showStories(page: Page, added: string[]): Promise<void> {
  const sheet = () => page.evaluate(() => JSON.stringify((window as unknown as { __globe: { scene: { getObjectByName(name: string): { geometry: { parameters: { width: number; height: number } } } } } })
    .__globe.scene.getObjectByName("sheet:pane").geometry.parameters));
  const before = await sheet();
  await page.evaluate(added => (window as unknown as { __showNow(titles: string[], selected: undefined, more: object): void }).__showNow(["one", "two"], undefined, { added }), added);
  await waitUntil(async () => await sheet() !== before, 20_000, `the sheet to change size as the stories become one, two, ${added.join(", ")}`);
}

async function heldClock(page: Page) {
  await page.addScriptTag({ content: `{
    const real = performance.now.bind(performance);
    let held = real();
    performance.now = () => held;
    window.__advance = milliseconds => { held += milliseconds; };
    window.__release = milliseconds => { const ahead = held + milliseconds - real(); performance.now = () => real() + ahead; };
  }` });
  return {
    advance: (milliseconds: number) => page.evaluate(milliseconds => (window as unknown as { __advance(milliseconds: number): void }).__advance(milliseconds), milliseconds),
    release: (milliseconds: number) => page.evaluate(milliseconds => (window as unknown as { __release(milliseconds: number): void }).__release(milliseconds), milliseconds),
  };
}

async function heldView(page: Page, story: string, what: string): Promise<View> {
  let last: string | undefined, now: View | undefined;
  await waitUntil(async () => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    now = await viewOf(page, story);
    const text = JSON.stringify(now), still = text === last;
    last = text;
    return still;
  }, 20_000, `${what}: the view to hold while the clock is held`);
  return now!;
}

const nearestTheMiddle = async (page: Page, stories: string[]) => {
  const off = await Promise.all(stories.map(async story => { const view = await viewOf(page, story); return { story, by: Math.hypot(view.x - 400, view.y - 300) }; }));
  return off.sort((a, b) => a.by - b.by)[0]!.story;
};

function sameView(after: View, before: View, what: string): void {
  assert.ok(Math.abs(after.zoom - before.zoom) <= before.zoom * 0.005, `${what}: the zoom stays ${before.zoom}, not ${after.zoom}`);
  const turned = ((after.heading - before.heading + 540) % 360) - 180;
  assert.ok(Math.abs(turned) <= 0.5, `${what}: the sheet's turn stays at ${before.heading} degrees, not ${after.heading}`);
  assert.ok(Math.abs(after.tilt - before.tilt) <= 0.005, `${what}: the tilt stays as it was (${before.tilt}), not ${after.tilt}`);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) <= 1.5, `${what}: the island stays at ${before.x}, ${before.y} on the window, not ${after.x}, ${after.y}`);
}

test("3.132 · a view the reader has dragged, wheeled, spun and tilted over an island keeps its zoom, turn and tilt, and that island its place on the window, as stories are added to the sheet and removed", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const opened = await viewOf(page, "one");
  await page.mouse.move(opened.x, opened.y);
  await page.mouse.down();
  await page.mouse.move(400, 300, { steps: 6 });
  await page.mouse.up();
  for (let step = 0; step < 40 && (await viewOf(page, "one")).zoom < opened.zoom * 2.5; step++) {
    await page.mouse.wheel(0, -240);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  for (const key of ["q", "f", "f"]) await page.keyboard.press(key);
  const moved = await stillView(page, "one", "moved over island one");
  assert.ok(moved.zoom >= opened.zoom * 2.5 && Math.abs(moved.heading - opened.heading) > 45 && moved.tilt - opened.tilt > 0.05, `the view was wheeled in, spun and tilted: ${JSON.stringify([opened, moved])}`);
  assert.equal(await nearestTheMiddle(page, ["one", "two"]), "one", "island one is the one nearest the middle of the view");

  for (const [added, what] of [[["three", "four", "five"], "three stories added"], [[], "those stories removed"]] as const) {
    const before = await stillView(page, "one", what);
    await showStories(page, [...added]);
    const after = await stillView(page, "one", what);
    assert.notDeepEqual(after.sheet, before.sheet, `${what}: the sheet changed size`);
    assert.ok(Math.hypot(after.onSheet[0]! - before.onSheet[0]!, after.onSheet[1]! - before.onSheet[1]!) > 20, `${what}: the island moved on the sheet, from ${before.onSheet} to ${after.onSheet}`);
    sameView(after, moved, what);
  }
});

test("3.132 · a view moved only by a middle-button drag, which zooms it, keeps that zoom, its turn and tilt, and its middle island's place, as stories arrive", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const opened = await stillView(page, "one", "as the map opened");
  await page.mouse.move(400, 300);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(400, 150, { steps: 6 });
  await page.mouse.up({ button: "middle" });
  const watched = await nearestTheMiddle(page, ["one", "two"]);
  const before = await stillView(page, watched, "zoomed by a middle-button drag");
  assert.ok(Math.abs(before.zoom - opened.zoom) > opened.zoom * 0.2, `the middle-button drag changed the zoom, from ${opened.zoom} to ${before.zoom}`);
  await showStories(page, ["three", "four", "five"]);
  const after = await stillView(page, watched, "stories added");
  assert.notDeepEqual(after.sheet, before.sheet, "stories added: the sheet changed size");
  assert.ok(Math.hypot(after.onSheet[0]! - before.onSheet[0]!, after.onSheet[1]! - before.onSheet[1]!) > 20, `stories added: island ${watched} moved on the sheet, from ${before.onSheet} to ${after.onSheet}`);
  sameView(after, before, `stories added, island ${watched}`);
});

test("3.85 · a view wheeled out as far as it goes keeps its zoom when the map's frame grows to a size whose own furthest-out limit is nearer in than that zoom", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.mouse.move(400, 300);
  const wheelOut = async (notches: number) => {
    for (let notch = 0; notch < notches; notch++) {
      await page.mouse.wheel(0, 240);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
  };
  await wheelOut(40);
  const furthest = await stillView(page, "one", "wheeled out");
  await wheelOut(3);
  const before = await stillView(page, "one", "wheeled out further still");
  assert.ok(Math.abs(before.zoom - furthest.zoom) <= furthest.zoom * 0.005, `the view is as far out as it goes, at ${furthest.zoom}, not ${before.zoom}`);
  await page.setViewportSize({ width: 1600, height: 1200 });
  await waitUntil(() => page.evaluate(() => {
    const { width, height } = (window as unknown as { __globe: { size: { width: number; height: number } } }).__globe.size;
    return width === 1600 && height === 1200;
  }), 20_000, "the map's frame to be 1600 by 1200");
  const after = await stillView(page, "one", "the frame grown");
  assert.ok(Math.abs(after.zoom - before.zoom) <= before.zoom * 0.005, `the frame grown: the zoom stays ${before.zoom}, not ${after.zoom}`);
  await page.keyboard.press("Home");
  const home = await stillView(page, "one", "Home");
  assert.ok(home.zoom / 2 > before.zoom * 1.1, `the larger frame's furthest-out limit, half of ${home.zoom}, is nearer in than the ${before.zoom} kept`);
});

test("3.66 · 3.132 · after a stop at the whole map, a spin key or a tilt key moves the view, so a sheet that then changes size leaves it as it is, never gliding back to the whole map", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await showStories(page, ["three"]);
  for (const [key, added] of [["q", ["three", "four", "five"]], ["f", ["three"]]] as const) {
    await stillView(page, "one", `before the whole map, for ${key}`);
    assert.ok(await page.evaluate(() => (window as unknown as { __controls: Controls }).__controls.stop({ target: { kind: "core" }, duration: 0 })), "the stop at the whole map was taken");
    await stillView(page, "one", `stopped at the whole map, for ${key}`);
    await page.keyboard.press(key);
    await stillView(page, "one", `after ${key}`);
    const watched = await nearestTheMiddle(page, ["one", "two", "three"]);
    const before = await stillView(page, watched, `after ${key}`);
    await showStories(page, [...added]);
    const after = await stillView(page, watched, `the sheet changed after ${key}`);
    assert.notDeepEqual(after.sheet, before.sheet, `after ${key}: the sheet changed size`);
    sameView(after, before, `after ${key}, island ${watched}`);
  }
});

test("3.132 · a glide to an island still in flight when the sheet changes size ends on that island, in the middle of the view at the zoom it was going to", async t => {
  const { page } = await openedMap(t);
  const stop = (story: string, duration: number) => page.evaluate(([story, duration]) =>
    (window as unknown as { __controls: Controls }).__controls.stop({ target: { kind: "story", story }, framing: 0.0005, duration }), [story, duration] as const);
  assert.ok(await stop("one", 0), "the stop at island one was taken");
  await stillView(page, "one", "at island one");
  const clock = await heldClock(page);
  const leaving = await viewOf(page, "two");
  assert.ok(await stop("two", 4000), "the glide to island two was taken");
  await clock.advance(1000);
  await waitUntil(async () => Math.hypot((await viewOf(page, "two")).x - leaving.x, (await viewOf(page, "two")).y - leaving.y) > 5, 20_000, "the glide to set off");
  const flying = await heldView(page, "two", "a quarter of the way through the glide");
  await showStories(page, ["three", "four", "five"]);
  await clock.advance(2000);
  await heldView(page, "two", "the islands moved to their new places, the glide three quarters through");
  assert.ok(await page.evaluate(() => (window as unknown as { __controls: Controls }).__controls.moving()), "the glide was still in flight when the sheet changed");
  assert.ok(Math.hypot(flying.x - 400, flying.y - 300) > 20, `island two was not yet in the middle when the sheet changed, at ${flying.x}, ${flying.y}`);
  await clock.release(4000);
  const landed = await stillView(page, "two", "the glide over");
  assert.ok(Math.hypot(landed.x - 400, landed.y - 300) <= 1.5, `the glide ends with island two in the middle of the view, not at ${landed.x}, ${landed.y}`);
  assert.ok(Math.abs(landed.zoom - 3) <= 0.015, `and at the zoom it was going to, 3, not ${landed.zoom}`);
});

test("3.132 · a view wheeled out as far as it goes keeps its zoom, turn, tilt and its middle island's place when stories are removed and the sheet's own limit draws in", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await showStories(page, ["three", "four", "five"]);
  await page.mouse.move(400, 300);
  const wheelOut = async (notches: number) => {
    for (let notch = 0; notch < notches; notch++) {
      await page.mouse.wheel(0, 240);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
  };
  await wheelOut(40);
  const furthest = await stillView(page, "one", "wheeled out");
  await wheelOut(3);
  const watched = await nearestTheMiddle(page, ["one", "two"]);
  const before = await stillView(page, watched, "wheeled out further still");
  assert.ok(Math.abs((await viewOf(page, "one")).zoom - furthest.zoom) <= furthest.zoom * 0.005, `the view is as far out as it goes, at ${furthest.zoom}`);
  await showStories(page, []);
  const after = await stillView(page, watched, "stories removed");
  assert.notDeepEqual(after.sheet, before.sheet, "stories removed: the sheet changed size");
  sameView(after, before, `stories removed, island ${watched}`);
  await page.keyboard.press("Home");
  const home = await stillView(page, watched, "Home");
  assert.ok(home.zoom / 2 > before.zoom * 1.1, `the shorter sheet's furthest zoom, half of ${home.zoom}, is nearer in than the ${before.zoom} kept`);
});

test("3.132 · a view nobody has moved, and one left by a stop at the whole map, follow a sheet that changes size to its new whole", async t => {
  const { page } = await openedMap(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const whole = async (what: string) => {
    const followed = await stillView(page, "two", what);
    await page.keyboard.press("Home");
    const home = await stillView(page, "two", `${what}, then Home`);
    sameView(followed, home, `${what}: the view is at the new sheet's whole, as Home shows it`);
    return followed;
  };
  const opened = await stillView(page, "two", "as the map opened");
  await showStories(page, ["three", "four", "five"]);
  const untouched = await whole("untouched, stories added");
  assert.ok(untouched.zoom < opened.zoom * 0.8, `the untouched view drew back to hold the taller sheet (${opened.zoom} to ${untouched.zoom})`);
  assert.ok(await page.evaluate(() => (window as unknown as { __controls: Controls }).__controls.stop({ target: { kind: "core" }, duration: 0 })), "the stop at the whole map was taken");
  await stillView(page, "two", "stopped at the whole map");
  await showStories(page, []);
  const stopped = await whole("stopped at the whole map, stories removed");
  assert.ok(stopped.zoom > untouched.zoom * 1.25, `the stopped view drew in to the shorter sheet (${untouched.zoom} to ${stopped.zoom})`);
});
