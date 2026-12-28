import assert from "node:assert/strict";
import path from "node:path";
import { waitUntil } from "@storytree/test-waits";
import { mapBundle } from "./map-bundle.js";

export const MAP_TITLE = "3.900 the map draws both islands, in their health's colour, inside the window";
export const MAP_VIEWPORT = { width: 800, height: 600 };

export async function openMap(page: any): Promise<void> {
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addStyleTag({ path: path.join(import.meta.dirname, "../../map-renderer/src/map/styles.css") });
  await page.addScriptTag({ content: await mapBundle(true) });
  await page.waitForFunction(() => {
    const { __globe: globe, __nav: nav } = window as any;
    return nav !== undefined && globe !== undefined;
  }, undefined, { timeout: 30_000 });
  const built = () => page.evaluate(() => {
    const { __globe: globe, __renders: renders, __pending: pending } = window as any;
    const lands = ["one", "two"].map(story => globe.scene.getObjectByName(`planet:${story}`));
    const drawn = lands.map((island: any) => island?.getObjectByName("territory-land")?.uuid);
    const whole = lands.every((island: any) => island === undefined || (island.getObjectByName("territory-borders")?.geometry?.drawRange.count ?? Infinity) === Infinity);
    return pending === 0 && drawn.some((uuid: any) => uuid !== undefined) && whole ? JSON.stringify([renders, drawn]) : undefined;
  });
  let last: string | undefined, held = 0;
  await waitUntil(async () => { const now = await built(); held = now !== undefined && now === last ? held + 1 : 0; last = now; return held >= 5; }, 30_000, "the map to stop rendering");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

export async function mapCase(page: any): Promise<void> {
  await openMap(page);
  const seen = await page.evaluate(() => {
    const { scene, camera } = (window as any).__globe;
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    return ["one", "two"].map(story => {
      const island = scene.getObjectByName(`planet:${story}`), land = island?.getObjectByName("territory-land");
      if (land === undefined) return { story, drawn: false, fills: [], inside: false };
      const fills = new Set<string>();
      land.traverseVisible((part: any) => { if (part.isMesh && part.material?.color) fills.add(`#${part.material.color.getHexString()}`); });
      const V = camera.position.constructor, points: any[] = [];
      land.traverse((part: any) => {
        const at = part.isMesh ? part.geometry?.attributes?.position : undefined;
        for (let i = 0; at !== undefined && i < at.count; i++) points.push(part.localToWorld(new V(at.getX(i), at.getY(i), at.getZ(i))).project(camera));
      });
      return { story, drawn: true, fills: [...fills], inside: points.length > 0 && points.every(p => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1) };
    });
  });
  const said = JSON.stringify(seen);
  assert.deepEqual(seen.map((s: any) => s.drawn), [true, true], `both islands are drawn (${said})`);
  assert.ok(seen.every((s: any) => s.fills.includes("#97c459") && !s.fills.some((fill: string) => ["#e24b4a", "#f2d16b"].includes(fill))), `healthy land is green (${said})`);
  assert.deepEqual(seen.map((s: any) => s.inside), [true, true], `both islands are inside the window (${said})`);
  const shot: Buffer = await page.screenshot();
  const colours = await page.evaluate(async (data: string) => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data, found = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) found.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!);
    return found.size;
  }, shot.toString("base64"));
  assert.ok(colours > 20, `the picture is not blank (${colours} colours)`);
}
