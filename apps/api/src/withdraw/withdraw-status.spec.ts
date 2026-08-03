import {
  WITHDRAW_ADMIN_SETTABLE_STATUSES,
  WITHDRAW_KNOWN_STATUSES,
  WITHDRAW_RESERVED_STATUSES,
  WITHDRAW_SETTLED_STATUSES,
  canonicalWithdrawStatus,
  isReservedWithdrawStatus,
  isSettledWithdrawStatus,
  reservedWithdrawStatusMongoMatch,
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

  it.each(['pending', 'rejected', '', 'nonsense'])(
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
  it.each(['pending', 'approved', 'paid', 'completed'])(
    'isReservedWithdrawStatus > given %s > then the amount stays reserved',
    (status) => {
      expect(isReservedWithdrawStatus(status)).toBe(true);
    },
  );

  it('isReservedWithdrawStatus > given rejected > then the amount is released', () => {
    expect(isReservedWithdrawStatus('rejected')).toBe(false);
  });
});

describe('withdraw status vocabularies', () => {
  it('WITHDRAW_KNOWN_STATUSES > given the stored vocabulary > then it includes the legacy completed spelling', () => {
    expect([...WITHDRAW_KNOWN_STATUSES].sort()).toEqual([
      'approved',
      'completed',
      'paid',
      'pending',
      'rejected',
    ]);
  });

  // Admins may ACT ON a legacy `completed` row but must never CREATE one, so
  // the settable target vocabulary is deliberately narrower than the stored one.
  it('WITHDRAW_ADMIN_SETTABLE_STATUSES > given the admin target vocabulary > then completed is not settable', () => {
    expect([...WITHDRAW_ADMIN_SETTABLE_STATUSES].sort()).toEqual([
      'approved',
      'paid',
      'pending',
      'rejected',
    ]);
  });

  it('WITHDRAW_RESERVED_STATUSES > given the balance-deduction set > then it is the settled set plus pending', () => {
    expect([...WITHDRAW_RESERVED_STATUSES].sort()).toEqual(
      [...WITHDRAW_SETTLED_STATUSES, 'pending'].sort(),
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
