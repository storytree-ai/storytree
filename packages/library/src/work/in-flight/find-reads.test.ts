import assert from "node:assert/strict";
import { test } from "node:test";

import { connect as connectProject } from "../../project/index.js";
import { DataQuestions } from "../../records/ask/data-questions.js";
import { withStorytree } from "../../testing/library-api.js";
import { testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";

interface Seeded {
  readonly id: string;
  readonly type: string;
  readonly fields: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

function seededLibrary(): { readonly rows: readonly Seeded[]; readonly scarce: readonly { readonly id: string; readonly mark: string }[] } {
  const rows: Seeded[] = [];
  const noon = (date: string): string => `${date}T12:00:00.000Z`;
  const add = (type: string, fields: Record<string, unknown>, updated = "2026-01-01", created = updated): string => {
    const id = `${type}_${(rows.length + 1).toString(16).padStart(12, "0")}`;
    rows.push({ id, type, fields, created_at: noon(created), updated_at: noon(updated) });
    return id;
  };
  const arc = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("arc", { title, intent: "Do it", endState: "Done", ...more }, updated);
  const work = (of: string, title: string, date?: string, updated?: string): string =>
    add("increment", { arc: of, title, objective: "Do it", body: "Red then green", ...(date === undefined ? { status: "proposal" } : { status: "closed", outcome: { disposition: "landed", date } }) }, updated);
  const question = (of: string, title: string, lifecycle: "open" | "settled", updated?: string, more: Record<string, unknown> = {}): string =>
    add("question", { arc: of, title, lifecycle, statement: "Which?", ...more }, updated);
  const fyi = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("fyi", { title, what: "It happened", about: "PR #1", by: "watcher", ...more }, updated);
  const decision = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("decision", { title, status: "accepted", text: "D1. Do it. D2. Always.", ...more }, updated);

  for (let n = 0; n < 120; n += 1) {
    const owner = arc(`Common arc ${n}`, undefined, n % 10 === 0 ? { parked: true } : {});
    work(owner, `Common step ${n}`, "2026-01-02");
    work(owner, `Common next step ${n}`, n % 2 === 0 ? "2026-01-03" : undefined);
    question(owner, `Common question ${n}`, n % 4 === 0 ? "open" : "settled");
    const message = fyi(`Common message ${n}`);
    if (n % 2 === 0) fyi(`Common newer message ${n}`, undefined, { replaces: [message] });
    const rule = decision(`Common rule ${n}`);
    if (n % 3 === 0) decision(`Common later rule ${n}`, undefined, { supersedes: [rule] });
    if (n % 3 === 1) decision(`Common narrower rule ${n}`, undefined, { narrows: [rule] });
  }

  const closedArc = arc("Scarce finished arc", "2026-02-01");
  const closedStep = work(closedArc, "Scarce landed step", "2026-03-01", "2026-02-02");
  work(closedArc, "Helper last step", "2026-03-05");
  const askedArc = arc("Scarce asked arc", "2026-02-14");
  work(askedArc, "Helper asked step", "2026-03-02");
  const openQuestion = question(askedArc, "Scarce question", "open", "2026-02-13");
  const openArc = arc("Scarce open arc", "2026-02-12");
  const openStep = work(openArc, "Scarce next step", undefined, "2026-02-11");
  work(openArc, "Helper done step", "2026-03-03");
  const parkedArc = arc("Scarce parked arc", "2026-02-10", { parked: true });
  work(parkedArc, "Helper parked step", "2026-03-04");
  const emptyArc = arc("Scarce empty arc", "2026-02-09");
  const liveFyi = fyi("Scarce message", "2026-02-08");
  const replacedFyi = fyi("Scarce old message", "2026-02-03");
  add("fyi", { title: "Helper later message", replaces: [replacedFyi] }, "2026-01-01", "2026-03-09");
  add("question", { arc: closedArc, title: "Helper answer", lifecycle: "settled", statement: "Which?", replaces: [replacedFyi] }, "2026-01-01", "2026-03-07");
  const liveRule = decision("Scarce standing rule", "2026-02-07");
  add("decision", { title: "Helper proposal", status: "proposed", text: "D1. Maybe.", supersedes: [liveRule] });
  const superseded = decision("Scarce old rule", "2026-02-04");
  decision("Helper new rule", undefined, { supersedes: [superseded] });
  const narrowed = decision("Scarce narrowed rule", "2026-02-06");
  decision("Helper narrowing rule", undefined, { narrows: [narrowed] });
  const clauses = decision("Scarce clause rule", "2026-02-05");
  decision("Helper clause rule", undefined, { supersedesClauses: [{ decision: clauses, clauses: ["D2"] }] });

  return {
    rows,
    scarce: [
      { id: askedArc, mark: "active 2026-02-14" },
      { id: openQuestion, mark: "open 2026-02-13" },
      { id: openArc, mark: "active 2026-02-12" },
      { id: openStep, mark: "proposal 2026-02-11" },
      { id: parkedArc, mark: "parked 2026-02-10" },
      { id: emptyArc, mark: "active 2026-02-09" },
      { id: liveFyi, mark: "2026-02-08" },
      { id: liveRule, mark: "accepted 2026-02-07" },
      { id: narrowed, mark: "narrowed 2026-02-06" },
      { id: clauses, mark: "narrowed 2026-02-05" },
      { id: superseded, mark: "superseded 2026-02-04" },
      { id: replacedFyi, mark: "replaced 2026-03-07" },
      { id: closedStep, mark: "closed landed 2026-03-01" },
      { id: closedArc, mark: "closed 2026-03-05" },
    ],
  };
}

test("27.11 · findByTitle reads the library's records the same number of times for a word many titles hold as for a word few hold, with and without history, each lookup giving its hits", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async () => {
    const storytree = await connectProject({ url: testServerUrl(), maxConnections: 1 });
    try {
      const project = await storytree.openProject(name);
      const { rows, scarce } = seededLibrary();
      await withTestClient(async (client) => {
        await client.query(
          `INSERT INTO record (id, type, version, fields, created_at, updated_at)
             SELECT id, type, 1, fields, created_at, updated_at
               FROM jsonb_to_recordset($1::jsonb) AS seeded(id text, type text, fields jsonb, created_at timestamptz, updated_at timestamptz)`,
          [JSON.stringify(rows)],
        );
        await client.query("ANALYZE record");
      }, `storytree_${name}`);

      const readSoFar = async (): Promise<number> => {
        await project.pool.query("SELECT pg_stat_force_next_flush()");
        const { rows: counted } = await project.pool.query<{ read: string }>(
          "SELECT coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) AS read FROM pg_stat_user_tables WHERE relid = 'record'::regclass",
        );
        return Number(counted[0]!.read);
      };
      const questions = new DataQuestions(project.pool);
      const lookup = async (word: string, history: boolean): Promise<{ hits: { id: string; mark: string }[]; read: number }> => {
        const before = await readSoFar();
        const hits = await questions.findByTitle([word], { history });
        return { hits: hits.map(({ id, mark }) => ({ id, mark })), read: (await readSoFar()) - before };
      };

      const fewCurrent = await lookup("scarce", false);
      const manyCurrent = await lookup("common", false);
      const fewAll = await lookup("scarce", true);
      const manyAll = await lookup("common", true);

      assert.deepEqual(fewAll.hits, scarce, "every check is met by a title holding the rare word, each hit in order with its mark");
      assert.deepEqual(fewCurrent.hits, scarce.slice(0, 10), "without history the superseded, replaced and closed ones are left out");
      assert.equal(manyCurrent.hits.length, 20, "the common word is held by more titles than one answer gives");
      assert.equal(manyAll.hits.length, 20, "the common word is held by more titles than one answer gives, with history");
      assert.ok(fewCurrent.read >= rows.length && fewAll.read >= rows.length, `the counters saw each lookup read the library of ${rows.length} records: ${fewCurrent.read}, ${fewAll.read}`);
      assert.deepEqual(
        { current: manyCurrent.read, history: manyAll.read },
        { current: fewCurrent.read, history: fewAll.read },
        `records read for the common word (actual) and the rare word (expected), in a library of ${rows.length} records`,
      );
    } finally {
      await storytree.close();
    }
  });
});
