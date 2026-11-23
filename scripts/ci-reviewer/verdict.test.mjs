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
