/**
 * CI reviewer runner. One attempt, in main's code. The pull request is data:
 * it is read through the GitHub API by SHA, and nothing of it is checked out
 * or run. The model is handed text and returns text. Every stop before the
 * model call is one NO VERDICT line, and nothing is spent.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  classifyAccounts,
  loadTable,
  selectAccount,
  summaryLine,
  tallyLedger,
  usdToCents,
} from './accounts.mjs';
import {
  credentials as defaultCredentials,
  federationConfigured,
  oidcRequestPresent,
  sensitiveEnvValues,
  skippedEnvNames,
} from './credentials.mjs';
import { decidePaths, loadMainTools, scanDescription, scanHeadBlobs } from './eligibility.mjs';
import { checkCounts, createReader, isInsideRepository, readPullRequest } from './pr-data.mjs';
import { buildPrompt, diffInPrompt, newBoundary, renderBrief } from './prompt.mjs';
import { scanTexts } from './secret-scan.mjs';
import {
  buildSdkOptions,
  chooseModel,
  modelCaps,
  planSdkInstall,
  sdkInstallIsPinned,
} from './sdk-options.mjs';
import { formatComment, parseModelVerdict, renderVerdict } from './verdict.mjs';

const HEX = /^[0-9a-f]{40}$/;
const OUTPUT_CAP = 100000;
/** What an SDK error name or result subtype may look like in a public line. */
const PUBLIC_WORD = /^[A-Za-z0-9_.-]{1,64}$/;
/** A line of the pull request read: fixed lower-case words of pr-data.mjs. */
const READ_LINE = /^NO VERDICT \([a-z]+(?::? [a-z]+){0,5}\)$/;
/** Only a pull request into this branch is reviewed. */
const BASE_BRANCH = 'main';
/**
 * Everything before the model call must end within 5 minutes: the read of the
 * pull request and of the head blobs. A pull request under the caps needs
 * seconds. The limit stops every request in flight.
 */
const DATA_TIMEOUT_MS = 5 * 60 * 1000;
/** The install of the pinned SDK may take 3 minutes. */
const INSTALL_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * The whole run must end within 24 minutes. Its own limits add up to 20: 5
 * for the read, 3 for the install and 12 for the model call on Opus. This one
 * is for a step that never answers in a way none of those limits sees. The
 * job's own limit is 30 minutes, and a job that reaches it writes nothing.
 */
const OVERALL_TIMEOUT_MS = 24 * 60 * 1000;
/** After its files are written the process may take this long to end by itself. */
const EXIT_GRACE_MS = 2000;
/**
 * The mark that the model call has started, in CI_REVIEWER_OUT. From this
 * file on, the review may have been paid for. A run that ends without a
 * decision of its own is then billed at the most one review can cost: by this
 * file's last catch, and by the job's step when the process itself is gone.
 */
const STARTED_MARK = 'call-started';
/** What the deadline answers. It is no decision, so it is compared by identity. */
const EXPIRED = Symbol('expired');
/** The verdict line of the cost record that a redaction keeps. */
const REDACTED_LINE = 'NO VERDICT (redacted)';

function readEnv(env, name) {
  if (!env || typeof name !== 'string') return undefined;
  const desc = Object.getOwnPropertyDescriptor(env, name);
  if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) return undefined;
  return desc.value;
}

function existingReal(item) {
  if (typeof item !== 'string' || item.length === 0) return null;
  try {
    return fs.realpathSync(item);
  } catch {
    return null;
  }
}

function defaultSpawn(spec) {
  const run = spawnSync(spec.command, spec.args ?? [], {
    cwd: spec.cwd,
    env: spec.env,
    timeout: spec.timeout,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: run.status,
    signal: run.signal,
    stdout: run.stdout ?? '',
    stderr: run.stderr ?? '',
  };
}

function final(line, extra = {}) {
  return {
    line,
    post: extra.post ?? 'skip',
    label: extra.label ?? 'none',
    credit: extra.credit ?? 'none',
    model: extra.model ?? 'none',
    costCents: extra.costCents ?? 0,
    findings: extra.findings ?? '',
    exitCode: extra.exitCode ?? 0,
    redact: extra.redact ?? false,
    secrets: extra.secrets ?? null,
  };
}

function writeFile(dir, name, text, onWrite) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
  onWrite?.(name);
}

