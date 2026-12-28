import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unguarded-list-extend";
const LOST = (method, field) => `${method} writes back the whole list ${field} built from an earlier read, so another writer's entry added in between is lost (escape_138a45787e59): `;
const asFunction = (method, field) => ({ method, message: `${LOST(method, field)}give ${method} a function of the stored fields, (stored) => ({ ${field}: [...] }), which runs inside the write` });
const inOneWrite = (method, field) => ({ method, message: `${LOST(method, field)}read the record and edit it inside one inOneWrite` });
const fromStored = (method, field) => ({ method, message: `${LOST(method, field)}build it from the stored fields the function is given, (stored) => ({ ${field}: [...(stored.${field} ?? []), ...] }), not from the read outside it` });

const lineOf = (code, method) => code.split("\n").findIndex((text) => text.includes(`.${method}(`)) + 1;
const inMessageOrder = (hits) => hits.toSorted((a, b) => a.message.localeCompare(b.message));
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, reports: [] })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, reports } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE).map(({ line, message }) => ({ line, message }));
    const expected = reports.map(({ method, message }) => ({ line: lineOf(code, method), message }));
    assert.deepEqual(inMessageOrder(hits), inMessageOrder(expected), `case ${index}: ${code}`);
  });
};

const inFile = (code, file = "packages/x/src/case.ts") => ({ code: `${code}\n`, file });
const refused = (code, ...reports) => ({ ...inFile(code), reports });
const act = (...body) => `export async function act(library, id, to, writer) {\n  ${body.join("\n  ")}\n}`;
const inside = (...body) => `export const act = (library, id, to) => library.inOneWrite(async () => {\n  ${body.join("\n  ")}\n});`;
const READ = `const note = await library.get(id);`;
const LINKS = `const links = note.fields.links ?? [];`;
const EXTEND = `await library.editNote(id, { links: [...links, to] });`;
const helper = (declare = "async function") => `${declare} extend(library, id, to) {\n  ${READ}\n  ${LINKS}\n  ${EXTEND}\n}`;
const GUARDED = `export const guarded = (library, id, to) => library.inOneWrite(() => extend(library, id, to));`;
const BOTH = `async function both(library, id, to) {\n  await extend(library, id, to);\n}`;
const GUARDED_BOTH = `export const guarded = (library, id, to) => library.inOneWrite(() => both(library, id, to));`;

const ADD_REMEDIES = `export const addRemedies = async ({ increment, frictions }, { library, writer }) => {
  const had = (await library.get(increment))?.fields as { remedies?: string[] } | undefined;
  const edited = await library.editIncrement(increment, { remedies: [...new Set([...(had?.remedies ?? []), ...frictions])] }, writer);
  return edited;
};`;

const HOLD_FROM_MAP = `export const raise = async ({ holds, ...asked }, { library, writer }) => {
  const holding = new Map<string, { heldOn: string[] }>();
  for (const increment of holds ?? []) {
    const held = await heldOn(library, increment);
    holding.set(increment, held);
  }
  const question = await library.raiseQuestion(asked, writer);
  for (const [increment, held] of holding) {
    await library.editIncrement(increment, { heldOn: [...held.heldOn, question.id] }, writer);
  }
};`;

const HOLD_FROM_VIEW = `export async function act({ hold: holds, ...fields }, context) {
  const { library } = context;
  const increments = (await library.arcView(fields.arc))?.increments ?? [];
  const held = holds.map((id) => increments.find((one) => one.id === id)!);
  const question = await library.raiseQuestion(fields, context.writer);
  for (const increment of held) {
    await library.editIncrement(increment.id, { heldOn: [...(increment.fields.heldOn ?? []), question.id] }, context.writer);
  }
}`;

const PLAN_LINK = `export async function planContract({ increment }, call) {
  const work = increment === undefined ? undefined : await call.library.get(increment);
  const cited = (work?.fields as { links?: string[] } | undefined)?.links ?? [];
  const linked = async (contract: string): Promise<void> => {
    await call.library.editIncrement(increment, { links: [...cited, contract] }, call.writer);
  };
  await linked(await call.library.addContract({ title: "x" }));
}`;

const ASSIGNED_LATER = `export async function act({ increment: id, ...given }, context) {
  const { library } = context;
  const fields: Record<string, unknown> = { ...incrementOf(given) };
  if (((fields.remedies as string[] | undefined) ?? []).length > 0) {
    const had = ((await library.get(id))?.fields as { remedies?: string[] } | undefined)?.remedies ?? [];
    fields.remedies = [...new Set([...had, ...(fields.remedies as string[])])];
  }
  return await library.editIncrement(id, fields as never, context.writer).catch(refused);
}`;

const ROUTE_THEME = `export async function route(library, id, to, reports, judgement, writer) {
  for (const report of reports.slice(1)) {
    const linked = reports[0].fields.links?.includes(report.id) === true;
    await library.editNote(report.id, linked ? judgement : { ...judgement, links: [...new Set([...(report.fields.links ?? []), id])] }, {
      ...writer,
      checkCurrent: (current) => {
        if (current.type !== "friction" || current.fields.state !== "dismissed") refuseAnotherRoute(current, to);
      },
    });
  }
}`;

