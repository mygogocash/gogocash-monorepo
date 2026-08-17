import {
  parseMigrateAccountDigitsOptions,
  planAccountDigitsMigration,
  type StoredWithdrawMethodRow,
} from '../../scripts/migrate-withdraw-method-account-digits';

/**
 * #1939 population A. The planner is pure so every decision in the table is
 * pinned here without Mongo. All values below are synthetic.
 */

const id = (suffix: string) => `aaaabbbbccccddddeeee${suffix}`;

const row = (
  suffix: string,
  userId: string,
  accountNo: unknown,
): StoredWithdrawMethodRow => ({
  _id: id(suffix),
  user_id: userId,
  account_no: accountNo,
});

describe('parseMigrateAccountDigitsOptions', () => {
  it('defaults to a dry run — this script rewrites payout destinations', () => {
    expect(parseMigrateAccountDigitsOptions([]).apply).toBe(false);
  });

  it('applies only when asked, and --dry-run beats --apply', () => {
    expect(parseMigrateAccountDigitsOptions(['--apply']).apply).toBe(true);
    expect(
      parseMigrateAccountDigitsOptions(['--apply', '--dry-run']).apply,
    ).toBe(false);
  });
});

describe('planAccountDigitsMigration', () => {
  it('rewrites separator formatting and nothing else', () => {
    const plan = planAccountDigitsMigration([
      row('0001', 'u1', '123-456-7890'),
      row('0002', 'u2', '123 456 7890'),
      row('0003', 'u3', '0012345678'),
    ]);

    expect(plan.scanned).toBe(3);
    expect(plan.alreadyClean).toBe(1);
    expect(plan.entries).toEqual([
      { ref: `...${id('0001').slice(-6)}`, action: 'rewrite' },
      { ref: `...${id('0002').slice(-6)}`, action: 'rewrite' },
    ]);
  });

  it('refuses population B — letters, Thai script, or nothing left after normalizing', () => {
    // No safe automated repair exists for these; support re-collects them.
    const plan = planAccountDigitsMigration([
      row('0004', 'u1', '12AB-3456'),
      row('0005', 'u2', 'บัญชี123456'),
      row('0006', 'u3', '---'),
      row('0007', 'u4', '1-2'), // normalizes to 12: below the 4-digit floor
    ]);

    expect(plan.entries.map((entry) => entry.action)).toEqual([
      'skip_not_recoverable',
      'skip_not_recoverable',
      'skip_not_recoverable',
      'skip_not_recoverable',
    ]);
  });

  it('skips a rewrite whose target identity the same user already stores', () => {
    // uniq_withdraw_method_user_account_no is UNIQUE on {user_id, account_no}.
    // Rewriting here would E11000; deduplicating a member's payout methods is
    // a human decision.
    const plan = planAccountDigitsMigration([
      row('0008', 'u1', '0012345678'),
      row('0009', 'u1', '001-234-5678'),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('0009').slice(-6)}`, action: 'skip_collision' },
    ]);
  });

  it('lets a DIFFERENT user hold the same normalized number', () => {
    // The index is per user; the guard must not be global.
    const plan = planAccountDigitsMigration([
      row('0010', 'u1', '0012345678'),
      row('0011', 'u2', '001-234-5678'),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('0011').slice(-6)}`, action: 'rewrite' },
    ]);
  });

  it('rewrites only the first of two separator variants of the same number on one user', () => {
    // Both normalize to the same identity. Rewriting both would create the
    // duplicate pair the unique index exists to prevent — the second must fall
    // to the collision skip because the first claimed the identity.
    const plan = planAccountDigitsMigration([
      row('0012', 'u1', '001-234-5678'),
      row('0013', 'u1', '001 234 5678'),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('0012').slice(-6)}`, action: 'rewrite' },
      { ref: `...${id('0013').slice(-6)}`, action: 'skip_collision' },
    ]);
  });

  it('is idempotent: a second pass over rewritten data plans nothing', () => {
    const before = [row('0014', 'u1', '123-456-7890')];
    const first = planAccountDigitsMigration(before);
    expect(first.entries).toHaveLength(1);

    const after = [row('0014', 'u1', '1234567890')];
    const second = planAccountDigitsMigration(after);
    expect(second.alreadyClean).toBe(1);
    expect(second.entries).toHaveLength(0);
  });

  it('ignores rows with no string account_no rather than guessing', () => {
    const plan = planAccountDigitsMigration([
      row('0015', 'u1', undefined),
      row('0016', 'u2', 12345678),
      row('0017', 'u3', null),
    ]);

    expect(plan.scanned).toBe(0);
    expect(plan.entries).toHaveLength(0);
  });
});
