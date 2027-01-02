import type { ContractHealthLineStep } from "../../knowledge/index.js";
import type { StoryStep } from "../../records/index.js";

const contractHealthLine: ContractHealthLineStep = {
  step: "contract health line",
  said: ({ health }) => ({ line: `Health: verified ${health.verified.state}, reported ${health.reported.state}.`, data: { health } }),
};

export const HEALTH_STEPS: readonly StoryStep[] = [contractHealthLine];
