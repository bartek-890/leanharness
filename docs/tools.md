# Tools that make agents faster and cheaper

For you, not the agent: this file never loads into context, so it costs no
tokens per turn. **Rule:** add a tool to the AGENTS.md Commands section only
if the project depends on it. Otherwise it stays here.

Each entry: what it replaces · why it helps an agent · install.

## Search and navigation

- **`rg` (ripgrep)** — replaces `grep -r` · respects `.gitignore`, so results
  skip `node_modules` and build output, and output is shorter · `brew install ripgrep`
- **`fd`** — replaces `find` · same `.gitignore` filtering, simpler syntax ·
  `brew install fd` (Debian/Ubuntu: `apt install fd-find`, binary `fdfind`)
- **`ast-grep`** — replaces regex search for code · matches syntax, so no
  false hits inside comments or strings; safe structural rewrites ·
  `brew install ast-grep` or `npm i -g @ast-grep/cli`

## Structured I/O

- **`jq`** — replaces ad-hoc parsing · reads hook JSON and API output without
  dumping the whole payload into context · `brew install jq`
- **`gh`** — replaces the browser or a GitHub MCP server · PRs, CI logs and
  issues from one CLI the model already knows · `brew install gh`

## Fast check loop

Fast checks keep the Verify command and the Stop gate cheap to run often.

- **Ruff** (Python) — replaces flake8 + isort + black · `uv tool install ruff`
- **Biome** or **Oxlint** (JS/TS) — replace ESLint + Prettier for most rules ·
  `npm i -D @biomejs/biome` or `npm i -D oxlint`
- **lefthook** — git hooks runner · runs the same checks before a commit ·
  `npm i -D lefthook` or `brew install lefthook`

## Context and cost

- **Status line meter** (ships as `.claude/statusline.mjs`, off by default) —
  replaces guessing when to `/compact` · shows context used, cache hit
  ratio, session cost and elapsed time at zero context tokens; the idea is
  FreeHand's per-turn meter (below) · enable it in
  `.claude/settings.local.json`:
  `"statusLine": { "type": "command", "command": "node .claude/statusline.mjs" }`

## Browser testing

- **Playwright CLI** — replaces Playwright MCP · the agent calls a command
  instead of loading MCP tool schemas and page snapshots; a third-party guide
  reports about 4× fewer tokens · `npm i -g @playwright/cli`

## Python environments

- **`uv`** — replaces pip + venv + pipx · one fast command, a lockfile, no
  "which Python?" guessing · `brew install uv`

## Other harnesses

- **FreeHand** (Microsoft, alpha) — a separate agent CLI with a prompt of
  about 0.35K tokens and one bash tool. It reads `AGENTS.md` and Agent Skills
  once you trust the folder, so a leanharness install works there without
  changes. Install: `uv tool install freehand-ai`.
  **Warning:** FreeHand has no sandbox and no approval step: run it in a
  container. leanharness's deny rules and hooks (`.claude/settings.json`)
  are Claude Code only and do not protect you there. Its benchmark claims
  are self-reported.
