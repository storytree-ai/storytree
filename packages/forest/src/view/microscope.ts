import type { Microscope, ScopeLevel } from "../drill-down/microscope.js";
import { publishedIsland, subscribeIslands, type DrawnIsland } from "../territories/drawn-islands.js";
import { islandRoadsWhenRouted, knownIslandRoads, pageIslandRouter, subscribeRoads } from "../territories/island-roads.js";
import { innerRoadsAsk, keptPartSeeds, knownNestedLayout, nestedLayoutSteps, partCrossings, regionOf, type NestedLayout, type PartCrossing } from "../territories/nested-territories.js";
import { finished, landArea, type Coast, type Point, type TerritoryMap } from "../territories/territories.js";
import type { SceneParts } from "../render/scene-parts.js";
import { topCapability, topId } from "../render/top-parts.js";
import { capabilityPlates, globeName } from "./nameplates.js";
import { clipToConvex, landTriangles, PARKED_FILL, WORD_FILL } from "./territory-land.js";

export const SCOPE_RADIUS = 100;
const SIDES = 64;
const LAND: Coast = [Array.from({ length: SIDES }, (_, k) => ({ x: SCOPE_RADIUS * Math.cos((2 * Math.PI * k) / SIDES), z: SCOPE_RADIUS * Math.sin((2 * Math.PI * k) / SIDES) }))];

export function gateAt(k: number, n: number, radius = SCOPE_RADIUS): Point {
  const angle = -Math.PI / 2 + (2 * Math.PI * k) / Math.max(1, n);
  return { x: radius * Math.cos(angle), z: radius * Math.sin(angle) };
}

const laidOut = new Map<string, NestedLayout | undefined>();
const keyOf = (level: ScopeLevel) => JSON.stringify([level.children.map(({ id, lines }) => [id, lines]), level.roads, level.gates.map(({ reaches }) => reaches)]);

type Whole = { readonly layout: NestedLayout; readonly roads: DrawnIsland["roads"] };
type Shape = { readonly parts: SceneParts | undefined; readonly region: Coast; readonly crossings: readonly PartCrossing[]; readonly whole?: Whole; readonly flat?: true };
const shapes = new WeakMap<DrawnIsland, Map<string, Shape | undefined>>();

function wholeShape(story: string, island: DrawnIsland): Shape | undefined {
  const region = island.map.coast ?? [];
  if (region.length === 0 || !(landArea(region) > 0)) return undefined;
  const plain = (id: string) => topCapability(story, id);
  const plainLink = (link: string) => link.split("->").map(plain).join("->");
  const map = { ...island.map, territories: island.map.territories.map((t) => (t.capability === undefined || plain(t.capability) === t.capability ? t : { ...t, capability: plain(t.capability) })) };
  const roads = { ...island.roads, segments: island.roads.segments.map((segment) => ({ ...segment, links: segment.links.map(plainLink) })) };
  const crossings = island.docks.map((dock) => ({ ...dock, links: dock.links.map(plainLink) }));
  return { parts: undefined, region, crossings, whole: { layout: { centre: { x: 0, z: 0 }, map, seeds: undefined }, roads } };
}

const beneath = new WeakMap<TerritoryMap, Map<string, Shape | undefined>>();

function knownLayout(level: ScopeLevel, scope: Microscope | undefined): NestedLayout | undefined {
  if (level.children.length === 0) return undefined;
  const shape = shapeOf(level, scope);
  if (shape?.whole !== undefined) return shape.whole.layout;
  return shape === undefined ? laidOut.get(keyOf(level)) : knownNestedLayout(...shapedArgs(shape))?.layout;
}

