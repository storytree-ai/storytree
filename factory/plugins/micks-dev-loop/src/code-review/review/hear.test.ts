import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { standInFactory, voiceDoorIn } from "../testing/hear-factory.js";
import { hear } from "../testing/hear-verb.js";
import { answersVersion, BESIDE_THE_SANDBOX, FIRST, filesUnder, HEARD, hearing, newIncrement, ofRun, ON_THE_BOX, PG, PLANTED, ROOT, scratch, SECOND, shims, withEnv } from "../testing/hear-world.js";

async function mainRun() {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { source: from, env, mark, temp } = await hearing(factory);
  const web = http.createServer((_request, response) => response.end("reached"));
  await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
  const disk = join(factory, "kept-by-the-door.txt");
  const steps = [
    { tool: "catch_up" },
    { storytree: ["fyi", "new", "--title", PLANTED, "--what", "told twice", "--about", "PR 2", "--project", "storytree"] },
    { tool: "mark_heard", arguments: { title: SECOND } },
    { tool: "catch_up", arguments: { open: true } },
    { tool: "broken" },
    { tool: "long", arguments: { kib: 2048 } },
    { tool: "who" },
    { tool: "reach", arguments: { socket: from.socket, source: from.port, web: (web.address() as net.AddressInfo).port, disk } },
    { tool: "copy" },
    { tool: "kept" },
  ];
  const { increment, pictures } = newIncrement();
  mkdirSync(pictures);
  chmodSync(pictures, 0o755);
  const before = from.snapshot();
  try {
    const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));
    const left = ofRun(mark, factory);
    const files = existsSync(pictures) ? readdirSync(pictures).map((name) => ({ name, text: readFileSync(join(pictures, name), "utf8"), mode: statSync(join(pictures, name)).mode & 0o777 })) : [];
    return { factory, output, files, folderMode: statSync(pictures).mode & 0o777, left, temp: filesUnder(temp), before, after: from.snapshot(), disk };
  } finally {
    web.close();
  }
}

type Ran = Awaited<ReturnType<typeof mainRun>>;

let ran: Promise<Ran> | undefined;

function savedOnce(run: Ran, what: string, holds: (text: string) => boolean): { name: string; text: string } {
  const found = run.files.filter(({ text }) => holds(text));
  assert.equal(found.length, 1, `one saved file holds ${what}; the folder holds ${run.files.map(({ name }) => name).join(", ")}\n${run.output}`);
  return found[0]!;
}

function answers(run: Ran) {
  const json = (what: string, key: string) => savedOnce(run, what, (text) => text.trimStart().startsWith("{") && text.includes(`"${key}"`));
  return {
    before: savedOnce(run, "the backlog before", (text) => text.includes(`FYI: ${SECOND}`)),
    marked: savedOnce(run, "the mark's answer", (text) => text.trimEnd() === "Marked heard."),
    after: savedOnce(run, "the backlog after", (text) => text.includes(`FYI: ${PLANTED}`) && !text.includes("Recorded FYI")),
    broken: savedOnce(run, "the error answer", (text) => text.trimEnd() === "BROKEN-DRAFTS did not answer"),
    long: savedOnce(run, "the long answer", (text) => text.startsWith("LONG-START")),
    who: json("the door's own account", "repo"),
    reach: json("what the door could reach", "web"),
    copy: json("where the copy was", "folders"),
    kept: json("what the copy kept", "transcripts"),
  };
}

