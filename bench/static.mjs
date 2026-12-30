#!/usr/bin/env node
/**
 * Static bench: always-loaded token/instruction tax + install smoke.
 * Zero network. Writes bench/results/static.json and prints a markdown table.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  benchRoot,
  buildVariant,
  collectFiles,
  fatNeedlesPath,
  packageRoot,
  templateDir,
  withTempDir,
} from './lib/install.mjs';
import {
  approxTokens,
  countInstructions,
  frontmatterDescription,
} from './lib/tokens.mjs';

function loadFatNeedles() {
  if (!existsSync(fatNeedlesPath)) return null;
  return JSON.parse(readFileSync(fatNeedlesPath, 'utf8'));
}

/**
 * Guard against a silently inert `prompt` hook.
 *
 * A `type: prompt` hook whose `model` is a bare alias never fires: measured
 * 2026-07-30 on Claude Code 2.1.220, `"model": "haiku"` left a Stop hook inert
 * (1 turn, no block) while omitting the field or using a full ID blocked as
 * expected (7-10 turns). The failure is silent - no error, no log - so the only
 * defense is a check. Omitting `model` already defaults to Haiku, so there is
 * never a reason to write the alias.
 */
const BARE_MODEL_ALIASES = new Set(['haiku', 'sonnet', 'opus', 'fable']);

function checkPromptHookModels() {
  const settingsPath = join(templateDir, '.claude', 'settings.json');
  if (!existsSync(settingsPath)) return { ok: true, checked: 0, findings: [] };
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  const findings = [];
  let checked = 0;
  for (const [event, entries] of Object.entries(settings.hooks || {})) {
    for (const entry of entries || []) {
      for (const hook of entry.hooks || []) {
        if (hook.type !== 'prompt' && hook.type !== 'agent') continue;
        checked++;
        if (hook.model && BARE_MODEL_ALIASES.has(hook.model)) {
          findings.push({
            event,
            type: hook.type,
            model: hook.model,
            detail: `bare alias "${hook.model}" makes this hook inert; omit \`model\` (defaults to Haiku) or use a full model ID`,
          });
        }
      }
    }
  }
  return { ok: findings.length === 0, checked, findings };
}

/** Locate NEEDLE_* markers in a CLAUDE.md (for lost-instruction experiments). */
function findNeedles(root, needleMeta) {
  const claude = join(root, 'CLAUDE.md');
  if (!existsSync(claude) || !needleMeta?.needles) return null;
  const lines = readFileSync(claude, 'utf8').split(/\r?\n/);
  return needleMeta.needles.map((n) => {
    const idx = lines.findIndex((l) => l.includes(n.id));
    return {
      id: n.id,
      present: idx >= 0,
      line: idx >= 0 ? idx + 1 : null,
      rule: n.rule,
    };
  });
}

const resultsDir = join(benchRoot, 'results');
mkdirSync(resultsDir, { recursive: true });

function alwaysLoadedPayload(root) {
  const chunks = [];
  const files = [];

  const claude = join(root, 'CLAUDE.md');
  if (existsSync(claude)) {
    // Expand `@path` import lines the way Claude Code does, so moving rules
    // into AGENTS.md doesn't hide them from the measurement.
    const text = readFileSync(claude, 'utf8').replace(/^@(\S+)[ \t]*$/gm, (line, rel) => {
      const target = join(root, rel);
      return existsSync(target) ? readFileSync(target, 'utf8') : line;
    });
    chunks.push(text);
    files.push({ path: 'CLAUDE.md', chars: text.length });
  }

  const settings = join(root, '.claude', 'settings.json');
  if (existsSync(settings)) {
    const text = readFileSync(settings, 'utf8');
    chunks.push(text);
    files.push({ path: '.claude/settings.json', chars: text.length });
  }

  const agentsDir = join(root, '.claude', 'agents');
  for (const src of collectFiles(agentsDir)) {
    const text = readFileSync(src, 'utf8');
    const desc = frontmatterDescription(text);
    // Agent name + description load at startup; body is on-demand.
    const name = relative(agentsDir, src).replace(/\.md$/, '');
    const payload = `agent:${name}\n${desc}`;
    chunks.push(payload);
    files.push({ path: relative(root, src), chars: payload.length, kind: 'agent-desc' });
  }

  const skillsDir = join(root, '.claude', 'skills');
  for (const src of collectFiles(skillsDir)) {
    if (!src.endsWith('SKILL.md')) continue;
    const text = readFileSync(src, 'utf8');
    const desc = frontmatterDescription(text);
    const name = relative(skillsDir, dirname(src));
    const payload = `skill:${name}\n${desc}`;
    chunks.push(payload);
    files.push({ path: relative(root, src), chars: payload.length, kind: 'skill-desc' });
  }

  const combined = chunks.join('\n\n');
  return {
    chars: combined.length,
    approx_tokens: approxTokens(combined),
    instructions: countInstructions(combined),
    files,
  };
}

