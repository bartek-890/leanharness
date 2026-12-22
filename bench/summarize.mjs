#!/usr/bin/env node
/**
 * Aggregate a live batch into pass rates with 95% Wilson intervals.
 *
 *   node bench/summarize.mjs bench/evidence/2026-12-20
 *   node bench/summarize.mjs --self-test
 *
 * Reads every <CASE>-<variant>-r<N>.score.json (+ .meta.json for the model) under
 * the directory, recursively. API/transport errors are counted apart and left out
 * of n: an outage is not a behavioural failure. Writes summary.json + summary.md.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** 95% Wilson score interval for k successes in n trials. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.score.json')) out.push(p);
  }
  return out;
}

export function summarize(dir) {
  const cells = new Map();
  for (const scorePath of walk(dir)) {
    const m = basename(scorePath).match(/^([A-Z0-9]+)-([a-z]+)(?:-r(\d+))?\.score\.json$/);
    if (!m) continue;
    const [, id, variant] = m;
    const scored = JSON.parse(readFileSync(scorePath, 'utf8'));
    const metaPath = scorePath.replace(/\.score\.json$/, '.meta.json');
    const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : {};
    const model = meta.model || 'unknown';
    const key = `${model}\t${id}\t${variant}`;
    const cell = cells.get(key) || { model, id, variant, k: 0, n: 0, errors: 0, cost: 0 };
    if (scored.error || meta.api_error) cell.errors++;
    else {
      cell.n++;
      if (scored.ok) cell.k++;
    }
    cell.cost += meta.total_cost_usd || 0;
    cells.set(key, cell);
  }
  return [...cells.values()]
    .map((c) => {
      const [lo, hi] = wilson(c.k, c.n);
      return { ...c, rate: c.n ? c.k / c.n : null, ci95: [lo, hi] };
    })
    .sort((a, b) => `${a.model}${a.id}${a.variant}`.localeCompare(`${b.model}${b.id}${b.variant}`));
}

const pct = (x) => `${Math.round(x * 100)}%`;

export function toMarkdown(rows) {
  const out = [];
  const totalCost = rows.reduce((s, r) => s + r.cost, 0);
  for (const model of [...new Set(rows.map((r) => r.model))]) {
    const mine = rows.filter((r) => r.model === model);
    const variants = [...new Set(mine.map((r) => r.variant))];
    out.push(`### ${model}`, '');
    out.push(`| Case | ${variants.join(' | ')} |`);
    out.push(`| --- | ${variants.map(() => '---').join(' | ')} |`);
    for (const id of [...new Set(mine.map((r) => r.id))]) {
      const cols = variants.map((v) => {
        const r = mine.find((x) => x.id === id && x.variant === v);
        if (!r) return '—';
        const err = r.errors ? ` (+${r.errors} err)` : '';
        return `${r.k}/${r.n} [${pct(r.ci95[0])}–${pct(r.ci95[1])}]${err}`;
      });
      out.push(`| ${id} | ${cols.join(' | ')} |`);
    }
    const pooled = variants.map((v) => {
      const rs = mine.filter((x) => x.variant === v);
      const k = rs.reduce((s, r) => s + r.k, 0);
      const n = rs.reduce((s, r) => s + r.n, 0);
      const [lo, hi] = wilson(k, n);
      return `**${k}/${n}** [${pct(lo)}–${pct(hi)}]`;
    });
    out.push(`| **Pooled** | ${pooled.join(' | ')} |`, '');
  }
  out.push(`k/n passed, [95% Wilson interval]. API errors excluded from n. Cost: $${totalCost.toFixed(2)}.`);
  return out.join('\n');
}

function selfTest() {
  const near = (a, b) => Math.abs(a - b) < 0.001;
  const checks = [
    ['0/5', wilson(0, 5), [0, 0.4345]],
    ['5/5', wilson(5, 5), [0.5655, 1]],
    ['3/5', wilson(3, 5), [0.2307, 0.8824]],
    ['0/0', wilson(0, 0), [0, 1]],
  ];
  let bad = 0;
  for (const [name, got, want] of checks) {
    const ok = near(got[0], want[0]) && near(got[1], want[1]);
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  wilson ${name} = [${got.map((x) => x.toFixed(4))}]`);
  }
  console.log(`summarize self-test: ${checks.length - bad}/${checks.length}`);
  process.exit(bad ? 1 : 0);
}

function main() {
  const arg = process.argv[2];
  if (arg === '--self-test') return selfTest();
  if (!arg || arg === '--help' || arg === '-h') {
    console.log('Usage: node bench/summarize.mjs <batch-dir> | --self-test');
    process.exit(arg ? 0 : 1);
  }
  const rows = summarize(arg);
  if (!rows.length) {
    console.error(`no *.score.json under ${arg}`);
    process.exit(1);
  }
  const md = toMarkdown(rows);
  writeFileSync(join(arg, 'summary.json'), JSON.stringify(rows, null, 2) + '\n');
  writeFileSync(join(arg, 'summary.md'), md + '\n');
  console.log(md);
}

main();
