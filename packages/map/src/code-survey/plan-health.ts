import { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";

export function planWithHealth(library: Pick<Library, "projectTree">, options?: Parameters<Library["projectTree"]>[0]) {
  return contractHealth(library).projectTree(options);
}

export function worklistWithHealth(library: Pick<Library, "healthWorklist">, options?: Parameters<Library["healthWorklist"]>[0]) {
  return contractHealth(library).healthWorklist(options);
}

export type AnnotatedTree = Awaited<ReturnType<typeof planWithHealth>>;
export type NodeHealth = AnnotatedTree["stories"][number]["health"];
export type CapabilityStatus = AnnotatedTree["stories"][number]["capabilities"][number]["status"];
export type CapabilityWhy = NonNullable<AnnotatedTree["stories"][number]["capabilities"][number]["why"]>;
export type HealthWorkItem = Awaited<ReturnType<typeof worklistWithHealth>>[number];

type WorklistOptions = NonNullable<Parameters<typeof worklistWithHealth>[1]>;

export type ChangedOnMain = NonNullable<WorklistOptions["changed"]> extends ReadonlyMap<string, infer Changed> ? Changed : never;
export type NamedOnMain = NonNullable<WorklistOptions["named"]>;
export type PluginOnMain = NonNullable<WorklistOptions["plugins"]> extends ReadonlyMap<string, infer Moved> ? Moved : never;
