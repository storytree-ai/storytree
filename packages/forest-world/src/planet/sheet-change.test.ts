import assert from 'node:assert/strict';
import path from 'node:path';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { waitUntil } from '@storytree/test-waits';
import { SHEET_RADIUS } from './PlanetWorldCanvas.tsx';

const FORCE_EXIT_AFTER_MS = 5000;

after(() => { setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref(); });

async function canvasBundle(): Promise<string> {
  const entry = `import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlanetWorldCanvas, sheetEyeZoom, sheetSpot } from ${JSON.stringify(path.join(import.meta.dirname, 'PlanetWorldCanvas.tsx'))};
    import { PLATE_CLEARANCE } from ${JSON.stringify(path.join(import.meta.dirname, '../layout/index.ts'))};
    const island = { story: 'a', title: 'a', x: 0, z: 0, key: 'a', trees: [{ capability: 'a1', form: 'green', status: 'healthy', contracts: 1, x: 0, z: 0, scale: 1, turn: 0 }] };
    const scene = { islands: [island], links: [] }, spots = new Map([['a', sheetSpot({ x: 60, y: 0 })]]);
    const root = createRoot(document.querySelector('#globe'));
    globalThis.__storytreeCaptureGlobe = get => { globalThis.__globe = get; };
    globalThis.__show = (width, height, framing) => root.render(createElement(PlanetWorldCanvas, { scene, spots, radius: ${SHEET_RADIUS}, sheet: { width, height }, framing }));
    globalThis.__eye = () => {
      const state = globalThis.__globe(), { camera, size } = state, pane = state.scene.getObjectByName('sheet:pane');
      const distance = camera.position.length() - ${SHEET_RADIUS} - PLATE_CLEARANCE;
      return { zoom: sheetEyeZoom(camera, size), near: camera.near, far: camera.far, distance, sheet: pane && [pane.geometry.parameters.width, pane.geometry.parameters.height] };
    };`;
  const result = await build({
    stdin: { contents: entry, resolveDir: import.meta.dirname, loader: 'js' }, bundle: true, write: false, format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return result.outputFiles[0]!.text;
}

type Eye = { zoom: number; near: number; far: number; distance: number; sheet: [number, number] | undefined };

test('3.29 · the glass sheet growing or shrinking leaves the eye at the zoom the wheel left it, its depth range following the new sheet, until a new framing is given', { timeout: 120_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  await page.setContent('<div id="globe" style="position:fixed;inset:0"></div>');
  await page.addScriptTag({ content: await canvasBundle() });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const eye = () => page.evaluate(() => (window as unknown as { __eye(): Eye }).__eye());
  const show = async (width: number, height: number, framing: number) => {
    await page.evaluate(([width, height, framing]) => (window as unknown as { __show(width: number, height: number, framing: number): void }).__show(width, height, framing), [width, height, framing] as const);
    await waitUntil(() => page.evaluate(([width, height]) => {
      const { __globe: globe, __eye: eye } = window as unknown as { __globe?: () => unknown; __eye(): Eye };
      const sheet = globe === undefined ? undefined : eye().sheet;
      return sheet?.[0] === width && sheet[1] === height;
    }, [width, height] as const), 60_000, `the canvas to draw a ${width} by ${height} sheet`);
    for (let at = 0; at < 3; at++) await frame();
    return eye();
  };
  const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= expected * 0.001, `${what}: ${expected}, not ${actual}`);

  const given = 0.00075;
  close((await show(260, 160, given)).zoom, 2, 'the eye opens at the zoom its framing gives');
  await page.mouse.move(400, 300);
  for (let step = 0; step < 6; step++) { await page.mouse.wheel(0, -240); await frame(); }
  const wheeled = await eye();
  assert.ok(wheeled.zoom > 2.4, `the wheel drew the eye in from 2, to ${wheeled.zoom}`);

  for (const [width, height, what] of [[2600, 1600, 'the sheet grown'], [260, 900, 'the sheet grown taller alone and shrunk narrower'], [130, 80, 'the sheet shrunk']] as const) {
    const now = await show(width, height, given);
    close(now.zoom, wheeled.zoom, `${what}: the eye stays at the wheel's zoom`);
    close(now.far - now.distance, Math.hypot(width, height), `${what}: the depth range reaches the new sheet's diagonal past the eye's focus`);
  }

  close((await show(130, 80, 0.0003)).zoom, 5, 'a new framing still takes effect');
});