function unlinkQuiet(dir, name) {
  try {
    fs.unlinkSync(path.join(dir, name));
  } catch {
    /* absent */
  }
}

/** The values a decision's files are scanned for: its secrets of 8 characters or more. */
function scannedSecrets(decision) {
  return Array.isArray(decision.secrets)
    ? decision.secrets.filter((item) => typeof item === 'string' && item.length >= 8)
    : [];
}

/**
 * The cost record a redaction keeps, or null. A decision to post is paid for,
 * and carries the runner's bill: the account, the credit, the model and the
 * cost. Those are words of main's table and a number, so the record holds no
 * text of the model. Its verdict is the fixed line of a redaction, never the
 * decision's own line. A record that holds a value the scan looks for is not
 * kept either. Without a record the post job posts the bare line.
 */
function redactedRecord(decision) {
  if (decision.post !== 'post') return null;
  const record = `${summaryLine({
    label: decision.label,
    credit: decision.credit,
    model: decision.model,
    costCents: decision.costCents,
    verdict: REDACTED_LINE,
  })}\n`;
  return scanTexts([record], scannedSecrets(decision)) ? null : record;
}

/**
 * The files of one run, under CI_REVIEWER_OUT: verdict.txt, summary.txt,
 * comment.txt (only for a verdict to post) and post.txt (post, skip or
 * redacted). The verdict and the comment name the head and the base they
 * cover. The account line stays the fifth line of the comment: the ledger
 * reads it there. A quiet call writes the files and prints no line.
 *
 * A redaction removes the model's text, and keeps the cost record of a paid
 * decision in summary.txt with the line NO VERDICT (redacted). The record is
 * written before post.txt. A process that stops between the two, while its
 * step lives on, leaves the flag that was there before:
 * - after a paid line, that line's flag, post, and a record the post job can
 *   still read;
 * - with no paid line before it, as when the redaction comes before the cost
 *   is known, the Review step's own flag, skip, and call-started. The Review
 *   step then removes the record and hands on redacted, and the post job
 *   posts the bare redacted line.
 */
function emit(decision, ctx, { quiet = false } = {}) {
  const stdout = quiet ? { write() {} } : ctx.stdout ?? { write() {} };
  const outDir = readEnv(ctx.env, 'CI_REVIEWER_OUT');
  const missingOut = typeof outDir !== 'string' || outDir.length === 0;
  if (decision.redact) {
    if (!missingOut) {
      for (const name of ['verdict.txt', 'comment.txt']) {
        unlinkQuiet(outDir, name);
      }
      const record = redactedRecord(decision);
      if (record === null) unlinkQuiet(outDir, 'summary.txt');
      else writeFile(outDir, 'summary.txt', record, ctx.onWrite);
      writeFile(outDir, 'post.txt', 'redacted\n', ctx.onWrite);
      unlinkQuiet(outDir, STARTED_MARK);
    }
    stdout.write(`${REDACTED_LINE}\n`);
    return 1;
  }
  if (missingOut) {
    stdout.write(`${decision.line}\n`);
    return 0;
  }
  const summary = summaryLine({
    label: decision.label,
    credit: decision.credit,
    model: decision.model,
    costCents: decision.costCents,
    verdict: decision.line,
  });
  const base = HEX.test(ctx.base ?? '') ? ctx.base : 'unknown';
  const parts = {
    verdictLine: decision.line,
    head: ctx.head,
    accountLine: `${summary}\nBASE: ${base}`,
    findings: decision.findings,
  };
  const rendered = renderVerdict(parts);
  const comment = decision.post === 'post' ? formatComment(parts) : '';
  const secrets = scannedSecrets(decision);
  if (scanTexts([rendered, summary, comment], secrets)) {
    // The secrets go along: the cost record the redaction keeps is scanned for them too.
    return emit({ ...decision, redact: true, exitCode: 1, secrets }, ctx, { quiet });
  }
  writeFile(outDir, 'verdict.txt', rendered, ctx.onWrite);
  writeFile(outDir, 'summary.txt', `${summary}\n`, ctx.onWrite);
  if (comment) writeFile(outDir, 'comment.txt', comment, ctx.onWrite);
  writeFile(outDir, 'post.txt', `${decision.post}\n`, ctx.onWrite);
  // The decision is written, so the mark has done its work. It goes last: a
  // run that stops between the two leaves the mark and no decision to post.
  unlinkQuiet(outDir, STARTED_MARK);
  stdout.write(`${decision.line}\n`);
  return decision.exitCode ?? 0;
}

