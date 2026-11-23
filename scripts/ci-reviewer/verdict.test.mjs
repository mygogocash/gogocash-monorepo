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
  const comment = formatComment({ verdictText: 'x'.repeat(COMMENT_CAP + 100), head });
  assert.equal(comment.length, COMMENT_CAP);
  assert.equal(comment.startsWith('CI review '), true);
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
