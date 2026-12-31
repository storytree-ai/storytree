import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BuiltCommand, inWorld } from "./testing/cli.js";
import { workRecords } from "@storytree/work-records";

const command = new BuiltCommand();
before(() => command.build());
after(() => command.remove());

for (const flag of ["links", "front-cover-of", "capabilities", "stories"] as const) {
  test(`1.13 --${flag} refuses shell-joined ids with a quoted retry before writing, and keeps valid ids`, async () => {
    await inWorld(command, async (world) => {
      const library = await world.library();
      const stories = await Promise.all(["Sign up", "Sign in"].map((title) => library.addStory({ title })));
      const capabilities = await Promise.all(stories.map((story) => library.addCapability({ story: story.id, title: "Form" })));
      const decisions = await Promise.all(["Mailer", "Hosting"].map((title) => library.recordDecision({ title, text: "Use the service", status: "proposed" })));
      const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship the site", endState: "The site is live" });
      const ids = (flag === "links" ? decisions : flag === "stories" ? stories : capabilities).map(({ id }) => id);
      const decision = ["adr", "new", "--title", "Launch choices", "--text", "Use these services", "--status", "accepted", "--project", world.project];
      const args = flag === "links"
        ? [...decision, "--whole-project"]
        : flag === "front-cover-of"
          ? decision
        : flag === "capabilities"
          ? ["arc", "increment", "new", "--arc", arc.id, "--title", "Forms", "--objective", "People can enter", "--body", "Build both forms"]
          : ["arc", "new", "--title", "Entry", "--intent", "People can enter", "--end-state", "Both forms work", "--project", world.project];

      const before = (await library.changesSince(0)).cursor;
      const refused = await world.run([...args, `--${flag}`, ids.join(" ")]);
      assert.notEqual(refused.code, 0, refused.stdout);
      assert.deepEqual((await library.changesSince(before)).changes, [], "the refusal must precede every write");
      assert.match(refused.stderr, /PowerShell/);
      assert.match(refused.stderr, /array/);
      assert.ok(refused.stderr.includes(`--${flag} "id1,id2"`), refused.stderr);

      const why = flag === "links" ? ids.flatMap((id) => ["--why", `${id}=Follow it for the service it names.`]) : [];
      const accepted = await world.run([...args, `--${flag}`, ` ${ids.join(", ")} `, ...why]);
      assert.equal(accepted.code, 0, accepted.stderr);
      const kind = flag === "links" || flag === "front-cover-of" ? "decision" : flag === "capabilities" ? "increment" : "arc";
      const listed = kind === "decision" ? await library.list(kind) : kind === "increment" ? await workRecords(library).listIncrements() : await workRecords(library).listArcs();
      const created = listed.find(({ id }) => accepted.stdout.includes(id));
      assert.ok(created, accepted.stdout);
      assert.deepEqual((created.fields as Record<string, unknown>)[flag === "front-cover-of" ? "frontCoverOf" : flag], ids);
    });
  });
}