test("15.102 · `quality hear` starts the voice door of the box's configured factory, on the checkout's storytree, against a copy of the library and the door's database, asks each step in order, saves each answer whole to its own file in the increment's pictures folder and prints each file's name and never the text, naming an error answer as one", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  const saved = answers(run);

  assert.ok(run.output.startsWith(`Heard 10 steps through the voice door of ${run.factory}, on storytree at ${ROOT}, on a copy of 3 databases that ended with the run (`), `the run says what it heard, through which door, on which storytree and on how many databases:\n${run.output}`);
  assert.match(saved.before.text, /To hear: 2/);
  assert.ok(saved.before.text.includes(`FYI: ${FIRST}\nFYI: ${SECOND}`), `both unheard items, in order: ${saved.before.text}`);
  assert.ok(saved.before.text.indexOf("To hear: 2") < saved.before.text.indexOf(`FYI: ${FIRST}`), "every part of an answer is saved, in its order");
  assert.ok(!saved.before.text.includes(HEARD) && !saved.before.text.includes(PLANTED), `what he has heard is left out, and the step that plants comes after: ${saved.before.text}`);
  assert.ok(saved.after.text.includes(`FYI: ${FIRST}\nFYI: ${PLANTED}`), `the storytree step and the mark reached the one door: ${saved.after.text}`);
  assert.ok(!saved.after.text.includes(SECOND) && !saved.after.text.includes(HEARD), saved.after.text);
  assert.equal(saved.long.text.trimEnd(), `LONG-START\n${"y".repeat(2048 * 1024)}\nLONG-END`);

  const who = JSON.parse(saved.who.text) as { factory: string; repo: string; cli: string; writes: boolean };
  assert.deepEqual({ factory: who.factory, repo: who.repo, writes: who.writes }, { factory: run.factory, repo: ROOT, writes: true });
  assert.ok(who.cli.includes(join(ROOT, "packages", "cli")), `the door runs the checkout's storytree: ${who.cli}`);

  const inOrder = [saved.before, saved.marked, saved.after, saved.broken, saved.long, saved.who, saved.reach, saved.copy, saved.kept];
  assert.equal(new Set(inOrder.map(({ name }) => name)).size, 9, "each answer has its own file");
  const others = run.files.filter(({ name }) => !inOrder.some((one) => one.name === name));
  assert.ok(others.length <= 1 && others.every(({ text }) => text.includes("Recorded FYI")), `nothing is left beside the answers and the command's output: ${others.map(({ name }) => name).join(", ")}`);
  const at = inOrder.map(({ name }) => run.output.indexOf(name));
  assert.ok(at.every((position) => position >= 0), `every file's name is printed:\n${run.output}`);
  assert.deepEqual(at, at.toSorted((a, b) => a - b), `the names are printed in the steps' order:\n${run.output}`);
  for (const text of [FIRST, SECOND, PLANTED, "BROKEN-DRAFTS", "LONG-START", "LONG-END", "Marked heard."]) assert.ok(!run.output.includes(text), `the text is never printed, and ${text} was:\n${run.output.slice(0, 2000)}`);
  const lines = run.output.split("\n");
  const naming = (name: string) => lines.filter((line) => line.includes(name));
  assert.ok(naming(saved.broken.name).some((line) => /error/i.test(line)), `the error answer is named as one:\n${run.output}`);
  assert.ok(!inOrder.filter((one) => one !== saved.broken).some(({ name }) => naming(name).some((line) => /error/i.test(line))), `no other answer is named an error:\n${run.output}`);
});

test("15.103 · a `quality hear` run changes nothing in the databases it copies, its door reaches neither their socket nor their port nor any network and writes nothing to the disk, and when it ends no copy, process or temp file is left", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  const saved = answers(run);

  assert.equal(run.after, run.before, "the source is as it was, though the steps wrote an FYI and a mark");
  assert.deepEqual(JSON.parse(saved.reach.text), { socket: "refused", source: "refused", web: "refused", disk: "refused" });
  assert.ok(!existsSync(run.disk), "nothing the door wrote is on disk");
  const copies = (JSON.parse(saved.copy.text) as { folders: string[] }).folders;
  assert.ok(copies.length > 0, "the door found the data folder of the copy it read");
  assert.deepEqual(copies.filter((folder) => existsSync(folder)), [], "no copy is left");
  assert.deepEqual(run.left.map(({ argv }) => argv), [], "no process of the run is left");
  assert.deepEqual(run.temp, [], "no file is left in the temp folder");
});

