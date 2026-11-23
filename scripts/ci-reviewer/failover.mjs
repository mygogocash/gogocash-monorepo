/**
 * Failover across the CI reviewer's accounts (CI reviewer pilot, step B).
 *
 * `runWithFailover` tries the accounts it is given, in order, until one returns a
 * verdict or a rule says to stop. It is pure: the attempt, the wait and every limit
 * are arguments, so the module reads no key, no clock and no environment, and opens
 * no connection.
 *
 * What a failed attempt's `errorKind` means:
 *   billing_error, authentication_failed, account_on_hold, verification_required
 *       drop the account for this run and try the next one;
 *   rate_limit, overloaded
 *       wait `rateLimitWaitMs`, retry the same account once, then try the next one;
 *   server_error
 *       retry the same account once with no wait, then try the next one;
 *   anything else (a thrown attempt and a result that breaks the contract included)
 *       stop with `NO VERDICT (error: <kind>)`.
 * At most `maxAccounts` accounts are tried per review (default 2); a retry does not
 * use up a slot. With no account left the outcome is `NO VERDICT (no account)`.
 *
 * `attemptOne(account)` resolves to `{ ok: true, verdict, costUsd }` or
 * `{ ok: false, errorKind, costUsd }`. `errorKind` is an SDKAssistantMessageError
 * value (checked in the sdk.d.ts of @anthropic-ai/claude-agent-sdk 0.3.325 and
 * 0.3.330) or a result subtype.
 *
 * Returns `{ ok, outcome, attempts }`:
 *   ok        true only when an attempt returned a verdict;
 *   outcome   that verdict as given (it is not inspected), or the
 *             `NO VERDICT (<reason>)` line;
 *   attempts  one entry per call of `attemptOne`, in call order, failed calls
 *             included: `{ label, errorKind?, costUsd, retried }`. `retried` is true
 *             on the second call to the same account. `errorKind` is absent on
 *             success. `costUsd` is a number, or null when it is unknown (the attempt
 *             threw, or its result had no readable cost). Null is not zero: a spend
 *             ledger has to count an unknown cost at its cap.
 *
 * Failure policy. A problem inside an attempt never rejects the promise; it ends in a
 * NO VERDICT outcome. Text taken from an attempt (the error kind) is limited to
 * [A-Za-z0-9_] and 64 characters before it enters the outcome, and the message of a
 * thrown error is never copied: either could carry text that must not reach a
 * verdict line. A bad argument (not an array, not a function, no `sleep`) is a
 * caller bug and rejects with a TypeError before anything is attempted.
 */

const DEFAULT_MAX_ACCOUNTS = 2;
const DEFAULT_RATE_LIMIT_WAIT_MS = 30_000;

// The account itself is the problem: do not retry it, move to the next one.
const DROP_ACCOUNT = new Set([
  'billing_error',
  'authentication_failed',
  'account_on_hold',
  'verification_required',
]);
// Transient and worth a pause: wait, then retry the same account once.
const WAIT_THEN_RETRY = new Set(['rate_limit', 'overloaded']);
// Transient, no pause: retry the same account once.
const RETRY_NOW = new Set(['server_error']);

// All an error kind may look like once it is copied into a verdict line.
const SAFE_KIND = /^[A-Za-z0-9_]{1,64}$/;

function safeKind(kind) {
  return typeof kind === 'string' && SAFE_KIND.test(kind) ? kind : 'unknown';
}

function readCost(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

// Reduce whatever attemptOne produced to { ok, verdict?, errorKind?, costUsd }.
function normalise(raw) {
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, errorKind: 'malformed', costUsd: null };
  }
  const costUsd = readCost(raw.costUsd);
  if (raw.ok === true) {
    if (raw.verdict === undefined || raw.verdict === null) {
      return { ok: false, errorKind: 'malformed', costUsd };
    }
    return { ok: true, verdict: raw.verdict, costUsd };
  }
  if (raw.ok === false) {
    return { ok: false, errorKind: safeKind(raw.errorKind), costUsd };
  }
  return { ok: false, errorKind: 'malformed', costUsd };
}

async function callOnce(attemptOne, account) {
  try {
    return normalise(await attemptOne(account));
  } catch {
    return { ok: false, errorKind: 'thrown', costUsd: null };
  }
}

export async function runWithFailover(orderedAccounts, attemptOne, options) {
  const {
    sleep,
    maxAccounts = DEFAULT_MAX_ACCOUNTS,
    rateLimitWaitMs = DEFAULT_RATE_LIMIT_WAIT_MS,
  } = options ?? {};
  if (!Array.isArray(orderedAccounts)) {
    throw new TypeError('orderedAccounts must be an array');
  }
  if (typeof attemptOne !== 'function') {
    throw new TypeError('attemptOne must be a function');
  }
  if (typeof sleep !== 'function') {
    throw new TypeError('options.sleep must be a function');
  }

  // A bad cap fails closed (no account is tried); a bad wait falls back to the default.
  const accountLimit = Number.isInteger(maxAccounts) && maxAccounts >= 0 ? maxAccounts : 0;
  const waitMs =
    Number.isFinite(rateLimitWaitMs) && rateLimitWaitMs >= 0
      ? rateLimitWaitMs
      : DEFAULT_RATE_LIMIT_WAIT_MS;

  const attempts = [];
  const stop = (reason) => ({ ok: false, outcome: `NO VERDICT (${reason})`, attempts });

  for (const account of orderedAccounts.slice(0, accountLimit)) {
    const label = typeof account?.label === 'string' ? account.label : 'unknown';
    let retried = false;
    for (;;) {
      const result = await callOnce(attemptOne, account);
      attempts.push(
        result.ok
          ? { label, costUsd: result.costUsd, retried }
          : { label, errorKind: result.errorKind, costUsd: result.costUsd, retried },
      );
      if (result.ok) {
        return { ok: true, outcome: result.verdict, attempts };
      }

      const kind = result.errorKind;
      if (DROP_ACCOUNT.has(kind)) break;
      const waits = WAIT_THEN_RETRY.has(kind);
      if (!waits && !RETRY_NOW.has(kind)) return stop(`error: ${kind}`);
      if (retried) break;
      if (waits) {
        try {
          await sleep(waitMs);
        } catch {
          return stop('error: thrown');
        }
      }
      retried = true;
    }
  }
  return stop('no account');
}