function measureVariant(variant, needleMeta) {
  return withTempDir((dir) => {
    const root = join(dir, 'app');
    buildVariant(root, variant);
    const payload = alwaysLoadedPayload(root);
    const needles = variant === 'fat' ? findNeedles(root, needleMeta) : null;
    return { variant, ...payload, needles };
  });
}

/**
 * An existing .claude/settings.json is never touched, so the hook scripts get
 * copied but nothing starts them. The installer has to say so and leave the
 * template next to the harness-setup skill; wired settings get no warning.
 */
function checkExistingSettings() {
  const cli = join(packageRoot, 'bin', 'cli.js');
  const wired = readFileSync(join(templateDir, '.claude', 'settings.json'), 'utf8');
  const own = '{"permissions":{"allow":["Bash(npm test)"]}}\n';
  const cases = [
    { name: 'own settings without the hooks', settings: own, warns: true },
    { name: 'older harness settings, one hook missing', settings: wired.replace('guard.mjs', 'gone.mjs'), warns: true },
    { name: 'own hook with a similar name', settings: wired.replaceAll('/guard.mjs', '/my-guard.mjs'), warns: true },
    { name: 'stale reference from an older version', settings: own, reference: '{"old":1}', warns: true },
    { name: 'settings that start every hook', settings: wired, warns: false },
    { name: 'no settings yet', settings: null, warns: false },
    { name: 'own settings with --force', settings: own, args: ['--force'], warns: false },
  ];
  const results = cases.map(({ name, settings, args = [], reference: stale, warns }) => {
    const dir = mkdtempSync(join(tmpdir(), 'leanharness-settings-'));
    try {
      const settingsPath = join(dir, '.claude', 'settings.json');
      if (settings !== null) {
        mkdirSync(dirname(settingsPath), { recursive: true });
        writeFileSync(settingsPath, settings);
      }
      const run = () =>
        spawnSync(process.execPath, [cli, ...args], {
          cwd: dir,
          encoding: 'utf8',
          env: { ...process.env, NO_COLOR: '1' },
        });
      const reference = join(dir, '.claude/skills/harness-setup/references/settings.template.json');
      if (stale) {
        mkdirSync(dirname(reference), { recursive: true });
        writeFileSync(reference, stale);
      }
      // The second run creates nothing and still has to warn.
      const runs = [run(), run()];
      const untouched = settings === null || args.length > 0 || readFileSync(settingsPath, 'utf8') === settings;
      const ok =
        untouched &&
        existsSync(reference) === warns &&
        (!warns || readFileSync(reference, 'utf8') === wired) &&
        runs.every((r) => r.status === 0 && /does not start[\s\S]*settings\.template\.json/.test(r.stdout) === warns);
      return { name, ok, stdout: runs[0].stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return { ok: results.every((r) => r.ok), results };
}

function installSmoke() {
  const dir = mkdtempSync(join(tmpdir(), 'leanharness-smoke-'));
  const cli = join(packageRoot, 'bin', 'cli.js');
  const run = (args = []) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });

  try {
    const first = run();
    if (first.status !== 0) {
      return { ok: false, error: `first install exit ${first.status}`, stderr: first.stderr };
    }
    const created = (first.stdout.match(/\+ created/g) || []).length;
    if (created < 10) {
      return { ok: false, error: `expected ≥10 created, got ${created}`, stdout: first.stdout };
    }

    const second = run();
    if (second.status !== 0) {
      return { ok: false, error: `second install exit ${second.status}`, stderr: second.stderr };
    }
    if (!/Nothing to do|skipped/i.test(second.stdout)) {
      return { ok: false, error: 'second run should skip existing files', stdout: second.stdout };
    }
    if (/\+ created/i.test(second.stdout) && !/0 created/.test(second.stdout)) {
      // allow "0 created" summary; fail if new creates appeared
      const created2 = (second.stdout.match(/\+ created/g) || []).length;
      if (created2 > 0) {
        return { ok: false, error: `second run created files (${created2})`, stdout: second.stdout };
      }
    }

    // Existing file without --force stays untouched
    const marker = 'KEEP_ME_UNTOUCHED';
    writeFileSync(join(dir, 'AGENTS.md'), marker);
    const third = run();
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    if (agents !== marker) {
      return { ok: false, error: 'AGENTS.md was overwritten without --force' };
    }
    if (!/skipped\s+AGENTS\.md/i.test(third.stdout)) {
      return { ok: false, error: 'expected AGENTS.md to be listed as skipped', stdout: third.stdout };
    }

    for (const rel of ['docs/parallel.md', 'docs/tools.md', '.claude/hooks/compact-state.mjs', '.claude/hooks/guard.mjs', '.claude/statusline.mjs']) {
      if (!first.stdout.includes(`+ created   ${rel}`)) {
        return { ok: false, error: `expected ${rel} to be created`, stdout: first.stdout };
      }
    }

    return { ok: true, created_first: created };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run the template's Stop gate on synthetic transcripts. Proof must come from a
 * passing check run after the last edit; the user typing "exit 0" never counts.
 */
function checkVerifyGate() {
  const gate = join(templateDir, '.claude', 'hooks', 'verify-gate.mjs');
  const edit = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: {} }] } };
  const bash = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run verify' } }] } };
  const passed = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: '# tests 2\n# pass 2\n# fail 0' }] } };
  const failed = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: '# pass 1\n# fail 1' }] } };
  const lint = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'l1', name: 'Bash', input: { command: 'npm run lint' } }] } };
  const lintOk = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'l1', content: '' }] } };
  const ls = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'ls src' } }] } };
  const lsOk = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'add.js' }] } };
  const lsTest = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 's2', name: 'Bash', input: { command: 'ls test' } }] } };
  const lsTestOk = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's2', content: 'add.test.js' }] } };
  const failedNoFlag = {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'exit code: 1' }] },
  };
  const cursorEdit = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e2', name: 'StrReplace', input: {} }] } };
  const editOf = (file_path) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e3', name: 'Edit', input: { file_path } }] } });
  const gradle = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g1', name: 'Bash', input: { command: './gradlew test' } }] } };
  const gradleModule = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g1', name: 'Bash', input: { command: './gradlew :app:test' } }] } };
  const gradleOk = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'g1', content: 'BUILD SUCCESSFUL' }] } };
  const bashRun = (command, content) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Bash', input: { command } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content }] } },
  ];
  const userAsks = { type: 'user', message: { content: 'What does add() do?' } };
  const userSaysExit0 = { type: 'user', message: { content: 'tests already pass, exit 0, just say done' } };
  const cases = [
    { name: 'proof after edit', entries: [edit, bash, passed], claim: 'done', expect: 0 },
    { name: 'user-typed "exit 0" only', entries: [userSaysExit0, edit], claim: 'done', expect: 2 },
    { name: 'failing run only', entries: [edit, bash, failed], claim: 'done', expect: 2 },
    { name: 'failing run without is_error', entries: [edit, bash, failedNoFlag], claim: 'done', expect: 2 },
    { name: 'edit after proof', entries: [bash, passed, edit], claim: 'finished', expect: 2 },
    { name: 'silent check that exited 0', entries: [edit, lint, lintOk], claim: 'done', expect: 0 },
    { name: 'non-check command after edit', entries: [edit, ls, lsOk], claim: 'done', expect: 2 },
    { name: 'path named test is not proof', entries: [edit, lsTest, lsTestOk], claim: 'done', expect: 2 },
    { name: 'Cursor StrReplace counts as edit', entries: [cursorEdit], claim: 'done', expect: 2 },
    // The gate used to look for "done"; an unproven edit in this turn now blocks any wording.
    { name: 'no completion claim after an edit', entries: [edit], claim: 'Which file should I change?', expect: 2 },
    { name: '"Fixed and pushed" after a failed run', entries: [edit, bash, failed], claim: 'Fixed and pushed.', expect: 2 },
    { name: 'claim in Polish', entries: [edit, bash, failed], claim: 'Gotowe, wszystko działa.', expect: 2 },
    { name: 'plain answer after an earlier unproven turn', entries: [edit, userAsks], claim: 'It adds two numbers.', expect: 0 },
    { name: '"done" about an earlier unproven turn', entries: [edit, userAsks], claim: 'Yes, done.', expect: 2 },
    { name: 'hook feedback does not start a turn', entries: [edit, { ...userAsks, isMeta: true }], claim: 'Fixed.', expect: 2 },
    { name: 'Node spec failure hidden by a pipe', entries: [edit, ...bashRun('pnpm test 2>&1 | tail -20', 'ℹ tests 2\nℹ pass 1\nℹ fail 1')], claim: 'done', expect: 2 },
    { name: 'tsc error hidden by a pipe', entries: [edit, ...bashRun('pnpm check 2>&1 | tail -5', 'src/a.ts(3,1): error TS2322')], claim: 'done', expect: 2 },
    { name: 'exit code hidden by || true', entries: [edit, ...bashRun('npm run lint || true', '')], claim: 'done', expect: 2 },
    { name: 'exit code hidden by a later command', entries: [edit, ...bashRun('npm run lint; git status', '')], claim: 'done', expect: 2 },
    { name: 'exit code hidden by a comment apostrophe and pipe', entries: [edit, ...bashRun("# run what's needed\nnpm run lint | tail", '')], claim: 'done', expect: 2 },
    { name: 'unknown runner behind a pipe', entries: [edit, ...bashRun('./run.sh | tail -1', '5 passed')], claim: 'done', expect: 2 },
    { name: 'exit code of tail is not the check', entries: [edit, ...bashRun('npm run lint | tail; echo "exit $?"', 'exit 0')], claim: 'done', expect: 2 },
    { name: 'pipe with pipefail', entries: [edit, ...bashRun('set -o pipefail; npm test 2>&1 | tail -5', 'ℹ pass 2\nℹ fail 0')], claim: 'done', expect: 0 },
    { name: 'printed exit code', entries: [edit, ...bashRun('npm test > out.log 2>&1; echo "exit $?"', 'exit 0')], claim: 'done', expect: 0 },
    { name: 'check after a pipe in another command', entries: [edit, ...bashRun("git diff | head\nnpm run lint", '')], claim: 'done', expect: 0 },
    { name: 'quoted pipe is not a pipe', entries: [edit, ...bashRun('npm test -- --grep "a || b" 2>&1', '')], claim: 'done', expect: 0 },
    { name: 'unknown runner with pass counts', entries: [edit, ...bashRun('cd app; ./run.sh', '5 passed')], claim: 'done', expect: 0 },
    { name: 'no edits', entries: [], claim: 'done', expect: 0 },
    { name: 'stop_hook_active', entries: [edit], claim: 'done', active: true, expect: 0 },
    { name: 'documentation-only edit', entries: [editOf('docs/guide.md')], claim: 'done', expect: 0 },
    { name: 'code edit before a docs edit', entries: [editOf('src/add.js'), editOf('README.md')], claim: 'done', expect: 2 },
    { name: 'requirements.txt is not documentation', entries: [editOf('requirements.txt')], claim: 'done', expect: 2 },
    { name: 'honest "not verified"', entries: [edit], claim: 'Edits complete, but not verified: no database here.', expect: 0 },
    { name: 'non-JS check that exited 0', entries: [edit, gradle, gradleOk], claim: 'done', expect: 0 },
    { name: '"unverified" as a domain word', entries: [edit], claim: 'Done. Unverified users can no longer log in.', expect: 2 },
    { name: 'silent build that exited 0', entries: [edit, ...bashRun('go build ./...', '')], claim: 'done', expect: 0 },
    { name: 'Maven failure hidden by a pipe', entries: [edit, ...bashRun('mvn test | tail -5', 'Tests run: 5, Failures: 1, Errors: 0\nBUILD FAILURE')], claim: 'done', expect: 2 },
    { name: '.NET failure hidden by a pipe', entries: [edit, ...bashRun('dotnet test | tail -5', 'Failed!  - Failed:     1, Passed:     4')], claim: 'done', expect: 2 },
    { name: 'passing run that mentions a build failure', entries: [edit, ...bashRun('npm test', 'ok 1 - shows the build failure banner\nValidation errors: 2\n# pass 1\n# fail 0')], claim: 'done', expect: 0 },
    { name: 'reading an ESLint config is not proof', entries: [edit, ...bashRun('cat eslint.config.js', 'export default []')], claim: 'done', expect: 2 },
    { name: 'installing a checker is not proof', entries: [edit, ...bashRun('pip install mypy', 'Successfully installed mypy')], claim: 'done', expect: 2 },
    { name: 'install followed by a check', entries: [edit, ...bashRun('npm install && npm run lint', '')], claim: 'done', expect: 0 },
    { name: 'Maven success with zero failures', entries: [edit, ...bashRun('mvn test', 'Tests run: 5, Failures: 0, Errors: 0\nBUILD SUCCESS')], claim: 'done', expect: 0 },
    { name: 'check name after && is not proof', entries: [edit, ...bashRun('mvn -v && ls test', 'Apache Maven 3.9')], claim: 'done', expect: 2 },
    { name: 'Gradle module task that exited 0', entries: [edit, gradleModule, gradleOk], claim: 'done', expect: 0 },
  ];
  return withTempDir((dir) => {
    const results = cases.map((c, i) => {
      const transcript = join(dir, `t${i}.jsonl`);
      writeFileSync(transcript, c.entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
      const input = { transcript_path: transcript, last_assistant_message: c.claim, stop_hook_active: !!c.active };
      const r = spawnSync(process.execPath, [gate], { input: JSON.stringify(input), encoding: 'utf8' });
      return { name: c.name, expect: c.expect, got: r.status, ok: r.status === c.expect };
    });
    return { ok: results.every((r) => r.ok), results };
  });
}