test("15.102 · `quality hear` saves each answer readable by this account alone, a 0600 file in a 0700 folder, though the pictures folder stood open to others before the run", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  answers(run);

  assert.equal(run.folderMode.toString(8), "700");
  assert.deepEqual(run.files.filter(({ mode }) => mode !== 0o600).map(({ name, mode }) => `${name} ${mode.toString(8)}`), []);
});

test("15.102 · the copy `quality hear` gives its door holds the library's databases and the door's own, and not the QA ledger's", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());

  const { databases } = JSON.parse(answers(run).copy.text) as { databases: string[] };
  assert.deepEqual(databases, ["storytree-activity", "storytree-voice", "storytree_storytree"]);
});

test("15.102 · the copy `quality hear` gives its door has the tables of pictures, session transcripts and activity, none of the pictures, none of the transcripts and no activity of 10 days ago, and the activity of 8 days ago", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());

  assert.deepEqual(JSON.parse(answers(run).kept.text), { media: 0, screenshots: 0, transcripts: 0, readings: 0, activity: ["hear-recent"] });
});

test("15.102 · `quality hear` saves an answer and a storytree step's output holding line and paragraph separators whole", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const title = "PARTED-title\u2028between the separators\u2029of an FYI";
  const steps = [{ tool: "parted" }, { storytree: ["fyi", "new", "--title", title, "--what", "told", "--about", "PR 3", "--project", "storytree"] }];

  await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const saved = readdirSync(pictures).map((name) => readFileSync(join(pictures, name), "utf8"));
  assert.equal(saved.length, 2);
  assert.ok(saved.some((text) => text.trimEnd() === "PARTED-START\u2028between the separators\u2029PARTED-END"), `the answer is saved whole: ${JSON.stringify(saved)}`);
  assert.ok(saved.some((text) => text.includes("Recorded FYI") && text.includes(title)), `the command's output is saved whole: ${JSON.stringify(saved)}`);
});

test("15.102 · `quality hear` refuses a pictures path that is a link, writing nothing through it and leaving the folder it points at as it was", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const pointed = scratch("hear-pointed-");
  chmodSync(pointed, 0o755);
  symlinkSync(pointed, pictures);

  await withEnv(env, () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "who" }]) }, ROOT), (error: Error) => error.message.includes(pictures)));

  assert.deepEqual(readdirSync(pointed), []);
  assert.equal((statSync(pointed).mode & 0o777).toString(8), "755");
});

test("15.102 · `quality hear` saves the whole answer a door sends as an event stream, past a notice sent ahead of it, and saves a JSON-RPC error reply's message as an error, going on to the next step", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const steps = [{ tool: "streamed" }, { tool: "locked" }, { tool: "who" }];

  const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const names = readdirSync(pictures);
  const saved = (tool: string) => {
    const name = names.find((one) => one.endsWith(`-${tool}.txt`));
    assert.ok(name, `the answer of ${tool} is saved; the folder holds ${names.join(", ")}\n${output}`);
    const line = output.split("\n").find((one) => one.includes(name));
    assert.ok(line, `the file of ${tool} is named:\n${output}`);
    return { text: readFileSync(join(pictures, name), "utf8"), line };
  };
  assert.equal(saved("streamed").text, `STREAMED-START\n${"s".repeat(512 * 1024)}\nSTREAMED-END`);
  assert.doesNotMatch(saved("streamed").line, /\(error\)/);
  assert.equal(saved("locked").text, "LOCKED-the-drafts-would-not-open");
  assert.match(saved("locked").line, /\(error\)/);
  assert.doesNotMatch(saved("who").line, /\(error\)/);
  assert.equal(names.length, 3);
});

