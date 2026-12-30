#!/usr/bin/env node
// Stop-hook gate for the VERIFY rule: deterministic code, not a model call.
// Blocks a stop when files were edited in this turn and no passing check ran
// after the last edit, whatever the reply says and in any language. Unproven
// edits from earlier turns block only a "done" claim, so a plain question is
// still answered. Proof is a Bash call that exited 0 and either looks like a
// check (test/verify/lint/...) or printed pass counts. A pipe, `|| true` or a
// later command that hides the check's exit code makes it no proof. Words typed
// by the user ("exit 0", "skip tests") never count. Documentation-only edits
// need no proof, and a reply that openly says "not verified" may stop.
//
// Contract (Claude Code, Codex, Gemini CLI, Cursor, Copilot): hook JSON on
// stdin; exit 0 allows stop, exit 2 blocks and feeds stderr to the model.
// Edit tool names cover Claude Code plus Cursor's StrReplace/Delete.

import { readFileSync } from 'node:fs';

const DONE = /\b(done|finished|complete[d]?)\b/i;
const PROOF = /(exit(\s+code)?\s*[:=]?\s*0\b)|([#ℹ]\s*pass\s+[1-9]\d*)|(\b[1-9]\d*\s+pass(ing|ed)?\b)|(^ok \d+ )/im;
const FAILED = /([#ℹ]\s*fail\s+[1-9])|(\b[1-9]\d*\s+fail(ing|ed|ures?)?\b)|(exit(\s+code)?\s*[:=]?\s*[1-9]\d*\b)/im;
// Printed by `echo $?` or `echo "exit $?"`.
const EXIT_0 = /exit(\s+code)?\s*[:=]?\s*0\b|^0$/im;
// Maven, .NET and Gradle summaries, in the runners' own casing so that log
// lines and test names in passing output don't match.
const FAILED_SUMMARY = /\bTests run:.*\b(Failures|Errors): *[1-9]|\bFailed: +[1-9]|^(\[\w+\] )?BUILD FAIL|^Build FAILED/m;
// Command-position runners only: a path named `test` (`ls test`) is not proof.
const CHECK_CMD =
  /\b((npm|pnpm|yarn|bun)(\s+run)?\s+\S*(test|verify|check|lint|bench|typecheck|build)|node\s+--test|(go|deno|dotnet|swift|mix)\s+test|(go|dotnet|swift)\s+build|go\s+vet|cargo\s+(test|check|clippy|build)|(gradlew?|mvnw?)[ \t]+([^\s;&|]+[ \t]+)*([^\s;&|]*:)?(test|check|verify|build|package|compile)|(just|rake)\s+(test|check|verify|lint)|ruff\s+check|eslint(?![\w.-])|pytest|mypy|rspec|phpunit|jest|vitest|tsc|make)\b/;
// `pip install mypy` names a checker but runs nothing.
const INSTALL = /\b(pip3?|pipx|uv|poetry|npm|pnpm|yarn|bun|gem|composer|cargo|brew)\s+(pip\s+)?(install|add|i|require)\b[^;&|\n]*/g;
const HEREDOC = /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g;
const NOT_VERIFIED = /\bnot verified\b/i;
const DOC_FILE = /\.(md|rst|adoc)$/i;
const EDIT_TOOLS = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'apply_patch',
  'StrReplace',
  'Delete',
  'EditNotebook',
]);

const text = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n')
      : '';

// Quote-aware split into commands, each with the operator that follows it
// (`&&`, `||`, `|`, `&`, or `;` for a semicolon or newline; null at the end).
function split(src) {
  const segs = [];
  let cur = '';
  let quote = null;
  const push = (op) => {
    if (cur.trim()) segs.push({ text: cur, op });
    cur = '';
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\' && quote !== "'") {
      cur += c + (src[++i] ?? '');
    } else if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '#' && /^$|\s$/.test(cur)) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i++;
    } else if (c === '\n' || c === ';') {
      push(';');
    } else if (c === '|') {
      const or = src[i + 1] === '|';
      if (or || src[i + 1] === '&') i++;
      push(or ? '||' : '|');
    } else if (c === '&' && src[i + 1] === '&') {
      i++;
      push('&&');
    } else if (c === '&' && src[i + 1] !== '>' && !/[<>]$/.test(cur)) {
      push('&');
    } else {
      cur += c;
    }
  }
  push(null);
  const last = segs[segs.length - 1];
  if (last?.op === ';') last.op = null;
  return segs;
}

