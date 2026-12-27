import { VerbRefusal, type VerbContext } from "../verbs/verb.js";

export interface Reachable<L> {
  readonly name: string;
  reach(project: string): Promise<L>;
}

export const PROJECT_INPUT = {
  kind: "text",
  optional: true,
  describe: "Read this project's library instead of this folder's: its factory's, or a project that factory builds",
} as const;

export async function libraryNamed<L extends Reachable<L>>(library: L, project: string | undefined): Promise<L> {
  if (project === undefined || project === library.name) return library;
  try {
    return await library.reach(project);
  } catch (error) {
    if (error instanceof Error && (error.name === "OutsideCircleError" || error.name === "ProjectGoneError")) {
      throw new VerbRefusal(error.message, { next: [{ command: "library search <words…> --project all", tool: "search_notes", why: "search every library this folder reads" }] });
    }
    throw error;
  }
}

export async function contextIn<L extends Reachable<L>, C extends VerbContext<L>>(context: C & { readonly library: L }, project: string | undefined): Promise<C> {
  const library = await libraryNamed(context.library, project);
  return library === context.library ? context : { ...context, library, project: library.name };
}