/**
 * The spend ledger: the bot's own verdict comments, copied to a file by the
 * job's ledger step. Comments are read for nothing else, and no word of one
 * reaches the model.
 */
function readLedger(env) {
  const temp = readEnv(env, 'RUNNER_TEMP');
  if (typeof temp !== 'string' || temp.length === 0) return { flag: 'unreadable', comments: [] };
  let flag;
  try {
    flag = fs.readFileSync(path.join(temp, 'ci-reviewer-ledger.ok'), 'utf8').trim();
  } catch {
    return { flag: 'unreadable', comments: [] };
  }
  if (flag === 'missing') return { flag: 'missing', comments: [] };
  if (flag !== 'ok') return { flag: 'unreadable', comments: [] };
  try {
    const comments = JSON.parse(fs.readFileSync(path.join(temp, 'ci-reviewer-comments.json'), 'utf8'));
    if (!Array.isArray(comments)) return { flag: 'unreadable', comments: [] };
    return { flag: 'ok', comments };
  } catch {
    return { flag: 'unreadable', comments: [] };
  }
}

/** The account table is main's: the file beside this one, in the one checkout the job has. */
function selectFrom(model, comments, ctx) {
  const table = ctx.deps.table ?? loadTable();
  if (!table?.ok) return { ok: false, reason: 'unreadable' };
  const now = ctx.deps.now ?? new Date();
  const rows = classifyAccounts(table.accounts);
  const tally = tallyLedger({
    comments,
    rows,
    ledgerSince: table.ledger_since,
    now,
  });
  return selectAccount({
    table,
    tally,
    now,
    // What must still be free before a review starts: the most one review can
    // cost. That is the per-review cap, which the worst case of a review is inside.
    capCents: modelCaps(model).capCents,
    hasCredential: federationConfigured,
    ledgerFlag: 'ok',
  });
}

/** A word from the SDK that is safe in a public line, or the fallback. */
function publicWord(value, fallback) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return PUBLIC_WORD.test(text) ? text : fallback;
}

function throwKind(error) {
  if (error && typeof error.name === 'string' && error.name !== 'Error') {
    return publicWord(error.name, 'error');
  }
  if (error && (typeof error.code === 'string' || typeof error.code === 'number') && String(error.code).length > 0) {
    return publicWord(error.code, 'error');
  }
  return 'error';
}

/**
 * The cost the CLI reports, in whole cents. A part of a cent is billed as a
 * cent: the ledger never counts less than was spent. The number is first
 * read to a millionth of a dollar, so 0.6000000000000001 is 60 cents and not 61.
 */
function reportedCents(value) {
  if (usdToCents(value) === null) return null;
  const cents = Math.ceil(Math.round(value * 1000000) / 10000);
  return Number.isSafeInteger(cents) ? cents : null;
}

/**
 * The mark of a model call that is about to start. It is written before the
 * call, and the call does not start without it. `ctx.started` holds the same
 * fact for this process: who pays, the most the review can cost, and the
 * requests lost so far.
 */
function markStarted(ctx, named, caps, abortController) {
  const outDir = readEnv(ctx.env, 'CI_REVIEWER_OUT');
  if (typeof outDir === 'string' && outDir.length > 0) writeFile(outDir, STARTED_MARK, 'started\n', ctx.onWrite);
  ctx.started = {
    named,
    capCents: caps.capCents,
    laterRequestCents: caps.laterRequestCents,
    lostRequests: 0,
    abort: () => abortController.abort(),
  };
}

