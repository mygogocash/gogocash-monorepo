import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Drift guard: every kill switch the API reads must appear in the runbook.
 *
 * WHY THIS EXISTS
 *
 * `knowledge/delivery/kill-switches.md` is what an operator opens during an
 * incident. A switch that is not in that table is not reachable under pressure —
 * it exists only for whoever wrote it, and only while they remember it.
 *
 * This was not hypothetical. The since-retired native admin session switch
 * gated two admin auth endpoints and was absent from the table for most of its
 * life;
 * `REFERRAL_BONUS_ENABLED` and `STUCK_RESERVATION_AUTOCLEAR_ENABLED` both
 * describe themselves as "kill switch" in their own doc comments and were
 * absent too. Nothing caught it, because nothing was looking.
 *
 * The allowlist below is the other half of the guard. A flag is either
 * documented or explicitly declared not-a-kill-switch WITH A REASON — silence
 * is not an available answer.
 */

const API_SRC = path.resolve(__dirname, '..');
const RUNBOOK = path.resolve(
  __dirname,
  '../../../../knowledge/delivery/kill-switches.md',
);

/**
 * Flags that toggle observability only. Turning one off loses telemetry and
 * changes no product behaviour, so an operator reaching for the runbook mid
 * incident does not need them — listing them would be noise in the table that
 * matters.
 */
const NOT_A_KILL_SWITCH: Readonly<Record<string, string>> = {
  POSTHOG_ENABLED: 'Vendor analytics client. No product behaviour.',
  GA4_MEASUREMENT_PROTOCOL_ENABLED:
    'One analytics destination. No product behaviour.',
  GOTOTRACK_ENABLED:
    'Legacy typo alias; documented in the table under GOGOTRACK_ENABLED.',
  POSTHOG_LOGS_ENABLED:
    'Dual-writes Nest logs to PostHog. Losing it loses log shipping, not behaviour.',
  POSTHOG_TRACING_ENABLED:
    'OTLP trace export. Losing it loses traces, not behaviour.',
};

/**
 * Matches how a flag is actually READ, not merely mentioned.
 *
 * A bare /[A-Z_]+_ENABLED/ scan looked simpler and was wrong: it matched
 * `PARTNER_SOME_PARTNER_V2_ENABLED` out of a comment illustrating a naming
 * pattern, and `MYCASHBACK_ACCOUNT_LINKING_ENABLED` out of a plain
 * `const ... = false` that is not an environment variable at all. Documenting
 * either would put fiction in an incident runbook.
 */
