<!-- The one rule file for every coding agent; CLAUDE.md imports it.
     Keep it under ~55 lines: only what an agent cannot infer from the
     repo in a minute. Delete these comments as you fill the placeholders. -->

## Setup pending

This file still has placeholders in angle brackets. Before the first task,
run the `harness-setup` skill (`.claude/skills/harness-setup/SKILL.md`):
propose the values as a diff, wait for approval, then delete this section.
If your agent has no skills, read that file and follow it.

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
4. **SCOPE** — Touch only what the task requires. Never modify
   `<off-limits path>` unless the user explicitly names that file.

## Rules

1. **Think before coding** — state assumptions; ask or offer options when unsure.
2. **Simplicity first** — the minimum code that solves the problem; nothing unrequested.
3. **Surgical changes** — match existing style; mention pre-existing dead code, don't delete it.
4. **Goal-driven** — turn every task into a verifiable goal; check each step.

## Commands

<!-- Any language or toolchain. Only non-guessable commands; delete lines
     that are obvious or don't apply. -->
- Install: `<install command>`
- Dev: `<dev command>`
- Test: `<test runner — include how to run a single test>`
- Verify (before "done"): `<one command that proves a change works: lint, types, tests or build>`

## Architecture

<!-- 3–5 lines max. Decisions and boundaries, not a file tree. -->
- `<what lives where and why — only what directory names don't already say>`

## Conventions

<!-- Only rules that differ from language/framework defaults. A rule for one
     area goes in that directory's own AGENTS.md, or for Claude Code in
     .claude/rules/<area>.md with `paths:` frontmatter. -->
- `<a project rule an agent would otherwise get wrong>`

## Process

`docs/start.md` is the operating procedure (plan → build → refactor →
scored audit). Read it when starting a feature or preparing a release.