/**
 * What requests that broke off with no answer add to a bill: the worst case of
 * one request each. The CLI says nothing about the last request of a run that
 * failed. After a request was lost, that last one may have been lost too, so a
 * failed run adds one more.
 */
function lostRequestCents(lostRequests, failed, laterRequestCents) {
  return (lostRequests + (failed && lostRequests > 0 ? 1 : 0)) * laterRequestCents;
}

/**
 * The line of a run that ended outside its own steps: the deadline, or an
 * error nothing else caught. Once the model call has started it is a paid
 * line. Once the cost of the call is known it bills that cost. Before then it
 * bills the most one review can cost, and the requests lost so far.
 */
function lost(ctx, line) {
  if (!ctx.started) return final(line);
  const { capCents, lostRequests, laterRequestCents } = ctx.started;
  return final(line, {
    ...ctx.started.named,
    post: 'post',
    costCents: ctx.started.costCents ?? capCents + lostRequestCents(lostRequests, true, laterRequestCents),
    secrets: sensitiveEnvValues(ctx.env),
  });
}

/**
 * The last result message of the stream, and what the stream threw, if it did.
 * The pinned SDK yields an error result and then throws, so the result read
 * before the throw is kept: it holds the cost and the reason.
 *
 * It also counts the requests that were lost. The CLI says so each time it
 * sends a failed request again. A failure with an HTTP status was refused by
 * the API and is not billed. One with no status broke off with no answer: the
 * API may have billed it, and the cost the CLI reports leaves it out. Each one
 * is also told to `onLost` as it is seen, so a run that ends before the stream
 * does still bills it.
 */
async function readResult(pending, onLost) {
  const seen = { result: null, thrown: null, lostRequests: 0 };
  try {
    const iterable = pending && typeof pending.then === 'function' ? await pending : pending;
    if (!iterable || typeof iterable[Symbol.asyncIterator] !== 'function') return seen;
    for await (const message of iterable) {
      if (message && message.type === 'result') seen.result = message;
      if (message && message.type === 'system' && message.subtype === 'api_retry') {
        if (!Number.isInteger(message.error_status)) {
          seen.lostRequests += 1;
          onLost?.();
        }
      }
    }
  } catch (error) {
    seen.thrown = error ?? new Error('stream');
  }
  return seen;
}

/**
 * A new folder under the temp folder, or null when it is inside a repository:
 * no checkout's files, and no checkout's `.npmrc`, are above it. It is
 * removed with `made`.
 */
function outsideFolder(ctx, prefix, made) {
  const dir = fs.mkdtempSync(path.join(ctx.deps.tmpdir ?? os.tmpdir(), prefix));
  made.push(dir);
  const real = existingReal(dir);
  if (!real || isInsideRepository(real)) return null;
  return real;
}

function installEnv(ctx, made) {
  const home = outsideFolder(ctx, 'ci-reviewer-npm-home-', made);
  if (!home) throw new Error('home');
  const out = { HOME: home, TMPDIR: os.tmpdir(), TMP: os.tmpdir() };
  const pathValue = readEnv(ctx.env, 'PATH');
  if (typeof pathValue === 'string' && pathValue.length > 0) out.PATH = pathValue;
  return out;
}

async function installSdk(ctx, made) {
  if (ctx.deps.installSdk) {
    const ok = await ctx.deps.installSdk();
    return ok !== false;
  }
  const real = outsideFolder(ctx, 'ci-reviewer-sdk-', made);
  if (!real) return false;
  fs.writeFileSync(path.join(real, 'package.json'), '{"private":true}\n');
  const plan = planSdkInstall(real);
  const run = (ctx.deps.spawn ?? defaultSpawn)({
    ...plan,
    env: installEnv(ctx, made),
    timeout: INSTALL_TIMEOUT_MS,
    shell: false,
  });
  if (!run || run.status !== 0) return false;
  // Only the pinned SDK and its platform package may be on disk. Anything
  // else came from a range, and a range can resolve to a release of today.
  if (!sdkInstallIsPinned(real)) return false;
  return real;
}

function removeQuiet(dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* the job's disk is discarded anyway */
    }
  }
}

