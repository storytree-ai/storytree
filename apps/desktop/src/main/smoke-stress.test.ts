import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "@storytree/library";

import { drewText, pageState, stressWindow, windowSteps } from "./smoke-stress.js";

type AnnotatedTree = Awaited<ReturnType<Library["projectTree"]>>;

function pageWindow(script: string[], passes: Array<{ loading: boolean; state?: unknown }>) {
  let pass = -1;
  return {
    passes: () => pass + 1,
    window: {
      webContents: {
        isLoading: () => passes[Math.min(++pass, passes.length - 1)]!.loading,
        executeJavaScript: async (code: string) => {
          script.push(code);
          return passes[Math.min(pass, passes.length - 1)]!.state;
        },
      },
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("1.30 · the smoke check's stress closes the window, reopens it, closes it while it loads, and leaves one loading for the quit", async () => {
  const steps: string[] = [];
  let opened = 0;
  const last = await stressWindow("first", 2, {
    open: () => { const name = `w${++opened}`; steps.push(`open ${name}`); return name; },
    loaded: async (window) => { steps.push(`loaded ${window}`); },
    close: async (window) => { steps.push(`close ${window}`); },
    log: () => {},
  });
  assert.deepEqual(steps, [
    "close first", "open w1", "close w1", "open w2", "loaded w2",
    "close w2", "open w3", "close w3", "open w4", "loaded w4",
    "close w4", "open w5",
  ]);
  assert.equal(last, "w5", "the last window is left loading, for the quit to land during its load");
});

test("1.30 · with no rounds asked the stress touches nothing", async () => {
  const touched: string[] = [];
  const last = await stressWindow("first", 0, {
    open: () => { touched.push("open"); return "x"; },
    loaded: async () => { touched.push("loaded"); },
    close: async () => { touched.push("close"); },
    log: () => {},
  });
  assert.equal(last, "first");
  assert.deepEqual(touched, []);
});

test("1.30 · the stress's window steps open the window again through the app's reopening, and never touch a destroyed window", async () => {
  const touched: string[] = [];
  const fake = (name: string, destroyed = false) => {
    const window = {
      destroyed,
      isDestroyed: () => window.destroyed,
      once: (_event: "closed", listener: () => void) => { window.closed = listener; },
      closed: undefined as undefined | (() => void),
      close: () => {
        if (window.destroyed) throw new TypeError("Object has been destroyed");
        touched.push(`close ${name}`);
        window.destroyed = true;
        window.closed?.();
      },
    };
    return window;
  };
  const gone = fake("gone", true);
  const live = fake("live");
  let all = [gone];
  const steps = windowSteps({
    windows: () => all,
    reopen: () => { touched.push("reopen"); all = [gone, live]; },
    loaded: async (window) => { touched.push(`loaded ${window === live ? "live" : "gone"}`); },
    log: () => {},
  });
  await steps.close(gone);
  await steps.loaded(gone);
  assert.equal(steps.open(), live, "the window opened is the one still alive");
  await steps.loaded(live);
  await steps.close(live);
  assert.deepEqual(touched, ["reopen", "loaded live", "close live"]);

  all = [gone];
  const none = windowSteps({ windows: () => all, reopen: () => {}, loaded: async () => {}, log: () => {} });
  assert.throws(() => none.open(), /did not open again/);
});

test("1.30 · the smoke check's page wait answers the page's state at once when it is not loading, reading it from the page's body", async () => {
  const script: string[] = [];
  const { window } = pageWindow(script, [{ loading: false, state: "ready" }]);
  assert.equal(await pageState(window), "ready");
  assert.deepEqual(script, ["document.body?.dataset.state ?? 'loading'"]);

  const failed = pageWindow([], [{ loading: false, state: "error" }]);
  assert.equal(await pageState(failed.window), "error", "a failed page is an answer too, not a reason to keep waiting");
});

test("1.30 · the smoke check's page wait asks the page nothing while it loads, and looks again every 100 ms until the page leaves its loading state", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const script: string[] = [];
  const { window, passes } = pageWindow(script, [
    { loading: true },
    { loading: false, state: "loading" },
    { loading: false, state: 7 },
  ]);
  let answer: string | undefined;
  void pageState(window).then((state) => { answer = state; });
  await flush();
  assert.equal(passes(), 1);
  assert.equal(script.length, 0, "a loading page is not asked");
  t.mock.timers.tick(99);
  await flush();
  assert.equal(passes(), 1, "the wait is 100 ms, not less");
  t.mock.timers.tick(1);
  await flush();
  assert.equal(passes(), 2);
  assert.equal(script.length, 1);
  assert.equal(answer, undefined, "a page whose body still says loading is waited on again");
  t.mock.timers.tick(100);
  await flush();
  assert.equal(passes(), 3);
  assert.equal(answer, "7", "the page's answer comes back as text");
});

test("1.30 · the smoke check's drew line names the surface the page drew, every story by title and the capabilities counted across all of them", () => {
  const tree = {
    stories: [
      { title: "Alpha", capabilities: [{}, {}, {}] },
      { title: "Beta", capabilities: [{}] },
      { title: "Gamma", capabilities: [] },
    ],
  } as unknown as AnnotatedTree;
  assert.equal(
    drewText(tree, JSON.stringify({ surface: "forest" })),
    'the forest drew story "Alpha", story "Beta", story "Gamma" and all 4 capabilities',
  );
  assert.equal(
    drewText(tree, undefined),
    'the surface drew story "Alpha", story "Beta", story "Gamma" and all 4 capabilities',
    "a page that reported nothing drew the surface by its plain name",
  );
  assert.equal(drewText(tree, "{}"), 'the surface drew story "Alpha", story "Beta", story "Gamma" and all 4 capabilities');
  assert.equal(drewText({ stories: [] } as unknown as AnnotatedTree, JSON.stringify({ surface: "map" })), "the map drew  and all 0 capabilities");
});
