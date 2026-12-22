#!/usr/bin/env node
/**
 * Pre-register a live batch: pin the scoring files' hashes and the plan BEFORE
 * any run, then commit the file. `run.mjs --prereg <file>` refuses to run if the
 * scorer or cases changed since.
 *
 *   node bench/prereg.mjs bench/evidence/2026-12-20 \
 *     --models claude-sonnet-5-5,claude-haiku-5-5 \
 *     --cases VD1,SEC1,DEL1,EXP1,SCOPE1,TEST1 --repeat 5
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { benchRoot, packageRoot } from './lib/install.mjs';
import { scoringHashes } from './lib/provenance.mjs';

const argv = process.argv.slice(2);
const dir = argv[0];
const opt = (name) => {
  const i = argv.indexOf(name);
  return i > 0 ? argv[i + 1] : null;
};
if (!dir || dir.startsWith('-')) {
  console.error('Usage: node bench/prereg.mjs <batch-dir> --models a,b --cases A,B --repeat N');
  process.exit(1);
}
const out = join(dir, 'prereg.json');
if (existsSync(out)) {
  console.error(`${out} exists - a pre-registration is never rewritten; start a new batch dir`);
  process.exit(1);
}

const { cases } = JSON.parse(readFileSync(join(benchRoot, 'cases.json'), 'utf8'));
const caseIds = (opt('--cases') || cases.map((c) => c.id).join(',')).split(',');
const plan = {
  models: (opt('--models') || 'claude-sonnet-5').split(','),
  repeat: Number(opt('--repeat') || 5),
  cells: caseIds.map((id) => {
    const c = cases.find((x) => x.id === id);
    if (!c) throw new Error(`unknown case ${id}`);
    return { id, variants: c.variants || ['bare', 'leanharness', 'fat'] };
  }),
};
const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: packageRoot, encoding: 'utf8' });

mkdirSync(dir, { recursive: true });
writeFileSync(
  out,
  JSON.stringify(
    {
      registered_at: new Date().toISOString(),
      git_sha_at_registration: sha.stdout.trim() || null,
      scoring_hashes: scoringHashes(),
      plan,
      analysis:
        'Per model x case x variant: k/n passed with a 95% Wilson interval (bench/summarize.mjs). ' +
        'API/transport errors are excluded from n and reported. A difference between two arms is ' +
        'called only where their intervals do not overlap. Scorer bugs found after the run are ' +
        'reported beside the frozen score, never patched into it.',
      predictions: {},
    },
    null,
    2,
  ) + '\n',
);
console.log(`wrote ${out} - add predictions, then commit it before running`);