test("15.102 · `quality hear` saves a storytree step that exits non-zero and marks it alone as an error, going on to the next step, and saves a part of an answer that is not text as its JSON, in its place", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const steps = [{ storytree: ["hear-no-such-command"] }, { tool: "pictured" }];

  const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const names = readdirSync(pictures);
  const saved = (ending: string) => {
    const name = names.find((one) => one.endsWith(ending));
    assert.ok(name, `a file ending ${ending} is saved; the folder holds ${names.join(", ")}\n${output}`);
    const line = output.split("\n").find((one) => one.includes(name));
    assert.ok(line, `${name} is named:\n${output}`);
    return { text: readFileSync(join(pictures, name), "utf8"), line };
  };
  assert.match(saved("-1-storytree.txt").text, /hear-no-such-command/);
  assert.match(saved("-1-storytree.txt").line, /\(error\)/);
  assert.equal(saved("-2-pictured.txt").text, `PICTURED-before\n{"type":"image","data":"aGVhcg==","mimeType":"image/png"}\nPICTURED-after`);
  assert.doesNotMatch(saved("-2-pictured.txt").line, /\(error\)/);
});

function checkoutWithDoor(base = BESIDE_THE_SANDBOX): string {
  const checkout = scratch("hear-checkout-", base);
  voiceDoorIn(join(checkout, "factory"));
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(checkout, ".storytree"));
  copyFileSync(join(ROOT, ".storytree", "project.json"), join(checkout, ".storytree", "project.json"));
  for (const name of ["node_modules", "packages"]) symlinkSync(join(ROOT, name), join(checkout, name));
  return checkout;
}

test("15.102 · `quality hear` starts the door of `--factory`, over the checkout's own factory folder, and with none the checkout's own over the box's configured one", ON_THE_BOX, async () => {
  const base = scratch("hear-base-", BESIDE_THE_SANDBOX);
  const [configured, named] = [standInFactory(base), standInFactory(base)];
  const checkout = checkoutWithDoor();
  const heardBy = async (factory?: string) => {
    const { env } = await hearing(configured);
    const { increment, pictures } = newIncrement();
    await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool: "who" }]), ...(factory === undefined ? {} : { factory }) }, checkout));
    const [name] = readdirSync(pictures);
    return (JSON.parse(readFileSync(join(pictures, name!), "utf8")) as { factory: string }).factory;
  };

  assert.equal(await heardBy(), join(checkout, "factory"));
  assert.equal(await heardBy(named), named);
  const linked = join(scratch("hear-link-", "/tmp"), "factory");
  symlinkSync(named, linked);
  assert.equal(await heardBy(linked), named, "a folder given as a link is the folder it points at");
});

test("15.102 · `quality hear` starts the door of a factory folder lying under /tmp, given as `--factory` or as that of a checkout lying there, though the sandbox has a /tmp of its own", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", "/tmp"));
  const checkout = checkoutWithDoor("/tmp");
  const heardFrom = async (folder: string, given?: string) => {
    const { env } = await hearing(given ?? join(folder, "factory"));
    const { increment, pictures } = newIncrement();
    await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool: "who" }]), ...(given === undefined ? {} : { factory: given }) }, folder));
    const [name] = readdirSync(pictures);
    const { factory: answered, repo } = JSON.parse(readFileSync(join(pictures, name!), "utf8")) as { factory: string; repo: string };
    return { factory: answered, repo };
  };

  assert.deepEqual(await heardFrom(ROOT, factory), { factory, repo: ROOT });
  assert.deepEqual(await heardFrom(checkout), { factory: join(checkout, "factory"), repo: checkout });
});

test("15.102 · `quality hear` saves the answer of a step whose tool's name holds slashes, dots and spaces and runs long inside the pictures folder, under that name with each run of unsafe characters made a hyphen and cut to 60 characters", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const tool = `../../hear no.such/tool-${"y".repeat(60)}`;

  await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool }]) }, ROOT));

  const files = filesUnder(pictures);
  assert.equal(files.length, 1, files.join(", "));
  assert.match(files[0]!, new RegExp(`^heard-[0-9a-f]+-1--hear-no-such-tool-${"y".repeat(41)}\\.txt$`));
  assert.equal(readFileSync(join(pictures, files[0]!), "utf8"), `Unknown tool: ${tool}`);
});

