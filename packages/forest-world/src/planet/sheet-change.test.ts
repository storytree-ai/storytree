import assert from 'node:assert/strict';
import path from 'node:path';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import { chromium, type Browser, type BrowserServer, type Page } from 'playwright-core';
import { waitUntil } from '@storytree/test-waits';
import { SHEET_RADIUS } from './PlanetWorldCanvas.tsx';

const FORCE_EXIT_AFTER_MS = 5000;

let server: Promise<BrowserServer> | undefined;
let launched: Promise<Browser> | undefined;
after(async () => {
  setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref();
  (await launched)?.close().catch(() => {});
  (await server)?.process().kill('SIGKILL');
});

async function canvasBundle(): Promise<string> {
  const entry = `import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { Quaternion, Vector3 } from 'three';
    import { PlanetWorldCanvas, sheetEyeZoom, sheetSpot, SHEET_TILT, SHIPPED_ELEVATION_DEG } from ${JSON.stringify(path.join(import.meta.dirname, 'PlanetWorldCanvas.tsx'))};
    import { PLATE_CLEARANCE } from ${JSON.stringify(path.join(import.meta.dirname, '../layout/index.ts'))};
    const island = { story: 'a', title: 'a', x: 0, z: 0, key: 'a', trees: [{ capability: 'a1', form: 'green', status: 'healthy', contracts: 1, x: 0, z: 0, scale: 1, turn: 0 }] };
    const scene = { islands: [island], links: [] }, spots = new Map([['a', sheetSpot({ x: 60, y: 0 })]]);
    const root = createRoot(document.querySelector('#globe'));
    globalThis.__storytreeCaptureGlobe = get => { globalThis.__globe = get; };
    const elevation = SHIPPED_ELEVATION_DEG * Math.PI / 180, reach = ${SHEET_RADIUS} + PLATE_CLEARANCE;
    const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), SHEET_TILT - elevation);
    const offset = new Vector3(0, Math.sin(elevation), Math.cos(elevation)).multiplyScalar(reach).sub(new Vector3(0, 0, reach).applyQuaternion(turn)).toArray();
    globalThis.__show = (width, height, framing, follows) => root.render(createElement(PlanetWorldCanvas, { scene, spots, radius: ${SHEET_RADIUS}, sheet: { width, height }, framing,
      floor: follows ? () => framing * width / 260 : undefined, rotation: turn.toArray(), offset }));
    globalThis.__wheels = 0;
    addEventListener('wheel', () => { globalThis.__wheels++; }, { capture: true, passive: true });
    globalThis.__eye = () => {
      const state = globalThis.__globe(), { camera, size } = state, pane = state.scene.getObjectByName('sheet:pane');
      state.scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      const corners = pane && pane.geometry.getAttribute('position'), point = new Vector3();
      const depths = pane ? Array.from({ length: corners.count }, (_, i) => -point.fromBufferAttribute(corners, i).applyMatrix4(pane.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z) : [];
      return { zoom: sheetEyeZoom(camera, size), near: camera.near, far: camera.far, nearest: Math.min(...depths), farthest: Math.max(...depths), sheet: pane && [pane.geometry.parameters.width, pane.geometry.parameters.height] };
    };`;
  const result = await build({
    stdin: { contents: entry, resolveDir: import.meta.dirname, loader: 'js' }, bundle: true, write: false, format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return result.outputFiles[0]!.text;
}

type Eye = { zoom: number; near: number; far: number; nearest: number; farthest: number; sheet: [number, number] | undefined };

async function openedCanvas() {
  server ??= chromium.launchServer({ channel: 'chrome', headless: true });
  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));
  const page: Page = await (await launched).newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  await page.setContent('<div id="globe" style="position:fixed;inset:0"></div>');
  await page.addScriptTag({ content: await canvasBundle() });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const eye = () => page.evaluate(() => (window as unknown as { __eye(): Eye }).__eye());
  const settledEye = async () => { for (let at = 0; at < 3; at++) await frame(); return eye(); };
  const show = async (width: number, height: number, framing: number, follows = false) => {
    await page.evaluate(([width, height, framing, follows]) => (window as unknown as { __show(width: number, height: number, framing: number, follows: boolean): void }).__show(width, height, framing, follows), [width, height, framing, follows] as const);
    await waitUntil(() => page.evaluate(([width, height]) => {
      const { __globe: globe, __eye: eye } = window as unknown as { __globe?: () => unknown; __eye(): Eye };
      const sheet = globe === undefined ? undefined : eye().sheet;
      return sheet?.[0] === width && sheet[1] === height;
    }, [width, height] as const), 60_000, `the canvas to draw a ${width} by ${height} sheet`);
    return settledEye();
  };
  let sent = 0;
  const wheel = async (deltaY: number, notches: number) => {
    await page.mouse.move(400, 300);
    for (let notch = 0; notch < notches; notch++) { await page.mouse.wheel(0, deltaY); await frame(); }
    sent += notches;
    await waitUntil(() => page.evaluate(sent => (window as unknown as { __wheels: number }).__wheels >= sent, sent), 20_000, `the page to be given ${sent} wheel notches`);
    return settledEye();
  };
  return { show, wheel };
}

