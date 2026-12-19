import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, refreshSeedLayouts, seedLayoutsFile, type CaptureSeedName } from '../../../../../apps/desktop/src/capture/index.ts';

const name = process.argv[2] as CaptureSeedName;
if (name !== 'code-rows' && name !== 'forest') throw new Error('name the seed to refresh: code-rows or forest');
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = buildFolder(here, 'layouts');
await buildCapture({ dist });
const count = await refreshSeedLayouts(name, { dist, folder: here });
console.log(`Kept ${count} entries for ${name} in ${seedLayoutsFile(name)}.`);
