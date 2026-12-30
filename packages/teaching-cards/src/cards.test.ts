import assert from "node:assert/strict";
import { test } from "node:test";

import { CONCEPTS } from "@storytree/shown-words";

import { cardOf, KINDS } from "./index.js";

const ADOPTED_STORY_DEFINITION = "A story node owns one responsibility that you can state in one plain sentence, it has one reason to change, and every capability inside it serves that sentence and actually works with the others.";

test("1.1 · every kind has a card with a title and a line at once, and what, why, how and its decisions for More; the story card quotes the adopted definition", () => {
  assert.deepEqual([...KINDS], ["empty", "factory", "role", "note", "check", "arc", "story", "capability", "claim", "health", "decision", "question"]);
  for (const field of ["title", "line", "what", "why", "how", "comes"] as const) {
    const said = KINDS.map(kind => cardOf(kind)[field].trim());
    assert.ok(said.every(text => text !== ""), `every kind has its ${field}`);
    assert.equal(new Set(said).size, KINDS.length, `each kind's ${field} is its own`);
  }
  for (const kind of KINDS) assert.equal(cardOf(kind).kind, kind);
  assert.ok(cardOf("story").decisions.some(decision => decision.number === 819));
  const story = cardOf("story");
  const storyCopy = [story.line, story.what, story.why, story.how].join("\n");
  assert.ok(storyCopy.includes(ADOPTED_STORY_DEFINITION), `the story card lacks the adopted sentence: ${storyCopy}`);
  assert.ok(!storyCopy.includes("A story is one journey a user of your project can take"), `the story card retains the old user-journey wording: ${storyCopy}`);
  assert.ok(cardOf("empty").decisions.some(decision => decision.number === 1048));
  assert.match(cardOf("empty").line, /fills as your agent builds/);
  const factory = cardOf("factory");
  assert.match(factory.line, /your own version of storytree/);
  assert.match(`${factory.what} ${factory.how}`, /roles, notes and checks/);
  assert.match(factory.how, /reaches every product/);
  assert.match(factory.how, /stays its own/);
  assert.deepEqual(factory.decisions.map(decision => decision.number), [1040, 1041, 1048]);
  const decision = cardOf("decision");
  assert.match(decision.line, /Library/);
  assert.match(decision.line, /pick one/);
});

test("1.2 · the decision card names the Library switch only when it is on, and says where to switch it on when it is off", () => {
  assert.match(cardOf("decision").line, /press Library at the top of the map/, "on by default");
  assert.equal(cardOf("decision", { library: true }).line, cardOf("decision").line);
  const off = cardOf("decision", { library: false }).line;
  assert.doesNotMatch(off, /press Library/);
  assert.match(off, /Surfaces/);
  assert.deepEqual(cardOf("story", { library: false }), cardOf("story"));
});

test("1.3 · the plan's card says where the plan is on screen: under Arcs, an arc a goal with its pieces of work under it", () => {
  const plan = cardOf("arc");
  assert.match(plan.line, /under Arcs/);
  assert.match(plan.line, /an arc is a goal/);
  assert.match(plan.line, /pieces of work that reach it/);
});

test("1.4 · the cards name a capability by the shown-words table's word for it, and no card says part", () => {
  const { one, many } = CONCEPTS.capability;
  const card = cardOf("capability");
  assert.match(card.title, new RegExp(`\\b${one}\\b`));
  assert.match(card.line, new RegExp(`\\b${many}\\b`));
  for (const kind of KINDS) {
    const said = Object.values(cardOf(kind)).filter((text) => typeof text === "string").join(" ");
    assert.doesNotMatch(said, /\bparts?\b/i, `the ${kind} card never calls a capability a part (ADR-1322 D3)`);
  }
});
