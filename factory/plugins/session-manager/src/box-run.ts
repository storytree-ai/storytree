import path from "node:path";
import { isUnreachable } from "@storytree/library/connection-error";
import { LeaseOutage } from "@storytree/leases";
import { managedRun, managerRunLease, type RunKind, type TakeRunLease } from "./run.js";

export interface LeaseCore {
  readonly db: Parameters<typeof managerRunLease>[0]["db"];
  close(): Promise<void>;
}

export type LibraryLocation = { readonly found: true; readonly connect: unknown } | { readonly found: false; readonly message: string };

export interface LeaseCoreDoors {
  readonly locate: () => LibraryLocation;
  readonly connect: (where: never) => Promise<{ close(): Promise<void> }>;
  readonly leasesPool: (server: never) => Promise<LeaseCore["db"]>;
}

const asOutage = (error: unknown): unknown => (error instanceof LeaseOutage || !isUnreachable(error) ? error : new LeaseOutage(error));

export async function openLeaseCore({ locate, connect, leasesPool }: LeaseCoreDoors): Promise<LeaseCore> {
  const where = locate();
  if (!where.found) throw new LeaseOutage(new Error(where.message));
  try {
    const server = await connect(where.connect as never);
    try {
      return { db: await leasesPool(server as never), close: () => server.close() };
    } catch (error) {
      await server.close().catch(() => {});
      throw error;
    }
  } catch (error) {
    throw asOutage(error);
  }
}

export async function runManagerOnBox(options: Omit<Parameters<typeof managedRun>[0], "take"> & { readonly open: () => Promise<LeaseCore> }): Promise<{ readonly lines: string[]; readonly code: number }> {
  const { open, ...run } = options;
  let core: LeaseCore | undefined;
  const take: TakeRunLease = async () => {
    core = await open();
    return managerRunLease({ db: core.db, kind: run.kind as RunKind })();
  };
  try {
    const ran = await managedRun({ ...run, take });
    if ("files" in ran) return { lines: [`session manager run ${path.basename(ran.files.brief, ".brief.md")} ended ${ran.code}`], code: ran.code };
    if ("refused" in ran) return { lines: ["session manager run: another run holds the manager-run lease, so none started"], code: 0 };
    return { lines: [], code: 1 };
  } finally {
    await core?.close().catch(() => {});
  }
}
