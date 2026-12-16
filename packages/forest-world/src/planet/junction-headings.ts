export interface Point { x: number; y: number }

const HEADING_LOOK = 6;

export const HEADING_TURN = 34;

const SHORT_STRETCH = 16;

const SHORT_TURN = 0.03;

const OPPOSED = 5 * Math.PI / 6;

const THIRD_NUDGES = Array.from({ length: 121 }, (_, k) => (k + 1 >> 1) * (k % 2 ? 1 : -1) * Math.PI / 180);

export const angleBetween = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export interface Headings { start?: Point; end?: Point }

function leaving(line: readonly Point[], atEnd: boolean): Point {
  const at = atEnd ? line.length - 1 : 0, sign = atEnd ? -1 : 1, from = line[at]!;
  let to = from;
  for (let i = at + sign; i >= 0 && i < line.length; i += sign) {
    to = line[i]!;
    if (Math.hypot(to.x - from.x, to.y - from.y) >= HEADING_LOOK) break;
  }
  const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: (to.x - from.x) / d, y: (to.y - from.y) / d };
}

function squaredHeadings(aimed: readonly { member: string; angle: number }[], short: ReadonlyMap<string, number>) {
  if (aimed.length !== 3) return [];
  const bend = (k: number, heading: number) => Math.abs(angleBetween(heading, aimed[k]!.angle)) / (SHORT_TURN * (short.get(aimed[k]!.member) ?? HEADING_TURN));
  return ([[0, 1, 2], [0, 2, 1], [1, 2, 0]] as const).flatMap(([i, j, third]) => [-1, 1].map(turn => {
    const tries = THIRD_NUDGES.map(nudge => squared(i, j, third, turn, aimed[third]!.angle + nudge));
    return tries.find(attempt => attempt.worst <= 1) ?? tries.reduce((best, attempt) => attempt.worst < best.worst ? attempt : best);
  }));
  function squared(i: number, j: number, third: number, turn: number, heading: number) {
    const through = heading + turn * Math.PI / 2, headings = [0, 0, 0];
    const forward = Math.abs(angleBetween(aimed[i]!.angle, through)) + Math.abs(angleBetween(aimed[j]!.angle, through + Math.PI))
      <= Math.abs(angleBetween(aimed[i]!.angle, through + Math.PI)) + Math.abs(angleBetween(aimed[j]!.angle, through));
    headings[i] = forward ? through : through + Math.PI;
    headings[j] = forward ? through + Math.PI : through;
    headings[third] = heading;
    return { headings, i, j, worst: Math.max(...headings.map((each, k) => bend(k, each))) };
  }
}

const memberKey = (id: string, atEnd: boolean) => `${id}:${atEnd ? 1 : 0}`;

function carriedPairs(edges: readonly { from: string; to: string; segments: readonly { id: string }[] }[]) {
  const carried = new Map<string, Set<string>>();
  for (const edge of edges) for (const ref of edge.segments) carried.set(ref.id, (carried.get(ref.id) ?? new Set()).add([edge.from, edge.to].sort().join('|')));
  return carried;
}

function acrossMembers(chains: readonly (readonly { id: string; reversed: boolean }[])[]) {
  const across = new Map<string, Set<string>>();
  for (const chain of chains) chain.slice(1).forEach((ref, i) => {
    const before = chain[i]!, left = memberKey(before.id, !before.reversed), entered = memberKey(ref.id, ref.reversed);
    across.set(left, (across.get(left) ?? new Set()).add(entered));
    across.set(entered, (across.get(entered) ?? new Set()).add(left));
  });
  return across;
}

function sidesOf(group: ReadonlyMap<string, Point>, across: ReadonlyMap<string, ReadonlySet<string>>) {
  const side = new Map<string, number>(), sides: string[][] = [];
  let crossed = false;
  for (const start of group.keys()) {
    if (side.has(start)) continue;
    const component = [start];
    side.set(start, 1);
    for (let k = 0; k < component.length; k++) for (const other of across.get(component[k]!) ?? []) {
      if (!group.has(other)) continue;
      if (!side.has(other)) { side.set(other, -side.get(component[k]!)!); component.push(other); }
      else if (side.get(other) === side.get(component[k]!)) crossed = true;
    }
    sides.push(component);
  }
  return { side, sides, crossed };
}

