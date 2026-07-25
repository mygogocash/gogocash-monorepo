import { Types } from 'mongoose';
import {
  maskTail,
  partitionMyCashbackClaims,
  phoneVariants,
  type MyCashbackClaim,
} from './mycashback-backfill-claims';

function claim(overrides: Partial<MyCashbackClaim> = {}): MyCashbackClaim {
  return {
    userId: String(new Types.ObjectId()),
    mycashbackId: String(new Types.ObjectId()),
    matchedBy: 'phone',
    maskedMobile: '***5678',
    maskedEmail: '(none)',
    buyerId: 'buyer-1',
    balanceSummary: '100 THB',
    ...overrides,
  };
}

describe('partitionMyCashbackClaims (#810)', () => {
  it('links a claim no other user contests', () => {
    const only = claim();
    const { linkable, contested, contestedUserCount } =
      partitionMyCashbackClaims([only]);
    expect(linkable).toEqual([only]);
    expect(contested).toEqual([]);
    expect(contestedUserCount).toBe(0);
  });

  it('withholds BOTH users when two claim the same account', () => {
    // The P0 this partition exists for: each user is unambiguous on its own —
    // the two Thai formats of one number resolve to the SAME account. Linking
    // either one attributes real money arbitrarily, so neither is linked.
    const account = String(new Types.ObjectId());
    const first = claim({ mycashbackId: account, maskedMobile: '***5678' });
    const second = claim({ mycashbackId: account, maskedMobile: '***5678' });

    const { linkable, contested, contestedUserCount } =
      partitionMyCashbackClaims([first, second]);

    expect(linkable).toEqual([]);
    expect(contestedUserCount).toBe(2);
    expect(contested).toHaveLength(1);
    expect(contested[0].mycashbackId).toBe(account);
    expect(contested[0].claimants.map((entry) => entry.userId).sort()).toEqual(
      [first.userId, second.userId].sort(),
    );
  });

  it('withholds every claimant when three users claim one account', () => {
    const account = String(new Types.ObjectId());
    const claims = [
      claim({ mycashbackId: account }),
      claim({ mycashbackId: account }),
      claim({ mycashbackId: account }),
    ];
    const { linkable, contested, contestedUserCount } =
      partitionMyCashbackClaims(claims);
    expect(linkable).toEqual([]);
    expect(contestedUserCount).toBe(3);
    expect(contested[0].claimants).toHaveLength(3);
  });

  it('withholds only the contested account, not the whole run', () => {
    const contestedAccount = String(new Types.ObjectId());
    const clean = claim();
    const { linkable, contested, contestedUserCount } =
      partitionMyCashbackClaims([
        claim({ mycashbackId: contestedAccount }),
        clean,
        claim({ mycashbackId: contestedAccount }),
      ]);
    expect(linkable).toEqual([clean]);
    expect(contested).toHaveLength(1);
    expect(contested[0].mycashbackId).toBe(contestedAccount);
    expect(contestedUserCount).toBe(2);
  });

  it('keeps the match mode of each claimant so review shows how it resolved', () => {
    // Contests are not only phone-shaped: two users can share a MyCashback
    // email too, and the operator needs to know which heuristic fired.
    const account = String(new Types.ObjectId());
    const byPhone = claim({ mycashbackId: account, matchedBy: 'phone' });
    const byEmail = claim({
      mycashbackId: account,
      matchedBy: 'email',
      maskedEmail: '***.com',
    });
    const { contested } = partitionMyCashbackClaims([byPhone, byEmail]);
    const modes = contested[0].claimants.map((entry) => entry.matchedBy).sort();
    expect(modes).toEqual(['email', 'phone']);
  });

  it('treats a repeated (user, account) pair as one claimant, not a contest', () => {
    // Defence against a duplicated input: a single user claiming twice must
    // still be linkable, or one bad read would strand a legitimate link.
    const only = claim();
    const { linkable, contested, contestedUserCount } =
      partitionMyCashbackClaims([only, { ...only }]);
    expect(linkable).toEqual([only]);
    expect(contested).toEqual([]);
    expect(contestedUserCount).toBe(0);
  });

  it('is order-independent — cursor order must not change the outcome', () => {
    const account = String(new Types.ObjectId());
    const a = claim({ mycashbackId: account });
    const b = claim({ mycashbackId: account });
    const clean = claim();

    const forward = partitionMyCashbackClaims([a, b, clean]);
    const reversed = partitionMyCashbackClaims([clean, b, a]);

    expect(reversed).toEqual(forward);
  });

  it('reports contested accounts in a stable id order', () => {
    const low = '0'.repeat(24);
    const high = 'f'.repeat(24);
    const { contested } = partitionMyCashbackClaims([
      claim({ mycashbackId: high }),
      claim({ mycashbackId: high }),
      claim({ mycashbackId: low }),
      claim({ mycashbackId: low }),
    ]);
    expect(contested.map((entry) => entry.mycashbackId)).toEqual([low, high]);
  });

  it('returns empty results for no claims', () => {
    expect(partitionMyCashbackClaims([])).toEqual({
      linkable: [],
      contested: [],
      contestedUserCount: 0,
    });
  });
});

describe('maskTail', () => {
  it('never exposes more than the last 4 characters', () => {
    expect(maskTail('+66812345678')).toBe('***5678');
    expect(maskTail('someone@example.com')).toBe('***.com');
  });

  it('does not leak a short value in full', () => {
    expect(maskTail('0812345678')).toBe('***5678');
    expect(maskTail(' 1234 ')).toBe('***1234');
  });

  it('reports absent contact details as (none)', () => {
    expect(maskTail(undefined)).toBe('(none)');
    expect(maskTail(null)).toBe('(none)');
    expect(maskTail('   ')).toBe('(none)');
  });
});

describe('phoneVariants', () => {
  it('derives both Thai formats of the same number', () => {
    // Exactly the pair that makes two users collide on one account.
    expect(phoneVariants('+66812345678').sort()).toEqual(
      ['+66812345678', '0812345678'].sort(),
    );
    expect(phoneVariants('0812345678').sort()).toEqual(
      ['+66812345678', '0812345678'].sort(),
    );
  });

  it('returns the number as stored when no counterpart applies', () => {
    expect(phoneVariants('812345678')).toEqual(['812345678']);
  });

  it('returns nothing without a mobile', () => {
    expect(phoneVariants(undefined)).toEqual([]);
    expect(phoneVariants(null)).toEqual([]);
    expect(phoneVariants('  ')).toEqual([]);
  });
});
