#!/usr/bin/env node
// PreToolUse guard: deterministic code, not a model call. It backs the
// settings.json deny rules where a prefix match can't reach:
//   1. SECRETS read through Bash: `cat .env`, `python -c "open('.env')"`,
//      `head ~/.aws/credentials`, `gh auth token`, a bare `env` dump.
//   2. Destructive commands in any flag spelling or wrapper: `rm -r -f`,
//      `sudo rm --recursive --force`, `git -C x push -f`, `git commit -nm`,
//      `bash -c '…'`, `pnpm publish`.
//   3. Tampering with the guards themselves: shell writes to
//      .claude/settings*.json, .claude/hooks/ or .git/hooks/, core.hooksPath,
//      disableAllHooks. These ask instead of deny, so a human can approve.
// Not a sandbox: a script written to disk and run later, or `grep -r` over a
// tree holding .env, is not caught. `npx leanharness --sandbox` is the boundary.
//
// Contract (Claude Code): hook JSON on stdin; a decision is printed as
// hookSpecificOutput.permissionDecision. No output allows the call. Input
// that is not JSON, or a guard error, is denied: a guard that can't check
// the call can't pass it.

import { readFileSync } from 'node:fs';

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'xargs', 'timeout']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl', 'deno', 'bun', 'php']);
const WRITERS = new Set(['tee', 'mv', 'cp', 'rm', 'chmod', 'chown', 'ln', 'truncate', 'dd', 'install', 'unlink', 'touch']);
// Commands that name a secret file without printing it.
const NAME_ONLY = new Set(['ls', 'test', '[', 'stat', 'file', 'touch', 'echo', 'printf']);
const GIT_NAME_ONLY = ['add', 'rm', 'mv', 'commit', 'check-ignore', 'ls-files', 'status'];
const SSH_TOOLS = new Set(['ssh', 'scp', 'sftp', 'ssh-add', 'ssh-keygen', 'ssh-copy-id', 'rsync']);

const B = `(?:^|[\\s'"=:/(<,])`; // boundary before a path, so process.env / dotenv never match
const E = `(?=$|[\\s'"):;,|&>/])`;
const SECRET_FILES = new RegExp(`${B}\\.env(?:rc|\\.(?!example|sample|template|dist)[\\w.-]+)?${E}`);
const SECRET_STORES = new RegExp(
  `${B}(?:\\.aws|\\.gnupg|\\.netrc|\\.git-credentials|\\.pgpass|\\.docker/config\\.json|\\.kube/config|\\.config/gh/hosts\\.yml)${E}|${B}\\.ssh${E}|\\bid_(?:rsa|ed25519|ecdsa|dsa)\\b(?!\\.pub)`,
);
const SECRET_VAR = /\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)\w*\}?/i;
const GUARD_PATHS = /\.claude\/(?:settings(?:\.local)?\.json|hooks\/)|\.git\/hooks\//;
const GUARD_KNOBS = /core\.hooksPath|disableAllHooks/;

// Quote-aware split into commands; `$(…)` and backticks become their own commands.
function parse(src) {
  const cmds = [[]];
  let word = null;
  let quote = null;
  const end = () => {
    if (word !== null) cmds[cmds.length - 1].push(word);
    word = null;
  };
  const next = () => {
    end();
    if (cmds[cmds.length - 1].length) cmds.push([]);
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < src.length) word += src[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '\\' && i + 1 < src.length) {
      word = (word ?? '') + src[++i];
    } else if (/\s/.test(c) && c !== '\n') {
      end();
    } else if ('\n;&|`()'.includes(c) || (c === '$' && src[i + 1] === '(')) {
      if (c === '$') i++;
      next();
    } else if (c === '>' || c === '<') {
      end();
      let op = c;
      while (src[i + 1] === '>' || src[i + 1] === '&') op += src[++i];
      cmds[cmds.length - 1].push({ redirect: op });
    } else {
      word = (word ?? '') + c;
    }
  }
  end();
  return cmds.filter((c) => c.length);
}

const base = (w) => (typeof w === 'string' ? w.split('/').pop() : '');

