import assert from "node:assert/strict";
import { test } from "node:test";

import { withLibrary } from "../../librarian/testing/pg.js";
import { retire } from "../../librarian/catalogue.js";

test("35.7 retire refuses a note a live increment remedies or a settled question names, naming that record and its field, and writes nothing", async () => {
  await withLibrary(async (library) => {
    const remedied = await library.writeKnowledge("principle", {
      title: "Verify the sending domain",
      description: "An unverified domain bounces.",
      statement: "Mailgun refuses mail from an unverified domain.",
      why: "Sign-up emails never arrive.",
      howToApply: "Add the DNS records before the first send.",
    });
    const arc = await library.createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Verify the domain", objective: "Mail arrives", body: "Add the DNS records.", remedies: [remedied.id] });
    const answer = await library.recordDecision({ title: "Use Mailgun", text: "The owner chose Mailgun.", status: "accepted" });
    const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });
    await library.settleQuestion(question.id, { answer: "Mailgun", decision: answer.id });
    const { cursor } = await library.changesSince(0);

    await assert.rejects(retire(library, remedied.id, "remedied"), new RegExp(`${increment.id}.*remedies`));
    await assert.rejects(retire(library, answer.id, "done"), new RegExp(`${question.id}.*settled`));
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("35.7 retire reads every arc's increments and questions in one ask, however many arcs the project has (ADR-0836 D3)", async () => {
  await withLibrary(async (library) => {
    for (const title of ["Launch v1", "Launch v2", "Launch v3"]) {
      const arc = await library.createArc({ title, intent: "Ship sign-up", endState: "Visitors sign up" });
      await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Mail arrives", body: "Build it." });
      await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });
    }
    const lone = await library.defineTerm({ term: "Lone artifact", meaning: "An artifact nothing rests on." });
    const asked = { arcView: 0, arcViews: 0, questions: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (key === "arcView" || key === "arcViews" || key === "questions") asked[key]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await retire(counted, lone.id, "event-specific");
    assert.deepEqual(asked, { arcView: 0, arcViews: 1, questions: 0 });
  });
});