function beneathShape(level: ScopeLevel, parent: ScopeLevel, layout: NestedLayout): Shape | undefined {
  const own = parent.children.find(({ opens }) => opens === level.id);
  const at = own === undefined ? -1 : layout.map.territories.findIndex(({ capability }) => capability === own.id);
  const region = at < 0 ? [] : regionOf(layout.map, at);
  if (region.length === 0 || !(landArea(region) > 0)) return undefined;
  const corners = region.flat(), xs = corners.map((p) => p.x), zs = corners.map((p) => p.z);
  const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  const reach = 3 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  const plates = new Map(capabilityPlates(layout.map).map((plate) => [plate.capability, plate]));
  const crossings = level.gates.flatMap(({ name, reaches }, k): PartCrossing[] => {
    if (reaches.length === 0) return [];
    const beside = parent.children.find((sibling) => sibling.id !== own!.id && (sibling.title === name || sibling.id === name));
    const plate = beside === undefined ? undefined : plates.get(beside.id);
    const way = gateAt(k, level.gates.length, reach);
    return [{ local: nearestOn(region, plate === undefined ? { x: centre.x + way.x, z: centre.z + way.z } : { x: plate.x, z: plate.z }), links: reaches.map((child) => `gate:${k}->${child}`) }];
  });
  const parts: SceneParts = { story: level.path[0]!, capability: level.id, shares: level.children.map(({ id, title, lines }) => ({ capability: id, title, lines })), links: level.roads, lanes: {} };
  return { parts, region, crossings, flat: true };
}

function derivedShape(level: ScopeLevel, scope: Microscope | undefined): Shape | undefined {
  if (scope === undefined || level.path.length < 3 || publishedIsland(level.path[0]!) === undefined) return undefined;
  const parent = scope.levels[level.path.at(-2)!];
  const layout = parent === undefined ? undefined : knownLayout(parent, scope);
  if (parent === undefined || layout === undefined) return undefined;
  const held = beneath.get(layout.map) ?? new Map<string, Shape | undefined>();
  beneath.set(layout.map, held);
  const key = `${level.id}\n${keyOf(level)}`;
  if (!held.has(key)) held.set(key, beneathShape(level, parent, layout));
  return held.get(key);
}

function* shapeSteps(level: ScopeLevel, scope: Microscope | undefined): Generator<void, Shape | undefined, void> {
  const shape = shapeOf(level, scope);
  const parent = scope === undefined ? undefined : scope.levels[level.path.at(-2) ?? ""];
  if (shape !== undefined || scope === undefined || parent === undefined || level.path.length < 3 || publishedIsland(level.path[0]!) === undefined) return shape;
  yield* scopeLayoutSteps(parent, scope);
  return shapeOf(level, scope);
}

function shapeOf(level: ScopeLevel, scope?: Microscope): Shape | undefined {
  return baseShape(level) ?? derivedShape(level, scope);
}

function baseShape(level: ScopeLevel): Shape | undefined {
  const island = publishedIsland(level.path[0]!);
  if (island !== undefined && level.path.length === 1) {
    const held = shapes.get(island) ?? new Map<string, Shape | undefined>();
    shapes.set(island, held);
    if (!held.has("")) held.set("", wholeShape(level.path[0]!, island));
    return held.get("");
  }
  if (island === undefined) return undefined;
  const parts = island.parts.find(({ capability }) => capability === topId(level.path[0]!, level.id)) ?? island.parts.find(({ capability }) => capability === level.id) ?? flatParts(island, level);
  if (parts === undefined) return undefined;
  const held = shapes.get(island) ?? new Map<string, Shape | undefined>();
  shapes.set(island, held);
  const key = island.parts.includes(parts) ? parts.capability : `${parts.capability}\n${keyOf(level)}`;
  if (!held.has(key)) {
    const at = island.map.territories.findIndex(({ capability }) => capability === parts.capability);
    const region = at < 0 ? [] : regionOf(island.map, at);
    held.set(key, region.length === 0 || !(landArea(region) > 0) ? undefined : { parts, region, crossings: partCrossings(island.map, island.roads, parts.capability, parts.lanes, island.docks), ...(island.parts.includes(parts) ? {} : { flat: true as const }) });
  }
  return held.get(key);
}

