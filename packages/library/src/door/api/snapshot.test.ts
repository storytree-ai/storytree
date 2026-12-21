import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connect as dial, createServer, type AddressInfo, type Socket } from "node:net";
import { test } from "node:test";

import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { connect, RestoreRefusedError, type Library, type ProjectSnapshot, type SnapshotPage, type Storytree } from "../../index.js";
import { connect as connectWithSeams } from "../../project/open/storytree.js";

async function withServer(projects: readonly string[], body: (storytree: Storytree) => Promise<void>): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(storytree);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases(projects.map((name) => `storytree_${name}`));
    }
  }
}

async function fill(library: Library): Promise<void> {
  const story = await library.addStory({ title: "The kettle", description: "It boils water." }, { actor: "tester" });
  const capability = await library.addCapability({ story: story.id, title: "1 · Heating" });
  await library.addContract({ capability: capability.id, title: "1.1 · It reaches the boil" });
  const decision = await library.recordDecision({ title: "One element", text: "It heats with one element.", status: "accepted", frontCoverOf: capability.id },
    { actor: "tester", outsideRead: async () => ["WebFetch https://example.com/kettles"] });
  const note = await library.defineTerm({ term: "Delivery", meaning: "The relay clicks.", links: [decision.id] });
  await library.editNote(note.id, { meaning: "The relay clicks twice." });
  const gone = await library.defineTerm({ term: "Delivery", meaning: "A whistle, left out.", links: [decision.id] });
  await library.retire(gone.id, "not in this kettle");
}

test("1.6 snapshot returns every record of the project and its whole history, as they stood at one moment", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const history = await library.history();
    const live = (await library.search("")).map(({ id }) => id).sort();

    const snapshot = await storytree.snapshot(name);

    assert.equal(snapshot.project, name);
    assert.deepEqual(snapshot.history.map(({ seq }) => seq), history.map(({ seq }) => seq), "the whole history, in order");
    assert.ok(snapshot.history.some(({ action, actor }) => action === "retired") && snapshot.history.some(({ actor }) => actor === "tester"));
    const ids = snapshot.records.map(({ id }) => id);
    for (const id of live) assert.ok(ids.includes(id), `the live note ${id} is in the snapshot`);
    assert.ok(!snapshot.records.some(({ fields }) => JSON.stringify(fields).includes("whistle")), "a retired record is only in the history");
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, "a snapshot is plain data, as a file holds it");

    const [during] = await Promise.all([storytree.snapshot(name), library.defineTerm({ term: "Delivery", meaning: "Written during the snapshot." })]);
    const recorded = new Set(during.history.map(({ recordId }) => recordId));
    assert.ok(during.records.every(({ id }) => recorded.has(id)), "no record without its history");
    await library.close();
  });
});

test("1.7 restore into an empty project gives back the same records and history, and the next write continues after them", async () => {
  const [name, copy] = [uniqueProjectName(), uniqueProjectName()];
  await withServer([name, copy], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const snapshot = await storytree.snapshot(name);

    await storytree.restore(copy, snapshot);

    const restored = await storytree.openProject(copy);
    const again = await storytree.snapshot(copy);
    assert.deepEqual(again.records, snapshot.records, "the same records");
    assert.deepEqual(again.history, snapshot.history, "the same history: sequence numbers, actors, reasons, marks of outside text read and times");
    assert.ok(again.history.some(({ outsideRead }) => outsideRead?.[0] === "WebFetch https://example.com/kettles"), "the mark of outside text read is restored");
    assert.deepEqual(await restored.projectTree(), await library.projectTree());
    const last = snapshot.history.at(-1)?.seq ?? 0;
    const next = await restored.defineTerm({ term: "Delivery", meaning: "After the restore." });
    const [entry] = await restored.history({ id: next.id });
    assert.ok(entry !== undefined && entry.seq > last, `the next write continues after ${last}, got ${entry?.seq}`);
    await library.close();
    await restored.close();
  });
});

