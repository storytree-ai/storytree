import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModelUsage } from "../context/index.js";
import { dollarsOf } from "./prices.js";

const usage: ModelUsage = { input: 1_000_000, cacheRead: 5_000_000, cacheWrite5m: 0, cacheWrite1h: 0, output: 1_000_000 };

function dollars(model: string): number {
  const answer = dollarsOf(new Map([[model, usage]]));
  assert.ok("dollars" in answer, `${model} came back ${JSON.stringify(answer)}`);
  return answer.dollars;
}

test("20.1 · claude-opus-5-6 is priced at $4 input, $0.20 cache read and $20 output per million tokens, not unpriced", () => {
  assert.ok(Math.abs(dollars("claude-opus-5-6") - 25) < 1e-9);
});

test("20.1 · claude-sonnet-5-6 is priced at $2 input, $0.10 cache read and $10 output per million tokens, not unpriced", () => {
  assert.ok(Math.abs(dollars("claude-sonnet-5-6") - 12.5) < 1e-9);
});

test("20.1 · claude-sonnet-5-5 is priced at $2 input, $0.10 cache read and $10 output per million tokens", () => {
  const read = dollars("claude-sonnet-5-5");
  assert.ok(Math.abs(read - 12.5) < 1e-9, `claude-sonnet-5-5 came to ${read} dollars, not 12.5`);
});