function sdkEnv(parent, credsEnv, caps) {
  const out = {};
  const pathValue = readEnv(parent, 'PATH');
  if (typeof pathValue === 'string' && pathValue.length > 0) out.PATH = pathValue;
  for (const [key, value] of Object.entries(credsEnv ?? {})) {
    if (typeof value === 'string') out[key] = value;
  }
  for (const name of skippedEnvNames()) delete out[name];
  out.CLAUDE_CODE_DISABLE_FILE_MENTIONS = '1';
  // No update check, no bootstrap call and no telemetry from the CLI itself.
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  // The output of one request, thinking included, ends at this many tokens.
  // The SDK has no option for it: this is the limit the CLI itself keeps.
  out.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(caps.maxOutputTokens);
  // A failed request is sent again at most this often. A request that broke
  // off may have been billed, so their number is part of what a review can cost.
  out.CLAUDE_CODE_MAX_RETRIES = String(caps.maxRetries);
  // One turn reads no cache, so none is written: the input is billed at the
  // list price, never at the higher price of a cache write.
  out.DISABLE_PROMPT_CACHING = '1';
  return out;
}

const SECRET_FILE_CAP = 256 * 1024;

const TOKEN_SECRET_KEYS = new Set(['access_token', 'refresh_token', 'id_token']);

function pushTokenSecrets(secrets, value) {
  if (Array.isArray(value)) {
    for (const item of value) pushTokenSecrets(secrets, item);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (TOKEN_SECRET_KEYS.has(key) && typeof item === 'string' && item.length >= 8) {
      secrets.push(item);
      continue;
    }
    if (item && typeof item === 'object') pushTokenSecrets(secrets, item);
  }
}

function pushFileSecret(secrets, file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > SECRET_FILE_CAP) return;
    const text = fs.readFileSync(file, 'utf8');
    if (text.length >= 8) secrets.push(text);
    try {
      pushTokenSecrets(secrets, JSON.parse(text));
    } catch {
      /* not json */
    }
  } catch {
    /* unreadable */
  }
}

function walkSecretDir(secrets, dir, depth) {
  if (depth > 4) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSecretDir(secrets, full, depth + 1);
    else if (entry.isFile()) pushFileSecret(secrets, full);
  }
}

function readCredentialSecrets(creds) {
  const secrets = [];
  const tokenFile = creds?.env?.ANTHROPIC_IDENTITY_TOKEN_FILE;
  if (typeof tokenFile === 'string' && tokenFile.length > 0) pushFileSecret(secrets, tokenFile);
  const cache = creds?.env?.CLAUDE_CODE_FEDERATION_CACHE_DIR;
  if (typeof cache === 'string' && cache.length > 0) walkSecretDir(secrets, cache, 0);
  return secrets;
}

/**
 * The count check. The diff is read back out of the user message itself, so
 * what is counted is the text the model is handed, not a copy of it.
 */
function countsHold(state, prompt) {
  return checkCounts(state.data, diffInPrompt(prompt, state.boundary)).ok === true;
}

