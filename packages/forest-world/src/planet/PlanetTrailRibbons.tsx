import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, PerspectiveCamera, ShaderMaterial, Vector3, type Camera, type Mesh, type Object3D } from 'three';
import { usePlanetGrowth } from './PlanetGrowth.js';
import { advanceLaneClock, LANE_DASH, laneDrawn, laneScale, laneDrawSeconds, laneHead, laneHeads, laneProgress, laneShown, restShown, SEA_LANE, type LaneRoute, type RestStretch } from './lanes.js';

export function laneRibbon(route: { points: Vector3[]; widths: readonly number[] }, lift = 0): BufferGeometry {
  const position: number[] = [], sideways: number[] = [], along: number[] = [], index: number[] = [];
  let distance = 0;
  for (let i = 0; i < route.points.length; i++) {
    if (i) distance += route.points[i]!.distanceTo(route.points[i - 1]!);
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
    uniforms: { uColour: { value: new Color(colour) }, uOpacity: { value: opacity }, uDrawn: { value: -1 }, uHead: { value: 0 }, uScale: { value: 1 },
      uTail: { value: LANE_HEAD.tail }, uWiden: { value: LANE_HEAD.widen },
      uTint: { value: new Color(LANE_HEAD.tint) }, uMix: { value: LANE_HEAD.mix } },
    vertexShader: `attribute float along; attribute vec3 sideways;
uniform float uDrawn; uniform float uHead; uniform float uTail; uniform float uWiden; uniform float uScale;
varying float vAlong;
void main() {
  float head = uHead * (1.0 - smoothstep(0.0, uTail * 0.4, abs(uDrawn - along)));
  vAlong = along;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + sideways * (uScale - 1.0 + uScale * uWiden * head), 1.0);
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

export function drawLane(material: ShaderMaterial, progress: number, head: number, length: number, scale = 1): void {
  material.uniforms.uDrawn!.value = progress > 0 ? progress * length : -1;
  material.uniforms.uHead!.value = head;
  material.uniforms.uScale!.value = scale;
}

export function laneDashes(stretches: readonly RestStretch[], lift = 0.08): BufferGeometry {
  const position: number[] = [], sideways: number[] = [], along: number[] = [], length: number[] = [], index: number[] = [];
  for (const stretch of stretches) {
    const first = position.length / 3;
    stretch.points.forEach((point, i) => {
      const radial = point.clone().normalize(), p = point.clone().addScaledVector(radial, lift);
      const tangent = stretch.points[Math.min(stretch.points.length - 1, i + 1)]!.clone().sub(stretch.points[Math.max(0, i - 1)]!);
      const side = radial.clone().cross(tangent).normalize().multiplyScalar(stretch.width / 2);
      for (const sign of [-1, 1]) {
        position.push(...p.clone().addScaledVector(side, sign).toArray());
        sideways.push(...side.clone().multiplyScalar(sign).toArray());
        along.push(stretch.along[i]!);
        length.push(stretch.length);
      }
      const v = first + 2 * i;
      if (i) index.push(v - 2, v - 1, v, v - 1, v + 1, v);
    });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('sideways', new Float32BufferAttribute(sideways, 3));
  geometry.setAttribute('along', new Float32BufferAttribute(along, 1));
  geometry.setAttribute('length', new Float32BufferAttribute(length, 1));
  geometry.setAttribute('shown', new Float32BufferAttribute(new Array<number>(position.length / 3).fill(1), 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export function laneDashMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uColour: { value: new Color(SEA_LANE) }, uOpacity: { value: LANE_DASH.opacity }, uScale: { value: 1 },
      uDash: { value: LANE_DASH.dash }, uGap: { value: LANE_DASH.gap } },
    vertexShader: `attribute float along; attribute float length; attribute float shown; attribute vec3 sideways;
uniform float uScale;
varying float vAlong; varying float vLength; varying float vShown;
void main() {
  vAlong = along;
  vLength = length;
  vShown = shown;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + sideways * (uScale - 1.0), 1.0);
}`,
    fragmentShader: `uniform vec3 uColour; uniform float uOpacity; uniform float uScale; uniform float uDash; uniform float uGap;
varying float vAlong; varying float vLength; varying float vShown;
void main() {
  float dash = uDash * uScale, gap = uGap * uScale, start = gap * 0.5;
  if (vShown < 0.5 || vAlong < start || vAlong > vLength - start || mod(vAlong - start, dash + gap) >= dash) discard;
  gl_FragColor = vec4(uColour, uOpacity);
}`,
    transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
}

export function drawDashes(material: ShaderMaterial, geometry: BufferGeometry, stretches: readonly RestStretch[], selected: boolean, island: (story: string) => number, scale = 1): boolean {
  material.uniforms.uOpacity!.value = LANE_DASH.opacity * (selected ? LANE_DASH.dim : 1);
  material.uniforms.uScale!.value = scale;
  const shown = geometry.getAttribute('shown') as Float32BufferAttribute;
  let at = 0, changed = false;
  for (const stretch of stretches) {
    const value = restShown(stretch, island) ? 1 : 0;
    for (let i = 0; i < stretch.points.length * 2; i++, at++) if (shown.getX(at) !== value) { shown.setX(at, value); changed = true; }
  }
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
  const dashes = useMemo(() => ({ geometry: laneDashes(stretches), material: laneDashMaterial() }), [stretches]);
  useEffect(() => () => { dashes.geometry.dispose(); dashes.material.dispose(); }, [dashes]);
  const { invalidate } = useThree();
  const growth = usePlanetGrowth();
  const mesh = useRef<Mesh>(null);
  drawDashes(dashes.material, dashes.geometry, stretches, selected, growth.island, scale.current);
  useEffect(() => { invalidate(); }, [dashes, selected, invalidate]);
  useFrame(({ camera, size }) => {
    if (mesh.current) scale.current = laneScale(worldPerPixel(mesh.current, dashes.geometry, camera, size.height));
    if (drawDashes(dashes.material, dashes.geometry, stretches, selected, growth.island, scale.current)) invalidate();
  });
  return <group name="pathways:rest-lanes" userData={{ stretches: stretches.length }}>
    <mesh ref={mesh} name="lane-dashes" geometry={dashes.geometry} material={dashes.material} raycast={ignoreRay} renderOrder={1} />
  </group>;
}

const ignoreRay = () => {};

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function SelectionLanes({ routes, scale }: { routes: readonly LaneRoute[]; scale: { readonly current: number } }) {
  const key = routes.map(lane => `${lane.colour}:${lane.dir}:${lane.from}->${lane.to}`).sort().join('\n');
  const animation = useRef({ key, elapsed: 0, started: false, reduced: reducedMotion() });
  if (animation.current.key !== key) animation.current = { key, elapsed: 0, started: false, reduced: reducedMotion() };
  const lanes = useMemo(() => {
    const heads = laneHeads(routes);
    return routes.map((lane, i) => ({ lane, seconds: laneDrawSeconds(lane.length), heads: heads[i]!,
      strip: { geometry: laneRibbon(lane, 0.12), material: laneMaterial(lane.colour, 1) } }));
  }, [routes]);
  useEffect(() => () => lanes.forEach(({ strip }) => { strip.geometry.dispose(); strip.material.dispose(); }), [lanes]);
  const { invalidate } = useThree();
  useEffect(() => { invalidate(); }, [lanes, invalidate]);
  const growth = usePlanetGrowth();
  const draw = (elapsed: number, reduced: boolean) => {
    for (const { lane, strip, seconds, heads } of lanes) {
      const head = laneShown(lane, growth.island) ? laneHead(elapsed, lane.length, heads, reduced) : 0;
      drawLane(strip.material, laneDrawn(lane, growth.island, elapsed, seconds, reduced), head, lane.length, scale.current);
    }
  };
  draw(animation.current.elapsed, animation.current.reduced);
  useFrame((_, delta) => {
    const state = animation.current;
    if (state.started) state.elapsed = advanceLaneClock(state.elapsed, delta);
    state.started = true;
    draw(state.elapsed, state.reduced);
    let drawing = false;
    for (const { lane, seconds, heads } of lanes) {
      drawing ||= laneProgress(state.elapsed, seconds, state.reduced) < 1 || laneHead(state.elapsed, lane.length, heads, state.reduced) > 0;
    }
    if (drawing) invalidate();
  });
  return <group name="pathways:selection-lanes" userData={{ lanes: lanes.map(({ lane, seconds, heads }) =>
    ({ from: lane.from, to: lane.to, dir: lane.dir, length: lane.length, seconds, heads })) }}>
    {lanes.map(({ lane, strip }) => <mesh key={`${lane.dir}:${lane.from}->${lane.to}`}
      name={`lane:${lane.dir}:${lane.from}->${lane.to}`} geometry={strip.geometry} material={strip.material}
      raycast={ignoreRay} renderOrder={2} userData={{ from: lane.from, to: lane.to, dir: lane.dir, length: lane.length, ...lane.typeOnly ? { typeOnly: true } : {} }} />)}
  </group>;
}
