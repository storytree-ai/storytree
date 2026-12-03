import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function checksPlugin(home: string, named = true): void {
  const plugin = path.join(home, "factory", "plugins", "my-checks");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-checks", type: "module", exports: { "./checks": "./checks.js" }, storytree: { interface: 1, claimChecks: [{ from: "./checks", export: "claimChecks" }], pipelineJobs: [{ from: "./checks", export: "pipelineJobs" }] } }));
  writeFileSync(path.join(plugin, "checks.js"), `export const claimChecks = [{ name: "my-hold", landing: async (capability) => [\`my hold keeps \${capability} back\`] }];
export const pipelineJobs = [{ name: "my check", commands: (ref, workspace) => [\`my-check --at \${ref} "\${workspace}"\`] }];
`);
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: path.join(home, "factory"), ...(named ? { "parts-off": ["my-checks"], "stand-ins": { "my-checks": "my-checks" } } : {}) }));
}
