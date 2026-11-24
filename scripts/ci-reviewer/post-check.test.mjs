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
    return { code, stdout: chunks.join(''), posted, parts, artifactComment: parts ? formatComment(parts) : null };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** A failed check: one line, nothing to post, and a red job. */
function assertNothing(result, reason) {
  assert.equal(result.stdout, `NO VERDICT (${reason})\n`);
  assert.equal(result.posted, null);
  assert.equal(result.code, 1);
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
  assertNothing(await check(fx, { comment: over }), 'artifact: size');
  // A file that is far over is not read at all.
  assertNothing(await check(guide(), { comment: 'x'.repeat(3 * COMMENT_CAP + 1) }), 'artifact: size');
  assertNothing(await check(guide(), { verdict: 'x'.repeat(400000) }), 'artifact: size');
  // At the cap, the comment main builds is posted: long findings are cut by main's formatter, inside the block.
  const long = guide();
  const full = await check(long, { findings: `Low: ${'y'.repeat(70000)}` });
  assert.equal(full.stdout, 'VERDICT: PASS\n');
  assert.equal(full.posted.length, COMMENT_CAP);
  assert.equal(fx.calls.length, 0);
});

test('the parser again: a PASS that main\'s net reads as a FAIL is not posted', async () => {
  // The files agree with each other. Only the parser can tell.
  for (const findings of ['High: the guard is missing', 'Low: ok\nMedium: a broken contract', '| Critical | the key is logged |']) {
    assertNothing(await check(guide(), { findings }), 'artifact: verdict');
  }
  // A verdict line that is not one of the runner's.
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
    assertNothing(await check(guide(), { verdictLine, findings: '' }), 'artifact: verdict');
  }
  // The base line must be a commit SHA.
  for (const baseLine of ['BASE: unknown', 'BASE: main', `BASE: ${BASE} and more`, `base: ${BASE}`, 'Low: a finding']) {
    assertNothing(await check(guide(), { baseLine }), 'artifact: verdict');
  }
  assertNothing(await check(guide(), { verdict: 'VERDICT: PASS\n' }), 'artifact: verdict');
  const fx = guide();
  assertNothing(await check(fx, { verdict: `VERDICT: PASS\nHEAD: ${fx.head}\n${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}` }), 'artifact: verdict');
});

test('the secret scan again: a comment with a secret shape, or with a value this job holds, is not posted', async () => {
  const shapes = [
    built('gh' + 'p_', '0123456789abcdef0123'),
    built('sk-' + 'ant-', 'example'),
    built('-----', 'BEGIN PRIVATE KEY-----'),
  ];
  for (const shape of shapes) {
    assertNothing(await check(guide(), { findings: `Low: see ${shape}` }), 'artifact: secret shape');
  }
  // The write token of this job itself, and any other credential in its environment.
  assertNothing(await check(guide(), { findings: `Low: ${POST_TOKEN}` }), 'artifact: secret shape');
  const env = { DEPOT_TOKEN: 'depot-post-job-value-01' };
  assertNothing(await check(guide(), { findings: 'Low: depot-post-job-value-01' }, { env }), 'artifact: secret shape');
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
    assertNothing(await check(guide(), { comment }, { head: fx.head }), 'artifact: comment');
  }
});

test('the artifact must be the review of the head this run was started for', async () => {
  const fx = guide();
  // A whole and consistent artifact, of another head.
  assertNothing(await check(fx, { head: MOVED }), 'artifact: head');
  assertNothing(await check(guide(), { verdict: `VERDICT: PASS\nHEAD: unknown\n${BH1}, cost_usd 1.25, VERDICT: PASS\nBASE: ${BASE}\n` }), 'artifact: head');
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
    // the verdict of the line is not the verdict of the file
    `${BH1}, cost_usd 1.25, VERDICT: FAIL`,
    `${BH1}, cost_usd 1.25`,
    `<img src=x> ${BH1}, cost_usd 1.25, VERDICT: PASS`,
    '',
  ];
  for (const account of bad) {
    assertNothing(await check(guide(), { account }), 'artifact: account');
  }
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
  assertNothing(await check(guide(), { account: 'account TEAM9, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS' }, { table: undefined }), 'artifact: account');
  // Without main's table there is nothing to read the line against.
  assertNothing(await check(guide(), {}, { table: { ok: false, reason: 'unreadable' } }), 'artifact: account');
});