export function sharedHeadings(stretches: readonly { id: string; line: readonly Point[]; docked: readonly [boolean, boolean] }[],
  edges: readonly { from: string; to: string; segments: readonly { id: string; reversed: boolean }[] }[]): Map<string, Headings> {
  const carried = carriedPairs(edges);
  const out = new Map<string, Headings>();
  const meets = new Map<string, Map<string, Point>>();
  const short = new Map<string, number>();
  for (const { id, line, docked } of stretches) {
    out.set(id, {});
    if (line.length < 2) continue;
    const length = line.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - line[i]!.x, point.y - line[i]!.y), 0);
    const chord = { x: line.at(-1)!.x - line[0]!.x, y: line.at(-1)!.y - line[0]!.y }, chordLength = Math.hypot(chord.x, chord.y) || 1;
    for (const atEnd of [false, true]) {
      const here = atEnd ? line.at(-1)! : line[0]!, outward = length < SHORT_STRETCH ? { x: (atEnd ? -chord.x : chord.x) / chordLength, y: (atEnd ? -chord.y : chord.y) / chordLength } : leaving(line, atEnd);
      if (docked[atEnd ? 1 : 0]) { out.get(id)![atEnd ? 'end' : 'start'] = atEnd ? { x: -outward.x, y: -outward.y } : outward; continue; }
      if (length < SHORT_STRETCH) short.set(memberKey(id, atEnd), length);
      const key = `${here.x.toFixed(2)},${here.y.toFixed(2)}`;
      meets.set(key, (meets.get(key) ?? new Map()).set(memberKey(id, atEnd), outward));
    }
  }
  const across = acrossMembers(edges.map(edge => edge.segments));
  for (const group of meets.values()) {
    if (group.size < 2) continue;
    const { side, sides, crossed } = sidesOf(group, across);
    const aimed = [...group.entries()].map(([member, o]) => ({ member, angle: Math.atan2(o.y, o.x) })).sort((a, b) => a.angle - b.angle);
    const apart = (i: number, j: number) => Math.abs(angleBetween(aimed[i]!.angle, aimed[j]!.angle));
    const together = (i: number, j: number) => side.get(aimed[i]!.member) === side.get(aimed[j]!.member) && sides.some(component => component.includes(aimed[i]!.member) && component.includes(aimed[j]!.member));
    const load = (k: number) => carried.get(aimed[k]!.member.split(':')[0]!)?.size ?? 0;
    const heaviest = (candidate: { i: number; j: number }) => load(3 - candidate.i - candidate.j) < Math.min(load(candidate.i), load(candidate.j));
    const squared = squaredHeadings(aimed, short).filter(candidate => candidate.worst <= 1 && (crossed || (together(candidate.i, candidate.j) && apart(candidate.i, candidate.j) >= OPPOSED)))
      .sort((a, b) => Number(heaviest(b)) - Number(heaviest(a)) || a.worst - b.worst)[0];
    if (crossed || squared) {
      const turns = aimed.map(({ angle }, k) => angle - 2 * Math.PI * k / aimed.length);
      const phase = Math.atan2(turns.reduce((acc, turn) => acc + Math.sin(turn), 0), turns.reduce((acc, turn) => acc + Math.cos(turn), 0));
      const spread = squared ? squared.headings : aimed.map((_, k) => phase + 2 * Math.PI * k / aimed.length);
      aimed.forEach(({ member }, k) => {
        const [id, atEnd] = member.split(':') as [string, string], theta = spread[k]!;
        out.get(id)![atEnd === '1' ? 'end' : 'start'] = atEnd === '1' ? { x: -Math.cos(theta), y: -Math.sin(theta) } : { x: Math.cos(theta), y: Math.sin(theta) };
      });
      continue;
    }
    const sum = (flips: readonly number[]) => sides.reduce((acc, component, c) => component.reduce((inner, member) =>
      ({ x: inner.x + flips[c]! * side.get(member)! * group.get(member)!.x, y: inner.y + flips[c]! * side.get(member)! * group.get(member)!.y }), acc), { x: 0, y: 0 });
    let best = { x: 0, y: 0 }, chosen: number[] = sides.map(() => 1);
    for (let mask = 0; mask < 1 << (sides.length - 1); mask++) {
      const flips = sides.map((_, c) => c === 0 || (mask >> (c - 1)) & 1 ? 1 : -1), total = sum(flips);
      if (Math.hypot(total.x, total.y) > Math.hypot(best.x, best.y) + 1e-12) { best = total; chosen = flips; }
    }
    for (const member of [...group.keys()].filter(key => short.has(key)).sort((a, b) => short.get(b)! - short.get(a)!)) {
      const c = sides.findIndex(component => component.includes(member)), sign = chosen[c]! * side.get(member)!, o = group.get(member)!;
      const mean = Math.atan2(best.y, best.x), off = angleBetween(Math.atan2(sign * o.y, sign * o.x), mean), cap = SHORT_TURN * short.get(member)!;
      if (Math.abs(off) > cap) { const aim = mean + off - Math.sign(off) * cap, size = Math.hypot(best.x, best.y); best = { x: size * Math.cos(aim), y: size * Math.sin(aim) }; }
    }
    const length = Math.hypot(best.x, best.y);
    if (length < 1e-9) continue;
    sides.forEach((component, c) => component.forEach(member => {
      const sign = chosen[c]! * side.get(member)!, along = { x: sign * best.x / length, y: sign * best.y / length };
      const [id, atEnd] = member.split(':') as [string, string];
      out.get(id)![atEnd === '1' ? 'end' : 'start'] = atEnd === '1' ? { x: -along.x, y: -along.y } : along;
    }));
  }
  return out;
}
