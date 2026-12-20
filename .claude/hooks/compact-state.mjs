#!/usr/bin/env node
// SessionStart(compact) hook: after compaction, restore the facts a summary
// tends to lose — the Verify command, the branch, the files changed so far.
// Deterministic code, not a model call. The goal and the decisions made this
// session can only come from the model: CLAUDE.md's Compact Instructions
// cover those.
//
// Contract: plain stdout on exit 0 is added to the session context. Always
// exits 0; on any failure it prints nothing.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

try {
  // Works before the first commit too; empty on a detached HEAD.
  const branch = git('branch', '--show-current').trim() || '(detached HEAD)';
  // -z: paths come unquoted; a rename's origin follows as its own entry.
  const entries = git('status', '--porcelain', '-z').split('\0').filter(Boolean);
  const changed = [];
  for (let i = 0; i < entries.length; i++) {
    changed.push(entries[i].slice(3));
    if (/^[RC]/.test(entries[i])) i++;
  }
  let verify = null;
  try {
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    const line = agents.split('\n').find((l) => /^- Verify\b/.test(l));
    if (line && !/`<[^`>]+>`/.test(line)) verify = line.slice(2); // skip an unfilled placeholder
  } catch {
    // no AGENTS.md: report the git state alone
  }

  const lines = ['State after compaction (from git and AGENTS.md):'];
  if (verify) lines.push(`- ${verify}`);
  lines.push(`- Branch: ${branch}`);
  if (changed.length) {
    const shown = changed.slice(0, 6).join(', ');
    const more = changed.length > 6 ? ` (+${changed.length - 6} more)` : '';
    lines.push(`- Changed files: ${shown}${more}`);
  }
  console.log(lines.join('\n'));
} catch {
  // not a git repo, or git missing: print nothing
}