test("1.8 restoring into a project that holds any record or history is refused, naming it, and writes nothing", async () => {
  const [name, busy, runsOnly] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withServer([name, busy, runsOnly], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const snapshot = await storytree.snapshot(name);

    await assert.rejects(storytree.restore(name, snapshot), (error: unknown) => error instanceof RestoreRefusedError && error.message.includes(name));

    const run = { commit: "a".repeat(40), at: "2026-09-28T00:00:00.000Z", by: "a local test run", verdicts: [] };
    await storytree.restore(runsOnly, { ...snapshot, project: runsOnly, records: [], history: [], healthRuns: [run] });
    await assert.rejects(storytree.restore(runsOnly, { ...snapshot, project: runsOnly }), (error: unknown) => error instanceof RestoreRefusedError && error.message.includes(runsOnly));
    const kept = await storytree.snapshot(runsOnly);
    assert.deepEqual([kept.records, kept.history, kept.healthRuns?.map(({ commit }) => commit)], [[], [], [run.commit]], "a project holding only a health run refuses a restore and nothing is written");

    const other = await storytree.openProject(busy);
    const note = await other.defineTerm({ term: "Delivery", meaning: "Soon gone." });
    await other.retire(note.id, "retired");
    const before = await storytree.snapshot(busy);
    await assert.rejects(storytree.restore(busy, snapshot), (error: unknown) => error instanceof RestoreRefusedError && error.message.includes(busy));
    assert.deepEqual(await storytree.snapshot(busy).then(({ records, history }) => ({ records, history })), { records: before.records, history: before.history }, "nothing written");
    await library.close();
    await other.close();
  });
});

test("1.30 a snapshot carries the media kept beside the project's records, and a restore gives each file back exactly, refusing one whose bytes do not match its SHA-256 with nothing written", async () => {
  const [name, copy, bad] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withServer([name, copy, bad], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The kettle, as approved." });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const attached = await library.attachMedia(note.id, { name: "kettle.png", type: "image/png", bytes: png }, { actor: "tester" });
    const plain = await storytree.snapshot(name);
    assert.deepEqual(plain.media?.map(({ recordId, name: file, type, size, sha256, addedBy }) => ({ recordId, name: file, type, size, sha256, addedBy })),
      [{ recordId: note.id, name: "kettle.png", type: "image/png", size: png.length, sha256: attached.sha256, addedBy: "tester" }]);
    assert.deepEqual(JSON.parse(JSON.stringify(plain)), plain, "still plain data, the bytes as base64");

    await storytree.restore(copy, plain);
    const restored = await storytree.openProject(copy);
    assert.deepEqual(await restored.media(note.id), await library.media(note.id), "the same files, added when and by whom they were");
    assert.deepEqual((await restored.mediaFile(note.id, "kettle.png"))?.bytes, png, "the same bytes");
    assert.deepEqual((await storytree.snapshot(copy)).media, plain.media);

    const damaged: ProjectSnapshot = { ...plain, media: plain.media!.map((file) => ({ ...file, bytes: Buffer.from("not the kettle").toString("base64") })) };
    await assert.rejects(storytree.restore(bad, damaged), /kettle\.png.*SHA-256/s);
    const after = await storytree.snapshot(bad);
    assert.deepEqual([after.records, after.history, after.media ?? []], [[], [], []], "nothing written");

    const onlyMedia: ProjectSnapshot = { ...plain, project: bad, records: [], history: [] };
    await storytree.restore(bad, onlyMedia);
    await assert.rejects(storytree.restore(bad, { ...plain, project: bad }), (error: unknown) => error instanceof RestoreRefusedError && error.message.includes(bad));
    assert.deepEqual((await storytree.snapshot(bad)).records, [], "nothing written");
    await library.close();
    await restored.close();
  });
});