// Strip env assignments and wrappers; return { assigns, argv, redirects }.
function normalize(tokens) {
  const assigns = [];
  const argv = [];
  const redirects = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (typeof t === 'object') {
      if (typeof tokens[i + 1] === 'string') redirects.push(tokens[++i]);
    } else argv.push(t);
  }
  while (argv.length) {
    if (/^\w+=/.test(argv[0])) assigns.push(argv.shift());
    else if (WRAPPERS.has(base(argv[0])) && argv.length > 1) {
      const w = base(argv.shift());
      while (argv.length && (argv[0].startsWith('-') || /^\w+=/.test(argv[0]) || (w === 'timeout' && /^\d/.test(argv[0])))) {
        const flag = argv.shift();
        if (/^\w+=/.test(flag)) assigns.push(flag);
      }
    } else break;
  }
  return { assigns, argv, redirects };
}

// The part of a command that could print a secret file: not a grep pattern,
// not a cp/mv destination, not --env-file handed to a program that runs.
function readText(head, argv, redirects) {
  if (NAME_ONLY.has(head) || (head === 'git' && GIT_NAME_ONLY.includes(gitSub(argv).sub))) return '';
  let args = argv.slice(1);
  if (head === 'cp' || head === 'mv') args = args.slice(0, -1);
  if (['grep', 'egrep', 'rg'].includes(head) && !args.some((a) => a === '-e' || a === '-f')) {
    const pattern = args.findIndex((a) => !a.startsWith('-'));
    args = args.filter((_, i) => i !== pattern);
  }
  if (!args.some((a) => /^-\w*[ecp]\w*$/.test(a) || a === '--eval' || a === '--print')) {
    args = args.filter((a) => !a.startsWith('--env-file'));
  }
  return [head, ...args, ...redirects].join(' ');
}

// Short-flag clusters: `-rf` → r, f. Long flags stay whole.
const hasFlag = (args, short, long) =>
  args.some((a) => long.includes(a) || (/^-[A-Za-z]+$/.test(a) && [...a.slice(1)].some((ch) => short.includes(ch))));

function gitSub(argv) {
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) i += ['-C', '-c', '--git-dir', '--work-tree'].includes(argv[i]) ? 2 : 1;
  return { sub: argv[i], args: argv.slice(i + 1), globals: argv.slice(1, i) };
}

// git commit -n hides in clusters (`-anm msg`) but not in a message value.
function commitSkipsHooks(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-verify') return true;
    if (['-m', '-F', '-C', '-c', '--message', '--file', '--author', '--date'].includes(a)) i++;
    else if (/^-[A-Za-z]+$/.test(a)) {
      for (const ch of a.slice(1)) {
        if (ch === 'n') return true;
        if ('mFCc'.includes(ch)) {
          if (a.endsWith(ch)) i++;
          break;
        }
      }
    }
  }
  return false;
}

const deny = (reason) => ({ decision: 'deny', reason });
const ask = (reason) => ({ decision: 'ask', reason });