function flatParts(island: DrawnIsland, level: ScopeLevel): SceneParts | undefined {
  const flat = level.path.length > 1 && level.children.length > 0 && level.children.every(({ opens }) => opens === undefined);
  if (!flat || !island.map.territories.some(({ capability }) => capability === level.id)) return undefined;
  const lanes: Record<string, string[]> = {};
  for (const { name, reaches } of level.gates) {
    const other = island.map.territories.find((t) => t.capability !== level.id && (t.title === name || t.capability === name))?.capability;
    if (other === undefined || reaches.length === 0) continue;
    for (const key of [`${level.id}->${other}`, `${other}->${level.id}`]) lanes[key] = [...new Set([...(lanes[key] ?? []), ...reaches])].sort();
  }
  return { story: level.path[0]!, capability: level.id, shares: level.children.map(({ id, title, lines }) => ({ capability: id, title, lines })), links: level.roads, lanes };
}

const shapedArgs = ({ parts, region, crossings }: Shape) => [region, parts!.shares, parts!.links, crossings, keptPartSeeds(parts!.story, parts!.capability)] as const;

export function laidOutYet(level: ScopeLevel, scope?: Microscope): boolean {
  if (level.children.length === 0) return true;
  const shape = shapeOf(level, scope);
  if (shape?.whole !== undefined) return true;
  return shape === undefined ? laidOut.has(keyOf(level)) : knownNestedLayout(...shapedArgs(shape)) !== undefined;
}

export function* scopeLayoutSteps(level: ScopeLevel, scope?: Microscope): Generator<void, NestedLayout | undefined, void> {
  if (level.children.length === 0) return undefined;
  const shape = yield* shapeSteps(level, scope);
  if (shape?.whole !== undefined) return shape.whole.layout;
  if (shape !== undefined) return yield* nestedLayoutSteps(...shapedArgs(shape));
  const key = keyOf(level);
  if (laidOut.has(key)) return laidOut.get(key);
  const docks = level.gates.map(({ reaches }, k) => ({ local: gateAt(k, level.gates.length), links: reaches.map((child) => `gate:${k}->${child}`) }));
  const layout = yield* nestedLayoutSteps(LAND.map((ring) => ring.map((p) => ({ ...p }))), level.children.map(({ id, title, lines }) => ({ capability: id, title, lines })), level.roads, docks);
  laidOut.set(key, layout);
  return layout;
}

export const scopeLayout = (level: ScopeLevel, scope?: Microscope): NestedLayout | undefined => finished(scopeLayoutSteps(level, scope));

const anchors = (layout: NestedLayout, put: (p: Point) => Point): Map<string, Point> => new Map(capabilityPlates(layout.map).map(({ capability, x, z }) => [capability, put({ x, z })]));

function nearestOn(coast: Coast, p: Point): Point {
  let best = p, least = Infinity;
  for (const ring of coast) ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length]!, dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const q = { x: a.x + t * dx, z: a.z + t * dz }, d = Math.hypot(p.x - q.x, p.z - q.z);
    if (d < least) { least = d; best = q; }
  });
  return best;
}

function postsOn(level: ScopeLevel, crossings: readonly PartCrossing[], coast: Coast, put: (p: Point) => Point, centre: Point): Point[] {
  const used = new Set<PartCrossing>();
  return level.gates.map(({ reaches }, k) => {
    const here = crossings.filter(({ links }) => links.some((link) => reaches.some((child) => link.endsWith(`->${child}`) || link.startsWith(`${child}->`))));
    const crossing = here.find((each) => !used.has(each)) ?? here[0];
    if (crossing !== undefined) used.add(crossing);
    return nearestOn(coast, crossing === undefined ? gateAt(k, level.gates.length) : put({ x: crossing.local.x - centre.x, z: crossing.local.z - centre.z }));
  });
}

const fixed = (n: number) => (Math.round(n * 10) / 10).toString();
const at = (p: Point) => `${fixed(p.x)} ${fixed(p.z)}`;

function chooses(level: ScopeLevel, child: ScopeLevel["children"][number]): string {
  if (child.opens === undefined) return "";
  return level.path.length === 1 || child.opens === child.id ? ` data-pick-capability="${attribute(child.id)}" role="button" tabindex="0"` : ` data-scope-to="${attribute(child.opens)}" role="button" tabindex="0"`;
}

