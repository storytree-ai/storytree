import { packagesOf } from "@storytree/map/code-survey";

import { allocationProblems } from "@storytree/repo-checks/allocation-rule";

import { checkoutOf } from "./check.js";

interface PlanReader {
  projectTree(): Promise<{ readonly stories: readonly { readonly id: string; readonly title: string; readonly capabilities: readonly { readonly id: string }[] }[] }>;
}

export interface ClaimCheck {
  readonly name: string;
  landing(capability: string, place: { readonly library: PlanReader; readonly folder: string }): Promise<readonly string[]>;
}

export const claimChecks: readonly ClaimCheck[] = [
  {
    name: "allocation",
    async landing(capability, { library, folder }) {
      const story = (await library.projectTree()).stories.find((one) => one.capabilities.some((part) => part.id === capability));
      return story === undefined ? [] : allocationProblems(checkoutOf(folder), packagesOf(story));
    },
  },
];