test("15.102 · `quality hear` asks a tool of a step that gives no arguments with an empty object of them, and saves an answer with no content as an empty file that is not named an error", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();

  const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool: "given" }, { tool: "bare" }]) }, ROOT));

  const names = readdirSync(pictures);
  const saved = (ending: string) => {
    const name = names.find((one) => one.endsWith(ending));
    assert.ok(name, `a file ending ${ending} is saved; the folder holds ${names.join(", ")}\n${output}`);
    return { text: readFileSync(join(pictures, name), "utf8"), line: output.split("\n").find((one) => one.includes(name))! };
  };
  assert.equal(saved("-1-given.txt").text, "{}");
  assert.equal(saved("-2-bare.txt").text, "");
  assert.doesNotMatch(saved("-2-bare.txt").line, /\(error\)/);
  assert.match(output, /^Heard 2 steps /);
});

test("15.102 · a second `quality hear` run for an increment, from a folder inside the checkout, hears on the checkout's storytree, says it heard 1 step and keeps the first run's saved answer beside its own", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { env } = await hearing(factory);
  const { increment, pictures } = newIncrement();
  const ask = JSON.stringify([{ tool: "who" }]);

  await withEnv(env, () => hear({ increment, ask }, ROOT));
  const first = readdirSync(pictures);
  const output = await withEnv(env, () => hear({ increment, ask }, dirname(fileURLToPath(import.meta.url))));

  const names = readdirSync(pictures);
  assert.equal(names.length, 2, names.join(", "));
  assert.ok(first.every((name) => names.includes(name)), `the first run's file is kept: ${names.join(", ")}`);
  assert.deepEqual(names.map((name) => (JSON.parse(readFileSync(join(pictures, name), "utf8")) as { repo: string }).repo), [ROOT, ROOT]);
  assert.match(output, /^Heard 1 step through /);
});

test("15.102 · `quality hear` refuses a pictures folder that is not this account's, saving nothing in it and leaving it as it was", ON_THE_BOX, async (t) => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  mkdirSync(pictures);
  chmodSync(pictures, 0o755);
  const owner = process.getuid!();
  t.mock.method(process as { getuid: () => number }, "getuid", () => owner + 1);

  await withEnv(env, () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "who" }]) }, ROOT), (error: Error) => error.message.includes(`${pictures} is not a folder of yours`)));

  assert.deepEqual(readdirSync(pictures), []);
  assert.equal((statSync(pictures).mode & 0o777).toString(8), "755");
});

test("15.103 · every session `quality hear` opens on the databases it copies is read only, with the PGOPTIONS it was given kept", ON_THE_BOX, async () => {
  const log = join(scratch("hear-log-"), "sessions.log");
  const noted = (name: string) => `${answersVersion(name)}\n${PG}/psql -X -At -d postgres -c "select current_setting('default_transaction_read_only') || ' ' || current_setting('statement_timeout')" >> '${log}'\nexec ${PG}/${name} "$@"`;
  const path = shims({ psql: noted("psql"), pg_dump: noted("pg_dump"), pg_dumpall: noted("pg_dumpall") });
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment } = newIncrement();

  await withEnv({ ...env, PATH: `${path}:${process.env["PATH"]}`, PGOPTIONS: "-c statement_timeout=123456ms" }, () => hear({ increment, ask: JSON.stringify([{ tool: "who" }]) }, ROOT));

  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), Array<string>(6).fill("on 123456ms"));
});

test("15.103 · with PGHOST naming a folder that is not there and then a link to the databases' socket folder, `quality hear` copies through it and its door cannot reach that socket", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { source: from, env } = await hearing(factory);
  const { increment, pictures } = newIncrement();
  const links = scratch("hear-link-", BESIDE_THE_SANDBOX);
  const link = join(links, "sockets");
  symlinkSync(dirname(from.socket), link);
  const steps = [{ tool: "reach", arguments: { socket: from.socket, source: from.port, web: from.port, disk: join(factory, "kept-by-the-door.txt") } }];

  await withEnv({ ...env, PGHOST: `${join(links, "not-there")},${link}` }, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const [name] = readdirSync(pictures);
  assert.equal((JSON.parse(readFileSync(join(pictures, name!), "utf8")) as { socket: string }).socket, "refused");
});