const GATE_NAME = 24, GATE_LETTER = 4, GATE_LINE = 7.5, GATE_GAP = 4, BOX = SCOPE_RADIUS + 90;

function coastReach(coast: Coast, top: number, bottom: number, side: 1 | -1): number {
  let far = -Infinity;
  for (const ring of coast) ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length]!, lo = Math.min(a.z, b.z), hi = Math.max(a.z, b.z);
    if (hi < top || lo > bottom) return;
    for (const z of [Math.max(top, lo), Math.min(bottom, hi)]) far = Math.max(far, side * (hi === lo ? (side > 0 ? Math.max(a.x, b.x) : Math.min(a.x, b.x)) : a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z)));
  });
  return far;
}
const cut = (name: string) => (name.length <= GATE_NAME ? name : `${name.slice(0, GATE_NAME - 1).trimEnd()}…`);

export function scopeDrawing(level: ScopeLevel, later: boolean | "bare" = false, scope?: Microscope): string {
  if (later === "bare" || (later && !laidOutYet(level, scope))) return `<svg class="scope-land" viewBox="${-(SCOPE_RADIUS + 90)} ${-(SCOPE_RADIUS + 16)} ${2 * (SCOPE_RADIUS + 90)} ${2 * (SCOPE_RADIUS + 16)}" role="img" aria-label="${attribute(level.titles.at(-1)!)}" aria-busy="true" data-scope-pending><circle class="scope-coast" r="${SCOPE_RADIUS + 1.5}"/></svg>`;
  const layout = scopeLayout(level, scope), shape = layout === undefined ? undefined : shapeOf(level, scope);
  const own = level.parked === true ? PARKED_FILL : WORD_FILL[level.word ?? "untested"];
  const fillOf = (child: ScopeLevel["children"][number]) => child.word === undefined && child.parked !== true ? own : child.parked === true ? PARKED_FILL : WORD_FILL[child.word ?? "untested"];
  const corners = shape?.region.flat() ?? [];
  const k = shape === undefined ? 1 : (2 * SCOPE_RADIUS) / Math.max(Math.max(...corners.map((p) => p.x)) - Math.min(...corners.map((p) => p.x)), Math.max(...corners.map((p) => p.z)) - Math.min(...corners.map((p) => p.z)));
  const origin = shape?.whole === undefined ? { x: 0, z: 0 } : { x: (Math.min(...corners.map((p) => p.x)) + Math.max(...corners.map((p) => p.x))) / 2, z: (Math.min(...corners.map((p) => p.z)) + Math.max(...corners.map((p) => p.z))) / 2 };
  const put = (p: Point): Point => layout === undefined ? p : shape === undefined ? { x: p.x + layout.centre.x, z: p.z + layout.centre.z } : { x: (p.x - origin.x) * k, z: (p.z - origin.z) * k };
  const shoreland = shape?.flat === true && layout !== undefined ? landTriangles(shape.region.map((ring) => ring.map((p) => ({ x: p.x - layout.centre.x, z: p.z - layout.centre.z })))) : undefined;
  const places = layout === undefined ? new Map<string, Point>() : anchors(layout, put);
  const territories = layout === undefined ? `<circle class="scope-territory" r="${SCOPE_RADIUS}" fill="${own.colour}" fill-opacity="${own.opacity}"/>` : level.children.map((child) => {
    const t = layout.map.territories.findIndex(({ capability }) => capability === child.id);
    const cells = layout.map.cells.filter(({ territory }) => territory === t).flatMap(({ polygon }) => shoreland === undefined ? [polygon] : shoreland.map((triangle) => clipToConvex(triangle, polygon)).filter((piece) => piece.length >= 3)).map((polygon) => `M${polygon.map((p) => at(put(p))).join("L")}Z`).join("");
    const { colour } = fillOf(child);
    return `<path class="scope-territory${child.opens === undefined ? "" : " opens"}" data-scope-child="${attribute(child.id)}"${chooses(level, child)} d="${cells}" fill="${colour}" stroke="${colour}" stroke-width="0.6"><title>${text(child.title)}</title></path>`;
  }).join("");
  const borders = layout === undefined ? "" : `<path class="scope-borders" d="${layout.map.borders.filter(({ between: [a, b] }) => a !== b).map(({ from, to }) => `M${at(put(from))}L${at(put(to))}`).join("")}"/>`;
  const outline = shape === undefined || layout === undefined ? undefined : shape.region.map((ring) => ring.map((p) => put({ x: p.x - layout.centre.x, z: p.z - layout.centre.z })));
  const inner = shape === undefined || layout === undefined ? undefined : shape.whole !== undefined ? shape.whole.roads : knownIslandRoads(innerRoadsAsk(layout, shape.parts!.links, shape.crossings));
  const roads = (inner?.segments ?? []).map(({ pts }) => `M${pts.map((p) => at(put(p))).join("L")}`);
  const posts = outline === undefined || shape === undefined || layout === undefined ? level.gates.map((_, j) => gateAt(j, level.gates.length)) : postsOn(level, shape.crossings, outline, put, layout.centre);
  const written = level.gates.map(({ name, reaches }, j) => {
    const post = posts[j]!, out = Math.hypot(post.x, post.z) || 1, label = { x: post.x * (1 + 6 / out), z: post.z * (1 + 6 / out) };
    if (outline === undefined) for (const child of reaches) { const to = places.get(child); if (to !== undefined) roads.push(`M${at(post)}L${at(to)}`); }
    const shown = cut(globeName(name));
    return { name, post, shown, x: label.x, y: label.z + (label.z > 0 ? 4 : label.z < -SCOPE_RADIUS + 20 ? -1 : 2), anchor: Math.abs(label.x) < 8 ? "middle" : label.x > 0 ? "start" : "end", width: shown.length * GATE_LETTER };
  });
  const spans = ({ x, anchor, width }: (typeof written)[number]) => { const left = anchor === "end" ? x - width : anchor === "middle" ? x - width / 2 : x; return [left, left + width] as const; };
  const settled: typeof written = [];
  for (const each of [...written].sort((a, b) => a.y - b.y)) {
    for (let moved = true; moved;) moved = settled.some((other) => {
      const [left, right] = spans(each), [from, to] = spans(other);
      if (to <= left || right <= from || Math.abs(each.y - other.y) > GATE_LINE - 0.01) return false;
      each.y = other.y + GATE_LINE;
      if (each.anchor !== "middle") { const side = each.anchor === "start" ? 1 : -1; each.x = side * Math.min(BOX - each.width, Math.max(side * each.x, side * other.x, outline === undefined ? -Infinity : coastReach(outline, each.y - GATE_LINE, each.y + 2, side) + GATE_GAP)); }
      return true;
    });
    settled.push(each);
  }
  const gates = written.map(({ name, post, shown, x, y, anchor }) => {
    const angle = (Math.atan2(post.z, post.x) * 180) / Math.PI;
    return `<g class="scope-gate" data-scope-gate="${attribute(name)}" data-scope-post="${at(post)}"><rect x="-2.6" y="-1.4" width="5.2" height="2.8" transform="translate(${at(post)}) rotate(${fixed(angle)})"/><text x="${fixed(x)}" y="${fixed(y)}" text-anchor="${anchor}">${text(shown)}<title>${text(name)}</title></text></g>`;
  }).join("");
  const joined = new Set([...level.gates.flatMap(({ reaches }) => reaches), ...(inner?.segments ?? []).flatMap(({ links }) => links.flatMap((link) => link.split("->")))]);
  const junctions = [...places].filter(([id]) => joined.has(id))
    .map(([id, p]) => `<circle class="scope-junction" data-scope-junction="${attribute(id)}" cx="${fixed(p.x)}" cy="${fixed(p.z)}" r="2.4"/>`).join("");
  const names = namesShown(level.children, places).map(({ child, at: p }) => `<text class="scope-name${child.opens === undefined ? "" : " opens"}" data-scope-name="${attribute(child.id)}" x="${fixed(p.x)}" y="${fixed(p.z + 8)}" text-anchor="middle">${text(globeName(child.title))}</text>`).join("");
  const edge = outline?.map((ring) => `M${ring.map(at).join("L")}Z`).join("");
  const coast = edge === undefined ? `<circle class="scope-coast" r="${SCOPE_RADIUS + 1.5}"/>` : `<defs><clipPath id="scope-shape"><path d="${edge}"/></clipPath></defs><path class="scope-coast" d="${edge}"/>`;
  const land = `<g class="scope-territories">${territories}</g>${borders}<path class="scope-roads" d="${roads.join("")}"/>`;
  return `<svg class="scope-land" viewBox="${-BOX} ${-(SCOPE_RADIUS + 16)} ${2 * BOX} ${2 * (SCOPE_RADIUS + 16)}" role="img" aria-label="${attribute(level.titles.at(-1)!)}">
    ${coast}${edge === undefined ? land : `<g clip-path="url(#scope-shape)">${land}</g>`}${junctions}${gates}${names}</svg>`;
}

