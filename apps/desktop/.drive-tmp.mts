import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildCapture, buildFolder, refreshSeedLayouts, settledMap } from '/home/mickh/code/storytree03/.claude/worktrees/increment-9c5571a3a728-f4816a/apps/desktop/src/capture/index.ts';
const P = '/tmp/qa-increment_9c5571a3a728-pictures';
const here = '/home/mickh/code/storytree03/.claude/worktrees/increment-9c5571a3a728-f4816a/packages/forest/testing/view/code-rows';
const all = JSON.parse(gunzipSync(fs.readFileSync(`${P}/layouts-copy.json.gz`)).toString());
const keys = Object.keys(all);
const kept: Record<string,string> = Object.fromEntries(keys.slice(0, 10).map(k => [k, all[k]]));
const file = `${P}/scratch-layouts.json.gz`;
fs.writeFileSync(file, gzipSync(JSON.stringify(kept)));
console.log('full entries', keys.length, 'seeded kept', Object.keys(kept).length);
const dist = buildFolder(here, 'layouts');
await buildCapture({ dist });
let err: unknown;
try {
  await refreshSeedLayouts('code-rows', { dist, folder: here, file, settle: async page => {
    try { await settledMap(page, { frames: 30, timeoutMs: 45_000, progressMs: 15_000 }); }
    finally { await page.screenshot({ path: `${P}/at-timeout.png` }); }
  } });
} catch (e) { err = e; }
console.log('REJECTED:', err ? String((err as Error).message).slice(0, 400) : 'no (settled)');
const after = JSON.parse(gunzipSync(fs.readFileSync(file)).toString());
console.log('entries after', Object.keys(after).length, 'all kept present', Object.keys(kept).every(k => k in after));
console.log('new entries', Object.keys(after).filter(k => !(k in kept)).length);
