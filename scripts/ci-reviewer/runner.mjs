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

/**
 * The files of one run, under CI_REVIEWER_OUT: verdict.txt, summary.txt,
 * comment.txt (only for a verdict to post) and post.txt (post, skip or
 * redacted). The verdict and the comment name the head and the base they
 * cover. The account line stays the fifth line of the comment: the ledger
 * reads it there.
 */
function emit(decision, ctx) {
  const stdout = ctx.stdout ?? { write() {} };
  const outDir = readEnv(ctx.env, 'CI_REVIEWER_OUT');
  const missingOut = typeof outDir !== 'string' || outDir.length === 0;
  if (decision.redact) {
    if (!missingOut) {
      for (const name of ['verdict.txt', 'summary.txt', 'comment.txt']) {
        unlinkQuiet(outDir, name);
      }
      writeFile(outDir, 'post.txt', 'redacted\n', ctx.onWrite);
    }
    stdout.write('NO VERDICT (redacted)\n');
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
  const secrets = Array.isArray(decision.secrets)
    ? decision.secrets.filter((item) => typeof item === 'string' && item.length >= 8)
    : [];
  if (scanTexts([rendered, summary, comment], secrets)) {
    return emit({ ...decision, redact: true, exitCode: 1, secrets: [] }, ctx);
  }
  writeFile(outDir, 'verdict.txt', rendered, ctx.onWrite);
  writeFile(outDir, 'summary.txt', `${summary}\n`, ctx.onWrite);
  if (comment) writeFile(outDir, 'comment.txt', comment, ctx.onWrite);
  writeFile(outDir, 'post.txt', `${decision.post}\n`, ctx.onWrite);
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
    // What must still be free before a review starts: the per-review cap, or
    // the worst case of one call when that is more.
    capCents: modelCaps(model).holdCents,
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
 * The last result message of the stream, and what the stream threw, if it did.
 * The pinned SDK yields an error result and then throws, so the result read
 * before the throw is kept: it holds the cost and the reason.
 */
async function readResult(pending) {
  let result = null;
  try {
    const iterable = pending && typeof pending.then === 'function' ? await pending : pending;
    if (!iterable || typeof iterable[Symbol.asyncIterator] !== 'function') return { result, thrown: null };
    for await (const message of iterable) {
      if (message && message.type === 'result') result = message;
    }
  } catch (error) {
    return { result, thrown: error ?? new Error('stream') };
  }
  return { result, thrown: null };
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
      costCents: extra.costCents ?? caps.holdCents,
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
    const timer = timers.setTimeout(() => abortController.abort(), caps.timeoutMs);
    if (typeof timer?.unref === 'function') timer.unref();
    let outcome;
    try {
      outcome = await readResult(query(request));
    } catch (error) {
      return paid(`NO VERDICT (error: ${throwKind(error)})`);
    } finally {
      timers.clearTimeout(timer);
    }
    const { result, thrown } = outcome;
    if (!result) {
      // No result was read, so no cost is known: paid() bills the most one review can cost.
      return paid(thrown ? `NO VERDICT (error: ${throwKind(thrown)})` : 'NO VERDICT (error: result)');
    }
    // The reported cost is billed. The most one review can cost is billed only when none is readable.
    const costCents = usdToCents(result.total_cost_usd) ?? caps.holdCents;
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
    const parsed = parseModelVerdict(text, ctx.head);
    if (!parsed.ok) return paid('NO VERDICT (format)', { costCents });
    return paid(parsed.verdict, { costCents, findings: parsed.findings });
  } finally {
    await creds?.cleanup?.();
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

  const boundary = (deps.boundary ?? newBoundary)();
  const built = buildPrompt({ title: data.title, body: data.body, diffText: data.diffText, boundary });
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
  return { data, boundary, prompt: built.prompt };
}

/** `collect`, under the time limit. A read that is still going when the limit is reached is stopped. */
async function collectInTime(ctx) {
  const timers = ctx.deps.timers ?? globalThis;
  const controller = new AbortController();
  let timer;
  const expired = new Promise((resolve) => {
    // Not unref'd: this timer is what ends a read that never answers.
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

  const model = chooseModel(collected.data.paths);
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
  const ctx = { env, stdout, onWrite: deps.onWrite, head, base: null, deps };
  try {
    return emit(await review(ctx), ctx);
  } catch {
    return emit(final('NO VERDICT (error: runner)'), ctx);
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
    });
}
