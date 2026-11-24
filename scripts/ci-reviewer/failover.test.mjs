// Tests for scripts/ci-reviewer/failover.mjs (CI reviewer, step B).
//
// The error-kind lists below are written out on purpose. Importing them from the
// module would let a mutant that edits a list change both sides of the check.
// The kinds are the SDKAssistantMessageError values of @anthropic-ai/claude-agent-sdk
// 0.3.325 and 0.3.330 (read from each sdk.d.ts) plus the result subtypes the review
// step can report. Every rule has at least one test that fails when the rule is
// dropped or widened. Zero npm deps; no real timers, no I/O.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runWithFailover } from './failover.mjs';

const A = Object.freeze({ label: 'BH1' });
const B = Object.freeze({ label: 'BH2' });
const C = Object.freeze({ label: 'GOGOCASH' });

const DROP_KINDS = [
  'billing_error',
  'authentication_failed',
  'account_on_hold',
  'verification_required',
];
const WAIT_KINDS = ['rate_limit', 'overloaded'];
// Kinds the brief does not name: every other SDK value, the result subtypes, and one that does not exist yet.
const STOP_KINDS = [
  'invalid_request',
  'unknown',
  'model_not_found',
  'max_output_tokens',
  'oauth_org_not_allowed',
  'cloud_credential_error',
  'error_max_turns',
  'error_max_budget_usd',
  'error_during_execution',
  'a_kind_from_a_future_sdk',
];

const ok = (verdict, costUsd) => ({ ok: true, verdict, costUsd });
const fail = (errorKind, costUsd) => ({ ok: false, errorKind, costUsd });

// attemptOne that answers from a per-label queue and logs every call. A call with no
// scripted answer throws, which the code under test reports as a thrown attempt and
// the log assertions then expose as an extra call.
function scripted(script, log = [], seen = []) {
  const queues = new Map(Object.entries(script).map(([label, answers]) => [label, [...answers]]));
  return async (account) => {
    log.push(`attempt ${account.label}`);
    seen.push(account);
    const queue = queues.get(account.label);
    if (!queue || queue.length === 0) throw new Error(`unscripted call for ${account.label}`);
    return queue.shift();
  };
}

// A sleep that really yields to the event loop, so a missing `await` shows in the order of the log.
function fakeSleep(log = []) {
  const calls = [];
  const sleep = (ms) =>
    new Promise((resolve) => {
      calls.push(ms);
      log.push(`sleep ${ms}`);
      setImmediate(() => {
        log.push('sleep done');
        resolve();
      });
    });
  return { sleep, calls };
}

const noSleep = async () => {};

// ---------------------------------------------------------------------------
// A verdict
// ---------------------------------------------------------------------------

test('a verdict from the first account is returned as is, with no sleep and no second call', async () => {
  const log = [];
  const { sleep, calls } = fakeSleep(log);
  const verdict = 'VERDICT: PASS\nHEAD: abc';
  const result = await runWithFailover([A, B], scripted({ BH1: [ok(verdict, 0.42)] }, log), { sleep });
  assert.equal(result.ok, true);
  assert.equal(result.outcome, verdict);
  assert.deepStrictEqual(result.attempts, [{ label: 'BH1', costUsd: 0.42, retried: false }]);
  assert.deepStrictEqual(log, ['attempt BH1']);
  assert.deepStrictEqual(calls, []);
});

test('a non-string verdict is passed through by reference, not copied or stringified', async () => {
  const verdict = { line1: 'VERDICT: FAIL' };
  const result = await runWithFailover([A], scripted({ BH1: [ok(verdict, 1)] }), { sleep: noSleep });
  assert.equal(result.outcome, verdict);
});

test('a success attempt has no errorKind key at all', async () => {
  const result = await runWithFailover([A], scripted({ BH1: [ok('V', 1)] }), { sleep: noSleep });
  assert.equal(Object.hasOwn(result.attempts[0], 'errorKind'), false);
});

// ---------------------------------------------------------------------------
// Billing, auth, hold, verification: drop the account, no retry, no wait
// ---------------------------------------------------------------------------