async function runAttempt(state, ctx) {
  const account = state.selection.entry;
  const named = {
    label: state.selection.account,
    credit: state.selection.credit,
    model: state.model,
  };
  const credsFn = ctx.deps.credentials ?? defaultCredentials;
  const timers = ctx.deps.timers ?? globalThis;
  const made = [];
  // The count check, before the model call and before a token is asked for.
  if (!countsHold(state, state.prompt)) return final('NO VERDICT (incomplete: counts)');
  let creds;
  try {
    creds = await credsFn(account, ctx.env, { fetch: ctx.deps.oidcFetch });
  } catch (error) {
    if (error && error.code === 'no-access') return final('NO VERDICT (no access)');
    return final('NO VERDICT (error: oidc)');
  }
  try {
    if (!creds?.env || typeof creds.env.ANTHROPIC_IDENTITY_TOKEN_FILE !== 'string') {
      return final('NO VERDICT (no credentials)');
    }
    let query = ctx.deps.query;
    if (!query) {
      let installed;
      try {
        installed = await installSdk(ctx, made);
      } catch {
        installed = false;
      }
      if (!installed) return final('NO VERDICT (error: sdk)');
      try {
        const importer = ctx.deps.importSdk ?? (async (dir) => {
          const entry = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs');
          return import(pathToFileURL(entry).href);
        });
        const loaded = await importer(installed);
        query = loaded.query;
      } catch {
        return final('NO VERDICT (error: sdk)');
      }
    }
    // The model's working folder is new and empty: it holds no file of the
    // pull request and none of main, and it is outside any repository.
    let cwd;
    try {
      cwd = outsideFolder(ctx, 'ci-reviewer-cwd-', made);
    } catch {
      cwd = null;
    }
    if (!cwd) return final('NO VERDICT (error: sandbox)');
    const caps = modelCaps(state.model);
    const paid = (line, extra = {}) => final(line, {
      ...named,
      post: 'post',
      ...extra,
      costCents: extra.costCents ?? caps.capCents,
      secrets: [...readCredentialSecrets(creds), ...sensitiveEnvValues(ctx.env)],
    });
    const abortController = new AbortController();
    const request = {
      prompt: state.prompt,
      options: buildSdkOptions({
        cwd,
        env: sdkEnv(ctx.env, creds.env, caps),
        model: state.model,
        abortController,
        maxBudgetUsd: caps.maxBudgetUsd,
        systemPrompt: state.brief,
      }),
    };
    // From here on the review may be paid for. The mark comes first.
    try {
      markStarted(ctx, named, caps, abortController);
    } catch {
      return final('NO VERDICT (error: runner)');
    }
    const timer = timers.setTimeout(() => abortController.abort(), caps.timeoutMs);
    if (typeof timer?.unref === 'function') timer.unref();
    let outcome;
    try {
      outcome = await readResult(query(request), () => {
        ctx.started.lostRequests += 1;
      });
    } catch (error) {
      return paid(`NO VERDICT (error: ${throwKind(error)})`);
    } finally {
      timers.clearTimeout(timer);
    }
    const { result, thrown } = outcome;
    // Every request that broke off with no answer is billed at the worst case
    // of one request: the cost the CLI reports does not hold it. The CLI says
    // nothing about the last request of a run that failed. After a request
    // was lost, that last one may have been lost too, so it is one more.
    const failed = !result || result.subtype !== 'success' || result.is_error === true || Boolean(thrown);
    const lostCents = lostRequestCents(outcome.lostRequests, failed, caps.laterRequestCents);
    if (!result) {
      // No result was read, so no cost is known: the most one review can cost is billed.
      const line = thrown ? `NO VERDICT (error: ${throwKind(thrown)})` : 'NO VERDICT (error: result)';
      return paid(line, { costCents: caps.capCents + lostCents });
    }
    // The reported cost is billed. The most one review can cost is billed only when none is readable.
    const costCents = (reportedCents(result.total_cost_usd) ?? caps.capCents) + lostCents;
    // The cost is known, so it is written now, in a paid line, before the
    // answer is read. A step that reads the answer and throws, hangs or is
    // stopped then leaves this line and its cost. The decision is written over it.
    ctx.started.costCents = costCents;
    emit(paid('NO VERDICT (error: runner)', { costCents }), ctx, { quiet: true });
    if (result.subtype === 'error_max_budget_usd') {
      return paid('NO VERDICT (budget)', { costCents });
    }
    if (result.subtype === 'error_max_turns') {
      return paid('NO VERDICT (cap)', { costCents });
    }
    if (result.subtype !== 'success') {
      return paid(`NO VERDICT (error: ${publicWord(result.subtype, 'result')})`, { costCents });
    }
    if (result.is_error) {
      return paid('NO VERDICT (error: api)', { costCents });
    }
    // A stream that threw after a success result did not end cleanly, so no
    // verdict is read from it. Its cost is known and is billed.
    if (thrown) {
      return paid(`NO VERDICT (error: ${throwKind(thrown)})`, { costCents });
    }
    // The count check again, on the request as it stands after the call. No
    // verdict is accepted for a text whose lines are not the API's numbers.
    if (!countsHold(state, request.prompt)) {
      return paid('NO VERDICT (incomplete: counts)', { costCents });
    }
    const text = String(result.result ?? '').slice(0, OUTPUT_CAP);
    const parsed = (ctx.deps.parseVerdict ?? parseModelVerdict)(text, ctx.head);
    if (!parsed.ok) return paid('NO VERDICT (format)', { costCents });
    return paid(parsed.verdict, { costCents, findings: parsed.findings });
  } finally {
    // A cleanup that fails must not take the decision with it: the cost of a
    // paid review is in that decision. The job's last step removes the folder anyway.
    try {
      await creds?.cleanup?.();
    } catch {
      /* the folder is removed by the job's last step */
    }
    removeQuiet(made);
  }
}

