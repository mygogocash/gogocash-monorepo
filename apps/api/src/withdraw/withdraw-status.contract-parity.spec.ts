/**
 * Fence: every money-path consumer of `withdraws.status` must source its
 * vocabulary from `withdraw-status.ts` (#1351).
 *
 * Same convention as mycashback-withdraw-gate.contract-parity.spec.ts, but the
 * thing being fenced is a Mongo predicate rather than a constant, so the fence
 * is a source scan. A behavioural test cannot catch this class of defect: each
 * inline `$in: ['pending','approved','paid']` is individually correct-looking
 * and only diverges from the others as the vocabulary evolves. The four copies
 * in withdraw.service.ts had already drifted from the admin whitelist, the
 * dashboard fold and both customer-app mappers by the time #1351 was filed.
 *
 * A drifted copy is not cosmetic. A status missing from a deduction filter is
 * money the ledger treats as unspent even though the payout already left, so
 * the customer can withdraw it a second time.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  canonicalWithdrawStatus,
  isSettledWithdrawStatus,
  WITHDRAW_ADMIN_SETTABLE_STATUSES,
  WITHDRAW_RESERVED_STATUSES,
  WITHDRAW_SETTLED_STATUSES,
} from './withdraw-status';
import {
  WITHDRAW_ADMIN_STATUSES,
  isAllowedWithdrawStatusTransition,
} from '../admin/restore-withdraw-fee-coupon';
import { SETTLED_WITHDRAW_STATUSES } from '../user/mycashback-withdraw-history';
import {
  WITHDRAW_SETTLED_STATUSES as contractSettled,
  canonicalWithdrawStatus as contractCanonical,
  isSettledWithdrawStatus as contractIsSettled,
} from '../../../../packages/contracts/src/index';

const API_SRC = join(__dirname, '..');

function read(relativePath: string): string {
  return readFileSync(join(API_SRC, relativePath), 'utf8');
}

/**
 * Matches an inline status array literal in any order, e.g.
 * `['pending', 'approved', 'paid']` or `['approved','pending','paid']`.
 * Deliberately narrow: it only fires on arrays built purely from the four
 * legacy status words, so unrelated string arrays are not flagged.
 */
const INLINE_STATUS_ARRAY =
  /\[\s*'(?:pending|approved|paid|completed|rejected)'(?:\s*,\s*'(?:pending|approved|paid|completed|rejected)')+\s*,?\s*\]/g;

describe('withdraw status vocabulary is centralised', () => {
  // Scoped to modules that declare MEMBERSHIP sets. Deliberately excludes
  // restore-withdraw-fee-coupon.ts: its remaining literals are the transition
  // RULE (which targets each source status may move to), which is domain logic
  // that has to be written down somewhere. Its vocabulary is fenced instead by
  // the two `agree with the source of truth` assertions below.
  it.each([
    'withdraw/withdraw.service.ts',
    'user/mycashback-withdraw-history.ts',
  ])(
    'withdraw status vocabulary > given the money-path module %s > then it declares no inline status array',
    (relativePath) => {
      const source = read(relativePath);
      const inline = source.match(INLINE_STATUS_ARRAY) ?? [];
      expect(inline).toEqual([]);
    },
  );

  it('withdraw status vocabulary > given the balance-deduction filters > then every one uses the shared reserved predicate', () => {
    // #6405 Part 25a + Wave 4D-4b: the balance gate's two deduction reads moved
    // into WithdrawReadPort's MongoDB adapter, and WithdrawService's remaining
    // reserved-status queries moved into WithdrawStorePort's MongoDB adapter.
    const source = [
      read('withdraw/withdraw.service.ts'),
      read('withdraw/withdraw-read.mongo.adapter.ts'),
      read('withdraw/withdraw-store.mongo.adapter.ts'),
    ].join('\n');
    // The four deduction sites identified in #1351. Each must call the shared
    // helper rather than spell the set out; if a fifth is added it inherits the
    // vocabulary for free.
    const shared = source.match(/reservedWithdrawStatusMongoMatch\(\)/g) ?? [];
    expect(shared.length).toBeGreaterThanOrEqual(4);
  });
});

