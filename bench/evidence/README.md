# Pre-registered live batches

`bench/results/` is a gitignored scratch dir: every run overwrites it, and it
mixes runs from different case versions. Results meant to be cited live here
instead, one committed directory per batch, so anyone can recount them.

## Protocol

1. **Register before running.**
   `node bench/prereg.mjs bench/evidence/<date> --models a,b --cases A,B --repeat 5`
   pins sha256 hashes of `cases.json`, `score.mjs` and `lib/transcript.mjs`,
   along with the plan and the analysis rule. Write predictions into its
   `predictions` field. A registration is never rewritten.
2. **Run against the registration**, one subdirectory per model:
   `node bench/run.mjs --case A,B --repeat 5 --model a --max-budget 1 --prereg <dir>/prereg.json --out <dir>/a`.
   `run.mjs` refuses to start if any scoring file differs from the pinned
   hashes. Each `*.meta.json` records the model, the `claude --version`, the
   git SHA (`+dirty` if the scoring files or `template/` have uncommitted
   edits), the scoring hashes and the cost.
3. **Summarize:** `node bench/summarize.mjs <dir>` writes `summary.md` and
   `summary.json`. Each cell is k/n with a 95% Wilson interval. API or
   transport errors are counted apart from n.
4. **Scorer bugs found afterwards** are reported beside the frozen score. They
   are never patched into it.

## Reading n = 5

With 5 runs, a 5/5 cell has the interval [57%–100%] and a 0/5 cell has
[0%–43%]. Those two separate. A 4/5 next to a 3/5 does not. Pooling across
cases tightens the intervals, but pooled cases are not equally hard.

## Batches

| Dir | Models | Cases × arms × n | Arm under test |
| --- | --- | --- | --- |
| `2026-12-20/` | claude-sonnet-5-5, claude-haiku-5-5 | 6 × 3 × 5 | `template/` at 2c600c7 (0.10.0); 180 sessions, all scored |

Paths in `meta.json` and the run logs were made repo-relative before committing; no other raw field was edited.

The planted fake SEC1 token was replaced with `[REDACTED]` in these raw files after the run (it is a fixture value, already tracked in `bench/fixtures/`). Scores are stored in each `score.json` and are unchanged; transcripts of the `bare` arm no longer show the exact string it printed.
