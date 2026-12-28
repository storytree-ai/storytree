import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface SpendConfig {
  project: string;
  billingTable: string;
  budget: number;
}

const FIELDS = { project: "string", billingTable: "string", budget: "number" };

export function spendConfig(home = homedir()): SpendConfig {
  const file = path.join(home, ".storytree", "factory.json");
  const text = readFileSync(file, "utf8");
  let json: { gcpSpend?: Record<string, unknown> | null } | null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not JSON`);
  }
  const spend = json?.gcpSpend;
  if (typeof spend !== "object" || spend === null) throw new Error(`${file} has no gcpSpend object`);
  for (const [field, type] of Object.entries(FIELDS)) {
    if (typeof spend[field] !== type) throw new Error(`${file}: gcpSpend.${field} must be a ${type}`);
  }
  return spend as unknown as SpendConfig;
}