const LETTER = 4.4, LINE = 10;

export function namesShown<C extends { readonly id: string; readonly title: string; readonly lines: number }>(children: readonly C[], places: ReadonlyMap<string, Point>): { child: C; at: Point }[] {
  const written: { child: C; at: Point; half: number }[] = [];
  for (const child of [...children].sort((a, b) => b.lines - a.lines)) {
    const at = places.get(child.id);
    if (at === undefined) continue;
    const half = (globeName(child.title).length * LETTER) / 2;
    if (written.some((other) => Math.abs(other.at.x - at.x) < other.half + half && Math.abs(other.at.z - at.z) < LINE)) continue;
    written.push({ child, at, half });
  }
  return children.flatMap((child) => written.filter((each) => each.child === child).map(({ at }) => ({ child, at })));
}

function shown(scope: Microscope, level: ScopeLevel | undefined): ScopeLevel | undefined {
  const only = level?.children;
  return level === undefined || level.path.length === 1 || only?.length !== 1 || only[0]!.opens === undefined ? level : shown(scope, scope.levels[only[0]!.opens]);
}

function trail(scope: Microscope, level: ScopeLevel, base: string): string {
  if (level.path.length === 1) return "";
  return `<nav class="scope-trail" aria-label="Where the microscope is">${level.path.map((id, k) => {
    const name = text(level.titles[k]!);
    if (k === level.path.length - 1) return `<span class="scope-here" aria-current="location">${name}</span>`;
    if (k > 0 && shown(scope, scope.levels[id]) === level) return `<span class="scope-through">${name}</span>`;
    if (k > 0 && k < level.path.indexOf(base)) return `<button type="button" class="scope-up" data-pick-capability="${attribute(id)}">${name}</button>`;
    return k === 0 ? `<button type="button" class="scope-up" data-pick-story>${name}</button>` : `<button type="button" class="scope-up" data-scope-to="${attribute(id)}">${name}</button>`;
  }).join(`<span class="scope-step" aria-hidden="true">›</span>`)}</nav>`;
}