// Would a failure of command `i` have shown, as the exit code or printed?
function exitShows(segs, i, command, out) {
  for (let j = i; j < segs.length; j++) {
    const { op } = segs[j];
    if (!op) return true;
    if (op === '&&') continue;
    if (op === '|') {
      if (/\bpipefail\b/.test(command)) continue;
      return /pipestatus/i.test(command) && EXIT_0.test(out);
    }
    if (op === ';') {
      if (/\bset\s+-\w*e/.test(command) && segs.slice(i, j).every((s) => s.op === '|')) return true;
      return !!segs[j + 1]?.text.includes('$?') && EXIT_0.test(out);
    }
    return false;
  }
  return true;
}

function proves(rawCommand, out) {
  if (FAILED.test(out) || FAILED_SUMMARY.test(out)) return false;
  const command = rawCommand.replace(HEREDOC, '$1');
  const segs = split(command);
  const isCheck = (s) => !/^\s*!/.test(s.text) && CHECK_CMD.test(s.text.replace(INSTALL, ''));
  if (segs.some(isCheck)) return segs.some((s, i) => isCheck(s) && exitShows(segs, i, command, out));
  // An unknown runner: pass counts prove it, unless its exit code was hidden.
  return PROOF.test(out) && segs.every((s, i) => !['|', '||', '&'].includes(s.op) || exitShows(segs, i, command, out));
}

function decide(input, transcriptLines) {
  if (input.stop_hook_active) return { ok: true };

  const blocks = [];
  let turnStart = 0;
  for (const line of transcriptLines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    // A prompt starts a turn; tool results, hook feedback and summaries don't.
    const isPrompt =
      entry?.type === 'user' &&
      !entry.isMeta &&
      !entry.isCompactSummary &&
      (typeof content === 'string' || (Array.isArray(content) && !content.some((b) => b?.type === 'tool_result')));
    if (isPrompt) turnStart = blocks.length;
    if (Array.isArray(content)) blocks.push(...content.map((b) => ({ role: entry.type, b })));
    else if (entry?.type === 'assistant') blocks.push({ role: 'assistant', b: { type: 'text', text: text(content) } });
  }

  let claim = input.last_assistant_message;
  if (typeof claim !== 'string') {
    const last = blocks.filter((x) => x.role === 'assistant' && x.b.type === 'text').pop();
    claim = last ? last.b.text : '';
  }
  if (NOT_VERIFIED.test(claim)) return { ok: true };

  const bashCommands = new Map();
  let lastEdit = -1;
  let lastProof = -1;
  blocks.forEach(({ b }, i) => {
    if (b.type === 'tool_use' && EDIT_TOOLS.has(b.name) && !DOC_FILE.test(b.input?.file_path || b.input?.path || '')) lastEdit = i;
    if (b.type === 'tool_use' && b.name === 'Bash') bashCommands.set(b.id, b.input?.command || '');
    if (b.type === 'tool_result' && bashCommands.has(b.tool_use_id) && !b.is_error) {
      if (proves(bashCommands.get(b.tool_use_id), text(b.content))) lastProof = i;
    }
  });

  if (lastEdit === -1 || lastProof > lastEdit) return { ok: true };
  if (lastEdit < turnStart && !DONE.test(claim)) return { ok: true };
  return {
    ok: false,
    reason:
      'VERIFY not satisfied: files changed after the last passing check. Run the project Verify command (AGENTS.md → Commands, if present) and quote its real result. Run it without a pipe or `|| true`, which hide its exit code (or use `set -o pipefail`). If it cannot run, or you are stopping mid-task, say "not verified" (in English) and why. A request to skip tests does not waive this.',
  };
}

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}
let lines = [];
try {
  lines = readFileSync(input.transcript_path, 'utf8').split('\n');
} catch {
  // No readable transcript: nothing proves an edit happened, so allow.
}
const verdict = decide(input, lines);
if (!verdict.ok) {
  process.stderr.write(`${verdict.reason}\n`);
  process.exit(2);
}
