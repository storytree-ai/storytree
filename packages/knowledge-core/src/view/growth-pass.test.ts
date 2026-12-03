import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { advance, createRoot, extend, flushSync } from "@react-three/fiber";
import * as THREE from "three";
import type { Mesh } from "three";
import { knowledge, sheetPoints, underShelves } from "@storytree/knowledge-core";
import { History } from "../testing/changes.js";

Object.assign(globalThis, { React });
extend(THREE as never);
const { GlobePoints } = await import("./globe-points.js");

const canvas = { width: 100, height: 100, style: {}, addEventListener() {}, removeEventListener() {}, getRootNode() { return this; } } as unknown as HTMLCanvasElement;
const renderer = {
  render() {}, setSize() {}, setPixelRatio() {}, dispose() {}, domElement: canvas, xr: { addEventListener() {}, enabled: false, setPoseTarget() {} },
  shadowMap: {}, outputColorSpace: "srgb", setClearAlpha() {}, setClearColor() {}, info: {}, getPixelRatio: () => 1, getSize() {}, capabilities: {}, extensions: {}, forceContextLoss() {},
} as never;

test("1.9 with the globe's growth, a note's dot is hidden until the replay reaches its recorded date, grows in over 0.4 s from the floor, and stands full size after", async () => {
  const history = new History().decision("d1").decision("d2").decision("d3");
  const known = knowledge(history.changes);
  const floor = { x: -150, y: -150, width: 300, height: 300 };
  const { points } = sheetPoints(underShelves(history.changes, known), { shelfAt: () => undefined, floor, depthStep: 7 }, known.notes);
  const first = Date.parse(history.changes[0]!.record.createdAt);
  let now = 0;
  const growth = { now: () => now, moment: (date: string) => (Date.parse(date) - first) / 1000 };
  const radius = 40, sizes = new Map([["d1", 0.02], ["d2", 0.04], ["d3", 0.06]]);
  const root = createRoot(canvas);
  await root.configure({ gl: renderer, frameloop: "never", size: { width: 100, height: 100, top: 0, left: 0 }, dpr: 1 });
  const store = flushSync(() => root.render(createElement(GlobePoints, { points, radius, notes: known.notes, sizes, growth })));
  const dot = (id: string): Mesh => store.getState().scene.getObjectByName(`knowledge-point:${id}`) as Mesh;
  const frameAt = (seconds: number) => { now = seconds; advance(seconds * 1000); };
  try {
    frameAt(0.5);
    assert.deepEqual(["d1", "d2", "d3"].map(id => dot(id).visible), [true, false, false], "only the note recorded by now shows");
    assert.equal(dot("d1").scale.x, radius * 0.02, "a grown-in dot stands at its note's size");
    assert.equal(dot("d2").scale.x, 0.001 * radius * 0.04, "a dot not yet reached is held at the floor, in its own size");
    assert.equal(dot("d3").scale.x, 0.001 * radius * 0.06);

    frameAt(1.2);
    assert.equal(dot("d2").visible, true);
    assert.ok(Math.abs(dot("d2").scale.x - 0.5 * radius * 0.04) < 1e-9, "half-way through its beat, half its size");
    assert.equal(dot("d3").visible, false);

    frameAt(3);
    assert.deepEqual(["d1", "d2", "d3"].map(id => dot(id).visible), [true, true, true]);
    assert.deepEqual(["d1", "d2", "d3"].map(id => dot(id).scale.x), [radius * 0.02, radius * 0.04, radius * 0.06], "every dot full size once the replay is past");
  } finally {
    root.unmount();
  }
});
