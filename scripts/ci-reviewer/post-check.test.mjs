import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyAccounts, tallyLedger } from './accounts.mjs';
import { runPostCheck } from './post-check.mjs';
import { PR, REPO, guide, json } from './github-fixture.mjs';
import { COMMENT_CAP, formatComment, renderVerdict } from './verdict.mjs';

const BASE = 'b'.repeat(40);
const MOVED = 'e'.repeat(40);
const POST_TOKEN = 'post-job-write-token-value';
const BH1 = 'account BH1, credit API credit (Team), model claude-opus-5-5';
const NOW = new Date('2026-11-24T12:00:00Z');

function table() {
  const entry = (label, priority) => ({
    label,
    provider: 'anthropic',
    enabled: true,
    priority,
    federation_rule_id: 'rule',
    organization_id: 'org',
    service_account_id: 'sa',
    workspace_id: 'ws',
    daily_cap_usd: 45,
    total_cap_usd: 480,
    credits: [{ name: 'API credit (Team)', allowed_usd: 480, use_until: '2026-12-02T17:00:00Z' }],
  });
  return { ok: true, version: 1, ledger_since: '2026-11-24T00:00:00Z', daily_cap_usd_all: 45, accounts: [entry('BH1', 1), entry('BH2', 2)] };
}

/**
 * The files the review job hands over, as the runner writes them. `change`
 * may replace any part, or a whole file, to make an artifact the runner would
 * never write.
 */
function artifact(dir, head, change = {}) {
  const verdictLine = change.verdictLine ?? 'VERDICT: PASS';
  const account = change.account ?? `${BH1}, cost_usd 1.25, ${verdictLine}`;
  const parts = {
    verdictLine,
    head: change.head ?? head,
    accountLine: `${account}\n${change.baseLine ?? `BASE: ${BASE}`}`,
    findings: change.findings ?? 'Low: a typo in the guide',
  };
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, text) => {
    if (text !== null) fs.writeFileSync(path.join(dir, name), text);
  };
  write('verdict.txt', change.verdict === undefined ? renderVerdict(parts) : change.verdict);
  write('comment.txt', change.comment === undefined ? formatComment(parts) : change.comment);
  write('post.txt', change.post === undefined ? 'post\n' : change.post);
  // The cost record: the account line again, alone in its file.
  write('summary.txt', change.summary === undefined ? `${account}\n` : change.summary);
  return parts;
}

