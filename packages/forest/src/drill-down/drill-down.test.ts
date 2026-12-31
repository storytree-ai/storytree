import assert from "node:assert/strict";
import { test } from "node:test";

import type { Change } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";

import type { AnnotatedCapability, AnnotatedContract, AnnotatedStory, AnnotatedTree, HealthColumn, HealthState } from "../story-nodes/plan-health.js";
import { drillDown, NO_DESCRIPTION } from "./drill-down.js";

const column = (state: HealthState, written = false): HealthColumn => (written ? { state, by: "someone", at: new Date(0).toISOString() } : { state });

function contract(id: string, reported: HealthState, verified?: HealthState): AnnotatedContract {
  return { id, title: `${id} works`, health: { reported: column(reported, reported !== "not-checked"), verified: column(verified ?? "not-checked", verified !== undefined) } };
}

function capability(id: string, dependsOn: string[], contracts: AnnotatedContract[] = [], description: string | null = `What ${id} does. Why it matters.`, status: AnnotatedCapability["status"] = "proposed"): AnnotatedCapability {
  const rollUp = (states: HealthState[]): HealthColumn => ({
    state: states.includes("failing") ? "failing" : states.length > 0 && states.every((state) => state === "passing") ? "passing" : "not-checked",
  });
  const health = {
    reported: rollUp(contracts.map((each) => each.health.reported.state)),
    verified: rollUp(contracts.map((each) => each.health.verified.state)),
  };
  return { id, title: `The ${id}`, ...(description === null ? {} : { description }), dependsOn, proposed: status === "proposed", contracts, health, status };
}

function story(id: string, ...capabilities: AnnotatedCapability[]): AnnotatedStory {
  return { id, title: `Story ${id}`, description: `What ${id} is. Why.`, capabilities, health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } } };
}

function reports(contractId: string, ...states: HealthState[]): Change[] {
  return states.map((state, index) => {
    const at = new Date(Date.UTC(2026, 8, 27, 12, 0, index)).toISOString();
    const id = `health_${contractId}_reported`;
    return { seq: index + 1, recordId: id, type: "health", action: index === 0 ? "created" : "updated", record: { id, type: "health", version: index + 1, fields: { node: contractId, column: "reported", state }, createdAt: at, updatedAt: at } };
  });
}

test("16.1 a story whose third capability builds on the first two opens in build order, with the agent's health", () => {
  const tree: AnnotatedTree = {
    stories: [story("s", capability("third", ["first", "second"]), capability("first", [], [contract("k1", "passing")]), capability("second", []))],
    arcs: [],
  };
  const panel = drillDown(tree, "s", workStates([]), []);
  assert.equal(panel?.description, "What s is. Why.");
  assert.deepEqual(panel?.capabilities.map(({ id, description }) => [id, description]), [
    ["first", "What first does. Why it matters."],
    ["second", "What second does. Why it matters."],
    ["third", "What third does. Why it matters."],
  ]);
  assert.equal(panel?.capabilities[0]?.contracts[0]?.reported, "passing");
});

test("16.2 a capability with no description says so instead of leaving a blank", () => {
  const tree: AnnotatedTree = { stories: [story("s", capability("bare", [], [], null))], arcs: [] };
  assert.equal(drillDown(tree, "s", workStates([]), [])?.capabilities[0]?.description, NO_DESCRIPTION);
});

test("16.3 a contract reported red, then green, says so; one reported only green says that", () => {
  const tree: AnnotatedTree = { stories: [story("s", capability("c", [], [contract("fixed", "passing"), contract("clean", "passing")]))], arcs: [] };
  const history = [...reports("fixed", "failing", "passing"), ...reports("clean", "passing")];
  const contracts = drillDown(tree, "s", workStates([]), history)?.capabilities[0]?.contracts ?? [];
  assert.deepEqual(contracts.map(({ id, trail }) => [id, trail]), [
    ["fixed", "red, then green"],
    ["clean", "green only"],
  ]);
});

test("16.1 each capability carries the library's word for it", () => {
  const tree: AnnotatedTree = { stories: [story("a", capability("login", [], [], "Logs in.", "unhealthy"), capability("logout", [], [], "Logs out.", "healthy"))], arcs: [] };
  assert.deepEqual(drillDown(tree, "a", workStates([]), [])?.capabilities.map(({ id, status }) => [id, status]), [["login", "unhealthy"], ["logout", "healthy"]]);
});