for (const kind of DROP_KINDS) {
  test(`${kind}: drops the account with no retry and no sleep, and the next account answers`, async () => {
    const log = [];
    const { sleep, calls } = fakeSleep(log);
    const result = await runWithFailover(
      [A, B, C],
      scripted({ BH1: [fail(kind, 0.07)], BH2: [ok('V', 1.5)] }, log),
      { sleep },
    );
    assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH2']);
    assert.deepStrictEqual(calls, []);
    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'V');
    assert.deepStrictEqual(result.attempts, [
      { label: 'BH1', errorKind: kind, costUsd: 0.07, retried: false },
      { label: 'BH2', costUsd: 1.5, retried: false },
    ]);
  });
}

test('a dropped account with no next account gives NO VERDICT (no account)', async () => {
  const result = await runWithFailover([A], scripted({ BH1: [fail('billing_error', 0.01)] }), {
    sleep: noSleep,
  });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'billing_error', costUsd: 0.01, retried: false },
  ]);
});

// ---------------------------------------------------------------------------
// rate_limit and overloaded: wait, retry the same account once, then move on
// ---------------------------------------------------------------------------

for (const kind of WAIT_KINDS) {
  test(`${kind}: waits rateLimitWaitMs, then retries the same account once, and keeps both costs`, async () => {
    const log = [];
    const seen = [];
    const { sleep, calls } = fakeSleep(log);
    const result = await runWithFailover(
      [A, B],
      scripted({ BH1: [fail(kind, 0.01), ok('V', 0.9)] }, log, seen),
      { sleep },
    );
    assert.deepStrictEqual(log, ['attempt BH1', 'sleep 30000', 'sleep done', 'attempt BH1']);
    assert.deepStrictEqual(calls, [30000]);
    assert.equal(seen[0], A);
    assert.equal(seen[1], A);
    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'V');
    assert.deepStrictEqual(result.attempts, [
      { label: 'BH1', errorKind: kind, costUsd: 0.01, retried: false },
      { label: 'BH1', costUsd: 0.9, retried: true },
    ]);
  });

  test(`${kind}: a failed retry moves on to the next account with no second sleep`, async () => {
    const log = [];
    const { sleep, calls } = fakeSleep(log);
    const result = await runWithFailover(
      [A, B],
      scripted({ BH1: [fail(kind, 0.01), fail(kind, 0.02)], BH2: [ok('V', 0.5)] }, log),
      { sleep },
    );
    assert.deepStrictEqual(log, [
      'attempt BH1',
      'sleep 30000',
      'sleep done',
      'attempt BH1',
      'attempt BH2',
    ]);
    assert.deepStrictEqual(calls, [30000]);
    assert.deepStrictEqual(result.attempts, [
      { label: 'BH1', errorKind: kind, costUsd: 0.01, retried: false },
      { label: 'BH1', errorKind: kind, costUsd: 0.02, retried: true },
      { label: 'BH2', costUsd: 0.5, retried: false },
    ]);
  });
}

test('rateLimitWaitMs is passed to sleep as given', async () => {
  const { sleep, calls } = fakeSleep();
  await runWithFailover([A], scripted({ BH1: [fail('rate_limit', 0), ok('V', 0)] }), {
    sleep,
    rateLimitWaitMs: 1234,
  });
  assert.deepStrictEqual(calls, [1234]);
});

for (const [input, expected] of [
  [undefined, 30000],
  [0, 0],
  [1234, 1234],
  [-1, 30000],
  [Number.NaN, 30000],
  ['5', 30000],
  [Number.POSITIVE_INFINITY, 30000],
  [null, 30000],
]) {
  test(`rateLimitWaitMs ${String(input)} waits ${expected} ms`, async () => {
    const { sleep, calls } = fakeSleep();
    await runWithFailover([A], scripted({ BH1: [fail('overloaded', 0), ok('V', 0)] }), {
      sleep,
      rateLimitWaitMs: input,
    });
    assert.deepStrictEqual(calls, [expected]);
  });
}

test('after a rate limit the retry can end in a stop kind, and the run stops', async () => {
  const log = [];
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('rate_limit', 0.01), fail('invalid_request', 0.02)], BH2: [ok('V', 1)] }, log),
    { sleep: noSleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1']);
  assert.equal(result.outcome, 'NO VERDICT (error: invalid_request)');
  assert.equal(result.ok, false);
});

test('after a rate limit the retry can end in a drop kind, and the next account answers', async () => {
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('rate_limit', 0.01), fail('billing_error', 0.02)], BH2: [ok('V', 1)] }),
    { sleep: noSleep },
  );
  assert.equal(result.outcome, 'V');
  assert.deepStrictEqual(
    result.attempts.map((a) => [a.label, a.errorKind, a.retried]),
    [
      ['BH1', 'rate_limit', false],
      ['BH1', 'billing_error', true],
      ['BH2', undefined, false],
    ],
  );
});

