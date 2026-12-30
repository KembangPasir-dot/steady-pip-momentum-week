// Sandbox entrypoint for predicted-forex-week-01 (Steady Pip Momentum).
// The grader runs this offline twice and expects a byte-identical copy of
// PREDICTED.json in the output directory. Nothing else written here is
// scored; the live forex bot (node/bot.mjs) runs on the entrant's machine.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = ['/bot/PREDICTED.json', join(here, 'PREDICTED.json')];
const source = candidates.find((p) => existsSync(p));
if (!source) {
  console.error('PREDICTED.json not found beside main.ts or at /bot');
  process.exit(1);
}
// The output directory comes from the harness environment when it sets one;
// the repo folder itself is mounted read-only, so never write there.
const outDir = process.env.MAKEFUN_OUTPUT_DIR?.trim() || '/output';
// Create the output directory only when missing and never delete or
// recreate it: on the grader's read-only filesystem that fails the run.
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const tmp = join(outDir, '.PREDICTED.json.tmp');
copyFileSync(source, tmp);
renameSync(tmp, join(outDir, 'PREDICTED.json'));
const digest = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
if (digest(source) !== digest(join(outDir, 'PREDICTED.json'))) {
  console.error('PREDICTED.json copy failed hash verification');
  process.exit(1);
}
console.log(`copied PREDICTED.json to ${join(outDir, 'PREDICTED.json')} (sha256 verified)`);