test("1.34 a snapshot leaves the embedding cache out, a restore of one that carries it still puts it back, and a project restored from one without it answers a meaning search by embedding the records' text again", async () => {
  const [name, copy, old] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const model = "test/snapshot-cache";
  const asked: string[] = [];
  const vectorOf = (text: string) => text === "kettle question" ? Float32Array.of(1, 1 / 1024) : Float32Array.of(text.includes("Alpha") ? 3 : 0, text.length);
  const server = await connectWithSeams({ url: testServerUrl() }, {
    vectorCache: null,
    embedder: async () => ({ model, async embed(texts: readonly string[]) {
      asked.push(...texts);
      return texts.map(vectorOf);
    } }),
  });
  try {
    const project = await server.openProject(name);
    const alpha = await project.knowledge.defineTerm({ term: "Alpha", meaning: "The element heats the water." });
    const long = Array.from({ length: 6 }, (_, i) => `Paragraph ${i}: ${"the relay clicks and the kettle settles. ".repeat(14)}`).join("\n\n");
    const beta = await project.knowledge.defineTerm({ term: "Beta", meaning: long });
    const before = await project.knowledge.rank("kettle question");
    const embedded = [...new Set(asked.filter((text) => text !== "kettle question"))];
    assert.ok(embedded.length >= 3, `the long note spans several chunks, got ${embedded.length} texts embedded`);
    assert.deepEqual(before.hits.map(({ note }) => note.id).sort(), [alpha.id, beta.id].sort());
    await project.close();

    const snapshot = await server.snapshot(name);
    assert.deepEqual(snapshot.embeddings ?? [], [], "the vectors the project cached are not in its snapshot");
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, "still plain data, as a file holds it");

    await server.restore(copy, JSON.parse(JSON.stringify(snapshot)) as ProjectSnapshot);
    asked.length = 0;
    const restored = await server.openProject(copy);
    const after = await restored.knowledge.rank("kettle question");
    assert.deepEqual([...new Set(asked)].sort(), [...embedded, "kettle question"].sort(), "the project restored without vectors embeds the query and every text of its records");
    assert.equal(after.by, "meaning");
    assert.deepEqual(after.hits.map(({ note, score }) => [note.id, score]), before.hits.map(({ note, score }) => [note.id, score]), "the same ranking by meaning");
    await restored.close();

    const contentHash = (text: string) => createHash("sha256").update(text).digest("hex");
    const carrying: ProjectSnapshot = {
      ...snapshot,
      project: old,
      embeddings: embedded.map((text) => {
        const vector = vectorOf(text);
        return { model, key: contentHash(text), vector: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64") };
      }),
    };
    await server.restore(old, JSON.parse(JSON.stringify(carrying)) as ProjectSnapshot);
    asked.length = 0;
    const kept = await server.openProject(old);
    const again = await kept.knowledge.rank("kettle question");
    assert.deepEqual(asked, ["kettle question"], "a snapshot that carries vectors still puts them back: the restored project embeds only the query");
    assert.equal(again.by, "meaning");
    assert.deepEqual(again.hits.map(({ note, score }) => [note.id, score]), before.hits.map(({ note, score }) => [note.id, score]), "the same vectors came back");
    await kept.close();
  } finally {
    try {
      await server.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`, `storytree_${copy}`, `storytree_${old}`]);
    }
  }
});

async function pagesOf(storytree: Storytree, name: string, pageSize: number): Promise<SnapshotPage[]> {
  const pages: SnapshotPage[] = [];
  for await (const page of storytree.snapshotPages(name, { pageSize })) pages.push(page);
  return pages;
}

const kindOf = (page: SnapshotPage): string => Object.keys(page)[0]!;

test("1.53 snapshotPages yields one head, then bounded records, history and media pages, which together equal the snapshot", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The kettle, as approved." });
    await library.attachMedia(note.id, { name: "kettle.png", type: "image/png", bytes: Uint8Array.from([0x89, 0x50, 1, 2, 3]) }, { actor: "tester" });
    await library.attachMedia(note.id, { name: "kettle.webm", type: "video/webm", bytes: Uint8Array.from([4, 5, 6, 7]) }, { actor: "tester" });

    const pages = await pagesOf(storytree, name, 2);
    const whole = await storytree.snapshot(name);

    const kinds = pages.map(kindOf);
    assert.equal(kinds[0], "head");
    assert.equal(kinds.filter((kind) => kind === "head").length, 1, "exactly one head");
    const rank = { head: 0, records: 1, history: 2, media: 3 } as const;
    assert.deepEqual(kinds, [...kinds].sort((a, b) => rank[a as keyof typeof rank] - rank[b as keyof typeof rank]), `head, records, history, media in that order, got ${kinds.join(" ")}`);
    assert.ok(kinds.filter((kind) => kind === "records").length > 1, "the records span more than one page at pageSize 2");
    assert.ok(kinds.filter((kind) => kind === "history").length > 1, "the history spans more than one page at pageSize 2");
    assert.ok(kinds.includes("media"), "the project's media is yielded");
    for (const page of pages) {
      const rows = Object.values(page)[0] as unknown;
      if (!Array.isArray(rows)) continue;
      assert.ok(rows.length >= 1 && rows.length <= 2, `a ${kindOf(page)} page holds 1 to 2 rows, got ${rows.length}`);
    }

    const head = (pages[0] as { head: Record<string, unknown> }).head;
    assert.deepEqual(Object.keys(head).sort(), ["format", "project", "takenAt", "version"], "the head carries no rows");
    const joined = (key: "records" | "history" | "media") => pages.flatMap((page) => key in page ? (page as unknown as Record<string, unknown[]>)[key]! : []);
    assert.deepEqual({ ...head, records: joined("records"), history: joined("history"), media: joined("media") }, { ...whole, takenAt: head.takenAt }, "the pages together are the snapshot");
    await library.close();
  });
});

test("1.53 snapshotPages yields no media page for a project holding no media", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);

    const kinds = (await pagesOf(storytree, name, 2)).map(kindOf);

    assert.ok(kinds.includes("records") && kinds.includes("history"));
    assert.ok(!kinds.includes("media"), `no media page, got ${kinds.join(" ")}`);
    await library.close();
  });
});

test("1.53 a caller that stops reading after the head leaves the project readable and the connection closable", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const before = await storytree.snapshot(name);

    for await (const page of storytree.snapshotPages(name, { pageSize: 2 })) {
      assert.equal(kindOf(page), "head");
      break;
    }

    const after = await storytree.snapshot(name);
    assert.deepEqual({ ...after, takenAt: "" }, { ...before, takenAt: "" });
    await library.close();
  });
});

test("1.53 a caller holding only the head holds no transaction open on the project", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const pages = storytree.snapshotPages(name, { pageSize: 2 })[Symbol.asyncIterator]();
    try {
      const head = await pages.next();
      assert.equal(head.done, false);
      assert.equal(kindOf(head.value as SnapshotPage), "head");

      const open = await withTestClient(async (client) => (await client.query<{ state: string }>(
        "SELECT state FROM pg_stat_activity WHERE datname = $1 AND xact_start IS NOT NULL AND pid <> pg_backend_pid() AND backend_type = 'client backend'",
        [`storytree_${name}`])).rows.map(({ state }) => state), "postgres");

      assert.deepEqual(open, [], "no session on the project has a transaction open while the caller holds only the head");
    } finally {
      await pages.return?.(undefined);
    }
    await library.close();
  });
});

test("1.54 a snapshot carries the project's health runs, and a restore into an empty project puts them back, so healthRuns reads the same runs, oldest first, with their commits, times, writers, sources and verdicts", async () => {
  const [name, copy] = [uniqueProjectName(), uniqueProjectName()];
  await withServer([name, copy], async (storytree) => {
    const library = await storytree.openProject(name);
    const story = await library.addStory({ title: "The kettle", description: "It boils water." });
    const capability = await library.addCapability({ story: story.id, title: "1 · Heating" });
    const boil = await library.addContract({ capability: capability.id, title: "1.1 · It reaches the boil" });
    const quiet = await library.addContract({ capability: capability.id, title: "1.2 · It clicks off" });
    await library.recordHealthRun({
      commit: "a".repeat(40),
      by: "storytree test run on CI",
      source: "ci",
      run: "https://github.com/acme/kettle/actions/runs/7",
      verdicts: [{ contract: boil.id, state: "passing", note: "2/2 tests passed" }, { contract: quiet.id, state: "failing", note: "1/2 tests passed" }],
    });
    await library.recordHealthRun({ commit: "b".repeat(40), by: "a local test run", verdicts: [{ contract: quiet.id, state: "passing" }] });
    const ids = [boil.id, quiet.id];
    const before = await library.healthRuns(ids);
    assert.equal(before.length, 2, "the two runs were recorded");

    const snapshot = await storytree.snapshot(name);
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, "still plain data, as a file holds it");
    await storytree.restore(copy, JSON.parse(JSON.stringify(snapshot)) as ProjectSnapshot);

    const restored = await storytree.openProject(copy);
    assert.deepEqual(await restored.healthRuns(ids), before, "the same runs, oldest first, with their commits, times, writers, sources, run names and verdicts");
    assert.deepEqual((await storytree.snapshot(copy)).healthRuns, snapshot.healthRuns, "a snapshot of the restored project carries them again");

    const next = await restored.recordHealthRun({ commit: "c".repeat(40), by: "a local test run", verdicts: [{ contract: boil.id, state: "passing" }] });
    assert.deepEqual((await restored.healthRuns(ids)).map(({ commit }) => commit), ["a".repeat(40), "b".repeat(40), next.commit], "the next run is read after the restored ones");
    await library.close();
    await restored.close();
  });
});

test("1.54 snapshotPages yields the project's health runs in a page of their own after the history pages and before any media page, bounded by pageSize, and the snapshot equals the pages together; a project with no health runs yields none", async () => {
  const [name, bare] = [uniqueProjectName(), uniqueProjectName()];
  await withServer([name, bare], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The kettle, as approved." });
    await library.attachMedia(note.id, { name: "kettle.png", type: "image/png", bytes: Uint8Array.from([0x89, 0x50, 1, 2, 3]) }, { actor: "tester" });
    const story = await library.addStory({ title: "The toaster", description: "It browns bread." });
    const capability = await library.addCapability({ story: story.id, title: "1 · Browning" });
    const brown = await library.addContract({ capability: capability.id, title: "1.1 · It browns" });
    const pop = await library.addContract({ capability: capability.id, title: "1.2 · It pops up" });
    for (const [at, commit] of ["a", "b", "c"].entries()) {
      await library.recordHealthRun({
        commit: commit.repeat(40),
        by: "storytree test run on CI",
        source: "ci",
        run: `https://github.com/acme/toaster/actions/runs/${at}`,
        verdicts: [{ contract: brown.id, state: "passing" }, { contract: pop.id, state: at === 1 ? "failing" : "passing", note: `${at}/3` }],
      });
    }

    const pages = await pagesOf(storytree, name, 2);
    const whole = await storytree.snapshot(name);

    const kinds = pages.map(kindOf);
    const rank = { head: 0, records: 1, history: 2, healthRuns: 3, media: 4 } as const;
    assert.deepEqual(kinds, [...kinds].sort((a, b) => rank[a as keyof typeof rank] - rank[b as keyof typeof rank]), `head, records, history, healthRuns, media in that order, got ${kinds.join(" ")}`);
    assert.ok(kinds.includes("media"), "the project's media is yielded");
    assert.ok(kinds.includes("healthRuns"), `a healthRuns page is yielded, got ${kinds.join(" ")}`);
    const runPages = pages.filter((page) => "healthRuns" in page) as unknown as { healthRuns: { commit: string }[] }[];
    assert.equal(runPages.length, 2, "three runs at pageSize 2 fill two pages");
    assert.deepEqual(runPages.map(({ healthRuns }) => healthRuns.length), [2, 1]);
    assert.deepEqual(runPages.flatMap(({ healthRuns }) => healthRuns.map(({ commit }) => commit)), ["a", "b", "c"].map((commit) => commit.repeat(40)), "oldest first");

    const head = (pages[0] as { head: Record<string, unknown> }).head;
    assert.deepEqual(Object.keys(head).sort(), ["format", "project", "takenAt", "version"], "the head carries no rows");
    const joined = (key: "records" | "history" | "media" | "healthRuns") => pages.flatMap((page) => key in page ? (page as unknown as Record<string, unknown[]>)[key]! : []);
    assert.deepEqual({ ...head, records: joined("records"), history: joined("history"), media: joined("media"), healthRuns: joined("healthRuns") }, { ...whole, takenAt: head.takenAt }, "the pages together are the snapshot, health runs included");

    const empty = await storytree.openProject(bare);
    await fill(empty);
    const bareKinds = (await pagesOf(storytree, bare, 2)).map(kindOf);
    assert.ok(!bareKinds.includes("healthRuns"), `no healthRuns page, got ${bareKinds.join(" ")}`);
    assert.equal((await storytree.snapshot(bare)).healthRuns, undefined, "and the snapshot carries none");
    await library.close();
    await empty.close();
  });
});