test('after a rate limit a server_error on the retry moves on: one retry per account in total, no extra sleep', async () => {
  const log = [];
  const { sleep, calls } = fakeSleep(log);
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('rate_limit', 0), fail('server_error', 0)], BH2: [ok('V', 1)] }, log),
    { sleep },
  );
  assert.deepStrictEqual(log, [
    'attempt BH1',
    'sleep 30000',
    'sleep done',
    'attempt BH1',
    'attempt BH2',
  ]);
  assert.deepStrictEqual(calls, [30000]);
  assert.equal(result.outcome, 'V');
});

// ---------------------------------------------------------------------------
// server_error: retry the same account once, with no wait, then move on
// ---------------------------------------------------------------------------

test('server_error: retries the same account once with no sleep', async () => {
  const log = [];
  const { sleep, calls } = fakeSleep(log);
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('server_error', 0.03), ok('V', 0.8)] }, log),
    { sleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1']);
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'server_error', costUsd: 0.03, retried: false },
    { label: 'BH1', costUsd: 0.8, retried: true },
  ]);
  assert.equal(result.outcome, 'V');
});

test('server_error twice: moves on to the next account after exactly one retry', async () => {
  const log = [];
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('server_error', 0.03), fail('server_error', 0.04)], BH2: [ok('V', 1)] }, log),
    { sleep: noSleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1', 'attempt BH2']);
  assert.equal(result.outcome, 'V');
});

test('server_error then rate_limit on the retry: moves on with no sleep, the retry is already used', async () => {
  const log = [];
  const { sleep, calls } = fakeSleep(log);
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('server_error', 0), fail('rate_limit', 0)], BH2: [ok('V', 1)] }, log),
    { sleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1', 'attempt BH2']);
  assert.deepStrictEqual(calls, []);
  assert.equal(result.outcome, 'V');
});

// ---------------------------------------------------------------------------
// Anything else: stop with NO VERDICT (error: <kind>)
// ---------------------------------------------------------------------------

for (const kind of STOP_KINDS) {
  test(`${kind}: stops with NO VERDICT (error: ${kind}); no failover, no sleep, the cost is kept`, async () => {
    const log = [];
    const { sleep, calls } = fakeSleep(log);
    const result = await runWithFailover([A, B], scripted({ BH1: [fail(kind, 0.3)] }, log), { sleep });
    assert.equal(result.ok, false);
    assert.equal(result.outcome, `NO VERDICT (error: ${kind})`);
    assert.deepStrictEqual(result.attempts, [
      { label: 'BH1', errorKind: kind, costUsd: 0.3, retried: false },
    ]);
    assert.deepStrictEqual(log, ['attempt BH1']);
    assert.deepStrictEqual(calls, []);
  });
}

// ---------------------------------------------------------------------------
// The account cap
// ---------------------------------------------------------------------------

const billingOn = (...labels) =>
  Object.fromEntries(labels.map((label) => [label, [fail('billing_error', 0.01)]]));

test('default maxAccounts is 2: a third account is never called', async () => {
  const log = [];
  const result = await runWithFailover([A, B, C], scripted(billingOn('BH1', 'BH2', 'GOGOCASH'), log), {
    sleep: noSleep,
  });
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH2']);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
  assert.equal(result.attempts.length, 2);
});

test('an explicit undefined maxAccounts also means 2', async () => {
  const log = [];
  await runWithFailover([A, B, C], scripted(billingOn('BH1', 'BH2', 'GOGOCASH'), log), {
    sleep: noSleep,
    maxAccounts: undefined,
  });
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH2']);
});

test('maxAccounts: 3 lets all three accounts be tried', async () => {
  const log = [];
  const result = await runWithFailover([A, B, C], scripted(billingOn('BH1', 'BH2', 'GOGOCASH'), log), {
    sleep: noSleep,
    maxAccounts: 3,
  });
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH2', 'attempt GOGOCASH']);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
});

test('maxAccounts: 1 tries only the first account', async () => {
  const log = [];
  const result = await runWithFailover([A, B], scripted(billingOn('BH1', 'BH2'), log), {
    sleep: noSleep,
    maxAccounts: 1,
  });
  assert.deepStrictEqual(log, ['attempt BH1']);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
});