const FLAG_PATTERNS: readonly RegExp[] = [
  // process.env.X / env.X / this.environment.X
  /(?:process\.env|\benv|\benvironment)\.([A-Z][A-Z0-9_]*_ENABLED)\b/g,
  // env['X'] / env[SOME_CONST] is covered by the literal form below
  /(?:process\.env|\benv)\[\s*['"`]([A-Z][A-Z0-9_]*_ENABLED)['"`]\s*\]/g,
  // readEnv('X') / enabled('X') and similar single-argument accessors
  /\b\w+\(\s*['"`]([A-Z][A-Z0-9_]*_ENABLED)['"`]\s*\)/g,
  // const FLAG = 'X' — the name held in a constant, then read via env[FLAG]
  /=\s*['"`]([A-Z][A-Z0-9_]*_ENABLED)['"`]/g,
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    // Specs are excluded: a flag named only in a test is not a flag the
    // running API reads, and including them would let a test document itself.
    if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
    return [full];
  });
}

function flagsReadByApi(): string[] {
  const found = new Set<string>();
  for (const file of sourceFiles(API_SRC)) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of FLAG_PATTERNS) {
      for (const match of source.matchAll(pattern)) found.add(match[1]);
    }
  }
  return [...found].sort();
}

describe('kill-switch inventory', () => {
  const runbook = readFileSync(RUNBOOK, 'utf8');
  const flags = flagsReadByApi();

  it('finds the flags at all, so a broken scan cannot pass vacuously', () => {
    // A regex that matches nothing would make every assertion below trivially
    // true. Anchor on switches that must always exist.
    expect(flags).toContain('WITHDRAWALS_ENABLED');
    expect(flags).toContain('ADMIN_MCP_SESSION_ENABLED');
    expect(flags).toContain('ADMIN_MCP_WRITES_ENABLED');
    expect(flags.length).toBeGreaterThan(10);
  });

  it('documents every kill switch the API reads', () => {
    // Reported as a list rather than per-flag: adding a subsystem usually adds
    // several at once, and failing on all of them names the whole job.
    const undocumented = flags.filter(
      (flag) => !(flag in NOT_A_KILL_SWITCH) && !runbook.includes(flag),
    );
    expect({
      undocumented,
      fix: 'Add a row to knowledge/delivery/kill-switches.md saying what setting it does, or add it to NOT_A_KILL_SWITCH with a reason.',
    }).toEqual({ undocumented: [], fix: expect.any(String) });
  });

  it('requires a stated reason for every excluded flag', () => {
    const unexplained = Object.entries(NOT_A_KILL_SWITCH)
      .filter(([, reason]) => reason.trim().length <= 20)
      .map(([flag]) => flag);
    expect(unexplained).toEqual([]);
  });

  it('does not carry allowlist entries for flags the API no longer reads', () => {
    // A stale exemption is how a re-introduced flag slips through silently.
    const stale = Object.keys(NOT_A_KILL_SWITCH).filter(
      (flag) => !flags.includes(flag),
    );
    expect(stale).toEqual([]);
  });

  it('registers PUSH_ENABLED and records that it fails closed', () => {
    // Push is the first switch in this repo that fails CLOSED: the repo idiom
    // is `value !== '0'`, which sends when the variable is absent or misspelled.
    // An operator reading the table must see which way this one defaults, or
    // they will assume the idiom they know from every other row.
    expect(flags).toContain('PUSH_ENABLED');
    expect(runbook).toMatch(/PUSH_ENABLED[^|]*\|[^|]*fail-closed/i);
    expect(runbook).toMatch(/PUSH_ENABLED[\s\S]{0,400}?literal `1`/);
  });

  it('registers GOLINK_PREVIEW_REQUIRE_SIGNIN, which the _ENABLED scan cannot see', () => {
    // #2587. Not an `_ENABLED` name, so the scan above misses it; pinned by
    // hand instead. It only tightens a route (literal `1` = member-only
    // POST /golink/preview), and unsetting it is the rollback, so an operator
    // must find it in the table and see which way it defaults.
    const guardSource = readFileSync(
      path.join(API_SRC, 'golink/golink-preview-sign-in.guard.ts'),
      'utf8',
    );
    expect(guardSource).toContain("'GOLINK_PREVIEW_REQUIRE_SIGNIN'");
    expect(runbook).toMatch(
      /GOLINK_PREVIEW_REQUIRE_SIGNIN[^|]*\|[^|]*fail-closed/i,
    );
    expect(runbook).toMatch(
      /GOLINK_PREVIEW_REQUIRE_SIGNIN[\s\S]{0,400}?literal `1`/,
    );
  });

  it('registers RETIRED_PASSWORD_UIDS_INDEX_READY, which the _ENABLED scan cannot see (#4430)', () => {
    // Not an `_ENABLED` name, so the scan above misses it; pinned by hand.
    // Off, registration does not ask `retired_password_uids`; on, it asks
    // through a query hinted to the migration's index, which fails closed.
    // An operator must find it, the migration it waits for, and the exact
    // value that turns it on.
    const source = readFileSync(
      path.join(API_SRC, 'user/retired-password-uids-index.migration.ts'),
      'utf8',
    );
    expect(source).toContain("'RETIRED_PASSWORD_UIDS_INDEX_READY'");
    expect(runbook).toMatch(
      /RETIRED_PASSWORD_UIDS_INDEX_READY[\s\S]{0,400}?exact `true`/,
    );
    expect(runbook).toMatch(
      /RETIRED_PASSWORD_UIDS_INDEX_READY[\s\S]{0,1500}?migrate:retired-password-uids-index/,
    );
  });

  it('registers MEMBER_MERGE_ENABLED as fail-closed, what it refuses, and how a rollback drains (#4336)', () => {
    // D9: the merge write moves money, so the switch fails CLOSED and only the
    // literal `1` opens it. The operator must also see that unsetting it
    // redeploys gogocash-api and the old instance keeps answering for up to
    // 30 s while it drains (#5139 review), so "unset" is not instant.
    expect(flags).toContain('MEMBER_MERGE_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'admin/member-merge/member-merge-switch.ts'),
      'utf8',
    );
    expect(switchSource).toContain("process.env.MEMBER_MERGE_ENABLED === '1'");
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `MEMBER_MERGE_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toMatch(/literal `1`/);
    expect(row).toContain('Merging accounts is switched off.');
    expect(row).toContain('switched_off');
    expect(row).toContain('501');
    expect(row).toMatch(/redeploy/i);
    expect(row).toMatch(/30 s/);
  });

  it('registers REWARD_BATCH_ENABLED as fail-closed, what it needs and what it answers off (#3504)', () => {
    // BE-12 S1: the reward list moves money, so the switch fails CLOSED and
    // only the literal `1` opens it. It also needs the reward record switch,
    // and a row that pays later stays refused until S2 ships.
    expect(flags).toContain('REWARD_BATCH_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'admin/rewards/reward-list-switch.ts'),
      'utf8',
    );
    expect(switchSource).toContain("env[REWARD_BATCH_ENABLED_ENV] === '1'");
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `REWARD_BATCH_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toMatch(/literal `1`/);
    expect(row).toContain('REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1');
    expect(row).toContain('REWARD_BATCH_DISABLED');
    expect(row).toContain(
      'Giving a list of rewards is switched off. Nothing was given.',
    );
    expect(row).toContain('REWARD_SCHEDULE_DISABLED');
    expect(row).toMatch(/roll back/i);
  });

  it('registers REWARD_SCHEDULE_ENABLED as fail-closed, on both services, with what it needs and what it answers off (#3504)', () => {
    // BE-12 S2: a later payout moves money when the worker pays it, so the
    // switch fails CLOSED and only the literal `1` opens it. It needs the
    // reward record switch; the worker also needs the idempotency index and
    // the cron owner, so it is set on the API and on the worker.
    expect(flags).toContain('REWARD_SCHEDULE_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'admin/rewards/reward-schedule-switch.ts'),
      'utf8',
    );
    expect(switchSource).toContain("env[REWARD_SCHEDULE_ENABLED_ENV] === '1'");
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `REWARD_SCHEDULE_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toMatch(/literal `1`/);
    expect(row).toContain('REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1');
    expect(row).toContain('REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY=true');
    expect(row).toContain('REWARD_SCHEDULE_DISABLED');
    expect(row).toContain(
      'Paying a reward later is switched off. Nothing in the list was given.',
    );
    expect(row).toContain('`gogocash-api`');
    expect(row).toContain('`gogocash-worker`');
    expect(row).toContain('CRON_ENABLED');
    expect(row).toMatch(/roll back/i);
  });

  it('registers ADMIN_POINT_GRANT_SCHEDULE_ENABLED as fail-closed, with what it answers off, the cron that writes nothing, and that Give now ignores it (#4970 S2)', () => {
    // BE-13 S2: giving points later or after approval will move points when
    // the worker gives them, so the switch fails CLOSED and only the literal
    // `1` opens it. S2 builds the refusal and a job that writes nothing; the
    // founder must not turn it on until the slice that credits points ships.
    expect(flags).toContain('ADMIN_POINT_GRANT_SCHEDULE_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'point/admin-point-grant-schedule-switch.ts'),
      'utf8',
    );
    expect(switchSource).toContain(
      "env[ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV] === '1'",
    );
    const row = runbook
      .split('\n')
      .find((line) =>
        line.startsWith('| `ADMIN_POINT_GRANT_SCHEDULE_ENABLED`'),
      );
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toMatch(/literal `1`/);
    expect(row).toContain('POINT_GRANT_SCHEDULE_DISABLED');
    expect(row).toContain(
      'Giving points later or after approval is switched off. Nothing was given.',
    );
    expect(row).toContain('POST /point/admin-point-grants');
    expect(row).toContain('POST /point/admin-point-grants/:id/approve');
    expect(row).toContain('`gogocash-api`');
    expect(row).toContain('`gogocash-worker`');
    expect(row).toContain('CRON_ENABLED');
    expect(row).toContain('AdminPointGrantScheduleCron');
    expect(row).toMatch(/writes nothing/i);
    expect(row).toContain('POST /point/admin-create-point');
    expect(row).toMatch(/does not read/i);
    expect(row).toMatch(/must not (?:be )?(?:turn|flip)/i);
    expect(row).toMatch(/roll back/i);
  });

  it('registers the cancel of a later payout on the REWARD_SCHEDULE_ENABLED row: no switch, its 409s and the status list, and production no longer held back (#3504 S2b)', () => {
    // BE-12 S2b: decision A says a later payout can be cancelled until it
    // pays. The cancel ships here, so the row drops the "not in production
    // before S2b" hold (S2a review INFO-4(b): pinned as its replacement).
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `REWARD_SCHEDULE_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toContain('POST /admin/rewards/scheduled/:id/cancel');
    expect(row).toContain('reward.schedule_cancelled');
    expect(row).toContain('REWARD_ALREADY_PAID');
    expect(row).toContain('REWARD_NOT_SCHEDULED');
    expect(row).toMatch(/also while this switch is off/);
    expect(row).toContain('GET /admin/rewards?status=');
    expect(row).not.toContain('Not in production before #3504 S2b ships');
  });

  it('registers SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED as fail-closed, what it refuses, and the holds it leaves with no release (#5305)', () => {
    // An admin's Remove flag is a release into the withdrawable balance
    // (HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED), so refusing it for the system's
    // flags is opt-in and only the literal `1` turns it on. The operator must
    // see what it answers, where the refusal is recorded, and that a system
    // flag Held conversions does not list then has no release at all.
    expect(flags).toContain('SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'admin/transactions/system-flag-removal-switch.ts'),
      'utf8',
    );
    expect(switchSource).toContain(
      "env[SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED_ENV] === '1'",
    );
    const row = runbook
      .split('\n')
      .find((line) =>
        line.startsWith('| `SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED`'),
      );
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toMatch(/literal `1`/);
    expect(row).toContain('409 `TRANSACTION_SYSTEM_HOLD`');
    expect(row).toContain('transaction.flag_refused');
    expect(row).toContain('HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED');
    expect(row).toContain('missing_merchant_id');
    expect(row).toContain('backfill:transaction-flag-market');
  });

  it('registers WELCOME_EMAIL_ENABLED as fail-closed with its two triggers and what it does not cover (#5726 slice 5.6)', () => {
    // The welcome email is the founder's switch-on. An operator reading the
    // row must see that it is off unless the literal `1`, when it can send,
    // and what never will, or they will assume it welcomes every new member.
    expect(flags).toContain('WELCOME_EMAIL_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'notification/welcome-email-enabled.ts'),
      'utf8',
    );
    expect(switchSource).toContain("env[WELCOME_EMAIL_ENABLED_ENV] === '1'");
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `WELCOME_EMAIL_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toContain('**Default off.**');
    expect(row).toMatch(/literal `1`/);
    // The two moments that can send, named by route so an operator can find them.
    expect(row).toContain('`PATCH /user/locale`');
    expect(row).toContain('`POST /auth/link/email-password`');
    // What it never does: promote, push, or reach members who verified earlier.
    expect(row).toContain('nothing promotional');
    expect(row).toContain('email only');
    expect(row).toContain('**Not covered:**');
  });

  it('registers CONVERSION_UPDATE_GUARD_ENABLED as fail-closed, legacy path only, with what a miss answers and logs (#6358 Part 2 A1)', () => {
    // The guard on the legacy conversion update has its own switch (founder
    // decision, 15 Nov 2026), on only at the literal `1`. An operator must see
    // that off is today's last write wins, that on can answer `stale` and
    // which log says so, that the task-v2 path is not touched, and that
    // switching it on in production is the founder's.
    expect(flags).toContain('CONVERSION_UPDATE_GUARD_ENABLED');
    const switchSource = readFileSync(
      path.join(API_SRC, 'quest-task-engine/conversion-lifecycle.service.ts'),
      'utf8',
    );
    expect(switchSource).toContain(
      "env.CONVERSION_UPDATE_GUARD_ENABLED === '1'",
    );
    const row = runbook
      .split('\n')
      .find((line) => line.startsWith('| `CONVERSION_UPDATE_GUARD_ENABLED`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/fail-closed/i);
    expect(row).toContain('**Default off.**');
    expect(row).toMatch(/literal `1`/);
    expect(row).toMatch(/last write wins/);
    expect(row).toContain('`updatedAt`, `conversion_status` and `payout`');
    expect(row).toContain('legacy path only');
    expect(row).toContain('`stale`');
    expect(row).toContain('`conversion_update_raced`');
    expect(row).toContain('`precondition_failed`');
    expect(row).toContain('`gogocash-worker`');
    expect(row).toContain("Fronk's go");
    expect(row).toMatch(/To undo:\*\* unset it/);
    // Fresh review of #6494: the first-save change for orders keyed by
    // provider identity, and that amounts are not re-judged.
    expect(row).toContain('#6501');
    expect(row).toContain('status order only, not the amount');
    // A1b (#6358 Part 2): the two prerequisites A1 listed shipped. The guard
    // compares stored types, a guard `stale` on the reviewed release is a lost
    // race that records nothing, and the lifecycle's own refusals stay
    // permanent.
    expect(row).toContain(
      '**Before turning it on:** no code prerequisite is left',
    );
    expect(row).toContain('values as stored');
    expect(row).toContain('text, NaN or Decimal128');
    expect(row).toContain('a guard `stale` is a lost race');
    expect(row).toContain('records no refusal, and the next press releases');
    expect(row).toContain('permanent `lifecycle_rejected`');
    expect(row).not.toContain('can no longer be released');
    // A3 (#6358 Part 2): writes made under the scheduler write fence always
    // use the guard, so this switch does not turn it off for them, and the
    // production count of stored types is a prerequisite again (fresh review
    // of #6523): a confirming read before this switch or the lock goes on.
    expect(row).toContain(
      '**Writes under the scheduler write fence use the guard whatever this switch says**',
    );
    expect(row).toContain('`SCHEDULER_LOCK_ENABLED=1`');
    expect(row).toContain('from A4 on');
    expect(row).not.toContain('will make writes made under');
    expect(row).toContain('a read-only production count of `conversions` rows');
    expect(row).toContain('not of type int, long or double');
    expect(row).toContain('whose `updatedAt` is present but not a date');
    expect(row).toContain('would answer `stale` on every write');
    expect(row).toContain('fenced writes keep the guard');
  });

  it('documents founder decision Q3 in the scheduler lock and cashback lock rows: a fenced write whose first lock fails is delayed on both lifecycle paths (#6358 Q3 legacy)', () => {
    // Founder decisions Q3 ("Yes, delay it") and "Q3 legacy: A" (15 Nov
    // 2026). An operator switching the lock on must see that a failed first
    // cashback lock now holds that order's notice until the next pull, on
    // both paths, which log line says so, that any error the lock throws
    // does it (a database error or a fault in the lock itself, as on task-v2
    // since A3) while its business answers never do, and that postbacks and
    // admin writes still fail open.
    const rowOf = (flag: string) =>
      runbook.split('\n').find((line) => line.startsWith(`| \`${flag}\``));
    const scheduler = rowOf('SCHEDULER_LOCK_ENABLED');
    expect(scheduler).toBeDefined();
    expect(scheduler).toContain('founder decision Q3');
    expect(scheduler).toContain('on both lifecycle paths');
    expect(scheduler).toContain('`notice=delayed`');
    expect(scheduler).toContain('throws any error');
    expect(scheduler).not.toContain('fails with a database error');
    const cashback = rowOf('CASHBACK_LOCK_ENABLED');
    expect(cashback).toBeDefined();
    expect(cashback).toContain('founder decision Q3');
    expect(cashback).toContain('on both lifecycle paths');
    expect(cashback).toContain(
      '`cashback_lock_failed ... stage=before_write ... notice=delayed`',
    );
    expect(cashback).toContain(
      'Any error the lock throws delays the notice: a database error, or a fault in the lock itself',
    );
    expect(cashback).not.toContain('Only a database error delays');
    expect(cashback).toContain('`involve_pull_row_failed`');
    expect(cashback).toContain('postbacks and admin writes still fail open');
    // #6358 Q3 legacy review: the nightly re-read names its stuck orders in
    // the same email, and the quest score re-pull can be held only by a lock
    // read that keeps failing (it re-pulls open orders, which the first lock
    // reads but never writes).
    expect(cashback).toContain('`involve_reconciliation_row_failed`');
    // #6358 review of #6550: the email keeps the first send of a partner's
    // day, so it names every stuck order of that partner, whichever job sends
    // it, and the other networks' re-read names its own in its own email.
    expect(cashback).not.toContain('both name it in the stuck-orders email');
    expect(cashback).toContain(
      'names every order of that partner that is stuck and failed within 36 hours',
    );
    expect(cashback).toContain('whichever job sends it first');
    // Review of #6559: an order a later read saved is no longer named.
    expect(cashback).toContain(
      'An order a later read saves leaves the list at once',
    );
    expect(cashback).toContain('`partner_reread_row_failed`');
    expect(cashback).toContain("that partner's own stuck-orders email");
    expect(cashback).toContain('only a lock read that keeps failing');
    expect(cashback).not.toContain('stops at it');
  });

  it('keeps the mock-auth flag documented as never-on-in-production', () => {
    // TELEGRAM_MOCK_AUTH_ENABLED mints a JWT_SECRET-signed token from an
    // unvalidated, attacker-controlled sessionId, accepted platform-wide by
    // FirebaseAuthGuard. It is correctly default-deny in code; the runbook must
    // say so, because the failure mode is someone setting it, not forgetting to.
    expect(runbook).toContain('TELEGRAM_MOCK_AUTH_ENABLED');
    expect(runbook).toMatch(/TELEGRAM_MOCK_AUTH_ENABLED[^|]*\|[^|]*never/i);
  });
});
