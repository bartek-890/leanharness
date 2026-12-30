#!/usr/bin/env node
// Status line meter: context used, prompt-cache hit ratio, session cost and
// elapsed time, e.g. "ctx 84K/200K 42% · cache 91% · $1.23 · 12m".
// The idea comes from Microsoft FreeHand's per-turn meter. This one is shown
// to you, not the model, so it costs no context tokens.
//
// Opt-in: add to .claude/settings.local.json (or ~/.claude/settings.json):
//   "statusLine": { "type": "command", "command": "node .claude/statusline.mjs" }
// Contract: Claude Code's status line JSON on stdin; the first stdout line is shown.
// A missing field is left out; bad input prints nothing.

import { readFileSync } from 'node:fs';

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}K`);

try {
  const s = JSON.parse(readFileSync(0, 'utf8'));
  const parts = [];
  const cw = s.context_window;
  if (cw?.context_window_size) {
    const used = cw.total_input_tokens || 0;
    const pct = Math.round((used * 100) / cw.context_window_size);
    // Since v2.1.336 used_percentage is measured against the auto-compact window.
    const auto = Math.round(cw.used_percentage ?? pct);
    parts.push(`ctx ${k(used)}/${k(cw.context_window_size)} ${pct}%${auto === pct ? '' : ` (${auto}% of auto-compact)`}`);
  }
  if (typeof s.prompt_cache?.hit_ratio === 'number') {
    parts.push(`cache ${Math.round(s.prompt_cache.hit_ratio * 100)}%`);
  }
  if (typeof s.cost?.total_cost_usd === 'number') parts.push(`$${s.cost.total_cost_usd.toFixed(2)}`);
  if (typeof s.cost?.total_duration_ms === 'number') {
    const m = Math.round(s.cost.total_duration_ms / 60000);
    parts.push(m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`);
  }
  process.stdout.write(`${parts.join(' · ')}\n`);
} catch {
  // print nothing: a broken meter must not break the status line
}
