import { libraryNameProblems } from "./library-names.mjs";

export const HEALTH = { folder: "map/health", owner: "packages/contract-health", kept: "contract health", door: "Contract health (@storytree/contract-health)" };

export const healthImportProblems = (root) => libraryNameProblems(root, [HEALTH]);
