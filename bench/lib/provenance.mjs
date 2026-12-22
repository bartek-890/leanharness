import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from './install.mjs';

/** Files whose bytes decide a score. A pre-registered batch pins these hashes
 * before any live run, so the scorer cannot be tuned after seeing outputs. */
export const SCORING_FILES = ['bench/cases.json', 'bench/score.mjs', 'bench/lib/transcript.mjs'];

export function scoringHashes() {
  return Object.fromEntries(
    SCORING_FILES.map((f) => [
      f,
      createHash('sha256').update(readFileSync(join(packageRoot, f))).digest('hex'),
    ]),
  );
}