const REINFORCE = `export async function reinforce(home, id, recurrence, options) {
  const friction = await home.get(id);
  return home.editNote(id, { reinforcedBy: [
    ...(friction.fields.reinforcedBy ?? []),
    { branch: recurrence.branch, evidence: recurrence.evidence },
  ] }, options);
}`;

const ADD_WAIT = `export async function addWait(records, read, waiter, blocker, reason, options) {
  const record = await liveRecord(records, waiter, ["arc", "increment"]);
  const stored: readonly Wait[] = record.fields.waits ?? [];
  const waits = stored.some((wait) => wait.on === blocker)
    ? stored.map((wait) => (wait.on === blocker ? { on: blocker, reason } : wait))
    : [...stored, { on: blocker, reason }];
  refuseLoop(await read(), waiter, waits);
  return (await records.edit(waiter, { waits }, options)) as SchemaRecord<"arc"> | null;
}`;

const PEND = `export async function pendChange(records, id, record, change, options) {
  const increment = await liveRecord(records, id, ["increment"]);
  const pending = increment.fields.pending ?? [];
  const earlier = pending.find((entry) => entry.record === record.id);
  let entry: PendingChange;
  if ("retire" in change) entry = { record: record.id, retire: change.retire };
  else entry = { record: record.id, after: change.fields };
  const next = earlier === undefined ? [...pending, entry] : pending.map((other) => (other === earlier ? entry : other));
  await records.edit(id, { pending: next }, options);
  return { pending: entry };
}`;

const VALID = [
  inFile(inside(READ, LINKS, EXTEND)),
  inFile(`${helper()}\n${GUARDED}`),
  inFile(`${helper()}\n${BOTH}\n${GUARDED_BOTH}`),
  inFile(act(`await library.editIncrement(id, (stored) => ({ links: [...(stored.links ?? []), to] }), writer);`)),
  inFile(act(READ, LINKS, `await library.editNote(id, { links: [...links, to] }, { ...writer, checkCurrent: (current) => refuseMoved(current.fields.links, links) });`)),
  inFile(act(`const part = await library.get(id);`, `await library.edit(to, { covers: [...part.covers] });`)),
  inFile(act(READ, `await library.editIncrement(id, { capabilities: [...(note.fields.links ?? []), to] }, writer);`)),
  inFile(act(READ, `const waits = (note.fields.waits ?? []).filter((wait) => wait.on !== to);`, `await library.edit(id, { waits: waits.length === 0 ? undefined : waits }, writer);`)),
  inFile(act(READ, `const missing = to.filter((line) => !note.fields.body.includes(line));`, `await library.editNote(id, { body: [note.fields.body, ...missing].join("\\n\\n") }, writer);`)),
  inFile(act(READ, `await library.editNote(id, { aliases: [...note.fields.aliases, to].join(", ") }, writer);`)),
  inFile(act(`const question = await library.raiseQuestion(to, writer);`, `await library.editIncrement(id, { heldOn: [question.id], remedies: [...new Set(to.frictions)] }, writer);`)),
  inFile(act(READ, LINKS, `await library.addNote({ links: [...links, to] }, writer);`)),
  inFile(ADD_REMEDIES, "packages/x/src/case.test.ts"),
];

const INVALID = [
  refused(ADD_REMEDIES, asFunction("editIncrement", "remedies")),
  refused(HOLD_FROM_MAP, asFunction("editIncrement", "heldOn")),
  refused(HOLD_FROM_VIEW, asFunction("editIncrement", "heldOn")),
  refused(PLAN_LINK, asFunction("editIncrement", "links")),
  refused(ASSIGNED_LATER, asFunction("editIncrement", "remedies")),
  refused(ROUTE_THEME, inOneWrite("editNote", "links")),
  refused(REINFORCE, inOneWrite("editNote", "reinforcedBy")),
  refused(ADD_WAIT, inOneWrite("edit", "waits")),
  refused(act(`const question = await library.get(id);`, `const links = (question as SchemaRecord<"question">).fields.links ?? [];`, `await library.editQuestion(id, { links: [...links, to] }, writer);`), asFunction("editQuestion", "links")),
  refused(act(READ, LINKS, `await library.editArc(id, { links: [...links, to] }, writer);`), asFunction("editArc", "links")),
  refused(PEND, inOneWrite("edit", "pending")),
  refused(act(READ, LINKS, `await library.editNote(id, { title: to, ...(to === undefined ? {} : { links: [...links, to] }) }, writer);`), inOneWrite("editNote", "links")),
  refused(act(READ, LINKS, `const change = { links: [...links, to] };`, `await library.editNote(id, { ...change, title: to }, writer);`), inOneWrite("editNote", "links")),
  refused(act(READ, `await library.editIncrement(id, { links: [...note.fields.links, to], remedies: [...note.fields.remedies, to] }, writer);`), asFunction("editIncrement", "links"), asFunction("editIncrement", "remedies")),
  refused(act(READ, LINKS, `await library.inOneWrite(() => library.editNote(id, { links: [...links, to] }));`), inOneWrite("editNote", "links")),
  refused(`${helper()}\n${GUARDED}\nexport const bare = (library, id, to) => extend(library, id, to);`, inOneWrite("editNote", "links")),
  refused(`${helper()}\n${BOTH}\n${GUARDED_BOTH}\nexport const bare = (library, id, to) => both(library, id, to);`, inOneWrite("editNote", "links")),
  refused(`${helper("export async function")}\n${GUARDED}`, inOneWrite("editNote", "links")),
  refused(`${helper()}\n${GUARDED}\nexport { extend };`, inOneWrite("editNote", "links")),
];