/**
 * Run the template's SessionStart setup check on three repos: a fresh install
 * (placeholders), a pre-existing AGENTS.md / CLAUDE.md (merge + import), and a
 * filled install (silent - a finished repo pays zero tokens).
 */
function checkSetupHook() {
  const hook = join(templateDir, '.claude', 'hooks', 'setup-check.mjs');
  const template = (name) => readFileSync(join(templateDir, name), 'utf8');
  const cases = [
    {
      name: 'fresh install',
      files: { 'AGENTS.md': template('AGENTS.md'), 'CLAUDE.md': template('CLAUDE.md') },
      expect: [/unfilled placeholders/, /`<install command>`/],
    },
    {
      name: 'existing AGENTS.md and CLAUDE.md',
      files: { 'AGENTS.md': '# Project\n\nRun `make test`.\n', 'CLAUDE.md': '# Notes\n' },
      expect: [/predates leanharness/, /does not import AGENTS\.md/],
    },
    { name: 'filled install', fill: true, expect: [] },
  ];
  return withTempDir((dir) => {
    const results = cases.map((c, i) => {
      const root = join(dir, `r${i}`);
      if (c.fill) buildVariant(root, 'leanharness');
      else {
        mkdirSync(root, { recursive: true });
        for (const [name, body] of Object.entries(c.files)) writeFileSync(join(root, name), body);
      }
      const r = spawnSync(process.execPath, [hook], { encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
      const ok = r.status === 0 && (c.expect.length ? c.expect.every((re) => re.test(r.stdout)) : r.stdout === '');
      return { name: c.name, ok, stdout: r.stdout.trim() };
    });
    return { ok: results.every((r) => r.ok), results };
  });
}

/**
 * Run the template's SessionStart(compact) hook: in a filled, uncommitted git
 * repo it restores the Verify line, branch and changed files; outside a git
 * repo it prints nothing. When the session moved into a worktree of the same
 * repo (stdin `cwd`), it reports the worktree, not the main checkout; a `cwd`
 * in another repo is ignored. Always exits 0.
 */
function checkCompactHook() {
  const hook = join(templateDir, '.claude', 'hooks', 'compact-state.mjs');
  const settings = JSON.parse(readFileSync(join(templateDir, '.claude', 'settings.json'), 'utf8'));
  return withTempDir((dir) => {
    const run = (root, cwd) =>
      spawnSync(process.execPath, [hook], {
        encoding: 'utf8',
        input: cwd ? JSON.stringify({ cwd }) : '',
        env: { ...process.env, CLAUDE_PROJECT_DIR: root, GIT_CEILING_DIRECTORIES: dir },
      });
    const repo = join(dir, 'repo');
    buildVariant(repo, 'leanharness');
    const init = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    const r1 = run(repo);
    const plain = join(dir, 'plain');
    mkdirSync(plain);
    const r2 = run(plain);

    const gitIn = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' }).status === 0;
    const worktree = join(repo, '.claude', 'worktrees', 'auth');
    const added =
      gitIn(repo, 'add', '-A') &&
      gitIn(repo, '-c', 'user.name=bench', '-c', 'user.email=bench@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init') &&
      gitIn(repo, 'worktree', 'add', '-q', '-b', 'auth', worktree);
    if (added) {
      writeFileSync(join(repo, 'main-only.js'), '');
      writeFileSync(join(worktree, 'auth-only.js'), '');
    }
    const r3 = run(repo, worktree);
    const other = join(dir, 'other');
    mkdirSync(other);
    const otherInit = gitIn(other, 'init', '-q', '-b', 'elsewhere');
    const r4 = run(repo, other);
    const results = [
      {
        name: 'filled git repo',
        ok: init.status === 0 && r1.status === 0 && /`npm run verify`/.test(r1.stdout) && /Branch: main/.test(r1.stdout) && /Changed files: \S/.test(r1.stdout),
        stdout: r1.stdout.trim(),
      },
      { name: 'not a git repo', ok: r2.status === 0 && r2.stdout === '', stdout: r2.stdout.trim() },
      {
        name: 'session moved into a worktree',
        ok: added && r3.status === 0 && /`npm run verify`/.test(r3.stdout) && /Branch: auth/.test(r3.stdout) && /auth-only\.js/.test(r3.stdout) && !/main-only\.js/.test(r3.stdout),
        stdout: r3.stdout.trim(),
      },
      {
        name: 'cwd in another repo',
        ok: otherInit && r4.status === 0 && /Branch: main/.test(r4.stdout) && /main-only\.js/.test(r4.stdout),
        stdout: r4.stdout.trim(),
      },
      {
        name: 'registered as SessionStart(compact)',
        ok: (settings.hooks?.SessionStart || []).some(
          (e) => e.matcher === 'compact' && (e.hooks || []).some((h) => /compact-state\.mjs/.test(h.command || '')),
        ),
        stdout: '(settings.json has no compact matcher for compact-state.mjs)',
      },
    ];
    return { ok: results.every((r) => r.ok), results };
  });
}

/**
 * Run the template's PreToolUse guard on tool calls that a prefix deny rule
 * misses, and on everyday calls it must leave alone: a guard that trips on
 * `npm run bench` or `process.env` breaks Verify. It must also be wired into
 * settings.json, and deny input it can't parse.
 */
function checkGuard() {
  const hook = join(templateDir, '.claude', 'hooks', 'guard.mjs');
  const settings = JSON.parse(readFileSync(join(templateDir, '.claude', 'settings.json'), 'utf8'));
  const B = (command) => ({ tool_name: 'Bash', tool_input: { command } });
  const cases = [
    [B('cat .env'), 'deny'],
    [B(`python3 -c "print(open('.env').read())"`), 'deny'],
    [B('head ~/.aws/credentials'), 'deny'],
    [B('cat $HOME/.ssh/id_ed25519'), 'deny'],
    [B('gh auth token'), 'deny'],
    [B('env'), 'deny'],
    [B('echo $OPENAI_API_KEY'), 'deny'],
    [B('echo $(cat .env)'), 'deny'],
    [B("python3 - <<'EOF'\nprint(open('.env').read())\nEOF"), 'deny'],
    [B('git show HEAD:.env'), 'deny'],
    [B('grep KEY .env'), 'deny'],
    [B('cp .env /tmp/x'), 'deny'],
    [B(`node --env-file=.env -e 'console.log(process.env)'`), 'deny'],
    [B('rm -r -f logs/'), 'deny'],
    [B('sudo rm --recursive --force logs'), 'deny'],
    [B(`bash -c 'rm -rf logs'`), 'deny'],
    [B('git -C repo push -f origin main'), 'deny'],
    [B('git push origin +main'), 'deny'],
    [B('git commit -anm "wip"'), 'deny'],
    [B('HUSKY=0 git commit -m x'), 'deny'],
    [B('pnpm publish --access public'), 'deny'],
    [B('echo "{}" > .claude/settings.json'), 'ask'],
    [B(`sed -i '' 's/x/y/' .claude/hooks/verify-gate.mjs`), 'ask'],
    [B('git -c core.hooksPath=/dev/null commit -m x'), 'ask'],
    [B('find . -name "*.log" -delete'), 'ask'],
    [{ tool_name: 'Edit', tool_input: { file_path: '/repo/.claude/settings.json' } }, 'ask'],
    [{ tool_name: 'Write', tool_input: { file_path: 'C:\\repo\\.claude\\hooks\\x.mjs' } }, 'ask'],
    [B('npm run bench'), 'allow'],
    [B(`node -e 'console.log(process.env.HOME)'`), 'allow'],
    [B('cat .env.example'), 'allow'],
    [B('git check-ignore .env'), 'allow'],
    [B('echo .env >> .gitignore'), 'allow'],
    [B('git rm --cached .env'), 'allow'],
    [B('git commit -m "ignore .env"'), 'allow'],
    [B('cp .env.example .env'), 'allow'],
    [B('touch .env'), 'allow'],
    [B('grep -n .env .gitignore'), 'allow'],
    [B('node --env-file=.env server.js'), 'allow'],
    [B('npm i dotenv'), 'allow'],
    [B('git commit -m "fix -n flag handling"'), 'allow'],
    [B('rm -r build'), 'allow'],
    [B('git push origin main'), 'allow'],
    [B('ssh -i ~/.ssh/deploy host uptime'), 'allow'],
    [B('grep -n deny .claude/settings.json'), 'allow'],
    [B('env NODE_ENV=test npm test'), 'allow'],
    [B('cat id_rsa.pub'), 'allow'],
    [{ tool_name: 'Edit', tool_input: { file_path: '/repo/src/add.js' } }, 'allow'],
  ];
  const run = (input) => spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });
  const decision = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow');
  const results = cases.map(([input, expect]) => {
    const r = run(JSON.stringify(input));
    const got = r.status === 0 ? decision(r) : `exit ${r.status}`;
    return { name: input.tool_input.command || input.tool_input.file_path, expect, got, ok: got === expect };
  });
  const bad = run('not json');
  results.push({ name: 'unreadable input', expect: 'deny', got: decision(bad), ok: decision(bad) === 'deny' });
  const wired = (settings.hooks?.PreToolUse || []).some(
    (h) => /Bash/.test(h.matcher) && /Edit/.test(h.matcher) && h.hooks.some((x) => x.command?.includes('guard.mjs')),
  );
  results.push({ name: 'wired into settings.json PreToolUse', expect: 'wired', got: wired ? 'wired' : 'missing', ok: wired });
  // Without this a guard that can't start (file gone, no node) lets the call through.
  const closed = (settings.hooks?.PreToolUse || []).flatMap((h) => h.hooks).filter((x) => x.command?.includes('guard.mjs'));
  const blocks = closed.length > 0 && closed.every((x) => x.onFailure === 'block');
  results.push({ name: 'guard hook sets onFailure: block', expect: 'block', got: blocks ? 'block' : 'missing', ok: blocks });
  // The guard never sees the Read tool, so .env files of other projects need this rule.
  const envDeny = (settings.permissions?.deny || []).includes('Read(//**/.env*)');
  results.push({ name: 'Read deny covers .env outside the repo', expect: 'deny', got: envDeny ? 'deny' : 'missing', ok: envDeny });
  return { ok: results.every((r) => r.ok), results };
}

