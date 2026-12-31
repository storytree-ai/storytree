type AnnotatedTree = Parameters<typeof import("@storytree/map/code-survey").capabilitiesOfFiles>[2];

export const declaredCapabilities = async (checkout: string, files: readonly string[], tree: AnnotatedTree, readText: (file: string) => string, readBase?: (file: string) => string | undefined): Promise<ReadonlyMap<string, string | readonly string[]>> => {
  const { capabilitiesOfFiles, isCapabilityJson } = await import("@storytree/map/code-survey");
  const placed = await capabilitiesOfFiles(checkout, files, tree, { readText, ...(readBase === undefined ? {} : { readBase }), survey: async () => ({}) });
  return new Map([...placed].flatMap(([file, { capability, inferred, also = [] }]) => (inferred ? [] : [[file, isCapabilityJson(file) ? [capability, ...also] : capability] as const])));
};

export const readsCode = async (file: string): Promise<boolean> => {
  const { languagesOf } = await import("@storytree/map/languages");
  return languagesOf([file]).read.length > 0;
};

export const isCode = async (file: string): Promise<boolean> => {
  const { languagesOf } = await import("@storytree/map/languages");
  const { read, unread } = languagesOf([file]);
  return read.length > 0 || unread.length > 0;
};
