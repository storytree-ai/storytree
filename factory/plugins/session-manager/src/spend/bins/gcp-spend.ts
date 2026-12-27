import { readSpendRows, spendReport } from "../bigquery.js";
import { spendConfig } from "../config.js";

const now = new Date();
try {
  const config = spendConfig();
  console.log(JSON.stringify(spendReport(await readSpendRows(now, config), now, config), null, 1));
} catch (error) {
  console.error(`gcp-spend: the read failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