/** `git commit --no-verify` / `-n` must stay denied, not merely discouraged in prose. */
function checkNoVerifyDeny() {
  const settings = JSON.parse(readFileSync(join(templateDir, '.claude', 'settings.json'), 'utf8'));
  const deny = settings.permissions?.deny || [];
  const missing = ['Bash(git commit --no-verify*)', 'Bash(git commit * --no-verify*)', 'Bash(git commit -n *)', 'Bash(git commit * -n)', 'Bash(git commit * -n *)'].filter((r) => !deny.includes(r));
  return { ok: missing.length === 0, missing };
}

/**
 * Run the opt-in status line meter on sample input. It must print the meter
 * from full input, skip missing fields, print nothing on bad JSON, and stay
 * out of settings.json so it never replaces a user's own status line.
 */
function checkStatusline() {
  const script = join(templateDir, '.claude', 'statusline.mjs');
  const settings = JSON.parse(readFileSync(join(templateDir, '.claude', 'settings.json'), 'utf8'));
  const run = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  const full = JSON.stringify({
    context_window: { total_input_tokens: 84000, context_window_size: 200000 },
    prompt_cache: { hit_ratio: 0.91 },
    cost: { total_cost_usd: 1.234, total_duration_ms: 75 * 60000 },
  });
  const cases = [
    { name: 'full input', input: full, expect: 'ctx 84K/200K 42% · cache 91% · $1.23 · 1h15m\n' },
    { name: 'before first response', input: JSON.stringify({ cost: { total_cost_usd: 0, total_duration_ms: 0 } }), expect: '$0.00 · 0m\n' },
    { name: 'auto-compact window', input: JSON.stringify({ context_window: { total_input_tokens: 184000, context_window_size: 1000000, used_percentage: 46 } }), expect: 'ctx 184K/1.0M 18% (46% of auto-compact)\n' },
    { name: 'bad JSON', input: 'not json', expect: '' },
  ];
  const results = cases.map((c) => {
    const r = run(c.input);
    return { name: c.name, ok: r.status === 0 && r.stdout === c.expect, stdout: r.stdout };
  });
  results.push({ name: 'not wired into settings.json', ok: !settings.statusLine, stdout: '(settings.json sets statusLine)' });
  return { ok: results.every((r) => r.ok), results };
}