const described = [
  { hash: "a".repeat(64), description: "Boils the water to 100 degrees and clicks off.", model: "claude-haiku-4-5" },
  { hash: "b".repeat(64), description: "Reads the element's temperature once a second.", model: "claude-sonnet-5-5" },
  { hash: "c".repeat(64), description: "Returns the lid latch state.", model: "claude-haiku-4-5" },
];

type WithDescriptions = { functionDescriptions?: { hash: string; description: string; model: string }[] };

test("1.55 a snapshot carries the project's function descriptions, and a restore into an empty project puts them back, so functionDescriptions returns the same description and model for each code hash", async () => {
  const [name, copy] = [uniqueProjectName(), uniqueProjectName()];
  await withServer([name, copy], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    await library.recordFunctionDescriptions(described);
    const hashes = described.map(({ hash }) => hash);

    const snapshot = await storytree.snapshot(name);
    const carried = (snapshot as WithDescriptions).functionDescriptions;
    assert.deepEqual([...(carried ?? [])].sort((x, y) => x.hash.localeCompare(y.hash)), described, "the snapshot carries each hash with its description and model");
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, "still plain data, as a file holds it");
    await storytree.restore(copy, JSON.parse(JSON.stringify(snapshot)) as ProjectSnapshot);

    const restored = await storytree.openProject(copy);
    assert.deepEqual(await restored.functionDescriptions(hashes), await library.functionDescriptions(hashes), "the restored library returns the same description and model for each hash");
    assert.deepEqual([...(await restored.functionDescriptions(hashes)).values()].sort((x, y) => x.hash.localeCompare(y.hash)), described);
    assert.deepEqual((await storytree.snapshot(copy) as WithDescriptions).functionDescriptions, carried, "a snapshot of the restored project carries them again");
    await library.close();
    await restored.close();
  });
});