describe('withdraw status downstream consumers agree with the source of truth', () => {
  it('SETTLED_WITHDRAW_STATUSES > given the mycashback history filter > then it is exactly the shared reserved set', () => {
    expect([...SETTLED_WITHDRAW_STATUSES].sort()).toEqual(
      [...WITHDRAW_RESERVED_STATUSES].sort(),
    );
  });

  it('WITHDRAW_ADMIN_STATUSES > given the admin settable whitelist > then it is exactly the shared settable set', () => {
    expect([...WITHDRAW_ADMIN_STATUSES].sort()).toEqual(
      [...WITHDRAW_ADMIN_SETTABLE_STATUSES].sort(),
    );
  });

  it.each([...WITHDRAW_SETTLED_STATUSES])(
    'isAllowedWithdrawStatusTransition > given a stored %s row > then its current status is a recognised source',
    (settled) => {
      // Scope note, because an earlier version of this test over-claimed.
      //
      // This asserts ONE thing: the transition table recognises the row's
      // current status, so it is not refused merely for being spelled in a way
      // the table never heard of. It does NOT assert that an operator can
      // actually complete the change end to end.
      //
      // `updateRequestWithdraw` layers two further gates on top that this test
      // cannot see: the row must have `method === 'bank_transfer'`
      // (admin.service.ts), and any move to `approved` requires payout evidence
      // (`slipFile || existing.slip_file`). A historic `completed` row will
      // usually have no slip, so normalising it still needs an operator to
      // attach evidence — see the module comment in restore-withdraw-fee-coupon.ts.
      //
      // That is deliberate and not a gap worth closing here: after #1351 a
      // `completed` row is READ correctly everywhere (reserved against the
      // balance, settled in both wallets, counted in both totals), so nothing
      // about it is harmful. Only the spelling is untidy, and a spelling fix
      // belongs in a backfill, not in an evidence-bypassing operator click.
      const anyTransitionAllowed = [...WITHDRAW_ADMIN_SETTABLE_STATUSES].some(
        (next) => isAllowedWithdrawStatusTransition(settled, next),
      );
      expect(anyTransitionAllowed).toBe(true);
    },
  );

  it('isAllowedWithdrawStatusTransition > given a genuinely unknown stored status > then it is still refused', () => {
    // The widening in #1351 must not become "accept anything": an unrecognised
    // status is a data-quality signal, and silently allowing operators to move
    // such a row would paper over whatever wrote it.
    for (const next of WITHDRAW_ADMIN_SETTABLE_STATUSES) {
      expect(isAllowedWithdrawStatusTransition('some_new_state', next)).toBe(
        false,
      );
    }
  });

  it('isAllowedWithdrawStatusTransition > given an identifier-hold row > then it cannot be approved until corrected', () => {
    expect(
      isAllowedWithdrawStatusTransition('awaiting_payout_details', 'pending'),
    ).toBe(true);
    expect(
      isAllowedWithdrawStatusTransition('awaiting_payout_details', 'rejected'),
    ).toBe(true);
    expect(
      isAllowedWithdrawStatusTransition('awaiting_payout_details', 'approved'),
    ).toBe(false);
    expect(
      isAllowedWithdrawStatusTransition('awaiting_payout_details', 'paid'),
    ).toBe(false);
  });

  it('isAllowedWithdrawStatusTransition > given a returned transfer (#3113) > then only a confirmed bank transfer can come back, and it stays returned', () => {
    expect(isAllowedWithdrawStatusTransition('approved', 'returned')).toBe(
      true,
    );
    for (const previous of [
      'pending',
      'awaiting_payout_details',
      'rejected',
      'paid',
      'completed',
    ]) {
      expect(isAllowedWithdrawStatusTransition(previous, 'returned')).toBe(
        false,
      );
    }
    for (const next of WITHDRAW_ADMIN_SETTABLE_STATUSES) {
      expect(isAllowedWithdrawStatusTransition('returned', next)).toBe(
        next === 'returned',
      );
    }
  });

  it('isAllowedWithdrawStatusTransition > given a legacy completed row > then it may only be normalised to approved, never released', () => {
    // Releasing a settled row to `rejected` would return its reservation to the
    // balance — money that already left, made withdrawable a second time.
    expect(isAllowedWithdrawStatusTransition('completed', 'approved')).toBe(
      true,
    );
    expect(isAllowedWithdrawStatusTransition('completed', 'rejected')).toBe(
      false,
    );
    expect(isAllowedWithdrawStatusTransition('completed', 'pending')).toBe(
      false,
    );
  });
});

/**
 * Fences the copy the OTHER apps consume.
 *
 * The describes above fence apps/api against itself. Nothing fenced apps/admin,
 * which carried its own `["approved", "paid", "completed"]` literal in
 * `lib/withdrawStatusFilter.ts` — correct at the time, and invisible to every
 * test. A fourth settled spelling added to `WITHDRAW_SETTLED_STATUSES` would have
 * left admin silently narrower, which is precisely the #1351 failure: a member
 * who WAS paid showing a settled total of 0.
 *
 * The literal now lives once, in `@gogocash/contracts`, and admin re-exports the
 * predicate from there. The API keeps its own copy because its SWC runtime cannot
 * load the source-consumed contracts package — the same constraint documented in
 * `banner-destination.contract-parity.spec.ts`. So the duplication is deliberate
 * and this is the fence that makes it safe.
 */
describe('withdraw settled statuses match the shared contract', () => {
  it('is the same set, in the same order, as the API source of truth', () => {
    // Order matters as well as membership: both sides are `as const` tuples whose
    // element order is part of the exported type.
    expect([...contractSettled]).toEqual([...WITHDRAW_SETTLED_STATUSES]);
  });

  it('agrees on every status the two predicates classify', () => {
    const cases = [
      ...WITHDRAW_SETTLED_STATUSES,
      // Settled-adjacent but NOT settled — a regression that folded any of these
      // into the set would make reserved-but-unsent money look paid out.
      'pending',
      'awaiting_payout_details',
      'rejected',
      // #3113: a returned transfer is back in Available, never settled.
      'returned',
      // Legacy padding and casing: both sides must trim BEFORE lowercasing.
      '  PAID  ',
      'Approved',
      ' completed',
      // Absent must stay absent rather than defaulting to a status.
      '',
      '   ',
      'some_new_state',
    ];

    for (const value of cases) {
      expect(contractIsSettled(value)).toBe(isSettledWithdrawStatus(value));
    }
  });

  it('agrees on non-strings rather than throwing', () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      expect(contractIsSettled(value)).toBe(isSettledWithdrawStatus(value));
      expect(contractCanonical(value)).toBe(canonicalWithdrawStatus(value));
    }
  });
});