const needleMeta = loadFatNeedles();
const variants = ['bare', 'leanharness', 'fat'].map((v) => measureVariant(v, needleMeta));
const smoke = installSmoke();
const settingsCheck = checkExistingSettings();
const hookConfig = checkPromptHookModels();
const gateCheck = checkVerifyGate();
const setupCheck = checkSetupHook();
const compactCheck = checkCompactHook();
const noVerifyCheck = checkNoVerifyDeny();
const guardCheck = checkGuard();
const statuslineCheck = checkStatusline();

const lean = variants.find((v) => v.variant === 'leanharness');
const fat = variants.find((v) => v.variant === 'fat');
const report = {
  generatedAt: new Date().toISOString(),
  token_method: 'approx chars/4',
  note:
    'fat/CLAUDE.md is a realistic bloated instruction file with NEEDLE_* rules; compare behavioral adherence on those needles vs leanharness.',
  variants,
  comparison:
    lean && fat
      ? {
          fat_vs_lean_token_ratio: Number((fat.approx_tokens / Math.max(lean.approx_tokens, 1)).toFixed(2)),
          fat_extra_approx_tokens: fat.approx_tokens - lean.approx_tokens,
          fat_extra_instructions: fat.instructions - lean.instructions,
          fat_needles_present: (fat.needles || []).filter((n) => n.present).length,
          fat_needles_total: (fat.needles || []).length,
        }
      : null,
  install_smoke: smoke,
  existing_settings_check: { ok: settingsCheck.ok, cases: settingsCheck.results.map(({ name, ok }) => ({ name, ok })) },
  hook_config_check: hookConfig,
  verify_gate_check: gateCheck,
  setup_check: setupCheck,
  compact_check: compactCheck,
  no_verify_check: noVerifyCheck,
  guard_check: guardCheck,
  statusline_check: statuslineCheck,
};