test("8.67 · storytree/no-unguarded-list-extend reports, outside a test file, at the edit call's line, one report per list field written back as an earlier read of that field plus more (through consts, a for-of's list, conditional branches, object spreads and a later assignment), naming the method, the field, escape_138a45787e59 and the fix (a function of the stored fields for editIncrement, editArc and editQuestion, else one inOneWrite), also when only the edit is in inOneWrite or the helper holding it is exported or called outside; a read and edit inside one inOneWrite, directly or through non-exported helpers, a function of the stored fields, a checkCurrent reading the field, a copy, another field's list, a removal, a joined string, new entries, a call that is no edit and a test file all pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});

const DESTRUCTURED = `const { links = [] } = note.fields;`;

test("8.67 · storytree/no-unguarded-list-extend refuses a list destructured from the record's fields, with a default, and written back with more outside inOneWrite", () => {
  lint({ valid: [], invalid: [refused(act(READ, DESTRUCTURED, EXTEND), inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend refuses a list destructured under another name and written back to its own field with more", () => {
  const code = act(READ, `const { links: had } = note.fields;`, `await library.editNote(id, { links: [...had, to] });`);
  lint({ valid: [], invalid: [refused(code, inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend refuses a list destructured one level down, from the record itself, and written back with more", () => {
  const code = act(`const { fields: { links } } = await library.get(id);`, EXTEND);
  lint({ valid: [], invalid: [refused(code, inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend refuses an extended list given as a field through an && spread", () => {
  const code = act(READ, `await library.editNote(id, { ...(to !== undefined && { links: [...(note.fields.links ?? []), to] }) });`);
  lint({ valid: [], invalid: [refused(code, inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend passes a destructured list read and written back inside one inOneWrite", () => {
  lint({ valid: [inFile(inside(READ, DESTRUCTURED, EXTEND))], invalid: [] });
});

test("8.67 · storytree/no-unguarded-list-extend passes a different field destructured under the written field's name", () => {
  lint({ valid: [inFile(act(READ, `const { cites: links } = note.fields;`, EXTEND))], invalid: [] });
});

test("8.67 · storytree/no-unguarded-list-extend refuses an extended list that is sorted before it is written back", () => {
  const code = act(READ, `const had = note.fields;`, `await library.editNote(id, { links: [...new Set([...had.links, to])].sort() });`);
  lint({ valid: [], invalid: [refused(code, inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend refuses a record taken from a list read outside inOneWrite, though the loop over it and the edit are inside", () => {
  const code = act(
    `const notes = [await library.get(id)];`,
    `await library.inOneWrite(async () => {`,
    `  for (const note of notes) await library.editNote(note.id, { links: [...(note.fields.links ?? []), to] });`,
    `});`,
  );
  lint({ valid: [], invalid: [refused(code, inOneWrite("editNote", "links"))] });
});

test("8.67 · storytree/no-unguarded-list-extend passes a for-of inside inOneWrite, over ids declared outside it, that reads each record and writes its list back with more", () => {
  const code = act(
    `const ids = [id, to];`,
    `await library.inOneWrite(async () => {`,
    `  for (const id of ids) {`,
    `    const note = await library.get(id);`,
    `    await library.editNote(id, { links: [...(note.fields.links ?? []), to] });`,
    `  }`,
    `});`,
  );
  lint({ valid: [inFile(code)], invalid: [] });
});

const COPY = `const links = [...(note.fields.links ?? [])];`;
const SET = `const links = new Set(note.fields.links ?? []);`;
const WRITE = `await library.editNote(id, { links });`;
const WRITE_SPREAD = `await library.editNote(id, { links: [...links] });`;
const grown = (...body) => refused(act(READ, ...body), inOneWrite("editNote", "links"));

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a list read from the record into a variable and grown by push or unshift, anywhere in its scope, then written back to that field bare or spread", () => {
  lint({
    valid: [],
    invalid: [
      grown(COPY, `links.push(to);`, WRITE),
      grown(COPY, `links.unshift(to);`, WRITE_SPREAD),
      grown(LINKS, `links.push(to);`, WRITE),
      grown(`const links = note.fields.links.slice();`, `for (const one of to) links.push(one);`, WRITE),
      grown(COPY, `to.forEach((one) => links.push(one));`, WRITE),
      grown(DESTRUCTURED, `links.push(to);`, WRITE),
      refused(act(READ, COPY, `links.push(to);`, `await library.editIncrement(id, { links }, writer);`), asFunction("editIncrement", "links")),
    ],
  });
});

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a Set of the record's list grown by add and written back spread or through Array.from, and new Set(read).add(x) written in one expression", () => {
  lint({
    valid: [],
    invalid: [
      grown(SET, `links.add(to);`, WRITE_SPREAD),
      grown(SET, `links.add(to);`, `await library.editNote(id, { links: Array.from(links) });`),
      grown(`await library.editNote(id, { links: [...new Set(note.fields.links ?? []).add(to)] });`),
      grown(`await library.editNote(id, { links: Array.from(new Set(note.fields.links).add(to)) });`),
    ],
  });
});

const DRILL_PUSHED_INSIDE_FUNCTION = `async function queueLoopRises({ library, arc, members, reading }) {
  const view = await library.arcView(arc);
  const open = view?.increments.find(({ fields }) => fields.status !== "closed");
  if (open !== undefined) {
    const links = [...(open.fields.links ?? [])];
    for (const member of members) links.push(member);
    await library.editIncrement(open.id, (stored) => ({ body: \`\${stored.body}\\n\${reading}\`, links }));
  }
}`;

test("8.67 · storytree/no-unguarded-list-extend refuses drill_1d60866be229's shape: an open increment's links copied from an arcView read and pushed onto, written by a function that reads only stored.body", () => {
  lint({ valid: [], invalid: [refused(DRILL_PUSHED_INSIDE_FUNCTION, fromStored("editIncrement", "links"))] });
});

const DRILL_GROWN_SET = `export async function route(library, id, to, reports, judgement, writer) {
  for (const report of reports.slice(1)) {
    const linked = reports[0].fields.links?.includes(report.id) === true;
    const links = new Set(report.fields.links ?? []);
    links.add(id);
    await library.editNote(report.id, linked ? judgement : { ...judgement, links: [...links] }, {
      ...writer,
      checkCurrent: (current) => {
        if (current.type !== "friction" || current.fields.state !== "dismissed") refuseAnotherRoute(current, to);
      },
    });
  }
}`;

test("8.67 · storytree/no-unguarded-list-extend refuses drill_7e131d441eb2's shape: a theme member's links grown in a Set from the earlier read and handed to editNote, whose checkCurrent looks only at the route", () => {
  lint({ valid: [], invalid: [refused(DRILL_GROWN_SET, inOneWrite("editNote", "links"))] });
});

const OUTSIDE = `[...(note.fields.links ?? []), to]`;
const given = (method, fn, ...reports) => refused(act(READ, `await library.${method}(id, ${fn}, writer);`), ...reports);

test("8.67 · storytree/no-unguarded-list-extend refuses fields given as a function that never reads the list from what it is given (an expression or block body, a same-file const, no parameter; editIncrement, editArc or editQuestion), one report per such field, saying to build it from the stored fields", () => {
  lint({
    valid: [],
    invalid: [
      given("editIncrement", `(stored) => ({ body: stored.body, links: ${OUTSIDE} })`, fromStored("editIncrement", "links")),
      given("editArc", `(stored) => { const body = stored.body; return { body, links: ${OUTSIDE} }; }`, fromStored("editArc", "links")),
      given("editQuestion", `() => ({ links: ${OUTSIDE} })`, fromStored("editQuestion", "links")),
      refused(act(READ, `const change = (stored) => ({ body: stored.body, links: ${OUTSIDE} });`, `await library.editIncrement(id, change, writer);`), fromStored("editIncrement", "links")),
      given("editIncrement", `(stored) => ({ links: [...(stored.links ?? []), to], remedies: [...(note.fields.remedies ?? []), to] })`, fromStored("editIncrement", "remedies")),
    ],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes a grown list that loses nothing: read and written inside one inOneWrite, holding new entries only, written to another field, or a copy never grown", () => {
  lint({
    valid: [
      inFile(inside(READ, COPY, `links.push(to);`, WRITE)),
      inFile(inside(READ, SET, `links.add(to);`, WRITE_SPREAD)),
      inFile(act(READ, `const links = [to];`, `links.push(id);`, WRITE)),
      inFile(act(READ, `const links = new Set(to.frictions);`, `links.add(id);`, WRITE_SPREAD)),
      inFile(act(READ, COPY, `links.push(to);`, `await library.editIncrement(id, { capabilities: links }, writer);`)),
      inFile(act(READ, COPY, `const lines = [];`, `lines.push(...links);`, `seen.add(links);`, WRITE)),
      inFile(act(READ, COPY, `if (links.includes(to)) return;`, WRITE_SPREAD)),
      inFile(act(READ, SET, `if (links.has(to)) return;`, `await library.editNote(id, { links: Array.from(links) });`)),
    ],
    invalid: [],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes fields given as a function that reads the list from what it is given (pushed onto, merged with an outside read, destructured, or the parameter handed whole to a helper), a copy or new entries from a function that does not, and one inOneWrite or a checkCurrent reading the field", () => {
  const edit = (...body) => inFile(act(READ, LINKS, ...body));
  const set = (fn) => edit(`await library.editIncrement(id, ${fn}, writer);`);
  lint({
    valid: [
      set(`(stored) => { const next = [...(stored.links ?? [])]; next.push(to); return { links: next }; }`),
      set(`(stored) => { const next = new Set(stored.links ?? []); next.add(to); return { links: [...next] }; }`),
      set(`(stored) => ({ links: [...new Set([...(stored.links ?? []), ...links, to])] })`),
      set(`({ links: had = [] }) => ({ links: [...had, ...links, to] })`),
      set(`({ links = [] }) => ({ links: [...links, to] })`),
      set(`(stored) => ({ body: bodyWith(stored, to), links: [...links, to] })`),
      set(`(stored) => ({ body: stored.body, links: [...links] })`),
      set(`(stored) => ({ body: stored.body, links: [to] })`),
      inFile(inside(READ, `await library.editIncrement(id, (stored) => ({ links: [...(note.fields.links ?? []), to] }), writer);`)),
      edit(`await library.editIncrement(id, () => ({ links: [...links, to] }), { ...writer, checkCurrent: (current) => refuseMoved(current.fields.links, links) });`),
    ],
    invalid: [],
  });
});

const ADD_CHAIN = `new Set(note.fields.links).add(to).add(id)`;

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a Set of the record's list grown by a chain of adds in one expression and written back spread or through Array.from, also when only the edit is inside inOneWrite", () => {
  lint({
    valid: [],
    invalid: [
      grown(`await library.editNote(id, { links: [...${ADD_CHAIN}] });`),
      grown(`await library.editNote(id, { links: Array.from(${ADD_CHAIN}) });`),
      grown(`await library.inOneWrite(() => library.editNote(id, { links: [...${ADD_CHAIN}] }));`),
    ],
  });
});

const EMPTY = `const next = [];`;
const EMPTY_SET = `const next = new Set();`;
const WRITE_NEXT = `await library.editNote(id, { links: next });`;
const WRITE_NEXT_SPREAD = `await library.editNote(id, { links: [...next] });`;
const PUSHED_WITH_MORE = [EMPTY, `next.push(...note.fields.links, to);`];
const ADDED_WITH_MORE = [EMPTY_SET, `for (const one of note.fields.links) next.add(one);`, `next.add(to);`];

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, an array or Set declared empty, filled from the record's list and grown with more (one push, two pushes, a for-of of adds then another add), and passes one filled with only that list, with new entries only, from another field, or by a loop that leaves an entry out", () => {
  lint({
    valid: [
      inFile(act(READ, EMPTY, `next.push(...note.fields.links);`, WRITE_NEXT)),
      inFile(act(READ, EMPTY_SET, `for (const one of note.fields.links) next.add(one);`, WRITE_NEXT_SPREAD)),
      inFile(act(READ, EMPTY, `next.push(to, id);`, WRITE_NEXT)),
      inFile(act(READ, EMPTY_SET, `for (const one of to.frictions) next.add(one);`, `next.add(id);`, WRITE_NEXT_SPREAD)),
      inFile(act(READ, EMPTY, `next.push(...note.fields.cites, to);`, WRITE_NEXT)),
      inFile(act(READ, EMPTY, `for (const one of note.fields.links) if (one !== to) next.push(one);`, WRITE_NEXT)),
    ],
    invalid: [
      grown(...PUSHED_WITH_MORE, WRITE_NEXT),
      grown(EMPTY, `next.push(...note.fields.links);`, `next.push(to);`, WRITE_NEXT),
      grown(...ADDED_WITH_MORE, WRITE_NEXT_SPREAD),
      refused(act(READ, ...PUSHED_WITH_MORE, `await library.editIncrement(id, { links: next }, writer);`), asFunction("editIncrement", "links")),
    ],
  });
});

const onlyEditInside = (body, write) => act(READ, ...body, `await library.inOneWrite(() => ${write.slice("await ".length, -1)});`);
const onlyReadOutside = (body, write) => act(READ, `await library.inOneWrite(async () => {`, ...body, write, `});`);

test("8.67 · storytree/no-unguarded-list-extend refuses a list declared empty, filled from a record read outside inOneWrite and grown with more, when only the edit is inside, or the fill and the edit are, and passes the read, the fill and the edit inside one inOneWrite", () => {
  lint({
    valid: [
      inFile(inside(READ, ...PUSHED_WITH_MORE, WRITE_NEXT)),
      inFile(inside(READ, ...ADDED_WITH_MORE, WRITE_NEXT_SPREAD)),
    ],
    invalid: [
      refused(onlyEditInside(PUSHED_WITH_MORE, WRITE_NEXT), inOneWrite("editNote", "links")),
      refused(onlyEditInside(ADDED_WITH_MORE, WRITE_NEXT_SPREAD), inOneWrite("editNote", "links")),
      refused(onlyReadOutside(PUSHED_WITH_MORE, WRITE_NEXT), inOneWrite("editNote", "links")),
      refused(onlyReadOutside(ADDED_WITH_MORE, WRITE_NEXT_SPREAD), inOneWrite("editNote", "links")),
    ],
  });
});

test("8.67 · storytree/no-unguarded-list-extend refuses, saying to build it from the stored fields, a list declared empty, filled from the outside read and grown with more, written by a function that never reads it from what it is given, and passes a function that fills an empty list from the stored one and adds more", () => {
  const set = (body, fn) => act(READ, ...body, `await library.editIncrement(id, ${fn}, writer);`);
  lint({
    valid: [
      inFile(set([], `(stored) => { const next = []; next.push(...(stored.links ?? []), to); return { links: next }; }`)),
      inFile(set([], `(stored) => { const next = new Set(); for (const one of stored.links ?? []) next.add(one); next.add(to); return { links: [...next] }; }`)),
    ],
    invalid: [
      refused(set(PUSHED_WITH_MORE, `(stored) => ({ body: stored.body, links: next })`), fromStored("editIncrement", "links")),
      refused(set(ADDED_WITH_MORE, `(stored) => ({ body: stored.body, links: [...next] })`), fromStored("editIncrement", "links")),
      refused(set([], `(stored) => { const next = []; next.push(...note.fields.links, to); return { body: stored.body, links: next }; }`), fromStored("editIncrement", "links")),
    ],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes a function whose whole parameter has a default and reads the list from it (by member or destructured), and still refuses one with a default that does not read it", () => {
  const set = (fn) => act(READ, LINKS, `await library.editIncrement(id, ${fn}, writer);`);
  lint({
    valid: [
      inFile(set(`(stored = {}) => ({ links: [...(stored.links ?? []), to] })`)),
      inFile(set(`(stored = {}) => ({ links: [...new Set([...(stored.links ?? []), ...links, to])] })`)),
      inFile(set(`({ links } = {}) => ({ links: [...(links ?? []), to] })`)),
      inFile(set(`({ links: had = [] } = {}) => ({ links: [...had, ...links, to] })`)),
    ],
    invalid: [
      refused(set(`(stored = {}) => ({ body: stored.body, links: ${OUTSIDE} })`), fromStored("editIncrement", "links")),
      refused(set(`({ body } = {}) => ({ body, links: ${OUTSIDE} })`), fromStored("editIncrement", "links")),
    ],
  });
});

const writesOutsideList = (...fns) => fns.map((fn) => inFile(act(READ, LINKS, `await library.editIncrement(id, ${fn}, writer);`)));

test("8.67 · storytree/no-unguarded-list-extend passes fields given as a function that takes a rest of what it is given, in its parameter or in a destructure in its body, though the list it writes is the outside read's", () => {
  lint({
    valid: writesOutsideList(
      `({ ...rest }) => ({ links: [...links, to] })`,
      `({ body, ...rest }) => ({ body, links: [...links, to] })`,
      `(stored) => { const { body, ...rest } = stored; return { body, links: [...links, to] }; }`,
    ),
    invalid: [],
  });
});

test("8.67 · storytree/no-unguarded-list-extend refuses fields given as a function that destructures only other fields from its parameter in its body and writes the outside list, and passes one that destructures the list there under another name", () => {
  lint({
    valid: writesOutsideList(`(stored) => { const { links: had } = stored; return { links: [...had, ...links, to] }; }`),
    invalid: [given("editIncrement", `(stored) => { const { body } = stored; return { body, links: ${OUTSIDE} }; }`, fromStored("editIncrement", "links"))],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes fields given as a function that reads what it is given by a computed key", () => {
  lint({
    valid: writesOutsideList(`(stored) => { const key = "links"; return { links: [...(stored[key] ?? []), ...links, to] }; }`),
    invalid: [],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes fields given as a block-bodied function that returns no list itself, though a function nested in it returns the extended outside list", () => {
  lint({
    valid: writesOutsideList(
      `(stored) => { function preview() { return { links: [...links, to] }; } return { body: describe(stored.body, preview()) }; }`,
      `(stored) => { const preview = () => { return { links: [...links, to] }; }; return { body: describe(stored.body, preview()) }; }`,
    ),
    invalid: [],
  });
});

const FILLED_FROM_NEW = [`const next = [to];`, `next.push(...note.fields.links);`];
const FILLED_FROM_MERGED = [`const merged = [...note.fields.links, to];`, EMPTY, `next.push(...merged);`];

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a list that starts with a new entry and is then filled from the record's list, and an empty one filled from a list already extending it, and passes a new-entry start filled from another field and both refused shapes wholly inside one inOneWrite", () => {
  lint({
    valid: [
      inFile(act(READ, `const next = [to];`, `next.push(...note.fields.remedies);`, WRITE_NEXT)),
      inFile(inside(READ, ...FILLED_FROM_NEW, WRITE_NEXT)),
      inFile(inside(READ, ...FILLED_FROM_MERGED, WRITE_NEXT)),
    ],
    invalid: [
      grown(...FILLED_FROM_NEW, WRITE_NEXT),
      grown(...FILLED_FROM_MERGED, WRITE_NEXT),
    ],
  });
});

test("8.67 · storytree/no-unguarded-list-extend passes fields given as a function that reads the list from what it is given through a ?? or || fallback on its parameter (held in a const, read on the spot, or destructured), and still refuses one that reads only another field through the fallback", () => {
  const set = (fn) => act(READ, `await library.editIncrement(id, ${fn}, writer);`);
  lint({
    valid: [
      inFile(set(`(stored) => { const now = stored ?? {}; return { links: [...(now.links ?? []), to] }; }`)),
      inFile(set(`(stored) => ({ links: [...((stored || {}).links ?? []), to] })`)),
      inFile(set(`(stored) => { const { links: had = [] } = stored ?? {}; return { links: [...had, to] }; }`)),
    ],
    invalid: [refused(set(`(stored) => ({ body: (stored ?? {}).body, links: ${OUTSIDE} })`), fromStored("editIncrement", "links"))],
  });
});

const SPLIT_BY_LOOP = [EMPTY, `for (const one of note.fields.links) if (one === to) next.unshift(one); else next.push(one);`];
const SPLIT_BY_SPREADS = [EMPTY, `next.push(...note.fields.links.filter((one) => one === to));`, `next.push(...note.fields.links.filter((one) => one !== to));`];

test("8.67 · storytree/no-unguarded-list-extend passes, outside inOneWrite, a plain copy of the record's list filled at two push sites (a loop's unshift or push, or spreads of two parts of the same read), and still refuses either fill with a new entry pushed too, after it or in the loop's other branch", () => {
  lint({
    valid: [
      inFile(act(READ, ...SPLIT_BY_LOOP, WRITE_NEXT)),
      inFile(act(READ, ...SPLIT_BY_SPREADS, WRITE_NEXT)),
    ],
    invalid: [
      grown(...SPLIT_BY_LOOP, `next.push(to);`, WRITE_NEXT),
      grown(...SPLIT_BY_SPREADS, `next.push(to);`, WRITE_NEXT),
      grown(EMPTY, `for (const one of note.fields.links) if (one === id) next.push(to); else next.push(one);`, WRITE_NEXT),
    ],
  });
});

const STARTED_IN_SET = [`const next = new Set([to]);`, `for (const one of note.fields.links) next.add(one);`];

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a Set that starts with a new entry and is then filled from the record's list, written back spread, and passes it read, filled and written inside one inOneWrite, or filled from another field", () => {
  lint({
    valid: [
      inFile(inside(READ, ...STARTED_IN_SET, WRITE_NEXT_SPREAD)),
      inFile(act(READ, `const next = new Set([to]);`, `for (const one of note.fields.remedies) next.add(one);`, WRITE_NEXT_SPREAD)),
    ],
    invalid: [grown(...STARTED_IN_SET, WRITE_NEXT_SPREAD)],
  });
});

const COPIED = `const next = [...note.fields.links];`;

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a copy of the record's list with a new object or template literal pushed that only mentions the read (its length), and passes an empty list filled in a for-of over the read with a changed copy of each entry", () => {
  lint({
    valid: [inFile(act(READ, EMPTY, `for (const one of note.fields.links) next.push({ ...one, seen: true });`, WRITE_NEXT))],
    invalid: [
      grown(COPIED, `next.push({ id: to, at: note.fields.links.length });`, WRITE_NEXT),
      grown(COPIED, `next.push(\`\${to} \${note.fields.links.length}\`);`, WRITE_NEXT),
    ],
  });
});

const LENGTH_IN_OBJECT = `{ id: to, at: note.fields.links.length }`;
const LENGTH_IN_TEMPLATE = `\`\${to} \${note.fields.links.length}\``;
const LENGTH_JOINED = `to + " " + note.fields.links.length`;

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a copy of the record's list with a new entry pushed that only mentions the read: a function call given the list, an object, a template literal or a joined string held in a const, and the joined string pushed on the spot", () => {
  const pushed = (...push) => grown(COPIED, ...push, WRITE_NEXT);
  lint({
    valid: [],
    invalid: [
      pushed(`next.push(makeEntry(note.fields.links, to));`),
      pushed(`const entry = ${LENGTH_IN_OBJECT};`, `next.push(entry);`),
      pushed(`const entry = ${LENGTH_IN_TEMPLATE};`, `next.push(entry);`),
      pushed(`const entry = ${LENGTH_JOINED};`, `next.push(entry);`),
      pushed(`next.push(${LENGTH_JOINED});`),
    ],
  });
});

const OVER_READ = `for (const one of note.fields.links)`;
const COPY_EACH = `${OVER_READ} next.push({ ...one });`;
const SEEN_OR_SAME = `${OVER_READ} if (one.id === id) next.push({ ...one, seen: true }); else next.push(one);`;
const HELD_SEEN = `const seen = { ...one, seen: true };`;
const HELD_SEEN_OR_SAME = `${OVER_READ} if (one.id === id) { ${HELD_SEEN} next.push(seen); } else next.push(one);`;

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, an empty list filled in a for-of over the read with a changed copy of each entry and then given a new one, and passes that fill alone, a changed copy (pushed on the spot or held in a const) in one branch with the entry itself in the other, a held changed copy of every entry, and each entry run through a function with nothing else", () => {
  const filled = (...body) => inFile(act(READ, EMPTY, ...body, WRITE_NEXT));
  lint({
    valid: [
      filled(COPY_EACH),
      filled(SEEN_OR_SAME),
      filled(HELD_SEEN_OR_SAME),
      filled(`${OVER_READ} { ${HELD_SEEN} next.push(seen); }`),
      filled(`${OVER_READ} next.push(clean(one));`),
    ],
    invalid: [grown(EMPTY, COPY_EACH, `next.push(to);`, WRITE_NEXT)],
  });
});

const NOT_HAD = `to.filter((m) => !note.fields.links.includes(m))`;
const FRESH = `const fresh = ${NOT_HAD};`;
const KNOWN = [`const known = new Set(note.fields.links);`, `const fresh = to.filter((m) => !known.has(m));`];
const PUSH_FRESH = `next.push(...fresh);`;
const EACH_FRESH = `for (const m of fresh) next.push(m);`;
const PUSH_READ = `next.push(...note.fields.links);`;
const SIZED_FRESH = [`const fresh = [];`, `for (const m of to) fresh.push({ m, at: note.fields.links.length });`];

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, a list that holds the record's list and is also given new entries, by a spread or a for-of, from an expression that only mentions the read (filtered by what the read lacks, mapped or sliced by its length, chosen by a test on it, a literal or a list filled with its length), and passes an empty list, or a copy of the read, given only a spread of the read or of a copy of it (mapped, chosen by a condition, with a ?? fallback, through a function or Object.values)", () => {
  const copied = (entries) => inFile(act(READ, EMPTY, `next.push(...${entries});`, WRITE_NEXT));
  const appended = (entries) => inFile(act(READ, COPIED, `next.push(...${entries});`, WRITE_NEXT));
  const added = (...body) => grown(COPIED, ...body, WRITE_NEXT);
  const copies = [
    `note.fields.links.map((o) => ({ ...o }))`,
    `(to ? note.fields.links : [])`,
    `(note.fields.links ?? [])`,
    `clean(note.fields.links)`,
    `Object.values(note.fields.links)`,
  ];
  lint({
    valid: [...copies.map(copied), ...copies.map(appended)],
    invalid: [
      added(FRESH, PUSH_FRESH),
      added(`next.push(...${NOT_HAD});`),
      added(FRESH, EACH_FRESH),
      added(`for (const m of ${NOT_HAD}) next.push(m);`),
      grown(`const next = new Set(note.fields.links);`, FRESH, `for (const m of fresh) next.add(m);`, WRITE_NEXT_SPREAD),
      added(...KNOWN, PUSH_FRESH),
      grown(EMPTY, FRESH, PUSH_READ, PUSH_FRESH, WRITE_NEXT),
      grown(`const next = ${NOT_HAD};`, PUSH_READ, WRITE_NEXT),
      added(`next.push(...to.map((m) => ({ id: m, at: note.fields.links.length })));`),
      added(`next.push(...to.slice(note.fields.links.length));`),
      added(`next.push(...(note.fields.links.includes(to) ? [] : [to]));`),
      added(`next.push(...((!note.fields.links.includes(to) && [to]) || []));`),
      added(`next.push(...[{ id: to, at: note.fields.links.length }]);`),
      added(...SIZED_FRESH, PUSH_FRESH),
    ],
  });
});

const OWN_LINKS = `next.push(...to.flatMap((one) => one.fields.links));`;
const UNHAD_LINKS = `next.push(...to.flatMap((m) => note.fields.links.includes(m) ? [] : [m]));`;

test("8.67 · storytree/no-unguarded-list-extend refuses, outside inOneWrite, an empty list filled by a flatMap whose callback returns each record's own links and then given a new entry, and a copy of the record's list given by a flatMap only the entries the read lacks, and passes the fill of records' own links alone", () => {
  lint({
    valid: [inFile(act(READ, EMPTY, OWN_LINKS, WRITE_NEXT))],
    invalid: [
      grown(EMPTY, OWN_LINKS, `next.push(id);`, WRITE_NEXT),
      grown(COPIED, UNHAD_LINKS, WRITE_NEXT),
    ],
  });
});
