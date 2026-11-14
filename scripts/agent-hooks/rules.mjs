/**
 * The agent rules a hook can enforce before a Bash command runs (#6455).
 *
 * A pure function: command text (and the checked-out branch, for a bare
 * `git push`) in, the first rule it breaks or null out. The wiring lives in
 * guard-bash.mjs and .claude/settings.json; this file reads nothing.
 *
 * The rules, from the mandate (CLAUDE.md, sections 8 and 13) and Fronk's
 * decisions on #6306 (14 Nov 2026: stacks "c"; #6455 "refuse"):
 *   - no-hook-bypass: no `--no-verify` (or `git commit -n`), no turning the
 *     repository hooks off. A person may still use it; an agent may not.
 *   - no-plain-force-push: a force push only as `--force-with-lease`.
 *   - no-force-push-protected: no force push or delete of main, preview or
 *     production, and no lease push when the target branch is not known.
 *   - no-secret-print: no printing of an env file or of the whole environment.
 *
 * It is a guard against mistakes, not a sandbox: a command built at run time
 * (eval, a variable holding the flag, a script file) is not seen.
 */

export const RULES = Object.freeze({
  'no-hook-bypass':
    'agents may not skip or switch off the git hooks (--no-verify, commit -n, core.hooksPath); fix the failing check instead',
  'no-plain-force-push':
    'a force push must be --force-with-lease, to your own stack branch only',
  'no-force-push-protected':
    'no force push or delete of main, preview or production, and a lease push must name its branch',
  'no-secret-print':
    'do not print an env file or the whole environment; check a variable by name, or read .env.example',
});

const PROTECTED_BRANCHES = Object.freeze(['main', 'preview', 'production']);

const SEPARATORS = new Set(['&&', '||', ';', '|', '&', '\n', '|&']);

/**
 * Split shell text into simple commands of words. Quotes are honoured, so a
 * flag inside a quoted message is a word of that message, not a flag. `$(...)`
 * and backticks are scanned as commands of their own.
 */
function splitCommands(text) {
  const commands = [];
  let words = [];
  let word = '';
  let hasWord = false;
  const pushWord = () => {
    if (hasWord) words.push(word);
    word = '';
    hasWord = false;
  };
  const pushCommand = () => {
    pushWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      word += end < 0 ? src.slice(i + 1) : src.slice(i + 1, end);
      hasWord = true;
      i = end < 0 ? src.length : end;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\' && j + 1 < src.length) {
          word += src[j + 1];
          j += 2;
          continue;
        }
        if (src[j] === '$' && src[j + 1] === '(') {
          const close = matchParen(src, j + 1);
          commands.push(...splitCommands(src.slice(j + 2, close)));
          word += src.slice(j, close + 1);
          j = close + 1;
          continue;
        }
        word += src[j];
        j += 1;
      }
      hasWord = true;
      i = j;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      word += src[i + 1];
      hasWord = true;
      i += 1;
      continue;
    }
    if (ch === '$' && src[i + 1] === '(') {
      const close = matchParen(src, i + 1);
      commands.push(...splitCommands(src.slice(i + 2, close)));
      i = close;
      hasWord = true;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      commands.push(...splitCommands(end < 0 ? src.slice(i + 1) : src.slice(i + 1, end)));
      i = end < 0 ? src.length : end;
      hasWord = true;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      pushCommand();
      continue;
    }
    const two = src.slice(i, i + 2);
    if (SEPARATORS.has(two)) {
      pushCommand();
      i += 1;
      continue;
    }
    if (SEPARATORS.has(ch)) {
      pushCommand();
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      pushWord();
      continue;
    }
    if (ch === '#' && !hasWord) {
      const nl = src.indexOf('\n', i);
      pushCommand();
      i = nl < 0 ? src.length : nl - 1;
      continue;
    }
    word += ch;
    hasWord = true;
  }
  pushCommand();
  return commands;
}