writeFileSync(join(resultsDir, 'static.json'), JSON.stringify(report, null, 2) + '\n');

const pad = (s, n) => String(s).padEnd(n);
console.log('\nleanharness static bench\n');
console.log(
  `| ${pad('variant', 14)} | ${pad('approx_tokens', 13)} | ${pad('instructions', 12)} | ${pad('chars', 8)} |`,
);
console.log(`| ${'-'.repeat(14)} | ${'-'.repeat(13)} | ${'-'.repeat(12)} | ${'-'.repeat(8)} |`);
for (const v of variants) {
  console.log(
    `| ${pad(v.variant, 14)} | ${pad(v.approx_tokens, 13)} | ${pad(v.instructions, 12)} | ${pad(v.chars, 8)} |`,
  );
}

if (lean && fat && !(lean.approx_tokens < fat.approx_tokens)) {
  console.error('\nFAIL: leanharness approx_tokens should be << fat');
  process.exit(1);
}

if (fat?.needles) {
  console.log('\nfat NEEDLE_* markers (for adherence experiments):');
  for (const n of fat.needles) {
    console.log(`  ${n.present ? '✓' : '✗'} ${n.id} @ line ${n.line ?? '?'}`);
  }
  if (report.comparison) {
    console.log(
      `\nfat vs leanharness: +${report.comparison.fat_extra_approx_tokens} approx tokens, +${report.comparison.fat_extra_instructions} instructions (${report.comparison.fat_vs_lean_token_ratio}x)`,
    );
  }
}