/** Every request of the read carries the signal of the time limit, next to its own. */
function boundFetch(fetchImpl, signal) {
  return (url, options = {}) => {
    const signals = options.signal ? [signal, options.signal] : [signal];
    return fetchImpl(url, { ...options, signal: AbortSignal.any(signals) });
  };
}

/** A stop before the model call. `base` is the merge base, once the read has given one. */
function stop(line, base = null) {
  return { stop: final(line), base };
}

/**
 * Everything that is read before the model call: the pull request, and the
 * head blobs for the hidden-code scan. It ends in a stop, or in the data, the
 * run's word and the user message.
 */
async function collect(ctx, signal) {
  const { env, deps } = ctx;
  const fetchImpl = boundFetch(deps.fetch ?? globalThis.fetch, signal);
  const input = {
    repo: readEnv(env, 'GITHUB_REPOSITORY'),
    pr: readEnv(env, 'CI_REVIEWER_PR'),
    head: ctx.head,
    token: readEnv(env, 'CI_REVIEWER_GITHUB_TOKEN'),
  };
  const read = await (deps.readPullRequest ?? readPullRequest)(input, {
    fetch: fetchImpl,
    env,
    tmpdir: deps.tmpdir,
    spawn: deps.diffSpawn,
  });
  if (!read || read.ok !== true) {
    // The line of the read ends the run. Only a line of fixed words is passed on.
    const line = typeof read?.line === 'string' && READ_LINE.test(read.line) ? read.line : 'NO VERDICT (error: pr data)';
    return stop(line);
  }
  const data = read.data;
  const end = (line) => stop(line, data.base);
  // The diff of a pull request into another branch is not what would land on main.
  if (data.baseRef !== BASE_BRANCH) return end('NO VERDICT (base branch)');
  // No changed file: there is nothing to review, and nothing is spent on it.
  if (!Array.isArray(data.files) || data.files.length === 0) return end('NO VERDICT (empty diff)');

  let tools;
  try {
    tools = await (deps.loadTools ?? loadMainTools)();
  } catch {
    return end('NO VERDICT (eligibility unknown)');
  }
  const byPath = decidePaths(data.paths, tools);
  if (!byPath.eligible) return end(`NO VERDICT (${byPath.reason})`);
  const described = scanDescription(data.title, data.body, tools.scanText);
  if (!described.eligible) return end(`NO VERDICT (${described.reason})`);

  // The model follows from the paths, and the cap on the whole message from
  // the model: the cost of a review is computed from that cap.
  const model = chooseModel(data.paths);
  const boundary = (deps.boundary ?? newBoundary)();
  const built = buildPrompt({
    title: data.title,
    body: data.body,
    diffText: data.diffText,
    boundary,
    messageCap: modelCaps(model).maxMessageBytes,
  });
  if (!built.ok) return end(`NO VERDICT (${built.reason})`);
  if (scanTexts([data.diffText], [])) return end('NO VERDICT (secret shape in diff)');
  if (scanTexts([data.title, data.body], [])) return end('NO VERDICT (secret shape in description)');

  let reader;
  try {
    reader = createReader({ repo: input.repo, token: input.token, fetch: fetchImpl });
  } catch {
    return end('NO VERDICT (bad input)');
  }
  const hidden = await scanHeadBlobs(data.files, (sha) => reader.blob(sha), tools.scanText);
  if (!hidden.eligible) return end(`NO VERDICT (${hidden.reason})`);
  return { data, boundary, prompt: built.prompt, model };
}

