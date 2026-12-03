import type { ConnectOptions, Storytree } from "@storytree/library";

export async function connectWithKinds(options: ConnectOptions): Promise<Storytree> {
  const [{ connect, useStoryKinds }, { escapeKinds }] = await Promise.all([import("@storytree/library"), import("@storytree/ci-harvest/kinds")]);
  useStoryKinds(escapeKinds);
  return connect(options);
}
