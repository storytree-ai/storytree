import assert from "node:assert/strict";

import { test } from "@storytree/browser-pictures/runner";

import { openedOn } from "./testing/map-page.js";

const HEALTHY = "#97c459";
const UNHEALTHY = ["#e24b4a", "#f2d16b"];

interface Point { x: number; y: number }
interface Box { left: number; right: number; top: number; bottom: number }
interface Vector { x: number; y: number; z: number; clone(): Vector; add(other: Vector): Vector; divideScalar(by: number): Vector; project(camera: unknown): Vector }
interface Part {
  isMesh?: boolean;
  visible: boolean;
  parent: Part | null;
  material?: { color?: { getHexString(): string } };
  geometry?: { index: { count: number; getX(at: number): number } | null; attributes?: { position?: { count: number; getX(at: number): number; getY(at: number): number; getZ(at: number): number } } };
  getObjectByName(name: string): Part | undefined;
  traverse(visit: (part: Part) => void): void;
  traverseVisible(visit: (part: Part) => void): void;
  localToWorld(point: Vector): Vector;
}
interface Globe {
  scene: Part & { updateMatrixWorld(force: boolean): void };
  camera: { updateMatrixWorld(force: boolean): void; position: { constructor: new (x: number, y: number, z: number) => Vector } };
}

test.use({ viewport: { width: 800, height: 600 } });

test("3.133 · a project of two healthy stories opens in a real browser with both islands drawn, their land in the healthy colour, and the whole of each inside the window", async ({ page }) => {
  test.setTimeout(120_000);
  await openedOn(page);
  const islands = await page.evaluate(() => {
    const { scene, camera } = (window as unknown as { __globe: Globe }).__globe;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const frame = document.querySelector("#map canvas")!.getBoundingClientRect();
    const onWindow = (at: Point) => ({ x: frame.left + (at.x + 1) / 2 * frame.width, y: frame.top + (1 - at.y) / 2 * frame.height });
    const shown = (part: Part) => {
      for (let at: Part | null = part; at !== null; at = at.parent) if (!at.visible) return false;
      return true;
    };
    return ["one", "two"].map(story => {
      const land = scene.getObjectByName(`planet:${story}`)?.getObjectByName("territory-land");
      const fills = new Set<string>();
      const corners: Point[] = [];
      const middles: Point[] = [];
      if (land !== undefined && shown(land)) land.traverseVisible(part => {
        const at = part.isMesh ? part.geometry?.attributes?.position : undefined;
        if (at === undefined) return;
        if (part.material?.color) fills.add(`#${part.material.color.getHexString()}`);
        const vertex = (each: number) => part.localToWorld(new camera.position.constructor(at.getX(each), at.getY(each), at.getZ(each)));
        const index = part.geometry!.index;
        for (let first = 0; first + 2 < (index?.count ?? at.count); first += 3) {
          const [a, b, c] = [first, first + 1, first + 2].map(each => vertex(index === null ? each : index.getX(each))) as [Vector, Vector, Vector];
          corners.push(a.clone().project(camera), b.clone().project(camera), c.clone().project(camera));
          middles.push(a.add(b).add(c).divideScalar(3).project(camera));
        }
      });
      const outside = corners.filter(point => Math.abs(point.x) > 1 || Math.abs(point.y) > 1).length;
      const places = corners.map(onWindow);
      const own = { left: Math.min(...places.map(p => p.x)), right: Math.max(...places.map(p => p.x)), top: Math.min(...places.map(p => p.y)), bottom: Math.max(...places.map(p => p.y)) };
      return { story, drawn: corners.length > 0, fills: [...fills].sort(), outside, own, spots: middles.map(onWindow) };
    });
  });
  const said = JSON.stringify(islands.map(({ spots, ...island }) => ({ ...island, spots: spots.length })));
  assert.deepEqual(islands.map(island => island.drawn), [true, true], `both islands are drawn (${said})`);
  for (const island of islands) {
    assert.deepEqual(island.fills.filter(fill => fill === HEALTHY || UNHEALTHY.includes(fill)), [HEALTHY], `healthy land is in the healthy colour (${said})`);
  }
  assert.deepEqual(islands.map(island => island.outside), [0, 0], `both islands are wholly inside the window (${said})`);
  const [one, two] = islands.map(island => island.own) as [Box, Box];
  assert.ok(one.right < two.left || two.right < one.left || one.bottom < two.top || two.bottom < one.top, `each island has a part of the window to itself (${said})`);
  const picture = (await page.screenshot()).toString("base64");
  const painted = await page.evaluate(async ({ data, spots }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const scale = image.width / window.innerWidth;
    const green = ({ x, y }: Point) => {
      const [r, g, b] = context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data as unknown as [number, number, number];
      const most = Math.max(r, g, b), least = Math.min(r, g, b);
      if (most !== g || most - least < most / 4) return false;
      const hue = 60 * ((b - r) / (most - least) + 2);
      return hue >= 65 && hue <= 110;
    };
    return spots.map(own => own.filter(green).length / own.length);
  }, { data: picture, spots: islands.map(island => island.spots) });
  assert.ok(painted.every(share => share > 0.5), `each island's land is painted healthy green in its own part of the window (shares ${painted.join(" and ")}; ${said})`);
});
