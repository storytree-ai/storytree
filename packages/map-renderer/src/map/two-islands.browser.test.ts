import assert from "node:assert/strict";

import { test } from "@storytree/browser-pictures/runner";

import { openedOn } from "./testing/map-page.js";

const HEALTHY = "#97c459";
const UNHEALTHY = ["#e24b4a", "#f2d16b"];

interface Point { x: number; y: number }
interface Part {
  isMesh?: boolean;
  material?: { color?: { getHexString(): string } };
  geometry?: { attributes?: { position?: { count: number; getX(at: number): number; getY(at: number): number; getZ(at: number): number } } };
  getObjectByName(name: string): Part | undefined;
  traverse(visit: (part: Part) => void): void;
  traverseVisible(visit: (part: Part) => void): void;
  localToWorld(point: { project(camera: unknown): Point }): { project(camera: unknown): Point };
}
interface Globe {
  scene: Part & { updateMatrixWorld(force: boolean): void };
  camera: { updateMatrixWorld(force: boolean): void; position: { constructor: new (x: number, y: number, z: number) => { project(camera: unknown): Point } } };
}

test.use({ viewport: { width: 800, height: 600 } });

test("3.133 · a project of two healthy stories opens in a real browser with both islands drawn, their land in the healthy colour, and the whole of each inside the window", async ({ page }) => {
  test.setTimeout(120_000);
  await openedOn(page);
  const islands = await page.evaluate(() => {
    const { scene, camera } = (window as unknown as { __globe: Globe }).__globe;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    return ["one", "two"].map(story => {
      const land = scene.getObjectByName(`planet:${story}`)?.getObjectByName("territory-land");
      const fills = new Set<string>();
      const points: Point[] = [];
      land?.traverseVisible(part => { if (part.isMesh && part.material?.color) fills.add(`#${part.material.color.getHexString()}`); });
      land?.traverse(part => {
        const at = part.isMesh ? part.geometry?.attributes?.position : undefined;
        for (let each = 0; at !== undefined && each < at.count; each++) {
          points.push(part.localToWorld(new camera.position.constructor(at.getX(each), at.getY(each), at.getZ(each))).project(camera));
        }
      });
      const outside = points.filter(point => Math.abs(point.x) > 1 || Math.abs(point.y) > 1).length;
      return { story, drawn: land !== undefined && points.length > 0, fills: [...fills].sort(), outside };
    });
  });
  const said = JSON.stringify(islands);
  assert.deepEqual(islands.map(island => island.drawn), [true, true], `both islands are drawn (${said})`);
  for (const island of islands) {
    assert.deepEqual(island.fills.filter(fill => fill === HEALTHY || UNHEALTHY.includes(fill)), [HEALTHY], `healthy land is in the healthy colour (${said})`);
  }
  assert.deepEqual(islands.map(island => island.outside), [0, 0], `both islands are wholly inside the window (${said})`);
  const picture = (await page.screenshot()).toString("base64");
  const colours = await page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const found = new Set<number>();
    for (let at = 0; at < pixels.length; at += 4) found.add((pixels[at]! << 16) | (pixels[at + 1]! << 8) | pixels[at + 2]!);
    return found.size;
  }, picture);
  assert.ok(colours > 20, `the picture is not blank (${colours} colours)`);
});
