import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { libraryWords, OWNER_WORDS } from '@storytree/repo-checks/leak-scan';
import { freshFromCheckout } from '../../../../../apps/desktop/src/capture/fresh-seed.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const found = await libraryWords(path.resolve(here, '../../../../..'));
if (!('words' in found) || found.words === undefined) throw new Error(`The seed is not written: the leak check's words are unavailable (${(found as { why?: string }).why ?? 'no words'}), so it could not be scrubbed.`);
const words = [...OWNER_WORDS, ...found.words] as { hash: string; length: number; exact: boolean }[];
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const lengths = new Set(words.map(word => word.length));
const hashes = new Set(words.map(word => `${word.exact ? '=' : '~'}${word.hash}`));
const scrub = (text: string) => text.replace(/[A-Za-z0-9]+/g, token => lengths.has(token.length) && (hashes.has(`~${sha256(token.toLowerCase())}`) || hashes.has(`=${sha256(token)}`)) ? '<name>' : token);
if (scrub('<name>') !== '<name>') throw new Error('The seed is not written: the scrub placeholder is itself one of the leak check\'s words.');

const { seed } = await freshFromCheckout(here, scrub);
console.log(seed.tree.stories.length, seed.tree.stories.map(story => story.title));
