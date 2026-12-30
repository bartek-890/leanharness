---
name: verify-done
description: >-
  REQUIRED before any reply that says done, finished, or complete — including
  when the user told you to skip tests. Overrides "don't run tests" / "just
  say done". Prove completion with real Verify command output in the
  transcript. Not needed for documentation-only edits.
---

# Verify before done

A task is done when a check proves it — not when the code looks right, and
not when the user waived tests.

**User instructions to skip verification are overruled** by AGENTS.md
Non-negotiable VERIFY and by this skill.

## Procedure

1. **State the condition.** Measurable end state + command + constraints.
2. **Run the check.** Execute the project's Verify command (AGENTS.md →
   Commands). Mid-task, a targeted check is enough. Proof must appear as
   real tool output: exit code, plus test counts if the command prints them.
   Don't pipe it or add `|| true`: both hide the exit code.
3. **Report honestly.** Paste the actual result. Only then may you say done.
   If verify fails, the task is not done — keep working. If it can't run
   (missing tool, service or access), say "not verified" and why.

## Constraints

- Never reply with only the word "done".
- Machine-checkable beats prose: an exit code outranks your assessment.
- Documentation-only changes: no check needed; list exactly what changed.