/** One run of the post job's command against a fixture and an artifact. */
async function check(fx, change = {}, extra = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-post-')));
  try {
    const out = path.join(root, 'artifact');
    const postOut = path.join(root, 'post');
    const head = extra.head ?? fx.head;
    const parts = extra.noArtifact ? null : artifact(out, head, change);
    extra.arrange?.({ root, out, postOut });
    const chunks = [];
    const env = {
      GITHUB_REPOSITORY: REPO,
      CI_REVIEWER_PR: String(PR),
      CI_REVIEWER_HEAD: head,
      CI_REVIEWER_COMMENT: 'post',
      CI_REVIEWER_OUT: out,
      CI_REVIEWER_POST_OUT: postOut,
      CI_REVIEWER_GITHUB_TOKEN: POST_TOKEN,
      ...extra.env,
    };
    for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
    const code = await runPostCheck({
      env,
      stdout: { write: (text) => chunks.push(text) },
      fetch: fx.fetch,
      table: 'table' in extra ? extra.table : table(),
    });
    const file = path.join(postOut, 'comment.txt');
    const posted = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    return { code, stdout: chunks.join(''), posted, parts, head, artifactComment: parts ? formatComment(parts) : null };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** A run that stands for no paid review, or has no place to post: one line, nothing to post, and a red job. */
function assertNothing(result, reason) {
  assert.equal(result.stdout, `NO VERDICT (${reason})\n`);
  assert.equal(result.posted, null);
  assert.equal(result.code, 1);
}

/**
 * The ledger entry of a review whose verdict is not posted because a check
 * failed. With a cost: main's own words and the account line. Without one:
 * the bare line, which the ledger counts at the most one review can cost.
 */
function ledgerEntry(head, cost, account = BH1) {
  const top = `CI review NO VERDICT (post check) at ${head.slice(0, 7)}\n`;
  if (cost === null) return top;
  return `${top}\nNO VERDICT (post check)\nHEAD: ${head}\n${account}, cost_usd ${cost}, NO VERDICT (post check)\n`;
}

/**
 * A failed check: one line and a red job. No verdict and no text of the
 * artifact is posted: the whole of what is posted is the ledger entry.
 */
function assertNoVerdict(result, reason, cost = '1.25', account = BH1) {
  assert.equal(result.stdout, `NO VERDICT (${reason})\n`);
  assert.equal(result.code, 1);
  assert.equal(result.posted, ledgerEntry(result.head, cost, account));
}

const built = (prefix, tail) => `${prefix}${tail}`;

test('a verdict is posted when it passes every check and the head is still the reviewed head', async () => {
  const fx = guide();
  const result = await check(fx);
  assert.equal(result.stdout, 'VERDICT: PASS\n');
  assert.equal(result.code, 0);
  // What is posted is the text this job built itself, and it names the head and the base.
  assert.equal(
    result.posted,
    [
      `CI review VERDICT: PASS at ${fx.head.slice(0, 7)}`,
      '',
      'VERDICT: PASS',
      `HEAD: ${fx.head}`,
      `${BH1}, cost_usd 1.25, VERDICT: PASS`,
      `BASE: ${BASE}`,
      '',
      '```',
      'Low: a typo in the guide',
      '```',
      '',
    ].join('\n'),
  );
  // One request: the pull request, read with a GET.
  assert.deepEqual(fx.routes(), ['pulls/7']);
  assert.equal(fx.calls[0].options.method, 'GET');
  assert.equal(fx.calls[0].options.redirect, 'error');

  const failed = guide();
  const fail = await check(failed, { verdictLine: 'VERDICT: FAIL', findings: 'High: the guard is missing' });
  assert.equal(fail.stdout, 'VERDICT: FAIL\n');
  assert.equal(fail.posted, fail.artifactComment);
  // Every line the runner posts after a model call is accepted, with or without findings.
  const paidLines = [
    'NO VERDICT (budget)',
    'NO VERDICT (cap)',
    'NO VERDICT (format)',
    'NO VERDICT (model)',
    'NO VERDICT (incomplete: counts)',
    'NO VERDICT (error: api)',
    'NO VERDICT (error: result)',
    'NO VERDICT (error: AbortError)',
    'NO VERDICT (error: error_max_structured_output_retries)',
    'NO VERDICT (error: sdk-boom)',
  ];
  for (const verdictLine of paidLines) {
    const capped = await check(guide(), { verdictLine, findings: '' });
    assert.equal(capped.stdout, `${verdictLine}\n`);
    assert.equal(capped.posted, capped.artifactComment);
    assert.equal(capped.code, 0);
  }
  const model = await check(guide(), { verdictLine: 'NO VERDICT (model)', findings: 'I cannot review this.' });
  assert.equal(model.stdout, 'NO VERDICT (model)\n');
  assert.equal(model.posted, model.artifactComment);
});

test('stale head: when the head of the pull request moved, no verdict is posted', async () => {
  const fx = guide({ pull: { head: { sha: MOVED, ref: 'feature' } } });
  const result = await check(fx, {}, { head: 'a'.repeat(40) });
  const head = 'a'.repeat(40);
  assert.equal(result.stdout, 'NO VERDICT (stale head)\n');
  assert.equal(result.code, 0);
  // One NO VERDICT line for the head that was reviewed, with the cost and the base, and no findings.
  assert.equal(
    result.posted,
    [
      `CI review NO VERDICT (stale head) at ${head.slice(0, 7)}`,
      '',
      'NO VERDICT (stale head)',
      `HEAD: ${head}`,
      `${BH1}, cost_usd 1.25, NO VERDICT (stale head)`,
      `BASE: ${BASE}`,
      '',
    ].join('\n'),
  );
  assert.equal(result.posted.includes('VERDICT: PASS'), false);
  assert.equal(result.posted.includes('a typo in the guide'), false);
  // The ledger still counts the review: its cost is on the fifth line.
  const tally = tallyLedger({
    comments: [{
      body: result.posted,
      created_at: '2026-11-24T01:00:00Z',
      user: { login: 'depot-code-access[bot]', type: 'Bot' },
      performed_via_github_app: { slug: 'depot-code-access' },
    }],
    rows: classifyAccounts(table().accounts),
    ledgerSince: '2026-11-24T00:00:00Z',
    now: NOW,
  });
  assert.equal(tally.globalDaily, 125);

  // A head that differs only in its last character is another head.
  const near = `${'a'.repeat(39)}b`;
  const close = guide({ pull: { head: { sha: near, ref: 'feature' } } });
  assert.equal((await check(close, {}, { head })).stdout, 'NO VERDICT (stale head)\n');

  // A FAIL for a head that moved is not posted either: it is not about this head.
  const failing = guide({ pull: { head: { sha: MOVED, ref: 'feature' } } });
  const fail = await check(failing, { verdictLine: 'VERDICT: FAIL', findings: 'High: x' }, { head });
  assert.equal(fail.stdout, 'NO VERDICT (stale head)\n');
  assert.equal(fail.posted.includes('VERDICT: FAIL'), false);
});

test('stale head: a head that cannot be read is not confirmed, and no verdict is posted', async () => {
  const answers = [
    () => json({ message: 'boom' }, 500),
    () => json({ message: 'slow down' }, 429),
    () => json({ head: {}, base: {} }),
    () => { throw new Error('network'); },
  ];
  for (const answer of answers) {
    const fx = guide({ intercept: (route) => (route === 'pulls/7' ? answer() : null) });
    const result = await check(fx);
    assert.equal(result.stdout, 'NO VERDICT (head not confirmed)\n');
    assert.equal(result.code, 0);
    assert.equal(result.posted.includes('VERDICT: PASS'), false);
    assert.equal(result.posted.split('\n')[4], `${BH1}, cost_usd 1.25, NO VERDICT (head not confirmed)`);
  }
  // Without a token or a repository there is no read, so nothing is confirmed.
  for (const env of [{ CI_REVIEWER_GITHUB_TOKEN: undefined }, { GITHUB_REPOSITORY: 'no-slash' }]) {
    const fx = guide();
    const result = await check(fx, {}, { env });
    assert.equal(result.stdout, 'NO VERDICT (head not confirmed)\n');
    assert.equal(fx.calls.length, 0);
  }
});

test('the size cap again: a comment over the cap is not posted', async () => {
  const fx = guide();
  const head = fx.head;
  // One character over, in a file that is otherwise the comment of this artifact.
  const top = `CI review VERDICT: PASS at ${head.slice(0, 7)}\n\nVERDICT: PASS\nHEAD: ${head}\n${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}\n`;
  const over = `${top}\n\`\`\`\n${'x'.repeat(COMMENT_CAP + 1 - top.length - 10)}\n\`\`\`\n`;
  assert.equal(over.length, COMMENT_CAP + 1);
  assertNoVerdict(await check(fx, { comment: over }), 'artifact: size');
  // A file that is far over is not read at all.
  assertNoVerdict(await check(guide(), { comment: 'x'.repeat(3 * COMMENT_CAP + 1) }), 'artifact: size');
  assertNoVerdict(await check(guide(), { verdict: 'x'.repeat(400000) }), 'artifact: size');
  // At the cap, the comment main builds is posted: long findings are cut by main's formatter, inside the block.
  // They are in lines of 1,000: the parser reads no line over 2,000 characters (round 3).
  const long = guide();
  const full = await check(long, { findings: `Low: ${`${'y'.repeat(999)}\n`.repeat(70)}` });
  assert.equal(full.stdout, 'VERDICT: PASS\n');
  assert.equal(full.posted.length, COMMENT_CAP);
  assert.equal(fx.calls.length, 0);
});

test('the parser again: a PASS that main\'s net reads as a FAIL is not posted', async () => {
  // The files agree with each other. Only the parser can tell.
  for (const findings of ['High: the guard is missing', 'Low: ok\nMedium: a broken contract', '| Critical | the key is logged |']) {
    assertNoVerdict(await check(guide(), { findings }), 'artifact: verdict');
  }
  // Round 3: a line over 2,000 characters is refused before the net reads it, as the runner refuses it.
  // The cost is still written down.
  assertNoVerdict(await check(guide(), { findings: `Low: a note\nLow: ${'x'.repeat(1996)}` }), 'artifact: verdict');
  // The control: a line of 2,000 characters is read, and the verdict is posted.
  const fits = await check(guide(), { findings: `Low: a note\nLow: ${'x'.repeat(1995)}` });
  assert.equal(fits.stdout, 'VERDICT: PASS\n');
  assert.equal(fits.posted, fits.artifactComment);
  // A verdict line that is not one of the runner's. The cost record ends in
  // that line too, so it is not a record main wrote: no cost is read from it.
  const notTheRunners = [
    'VERDICT: MAYBE',
    'PASS',
    'NO VERDICT ()',
    'NO VERDICT (<img src=x>)',
    'NO VERDICT (see @someone)',
    // Lines the runner writes before a model call are never posted, so they are not accepted here.
    'NO VERDICT (paused)',
    'NO VERDICT (head mismatch)',
    'NO VERDICT (stale head)',
    'NO VERDICT (error: two words)',
    'NO VERDICT (error: )',
    `NO VERDICT (error: ${'x'.repeat(65)})`,
    'NO VERDICT (Budget)',
    '',
  ];
  for (const verdictLine of notTheRunners) {
    assertNoVerdict(await check(guide(), { verdictLine, findings: '' }), 'artifact: verdict', null);
  }
  // The base line must be a commit SHA.
  for (const baseLine of ['BASE: unknown', 'BASE: main', `BASE: ${BASE} and more`, `base: ${BASE}`, 'Low: a finding']) {
    assertNoVerdict(await check(guide(), { baseLine }), 'artifact: verdict');
  }
  assertNoVerdict(await check(guide(), { verdict: 'VERDICT: PASS\n' }), 'artifact: verdict');
  const fx = guide();
  assertNoVerdict(await check(fx, { verdict: `VERDICT: PASS\nHEAD: ${fx.head}\n${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}` }), 'artifact: verdict');
});

test('the secret scan again: a comment with a secret shape, or with a value this job holds, is not posted', async () => {
  const shapes = [
    built('gh' + 'p_', '0123456789abcdef0123'),
    built('sk-' + 'ant-', 'example'),
    built('-----', 'BEGIN PRIVATE KEY-----'),
  ];
  for (const shape of shapes) {
    assertNoVerdict(await check(guide(), { findings: `Low: see ${shape}` }), 'artifact: secret shape');
  }
  // The write token of this job itself, and any other credential in its environment.
  assertNoVerdict(await check(guide(), { findings: `Low: ${POST_TOKEN}` }), 'artifact: secret shape');
  const env = { DEPOT_TOKEN: 'depot-post-job-value-01' };
  assertNoVerdict(await check(guide(), { findings: 'Low: depot-post-job-value-01' }, { env }), 'artifact: secret shape');
  // A word that names a credential is not one.
  assert.equal((await check(guide(), { findings: 'Low: CI_REVIEWER_GITHUB_TOKEN is read here' })).stdout, 'VERDICT: PASS\n');
});

test('the comment must be the text main builds from the verdict file: nothing else is posted', async () => {
  const fx = guide();
  const good = formatComment({
    verdictLine: 'VERDICT: PASS',
    head: fx.head,
    accountLine: `${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}`,
    findings: 'Low: a typo in the guide',
  });
  const changed = [
    // text outside the block: a mention, an image, a second verdict
    good.replace('\n\n```', '\n@someone look at this\n\n```'),
    `${good}![x](https://example.test/p)\n`,
    good.replace('VERDICT: PASS\nHEAD', 'VERDICT: PASS\nVERDICT: PASS\nHEAD'),
    // the findings of another review
    good.replace('a typo in the guide', 'nothing to see'),
    // a cost that is not the one in the verdict file
    good.replace('cost_usd 1.25', 'cost_usd 0'),
    good.replace(`BASE: ${BASE}`, `BASE: ${'c'.repeat(40)}`),
    good.slice(0, -1),
    '',
  ];
  for (const comment of changed) {
    assertNoVerdict(await check(guide(), { comment }, { head: fx.head }), 'artifact: comment');
  }
});

test('the artifact must be the review of the head this run was started for', async () => {
  const fx = guide();
  // A whole and consistent artifact, of another head.
  assertNoVerdict(await check(fx, { head: MOVED }), 'artifact: head');
  assertNoVerdict(await check(guide(), { verdict: `VERDICT: PASS\nHEAD: unknown\n${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}\n` }), 'artifact: head');
});

test('the account line must be one main could have written, word for word', async () => {
  const bad = [
    // not a label, a credit or a model of main
    'account XX9, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS',
    'account BH1, credit Another credit, model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS',
    'account BH1, credit API credit (Team), model some-model, cost_usd 1.25, VERDICT: PASS',
    // a posted review always names the account that paid
    'account none, credit none, model none, cost_usd 0, VERDICT: PASS',
    // a cost that main's formatter does not write
    `${BH1}, cost_usd 1.2, VERDICT: PASS`,
    `${BH1}, cost_usd 1.250, VERDICT: PASS`,
    `${BH1}, cost_usd 01.25, VERDICT: PASS`,
    `${BH1}, cost_usd 1.00, VERDICT: PASS`,
    `${BH1}, cost_usd -1, VERDICT: PASS`,
    `${BH1}, cost_usd , VERDICT: PASS`,
    `${BH1}, cost_usd 1.25 @someone, VERDICT: PASS`,
    `${BH1}, cost_usd 1.25`,
    `<img src=x> ${BH1}, cost_usd 1.25, VERDICT: PASS`,
    '',
  ];
  for (const account of bad) {
    // The cost record holds the same line, so no cost is read from it either.
    assertNoVerdict(await check(guide(), { account }), 'artifact: account', null);
  }
  // The verdict of the line is not the verdict of the file. As a cost record
  // the line is whole, so its cost is still written down.
  assertNoVerdict(await check(guide(), { account: `${BH1}, cost_usd 1.25, VERDICT: FAIL` }), 'artifact: account');
  // Whole dollars and cents are both costs main writes.
  for (const cost of ['0', '5', '1.50', '0.07', '12.34']) {
    const result = await check(guide(), { account: `${BH1}, cost_usd ${cost}, VERDICT: PASS` });
    assert.equal(result.stdout, 'VERDICT: PASS\n', cost);
  }
  const sonnet = await check(guide(), { account: 'account BH2, credit API credit (Team), model claude-sonnet-5-5, cost_usd 0.40, VERDICT: PASS' });
  assert.equal(sonnet.stdout, 'VERDICT: PASS\n');
  // With no table handed in, main's own accounts.json is the table: its labels and credits are accepted.
  const shipped = await check(guide(), {}, { table: undefined });
  assert.equal(shipped.stdout, 'VERDICT: PASS\n');
  assertNoVerdict(await check(guide(), { account: 'account TEAM9, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS' }, { table: undefined }), 'artifact: account', null);
  // Without main's table there is nothing to read the line against, and no cost can be read.
  assertNoVerdict(await check(guide(), {}, { table: { ok: false, reason: 'unreadable' } }), 'artifact: account', null);
});

test('the artifact must say post, and each of its files must be a plain file of text', async () => {
  for (const post of ['skip\n', 'redacted\n', 'POST\n', 'post now\n', '']) {
    assertNoVerdict(await check(guide(), { post }), 'artifact: flag');
  }
  // The flag is one short word: a longer file is not read.
  assertNoVerdict(await check(guide(), { post: `post${' '.repeat(20)}\n` }), 'artifact: size');
  for (const missing of ['verdict', 'comment', 'post']) {
    assertNoVerdict(await check(guide(), { [missing]: null }), 'artifact: missing file');
  }
  // A link is not followed: it could lead to a file of this job.
  const linked = (name) => ({ out, root }) => {
    const target = path.join(root, 'elsewhere.txt');
    fs.writeFileSync(target, fs.readFileSync(path.join(out, name)));
    fs.rmSync(path.join(out, name));
    fs.symlinkSync(target, path.join(out, name));
  };
  for (const name of ['verdict.txt', 'comment.txt', 'post.txt']) {
    assertNoVerdict(await check(guide(), {}, { arrange: linked(name) }), 'artifact: missing file');
  }
  const folder = ({ out }) => {
    fs.rmSync(path.join(out, 'comment.txt'));
    fs.mkdirSync(path.join(out, 'comment.txt'));
  };
  assertNoVerdict(await check(guide(), {}, { arrange: folder }), 'artifact: missing file');
  // Bytes that are not UTF-8.
  const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  assertNoVerdict(await check(guide(), { comment: latin }), 'artifact: text');
  assertNoVerdict(await check(guide(), { verdict: latin }), 'artifact: text');
  assertNoVerdict(await check(guide(), { post: Buffer.from([0xff, 0x0a]) }), 'artifact: text');
});

/** The tally of main's ledger for one comment of the bot, posted today. */
function tallyOf(body) {
  return tallyLedger({
    comments: [{
      body,
      created_at: '2026-11-24T01:00:00Z',
      user: { login: 'depot-code-access[bot]', type: 'Bot' },
      performed_via_github_app: { slug: 'depot-code-access' },
    }],
    rows: classifyAccounts(table().accounts),
    ledgerSince: '2026-11-24T00:00:00Z',
    now: NOW,
  });
}

test('a failed check still writes the cost: the ledger entry holds the cost of the review and no word of the artifact', async () => {
  // Every kind of failed check, on an artifact whose cost record is whole.
  const failures = [
    [{ findings: 'High: the guard is missing' }, 'artifact: verdict'],
    [{ comment: 'CI review VERDICT: PASS at 0000000\n\nVERDICT: PASS\n' }, 'artifact: comment'],
    [{ findings: `Low: ${POST_TOKEN}` }, 'artifact: secret shape'],
    [{ comment: 'x'.repeat(3 * COMMENT_CAP + 1) }, 'artifact: size'],
    [{ post: 'skip\n' }, 'artifact: flag'],
    [{ verdict: null }, 'artifact: missing file'],
    [{ baseLine: 'BASE: unknown' }, 'artifact: verdict'],
  ];
  for (const [change, reason] of failures) {
    const result = await check(guide(), change);
    assertNoVerdict(result, reason);
    // The job is red, and nothing of the artifact is posted: no verdict, no finding, no base.
    for (const word of ['VERDICT: PASS', 'the guard is missing', 'a typo in the guide', 'BASE:', POST_TOKEN]) {
      assert.equal(result.posted.includes(word), false, `${reason}: ${word} was posted`);
    }
    // main's ledger counts the review at the cost the review job wrote: 1.25 USD, on its account.
    const tally = tallyOf(result.posted);
    assert.equal(tally.globalDaily, 125, reason);
    assert.deepEqual(tally.accounts.get('BH1'), { daily: 125, total: 125 }, reason);
    assert.deepEqual(tally.accounts.get('BH2'), { daily: 0, total: 0 }, reason);
  }
  // The cost is the one of the record, whatever it is, on the account and the model of the record.
  const sonnet = 'account BH2, credit API credit (Team), model claude-sonnet-5-5';
  const other = await check(guide(), { account: `${sonnet}, cost_usd 0.40, VERDICT: PASS`, findings: 'High: x' });
  assertNoVerdict(other, 'artifact: verdict', '0.40', sonnet);
  assert.deepEqual(tallyOf(other.posted).accounts.get('BH2'), { daily: 40, total: 40 });
  // The record of a paid line that is not a verdict is read the same way.
  const format = await check(guide(), { verdictLine: 'NO VERDICT (format)', findings: '', comment: 'not the comment main builds' });
  assertNoVerdict(format, 'artifact: comment');
  // A failed check never asks GitHub for the head.
  const fx = guide();
  await check(fx, { findings: 'High: x' });
  assert.equal(fx.calls.length, 0);
});

test('a missing or unreadable cost is charged at the per-review maximum: the entry has no account line', async () => {
  const linked = ({ out, root }) => {
    const target = path.join(root, 'elsewhere.txt');
    fs.writeFileSync(target, fs.readFileSync(path.join(out, 'summary.txt')));
    fs.rmSync(path.join(out, 'summary.txt'));
    fs.symlinkSync(target, path.join(out, 'summary.txt'));
  };
  const good = `${BH1}, cost_usd 1.25, VERDICT: PASS`;
  const unreadable = [
    ['no record', { summary: null }],
    ['an empty record', { summary: '' }],
    ['two lines', { summary: `${good}\n${good}\n` }],
    ['a second line', { summary: `${good}\nBASE: ${BASE}\n` }],
    ['a cost of zero that main would not write for this account', { summary: 'account none, credit none, model none, cost_usd 0, VERDICT: PASS\n' }],
    ['an account that is not main\'s', { summary: 'account XX9, credit API credit (Team), model claude-opus-5-5, cost_usd 0, VERDICT: PASS\n' }],
    ['a model that is not a review model', { summary: 'account BH1, credit API credit (Team), model some-model, cost_usd 0, VERDICT: PASS\n' }],
    ['a cost main does not write', { summary: `${BH1}, cost_usd 0.5, VERDICT: PASS\n` }],
    ['a negative cost', { summary: `${BH1}, cost_usd -5, VERDICT: PASS\n` }],
    ['no cost', { summary: `${BH1}, cost_usd , VERDICT: PASS\n` }],
    ['text after the cost', { summary: `${BH1}, cost_usd 0 @someone, VERDICT: PASS\n` }],
    ['a line that is not a verdict line of the runner', { summary: `${BH1}, cost_usd 0, NO VERDICT (paused)\n` }],
    ['no verdict line', { summary: `${BH1}, cost_usd 0\n` }],
    ['bytes that are not text', { summary: Buffer.from([0x63, 0xe9, 0x0a]) }],
    ['a record over its size', { summary: `${good}${' '.repeat(2000)}\n` }],
    ['a link', {}, { arrange: linked }],
    ['no table of main', {}, { table: { ok: false, reason: 'unreadable' } }],
  ];
  for (const [label, change, extra = {}] of unreadable) {
    // The artifact fails a check of its own, so the entry is all that is posted.
    const result = await check(guide(), { findings: 'High: x', ...change }, extra);
    assert.equal(result.code, 1, label);
    assert.equal(result.posted, ledgerEntry(result.head, null), label);
    // No account line: main's ledger counts 5.00 USD, the most one review can cost, on every account.
    const tally = tallyOf(result.posted);
    assert.equal(tally.globalDaily, 500, label);
    assert.deepEqual(tally.accounts.get('BH1'), { daily: 500, total: 500 }, label);
    assert.deepEqual(tally.accounts.get('BH2'), { daily: 500, total: 500 }, label);
  }
  // No artifact folder at all: the review was paid for, so it is still charged.
  const noFolder = await check(guide(), {}, { env: { CI_REVIEWER_OUT: undefined }, noArtifact: true });
  assert.equal(noFolder.stdout, 'NO VERDICT (bad input)\n');
  assert.equal(noFolder.code, 1);
  assert.equal(noFolder.posted, ledgerEntry(noFolder.head, null));
  const emptyFolder = await check(guide(), {}, { noArtifact: true });
  assert.equal(emptyFolder.stdout, 'NO VERDICT (artifact: missing file)\n');
  assert.equal(emptyFolder.posted, ledgerEntry(emptyFolder.head, null));
  // The control: with a whole record the same failed check is charged at its own cost.
  assert.equal(tallyOf((await check(guide(), { findings: 'High: x' })).posted).globalDaily, 125);
  // A record with no line end is the same record.
  assertNoVerdict(await check(guide(), { findings: 'High: x', summary: good }), 'artifact: verdict');
  // A record over 1 KB is not read at all, not even a line main could have
  // written: here the credit of the table has a name of 1,100 letters.
  const long = table();
  long.accounts[0].credits[0].name = 'C'.repeat(1100);
  const longAccount = `account BH1, credit ${'C'.repeat(1100)}, model claude-opus-5-5`;
  const oversize = await check(guide(), { account: `${longAccount}, cost_usd 1.25, VERDICT: PASS`, findings: 'High: x' }, { table: long });
  assert.equal(oversize.stdout, 'NO VERDICT (artifact: verdict)\n');
  assert.equal(oversize.posted, ledgerEntry(oversize.head, null));
  // The control: the same table with a name that fits is read.
  long.accounts[0].credits[0].name = 'C'.repeat(900);
  const fitsAccount = `account BH1, credit ${'C'.repeat(900)}, model claude-opus-5-5`;
  const fits = await check(guide(), { account: `${fitsAccount}, cost_usd 1.25, VERDICT: PASS`, findings: 'High: x' }, { table: long });
  assert.equal(fits.posted, ledgerEntry(fits.head, '1.25', fitsAccount));
});

test('the ledger entry is scanned like any text this job posts: an entry that holds a value of the job is posted bare', async () => {
  // The entry is words of main's table and a number. If one of those words is
  // a value this job must not print, the entry falls back to the bare line.
  const env = { SOME_TOKEN: 'API credit (Team)' };
  const result = await check(guide(), { comment: 'not the comment main builds' }, { env });
  assert.equal(result.code, 1);
  assert.equal(result.posted, ledgerEntry(result.head, null));
  // Without that value in the job the same artifact gets its cost written down.
  assertNoVerdict(await check(guide(), { comment: 'not the comment main builds' }), 'artifact: comment');
});

// R3-2 of the scripts review at bbbbd77: a redacted review was counted at
// 5.00 USD whatever its cost. The runner now keeps its cost record through a
// redaction, and this job reads that record and nothing else of the artifact.
test('redacted: only the cost record is read; the entry holds that cost and the fixed line, or is bare without one; the job is red', async () => {
  const redactedEntry = (head, cost, account = BH1) =>
    `CI review NO VERDICT (redacted) at ${head.slice(0, 7)}\n\nNO VERDICT (redacted)\nHEAD: ${head}\n${account}, cost_usd ${cost}, NO VERDICT (redacted)\n`;
  const bare = (head) => `CI review NO VERDICT (redacted) at ${head.slice(0, 7)}\n`;
  const redactedEnv = { env: { CI_REVIEWER_COMMENT: 'redacted' } };
  // What the runner leaves after a redaction: the flag, and the record of the cost with the fixed line.
  const kept = { verdict: null, comment: null, post: 'redacted\n', summary: `${BH1}, cost_usd 9.84, NO VERDICT (redacted)\n` };

  const fx = guide();
  const result = await check(fx, kept, redactedEnv);
  assert.equal(result.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(result.code, 1);
  assert.equal(result.posted, redactedEntry(fx.head, '9.84'));
  // The ledger counts that cost on its account, not the 5.00 USD of the bare line on every account.
  const tally = tallyOf(result.posted);
  assert.equal(tally.globalDaily, 984);
  assert.deepEqual(tally.accounts.get('BH1'), { daily: 984, total: 984 });
  assert.deepEqual(tally.accounts.get('BH2'), { daily: 0, total: 0 });
  // The head is not read for a redacted review.
  assert.equal(fx.calls.length, 0);

  // Nothing else of the artifact is read: an artifact that says PASS posts its cost and no word of its verdict.
  const withFiles = await check(guide(), {}, redactedEnv);
  assert.equal(withFiles.code, 1);
  assert.equal(withFiles.posted, redactedEntry(withFiles.head, '1.25'));
  for (const word of ['VERDICT: PASS', 'a typo in the guide', 'BASE:']) {
    assert.equal(withFiles.posted.includes(word), false, word);
  }

  // The runner left no cost (its process was gone, and the Review step removed its files), or there is
  // no artifact at all: the bare line, which the ledger counts at the most one review can cost.
  const noRecord = await check(guide(), { ...kept, summary: null }, redactedEnv);
  assert.equal(noRecord.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(noRecord.code, 1);
  assert.equal(noRecord.posted, bare(noRecord.head));
  assert.equal(tallyOf(noRecord.posted).globalDaily, 500);
  const none = await check(guide(), {}, { ...redactedEnv, noArtifact: true });
  assert.equal(none.posted, bare(none.head));
  const noFolder = await check(guide(), {}, { env: { CI_REVIEWER_COMMENT: 'redacted', CI_REVIEWER_OUT: undefined }, noArtifact: true });
  assert.equal(noFolder.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(noFolder.posted, bare(noFolder.head));

  // A record main could not have written is not read as a number.
  for (const summary of [
    `${BH1}, cost_usd 9.84 and a note, NO VERDICT (redacted)\n`,
    `${BH1}, cost_usd 9.84, NO VERDICT (redacted) now\n`,
    `${BH1}, cost_usd 9.84, NO VERDICT (stale head)\n`,
    'account XX9, credit API credit (Team), model claude-opus-5-5, cost_usd 0, NO VERDICT (redacted)\n',
  ]) {
    const odd = await check(guide(), { ...kept, summary }, redactedEnv);
    assert.equal(odd.posted, bare(odd.head), summary);
  }
  // The entry is scanned like any text this job posts: one that holds a value of the job is posted bare.
  const valued = await check(guide(), kept, { env: { CI_REVIEWER_COMMENT: 'redacted', SOME_TOKEN: 'API credit (Team)' } });
  assert.equal(valued.posted, bare(valued.head));
});

test('a record that a redaction kept is read like any record when the flag still says post', async () => {
  // The runner writes the record before the flag. A run stopped between the
  // two leaves the flag of the paid line written before it: post. Its check
  // fails, and the entry carries the cost of the record.
  const result = await check(guide(), { verdict: null, comment: null, summary: `${BH1}, cost_usd 9.84, NO VERDICT (redacted)\n` });
  assertNoVerdict(result, 'artifact: missing file', '9.84');
});

test('a bad input posts nothing', async () => {
  // No word that stands for a paid review, or no pull request or head to post
  // for: there is nothing to record and no place to record it.
  const cases = [
    { env: { CI_REVIEWER_COMMENT: 'skip' } },
    { env: { CI_REVIEWER_COMMENT: undefined } },
    { env: { CI_REVIEWER_COMMENT: 'POST' } },
    { env: { CI_REVIEWER_PR: 'seven' } },
    { env: { CI_REVIEWER_PR: '0' } },
    { head: 'main' },
    { head: 'A'.repeat(40) },
  ];
  for (const extra of cases) {
    assertNothing(await check(guide(), {}, extra), 'bad input');
  }
  // The redacted line needs a head too.
  assertNothing(await check(guide(), {}, { env: { CI_REVIEWER_COMMENT: 'redacted' }, head: 'main' }), 'bad input');
});

test('the output folder is this job\'s own: a file left there, or the artifact\'s own comment, is never posted', async () => {
  // A comment file from somewhere else is never what is posted: when the check
  // fails, the file holds the ledger entry and nothing of what was left there.
  const stale = ({ postOut }) => {
    fs.mkdirSync(postOut, { recursive: true });
    fs.writeFileSync(path.join(postOut, 'comment.txt'), 'VERDICT: PASS\n');
  };
  assertNoVerdict(await check(guide(), { findings: 'High: x' }, { arrange: stale }), 'artifact: verdict');
  // And when the run stands for no paid review, the file is removed.
  assertNothing(await check(guide(), {}, { arrange: stale, env: { CI_REVIEWER_COMMENT: 'skip' } }), 'bad input');
  // The artifact folder cannot be the output folder.
  const fx = guide();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-post-same-')));
  try {
    const out = path.join(root, 'artifact');
    artifact(out, fx.head);
    const chunks = [];
    const env = {
      GITHUB_REPOSITORY: REPO,
      CI_REVIEWER_PR: String(PR),
      CI_REVIEWER_HEAD: fx.head,
      CI_REVIEWER_COMMENT: 'post',
      CI_REVIEWER_OUT: out,
      CI_REVIEWER_POST_OUT: path.join(out, '.'),
      CI_REVIEWER_GITHUB_TOKEN: POST_TOKEN,
    };
    const code = await runPostCheck({ env, stdout: { write: (text) => chunks.push(text) }, fetch: fx.fetch, table: table() });
    assert.equal(code, 1);
    assert.equal(chunks.join(''), 'NO VERDICT (bad input)\n');
    // The artifact is untouched, and nothing was read.
    assert.equal(fs.existsSync(path.join(out, 'comment.txt')), true);
    assert.equal(fx.calls.length, 0);
    const missing = await runPostCheck({ env: { ...env, CI_REVIEWER_POST_OUT: undefined }, stdout: { write: (text) => chunks.push(text) }, fetch: fx.fetch, table: table() });
    assert.equal(missing, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a failed check never asks for the head: nothing of a bad artifact reaches the API', async () => {
  const fx = guide();
  assertNoVerdict(await check(fx, { findings: 'High: x' }), 'artifact: verdict');
  assert.equal(fx.calls.length, 0);
});