test("1.55 a project holding no function descriptions carries none in its snapshot", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);

    assert.equal((await storytree.snapshot(name) as WithDescriptions).functionDescriptions, undefined);
    await library.close();
  });
});

test("1.55 snapshotPages yields the function descriptions in a page of their own after the health runs and before any media page, and the pages together equal the snapshot", async () => {
  const name = uniqueProjectName();
  await withServer([name], async (storytree) => {
    const library = await storytree.openProject(name);
    await fill(library);
    await library.recordFunctionDescriptions(described);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The kettle, as approved." });
    await library.attachMedia(note.id, { name: "kettle.png", type: "image/png", bytes: Uint8Array.from([0x89, 0x50, 1, 2, 3]) }, { actor: "tester" });

    const pages = await pagesOf(storytree, name, 2);
    const whole = await storytree.snapshot(name);

    const kinds = pages.map(kindOf);
    const rank = { head: 0, records: 1, history: 2, healthRuns: 3, functionDescriptions: 4, media: 5 } as const;
    assert.deepEqual(kinds, [...kinds].sort((a, b) => rank[a as keyof typeof rank] - rank[b as keyof typeof rank]), `head, records, history, healthRuns, functionDescriptions, media in that order, got ${kinds.join(" ")}`);
    const descriptionPages = pages.filter((page) => "functionDescriptions" in page) as unknown as Required<WithDescriptions>[];
    assert.deepEqual(descriptionPages.map(({ functionDescriptions }) => functionDescriptions.length), [2, 1], "three descriptions at pageSize 2 fill two pages");
    const head = (pages[0] as { head: Record<string, unknown> }).head;
    const joined = (key: string) => pages.flatMap((page) => key in page ? (page as unknown as Record<string, unknown[]>)[key]! : []);
    assert.deepEqual({ ...head, records: joined("records"), history: joined("history"), media: joined("media"), functionDescriptions: joined("functionDescriptions") }, { ...whole, takenAt: head.takenAt }, "the pages together are the snapshot, function descriptions included");
    await library.close();
  });
});

