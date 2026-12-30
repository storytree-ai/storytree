import assert from "node:assert/strict";
import { test } from "node:test";

import { readOnlyReason as libraryReadOnlyReason } from "@storytree/library";
import * as libraryLinks from "@storytree/library/message-links";
import * as libraryPrep from "@storytree/library/prep-mark";
import { withLibrary } from "@storytree/library/testing/pg";

import { checkMessageLinks, leaveReplaced, prepCurrent } from "./index.js";
import { readOnlyReason } from "./read-only.js";

const RECORDS = { checkMessageLinks, leaveReplaced, prepCurrent, readOnlyReason };
const LIBRARY = { checkMessageLinks: libraryLinks.checkMessageLinks, leaveReplaced: libraryLinks.leaveReplaced, prepCurrent: libraryPrep.prepCurrent, readOnlyReason: libraryReadOnlyReason };

const BY = { actor: "session:tester" };
const ASK = { title: "Mailer?", stakes: "Delivery", statement: "Which mailer?", context: "Sign-up", options: "1. Mailgun 2. Postmark", recommendation: "Mailgun" };

test("1.4 · The work rules a caller takes from Work records (which questions a later message replaced, whether a question's prep still stands, whether a message's links are good, and why work is read-only) answer and refuse as The library's own do", async () => {
  const asked = [
    { id: "question_a", fields: {} },
    { id: "question_b", fields: { replaces: ["question_a", "question_gone", 7] } },
    { id: "question_c", fields: {} },
    { id: "question_d", fields: { replaces: "question_c" } },
    { id: "question_e", fields: { replaces: ["question_d"] } },
    { id: "question_f", fields: {} },
  ];
  for (const [whose, rules] of Object.entries({ "Work records": RECORDS, "the library": LIBRARY })) {
    assert.deepEqual(rules.leaveReplaced(asked).map(({ id }) => id), ["question_b", "question_e", "question_f"], `${whose}: the questions no later one replaced, in the order given`);
  }

  const works = [
    [{}, undefined],
    [{ rules: "Ship it\n  - Read-only: study the mailer  \nThen stop" }, "Read-only: study the mailer"],
    [{ rules: "library-only work" }, "library-only work"],
    [{ rules: "This is not read-only" }, undefined],
    [{ arcRules: "read-only", arc: "arc_1" }, "read-only"],
    [{ arcRules: "read-only", arc: "arc_1", leavesOut: ["arc_1"] }, undefined],
    [{ arcRules: "read-only", arc: "arc_1", leavesOut: ["arc_2"] }, "read-only"],
    [{ rules: "read-only here", arcRules: "library-only", arc: "arc_1", leavesOut: ["arc_1"] }, "read-only here"],
    [{ body: "Look at it. Needs: a Read-Only reader of the store. Then report." }, "Needs: a Read-Only reader of the store"],
    [{ body: "Needs: a writer. The page is read-only." }, undefined],
  ] as const;
  for (const [whose, rules] of Object.entries({ "Work records": RECORDS, "the library": LIBRARY })) {
    for (const [work, reason] of works) assert.equal(rules.readOnlyReason(work), reason, `${whose}: ${JSON.stringify(work)}`);
  }

  await withLibrary(async (library) => {
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" }, BY);
    const question = await library.raiseQuestion({ arc: arc.id, ...ASK }, BY);
    const fyi = await library.recordFyi({ title: "Stuck", what: "No mail key", about: arc.id, by: "session:tester", reason: "stuck" }, BY);

    await library.predictQuestion(question.id, { pick: 1, confidence: "high", why: "Its API is simple" }, BY);
    const marks: [string, unknown][] = [["raised", question]];
    marks.push(["prepped", await library.prepQuestion(question.id, { stance: "agrees" }, BY)]);
    marks.push(["reworded since", await library.editQuestion(question.id, { statement: "Which mail service?" }, BY)]);
    marks.push(["prepped again", await library.prepQuestion(question.id, { stance: "agrees" }, BY)]);
    for (const [whose, rules] of Object.entries({ "Work records": RECORDS, "the library": LIBRARY })) {
      assert.deepEqual(
        marks.map(([when, record]) => [when, rules.prepCurrent(record as Parameters<typeof prepCurrent>[0])]),
        [["raised", false], ["prepped", true], ["reworded since", false], ["prepped again", true]],
        `${whose}: whether the prep still stands`,
      );
    }

    const good = [
      {},
      { replaces: [question.id, fyi.id, "voice.note_000000000000", "feedback_000000000000"] },
      { answers: "voice.note_000000000000" },
      { answers: "feedback_000000000000" },
    ];
    const noMessage = "is no message's id (an FYI, question, voice note or feedback note)";
    const refused = [
      [{ replaces: [arc.id] }, `"${arc.id}" ${noMessage}`],
      [{ replaces: [`${question.id}0`] }, `"${question.id}0" ${noMessage}`],
      [{ replaces: ["old_feedback_000000000000"] }, `"old_feedback_000000000000" ${noMessage}`],
      [{ replaces: [question.id, "question_000000000000"] }, `"question_000000000000" is no FYI or question in project "${library.name}"`],
      [{ replaces: ["fyi_000000000000"] }, `"fyi_000000000000" is no FYI or question in project "${library.name}"`],
      [{ answers: question.id }, `"${question.id}" is no note's id (a voice note or feedback note)`],
    ] as const;
    for (const [whose, rules] of Object.entries({ "Work records": RECORDS, "the library": LIBRARY })) {
      for (const links of good) assert.equal(await rules.checkMessageLinks(library, links), undefined, `${whose}: ${JSON.stringify(links)}`);
      for (const [links, why] of refused) {
        await assert.rejects(rules.checkMessageLinks(library, links), { name: "RangeError", message: `${why}; nothing was written` }, `${whose}: ${JSON.stringify(links)}`);
      }
    }
  });
});
