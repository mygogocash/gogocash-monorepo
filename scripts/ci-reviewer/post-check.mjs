/**
 * The post job's re-check. The review job hands over an artifact that holds
 * model text. This job holds the token that can write to the pull request, so
 * it trusts nothing in that artifact: it reads the files again with main's
 * parser, secret scan and size cap, builds the comment itself, and reads the
 * head of the pull request once more.
 *
 * - A failed check posts no verdict and no text of the artifact.
 * - A head that moved posts no verdict either.
 * - The review was paid for in both cases, and the comments are the spend
 *   ledger. So one NO VERDICT line is still posted, in main's own words, with
 *   the cost of the review. A cost that is missing or cannot be read is not
 *   read as zero: the line then has no account line, and the ledger counts it
 *   at the most one review can cost.
 * - A review the review job redacted is read for its cost record alone, and
 *   gets the same kind of line, NO VERDICT (redacted), with that cost.
 * - This module only reads. It writes the text to post to a file, and the
 *   job's own step posts that file.
 */

import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadTable, summaryLine } from './accounts.mjs';
import { sensitiveEnvValues } from './credentials.mjs';
import { createReader } from './pr-data.mjs';
import { scanTexts } from './secret-scan.mjs';
import { REVIEW_MODELS } from './sdk-options.mjs';
import { COMMENT_CAP, formatComment, parseModelVerdict } from './verdict.mjs';

const HEX = /^[0-9a-f]{40}$/;
const PULL = /^[1-9][0-9]{0,9}$/;
/**
 * The lines the runner posts after a model call, and no other: a verdict, or
 * NO VERDICT with one of its own reasons. The last reason is one word from the
 * SDK, of the shape the runner lets through.
 */
const VERDICT = /^(?:VERDICT: PASS|VERDICT: FAIL|NO VERDICT \((?:budget|cap|format|model|incomplete: counts|error: [A-Za-z0-9_.-]{1,64})\))$/;
/** A cost as the runner writes it: dollars, or dollars and two digits of cents. */
const MONEY = /^(0|[1-9][0-9]{0,6})(?:\.([0-9]{2}))?$/;
/** A UTF-16 unit is at most three bytes of UTF-8, so a comment under the cap is under this many bytes. */
const COMMENT_BYTES = 3 * COMMENT_CAP;
/** The verdict file holds the findings as the model wrote them: at most 100,000 units, and four short lines. */
const VERDICT_BYTES = 3 * 100000 + 4096;
const FLAG_BYTES = 16;
/** The cost record is one short line: an account, a credit, a model, a cost and a verdict line. */
const SUMMARY_BYTES = 1024;
/** The line of a review whose verdict is not posted because a check of this job failed. */
const POST_CHECK_LINE = 'NO VERDICT (post check)';
/** The line of a review whose verdict the review job redacted. Its cost record keeps this line too. */
const REDACTED_LINE = 'NO VERDICT (redacted)';

class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/** Every reason is a fixed word of this file. No text of the artifact is ever in one. */
function refuse(reason) {
  throw new Refused(reason);
}

function readEnv(env, name) {
  if (!env || typeof name !== 'string') return undefined;
  const desc = Object.getOwnPropertyDescriptor(env, name);
  if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) return undefined;
  return desc.value;
}