test('maxAccounts: 0 tries nothing', async () => {
  const log = [];
  const result = await runWithFailover([A, B], scripted({}, log), { sleep: noSleep, maxAccounts: 0 });
  assert.deepStrictEqual(log, []);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
  assert.deepStrictEqual(result.attempts, []);
});

for (const bad of [-1, 1.5, Number.NaN, '2', null, Number.POSITIVE_INFINITY, {}]) {
  test(`an invalid maxAccounts (${typeof bad === 'object' ? JSON.stringify(bad) : String(bad)}) fails closed: no attempt is made`, async () => {
    const log = [];
    const result = await runWithFailover([A, B], scripted({ BH1: [ok('V', 1)], BH2: [ok('V', 1)] }, log), {
      sleep: noSleep,
      maxAccounts: bad,
    });
    assert.deepStrictEqual(log, []);
    assert.equal(result.outcome, 'NO VERDICT (no account)');
    assert.equal(result.ok, false);
  });
}

test('a retry does not use up an account slot: BH1 (2 calls) and BH2 are both tried under the default cap', async () => {
  const log = [];
  const result = await runWithFailover(
    [A, B, C],
    scripted(
      { BH1: [fail('server_error', 0), fail('server_error', 0)], BH2: [ok('V', 1)], GOGOCASH: [ok('X', 1)] },
      log,
    ),
    { sleep: noSleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1', 'attempt BH2']);
  assert.equal(result.outcome, 'V');
});

test('the cap holds after retries: two accounts that each retry still leave a third untouched', async () => {
  const log = [];
  const result = await runWithFailover(
    [A, B, C],
    scripted(
      {
        BH1: [fail('server_error', 0), fail('server_error', 0)],
        BH2: [fail('server_error', 0), fail('server_error', 0)],
        GOGOCASH: [ok('X', 1)],
      },
      log,
    ),
    { sleep: noSleep },
  );
  assert.deepStrictEqual(log, ['attempt BH1', 'attempt BH1', 'attempt BH2', 'attempt BH2']);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
});

test('an empty list gives NO VERDICT (no account) and calls nothing', async () => {
  const log = [];
  const { sleep, calls } = fakeSleep(log);
  const result = await runWithFailover([], scripted({}, log), { sleep });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'NO VERDICT (no account)');
  assert.deepStrictEqual(result.attempts, []);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(calls, []);
});

test('a full run: BH1 rate-limits twice, BH2 is billed out, GOGOCASH is never tried; every cost is kept', async () => {
  const log = [];
  const { sleep } = fakeSleep(log);
  const result = await runWithFailover(
    [A, B, C],
    scripted(
      {
        BH1: [fail('rate_limit', 0.01), fail('overloaded', 0.02)],
        BH2: [fail('billing_error', 0.03)],
        GOGOCASH: [ok('V', 1)],
      },
      log,
    ),
    { sleep, rateLimitWaitMs: 5 },
  );
  assert.equal(result.outcome, 'NO VERDICT (no account)');
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'rate_limit', costUsd: 0.01, retried: false },
    { label: 'BH1', errorKind: 'overloaded', costUsd: 0.02, retried: true },
    { label: 'BH2', errorKind: 'billing_error', costUsd: 0.03, retried: false },
  ]);
  assert.deepStrictEqual(log, [
    'attempt BH1',
    'sleep 5',
    'sleep done',
    'attempt BH1',
    'attempt BH2',
  ]);
});

// ---------------------------------------------------------------------------
// A thrown attempt
// ---------------------------------------------------------------------------

function throwsOnce(value) {
  let calls = 0;
  return {
    attemptOne: (account) => {
      calls += 1;
      if (calls === 1) throw value;
      return ok('V', 1);
    },
    count: () => calls,
  };
}

test('a synchronous throw is NO VERDICT (error: thrown): no failover, cost unknown, nothing rejects', async () => {
  const { attemptOne, count } = throwsOnce(new Error('boom'));
  const result = await runWithFailover([A, B], attemptOne, { sleep: noSleep });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'thrown', costUsd: null, retried: false },
  ]);
  assert.equal(count(), 1);
});

test('a rejected promise is handled the same way', async () => {
  let calls = 0;
  const result = await runWithFailover(
    [A, B],
    async () => {
      calls += 1;
      throw new Error('rejected');
    },
    { sleep: noSleep },
  );
  assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  assert.equal(calls, 1);
});

