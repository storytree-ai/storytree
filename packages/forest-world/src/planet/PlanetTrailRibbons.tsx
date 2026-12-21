import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, NotEqualStencilFunc, PerspectiveCamera, ReplaceStencilOp, ShaderMaterial, Vector3, type Camera, type Group, type Object3D } from 'three';
import { usePlanetGrowth } from './PlanetGrowth.js';
import { advanceLaneClock, LANE_REST, LANE_STRAND, laneDrawn, laneScale, laneDrawSeconds, laneHead, laneHeads, laneProgress, laneShown, restShown, SEA_LANE, strandPoints, type LaneRoute, type RestStretch } from '../layout/index.js';
import type { PlanetLanes } from '../layout/index.js';

export function laneRibbon(route: { points: Vector3[]; widths: readonly number[]; along?: readonly number[] }, lift = 0): BufferGeometry {
  const position: number[] = [], sideways: number[] = [], along: number[] = [], index: number[] = [];
  let distance = 0;
  for (let i = 0; i < route.points.length; i++) {
    distance = route.along?.[i] ?? distance + (i ? route.points[i]!.distanceTo(route.points[i - 1]!) : 0);
    const radial = route.points[i]!.clone().normalize(), p = route.points[i]!.clone().addScaledVector(radial, lift);
    const tangent = route.points[Math.min(route.points.length - 1, i + 1)]!.clone().sub(route.points[Math.max(0, i - 1)]!);
    const side = radial.clone().cross(tangent).normalize().multiplyScalar(route.widths[i]! / 2);
    for (const sign of [-1, 1]) {
      position.push(...p.clone().addScaledVector(side, sign).toArray());
      sideways.push(...side.clone().multiplyScalar(sign).toArray());
      along.push(distance);
    }
    if (i) index.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('sideways', new Float32BufferAttribute(sideways, 3));
  geometry.setAttribute('along', new Float32BufferAttribute(along, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export const LANE_HEAD = { tail: 34, widen: 0.2, tint: '#ffe2b0', mix: 0.55 } as const;

export function laneMaterial(colour: string, opacity: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uColour: { value: new Color(colour) }, uOpacity: { value: opacity }, uDrawn: { value: -1 }, uHead: { value: 0 }, uScale: { value: 1 }, uMin: { value: 0 },
      uTail: { value: LANE_HEAD.tail }, uWiden: { value: LANE_HEAD.widen },
      uTint: { value: new Color(LANE_HEAD.tint) }, uMix: { value: LANE_HEAD.mix } },
    vertexShader: `attribute float along; attribute vec3 sideways;
uniform float uDrawn; uniform float uHead; uniform float uTail; uniform float uWiden; uniform float uScale; uniform float uMin;
varying float vAlong;
void main() {
  float head = uHead * (1.0 - smoothstep(0.0, uTail * 0.4, abs(uDrawn - along)));
  vAlong = along;
  float reach = length(sideways) * uScale;
  float grow = reach > 0.0 ? max(1.0, 0.5 * uMin / reach) : 1.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + sideways * (uScale * grow - 1.0 + uScale * uWiden * head), 1.0);
}`,
    fragmentShader: `uniform vec3 uColour; uniform vec3 uTint; uniform float uMix; uniform float uOpacity; uniform float uDrawn; uniform float uHead; uniform float uTail;
varying float vAlong;
void main() {
  float behind = uDrawn - vAlong;
  if (behind < 0.0) discard;
  float head = uHead * (1.0 - smoothstep(0.0, uTail, behind));
  gl_FragColor = vec4(mix(uColour, uTint, uMix * head), uOpacity);
}`,
    transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

export function drawLane(material: ShaderMaterial, progress: number, head: number, length: number, scale = 1, worldPerPixel = 0): void {
  material.uniforms.uDrawn!.value = progress > 0 ? progress * length : -1;
  material.uniforms.uHead!.value = head;
  material.uniforms.uScale!.value = scale;
  material.uniforms.uMin!.value = LANE_STRAND.minPx * worldPerPixel;
}

const CAP_STEPS = 8;

export function laneRest(stretches: readonly RestStretch[], scale = 1, lift = 0.08): BufferGeometry {
  const position: number[] = [], sideways: number[] = [], index: number[] = [], counts: number[] = [];
  for (const stretch of stretches) {
    const before = position.length / 3, half = stretch.width * scale / 2, last = stretch.points.length - 1;
    const at = (i: number) => {
      const radial = stretch.points[i]!.clone().normalize();
      const tangent = stretch.points[Math.min(last, i + 1)]!.clone().sub(stretch.points[Math.max(0, i - 1)]!);
      return { p: stretch.points[i]!.clone().addScaledVector(radial, lift), radial, tangent };
    };
    const vertex = (p: Vector3, offset: Vector3) => {
      position.push(...p.clone().add(offset).toArray());
      sideways.push(...offset.toArray());
      return position.length / 3 - 1;
    };
    for (let i = 0; i <= last; i++) {
      const { p, radial, tangent } = at(i), side = radial.clone().cross(tangent).normalize().multiplyScalar(half);
      const left = vertex(p, side.clone().negate()), right = vertex(p, side);
      if (i) index.push(left - 2, right - 2, left, right - 2, right, left);
    }
    for (const end of [0, last]) {
      const { p, radial, tangent } = at(end), s = radial.clone().cross(tangent).normalize(), toward = s.clone().cross(radial);
      if (end === 0) toward.negate();
      const centre = vertex(p, new Vector3());
      let previous = -1;
      for (let j = 0; j <= CAP_STEPS; j++) {
        const phi = (j / CAP_STEPS - 0.5) * Math.PI;
        const next = vertex(p, toward.clone().multiplyScalar(Math.cos(phi) * half).addScaledVector(s, Math.sin(phi) * half));
        if (j) index.push(centre, previous, next);
        previous = next;
      }
    }
    counts.push(position.length / 3 - before);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('sideways', new Float32BufferAttribute(sideways, 3));
  geometry.setAttribute('shown', new Float32BufferAttribute(new Array<number>(position.length / 3).fill(1), 1));
  geometry.setIndex(index);
  geometry.userData.counts = counts;
  geometry.computeBoundingSphere();
  return geometry;
}

export function laneRestMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uColour: { value: new Color(SEA_LANE) }, uOpacity: { value: LANE_REST.opacity }, uScale: { value: 1 }, uMin: { value: 0 } },
    vertexShader: `attribute float shown; attribute vec3 sideways;
uniform float uMin;
varying float vShown;
void main() {
  vShown = shown;
  float reach = length(sideways);
  float grow = reach > 0.0 ? max(0.0, 0.5 * uMin / reach - 1.0) : 0.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + sideways * grow, 1.0);
}`,
    fragmentShader: `uniform vec3 uColour; uniform float uOpacity;
varying float vShown;
void main() {
  if (vShown < 0.5) discard;
  gl_FragColor = vec4(uColour, uOpacity);
}`,
    transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    stencilWrite: true, stencilRef: 1, stencilFunc: NotEqualStencilFunc, stencilZPass: ReplaceStencilOp,
  });
}

export function drawRest(material: ShaderMaterial, geometry: BufferGeometry, stretches: readonly RestStretch[], selected: boolean, island: (story: string) => number, scale = 1, worldPerPixel = 0): boolean {
  material.uniforms.uOpacity!.value = selected ? LANE_REST.dimmed : LANE_REST.opacity;
  material.uniforms.uScale!.value = scale;
  material.uniforms.uMin!.value = LANE_REST.minPx * worldPerPixel;
  const shown = geometry.getAttribute('shown') as Float32BufferAttribute, counts = geometry.userData.counts as number[];
  let at = 0, changed = false;
  stretches.forEach((stretch, s) => {
    const value = restShown(stretch, island) ? 1 : 0;
    for (let i = 0; i < counts[s]!; i++, at++) if (shown.getX(at) !== value) { shown.setX(at, value); changed = true; }
  });
  if (changed) shown.needsUpdate = true;
  return changed;
}

export function worldPerPixel(object: Object3D, geometry: BufferGeometry, camera: Camera, height: number): number {
  if (!(camera instanceof PerspectiveCamera) || geometry.boundingSphere === null || height <= 0) return 0;
  const centre = geometry.boundingSphere.center.clone().applyMatrix4(object.matrixWorld);
  const scale = new Vector3().setFromMatrixScale(object.matrixWorld).x || 1;
  return 2 * centre.distanceTo(camera.getWorldPosition(new Vector3())) * Math.tan(camera.fov * Math.PI / 360) / camera.zoom / height / scale;
}

export function RestLanes({ stretches, selected, scale }: { stretches: readonly RestStretch[]; selected: boolean; scale: { current: number } }) {
  const [step, setStep] = useState(scale.current);
  const geometry = useMemo(() => laneRest(stretches, step), [stretches, step]);
  const material = useMemo(laneRestMaterial, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  const { invalidate } = useThree();
  const growth = usePlanetGrowth();
  const group = useRef<Group>(null);
  const pixel = useRef(0);
  drawRest(material, geometry, stretches, selected, growth.island, step, pixel.current);
  useEffect(() => { invalidate(); }, [geometry, selected, invalidate]);
  useFrame(({ camera, size }) => {
    if (group.current && geometry.getAttribute('position').count > 0) {
      pixel.current = worldPerPixel(group.current, geometry, camera, size.height);
      scale.current = laneScale(pixel.current);
      if (scale.current !== step) setStep(scale.current);
    }
    if (drawRest(material, geometry, stretches, selected, growth.island, step, pixel.current)) invalidate();
  });
  return <group ref={group} name="pathways:rest-lanes" userData={{ stretches: stretches.length }}>
    <mesh name="lane-rest" geometry={geometry} material={material} raycast={ignoreRay} renderOrder={1} />
  </group>;
}

const ignoreRay = () => {};

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function SelectionLanes({ routes, plan, scale }: { routes: readonly LaneRoute[]; plan: Pick<PlanetLanes, 'segments'>; scale: { readonly current: number } }) {
  const key = routes.map(lane => `${lane.colour}:${lane.dir}:${lane.from}->${lane.to}`).sort().join('\n');
  const animation = useRef({ key, elapsed: 0, started: false, reduced: reducedMotion() });
  if (animation.current.key !== key) animation.current = { key, elapsed: 0, started: false, reduced: reducedMotion() };
  const [step, setStep] = useState(scale.current);
  const lanes = useMemo(() => {
    const heads = laneHeads(routes), strands = strandPoints(plan, routes, step);
    return routes.map((lane, i) => {
      const walk = [0];
      for (let k = 1; k < lane.points.length; k++) walk.push(walk[k - 1]! + lane.points[k]!.distanceTo(lane.points[k - 1]!));
      return { lane, seconds: laneDrawSeconds(lane.length), heads: heads[i]!,
        strip: { geometry: laneRibbon({ points: strands[i]!, widths: lane.widths, along: walk }, 0.12), material: laneMaterial(lane.colour, 1) } };
    });
  }, [routes, plan, step]);
  useEffect(() => () => lanes.forEach(({ strip }) => { strip.geometry.dispose(); strip.material.dispose(); }), [lanes]);
  const { invalidate } = useThree();
  useEffect(() => { invalidate(); }, [lanes, invalidate]);
  const growth = usePlanetGrowth();
  const group = useRef<Group>(null);
  const pixel = useRef(0);
  const draw = (elapsed: number, reduced: boolean) => {
    for (const { lane, strip, seconds, heads } of lanes) {
      const head = laneShown(lane, growth.island) ? laneHead(elapsed, lane.length, heads, reduced) : 0;
      drawLane(strip.material, laneDrawn(lane, growth.island, elapsed, seconds, reduced), head, lane.length, scale.current, pixel.current);
    }
  };
  draw(animation.current.elapsed, animation.current.reduced);
  useFrame(({ camera, size }, delta) => {
    const state = animation.current;
    if (scale.current !== step) setStep(scale.current);
    const first = lanes[0];
    if (group.current && first) pixel.current = worldPerPixel(group.current, first.strip.geometry, camera, size.height);
    if (state.started) state.elapsed = advanceLaneClock(state.elapsed, delta);
    state.started = true;
    draw(state.elapsed, state.reduced);
    let drawing = false;
    for (const { lane, seconds, heads } of lanes) {
      drawing ||= laneProgress(state.elapsed, seconds, state.reduced) < 1 || laneHead(state.elapsed, lane.length, heads, state.reduced) > 0;
    }
    if (drawing) invalidate();
  });
  return <group ref={group} name="pathways:selection-lanes" userData={{ lanes: lanes.map(({ lane, seconds, heads }) =>
    ({ from: lane.from, to: lane.to, dir: lane.dir, length: lane.length, seconds, heads, links: lane.links })) }}>
    {lanes.map(({ lane, strip }) => <mesh key={`${lane.dir}:${lane.from}->${lane.to}`}
      name={`lane:${lane.dir}:${lane.from}->${lane.to}`} geometry={strip.geometry} material={strip.material}
      raycast={ignoreRay} renderOrder={2} userData={{ from: lane.from, to: lane.to, dir: lane.dir, length: lane.length, links: lane.links, ...lane.typeOnly ? { typeOnly: true } : {} }} />)}
  </group>;
}