/** The bytes of one file of the artifact. A link is not followed, and a file over its cap is not read. */
function readArtifact(dir, name, cap) {
  let fd;
  try {
    fd = fs.openSync(path.join(dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    return refuse('artifact: missing file');
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return refuse('artifact: missing file');
    if (stat.size > cap) return refuse('artifact: size');
    const bytes = Buffer.alloc(stat.size);
    let done = 0;
    while (done < bytes.length) {
      const got = fs.readSync(fd, bytes, done, bytes.length - done, done);
      if (got === 0) return refuse('artifact: missing file');
      done += got;
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function asText(bytes) {
  if (!isUtf8(bytes)) return refuse('artifact: text');
  return bytes.toString('utf8');
}

/**
 * The account line, read against main's own account table. Every word of it
 * must be one main could have written: a label and a credit of the table, a
 * review model, a cost, and the verdict line again. No free text of the
 * artifact is accepted in it.
 */
function readAccountLine(line, verdictLine, table) {
  if (!table?.ok || !Array.isArray(table.accounts)) return refuse('artifact: account');
  for (const account of table.accounts) {
    if (typeof account?.label !== 'string' || !Array.isArray(account.credits)) continue;
    for (const credit of account.credits) {
      if (typeof credit?.name !== 'string') continue;
      for (const model of REVIEW_MODELS) {
        const start = `account ${account.label}, credit ${credit.name}, model ${model}, cost_usd `;
        const tail = `, ${verdictLine}`;
        if (!line.startsWith(start) || !line.endsWith(tail) || line.length < start.length + tail.length) continue;
        const money = MONEY.exec(line.slice(start.length, line.length - tail.length));
        if (!money) continue;
        const costCents = Number(money[1]) * 100 + Number(money[2] ?? '0');
        const named = { label: account.label, credit: credit.name, model, costCents };
        // The line must be the one main's own formatter writes for these values.
        if (summaryLine({ ...named, verdict: verdictLine }) === line) return named;
      }
    }
  }
  return refuse('artifact: account');
}

/**
 * The artifact, checked. It returns the comment this job built itself, and
 * what it needs to write another line for the same review.
 */
function checkArtifact(dir, head, env, table) {
  if (asText(readArtifact(dir, 'post.txt', FLAG_BYTES)).trim() !== 'post') return refuse('artifact: flag');
  const verdictText = asText(readArtifact(dir, 'verdict.txt', VERDICT_BYTES));
  const comment = asText(readArtifact(dir, 'comment.txt', COMMENT_BYTES));
  // The size cap, on the text as it would be posted.
  if (comment.length > COMMENT_CAP) return refuse('artifact: size');

  // The verdict file: the verdict, the head, the account line, the base, then the findings.
  if (!verdictText.endsWith('\n')) return refuse('artifact: verdict');
  const lines = verdictText.slice(0, -1).split('\n');
  const [verdictLine, headLine, accountLine, baseLine] = lines;
  if (lines.length < 4 || !VERDICT.test(verdictLine)) return refuse('artifact: verdict');
  // The artifact must be the review of the head this run was started for.
  if (headLine !== `HEAD: ${head}`) return refuse('artifact: head');
  if (typeof baseLine !== 'string' || !baseLine.startsWith('BASE: ') || !HEX.test(baseLine.slice(6))) {
    return refuse('artifact: verdict');
  }
  const named = readAccountLine(accountLine, verdictLine, table);
  const findings = lines.slice(4).join('\n');

  // main's parser again, on the verdict and the findings. A PASS must still be a PASS under its net.
  const parsed = parseModelVerdict(`${verdictLine}\n${headLine}\n${findings}`, head);
  if (!parsed.ok) return refuse('artifact: verdict');
  if (verdictLine.startsWith('VERDICT: ') && parsed.verdict !== verdictLine) return refuse('artifact: verdict');

  // The comment is built here, by main's formatter. The file in the artifact must be that text.
  // A cut can leave half of a surrogate pair, which a file holds as a replacement character.
  const built = formatComment({ verdictLine, head, accountLine: `${accountLine}\n${baseLine}`, findings }).toWellFormed();
  if (built !== comment) return refuse('artifact: comment');

  // The secret scan again, with the values this job itself holds.
  if (scanTexts([verdictText, built], sensitiveEnvValues(env))) return refuse('artifact: secret shape');
  return { comment: built, verdictLine, named, baseLine };
}

/** A NO VERDICT comment for a review whose verdict is not posted. It keeps the cost and names what was covered. */
function noVerdictComment(reason, head, checked) {
  const verdictLine = `NO VERDICT (${reason})`;
  const accountLine = summaryLine({ ...checked.named, verdict: verdictLine });
  return formatComment({ verdictLine, head, accountLine: `${accountLine}\n${checked.baseLine}`, findings: '' });
}

/**
 * The cost the review job wrote for this review: `summary.txt`, one line. It
 * is read on its own, so a verdict file that fails a check does not take the
 * cost with it. It refuses when the file is missing, is over its size, or
 * when its line is not one main could have written for an account of main's
 * table: a cost that cannot be read is never read as a number.
 */
function readCostRecord(dir, table) {
  const text = asText(readArtifact(dir, 'summary.txt', SUMMARY_BYTES));
  // The runner writes one line and its line end. A second line fails the checks below.
  const line = text.endsWith('\n') ? text.slice(0, -1) : text;
  // The verdict line ends the record. It must be one of the lines the runner
  // posts, or the fixed line of the record a redaction keeps.
  const at = Math.max(line.lastIndexOf(', VERDICT: '), line.lastIndexOf(', NO VERDICT ('));
  const verdictLine = line.slice(at + 2);
  if (!VERDICT.test(verdictLine) && verdictLine !== REDACTED_LINE) return refuse('artifact: account');
  return readAccountLine(line, verdictLine, table);
}

/**
 * The ledger entry of a review whose verdict is not posted: a check failed,
 * or the review job redacted it. It holds main's own words, `verdictLine`
 * and the cost, and nothing else of the artifact: no verdict, no finding, no
 * base. Without a readable cost it is the bare line, which the ledger counts
 * at the most one review can cost, on every account.
 */
function ledgerEntry(dir, head, env, table, verdictLine = POST_CHECK_LINE) {
  const bare = `CI review ${verdictLine} at ${head.slice(0, 7)}\n`;
  try {
    const named = readCostRecord(dir, table);
    const entry = formatComment({
      verdictLine,
      head,
      accountLine: summaryLine({ ...named, verdict: verdictLine }),
      findings: '',
    });
    // Words of main's table and a number. It is scanned like any text this job posts.
    return scanTexts([entry], sensitiveEnvValues(env)) ? bare : entry;
  } catch {
    return bare;
  }
}

/**
 * What the post job does: { line, comment, exitCode }. `comment` is the text
 * to post, or null to post nothing.
 */
async function recheck(input, deps = {}) {
  const { mode, dir, repo, pr, head, token, env } = input;
  // True once this run is known to stand for a review that was paid for: it
  // has a pull request to post to, a head to name, and the word post.
  let paid = false;
  let table = null;
  try {
    const number = String(pr ?? '');
    if (typeof head !== 'string' || !HEX.test(head) || !PULL.test(number)) refuse('bad input');
    if (mode === 'redacted') {
      // The review job found a secret shape in its own verdict. Only the cost
      // record is read, by the same rules as for a failed check: the entry is
      // the redacted line with that cost, or the bare redacted line.
      return {
        line: REDACTED_LINE,
        comment: ledgerEntry(dir, head, env, deps.table ?? loadTable(), REDACTED_LINE),
        exitCode: 1,
      };
    }
    if (mode !== 'post') refuse('bad input');
    paid = true;
    table = deps.table ?? loadTable();
    if (typeof dir !== 'string' || dir.length === 0) refuse('bad input');
    const checked = checkArtifact(dir, head, env, table);

    // The stale-head rule: the verdict is posted only while the pull request's head is the reviewed head.
    let current = null;
    try {
      const pull = await createReader({ repo, token, fetch: deps.fetch }).pull(number);
      current = pull.head;
    } catch {
      current = null;
    }
    if (current === null) {
      return { line: 'NO VERDICT (head not confirmed)', comment: noVerdictComment('head not confirmed', head, checked), exitCode: 0 };
    }
    if (current !== head) {
      return { line: 'NO VERDICT (stale head)', comment: noVerdictComment('stale head', head, checked), exitCode: 0 };
    }
    return { line: checked.verdictLine, comment: checked.comment, exitCode: 0 };
  } catch (error) {
    const reason = error instanceof Refused ? error.reason : 'error: post check';
    // A failed check posts no verdict and no text of the artifact, and the job
    // is red. A review that was paid for still gets its ledger entry.
    return { line: `NO VERDICT (${reason})`, comment: paid ? ledgerEntry(dir, head, env, table) : null, exitCode: 1 };
  }
}

function sameFolder(left, right) {
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
}

/**
 * The command of the post job. It prints one line. `comment.txt` exists in
 * CI_REVIEWER_POST_OUT only when there is a text to post.
 */
export async function runPostCheck(deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const dir = readEnv(env, 'CI_REVIEWER_OUT');
  const postOut = readEnv(env, 'CI_REVIEWER_POST_OUT');
  // The output folder is this job's own. A file left there, or the artifact's own comment, is never posted.
  if (typeof postOut !== 'string' || postOut.length === 0 || (typeof dir === 'string' && dir.length > 0 && sameFolder(dir, postOut))) {
    stdout.write('NO VERDICT (bad input)\n');
    return 1;
  }
  const target = path.join(postOut, 'comment.txt');
  try {
    fs.rmSync(target, { force: true });
  } catch {
    stdout.write('NO VERDICT (error: post check)\n');
    return 1;
  }
  const result = await recheck(
    {
      mode: readEnv(env, 'CI_REVIEWER_COMMENT'),
      dir,
      repo: readEnv(env, 'GITHUB_REPOSITORY'),
      pr: readEnv(env, 'CI_REVIEWER_PR'),
      head: readEnv(env, 'CI_REVIEWER_HEAD'),
      token: readEnv(env, 'CI_REVIEWER_GITHUB_TOKEN'),
      env,
    },
    { fetch: deps.fetch, table: deps.table },
  );
  if (result.comment !== null) {
    try {
      fs.mkdirSync(postOut, { recursive: true });
      fs.writeFileSync(target, result.comment, { mode: 0o600 });
    } catch {
      stdout.write('NO VERDICT (error: post check)\n');
      return 1;
    }
  }
  stdout.write(`${result.line}\n`);
  return result.exitCode;
}

function isDirectRun() {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runPostCheck({ env: process.env, stdout: process.stdout })
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stdout.write('NO VERDICT (error: post check)\n');
      process.exitCode = 1;
    });
}