for (const value of ['a string', undefined, null, 42]) {
  test(`a thrown non-Error (${String(value)}) is handled the same way`, async () => {
    const { attemptOne } = throwsOnce(value);
    const result = await runWithFailover([A, B], attemptOne, { sleep: noSleep });
    assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  });
}

test('a throw on the retry keeps the first attempt and marks the second as the retry', async () => {
  let calls = 0;
  const attemptOne = async () => {
    calls += 1;
    if (calls === 1) return fail('rate_limit', 0.02);
    throw new Error('second call broke');
  };
  const result = await runWithFailover([A, B], attemptOne, { sleep: noSleep });
  assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'rate_limit', costUsd: 0.02, retried: false },
    { label: 'BH1', errorKind: 'thrown', costUsd: null, retried: true },
  ]);
  assert.equal(calls, 2);
});

test('the text of a thrown error never reaches the result (it could hold a key)', async () => {
  const fakeKey = 'sk-' + 'ant-' + 'x'.repeat(24);
  const { attemptOne } = throwsOnce(new Error(`request failed with key ${fakeKey}`));
  const result = await runWithFailover([A], attemptOne, { sleep: noSleep });
  assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  assert.equal(JSON.stringify(result).includes(fakeKey), false);
});

test('a sleep that rejects ends the run with NO VERDICT (error: thrown) and keeps the attempts so far', async () => {
  const log = [];
  const result = await runWithFailover([A, B], scripted({ BH1: [fail('rate_limit', 0.02)] }, log), {
    sleep: async () => {
      throw new Error('timer broke');
    },
  });
  assert.equal(result.outcome, 'NO VERDICT (error: thrown)');
  assert.deepStrictEqual(result.attempts, [
    { label: 'BH1', errorKind: 'rate_limit', costUsd: 0.02, retried: false },
  ]);
  assert.deepStrictEqual(log, ['attempt BH1']);
});

// ---------------------------------------------------------------------------
// Costs
// ---------------------------------------------------------------------------

for (const [input, expected] of [
  [0, 0],
  [0.0001, 0.0001],
  [12.5, 12.5],
  [-0.01, null],
  [Number.NaN, null],
  [Number.POSITIVE_INFINITY, null],
  ['0.5', null],
  [undefined, null],
  [null, null],
]) {
  test(`costUsd ${String(input)} is recorded as ${String(expected)} (unknown is null, never 0)`, async () => {
    const failed = await runWithFailover([A], async () => ({ ok: false, errorKind: 'invalid_request', costUsd: input }), {
      sleep: noSleep,
    });
    assert.equal(failed.attempts[0].costUsd, expected);
    const succeeded = await runWithFailover([A], async () => ({ ok: true, verdict: 'V', costUsd: input }), {
      sleep: noSleep,
    });
    assert.equal(succeeded.attempts[0].costUsd, expected);
  });
}

test('the cost of every failed attempt is kept, in call order, across accounts', async () => {
  const result = await runWithFailover(
    [A, B],
    scripted({ BH1: [fail('server_error', 0.01), fail('billing_error', 0.02)], BH2: [ok('V', 0.9)] }),
    { sleep: noSleep },
  );
  assert.deepStrictEqual(
    result.attempts.map((a) => a.costUsd),
    [0.01, 0.02, 0.9],
  );
});

// ---------------------------------------------------------------------------
// Results that do not match the contract
// ---------------------------------------------------------------------------

const MALFORMED = [
  undefined,
  null,
  'oops',
  42,
  true,
  {},
  { ok: 'yes', verdict: 'V' },
  { ok: 1, verdict: 'V' },
  { ok: true },
  { ok: true, verdict: null },
  { ok: true, verdict: undefined },
];

for (const [index, result] of MALFORMED.entries()) {
  test(`malformed attempt result #${index} is NO VERDICT (error: malformed) and stops the run`, async () => {
    let calls = 0;
    const out = await runWithFailover(
      [A, B],
      async () => {
        calls += 1;
        return result;
      },
      { sleep: noSleep },
    );
    assert.equal(out.ok, false);
    assert.equal(out.outcome, 'NO VERDICT (error: malformed)');
    assert.equal(out.attempts[0].errorKind, 'malformed');
    assert.equal(calls, 1);
  });
}

test('a malformed result that still carries a readable cost keeps the cost', async () => {
  const out = await runWithFailover([A], async () => ({ ok: true, costUsd: 0.2 }), { sleep: noSleep });
  assert.equal(out.outcome, 'NO VERDICT (error: malformed)');
  assert.equal(out.attempts[0].costUsd, 0.2);
});

