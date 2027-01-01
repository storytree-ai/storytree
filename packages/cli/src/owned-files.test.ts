import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { git, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, withStorytreeProject } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, inWorld, storytree, testServerUrl, type Ran, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

const OWNED = "packages/sign-up/src/form.ts";

interface Checkout {
  readonly folder: string;
  readonly library: Library;
  readonly arc: string;
  readonly form: string;
}

async function withStorytreeCheckout(body: (world: World, checkout: Checkout) => Promise<void>): Promise<void> {
  await withStorytreeProject(() => inWorld(command, async (world) => {
    const folder = path.join(world.elsewhere, "storytree");
    const source = path.join(folder, "packages", "sign-up", "src");
    mkdirSync(source, { recursive: true });
    git(folder, "init", "-q");
    writeFileSync(path.join(source, "capability.json"), JSON.stringify({ capability: "1 · Email form" }));
    writeFileSync(path.join(source, "form.ts"), "export const form = true;\n");
    writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
    await approveCheckout(folder, "storytree", world.home);
    const server = await connect({ url: testServerUrl() });
    try {
      const library = await server.openProject("storytree");
      const arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" })).id;
      const story = await library.addStory({ title: "Sign up" });
      const form = (await library.addCapability({ story: story.id, title: "1 · Email form" })).id;
      await body(world, { folder, library, arc, form });
    } finally {
      await server.close();
    }
  }));
}

async function assertQueueRefused(world: World, cwd: string, { library, arc, form }: Checkout): Promise<void> {
  const history = await library.history();
  const ran: Ran = await storytree(command.script, ["arc", "increment", "new", "--arc", arc, "--title", "Study", "--objective", "Study", "--body", `Change ${OWNED}`, "--none-needed", "Library research only"], { cwd, home: world.home });
  assert.equal(ran.code, 1, `stdout:\n${ran.stdout}\nstderr:\n${ran.stderr}`);
  for (const one of [OWNED, form]) assert.ok(ran.stderr.includes(one), `names ${one}: ${ran.stderr}`);
  assert.deepEqual(await library.history(), history, "nothing was queued");
}

test("1.63 arc increment new from a subfolder of storytree's checkout refuses open work with no capabilities whose text names, by its path from the top, a file a capability owns, naming the file and the capability's id, with nothing queued; workspace owners there still reads a relative path from that folder", async () => {
  await withStorytreeCheckout(async (world, checkout) => {
    const subfolder = path.join(checkout.folder, "packages", "sign-up");

    const owners = await storytree(command.script, ["workspace", "owners", "src/form.ts"], { cwd: subfolder, home: world.home });
    assert.equal(owners.code, 0, owners.stderr);
    assert.ok(owners.stdout.includes(`src/form.ts: 1 · Email form [${checkout.form}], free.`), `stdout:\n${owners.stdout}`);

    await assertQueueRefused(world, subfolder, checkout);
  });
});

test("1.64 arc increment new onto storytree from another project's checkout, with an approved storytree checkout registered for this computer, refuses open work with no capabilities whose text names, by its path from the top, a file a capability owns, naming the file and the capability's id, with nothing queued", async () => {
  await withStorytreeCheckout(async (world, checkout) => {
    git(world.folder, "init", "-q");
    await (await world.library()).markFactory();
    await checkout.library.recordFactory(world.project);

    await assertQueueRefused(world, world.folder, checkout);
  });
});
