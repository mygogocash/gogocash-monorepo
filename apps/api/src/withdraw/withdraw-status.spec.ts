import {
  AWAITING_PAYOUT_DETAILS,
  WITHDRAW_ADMIN_SETTABLE_STATUSES,
  WITHDRAW_KNOWN_STATUSES,
  WITHDRAW_RESERVED_STATUSES,
  WITHDRAW_RELEASED_STATUSES,
  WITHDRAW_RETURNED,
  WITHDRAW_SETTLED_STATUSES,
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
  isReservedWithdrawStatus,
  isSettledWithdrawStatus,
  isUnsentReservedWithdrawStatus,
  reservedWithdrawStatusMongoMatch,
  settledWithdrawStatusMongoMatch,
} from './withdraw-status';

describe('canonicalWithdrawStatus', () => {
  it('canonicalWithdrawStatus > given a padded mixed-case value > then it trims and lowercases', () => {
    expect(canonicalWithdrawStatus('  PAID  ')).toBe('paid');
  });

  it('canonicalWithdrawStatus > given null or undefined > then it returns empty string rather than inventing a status', () => {
    expect(canonicalWithdrawStatus(null)).toBe('');
    expect(canonicalWithdrawStatus(undefined)).toBe('');
  });
});

describe('isSettledWithdrawStatus', () => {
  it.each(['approved', 'paid', 'completed'])(
    'isSettledWithdrawStatus > given the terminal payout state %s > then true',
    (status) => {
      expect(isSettledWithdrawStatus(status)).toBe(true);
    },
  );

  it('isSettledWithdrawStatus > given a padded legacy completed row > then true', () => {
    expect(isSettledWithdrawStatus('  Completed ')).toBe(true);
  });

  it.each([
    'pending',
    'rejected',
    AWAITING_PAYOUT_DETAILS,
    WITHDRAW_RETURNED,
    '',
    'nonsense',
  ])(
    'isSettledWithdrawStatus > given the non-payout state %s > then false',
    (status) => {
      expect(isSettledWithdrawStatus(status)).toBe(false);
    },
  );
});

describe('isReservedWithdrawStatus', () => {
  // The money guard: a reserved row's amount is already spoken for, so the
  // balance must NOT offer it again. `completed` is the legacy spelling of a
  // settled payout — omitting it re-credits money that already left.
  it.each([
    'pending',
    AWAITING_PAYOUT_DETAILS,
    'approved',
    'paid',
    'completed',
  ])(
    'isReservedWithdrawStatus > given %s > then the amount stays reserved',
    (status) => {
      expect(isReservedWithdrawStatus(status)).toBe(true);
    },
  );

  it('isReservedWithdrawStatus > given rejected > then the amount is released', () => {
    expect(isReservedWithdrawStatus('rejected')).toBe(false);
  });

  // #3113 founder decision Q2 (2026-10-03): a transfer the bank sent back is a
  // full refund. Its amount, fee included, goes back to Available exactly like
  // a rejection, so it must NOT be in the reserved set.
  it.each([WITHDRAW_RETURNED, ' Returned '])(
    'isReservedWithdrawStatus > given the returned transfer %p > then the amount is released',
    (status) => {
      expect(isReservedWithdrawStatus(status)).toBe(false);
    },
  );
});

describe('isReleasedWithdrawStatus (#3113)', () => {
  it.each(['rejected', WITHDRAW_RETURNED, '  RETURNED  ', ' Returned '])(
    'isReleasedWithdrawStatus > given %p > then the reservation is released',
    (status) => {
      expect(isReleasedWithdrawStatus(status)).toBe(true);
    },
  );

  it.each([
    'pending',
    AWAITING_PAYOUT_DETAILS,
    'approved',
    'paid',
    'completed',
    '',
    'nonsense',
    ['returned'],
    ['rejected'],
    { toString: () => 'returned' },
  ])('isReleasedWithdrawStatus > given %p > then false', (status) => {
    expect(isReleasedWithdrawStatus(status)).toBe(false);
  });

  it('WITHDRAW_RELEASED_STATUSES > given the released set > then it is disjoint from the reserved set', () => {
    expect([...WITHDRAW_RELEASED_STATUSES].sort()).toEqual([
      'rejected',
      WITHDRAW_RETURNED,
    ]);
    for (const status of WITHDRAW_RELEASED_STATUSES) {
      expect(reservedWithdrawStatusMongoMatch().$in).not.toContain(status);
      expect(settledWithdrawStatusMongoMatch().$in).not.toContain(status);
    }
  });
});

