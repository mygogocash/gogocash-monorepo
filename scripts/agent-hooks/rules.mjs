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
function splitCommands(text, depth = 0) {
  const commands = [];
  // Commands from a $(...) whose output goes into a variable are marked
  // captured; every command records its depth and whether it pipes onward.
  // Each records the command its output goes into (parent), to follow it.
  const nested = (inner, captured, parent = words) => {
    for (const c of inner) {
      if (captured) c.captured = true;
      c.parent ??= parent;
    }
    commands.push(...inner);
  };
  let words = [];
  let word = '';
  let hasWord = false;
  let dropNext = false;
  let dupNext = false;
  let inputNext = false;
  let namedFd = false;
  let keepDash = false;
  let braces = false;
  let wordBraces = 0;
  let groupDepth = 0;
  const heredocs = [];
  const pushWord = () => {
    if (hasWord) {
      if (inputNext) {
        // The source of `<file`: not an argument, but a reader prints it.
        inputNext = false;
        (words.inputs ??= []).push(word);
      } else if (dropNext) {
        dropNext = false;
        // Output sent to a terminal or a standard stream is still printed.
        if (!namedFd && (/\/dev\/(stderr|stdout|tty)|\/(dev|proc\/self)\/fd\/0*[12]/.test(word) || (dupNext && /^0*2$/.test(word)))) words.copiesOut = true;
        // bash reads `>! -x` as a file named ! and a flag: keep a dash word.
        if (keepDash && word.startsWith('-')) words.push(word);
        dupNext = false;
        namedFd = false;
        keepDash = false;
      }
      else if (braces) words.push(...expandBraces(word));
      else words.push(word);
    }
    word = '';
    hasWord = false;
    braces = false;
    wordBraces = 0;
  };
  const pushCommand = (pipeNext = false) => {
    pushWord();
    dropNext = false;
    dupNext = false;
    inputNext = false;
    namedFd = false;
    keepDash = false;
    // `< file` alone (zsh runs a pager) or `$(<file)` (bash reads it): a cat.
    if (words.length === 0 && words.inputs?.length) words.push('cat');
    if (words.length > 0) {
      words.depth = depth;
      words.pipeNext = pipeNext;
      commands.push(words);
    }
    words = [];
  };
  const isAssignmentPrefix = () => /^[A-Za-z_][A-Za-z0-9_]*=$/.test(word) && words.length === 0;
  // An unquoted heredoc body expands $(...) and backticks: they run.
  const scanBody = (body, owner, captured = false) => {
    for (let k = 0; k < body.length; k += 1) {
      if (body[k] === '\\') k += 1;
      else if (body[k] === '$' && body[k + 1] === '(') {
        const close = matchParen(body, k + 1);
        nested(splitCommands(body.slice(k + 2, close), depth + 1), captured, owner);
        k = close;
      } else if (body[k] === '`') {
        const end = body.indexOf('`', k + 1);
        nested(splitCommands(end < 0 ? body.slice(k + 1) : body.slice(k + 1, end), depth + 1), captured, owner);
        k = end < 0 ? body.length : end;
      }
    }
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
          nested(splitCommands(src.slice(j + 2, close), depth + 1), isAssignmentPrefix());
          word += src.slice(j, close + 1);
          j = close + 1;
          continue;
        }
        if (src[j] === '`') {
          // A backtick runs its command inside double quotes too.
          let end = j + 1;
          while (end < src.length && src[end] !== '`') end += src[end] === '\\' ? 2 : 1;
          nested(splitCommands(src.slice(j + 1, end), depth + 1), isAssignmentPrefix());
          word += src.slice(j, end + 1);
          j = end + 1;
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
    if (ch === '$' && src[i + 1] === '{') {
      // `${VAR}`, `${R:-origin}`: one word, not a group.
      let d = 0;
      let k = i + 1;
      for (; k < src.length; k += 1) {
        // A brace inside quotes (`${X:-"a}b"}`) does not count.
        if (src[k] === '\\') k += 1;
        else if (src[k] === "'" || src[k] === '"') {
          const q = src[k];
          for (k += 1; k < src.length && src[k] !== q; k += 1) if (q === '"' && src[k] === '\\') k += 1;
        } else if (src[k] === '{') d += 1;
        else if (src[k] === '}' && --d === 0) break;
      }
      // `${X:-$(cmd)}`: the command in a default value runs.
      scanBody(src.slice(i + 2, k), words, isAssignmentPrefix());
      word += src.slice(i, k + 1);
      hasWord = true;
      i = k;
      continue;
    }
    if (ch === '$' && src[i + 1] === '(') {
      const close = matchParen(src, i + 1);
      nested(splitCommands(src.slice(i + 2, close), depth + 1), isAssignmentPrefix());
      i = close;
      hasWord = true;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      nested(splitCommands(end < 0 ? src.slice(i + 1) : src.slice(i + 1, end), depth + 1), isAssignmentPrefix());
      i = end < 0 ? src.length : end;
      hasWord = true;
      continue;
    }
    if ((ch === '<' || ch === '>' || (ch === '=' && !hasWord)) && src[i + 1] === '(') {
      // `<(cmd)`, `>(cmd)`, zsh `=(cmd)`: a path in this word; cmd runs on its own.
      const close = matchParen(src, i + 1);
      nested(splitCommands(src.slice(i + 2, close), depth + 1), false);
      word += src.slice(i, close + 1);
      hasWord = true;
      i = close;
      continue;
    }
    if (ch === '{' && !hasWord) {
      // `{fd}>file`, `{fd}<&0`: a named descriptor, not a group.
      const m = /^\{[A-Za-z_][A-Za-z0-9_]*\}(?=[<>])/.exec(src.slice(i));
      if (m) {
        namedFd = true;
        i += m[0].length - 1;
        continue;
      }
    }
    if (ch === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      // A heredoc: remember its delimiter; the body is skipped at the newline.
      if (hasWord && /^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      pushWord();
      namedFd = false;
      let j = i + 2;
      let stripTabs = false;
      if (src[j] === '-') {
        stripTabs = true;
        j += 1;
      }
      while (src[j] === ' ' || src[j] === '\t') j += 1;
      let delim = '';
      let quoted = false;
      while (j < src.length && !/[\s;&|<>()]/.test(src[j])) {
        if (src[j] !== "'" && src[j] !== '"' && src[j] !== '\\') delim += src[j];
        else quoted = true;
        j += 1;
      }
      if (delim) heredocs.push({ delim, stripTabs, quoted, owner: words });
      i = j - 1;
      continue;
    }
    if (ch === '<' && src[i + 1] === '<' && src[i + 2] === '<') {
      // A here-string is data.
      if (hasWord && /^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      pushWord();
      dropNext = true;
      i += 2;
      continue;
    }
    if (ch === '<' && src[i + 1] === '&') {
      // `<&3`, `<&-`: an input descriptor; the `&` is not a separator.
      if (hasWord && /^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      pushWord();
      let j = i + 1;
      if (/[\d-]/.test(src[j + 1] ?? '')) {
        while (/[\d-]/.test(src[j + 1] ?? '')) j += 1;
        namedFd = false;
      } else dropNext = true;
      i = j;
      continue;
    }
    if (ch === '<' && src[i + 1] !== '(') {
      // An input redirect (`<file`, `0<file`, `<>file`): drop a bare fd
      // number before it; the source is kept apart from the arguments.
      if (hasWord && /^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      pushWord();
      if (src[i + 1] === '>') i += 1;
      // A named descriptor's file is not standard input.
      if (namedFd) dropNext = true;
      else inputNext = true;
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
      // zsh: `>!`, `>>!`, `&>!`, `&>|` force the write.
      while (src[j + 1] === '>' || src[j + 1] === '|' || src[j + 1] === '!') {
        if (src[j + 1] === '!') keepDash = true;
        j += 1;
      }
      if (src[j + 1] === '&' && /\d/.test(src[j + 2] ?? '')) {
        // `2>&1`: the target is a descriptor.
        j += 1;
        const fd = /^\d+/.exec(src.slice(j + 1))[0];
        if (!namedFd && /^0*2$/.test(fd)) words.copiesOut = true;
        namedFd = false;
        j += fd.length;
      } else {
        // `>& file`: skip the `&` so it is not read as a background separator.
        if (src[j + 1] === '&') {
          j += 1;
          dupNext = true;
          // zsh: `>&|`, `>&!`.
          if (src[j + 1] === '|' || src[j + 1] === '!') {
            if (src[j + 1] === '!') keepDash = true;
            j += 1;
          }
        }
        dropNext = true;
      }
      i = j;
      continue;
    }
    if (ch === '\n' && heredocs.length > 0) {
      pushCommand();
      let k = i + 1;
      let body = '';
      while (heredocs.length > 0 && k <= src.length) {
        const { delim, stripTabs, quoted, owner } = heredocs[0];
        const nl = src.indexOf('\n', k);
        const line = src.slice(k, nl < 0 ? src.length : nl);
        k = nl < 0 ? src.length + 1 : nl + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delim) {
          if (!quoted) scanBody(body, owner);
          body = '';
          heredocs.shift();
        } else body += `${line}\n`;
        if (nl < 0) break;
      }
      if (heredocs.length > 0 && !heredocs[0].quoted) scanBody(body, heredocs[0].owner);
      heredocs.length = 0;
      i = k - 1;
      continue;
    }
    if (ch === '{') {
      // At the start of a command, a group (zsh needs no space after it);
      // in an argument, text or a brace expansion (`a{b,c}`, `{}`).
      if (!hasWord && groupStarts(words)) {
        pushCommand();
        groupDepth += 1;
        continue;
      }
      word += ch;
      hasWord = true;
      braces = true;
      wordBraces += 1;
      continue;
    }
    if (ch === '}') {
      if (wordBraces > 0) {
        word += ch;
        wordBraces -= 1;
        continue;
      }
      // A group's end: a word of its own, or (zsh) the end of the last word.
      if (!hasWord || groupDepth > 0) {
        pushCommand();
        if (groupDepth > 0) groupDepth -= 1;
        continue;
      }
      word += ch;
      hasWord = true;
      continue;
    }
    if (ch === '(' && hasWord && src[i + 1] !== ')' && !/^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(word)) {
      // Inside a word: a zsh glob qualifier or extglob (`*(.)`, `name(N)`,
      // `@(a|b)`), not a subshell. An array (`G=(git -c ...)`) still splits:
      // it often holds a command run later as "${G[@]}".
      const close = matchParen(src, i);
      scanBody(src.slice(i + 1, close), words);
      word += src.slice(i, close + 1);
      i = close;
      continue;
    }
    if (ch === '(' || ch === ')') {
      pushCommand();
      continue;
    }
    const two = src.slice(i, i + 2);
    if (SEPARATORS.has(two)) {
      pushCommand(two === '|&');
      i += 1;
      continue;
    }
    if (SEPARATORS.has(ch)) {
      pushCommand(ch === '|');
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

/**
 * A `{` here opens a group: nothing before it in the command, or only
 * reserved words and assignments (`then {`, `do {`, `! {`), or a function
 * or coprocess header (`function f {`, `coproc {`, zsh `repeat 3 {`, `always {`).
 */
function groupStarts(words) {
  if (words.every((w, k) => KEYWORDS.has(w) || ASSIGNMENT.test(w) || (w === '-p' && words[k - 1] === 'time'))) return true;
  if (words[0] === 'function' || words[0] === 'coproc') return words.length <= 2;
  if (words[0] === 'always') return words.length === 1;
  return words[0] === 'repeat' && words.length === 2;
}

/** Brace expansion of an unquoted word: `a{b,c}d` is `abd acd`; others stay. */
function expandBraces(word) {
  const m = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(word);
  if (!m) return [word];
  const out = [];
  for (const alt of m[2].split(',')) out.push(...expandBraces(m[1] + alt + m[3]));
  return out.filter((w) => w !== '');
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
const WRAPPERS = new Set(['command', 'time', 'nohup', 'exec', 'builtin', 'sudo', 'xargs', 'coproc']);

/**
 * Drop leading assignments and wrappers (`env A=1`, `rtk`, `rtk proxy`, `time`,
 * `caffeinate -i`, `stdbuf -oL`, `flock <file>`, `unbuffer`, `gtimeout <dur>`,
 * `script -q /dev/null`).
 */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);

/** util-linux script's long options that take the next word as their value. */
const SCRIPT_LONG_VALUE_OPTS = new Set(['--echo', '--log-in', '--log-out', '--log-io', '--log-timing', '--logging-format', '--output-limit']);

/** Drop leading options; those `takesValue` names take the next word; `--` ends them. */
function dropOptions(w, takesValue) {
  let k = 0;
  while (k < w.length && w[k].startsWith('-')) {
    if (w[k] === '--') return w.slice(k + 1);
    k += takesValue(w[k]) ? 2 : 1;
  }
  return w.slice(k);
}

/**
 * `seen`, when given, collects the wrappers that change what the command's
 * output holds: `script` runs it on a terminal that echoes its input back.
 */
function unwrap(words, seen) {
  let w = [...words];
  for (;;) {
    while (w.length && (ASSIGNMENT.test(w[0]) || KEYWORDS.has(w[0]))) {
      w = w.slice(w[0] === 'time' && w[1] === '-p' ? 2 : 1);
    }
    if (!w.length) return w;
    // A command named by its path is the same command: /usr/bin/git is git.
    if (w[0].includes('/') && !w[0].endsWith('/')) {
      w = [w[0].split('/').pop(), ...w.slice(1)];
      continue;
    }
    if (w[0] === 'env' && w.length > 1 && !w[1].startsWith('-') && !ASSIGNMENT.test(w[1])) {
      w = w.slice(1);
      continue;
    }
    if (w[0] === 'timeout' || w[0] === 'gtimeout') {
      // -k and -s take a value, also after value-less flags (`-vk 5`); in
      // `-sbus` the signal is attached.
      w = dropOptions(w.slice(1), (o) => /^-[vfp]*[ks]$/.test(o) || ['--signal', '--kill-after'].includes(o));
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
      while (w.length && (ASSIGNMENT.test(w[0]) || w[0].startsWith('-'))) {
        if (w[0] === '-S' || w[0] === '--split-string') {
          w = [...String(w[1] ?? '').split(/\s+/).filter(Boolean), ...w.slice(2)];
          break;
        }
        const takesValue = ['-u', '--unset', '-C', '--chdir', '-P'].includes(w[0]);
        w = w.slice(takesValue ? 2 : 1);
      }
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
    if (w[0] === 'xargs') {
      w = w.slice(1);
      while (w.length && w[0].startsWith('-')) {
        w = w.slice(['-n', '-I', '-L', '-P', '-d', '-s', '-E', '-a'].includes(w[0]) ? 2 : 1);
      }
      continue;
    }
    if (w[0] === 'caffeinate') {
      // macOS: -t and -w take a value, also at the end of a flag group (`-it 60`).
      w = dropOptions(w.slice(1), (o) => /^-[A-Za-z]*[tw]$/.test(o));
      continue;
    }
    if (w[0] === 'stdbuf' || w[0] === 'gstdbuf') {
      // `-oL` and `--output=L` carry their mode; `-o L` and `--output L` take the next word.
      w = dropOptions(w.slice(1), (o) => ['-i', '-o', '-e', '--input', '--output', '--error'].includes(o));
      continue;
    }
    if (w[0] === 'unbuffer') {
      // -p turns the terminal's echo off: its input is not copied out.
      w = w.slice(w[1] === '-p' ? 2 : 1);
      continue;
    }
    if (w[0] === 'flock') {
      // util-linux: options (-w and -E take a value, also at the end of a flag
      // group), the lock file (or descriptor), then the command, or
      // `-c 'command'` run by a shell.
      w = dropOptions(w.slice(1), (o) => /^-[A-Za-z]*[wE]$/.test(o) || ['--timeout', '--wait', '--conflict-exit-code'].includes(o)).slice(1);
      if (w[0] === '-c' || w[0] === '--command') return ['sh', '-c', ...w.slice(1, 2)];
      continue;
    }
    if (w[0] === 'script') {
      // macOS: `script -q /dev/null cmd...` runs cmd after the typescript file;
      // util-linux: `script [options] [file] [-- cmd...]`, options also after
      // the file, and `-c 'cmd'` runs it through a shell.
      seen?.add('script');
      w = w.slice(1);
      let file = false;
      while (w.length) {
        const o = w[0];
        if (o === '--') {
          w = w.slice(file ? 1 : 2);
          break;
        }
        if (!o.startsWith('-')) {
          if (file) break; // the command
          file = true;
          w = w.slice(1);
          continue;
        }
        if (o === '--command') return ['sh', '-c', ...w.slice(1, 2)];
        if (o.startsWith('--command=')) return ['sh', '-c', o.slice('--command='.length)];
        if (o.startsWith('--')) {
          w = w.slice(SCRIPT_LONG_VALUE_OPTS.has(o) ? 2 : 1);
          continue;
        }
        // A flag group: flags up to the first that takes a value, which is the
        // rest of the word (`-c'cmd'`, `-t0`) or the next word (`-qt 0`).
        const at = o.slice(1).search(/[ctTEIOBmo]/);
        if (at < 0) {
          w = w.slice(1);
          continue;
        }
        const attached = o.slice(at + 2);
        if (o[at + 1] === 'c') return ['sh', '-c', ...(attached ? [attached] : w.slice(1, 2))];
        // macOS -t takes the next word, a number; util-linux -t takes a file
        // only attached, so an option after it is not its value.
        const ownWord = attached || (o[at + 1] === 't' && (w[1] ?? '').startsWith('-'));
        w = w.slice(ownWord ? 1 : 2);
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
  // A zsh glob qualifier (`.env(N)`) names the same file.
  const base = arg.split('/').pop().replace(/\([^()]*\)$/, '');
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
    // rg -L follows links; only grep's -L lists files.
    const letters = cmd === 'grep' ? /^-[A-Za-z]*[qclL][A-Za-z]*$/ : /^-[A-Za-z]*[qcl][A-Za-z]*$/;
    if (rest.some((a) => letters.test(a) || ['--quiet', '--silent', '--count', '--files-with-matches', '--files-without-match'].includes(a))) {
      return true;
    }
    // -o with a pattern that ends at the `=`: it prints the keys only.
    const onlyMatch = rest.some((a) => /^-[A-Za-z]*o[A-Za-z]*$/.test(a) || a === '--only-matching');
    const pattern = rest.find((a) => !a.startsWith('-'));
    return onlyMatch && pattern !== undefined && /=\)?\$?$/.test(pattern);
  }
  if (cmd === 'cut') return keepsOnlyKeys(rest);
  if (cmd === 'sed') {
    // In place prints nothing, unless a script writes to /dev/stdout or the like.
    const inPlace = rest.some((a) => /^-i/.test(a) || a.startsWith('--in-place'));
    return (inPlace && !rest.some((a) => a.includes('/dev/'))) || cutsValues(rest);
  }
  return false;
}

/**
 * sed with exactly one script that replaces `=` and everything after it
 * (pattern `=.` then `*`, optionally `$`) by text with no `&` or backslash,
 * and no other -e, -f or -n: it drops every value.
 */
function cutsValues(rest) {
  const SAFE_FLAGS = new Set(['-E', '-r', '-s', '-u', '-z', '--posix', '--regexp-extended', '--separate', '--unbuffered', '--null-data']);
  const scripts = [];
  const plain = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '-e' || a === '--expression') scripts.push(rest[(i += 1)]);
    else if (a.startsWith('--expression=')) scripts.push(a.slice('--expression='.length));
    else if (a.startsWith('-')) {
      if (!SAFE_FLAGS.has(a)) return false;
    } else plain.push(a);
  }
  if (scripts.length === 0 && plain.length > 0) scripts.push(plain[0]);
  // One s command: = and the rest of the line become text with no &, no
  // backslash and no second command (the delimiter cannot appear inside).
  if (scripts.length !== 1 || typeof scripts[0] !== 'string') return false;
  const m = /^s(.)=\.\*(\$?)\1(.*)\1([gI]*)$/.exec(scripts[0]);
  if (!m) return false;
  const [, delim, , replacement] = m;
  return !replacement.includes(delim) && !/[&\\\n]/.test(replacement);
}

/** `cut -d= -f1` (in any spelling of those two options) and nothing that widens it. */
function keepsOnlyKeys(rest) {
  let delim = null;
  let fields = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--complement') return false;
    if (a === '-d') delim = rest[(i += 1)];
    else if (a.startsWith('-d')) delim = a.slice(2);
    else if (a === '-f') fields = rest[(i += 1)];
    else if (a.startsWith('-f')) fields = a.slice(2);
  }
  return delim === '=' && fields === '1';
}

/**
 * A later stage of a pipeline that lets no value of its input through: a
 * count, a quiet test or a file list (grep or rg with -c, -q, -l), wc, the
 * keys only (`cut -d= -f1`, `awk -F= '{print $1}'`, `sed 's/=.*...'`), or
 * `grep -o` with a pattern that ends at the `=`.
 */
function dropsValues(words) {
  const seen = new Set();
  const [cmd, ...rest] = unwrap(words, seen);
  // Under `script` the terminal echoes the stage's input to its output.
  if (seen.has('script')) return false;
  if (cmd === 'wc') return true;
  if (cmd === 'grep' || cmd === 'rg') return printsNoValues(cmd, rest);
  if (cmd === 'cut') return keepsOnlyKeys(rest);
  if (cmd === 'sed') return cutsValues(rest);
  if (cmd === 'awk') {
    const sepEq = rest.some((a, i) => a === '-F=' || (a === '-F' && rest[i + 1] === '='));
    return sepEq && rest.some((a) => /^\{\s*print \$1\s*\}$/.test(a.trim()));
  }
  return false;
}

/** A stage that copies its input somewhere visible: tee, or a write to stderr, stdout or a tty. */
function leaksCopy(words) {
  const [cmd] = unwrap(words);
  if (cmd === 'tee') return true;
  return Boolean(words.copiesOut) || words.some((w) => /\/dev\/(stderr|stdout|tty)|\/(dev|proc\/self)\/fd\/0*[12]/.test(w));
}

/** A command this one's output goes into (an enclosing command) copies it out. */
function parentLeaks(commands, c) {
  for (let p = c.parent; p; p = p.parent) {
    const k = commands.indexOf(p);
    if (leaksCopy(p) || (k >= 0 && pipelineCopiesOut(commands, k))) return true;
  }
  return false;
}

/** A later stage of command i's pipeline, before any value-dropping stage, copies its input out. */
function pipelineCopiesOut(commands, i) {
  let at = i;
  while (commands[at] && commands[at].pipeNext) {
    let next = at + 1;
    while (commands[next] && commands[next].depth > commands[at].depth) next += 1;
    if (!commands[next] || commands[next].depth !== commands[at].depth) return false;
    if (dropsValues(commands[next])) return false;
    if (leaksCopy(commands[next])) return true;
    at = next;
  }
  return false;
}

/** Command i's output reaches, later in its pipeline, a stage that drops values. */
function pipesIntoValueDrop(commands, i) {
  let at = i;
  while (commands[at] && commands[at].pipeNext) {
    let next = at + 1;
    while (commands[next] && commands[next].depth > commands[at].depth) next += 1;
    if (!commands[next] || commands[next].depth !== commands[at].depth) return false;
    // A tee before the value-dropping stage has already copied the values out.
    if (unwrap(commands[next])[0] === 'tee') return false;
    // A stage that drops the values may send what is left anywhere.
    if (dropsValues(commands[next])) return true;
    if (leaksCopy(commands[next])) return false;
    at = next;
  }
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
  // The pre-push hook's own test switch: it stops before any gate runs.
  if (raw.some((w) => /^PRE_PUSH_PRINT_BASE=./.test(w)) && raw.includes('push')) return 'no-hook-bypass';
  const seen = new Set();
  const words = unwrap(raw, seen);
  // `script` echoes what it reads: an env file as its input is printed.
  if (seen.has('script') && (raw.inputs ?? []).some(isEnvFile)) return 'no-secret-print';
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
  if (READERS.has(cmd) && !printsNoValues(cmd, rest) && [...readerFiles(cmd, rest), ...(raw.inputs ?? [])].some(isEnvFile)) return 'no-secret-print';
  return null;
}

/**
 * The first rule the command text breaks, as { rule, reason }, or null.
 * `branch` is the checked-out branch where it runs (null when unknown).
 */
export function checkCommand(text, { branch = null } = {}) {
  const commands = splitCommands(text);
  for (let i = 0; i < commands.length; i += 1) {
    let rule = checkWords(commands[i], branch);
    // Printing is the danger: output kept in a variable, or cut down to keys
    // or a count later in the pipeline, shows no value.
    if (
      rule === 'no-secret-print' &&
      !commands[i].copiesOut &&
      ((commands[i].captured && !pipelineCopiesOut(commands, i) && !parentLeaks(commands, commands[i])) || pipesIntoValueDrop(commands, i))
    ) {
      rule = null;
    }
    if (rule) return { rule, reason: RULES[rule] };
  }
  return null;
}