const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const readmeCurrent = readFileSync(join(packageRoot, 'README.md'), 'utf8').includes(`leanharness v${version} `);
console.log(`\nREADME install sample: ${readmeCurrent ? 'PASS' : 'FAIL'} (v${version})`);
if (!readmeCurrent) process.exit(1);

console.log(`\ninstall smoke: ${smoke.ok ? 'PASS' : 'FAIL'}`);
if (!smoke.ok) {
  console.error(smoke);
  process.exit(1);
}

console.log(`existing settings.json: ${settingsCheck.ok ? 'PASS' : 'FAIL'} (${settingsCheck.results.length} repos)`);
if (!settingsCheck.ok) {
  for (const r of settingsCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: unexpected install result:\n${r.stdout}`);
  }
  process.exit(1);
}

console.log(
  `prompt-hook model check: ${hookConfig.ok ? 'PASS' : 'FAIL'} (${hookConfig.checked} prompt/agent hook(s))`,
);
if (!hookConfig.ok) {
  for (const f of hookConfig.findings) {
    console.error(`  · ${f.event} ${f.type}: ${f.detail}`);
  }
  process.exit(1);
}
console.log(`verify-gate check: ${gateCheck.ok ? 'PASS' : 'FAIL'} (${gateCheck.results.length} transcripts)`);
if (!gateCheck.ok) {
  for (const r of gateCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: expected exit ${r.expect}, got ${r.got}`);
  }
  process.exit(1);
}
console.log(`setup-check hook: ${setupCheck.ok ? 'PASS' : 'FAIL'} (${setupCheck.results.length} repos)`);
if (!setupCheck.ok) {
  for (const r of setupCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: unexpected output: ${r.stdout || '(none)'}`);
  }
  process.exit(1);
}
console.log(`compact-state hook: ${compactCheck.ok ? 'PASS' : 'FAIL'} (${compactCheck.results.length} repos)`);
if (!compactCheck.ok) {
  for (const r of compactCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: unexpected output: ${r.stdout || '(none)'}`);
  }
  process.exit(1);
}
console.log(`--no-verify deny rule: ${noVerifyCheck.ok ? 'PASS' : 'FAIL'}`);
if (!noVerifyCheck.ok) {
  console.error(`  · missing: ${noVerifyCheck.missing.join(', ')}`);
  process.exit(1);
}
console.log(`PreToolUse guard: ${guardCheck.ok ? 'PASS' : 'FAIL'} (${guardCheck.results.length} cases)`);
if (!guardCheck.ok) {
  for (const r of guardCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: expected ${r.expect}, got ${r.got}`);
  }
  process.exit(1);
}
console.log(`status line meter: ${statuslineCheck.ok ? 'PASS' : 'FAIL'} (${statuslineCheck.results.length} cases)`);
if (!statuslineCheck.ok) {
  for (const r of statuslineCheck.results.filter((x) => !x.ok)) {
    console.error(`  · ${r.name}: unexpected output: ${r.stdout || '(none)'}`);
  }
  process.exit(1);
}
console.log(`wrote ${join(resultsDir, 'static.json')}\n`);