test('a non-object result has unknown cost', async () => {
  const out = await runWithFailover([A], async () => 'oops', { sleep: noSleep });
  assert.equal(out.attempts[0].costUsd, null);
});

for (const kind of [undefined, null, '', 7, {}]) {
  test(`a failure with no usable errorKind (${JSON.stringify(kind) ?? 'undefined'}) is reported as unknown`, async () => {
    const out = await runWithFailover([A, B], async () => ({ ok: false, errorKind: kind, costUsd: 0.1 }), {
      sleep: noSleep,
    });
    assert.equal(out.outcome, 'NO VERDICT (error: unknown)');
    assert.equal(out.attempts[0].errorKind, 'unknown');
  });
}

// ---------------------------------------------------------------------------
// errorKind text that reaches the verdict line
// ---------------------------------------------------------------------------

for (const bad of [
  'has space',
  'new\nline',
  'VERDICT: PASS',
  'paren)',
  'dash-ed',
  'caf' + String.fromCharCode(0xe9),
  'a|b',
  'x'.repeat(65),
  'billing_error\n',
  'rate_limit ',
]) {
  test(`errorKind ${JSON.stringify(bad)} is replaced by "unknown" so it cannot shape the verdict line`, async () => {
    const out = await runWithFailover([A, B], async () => ({ ok: false, errorKind: bad, costUsd: 0 }), {
      sleep: noSleep,
    });
    assert.equal(out.outcome, 'NO VERDICT (error: unknown)');
    assert.equal(out.attempts[0].errorKind, 'unknown');
  });
}

test('a 64-character kind is kept as is', async () => {
  const kind = 'k'.repeat(64);
  const out = await runWithFailover([A], async () => ({ ok: false, errorKind: kind, costUsd: 0 }), {
    sleep: noSleep,
  });
  assert.equal(out.outcome, `NO VERDICT (error: ${kind})`);
});

test('kinds match exactly and case-sensitively: RATE_LIMIT is not rate_limit', async () => {
  const log = [];
  const out = await runWithFailover([A, B], scripted({ BH1: [fail('RATE_LIMIT', 0)] }, log), {
    sleep: noSleep,
  });
  assert.equal(out.outcome, 'NO VERDICT (error: RATE_LIMIT)');
  assert.deepStrictEqual(log, ['attempt BH1']);
});

// ---------------------------------------------------------------------------
// Arguments and inputs
// ---------------------------------------------------------------------------

test('a bad argument rejects with a TypeError before any attempt is made', async () => {
  let calls = 0;
  const attemptOne = async () => {
    calls += 1;
    return ok('V', 1);
  };
  await assert.rejects(runWithFailover('nope', attemptOne, { sleep: noSleep }), TypeError);
  await assert.rejects(runWithFailover(null, attemptOne, { sleep: noSleep }), TypeError);
  await assert.rejects(runWithFailover([A], 'nope', { sleep: noSleep }), TypeError);
  const noSleepMessage = /options\.sleep must be a function/;
  await assert.rejects(runWithFailover([A], attemptOne), noSleepMessage);
  await assert.rejects(runWithFailover([A], attemptOne, null), noSleepMessage);
  await assert.rejects(runWithFailover([A], attemptOne, {}), noSleepMessage);
  await assert.rejects(runWithFailover([A], attemptOne, { sleep: 'nope' }), noSleepMessage);
  assert.equal(calls, 0);
});

test('an account without a string label is recorded as "unknown" and does not throw', async () => {
  const out = await runWithFailover([{}], async () => ok('V', 1), { sleep: noSleep });
  assert.equal(out.attempts[0].label, 'unknown');
  const nullAccount = await runWithFailover([null], async () => ok('V', 1), { sleep: noSleep });
  assert.equal(nullAccount.attempts[0].label, 'unknown');
});

test('inputs are not modified and each call returns a fresh attempts array', async () => {
  const accounts = Object.freeze([A, B]);
  const first = await runWithFailover(accounts, scripted({ BH1: [ok('V', 1)] }), { sleep: noSleep });
  const second = await runWithFailover(accounts, scripted({ BH1: [ok('V', 1)] }), { sleep: noSleep });
  assert.deepStrictEqual(accounts, [A, B]);
  assert.notEqual(first.attempts, second.attempts);
});
