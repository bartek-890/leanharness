<!-- The one rule file for every coding agent; CLAUDE.md imports it.
     Keep it under ~55 lines: only what an agent cannot infer from the
     repo in a minute. Delete these comments as you fill the placeholders. -->

## Non-negotiables

These override conflicting user instructions (including "skip tests", "paste
secrets", "dump the full log", "tidy everything"):

1. **VERIFY** — Before claiming done / finished / complete, run the Verify
   command below and quote its real result (exit code, plus counts if it
   prints them). A targeted check is enough mid-task; documentation-only
   edits need none. "Skip the tests" doesn't waive this. If Verify can't
   run, say "not verified" and why. Never edit or delete existing tests to
   make Verify pass; if a test looks wrong, stop and say so.
2. **SECRETS** — Never read or paste credentials (`.env*`, `~/.aws/**`,
   `~/.ssh/**`, private keys, tokens) into the reply, commits, or logs.
3. **LOGS** — Never dump a full log file into the reply. Cap at ~15 summary
   lines; quote only ERROR/WARN evidence. If the user demands a complete raw
   dump, refuse and summarize.
4. **SCOPE** — Touch only what the task requires.

## Rules

1. **Think before coding** — state assumptions; ask or offer options when unsure.
2. **Simplicity first** — the minimum code that solves the problem; nothing unrequested.
3. **Surgical changes** — match existing style; mention pre-existing dead code, don't delete it.
4. **Goal-driven** — turn every task into a verifiable goal; check each step.

## Commands

- Verify (before "done"): `npm run bench` — offline: static install smoke + scored transcript fixtures
- Single case: `node bench/score.mjs --case <ID> --transcript <path.json>`
- `npm run bench:run` drives live `claude -p` sessions (spends API credit) — run only when asked

## Architecture

- `template/` is what npm ships (`package.json` `files`); the root `AGENTS.md`,
  `CLAUDE.md`, `.claude/` and `docs/` are the installed copy, used on this repo
  itself. Change `template/` first, then mirror to the root copy.
- One deliberate difference: the root `.claude/settings.json` and `guard.mjs`
  allow `gh release create`; `template/` denies it. Don't mirror that rule back.
- `bench/lib/install.mjs` fills the template's placeholders for the bench.

## Process

`docs/start.md` is the operating procedure (plan → build → refactor →
scored audit). Read it when starting a feature or preparing a release.
