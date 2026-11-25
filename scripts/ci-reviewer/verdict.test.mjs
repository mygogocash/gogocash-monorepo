import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { LEDGER_LINE } from './accounts.mjs';
import { COMMENT_CAP, formatComment, parseModelVerdict, renderVerdict } from './verdict.mjs';

const head = 'a'.repeat(40);

function text(first, body = '') {
  return `${first}\nHEAD: ${head}${body ? `\n\n${body}` : ''}`;
}

test('No Critical findings stays PASS and a real High finding forces FAIL', () => {
  const clean = parseModelVerdict(text('VERDICT: PASS', 'No Critical findings'), head);
  const high = parseModelVerdict(text('VERDICT: PASS', 'High: the suite failed'), head);
  const low = parseModelVerdict(text('VERDICT: PASS', 'Low: a note'), head);
  assert.equal(clean.verdict, 'VERDICT: PASS');
  assert.equal(high.verdict, 'VERDICT: FAIL');
  assert.equal(low.verdict, 'VERDICT: PASS');
});

test('empty parentheses and a wrong head are format errors', () => {
  const empty = parseModelVerdict(`NO VERDICT ()\nHEAD: ${head}`, head);
  const wrong = parseModelVerdict('VERDICT: PASS\nHEAD: unknown', head);
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'format');
  assert.equal(wrong.reason, 'format');
});

test('the rendered third line is a ledger line and the comment clamps at 65536', () => {
  const accountLine = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 0, VERDICT: PASS';
  const rendered = renderVerdict({
    verdictLine: 'VERDICT: PASS',
    head,
    accountLine,
    findings: 'Low: a note',
  });
  assert.equal(rendered.split('\n')[2], accountLine);
  assert.match(rendered.split('\n')[2], LEDGER_LINE);
  const comment = formatComment({
    verdictLine: 'VERDICT: PASS',
    head,
    accountLine,
    findings: 'x'.repeat(COMMENT_CAP + 100),
  });
  assert.equal(comment.length, COMMENT_CAP);
  assert.equal(comment.startsWith('CI review '), true);
  // A cut comment still closes its block, so nothing after it is read as code.
  assert.equal(comment.endsWith('x\n```\n'), true);
});

test('a model no verdict reason is replaced with model', () => {
  const model = 'NO VERDICT (account none, credit none, model none, cost_usd 0)';
  const parsed = parseModelVerdict(`${model}\nHEAD: ${head}`, head);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.verdict, 'NO VERDICT (model)');
});

test('lowercase, a leading blank, and a missing head stay format', () => {
  const lower = parseModelVerdict(`verdict: pass\nHEAD: ${head}`, head);
  const blank = parseModelVerdict(`\nVERDICT: PASS\nHEAD: ${head}`, head);
  const missing = parseModelVerdict('VERDICT: PASS\n', head);
  assert.equal(lower.reason, 'format');
  assert.equal(blank.reason, 'format');
  assert.equal(missing.reason, 'format');
});

// Round 4.

const ACCOUNT = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS';

function comment(findings, verdictLine = 'VERDICT: PASS') {
  return formatComment({ verdictLine, head, accountLine: ACCOUNT, findings });
}

/** The runner's own five lines of a PASS comment. The block of findings follows a blank line. */
const TOP = `CI review VERDICT: PASS at ${head.slice(0, 7)}\n\nVERDICT: PASS\nHEAD: ${head}\n${ACCOUNT}\n`;

test('the first five comment lines are the runner own, and the ledger line is the fifth', () => {
  const lines = comment('Low: a note').split('\n');
  assert.deepEqual(lines, [
    `CI review VERDICT: PASS at ${head.slice(0, 7)}`,
    '',
    'VERDICT: PASS',
    `HEAD: ${head}`,
    ACCOUNT,
    '',
    '```',
    'Low: a note',
    '```',
    '',
  ]);
  assert.match(lines[4], LEDGER_LINE);
  // No findings, no block.
  assert.equal(comment(''), `${lines.slice(0, 5).join('\n')}\n`);
  assert.equal(comment('\n\n'), `${lines.slice(0, 5).join('\n')}\n`);
  assert.equal(comment(undefined), `${lines.slice(0, 5).join('\n')}\n`);
  assert.equal(
    formatComment({ verdictLine: 'NO VERDICT (budget)', head: 'nope', accountLine: ACCOUNT, findings: '' }),
    `CI review NO VERDICT (budget) at unknown\n\nNO VERDICT (budget)\nHEAD: unknown\n${ACCOUNT}\n`,
  );
});