/** `collect`, under the time limit. A read that is still going when the limit is reached is stopped. */
async function collectInTime(ctx) {
  const timers = ctx.deps.timers ?? globalThis;
  const controller = new AbortController();
  let timer;
  const expired = new Promise((resolve) => {
    // Not unref'd: this timer is what ends a read that never answers. The
    // deadline of the whole run is not unref'd either, so the process stays
    // alive until one of the two has written a line.
    timer = timers.setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ctx.deps.dataTimeoutMs ?? DATA_TIMEOUT_MS);
  });
  try {
    const collected = await Promise.race([collect(ctx, controller.signal), expired]);
    if (controller.signal.aborted || !collected) return stop('NO VERDICT (error: time limit)');
    return collected;
  } catch {
    return stop(controller.signal.aborted ? 'NO VERDICT (error: time limit)' : 'NO VERDICT (error: pr data)');
  } finally {
    timers.clearTimeout(timer);
  }
}

async function review(ctx) {
  const { env } = ctx;
  // What the job itself says, before anything is read. A run is a dispatch from main, or it is nothing.
  if (readEnv(env, 'CI_REVIEWER_EVENT') !== 'workflow_dispatch' || readEnv(env, 'CI_REVIEWER_REF') !== 'refs/heads/main') {
    return final('NO VERDICT (not a dispatch from main)');
  }
  // An unset switch is off, like any value that is not the word on.
  if (readEnv(env, 'CI_REVIEWER_PAID') !== 'on') return final('NO VERDICT (paused)');
  if (!oidcRequestPresent(env)) return final('NO VERDICT (no credentials)');
  const ledger = readLedger(env);
  if (ledger.flag === 'unreadable') return final('NO VERDICT (error: ledger)');
  if (ledger.flag === 'missing') return final('NO VERDICT (no account)');

  const collected = await collectInTime(ctx);
  ctx.base = collected.stop ? collected.base : collected.data.base;
  if (collected.stop) return collected.stop;

  let brief = null;
  try {
    const template = fs.readFileSync(new URL('./brief-template.md', import.meta.url), 'utf8');
    brief = renderBrief(template, { head: ctx.head, base: collected.data.base, boundary: collected.boundary });
  } catch {
    brief = null;
  }
  if (!brief) return final('NO VERDICT (error: brief)');

  const { model } = collected;
  const selection = selectFrom(model, ledger.comments, ctx);
  if (selection.ok !== true) {
    const reason = selection.reason === 'unreadable' ? 'no account' : selection.reason;
    return final(`NO VERDICT (${reason})`);
  }
  return runAttempt({ ...collected, brief, model, selection }, ctx);
}

export async function runCli(deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const head = typeof readEnv(env, 'CI_REVIEWER_HEAD') === 'string' ? readEnv(env, 'CI_REVIEWER_HEAD') : '';
  const ctx = { env, stdout, onWrite: deps.onWrite, head, base: null, deps, started: null };
  // One deadline for the whole run. It is not unref'd: it is what ends a run
  // that waits on something that never answers.
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(EXPIRED), deps.overallTimeoutMs ?? OVERALL_TIMEOUT_MS);
  });
  try {
    const decision = await Promise.race([review(ctx), deadline]);
    if (decision !== EXPIRED) return emit(decision, ctx);
    // The call is told to stop. Its answer is not waited for.
    ctx.started?.abort();
    return emit(lost(ctx, 'NO VERDICT (error: deadline)'), ctx);
  } catch {
    return emit(lost(ctx, 'NO VERDICT (error: runner)'), ctx);
  } finally {
    clearTimeout(timer);
  }
}

function isDirectRun() {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli({ env: process.env, stdout: process.stdout })
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      try {
        const out = process.env.CI_REVIEWER_OUT;
        if (typeof out === 'string' && out.length > 0) {
          fs.mkdirSync(out, { recursive: true });
          fs.writeFileSync(path.join(out, 'verdict.txt'), 'NO VERDICT (error: runner)\n');
        }
      } catch {
        /* still report the public line */
      }
      process.stdout.write('NO VERDICT (error: runner)\n');
      process.exitCode = 0;
    })
    .finally(() => {
      // The files are written. A child or a request that never ends must not
      // hold the step open until the job's own limit, which records nothing.
      setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
    });
}
