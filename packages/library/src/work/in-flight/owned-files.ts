interface Queued {
  readonly title?: string | undefined;
  readonly objective?: string | undefined;
  readonly body?: string | undefined;
  readonly capabilities?: readonly string[] | undefined;
}

interface Placed {
  readonly file: string;
  readonly story?: { readonly id: string; readonly title: string };
  readonly capability?: string;
}

interface Capability {
  readonly id: string;
  readonly title: string;
}

interface Tree {
  readonly stories: readonly { readonly id: string; readonly plugin?: string; readonly capabilities: readonly Capability[] }[];
}

const RUN = /[\w.@/-]+/g;
const TO_EXTENSION = /^.*\.\w+/;

const named = ({ id, title }: Capability): string => `${id} (${title})`;

const pathIn = (run: string): string[] => {
  const file = TO_EXTENSION.exec(run)?.[0];
  return file?.includes("/") ? [file] : [];
};

export async function refuseOwnedFiles(project: string, { title, objective, body, capabilities }: Queued, placeFiles: (paths: readonly string[]) => Promise<readonly Placed[]>, tree: () => Promise<Tree>): Promise<string | undefined> {
  if (project !== "storytree" || (capabilities ?? []).length > 0) return undefined;
  const paths = [...new Set([title, objective, body].join("\n").match(RUN)?.flatMap(pathIn))];
  if (paths.length === 0) return undefined;
  const held = (await placeFiles(paths)).filter(({ story, capability }) => story !== undefined || capability !== undefined);
  if (held.length === 0) return undefined;
  const { stories } = await tree();
  const all = stories.flatMap((story) => story.capabilities);
  const owned = held.flatMap(({ file, story, capability }) => {
    if (capability !== undefined) return [`  ${file} belongs to ${all.filter(({ id }) => id === capability).map(named).join()}`];
    const holding = stories.find(({ id }) => id === story?.id);
    if (holding?.plugin === undefined || holding.capabilities.length === 0) return [];
    return [`  ${file} belongs to the story ${story!.title}; pick from ${holding.capabilities.map(named).join(", ")}`];
  });
  if (owned.length === 0) return undefined;
  return ["Nothing was queued: this increment lists no capability, but its text names files a capability owns.", ...owned, "List the capability it changes with `capabilities` (`--capabilities` at the command line), in place of any none-needed reason."].join("\n");
}
