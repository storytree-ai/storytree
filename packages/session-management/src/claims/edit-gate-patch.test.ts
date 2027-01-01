import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { fc, propertyCheck } from "@storytree/property-checks";
import { git, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { editGate, editIn } from "../hooks/edit-gate.js";
import { patchEdits } from "../hooks/patch-files.js";
import { declaredInTests } from "../testing/declared.js";
import { storytreeHome } from "../testing/hook-world.js";
import { claim } from "./claims.js";
import { editRefusal } from "./edit-gate.js";

const FIELDS = {
  lead: ["    ", "", "  ", "\t", "\u00a0", "\u0085", "\u3000"],
  trail: ["", " ", "\t", "\u00a0", "\u0085", "\u2028"],
  dash: ["-", "\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212"],
  apostrophe: ["'", "\u2018", "\u2019", "\u201a", "\u201b"],
  quote: ['"', "\u201c", "\u201d", "\u201e", "\u201f"],
  gap: [" ", "\u00a0", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009", "\u200a", "\u202f", "\u205f", "\u3000"],
} as const;

type Field = keyof typeof FIELDS;
type Style = Record<Field, string>;
type Line = { text: string };
type Op = { sign: " " | "-" | "+"; written: string; line?: Line };
type Hunk = { ops: Op[]; under?: string; endOfFile?: boolean; stray?: boolean };

const TYPOGRAPHY = ["dash", "apostrophe", "quote", "gap"] as const;
const PLAIN = Object.fromEntries(Object.entries(FIELDS).map(([field, all]) => [field, all[0]])) as Style;

const spelled = (field: Field) => fc.oneof({ weight: 3, arbitrary: fc.constant<string>(FIELDS[field][0]) }, { weight: 1, arbitrary: fc.constantFrom<string>(...FIELDS[field]) });
const style: fc.Arbitrary<Style> = fc.record({ lead: spelled("lead"), trail: spelled("trail"), dash: spelled("dash"), apostrophe: spelled("apostrophe"), quote: spelled("quote"), gap: spelled("gap") });

const otherThan = (from: Style, field: Field, n: number): Style => {
  const all: readonly string[] = FIELDS[field];
  return { ...from, [field]: all[(all.indexOf(from[field]) + 1 + (n % (all.length - 1))) % all.length]! };
};

const differing = (from: Style, pass: number, n: number): Style => {
  if (pass === 0) return from;
  if (pass === 1) return otherThan(from, "trail", n);
  if (pass === 2) return otherThan(n % 2 === 0 ? from : otherThan(from, "trail", n), "lead", n);
  return otherThan(n % 2 === 0 ? from : otherThan(from, "lead", n), TYPOGRAPHY[n % TYPOGRAPHY.length]!, n);
};

const written = (id: number, its: Style): string => {
  const core = `"f${id}.ts": "${id} - it's",`.replaceAll('"', its.quote).replaceAll("'", its.apostrophe).replaceAll("-", its.dash).replaceAll(" ", its.gap);
  return `${its.lead}${core}${its.trail}`;
};

const NOWHERE: readonly ((line: string) => string)[] = [
  (line) => `${line}\u200b`,
  (line) => `\ufeff${line}`,
  (line) => line.slice(0, -1),
  (line) => line.replace(" - ", "\u2000-\u2000"),
  (line) => line.replace(" - ", "\u1680-\u1680"),
  (line) => line.replace(" - ", " \ufe58 "),
  (line) => line.replaceAll('"', "\u2033"),
];

const site = fc.record({
  lines: fc.array(fc.record({ removed: fc.boolean(), style, pass: fc.nat(3) }), { minLength: 1, maxLength: 3 }),
  added: fc.array(fc.record({ at: fc.nat(3), style }), { maxLength: 2 }),
  pass: fc.nat(3),
  section: fc.nat(2),
  anchor: fc.constantFrom("none", "own", "twin"),
  anchorStyle: style,
  anchorPass: fc.nat(3),
  anchorCopy: fc.boolean(),
  anchorTrail: fc.constantFrom("", "", " ", "\t", "\u3000"),
  decoy: fc.constantFrom("none", "before", "between", "passed"),
  decoyPass: fc.nat(3),
  turn: fc.nat(41),
  appendOnly: fc.constantFrom(false, false, false, true),
  blankEnd: fc.constantFrom(false, false, true),
  blankAfter: fc.boolean(),
  revisit: fc.option(fc.record({ later: fc.nat(1), pass: fc.nat(3) }), { nil: undefined }),
});

const stray = fc.record({
  section: fc.nat(2),
  at: fc.nat(4),
  kind: fc.constantFrom("unknown", "lookalike", "lost-anchor", "not-at-end"),
  site: fc.nat(3),
  mangle: fc.nat(NOWHERE.length - 1),
});

const linesOf = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== "");

type Site = typeof site extends fc.Arbitrary<infer T> ? T : never;
type Stray = typeof stray extends fc.Arbitrary<infer T> ? T : never;
type Added = Op & { line: Line; id: number };

const laidOut = (sites: readonly Site[], tail: Site | undefined) => {
  let ids = 0;
  const next = () => ids++;
  const sections: Hunk[][] = [[], [], []];
  const moved: (number | undefined)[] = [undefined, undefined, undefined];
  const regions: Line[][] = [];
  const blocks: number[] = [];

  const plus = (its: Style): Added => {
    const id = next();
    const text = written(id, its);
    return { sign: "+", written: text, line: { text }, id };
  };

  const place = (one: Site, index: number, last: boolean) => {
    const at = last ? 0 : one.section;
    const region: Line[] = [];
    regions.push(region);
    const anchor = last ? "none" : one.decoy === "before" ? "own" : one.anchor;
    const appendOnly = !last && one.appendOnly;
    const pass = !last && one.decoy === "between" ? Math.min(one.pass, 2) : one.pass;
    const block = one.lines.map((line, nth) => {
      const id = next();
      return { id, removed: line.removed, style: line.style, file: differing(line.style, nth === 0 ? pass : Math.min(line.pass, pass), one.turn + nth) };
    });
    blocks.push(block[0]!.id);
    const copy = (copyPass: number): Line[] => block.map((line, nth) => ({ text: written(line.id, differing(line.style, copyPass, one.turn + nth + 1)) }));
    const target = block.map((line) => ({ text: written(line.id, line.file) }));

    let under: string | undefined;
    if (anchor !== "none") {
      const id = anchor === "twin" ? block[0]!.id : next();
      const pattern = { ...(anchor === "twin" ? block[0]!.style : one.anchorStyle), trail: "" };
      const copied = anchor === "own" && one.decoy === "before" && one.anchorCopy;
      const anchorPass = anchor === "twin" ? 0 : copied ? Math.min(one.anchorPass, 2) : one.anchorPass;
      under = written(id, pattern);
      if (copied) region.push({ text: written(id, differing(pattern, anchorPass + 1 + (one.turn % (3 - anchorPass)), one.turn)) });
      if (one.decoy === "before" && !last) region.push(...copy(one.decoyPass));
      region.push({ text: written(id, differing(pattern, anchorPass, one.turn)) }, { text: written(next(), PLAIN) });
    }
    if (last && one.decoy !== "none") region.push(...copy(one.decoyPass), { text: written(next(), PLAIN) });
    if (!last && one.decoy === "between") region.push(...copy(pass + 1 + (one.decoyPass % (3 - pass))));
    if (one.decoy === "passed" && moved[at] !== undefined) regions[moved[at]!]!.unshift(...copy(one.decoyPass));
    region.push(...target);
    if (!last) region.push(...(one.blankAfter ? [{ text: "" }] : []), { text: written(next(), PLAIN) });

    const needsOne = one.added.length === 0 && (appendOnly || !block.some((line) => line.removed));
    const news = (needsOne ? [{ at: 0, style: one.anchorStyle }] : one.added).map((each) => ({ ...each, op: plus(each.style) }));
    const ops: Op[] = appendOnly ? news.map((each) => each.op) : block.map((line, nth) => ({ sign: line.removed ? "-" : " ", written: written(line.id, line.style), line: target[nth]! }));
    if (!appendOnly) for (const each of [...news].reverse()) ops.splice(each.at % (block.length + 1), 0, each.op);
    if (!appendOnly && one.blankEnd) ops.push({ sign: " ", written: "" });
    sections[at]!.push({ ops, ...(under === undefined ? {} : { under: `${under}${one.anchorTrail}` }), ...(last ? { endOfFile: true } : {}) });
    if (!appendOnly || under !== undefined) moved[at] = index;
    if (!last && !appendOnly) revisit(one, index, at, news[0]);
  };

  const revisit = (one: Site, index: number, at: number, first: { style: Style; op: Added } | undefined) => {
    if (first === undefined || one.revisit === undefined || at >= 2) return;
    const later = at + 1 + (one.revisit.later % (2 - at));
    sections[later]!.push({ ops: [{ sign: "-", written: written(first.op.id, differing(first.style, one.revisit.pass, one.turn)), line: first.op.line }, plus(PLAIN)] });
    moved[later] = index;
  };

  sites.forEach((one, index) => place(one, index, false));
  if (tail !== undefined) place(tail, sites.length, true);
  return { next, sections, blocks, base: [{ text: written(next(), PLAIN) }, ...regions.flat()] };
};

const addStrays = (strays: readonly Stray[], siteCount: number, { next, sections, blocks }: ReturnType<typeof laidOut>) => {
  strays.forEach((one) => {
    const id = blocks[one.site % siteCount]!;
    const gone = one.kind === "unknown" ? written(next(), PLAIN) : one.kind === "lookalike" ? NOWHERE[one.mangle]!(written(id, PLAIN)) : written(id, PLAIN);
    const hunk: Hunk = {
      ops: [{ sign: "-", written: gone }, { sign: "+", written: written(next(), PLAIN) }],
      ...(one.kind === "lost-anchor" ? { under: written(next(), PLAIN) } : {}),
      ...(one.kind === "not-at-end" ? { endOfFile: true } : {}),
      stray: true,
    };
    sections[one.section]!.splice(one.at % (sections[one.section]!.length + 1), 0, hunk);
  });
};

const leftBy = (base: readonly Line[], sections: readonly Hunk[][]): Line[] => {
  const model = [...base];
  for (const hunks of sections) {
    const appended: Line[] = [];
    for (const { ops, stray: nowhere } of hunks) {
      if (nowhere) continue;
      const start = ops.find((op) => op.sign !== "+")?.line;
      if (start === undefined) {
        appended.push(...ops.map((op) => op.line!));
        continue;
      }
      let at = model.indexOf(start);
      let replacing = false;
      for (const op of ops) {
        if (op.sign === "+") {
          if (!replacing && at === model.length) appended.push(op.line!);
          else model.splice(at++, 0, op.line!);
        } else if (op.line !== undefined) {
          at = model.indexOf(op.line);
          replacing = op.sign === "-";
          if (replacing) model.splice(at, 1);
          else at++;
        }
      }
    }
    model.push(...appended);
  }
  return model;
};

const patchOf = (file: string, added: readonly Line[] | undefined, sections: readonly Hunk[][], bareFirst: boolean): string => {
  const lines = ["*** Begin Patch", ...(added === undefined ? [] : [`*** Add File: ${file}`, ...added.map((line) => `+${line.text}`)])];
  for (const hunks of sections) {
    if (hunks.length === 0) continue;
    lines.push(`*** Update File: ${file}`);
    hunks.forEach((hunk, index) => {
      if (hunk.under !== undefined) lines.push(`@@ ${hunk.under}`);
      else if (index > 0 || !bareFirst) lines.push("@@");
      lines.push(...hunk.ops.map((op) => (op.sign === " " && op.written === "" ? "" : `${op.sign}${op.written}`)));
      if (hunk.endOfFile) lines.push("*** End of File");
    });
  }
  return [...lines, "*** End Patch"].join("\n");
};

const codexEdits = (file: string) => fc.record({
  sites: fc.array(site, { minLength: 1, maxLength: 4 }),
  tail: fc.option(site, { nil: undefined }),
  strays: fc.array(stray, { maxLength: 2 }),
  ends: fc.array(fc.constantFrom("\n", "\n", "\r\n"), { minLength: 1, maxLength: 4 }),
  crlf: fc.boolean(),
  finalEnd: fc.boolean(),
  added: fc.constantFrom(false, false, false, true),
  stale: fc.boolean(),
  bareFirst: fc.boolean(),
}).map(({ sites, tail, strays, ends, crlf, finalEnd, added, stale, bareFirst }) => {
  const layout = laidOut(sites, tail);
  addStrays(strays, sites.length, layout);
  const { base, sections } = layout;
  const onDisk = base.map((line, index) => `${line.text}${index === base.length - 1 && !finalEnd ? "" : crlf ? ends[index % ends.length] : "\n"}`).join("");
  return {
    disk: added ? (stale ? "{}\n" : undefined) : onDisk,
    patch: patchOf(file, added ? base : undefined, sections, bareFirst),
    after: linesOf(leftBy(base, sections).map((line) => line.text).join("\n")),
  };
});

const JSON_FILE = "packages/visitor-can-sign-up/src/capability.json";

async function withCheckout(body: (world: { checkout: string; library: Library; log: ActivityLog; project: string; as: (session: string) => Parameters<typeof editRefusal>[0] }) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      mkdirSync(path.join(checkout, path.dirname(JSON_FILE)), { recursive: true });
      await body({ checkout, library, log, project, as: (session) => ({ log, library, project, session, harness: "codex", folder: checkout }) });
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
}

test("5.137 · the edit gate judges a capability.json a random Codex apply_patch edits, on disk or added by the same patch, by the lines Codex leaves, blank lines and line ends aside, with the file on disk as its base: hunk lines differing in White_Space at either end or in typographic quotes, dashes and spaces, hunks under an @@ line or closed by *** End of File or only adding, several Update File sections, LF and CRLF files, and a hunk that stands nowhere changing nothing (escape_851e2d4506e5)", async (t) => {
  await withCheckout(async ({ checkout, as }) => {
    const fileOf = (nth: number) => `packages/visitor-can-sign-up/src/part${nth}/capability.json`;
    const batches = fc.array(codexEdits(JSON_FILE), { minLength: 24, maxLength: 24 })
      .map((batch) => Object.assign(batch, { [fc.toStringMethod]: () => `${batch.length} patches, the failing one named below` }));
    await propertyCheck(t, { why: { pattern: "escape_851e2d4506e5" }, runs: 1 }, fc.asyncProperty(batches, async (batch) => {
      const edits = batch.map((one, nth) => ({ ...one, file: fileOf(nth), patch: one.patch.replaceAll(`File: ${JSON_FILE}\n`, `File: ${fileOf(nth)}\n`) }));
      for (const { file, disk } of edits) {
        mkdirSync(path.join(checkout, path.dirname(file)), { recursive: true });
        if (disk === undefined) rmSync(path.join(checkout, file), { force: true });
        else writeFileSync(path.join(checkout, file), disk);
      }
      const judged = new Map<string, { lines: string[]; base: string | undefined }>();
      await editRefusal(as("A"), checkout, edits.flatMap(({ patch }) => patchEdits(patch)), async (_checkout, files, _tree, readText, readBase) => {
        for (const file of files) judged.set(file, { lines: linesOf(readText(file)), base: readBase?.(file) });
        return new Map();
      });
      for (const { file, disk, patch, after } of edits) assert.deepEqual(judged.get(file), { lines: after, base: disk }, JSON.stringify({ file, disk, patch }));
    }));
  });
});

const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

async function withSignUp(body: (world: { checkout: string; project: string; reset: string; terms: string; answer: (files: Parameters<typeof editRefusal>[2]) => Promise<(string | undefined)[] | undefined> }) => Promise<void>): Promise<void> {
  await withCheckout(async ({ checkout, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const [form, reset, terms] = (await Promise.all(["1 · Email form", "2 · Password reset", "3 · Terms"].map(async (title) => (await library.addCapability({ title, story: story.id })).id))) as [string, string, string];
    const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
    const park = async (title: string, capabilities: string[]) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
    const mine = await park("email form", [form]);
    assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);
    assert.equal((await claim(as("B"), reset, "the reset link")).ok, true);
    await body({
      checkout,
      project,
      reset,
      terms,
      answer: async (files) => {
        const refusal = await editRefusal(as("A"), checkout, files, declaredInTests);
        return refusal && [refusal.refused, "capability" in refusal ? refusal.capability : undefined];
      },
    });
  });
}

test("5.137 · a Codex apply_patch whose hunk is indented or quoted differently from a capability.json is refused for the capability another session holds that the patch names, on disk or added by the same patch, and for an unlisted one it adds but not for one a context line leaves as it was, while Claude Code's Edit still matches exactly", async () => {
  await withSignUp(async ({ checkout, reset, terms, answer }) => {
    const entries = ["{", '  "exceptions": {', '    "form.ts": "1 · Email form",', '    "reset.ts": "2 · Password reset"', "  }", "}"];
    writeFileSync(path.join(checkout, JSON_FILE), `${entries.join("\n")}\n`);
    const renaming = ['-        "form.ts": "1 · Email form",', '+    "form.ts": "2 · Password reset",'];

    assert.deepEqual(await answer(patchEdits(patch(`*** Update File: ${JSON_FILE}`, "@@", ...renaming))), ["held", reset], "a hunk indented more than the file");
    const added = "packages/visitor-can-sign-up/docs/capability.json";
    assert.deepEqual(await answer(patchEdits(patch(`*** Add File: ${added}`, ...[entries[0]!, entries[1]!, entries[2]!, '    "new.ts": "1 · Email form"', entries[4]!, entries[5]!].map((line) => `+${line}`), `*** Update File: ${added}`, "@@", ...renaming))), ["held", reset], "a file added and then updated in one patch");
    const adding = patch(`*** Update File: ${JSON_FILE}`, "@@ \u201cexceptions\u201d: {", '+    "terms.ts": "3 · Terms",', ' "form.ts": "1 \u00b7 Email form",', ' \u201creset.ts\u201d: \u201c2 · Password reset\u201d');
    assert.deepEqual(await answer(patchEdits(adding)), ["unlisted", terms], "the added entry's capability is asked for, not the one a loosely written context line leaves as it was");
    assert.equal(await answer([{ path: JSON_FILE, replacements: [{ old_string: '        "form.ts": "1 · Email form",', new_string: '    "form.ts": "2 · Password reset",' }] }]), undefined, "an Edit whose old_string is indented differently matches nothing");
  });
});

test("5.137 · a Codex apply_patch whose sections spell one capability.json differently is refused for a held capability that only the earlier section names: the later one spelled through ./ or .. or absolute under the session's folder, or a file added under one spelling and updated under another", async () => {
  await withSignUp(async ({ checkout, reset, answer }) => {
    const entries = ["{", '  "exceptions": {', '    "form.ts": "1 · Email form"', "  }", "}"];
    writeFileSync(path.join(checkout, JSON_FILE), `${entries.join("\n")}\n`);
    const through = (command: string) => answer(editIn("codex", { hook_event_name: "PreToolUse", session_id: "A", cwd: checkout, tool_name: "apply_patch", tool_input: { command } })!.files);
    const adding = ["@@", '   "exceptions": {', '+    "reset.ts": "2 · Password reset",'];
    const harmless = ["@@", '-    "form.ts": "1 · Email form"', '+    "form.ts": "1 · Email form",', '+    "new.ts": "1 · Email form"'];
    const twice = (first: string, second: string) => patch(`*** Update File: ${first}`, ...adding, `*** Update File: ${second}`, ...harmless);

    assert.deepEqual(await through(twice(JSON_FILE, `./${JSON_FILE}`)), ["held", reset], "then ./");
    assert.deepEqual(await through(twice(JSON_FILE, "packages/visitor-can-sign-up/src/../src/capability.json")), ["held", reset], "then ..");
    assert.deepEqual(await through(twice(JSON_FILE, path.join(checkout, JSON_FILE))), ["held", reset], "then absolute");
    const added = "packages/visitor-can-sign-up/docs/capability.json";
    const naming = [...entries.slice(0, 2), '    "reset.ts": "2 · Password reset",', ...entries.slice(2)];
    assert.deepEqual(await through(patch(`*** Add File: ${added}`, ...naming.map((line) => `+${line}`), "*** Update File: packages/visitor-can-sign-up/docs/../docs/capability.json", ...harmless)), ["held", reset], "added, then updated under another spelling");
  });
});

const SOURCE = "packages/visitor-can-sign-up/src";
const DRAFT = `${SOURCE}/draft.json`;
const FORM = "1 · Email form";
const RESET = "2 · Password reset";

test("5.137 · two Codex hunks that remove identical capability.json lines in one Update File section replace the first and second lines in that order, leaving neither old line (hit 11296)", async () => {
  await withCheckout(async ({ checkout, as }) => {
    writeFileSync(path.join(checkout, JSON_FILE), `${["{", '  "exceptions": {', `    "same.ts": "${FORM}",`, `    "same.ts": "${FORM}",`, `    "last.ts": "${FORM}"`, "  }", "}"].join("\n")}\n`);
    let judged: string[] | undefined;
    const refusal = await editRefusal(as("A"), checkout, patchEdits(patch(`*** Update File: ${JSON_FILE}`, "@@", `-    "same.ts": "${FORM}",`, `+    "same.ts": "${RESET}",`, "@@", `-    "same.ts": "${FORM}",`, '+    "same.ts": "3 · Terms",')), async (_checkout, files, _tree, readText) => {
      assert.deepEqual(files, [JSON_FILE]);
      judged = linesOf(readText(JSON_FILE));
      return new Map();
    });
    assert.equal(refusal, undefined);
    assert.deepEqual(judged, ["{", '  "exceptions": {', `    "same.ts": "${RESET}",`, '    "same.ts": "3 · Terms",', `    "last.ts": "${FORM}"`, "  }", "}"]);
  });
});

test("5.137 · a Codex hunk whose only old line was consumed by the previous hunk in the same Update File section stands nowhere and leaves no added line (hit 11296)", async () => {
  await withCheckout(async ({ checkout, as }) => {
    writeFileSync(path.join(checkout, JSON_FILE), `${["{", '  "exceptions": {', `    "form.ts": "${FORM}",`, `    "reset.ts": "${RESET}",`, `    "last.ts": "${FORM}"`, "  }", "}"].join("\n")}\n`);
    let judged: string[] | undefined;
    const refusal = await editRefusal(as("A"), checkout, patchEdits(patch(`*** Update File: ${JSON_FILE}`, "@@", `-    "form.ts": "${FORM}",`, `-    "reset.ts": "${RESET}",`, `+    "new.ts": "${FORM}",`, "@@", `-    "reset.ts": "${RESET}",`, `+    "other.ts": "${RESET}",`)), async (_checkout, files, _tree, readText) => {
      assert.deepEqual(files, [JSON_FILE]);
      judged = linesOf(readText(JSON_FILE));
      return new Map();
    });
    assert.equal(refusal, undefined);
    assert.deepEqual(judged, ["{", '  "exceptions": {', `    "new.ts": "${FORM}",`, `    "last.ts": "${FORM}"`, "  }", "}"]);
  });
});

const declaring = (exceptions: Record<string, string>): string => `${JSON.stringify({ exceptions }, null, 2)}\n`;
const unchanged = ["@@", " {"];

test("5.137 · a Codex apply_patch that moves or deletes is judged at each path by what it leaves there: refused for a held capability that only the moved text names, the new path absent or present, for one displaced at the new path, and for one that leaves with a capability.json moved away, moved onto itself or deleted though no hunk changes its entry, and not asked for one the new path had and keeps (escape_851e2d4506e5)", async () => {
  await withSignUp(async ({ checkout, reset, answer }) => {
    const write = (file: string, exceptions: Record<string, string>) => writeFileSync(path.join(checkout, file), declaring(exceptions));
    const judged = (...lines: string[]) => answer(patchEdits(patch(...lines)));
    const moving = (from: string, to: string, ...hunk: string[]) => judged(`*** Update File: ${from}`, `*** Move to: ${to}`, ...hunk);
    const adding = ["@@", '   "exceptions": {', `+    "new.ts": "${FORM}",`];

    write(DRAFT, { "reset.ts": RESET });
    assert.deepEqual(await moving(DRAFT, "packages/visitor-can-sign-up/docs/capability.json", ...unchanged), ["held", reset], "moved to a new path, from a file that is not a capability.json");
    write(DRAFT, { "form.ts": FORM });
    write(JSON_FILE, { "form.ts": FORM });
    assert.deepEqual(await moving(DRAFT, JSON_FILE, "@@", `-    "form.ts": "${FORM}"`, `+    "form.ts": "${RESET}"`), ["held", reset], "moved over an existing file, named by the moved text's hunk");
    write(JSON_FILE, { "form.ts": FORM, "reset.ts": RESET });
    assert.deepEqual(await moving(DRAFT, JSON_FILE, ...unchanged), ["held", reset], "an entry the move displaces");
    write(DRAFT, { "reset.ts": RESET, "form.ts": FORM, "new.ts": FORM });
    assert.equal(await moving(DRAFT, JSON_FILE, ...unchanged), undefined, "an entry the new path had and keeps");

    write(JSON_FILE, { "form.ts": FORM, "reset.ts": RESET });
    assert.deepEqual(await moving(JSON_FILE, `${SOURCE}/old.json`, ...adding), ["held", reset], "an entry that leaves with the source");
    assert.deepEqual(await moving(JSON_FILE, `./${JSON_FILE}`, ...adding), ["held", reset], "moved onto itself");
    assert.deepEqual(await judged(`*** Update File: ${JSON_FILE}`, ...adding, `*** Delete File: ${JSON_FILE}`), ["held", reset], "updated, then deleted");
  });
});

test("5.137 · the hook before a file-edit tool, given a Codex patch that moves a file from a subfolder of the checkout, reads the moved text on disk against that folder and refuses the capability another session holds that only it names (escape_851e2d4506e5)", async () => {
  await withSignUp(async ({ checkout, project }) => {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      writeMarker(checkout, `${JSON.stringify({ project })}\n`);
      await approveCheckout(checkout, project, home);
      git(checkout, "init");
      writeFileSync(path.join(checkout, DRAFT), declaring({ "reset.ts": RESET }));
      const under = (file: string) => path.posix.relative("packages", file);
      const command = patch(`*** Update File: ${under(DRAFT)}`, `*** Move to: ${under(JSON_FILE)}`, ...unchanged);
      const failures: unknown[] = [];

      const answer = await editGate("codex", { hook_event_name: "PreToolUse", session_id: "A", cwd: path.join(checkout, "packages"), tool_name: "apply_patch", tool_input: { command } }, declaredInTests, { home }, home, (_stage, error) => failures.push(error), 60_000);

      assert.deepEqual(failures, []);
      assert.ok(answer !== undefined, "the move was let through");
      const { decision, reason } = JSON.parse(answer) as { decision?: string; reason?: string };
      assert.equal(decision, "block", answer);
      assert.match(reason!, /it is in "2 · Password reset" \(.*Codex session B holds it/);
    });
  });
});
