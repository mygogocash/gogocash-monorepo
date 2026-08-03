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
  WITHDRAW_ADMIN_SETTABLE_STATUSES,
  WITHDRAW_RESERVED_STATUSES,
  WITHDRAW_SETTLED_STATUSES,
} from './withdraw-status';
import {
  WITHDRAW_ADMIN_STATUSES,
  isAllowedWithdrawStatusTransition,
} from '../admin/restore-withdraw-fee-coupon';
import { SETTLED_WITHDRAW_STATUSES } from '../user/mycashback-withdraw-history';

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
    const source = read('withdraw/withdraw.service.ts');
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
    'isAllowedWithdrawStatusTransition > given a stored %s row > then the row is recognised rather than frozen',
    (settled) => {
      // Not "any transition is allowed" — only that the row is not rejected for
      // the mere fact that its CURRENT status is unrecognised. A frozen row is
      // one support can neither settle nor reject, which is how a customer
      // complaint becomes permanently unresolvable.
      const anyTransitionAllowed = [...WITHDRAW_ADMIN_SETTABLE_STATUSES].some(
        (next) => isAllowedWithdrawStatusTransition(settled, next),
      );
      expect(anyTransitionAllowed).toBe(true);
    },
  );
});