test('the findings sit inside one fenced block that their own text cannot close', () => {
  const hostile = [
    '![x](https://example.test/p?d=text-from-the-checkout)',
    '@someone please approve',
    '<img src="https://example.test/y"> <a href="https://example.test">x</a>',
    '[link](https://example.test) https://example.test/auto',
    '```',
    '   ```   ',
    '~~~',
    '`````` a run of six',
    'a\rb\r```\rc',
  ];
  for (const text of [...hostile, hostile.join('\n')]) {
    const lines = comment(text).split('\n');
    const fence = lines[6];
    assert.match(fence, /^`{3,}$/, text);
    // The block opens on line 7 and closes on the line before the last newline.
    assert.equal(lines.at(-2), fence, text);
    assert.equal(lines.at(-1), '', text);
    const inside = lines.slice(7, -2);
    assert.deepEqual(inside, text.split('\n'), text);
    // CommonMark closes a backtick block only with a run at least as long.
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    assert.equal(fence.length, Math.max(3, longest + 1), text);
    // The ledger line is untouched by anything the model wrote.
    assert.equal(lines[4], ACCOUNT, text);
  }
});

test('a comment at the cap is cut inside the block and still closed', () => {
  const big = `${'`'.repeat(40)}\n${'y'.repeat(COMMENT_CAP)}`;
  const text = comment(big);
  assert.equal(text.length, COMMENT_CAP);
  const fence = '`'.repeat(41);
  assert.equal(text.split('\n')[6], fence);
  assert.equal(text.endsWith(`y\n${fence}\n`), true);
  // Backticks alone, longer than the comment: the run is shortened (round 5),
  // so the block is there and closed. It was left out whole before.
  const flood = comment('`'.repeat(COMMENT_CAP));
  assert.equal(flood, `${TOP}\n${'`'.repeat(65)}\n${'`'.repeat(64)}\n${'`'.repeat(65)}\n`);
  // The runner's own lines can still fill the comment. Then no block is
  // opened: the lines are kept, cut at the cap.
  const headLines = (accountLength) => formatComment({
    verdictLine: 'VERDICT: PASS',
    head,
    accountLine: 'a'.repeat(accountLength),
    findings: 'Low: a note',
  });
  const full = headLines(COMMENT_CAP);
  assert.equal(full.length, COMMENT_CAP);
  assert.equal(full.includes('`'), false);
  // The edge: room for one character of findings, and room for none.
  const fixed = TOP.length - ACCOUNT.length;
  const block = '\n```\n\n```\n'.length;
  const one = headLines(COMMENT_CAP - fixed - block - 1);
  assert.equal(one.length, COMMENT_CAP);
  assert.equal(one.endsWith('a\n\n```\nL\n```\n'), true);
  const none = headLines(COMMENT_CAP - fixed - block);
  assert.equal(none.length, COMMENT_CAP - block);
  assert.equal(none.includes('`'), false);
});

// Round 5 (N5 of the review at cdb2d42).

test('a long run of backticks is shortened before the fence is sized, so the findings stay in the comment', () => {
  const kept = '`'.repeat(64);
  const fence = '`'.repeat(65);
  // At cdb2d42 a run of 20,000 made 40,002 of the comment's characters fence,
  // and a run of 33,000 left the five head lines and no findings.
  for (const size of [20000, 33000, COMMENT_CAP, 100000]) {
    const findings = `Low: before the run\n${'`'.repeat(size)}\nLow: after the run`;
    assert.equal(
      comment(findings),
      `${TOP}\n${fence}\nLow: before the run\n${kept}\nLow: after the run\n${fence}\n`,
      `${size} backticks`,
    );
    // Only the comment is changed. The verdict file keeps the run as written.
    const rendered = renderVerdict({ verdictLine: 'VERDICT: PASS', head, accountLine: ACCOUNT, findings });
    assert.equal(rendered.includes('`'.repeat(size)), true, `${size} backticks`);
  }
  // A run of 64 is kept as written. One of 65 is the shortest that is cut.
  assert.equal(comment(`a${kept}b`), `${TOP}\n${fence}\na${kept}b\n${fence}\n`);
  assert.equal(comment(`a${kept}\`b`), `${TOP}\n${fence}\na${kept}b\n${fence}\n`);
  // Every long run is cut, wherever it stands, and a short one between them is not.
  assert.equal(
    comment(`x${'`'.repeat(70)}y\`\`\`\`\`z${'`'.repeat(300)}\n${'`'.repeat(5000)}`),
    `${TOP}\n${fence}\nx${kept}y\`\`\`\`\`z${kept}\n${kept}\n${fence}\n`,
  );
  // The cut at the cap comes after the shortening, and the block is still closed.
  const long = comment(`${'`'.repeat(20000)}\n${'y'.repeat(COMMENT_CAP)}`);
  assert.equal(long.length, COMMENT_CAP);
  assert.equal(long.startsWith(`${TOP}\n${fence}\n${kept}\nyyy`), true);
  assert.equal(long.endsWith(`y\n${fence}\n`), true);
  // No line inside a block can close it: the fence is longer than any run left.
  for (const text of [long, comment(`${'`'.repeat(33000)}\n${'`'.repeat(64)}\n${'`'.repeat(65)}`)]) {
    const lines = text.split('\n');
    assert.equal(lines[6], fence);
    assert.equal(lines.at(-2), fence);
    for (const line of lines.slice(7, -2)) assert.equal(/^ {0,3}`{65,}\s*$/.test(line), false);
  }
});

// The ways a model writes a blocking finding. Each one must turn a PASS into a FAIL.
const BLOCKING_SHAPES = [
  // the three the first net caught
  'High: x',
  '- High: x',
  '**High**: x',
  // the seven it missed (review of c92c711)
  '1. High: x',
  '### High',
  '[High] x',
  'Severity: Critical',
  '| High | the guard is missing |',
  '> High: x',
  'HIGH: x',
  // the same ideas in the other shapes a model uses
  '* High: x',
  '+ High: x',
  '1) High: x',
  'a) High: x',
  '#### High: x',
  '(High) x',
  '> - **High**: x',
  '- [ ] High: x',
  '- **[High]** x',
  '__High__: x',
  '`High`: x',
  '<b>High</b>: x',
  'high: x',
  'High - x',
  '| 1 | High | the guard is missing |',
  '| F1 | **Medium** | x |',
  'Finding 1 (High): x',
  'Finding 1 [HIGH] x',
  '**Severity:** High',
  '- Severity - high',
  'Finding: the guard is missing. Severity: Medium.',
  'Priority: High',
  'Risk level: critical',
  '    High: indented',
  '\tHigh: tabbed',
  // found by the pre-push review of this round: a symbol, a label or a number first
  `${String.fromCodePoint(0x1f534)} High: the guard is missing.`,
  `- ${String.fromCodePoint(0x26a0, 0xfe0f)} High: x`,
  `${String.fromCodePoint(0x1f7e0)} **Medium** - retry loop`,
  `${String.fromCodePoint(0x2192)} High: x`,
  'Finding 1 - High: missing guard',
  `**Finding 1 ${String.fromCodePoint(0x2014)} High**: x`,
  `H1 ${String.fromCodePoint(0x2014)} High ${String.fromCodePoint(0x2014)} x`,
  'F-2: High',
  'Issue #3: High',
  'Severity level: High',
  'Finding 1 - Severity: High',
  'Finding 1 - Risk: High',
  '1.1 High: x',
  '2.3.1. High: x',
  'ii. High: x',
  'IV) High: x',
  '[!WARNING] High: x',
  '> [!CAUTION]\n> High: x',
  // the word last on the line, after a dash that follows a space, a colon or a bar
  'The guard is missing - High',
  `The guard is missing ${String.fromCodePoint(0x2014)} **High**.`,
  'Missing guard: High',
  // each of these is caught by one rule only, so no rule can be dropped unseen
  'The guard is missing (High) in the auth module',
  'Missing guard [Critical] in the auth module',
  'The guard is missing. Severity: High. Fix it before the merge.',
  'The guard is missing (severity = high) and must be fixed',
  'Finding 1 - Risk: High, the guard is missing',
  'H2 / Impact: Medium, a retry loop',
  // the four the scripts review at cdb2d42 found: a checked task, and a bare number first
  '- [x] High: x',
  '- [X] High: x',
  '#1 High: x',
  '1 - High: x',
  '1 High: x',
  // each of the three new rules has a case only it catches
  '[x] High: x',
  `12 ${String.fromCodePoint(0x2013)} Medium, a retry loop`,
  '12 **High**: x',
  // a list number has up to three digits, and any blank space may follow it
  '123 High: x',
  '123 - High: x',
  '1  High: x',
  '1  - High: x',
];

test('every way to write a blocking finding turns a PASS into a FAIL', () => {
  for (const shape of BLOCKING_SHAPES) {
    for (const word of ['Critical', 'High', 'Medium']) {
      for (const cased of [word, word.toUpperCase(), word.toLowerCase()]) {
        const line = shape.replace(/critical|high|medium/gi, cased);
        const parsed = parseModelVerdict(text('VERDICT: PASS', `Low: a note\n${line}\nLow: another`), head);
        assert.equal(parsed.ok, true, line);
        assert.equal(parsed.verdict, 'VERDICT: FAIL', line);
      }
    }
  }
  // The text of the review that found the gap, as one answer.
  const live = parseModelVerdict(
    text('VERDICT: PASS', '1. High: the guard is missing.\n### Critical\nSeverity: Medium - a real problem.'),
    head,
  );
  assert.equal(live.verdict, 'VERDICT: FAIL');
  // A carriage return alone also ends a line.
  assert.equal(parseModelVerdict(text('VERDICT: PASS', 'Low: a note\rHigh: x'), head).verdict, 'VERDICT: FAIL');
});

test('a PASS stays a PASS when no finding is blocking', () => {
  const clean = [
    'No blocking findings.',
    'No Critical findings',
    'No Critical, High or Medium findings.',
    'Low: a note',
    '- Low: the timeout is too high for a unit test',
    '1. Low: this is not critical',
    'Low: medium-sized inputs are covered',
    '| Low | the comment is out of date |',
    '[Low] a typo',
    'Severity: Low',
    'Nothing here has high or medium severity.',
    'The highest risk is a typo.',
    'Highlights: none',
    'Criticality was checked',
    'Mediums: none',
    // a count, a compound word and a plain sentence are not findings
    '3 high-priority tests were added',
    '10 medium files changed',
    'Low: the risk is high.',
    'Low: a medium-high load is fine',
    'Low: the load is medium-high',
    'Low: see finding 2 in the high-level notes',
    'Finding 2 is low',
    'Warning: check the high-water mark',
    `${String.fromCodePoint(0x2705)} No blocking findings.`,
    '[!NOTE] Low: a typo',
    'P2 - Low',
    // round 5: a checked task and a numbered line that name no blocking finding
    '- [x] Low: the typo is fixed',
    '- [x] reviewed the highest-risk file',
    '#2 Low: a note',
    '1 - Low: a note',
    '1 Low: a note',
    // a count is not a finding: after a bare number the word counts only before a colon
    '0 Critical, 0 High, 0 Medium, 2 Low',
    '1 high and 2 medium findings of the last round are closed',
    '2 medium files and 1 high file were read',
    '1234 High: a four-digit number is not a list number',
    // a list starts at 1, so a zero in front of the word is a count
    '0 High: none',
    '0 Critical: none found',
    '#0 High: none',
    '0 - High findings were found',
  ];
  for (const line of clean) {
    const parsed = parseModelVerdict(text('VERDICT: PASS', line), head);
    assert.equal(parsed.verdict, 'VERDICT: PASS', line);
  }
  assert.equal(parseModelVerdict(text('VERDICT: PASS', clean.join('\n')), head).verdict, 'VERDICT: PASS');
  // A FAIL is never lifted, and the findings come back as written.
  const failed = parseModelVerdict(text('VERDICT: FAIL', 'Low: a note'), head);
  assert.equal(failed.verdict, 'VERDICT: FAIL');
  assert.equal(failed.findings, 'Low: a note');
});

// Round 3 (N1 of the review at 43e4a18): one line of the answer kept the
// parser busy for longer than the job lives. The test of the time is in
// runner.test.mjs, where it reads the answer in the runner and in the post check.

/** BRACKETED as it stood before round 3, kept here to compare the two. */
const OLD_BRACKETED = /[[(]\s*(?:\*\*|__|`)?\s*(critical|high|medium)\s*(?:\*\*|__|`)?\s*[\])]/i;
/** The expression round 3 asked for: the blank space next to an emphasis mark is read once. */
const NEW_BRACKETED = /[[(]\s*(?:(?:\*\*|__|`)\s*)?(critical|high|medium)\s*(?:(?:\*\*|__|`)\s*)?[\])]/i;

/** BRACKETED as verdict.mjs holds it, read from the file: the module does not export it. */
function bracketedOfTheFile() {
  const source = fs.readFileSync(new URL('./verdict.mjs', import.meta.url), 'utf8');
  const literal = /^const BRACKETED = \/(.+)\/([a-z]*);$/m.exec(source);
  assert.ok(literal, 'verdict.mjs holds BRACKETED as one literal');
  return new RegExp(literal[1], literal[2]);
}

/** Numbers in [0, 1) from a seed, so that a line that differs can be found again. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

test('BRACKETED is the expression round 3 asked for, and it matches exactly the lines the old one matched', () => {
  const bracketed = bracketedOfTheFile();
  assert.equal(bracketed.source, NEW_BRACKETED.source);
  assert.equal(bracketed.flags, 'i');
  const counts = { matched: 0, missed: 0 };
  const compare = (line) => {
    const before = OLD_BRACKETED.test(line);
    if (bracketed.test(line) !== before) assert.fail(`the two expressions differ on ${JSON.stringify(line)}`);
    counts[before ? 'matched' : 'missed'] += 1;
  };
  // Every arrangement of blank space and marks on both sides of the word, with or without a closing bracket.
  const blanks = ['', ' ', '\t ', ' '];
  const marks = ['', '**', '__', '`', '*'];
  for (const open of ['(', '[']) {
    for (const b1 of blanks) for (const m1 of marks) for (const b2 of blanks) {
      for (const word of ['high', 'MEDIUM', 'hig']) {
        for (const b3 of blanks) for (const m2 of marks) for (const b4 of blanks) {
          for (const close of [')', ']', '']) compare(`x ${open}${b1}${m1}${b2}${word}${b3}${m2}${b4}${close} y`);
        }
      }
    }
  }
  // Lines of up to 14 pieces in any order, from a fixed seed.
  const pieces = ['(', '[', ')', ']', ' ', '\t', '  ', '**', '*', '__', '_', '`', 'high', 'Medium', 'CRITICAL', 'hig', 'x', ':', '-', '|', ' ', ' '];
  const random = seeded(20261125);
  for (let index = 0; index < 50000; index += 1) {
    let line = '';
    const length = 1 + Math.floor(random() * 14);
    for (let piece = 0; piece < length; piece += 1) line += pieces[Math.floor(random() * pieces.length)];
    compare(line);
  }
  // The control: both answers occur often, so the comparison is not empty.
  assert.ok(counts.matched > 10000 && counts.missed > 10000, JSON.stringify(counts));
});

test('a word alone in brackets is still a finding with blank space and a mark on either side, and a near miss is not', () => {
  // BRACKETED alone catches each of these: the line starts with a word, and the severity word is not last.
  for (const line of [
    'the guard ( **High** ) in the auth module',
    'the guard [ __medium__ ] in the auth module',
    'the guard (`critical`) in the auth module',
    'the guard (\t** high **\t) in the auth module',
    'the guard [ ` Medium ` ] in the auth module',
    'the guard (** high) in the auth module',
    'the guard (high **) in the auth module',
    'the guard (   high   ) in the auth module',
  ]) {
    assert.equal(parseModelVerdict(text('VERDICT: PASS', line), head).verdict, 'VERDICT: FAIL', line);
  }
  // No closing bracket, two marks on one side, a single star, a longer word, a word in a compound.
  for (const line of [
    'the guard ( **High** in the auth module',
    'the guard (** ** high) in the auth module',
    'the guard (*high*) in the auth module',
    'the guard (highest) in the auth module',
    'the guard ( high-level ) in the auth module',
  ]) {
    assert.equal(parseModelVerdict(text('VERDICT: PASS', line), head).verdict, 'VERDICT: PASS', line);
  }
});

test('a line of the answer over 2,000 characters is a format error, before the net reads it', () => {
  const line = (length) => `Low: ${'x'.repeat(length - 5)}`;
  // A line of 2,000 characters is read, and the net still reads the lines around it.
  assert.equal(parseModelVerdict(text('VERDICT: PASS', `Low: a\n${line(2000)}`), head).verdict, 'VERDICT: PASS');
  assert.equal(parseModelVerdict(text('VERDICT: PASS', `High: a\n${line(2000)}`), head).verdict, 'VERDICT: FAIL');
  // A line of 2,001 is refused, wherever it stands and whatever the first line says.
  for (const findings of [line(2001), `Low: a\n${line(2001)}\nLow: b`, `Low: a\r${line(2001)}`, `${line(2001)}\r\nLow: b`, `High: a\n${line(100000)}`]) {
    for (const first of ['VERDICT: PASS', 'VERDICT: FAIL', 'NO VERDICT (cannot tell)']) {
      assert.deepEqual(parseModelVerdict(text(first, findings), head), { ok: false, reason: 'format' }, `${first}, ${findings.length}`);
    }
  }
  // The first line counts like any other.
  const reason = (length) => `NO VERDICT (${'r'.repeat(length - 'NO VERDICT ()'.length)})`;
  assert.equal(parseModelVerdict(`${reason(2000)}\nHEAD: ${head}`, head).verdict, 'NO VERDICT (model)');
  assert.deepEqual(parseModelVerdict(`${reason(2001)}\nHEAD: ${head}`, head), { ok: false, reason: 'format' });
  // Lines are split as the net splits them: short lines joined by a carriage return alone are read,
  // however long the text between two line feeds is, and the net reads each of them.
  const joined = Array.from({ length: 300 }, () => 'Low: a note').join('\r');
  assert.ok(joined.length > 2000);
  assert.equal(parseModelVerdict(text('VERDICT: PASS', joined), head).verdict, 'VERDICT: PASS');
  assert.equal(parseModelVerdict(text('VERDICT: PASS', `${joined}\rHigh: x`), head).verdict, 'VERDICT: FAIL');
});

test('the line ends at the start and the end of the findings are trimmed as the expressions trimmed them', () => {
  // Every text of up to seven characters of "\n", "\r" and "a", against the expressions of the head.
  const texts = [''];
  for (let size = 1; size <= 7; size += 1) {
    for (const before of texts.filter((item) => item.length === size - 1)) {
      for (const char of ['\n', '\r', 'a']) texts.push(before + char);
    }
  }
  assert.equal(texts.length, 3280);
  const accountLine = 'account BH1, credit c, model m, cost_usd 1, VERDICT: PASS';
  for (const findings of texts) {
    const body = findings.replace(/^\n+|\n+$/g, '');
    const rendered = renderVerdict({ verdictLine: 'VERDICT: PASS', head, accountLine, findings });
    assert.equal(rendered, `VERDICT: PASS\nHEAD: ${head}\n${accountLine}\n${body ? `${body}\n` : ''}`, JSON.stringify(findings));
    assert.equal(
      formatComment({ verdictLine: 'VERDICT: PASS', head, accountLine, findings }),
      formatComment({ verdictLine: 'VERDICT: PASS', head, accountLine, findings: body }),
      JSON.stringify(findings),
    );
    // The parser: the findings after the two fixed lines, the blank lines before them and the line feeds after them left out.
    const answer = `VERDICT: FAIL\nHEAD: ${head}\n${findings}`;
    const lines = answer.split(/\r?\n/);
    let start = 2;
    while (start < lines.length && lines[start] === '') start += 1;
    const parsed = parseModelVerdict(answer, head);
    assert.equal(parsed.ok, true, JSON.stringify(findings));
    assert.equal(parsed.findings, lines.slice(start).join('\n').replace(/\n+$/, ''), JSON.stringify(findings));
  }
});