describe('withdraw status vocabularies', () => {
  it('WITHDRAW_KNOWN_STATUSES > given the stored vocabulary > then it includes the legacy completed spelling', () => {
    expect([...WITHDRAW_KNOWN_STATUSES].sort()).toEqual([
      'approved',
      AWAITING_PAYOUT_DETAILS,
      'completed',
      'paid',
      'pending',
      'rejected',
      WITHDRAW_RETURNED,
    ]);
  });

  // Admins may ACT ON a legacy `completed` row but must never CREATE one, so
  // the settable target vocabulary is deliberately narrower than the stored one.
  it('WITHDRAW_ADMIN_SETTABLE_STATUSES > given the admin target vocabulary > then completed is not settable', () => {
    expect([...WITHDRAW_ADMIN_SETTABLE_STATUSES].sort()).toEqual([
      'approved',
      AWAITING_PAYOUT_DETAILS,
      'paid',
      'pending',
      'rejected',
      WITHDRAW_RETURNED,
    ]);
  });

  it('WITHDRAW_RESERVED_STATUSES > given the balance-deduction set > then it is settled plus pending and awaiting-details', () => {
    expect([...WITHDRAW_RESERVED_STATUSES].sort()).toEqual(
      [...WITHDRAW_SETTLED_STATUSES, 'pending', AWAITING_PAYOUT_DETAILS].sort(),
    );
  });

  it('isUnsentReservedWithdrawStatus > given pending or awaiting-details strings > then true; settled, released, or non-string false', () => {
    expect(isUnsentReservedWithdrawStatus('pending')).toBe(true);
    expect(isUnsentReservedWithdrawStatus(' Pending ')).toBe(true);
    expect(isUnsentReservedWithdrawStatus(AWAITING_PAYOUT_DETAILS)).toBe(true);
    expect(isUnsentReservedWithdrawStatus(' AWAITING_PAYOUT_DETAILS ')).toBe(
      true,
    );
    expect(isUnsentReservedWithdrawStatus('approved')).toBe(false);
    expect(isUnsentReservedWithdrawStatus('rejected')).toBe(false);
    // A returned transfer is back in Available, not "pending withdrawal".
    expect(isUnsentReservedWithdrawStatus(WITHDRAW_RETURNED)).toBe(false);
    // Non-string values fail closed rather than coercing via String().
    expect(isUnsentReservedWithdrawStatus(['pending'])).toBe(false);
    expect(isUnsentReservedWithdrawStatus(['awaiting_payout_details'])).toBe(
      false,
    );
    expect(isUnsentReservedWithdrawStatus({ toString: () => 'pending' })).toBe(
      false,
    );
  });

  it('reservedWithdrawStatusMongoMatch > given a Mongo predicate > then it is exact values so the index still seeks', () => {
    const match = reservedWithdrawStatusMongoMatch();
    expect(match).toEqual({ $in: [...WITHDRAW_RESERVED_STATUSES] });
    expect(match.$in.every((value) => typeof value === 'string')).toBe(true);
  });

  it('reservedWithdrawStatusMongoMatch > given two calls > then each returns a fresh object Mongoose cannot mutate across queries', () => {
    expect(reservedWithdrawStatusMongoMatch()).not.toBe(
      reservedWithdrawStatusMongoMatch(),
    );
  });
});
