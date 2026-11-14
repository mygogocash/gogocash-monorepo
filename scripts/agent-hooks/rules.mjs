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
 * and backticks are scanned as commands of their own. A heredoc body is data
 * and is skipped. The target of an output redirect (`>`, `>>`, `2>`, `&>`) is
 * dropped: writing to a file prints nothing. A backslash before a newline joins
 * the lines, as in the shell.
 */
function splitCommands(text) {
  const commands = [];
  let words = [];
  let word = '';
  let hasWord = false;
  let dropNext = false;
  const heredocs = [];
  const pushWord = () => {
    if (hasWord) {
      if (dropNext) dropNext = false;
      else words.push(word);
    }
    word = '';
    hasWord = false;
  };
  const pushCommand = () => {
    pushWord();
    dropNext = false;
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\' && src[i + 1] === '\n') {
      i += 1;
      continue;
    }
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
          // Inside double quotes the backslash escapes only $ ` " \ and newline.
          const next = src[j + 1];
          if (next === '\n') {
            j += 2;
            continue;
          }
          word += '$`"\\'.includes(next) ? next : `\\${next}`;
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
    if (ch === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      // A heredoc: remember its delimiter; the body is skipped at the newline.
      pushWord();
      let j = i + 2;
      let stripTabs = false;
      if (src[j] === '-') {
        stripTabs = true;
        j += 1;
      }
      while (src[j] === ' ' || src[j] === '\t') j += 1;
      let delim = '';
      while (j < src.length && !/[\s;&|<>()]/.test(src[j])) {
        if (src[j] !== "'" && src[j] !== '"' && src[j] !== '\\') delim += src[j];
        j += 1;
      }
      if (delim) heredocs.push({ delim, stripTabs });
      i = j - 1;
      continue;
    }
    if (ch === '<' && src[i + 1] === '<' && src[i + 2] === '<') {
      // A here-string is data.
      pushWord();
      dropNext = true;
      i += 2;
      continue;
    }
    if (ch === '>' || (ch === '&' && src[i + 1] === '>')) {
      // An output redirect: drop a bare fd number before it and the target after it.
      if (hasWord && /^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      pushWord();
      let j = ch === '&' ? i + 1 : i;
      while (src[j + 1] === '>' || src[j + 1] === '|') j += 1;
      if (src[j + 1] === '&') {
        // `2>&1`: the target is a descriptor.
        j += 1;
        while (/\d/.test(src[j + 1] ?? '')) j += 1;
      } else {
        dropNext = true;
      }
      i = j;
      continue;
    }
    if (ch === '\n' && heredocs.length > 0) {
      pushCommand();
      let k = i + 1;
      while (heredocs.length > 0 && k <= src.length) {
        const { delim, stripTabs } = heredocs[0];
        const nl = src.indexOf('\n', k);
        const line = src.slice(k, nl < 0 ? src.length : nl);
        k = nl < 0 ? src.length + 1 : nl + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delim) heredocs.shift();
        if (nl < 0) break;
      }
      heredocs.length = 0;
      i = k - 1;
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
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);

function unwrap(words) {
  let w = [...words];
  for (;;) {
    while (w.length && (ASSIGNMENT.test(w[0]) || KEYWORDS.has(w[0]))) w = w.slice(1);
    if (!w.length) return w;
    // A command named by its path is the same command: /usr/bin/git is git.
    if (w[0].includes('/') && !w[0].endsWith('/')) w = [w[0].split('/').pop(), ...w.slice(1)];
    if (w[0] === 'env' && w.length > 1 && !w[1].startsWith('-') && !ASSIGNMENT.test(w[1])) {
      w = w.slice(1);
      continue;
    }
    if (w[0] === 'timeout') {
      w = w.slice(1);
      while (w.length && w[0].startsWith('-')) w = w.slice(['-s', '-k', '--signal', '--kill-after'].includes(w[0]) ? 2 : 1);
      w = w.slice(1); // the duration
      continue;
    }
    if (w[0] === 'nice') {
      w = w.slice(1);
      if (w[0] === '-n') w = w.slice(2);
      else if (w.length && /^-/.test(w[0])) w = w.slice(1);
      continue;
    }
    if (w[0] === 'command' && w[1] === '-p') {
      w = w.slice(2);
      continue;
    }
    if (w[0] === 'env' && w.length > 1 && (ASSIGNMENT.test(w[1]) || w[1].startsWith('-'))) {
      w = w.slice(1);
      while (w.length && (ASSIGNMENT.test(w[0]) || w[0].startsWith('-'))) w = w.slice(1);
      continue;
    }
    if (w[0] === 'rtk') {
      // `rtk read <file>` prints the file, like cat.
      if (w[1] === 'read') return ['cat', ...w.slice(2)];
      w = w.slice(w[1] === 'proxy' ? 2 : 1);
      continue;
    }
    if (w[0] === 'sudo') {
      w = w.slice(1);
      while (w.length && w[0].startsWith('-')) {
        const takesValue = ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'].includes(w[0]);
        w = w.slice(takesValue ? 2 : 1);
      }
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
    if (w.startsWith('--config-env=')) {
      config.push(w.slice('--config-env='.length));
      i += 1;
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
/** Short options of `git commit` whose optional value is attached (`-uno`, `-Skey`). */
const COMMIT_ATTACHED_SHORTS = new Set(['u', 'S']);

/** `word` is `full` or an abbreviation git accepts (at least `min` characters). */
function abbreviates(word, full, min) {
  return word.length >= min && full.startsWith(word);
}
/** Long options of `git commit` that take the next word as their value. */
const COMMIT_VALUE_LONGS = new Set([
  '--message', '--file', '--author', '--date', '--template', '--reuse-message',
  '--reedit-message', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
]);

function commitSkipsHooks(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return false;
    if (abbreviates(a, '--no-verify', 6)) return true;
    if (COMMIT_VALUE_LONGS.has(a)) {
      i += 1;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(a)) {
      const flags = a.slice(1);
      for (let k = 0; k < flags.length; k += 1) {
        if (flags[k] === 'n') return true;
        if (COMMIT_ATTACHED_SHORTS.has(flags[k])) break;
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

const PUSH_VALUE_OPTS = new Set(['--repo', '--receive-pack', '--exec', '-o', '--push-option']);

function checkPush(args, branch) {
  let force = false;
  let lease = false;
  let del = false;
  let every = false;
  const leaseRefs = [];
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (abbreviates(a, '--no-verify', 6)) return 'no-hook-bypass';
    if (a === '--force' || a === '--mirror' || (/^-[A-Za-z]+$/.test(a) && a.includes('f'))) force = true;
    else if (abbreviates(a, '--force-with-lease', 9) || a === '--force-if-includes') lease = true;
    else if (a.startsWith('--force-with-lease=')) {
      lease = true;
      leaseRefs.push(a.slice('--force-with-lease='.length).split(':')[0]);
    } else if (abbreviates(a, '--delete', 4) || a === '-d') del = true;
    else if (a === '--all' || a === '--branches') every = true;
    else if (PUSH_VALUE_OPTS.has(a)) i += 1;
    else if (!a.startsWith('-')) positional.push(a);
  }
  const refspecs = positional.slice(1);
  if (force || refspecs.some((r) => r.startsWith('+'))) return 'no-plain-force-push';

  const targets = refspecs.map((r) => (del ? r.replace(/^refs\/heads\//, '') : refspecTargets(r)));
  const deletes = del ? targets : refspecs.filter((r) => r.startsWith(':')).map((r) => refspecTargets(r));
  if (deletes.some((t) => PROTECTED_BRANCHES.includes(t))) return 'no-force-push-protected';

  if (lease) {
    // Every branch, or a wildcard, can include main.
    if (every || refspecs.some((r) => r.includes('*'))) return 'no-force-push-protected';
    // A bare lease push, HEAD or @, writes the checked-out branch.
    const named = refspecs.length === 0 ? [branch] : [...targets];
    named.push(...leaseRefs.map((r) => r.replace(/^refs\/heads\//, '')));
    const resolved = named.map((t) => (t === 'HEAD' || t === '@' ? branch : t));
    if (resolved.some((t) => !t || PROTECTED_BRANCHES.includes(t))) return 'no-force-push-protected';
  }
  return null;
}

function isEnvFile(arg) {
  const base = arg.split('/').pop();
  // `.env`, `.env.local`, and a glob such as `.env*` that would match them.
  if (!/^\.env($|[.*?[])/.test(base)) return false;
  return !/\.example$/.test(base);
}

const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'strings', 'xxd', 'od', 'grep', 'rg', 'awk', 'sed', 'cut', 'sort', 'base64', 'diff', 'cmp']);
/** Readers whose first plain argument is a pattern or a program, not a file. */
const PATTERN_FIRST = new Set(['grep', 'rg', 'awk', 'sed']);

/** `.githooks`, `./.githooks`, `<anything>/.githooks`, with or without a trailing slash. */
function isRepoHooks(value) {
  return /(^|\/)\.githooks\/?$/.test(value);
}

/**
 * A reader that prints no value of the file: grep or rg that only counts,
 * lists or tests (-q -c -l -L), cut that keeps only the first field of
 * KEY=VALUE lines, an in-place sed.
 */
function printsNoValues(cmd, rest) {
  if (cmd === 'grep' || cmd === 'rg') {
    return rest.some((a) => /^-[A-Za-z]*[qclL][A-Za-z]*$/.test(a) || ['--quiet', '--silent', '--count', '--files-with-matches', '--files-without-match'].includes(a));
  }
  if (cmd === 'cut') return rest.some((a) => /^-d=?$|^-d=$/.test(a) || a === '-d=') && rest.some((a) => a === '-f1' || a === '-f' );
  if (cmd === 'sed') return rest.some((a) => /^-i/.test(a) || a === '--in-place');
  return false;
}

/** Options of grep and rg that take the next word as their value. */
const VALUE_OPTIONS = new Set(['-t', '-T', '-g', '--glob', '--type', '-A', '-B', '-C', '-m', '--max-count', '-d', '--include', '--exclude', '--exclude-dir']);

/** The file arguments of a reader: plain words, less the pattern where there is one. */
function readerFiles(cmd, rest) {
  const plain = [];
  let patternFromOption = false;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '-e' || a === '-f' || a === '--regexp' || a === '--file') {
      patternFromOption = true;
      i += 1; // the pattern itself, or the pattern file
      continue;
    }
    if (a.startsWith('--regexp=') || a.startsWith('--file=')) {
      patternFromOption = true;
      continue;
    }
    if (PATTERN_FIRST.has(cmd) && VALUE_OPTIONS.has(a)) {
      i += 1;
      continue;
    }
    if (!a.startsWith('-')) plain.push(a);
  }
  if (!PATTERN_FIRST.has(cmd) || patternFromOption) return plain;
  return plain.slice(1);
}

/** GIT_CONFIG_PARAMETERS or GIT_CONFIG_KEY_n that sets core.hooksPath. */
function setsHooksPathByEnv(words) {
  return words.some((w) => /^GIT_CONFIG_(PARAMETERS|KEY_\d+)=/.test(w) && /core\.hookspath/i.test(w));
}

function checkWords(raw, branch) {
  if (setsHooksPathByEnv(raw)) return 'no-hook-bypass';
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
    for (const c of config) {
      const m = /^core\.hookspath(=(.*))?$/i.exec(c);
      if (m && !isRepoHooks(m[2] ?? '')) return 'no-hook-bypass';
    }
    if (sub === 'config') {
      if (args.includes('--remove-section') && args.some((a) => /^core$/i.test(a))) return 'no-hook-bypass';
      const keyAt = args.findIndex((a) => /^core\.hookspath$/i.test(a));
      if (keyAt >= 0) {
        // Removing it, or pointing it anywhere but the repository's own hooks,
        // switches the hooks off. Reading it, or setting it to .githooks (the fix
        // scripts/setup-git-hooks.mjs prints), is fine.
        if (args.some((a) => /^--(unset|unset-all|replace-all|add|remove-section)$/.test(a) || a === 'unset')) return 'no-hook-bypass';
        const value = args.slice(keyAt + 1).find((a) => !a.startsWith('-'));
        if (value !== undefined && !isRepoHooks(value)) return 'no-hook-bypass';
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

  if ((cmd === 'printenv' || cmd === 'env') && rest.every((a) => a.startsWith('-'))) return 'no-secret-print';
  if (cmd === 'set' && rest.length === 0) return 'no-secret-print';
  if ((cmd === 'export' || cmd === 'declare' || cmd === 'typeset') && rest.every((a) => /^-[a-zA-Z]*$/.test(a)) && (rest.length === 0 || rest.some((a) => /[px]/.test(a)))) {
    return 'no-secret-print';
  }
  if (READERS.has(cmd) && !printsNoValues(cmd, rest) && readerFiles(cmd, rest).some(isEnvFile)) return 'no-secret-print';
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