function matchParen(src, open) {
  let depth = 0;
  for (let k = open; k < src.length; k += 1) {
    if (src[k] === '(') depth += 1;
    else if (src[k] === ')') {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return src.length;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(['command', 'time', 'nohup', 'exec', 'builtin', 'sudo', 'xargs']);

/** Drop leading assignments and wrappers (`env A=1`, `rtk`, `rtk proxy`, `time`). */
function unwrap(words) {
  let w = [...words];
  for (;;) {
    while (w.length && ASSIGNMENT.test(w[0])) w = w.slice(1);
    if (!w.length) return w;
    if (w[0] === 'env' && w.length > 1 && (ASSIGNMENT.test(w[1]) || w[1].startsWith('-'))) {
      w = w.slice(1);
      while (w.length && (ASSIGNMENT.test(w[0]) || w[0].startsWith('-'))) w = w.slice(1);
      continue;
    }
    if (w[0] === 'rtk') {
      w = w.slice(w[1] === 'proxy' ? 2 : 1);
      continue;
    }
    if (WRAPPERS.has(w[0])) {
      w = w.slice(1);
      continue;
    }
    return w;
  }
}

/** Git global options that take a value as the next word. */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

function parseGit(words) {
  const config = [];
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (w === '-c' || w === '--config-env') {
      config.push(words[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (w.startsWith('-c') && w.length > 2) {
      config.push(w.slice(2));
      i += 1;
      continue;
    }
    if (GIT_VALUE_OPTS.has(w)) {
      i += 2;
      continue;
    }
    i += 1;
  }
  return { config, sub: words[i], args: words.slice(i + 1) };
}

/** Short options of `git commit` that take a value (in the same word or the next). */
const COMMIT_VALUE_SHORTS = new Set(['m', 'F', 'C', 'c', 't']);
/** Long options of `git commit` that take the next word as their value. */
const COMMIT_VALUE_LONGS = new Set([
  '--message', '--file', '--author', '--date', '--template', '--reuse-message',
  '--reedit-message', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
]);

function commitSkipsHooks(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return false;
    if (a === '--no-verify') return true;
    if (COMMIT_VALUE_LONGS.has(a)) {
      i += 1;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(a)) {
      const flags = a.slice(1);
      for (let k = 0; k < flags.length; k += 1) {
        if (flags[k] === 'n') return true;
        if (COMMIT_VALUE_SHORTS.has(flags[k])) {
          // `-m msg`: the value is the next word; `-mmsg`: the rest of this one.
          if (k === flags.length - 1) i += 1;
          break;
        }
      }
    }
  }
  return false;
}

/** The destination branch names a push refspec writes, or deletes. */
function refspecTargets(spec) {
  const s = spec.startsWith('+') ? spec.slice(1) : spec;
  const dst = s.includes(':') ? s.slice(s.indexOf(':') + 1) : s;
  return dst.replace(/^refs\/heads\//, '');
}

const PUSH_VALUE_OPTS = new Set(['--repo', '--receive-pack', '--exec', '-o', '--push-option', '--signed']);

function checkPush(args, branch) {
  let force = false;
  let lease = false;
  let del = false;
  const leaseRefs = [];
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--no-verify') return 'no-hook-bypass';
    if (a === '--force' || a === '--mirror' || (/^-[A-Za-z]+$/.test(a) && a.includes('f'))) force = true;
    else if (a === '--force-with-lease' || a === '--force-if-includes') lease = true;
    else if (a.startsWith('--force-with-lease=')) {
      lease = true;
      leaseRefs.push(a.slice('--force-with-lease='.length).split(':')[0]);
    } else if (a === '--delete' || a === '-d') del = true;
    else if (PUSH_VALUE_OPTS.has(a)) i += 1;
    else if (!a.startsWith('-')) positional.push(a);
  }
  const refspecs = positional.slice(1);
  if (force || refspecs.some((r) => r.startsWith('+'))) return 'no-plain-force-push';

  const targets = refspecs.map((r) => (del ? r.replace(/^refs\/heads\//, '') : refspecTargets(r)));
  const deletes = del ? targets : refspecs.filter((r) => r.startsWith(':')).map((r) => refspecTargets(r));
  if (deletes.some((t) => PROTECTED_BRANCHES.includes(t))) return 'no-force-push-protected';

  if (lease) {
    // A bare lease push, or HEAD, writes the checked-out branch.
    const named = refspecs.length === 0 ? [branch] : [...targets];
    named.push(...leaseRefs.map((r) => r.replace(/^refs\/heads\//, '')));
    const resolved = named.map((t) => (t === 'HEAD' ? branch : t));
    if (resolved.some((t) => !t || PROTECTED_BRANCHES.includes(t))) return 'no-force-push-protected';
  }
  return null;
}

function isEnvFile(arg) {
  const base = arg.split('/').pop();
  if (!/^\.env($|\.)/.test(base)) return false;
  return !/\.example$/.test(base);
}

const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'strings', 'xxd', 'od', 'grep', 'rg', 'awk', 'sed', 'cut', 'sort', 'base64']);

function checkWords(raw, branch) {
  const words = unwrap(raw);
  if (words.length === 0) return null;
  const [cmd, ...rest] = words;

  if (['bash', 'sh', 'zsh', 'dash'].includes(cmd)) {
    const at = rest.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
    if (at >= 0 && rest[at + 1] !== undefined) return checkCommand(rest[at + 1], { branch })?.rule ?? null;
    return null;
  }

  if (cmd === 'git') {
    const { config, sub, args } = parseGit(words);
    if (config.some((c) => /^core\.hookspath\b/i.test(c))) return 'no-hook-bypass';
    if (sub === 'config') {
      const keyAt = args.findIndex((a) => /^core\.hookspath$/i.test(a));
      if (keyAt >= 0) {
        const reads = args.some((a) => ['--get', '--get-all', '--list', '-l', '--show-origin'].includes(a));
        if (!reads) return 'no-hook-bypass';
      }
      return null;
    }
    if (sub === 'commit' && commitSkipsHooks(args)) return 'no-hook-bypass';
    if (sub === 'push') return checkPush(args, branch);
    if (args.includes('--no-verify') && ['merge', 'rebase', 'am', 'cherry-pick', 'revert'].includes(sub)) {
      return 'no-hook-bypass';
    }
    return null;
  }

  if ((cmd === 'printenv' || cmd === 'env') && rest.length === 0) return 'no-secret-print';
  if (cmd === 'set' && rest.length === 0) return 'no-secret-print';
  if ((cmd === 'export' || cmd === 'declare' || cmd === 'typeset') && rest.every((a) => /^-[a-zA-Z]*$/.test(a)) && (rest.length === 0 || rest.some((a) => /[px]/.test(a)))) {
    return 'no-secret-print';
  }
  if (READERS.has(cmd) && rest.some((a) => !a.startsWith('-') && isEnvFile(a))) return 'no-secret-print';
  return null;
}

/**
 * The first rule the command text breaks, as { rule, reason }, or null.
 * `branch` is the checked-out branch where it runs (null when unknown).
 */
export function checkCommand(text, { branch = null } = {}) {
  for (const words of splitCommands(text)) {
    const rule = checkWords(words, branch);
    if (rule) return { rule, reason: RULES[rule] };
  }
  return null;
}
