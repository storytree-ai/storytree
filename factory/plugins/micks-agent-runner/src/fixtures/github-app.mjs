import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeTemp } from "@storytree/test-waits";

export const KEYS = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });

export const APP = { appId: 2468013, installationId: 98765432, name: "storytree-automation" };

export const keyLines = (pem = KEYS.privateKey) => pem.split("\n").filter((line) => line && !line.startsWith("-----"));

export async function appHome(t, { json = APP, pem = KEYS.privateKey, pemMode = 0o600, dirMode = 0o700, cache } = {}) {
  const home = await mkdtemp(join(tmpdir(), "github-app-home-"));
  t.after(() => removeTemp(home));
  const folder = join(home, ".storytree", "github-app");
  await mkdir(folder, { recursive: true });
  if (json) await writeFile(join(folder, "automation.json"), JSON.stringify(json));
  if (pem) {
    await writeFile(join(folder, "automation.pem"), pem);
    await chmod(join(folder, "automation.pem"), pemMode);
  }
  if (cache) {
    await writeFile(join(folder, "automation.token.json"), JSON.stringify(cache));
    await chmod(join(folder, "automation.token.json"), 0o600);
  }
  await chmod(folder, dirMode);
  return home;
}