const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= expected * 0.001, `${what}: ${expected}, not ${actual}`);

test('3.29 · the glass sheet growing or shrinking leaves the eye at the zoom the wheel left it, the whole new sheet inside its depth range, until a new framing is given', { timeout: 120_000 }, async () => {
  const { show, wheel } = await openedCanvas();
  const given = 0.003;
  close((await show(260, 160, given)).zoom, 0.5, 'the eye opens at the zoom its framing gives');
  const wheeled = await wheel(-240, 6);
  assert.ok(wheeled.zoom > 0.6, `the wheel drew the eye in from 0.5, to ${wheeled.zoom}`);

  for (const [width, height, what] of [[2600, 1600, 'the sheet grown'], [260, 900, 'the sheet grown taller alone and shrunk narrower'], [130, 80, 'the sheet shrunk']] as const) {
    const now = await show(width, height, given);
    close(now.zoom, wheeled.zoom, `${what}: the eye stays at the wheel's zoom`);
    assert.ok(now.near <= now.nearest && now.farthest <= now.far, `${what}: the sheet, from ${now.nearest} to ${now.farthest} deep, lies inside the eye's depth range, ${now.near} to ${now.far}`);
  }

  close((await show(130, 80, 0.0003)).zoom, 5, 'a new framing still takes effect');
});

test("3.29 · with a host whose furthest-out wheel limit follows the sheet, a smaller sheet leaves a wheeled-out eye at its zoom, the wheel still drawing it in, and once in it draws out no further than the new sheet's limit", { timeout: 120_000 }, async () => {
  const { show, wheel } = await openedCanvas();
  const given = 0.00075;
  close((await show(2600, 1600, given, true)).zoom, 2, 'the eye opens at the zoom its framing gives');
  const furthest = (await wheel(240, 80)).zoom;
  close(furthest, 0.1, "the wheel draws the eye out as far as the large sheet's limit");

  close((await show(520, 320, given, true)).zoom, furthest, 'the sheet shrunk: the eye stays at the zoom the wheel left it');
  close((await wheel(240, 1)).zoom, furthest, 'a wheel out then takes it no further, and does not pull it in');
  const nearer = (await wheel(-240, 1)).zoom;
  assert.ok(nearer > furthest * 1.03 && nearer < furthest * 1.1, `a notch in draws the eye in by a notch from ${furthest}, not to ${nearer}`);
  const within = (await wheel(-240, 60)).zoom;
  assert.ok(within > 1, `the wheel drew the eye in past the new limit, to ${within}`);
  close((await wheel(240, 80)).zoom, 0.5, "having come in, the wheel draws the eye out no further than the new sheet's limit");
});
