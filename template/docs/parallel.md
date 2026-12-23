# Parallel sessions on one repo

Several agent sessions in one folder overwrite each other's files, mix their
staging and switch branches under each other. The rule that prevents it:

**One session = one task = one worktree = one branch = one PR. Branches enter
`main` one at a time.**

A worktree fixes only the first of four collisions:

| Collision | Protection |
| --- | --- |
| Same files on disk, staging, checked-out branch | A worktree per session |
| Same lines, lockfile, migrations, changelog | `Touch only` lists that don't overlap; each shared file has one owner |
| A changed contract: git merges cleanly, `main` breaks | The contract lands first; Verify runs on the combined code |
| Ports, databases, caches | A port and a database per worktree |

## Procedure

1. **Once per repo.** Add `.claude/worktrees/` to `.gitignore`. Commit and
   push the harness files: a new worktree holds only what git tracks. To copy
   ignored files such as `.env` too, list them in `.worktreeinclude`
   (`.gitignore` syntax). A copied `.env` still points at the same database
   and port, so change those per worktree.
2. **Split the work.** Each task gets the four lines from
   [agent-checklist.md](./agent-checklist.md): Goal, Touch only, Do not
   touch, Done when. If two `Touch only` lists overlap, run those tasks one
   after the other. An interface that several tasks share goes to `main` on
   the remote before the rest start, because new worktrees branch from the
   remote's default branch.
3. **Start.**
   - A session you steer: `claude --worktree auth`
   - A background session: `claude --bg --name auth "<prompt>"`. It moves
     into its own worktree before it edits. Watch it with `claude agents`.
   - Install dependencies first: a new worktree has none.
4. **Start with 2–3 sessions.** That is a rule of thumb, not a measurement.
   Your review is the limit, and every session uses your plan's quota
   separately.
5. **Integrate one branch at a time.** In the worktree: `git fetch`,
   `git merge origin/main`, Verify, push, open the PR. A human merges it.
   Only then start on the next branch.
   - Merge, don't rebase: a rebased branch that was already pushed needs a
     force push, which `guard.mjs` blocks.
   - GitHub can enforce this: turn on "Require branches to be up to date
     before merging" with Verify as a required check (`npx leanharness --ci`
     adds the workflow). A merge queue automates it, but in public repos only
     organizations have it.
6. **Clean up.** `git worktree list`, then `git worktree remove <path>`.
   Copy out any ignored files you need first: they are deleted with the
   worktree, and git doesn't warn you.

## Which tool

| Work | Use |
| --- | --- |
| Independent tasks | Separate sessions, or `claude agents` |
| One large mechanical change | `/batch` (splits it across subagents, each in its own worktree) |
| Workers that must talk to each other | Agent teams: experimental, no worktrees, so only with separate files |
| Dependent tasks, or tasks in the same files | One session |

**Agent rule:** if a task needs a file outside its `Touch only` list, stop
and say so. Another session may own that file.

## Sources

- Claude Code docs: [worktrees](https://code.claude.com/docs/en/worktrees),
  [running agents in parallel](https://code.claude.com/docs/en/agents),
  [agent view](https://code.claude.com/docs/en/agent-view),
  [agent teams](https://code.claude.com/docs/en/agent-teams)
- GitHub docs: [merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
- [Parallel agent conflicts](https://flaviocopes.com/parallel-agent-conflicts/):
  reproduces a clean merge that breaks `main`
- [Parallel sessions with git worktree](https://jangwook.net/en/blog/en/claude-code-parallel-sessions-git-worktree/):
  practice behind the 2–3 session start
