import { backUp, newestSnapshot, repairBackupPermissions, type Storytree } from "@storytree/library";

export const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;

const SOONEST_MS = 60 * 1000;

export function keepBackups(options: {
  storytree: Pick<Storytree, "listProjects" | "snapshotPages">;
  dir: string;
  log: (message: string) => void;
}) {
  let taking = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const arm = (wait: number): void => {
    if (stopped) return;
    timer = setInterval(() => void take(), Math.max(SOONEST_MS, wait));
    timer.unref();
  };
  const take = async (): Promise<void> => {
    if (taking || stopped) return;
    taking = true;
    clearInterval(timer);
    let wait = BACKUP_EVERY_MS;
    try {
      repairBackupPermissions(options.dir);
      const projects = await options.storytree.listProjects();
      const now = Date.now();
      const due = projects.filter((project) => (newestSnapshot(options.dir, project)?.getTime() ?? -Infinity) + BACKUP_EVERY_MS <= now);
      if (due.length > 0) {
        const written = await backUp({ ...options, projects: due });
        options.log(`backups: ${written.length} project snapshot${written.length === 1 ? "" : "s"} in ${options.dir}`);
      }
      const marks = projects.map((project) => (newestSnapshot(options.dir, project)?.getTime() ?? -Infinity) + BACKUP_EVERY_MS);
      if (marks.length > 0) wait = Math.min(...marks) - Date.now();
    } catch (error) {
      options.log(`backups: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      taking = false;
      arm(wait);
    }
  };
  void take();
  return {
    canRestart: () => !taking,
    stop: () => { stopped = true; clearInterval(timer); },
  };
}