test('the artifact must say post, and each of its files must be a plain file of text', async () => {
  for (const post of ['skip\n', 'redacted\n', 'POST\n', 'post now\n', '']) {
    assertNothing(await check(guide(), { post }), 'artifact: flag');
  }
  // The flag is one short word: a longer file is not read.
  assertNothing(await check(guide(), { post: `post${' '.repeat(20)}\n` }), 'artifact: size');
  for (const missing of ['verdict', 'comment', 'post']) {
    assertNothing(await check(guide(), { [missing]: null }), 'artifact: missing file');
  }
  // A link is not followed: it could lead to a file of this job.
  const linked = (name) => ({ out, root }) => {
    const target = path.join(root, 'elsewhere.txt');
    fs.writeFileSync(target, fs.readFileSync(path.join(out, name)));
    fs.rmSync(path.join(out, name));
    fs.symlinkSync(target, path.join(out, name));
  };
  for (const name of ['verdict.txt', 'comment.txt', 'post.txt']) {
    assertNothing(await check(guide(), {}, { arrange: linked(name) }), 'artifact: missing file');
  }
  const folder = ({ out }) => {
    fs.rmSync(path.join(out, 'comment.txt'));
    fs.mkdirSync(path.join(out, 'comment.txt'));
  };
  assertNothing(await check(guide(), {}, { arrange: folder }), 'artifact: missing file');
  // Bytes that are not UTF-8.
  const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  assertNothing(await check(guide(), { comment: latin }), 'artifact: text');
  assertNothing(await check(guide(), { verdict: latin }), 'artifact: text');
  assertNothing(await check(guide(), { post: Buffer.from([0xff, 0x0a]) }), 'artifact: text');
});

test('redacted: the fixed line is posted, nothing of the artifact is read, and the job is red', async () => {
  const fx = guide();
  const result = await check(fx, {}, { env: { CI_REVIEWER_COMMENT: 'redacted' }, noArtifact: true });
  assert.equal(result.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(result.code, 1);
  assert.equal(result.posted, `CI review NO VERDICT (redacted) at ${fx.head.slice(0, 7)}\n`);
  assert.equal(fx.calls.length, 0);
  // Even with an artifact that says PASS: it is not read.
  const withFiles = await check(guide(), {}, { env: { CI_REVIEWER_COMMENT: 'redacted' } });
  assert.equal(withFiles.posted.includes('VERDICT: PASS'), false);
  assert.equal(withFiles.code, 1);
});

test('a bad input posts nothing', async () => {
  const cases = [
    { env: { CI_REVIEWER_COMMENT: 'skip' } },
    { env: { CI_REVIEWER_COMMENT: undefined } },
    { env: { CI_REVIEWER_COMMENT: 'POST' } },
    { env: { CI_REVIEWER_PR: 'seven' } },
    { env: { CI_REVIEWER_PR: '0' } },
    { env: { CI_REVIEWER_OUT: undefined } },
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
  // A comment file from somewhere else is removed when the check fails.
  const stale = ({ postOut }) => {
    fs.mkdirSync(postOut, { recursive: true });
    fs.writeFileSync(path.join(postOut, 'comment.txt'), 'VERDICT: PASS\n');
  };
  assertNothing(await check(guide(), { findings: 'High: x' }, { arrange: stale }), 'artifact: verdict');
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
  assertNothing(await check(fx, { findings: 'High: x' }), 'artifact: verdict');
  assert.equal(fx.calls.length, 0);
});
