import assert from 'node:assert/strict';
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
  // Backticks alone, longer than the comment: the findings are left out whole.
  const flood = comment('`'.repeat(COMMENT_CAP));
  assert.equal(flood, `CI review VERDICT: PASS at ${head.slice(0, 7)}\n\nVERDICT: PASS\nHEAD: ${head}\n${ACCOUNT}\n`);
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