export function scopeSection(scope: Microscope, base: string, root: string = base, later: boolean | "bare" = false): string {
  const level = shown(scope, scope.levels[root] ?? scope.levels[base]);
  if (level === undefined) return "";
  return `<section class="panel-microscope" aria-label="Microscope" data-scope-story="${attribute(scope.story)}" data-scope-base="${attribute(base)}" data-scope-root="${attribute(level.id)}" data-scope-levels="${attribute(JSON.stringify(scope))}">
    ${trail(scope, level, base)}${scopeDrawing(level, later, scope)}</section>`;
}

export interface PanelScope {
  draw(panel: HTMLElement): void;
}

export function panelScope(): PanelScope {
  const kept = new Map<string, { base: string; root: string }>();
  const wired = new WeakSet<HTMLElement>();
  const laying = new Set<string>();
  const read = (section: HTMLElement): Microscope | undefined => {
    try { return JSON.parse(section.dataset.scopeLevels ?? "") as Microscope; } catch { return undefined; }
  };
  const asked = new WeakSet<object>();
  const route = (level: ScopeLevel, scope: Microscope): void => {
    const shape = shapeOf(level, scope);
    if (shape === undefined || shape.whole !== undefined) return;
    const layout = knownNestedLayout(...shapedArgs(shape))?.layout;
    if (layout === undefined || asked.has(layout.map)) return;
    asked.add(layout.map);
    islandRoadsWhenRouted(innerRoadsAsk(layout, shape.parts!.links, shape.crossings), pageIslandRouter(), new AbortController().signal);
  };
  const root = (panel: HTMLElement, to: string, fresh = false): void => {
    const section = panel.querySelector<HTMLElement>(".panel-microscope");
    const scope = section === null ? undefined : read(section);
    const base = section?.dataset.scopeBase;
    const level = scope === undefined ? undefined : shown(scope, scope.levels[to]);
    if (section === null || scope === undefined || base === undefined || level === undefined || !level.path.includes(base)) return;
    kept.set(scope.story, { base, root: to });
    const current = () => panel.querySelector<HTMLElement>(".panel-microscope");
    const pending = () => current()?.querySelector("[data-scope-pending]") != null;
    if (section.dataset.scopeRoot !== level.id || (pending() && laidOutYet(level, scope))) section.outerHTML = scopeSection(scope, base, level.id, true);
    else if (fresh && shapeOf(level, scope) !== undefined) {
      const html = scopeSection(scope, base, level.id, true), probe = panel.ownerDocument.createElement("div");
      probe.innerHTML = html;
      if (probe.firstElementChild?.outerHTML !== section.outerHTML) section.outerHTML = html;
    }
    if (!pending()) route(level, scope);
    if (!pending() || laying.has(level.id)) return;
    laying.add(level.id);
    const steps = scopeLayoutSteps(level, scope);
    const view = panel.ownerDocument.defaultView;
    const step = (): void => {
      if (current()?.dataset.scopeRoot !== level.id || !pending()) { laying.delete(level.id); return; }
      const until = performance.now() + 8;
      while (performance.now() < until) if (steps.next().done === true) { laying.delete(level.id); current()!.outerHTML = scopeSection(scope, base, level.id, true); route(level, scope); return; }
      view?.setTimeout(step, 0);
    };
    view?.setTimeout(step, 0);
  };
  const choose = (panel: HTMLElement, event: Event): void => {
    const to = (event.target as Element | null)?.closest?.<HTMLElement | SVGElement>("[data-scope-to]");
    const id = to?.getAttribute("data-scope-to");
    if (to === null || to === undefined || id === null || id === undefined || !panel.contains(to)) return;
    event.stopPropagation();
    root(panel, id);
  };
  return {
    draw(panel) {
      const section = panel.querySelector<HTMLElement>(".panel-microscope");
      const story = section?.dataset.scopeStory;
      const was = story === undefined ? undefined : kept.get(story);
      const base = section?.dataset.scopeBase;
      if (base !== undefined) root(panel, was !== undefined && was.base === base ? was.root : base);
      if (wired.has(panel)) return;
      wired.add(panel);
      const redraw = () => {
        const here = panel.querySelector<HTMLElement>(".panel-microscope");
        if (here?.dataset.scopeRoot !== undefined && publishedIsland(here.dataset.scopeStory ?? "") !== undefined) root(panel, here.dataset.scopeRoot, true);
      };
      subscribeIslands(redraw);
      subscribeRoads(redraw);
      panel.addEventListener("click", (event) => choose(panel, event));
      panel.addEventListener("keydown", (event) => {
        if ((event.key === "Enter" || event.key === " ") && (event.target as Element | null)?.closest?.("[data-scope-to], .panel-microscope [data-pick-capability]") != null) {
          event.preventDefault();
          (event.target as HTMLElement).dispatchEvent(new (panel.ownerDocument.defaultView!.MouseEvent)("click", { bubbles: true }));
        }
      });
    },
  };
}

function text(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function attribute(value: string): string {
  return text(value).replace(/"/g, "&quot;");
}