async function slowLink(delayMs: number): Promise<{ url: string; close(): Promise<void> }> {
  const target = new URL(testServerUrl());
  const sockets = new Set<Socket>();
  const relay = (from: Socket, to: Socket) => from.on("data", (chunk) => setTimeout(() => to.write(chunk), delayMs));
  const proxy = createServer((client) => {
    const server = dial({ host: target.hostname, port: Number(target.port) });
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
    }
    relay(client, server);
    relay(server, client);
    client.on("close", () => server.destroy());
    server.on("close", () => client.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const url = new URL(target.href);
  url.hostname = "127.0.0.1";
  url.port = String((proxy.address() as AddressInfo).port);
  return {
    url: url.href,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      proxy.close(() => resolve());
    }),
  };
}

test("1.7 a restore over a slow link finishes in seconds, not a round trip per record", async () => {
  const at = "2026-09-28T00:00:00.000Z";
  const records = Array.from({ length: 2_000 }, (_, i) => ({ id: `definition_${String(i).padStart(12, "0")}`, type: "definition", version: 1, fields: { term: `Term ${i}`, meaning: "It means this." }, createdAt: at, updatedAt: at }));
  const history = records.flatMap((record, i) => [
    { seq: 2 * i + 1, recordId: record.id, type: record.type, action: "created" as const, record: record.fields, actor: "tester", at },
    { seq: 2 * i + 2, recordId: record.id, type: record.type, action: "updated" as const, record: record.fields, reason: "edited", at },
  ]);
  const name = uniqueProjectName();
  const snapshot: ProjectSnapshot = { format: "storytree-project-snapshot", version: 1, project: name, takenAt: at, records, history };
  const link = await slowLink(20);
  const far = await connect({ url: link.url, connectTimeoutMs: 10_000 });
  try {
    const started = performance.now();
    await far.restore(name, snapshot);
    const seconds = (performance.now() - started) / 1000;
    assert.ok(seconds < 15, `restored in ${seconds.toFixed(1)} s`);
    await withServer([name], async (storytree) => {
      const instant = (time: string) => new Date(time).toISOString();
      const again = await storytree.snapshot(name);
      assert.deepEqual(again.records.map((r) => ({ ...r, createdAt: instant(r.createdAt), updatedAt: instant(r.updatedAt) })), snapshot.records);
      assert.deepEqual(again.history.map((e) => ({ ...e, at: instant(e.at) })), snapshot.history);
    });
  } finally {
    await far.close();
    await link.close();
  }
});