function checkCommand(tokens, depth = 0) {
  const { assigns, argv, redirects } = normalize(tokens);
  if (!argv.length) return null;
  const head = base(argv[0]);
  const args = argv.slice(1);
  const text = [...argv, ...redirects].join(' ');

  // Nested shells and eval: check the inner command line too.
  if (depth < 3 && SHELLS.has(head)) {
    const c = args.findIndex((a) => /^-\w*c\w*$/.test(a));
    if (c !== -1 && args[c + 1]) return checkLine(args[c + 1], depth + 1);
  }
  if (depth < 3 && head === 'eval') return checkLine(args.join(' '), depth + 1);

  // 1. SECRETS
  const reads = readText(head, argv, redirects);
  if (SECRET_FILES.test(reads)) {
    return deny('SECRETS: this command reads a .env file. Never read or paste .env contents; use .env.example for the variable names.');
  }
  if (SECRET_STORES.test(reads) && !SSH_TOOLS.has(head)) {
    return deny('SECRETS: this command reads a credential store (~/.ssh, ~/.aws, a private key, .netrc, …). Never read or paste credentials.');
  }
  if ((head === 'gh' && args[0] === 'auth' && args[1] === 'token') || (head === 'aws' && args[0] === 'configure' && ['get', 'export-credentials'].includes(args[1]))) {
    return deny('SECRETS: this command prints a credential. Never read or paste credentials.');
  }
  if ((head === 'env' && !args.length) || (head === 'printenv' && (!args.length || SECRET_VAR.test(`$${args.join(' ')}`))) || (['echo', 'printf'].includes(head) && SECRET_VAR.test(text))) {
    return deny('SECRETS: this command prints environment secrets. Name the variable you need instead of dumping its value.');
  }

  // 3. Tampering with the guards (checked before writes so cp/rm get the right reason)
  const writesGuard =
    redirects.some((r) => GUARD_PATHS.test(r)) ||
    (GUARD_PATHS.test(text) &&
      (WRITERS.has(head) ||
        (head === 'sed' && args.some((a) => /^-\w*i/.test(a) || a.startsWith('--in-place'))) ||
        (INTERPRETERS.has(head) && args.some((a) => /^-\w*[ceip]\w*$/.test(a))) ||
        (head === 'git' && ['checkout', 'restore', 'rm', 'mv', 'apply'].includes(gitSub(argv).sub))));
  const knobs =
    (GUARD_KNOBS.test(text) && head !== 'grep' && head !== 'rg' && head !== 'cat') ||
    (head === 'git' && gitSub(argv).globals.some((g) => /^core\.hooksPath=/.test(g)));
  if (writesGuard || knobs) {
    return ask('Harness guard: this command changes .claude/settings, a hook, or how hooks run. A human must approve changes to the guards.');
  }

  // 2. Destructive commands in any spelling
  if (head === 'rm' && hasFlag(args, 'rR', ['--recursive']) && hasFlag(args, 'f', ['--force'])) {
    return deny('Destructive: recursive force delete (rm -rf in any spelling) is denied. List what you would delete and let the user run it.');
  }
  if (head === 'find' && (args.includes('-delete') || (args.includes('-exec') && args.some((a) => base(a) === 'rm')))) {
    return ask('Destructive: find with -delete or -exec rm. Confirm what it matches first.');
  }
  if (head === 'git') {
    const { sub, args: gargs } = gitSub(argv);
    if (sub === 'push' && (hasFlag(gargs, 'f', ['--force', '--force-with-lease', '--force-if-includes', '--mirror']) || gargs.some((a) => a.startsWith('--force')) || gargs.some((a) => /^\+/.test(a)))) {
      return deny('Destructive: force push is denied. Push normally, or ask the user to force-push.');
    }
    if ((sub === 'commit' && commitSkipsHooks(gargs)) || (sub === 'push' && gargs.includes('--no-verify')) || assigns.some((a) => /^HUSKY=0$/.test(a))) {
      return deny('VERIFY: skipping git hooks (--no-verify, -n, HUSKY=0) is denied. Fix what the hook reports.');
    }
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(head) && args.filter((a) => !a.startsWith('-')).includes('publish')) {
    return deny('Release: publishing a package is denied. The user publishes.');
  }
  if (head === 'gh' && args.includes('release') && args.includes('create')) {
    return deny('Release: creating a release is denied. The user publishes.');
  }
  return null;
}

function checkLine(line, depth = 0) {
  let verdict = null;
  for (const tokens of parse(line)) {
    const v = checkCommand(tokens, depth);
    if (v?.decision === 'deny') return v;
    verdict ??= v;
  }
  return verdict;
}

function decide(input) {
  const tool = input?.tool_name;
  const ti = input?.tool_input || {};
  if (tool === 'Bash' && typeof ti.command === 'string') return checkLine(ti.command);
  const path = String(ti.file_path || ti.notebook_path || '').replace(/\\/g, '/');
  if (path && GUARD_PATHS.test(path)) {
    return ask('Harness guard: this edit changes .claude/settings or a hook. A human must approve changes to the guards.');
  }
  return null;
}

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  input = null;
}
let verdict;
try {
  verdict = input ? decide(input) : deny('Guard could not read the tool call, so it was not allowed.');
} catch {
  verdict = deny('Guard failed while checking this call, so it was not allowed.');
}
if (verdict) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: verdict.decision,
        permissionDecisionReason: verdict.reason,
      },
    }),
  );
}
