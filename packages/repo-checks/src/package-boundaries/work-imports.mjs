import { libraryNameProblems } from "./library-names.mjs";

export const WORK = { folder: "work", owner: "packages/work-records", kept: "work records", door: "Work records (@storytree/work-records)" };

export const workImportProblems = (root) => libraryNameProblems(root, [WORK]);
