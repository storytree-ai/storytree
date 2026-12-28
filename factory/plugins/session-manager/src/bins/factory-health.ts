import { connect } from "@storytree/library";
import { locateLibrary } from "@storytree/project-and-caller";
import { openActivityLog } from "@storytree/session-management";
import { reportHealth } from "../health.js";

try {
  const where = locateLibrary();
  if (!where.found) throw new Error(where.message);
  const storytree = await connect(where.connect);
  try {
    const log = await openActivityLog(storytree);
    const line = await reportHealth(process.argv.slice(2), (project, one) => log.append(project, one));
    console.log(`factory health recorded: ${line.state}, ${line.why}; ${line.did}`);
  } finally {
    await storytree.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
