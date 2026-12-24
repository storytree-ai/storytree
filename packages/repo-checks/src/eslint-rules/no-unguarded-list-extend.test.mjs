import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unguarded-list-extend";
const LOST = (method, field) => `${method} writes back the whole list ${field} built from an earlier read, so another writer's entry added in between is lost (escape_138a45787e59): `;
const asFunction = (method, field) => ({ method, message: `${LOST(method, field)}give ${method} a function of the stored fields, (stored) => ({ ${field}: [...] }), which runs inside the write` });
const inOneWrite = (method, field) => ({ method, message: `${LOST(method, field)}read the record and edit it inside one inOneWrite` });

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
