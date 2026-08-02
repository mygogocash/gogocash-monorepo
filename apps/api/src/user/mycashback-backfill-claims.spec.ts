import { Types } from 'mongoose';
import {
  legacyEmailQueryValue,
  legacyPhoneVariants,
  maskTail,
  partitionMyCashbackClaims,
  resolveLegacyMyCashbackCandidates,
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

  it('trims first, so a value of 4 characters or fewer survives in full', () => {
    // Named for what it PROVES. `maskTail` keeps the last 4 characters, so a
    // 4-character value is not masked at all — `' 1234 '` renders as `***1234`,
    // which is the whole value with a decorative prefix. That is accepted: the
    // fields this masks are Thai mobiles (10-12 chars) and email addresses, and
    // making the tail length depend on the input length would leak the LENGTH of
    // every value instead. It is not a "does not leak in full" guarantee, and the
    // previous name claimed exactly that.
    expect(maskTail('0812345678')).toBe('***5678');
    expect(maskTail(' 1234 ')).toBe('***1234');
    expect(maskTail('12')).toBe('***12');
  });

  it('reports absent contact details as (none)', () => {
    expect(maskTail(undefined)).toBe('(none)');
    expect(maskTail(null)).toBe('(none)');
    expect(maskTail('   ')).toBe('(none)');
  });
});

/**
 * The legacy money-path formula, re-implemented here from the code #831 deleted
 * so the assertions are anchored to something other than the implementation
 * under test:
 *
 *   const mobileData = user?.mobile?.includes('+66') ? user.mobile.slice(3) : user.mobile;
 *   const mobile = '0' + mobileData;
 *   if (user?.mobile) { find({ $or: [{ phoneNumber: user.mobile }, { phoneNumber: mobile }] }) }
 */
function legacyVariantsFromDeletedCode(mobile: string | undefined | null) {
  const user = { mobile } as { mobile?: string | null };
  const mobileData = user?.mobile?.includes('+66')
    ? user?.mobile?.slice(3)
    : user?.mobile;
  const derived = '0' + mobileData;
  if (!user?.mobile) return [];
  return [...new Set([user.mobile, derived])];
}

describe('legacyPhoneVariants (#810 legacy parity)', () => {
  it('matches the deleted money-path formula for a stored 0… number', () => {
    // The odd one. Legacy prepended '0' UNCONDITIONALLY, so a stored
    // `0812345678` asked Mongo for the impossible `00812345678` as well. Kept on
    // purpose: it is the same line of legacy code that produces the REAL
    // `0812345678` for a stored `812345678`, and what the money path actually
    // looked up is the requirement. Note there is NO `+66812345678` here —
    // legacy never derived one, and inventing it is defect 1.
    expect(legacyPhoneVariants('0812345678')).toEqual([
      '0812345678',
      '00812345678',
    ]);
    expect(legacyPhoneVariants('0812345678')).toEqual(
      legacyVariantsFromDeletedCode('0812345678'),
    );
    expect(legacyPhoneVariants('0812345678')).not.toContain('+66812345678');
  });

  it('matches the deleted money-path formula for a stored +66… number', () => {
    expect(legacyPhoneVariants('+66812345678')).toEqual([
      '+66812345678',
      '0812345678',
    ]);
    expect(legacyPhoneVariants('+66812345678')).toEqual(
      legacyVariantsFromDeletedCode('+66812345678'),
    );
  });

  it("keeps legacy's '0'+mobile for a bare 9-digit number", () => {
    // The narrowing half of defect 1: the previous matcher returned only
    // `['812345678']`, dropping the real `0812345678` lookup legacy performed —
    // so such a user silently lost their phone candidate and was bucketed `zero`
    // instead of being classified from the same data the money path used.
    expect(legacyPhoneVariants('812345678')).toEqual([
      '812345678',
      '0812345678',
    ]);
    expect(legacyPhoneVariants('812345678')).toEqual(
      legacyVariantsFromDeletedCode('812345678'),
    );
  });

  it("reproduces legacy's includes()/slice(3) rather than startsWith", () => {
    // `includes('+66')` with a positional `slice(3)`: a '+66' anywhere in the
    // string triggered a slice of the FIRST three characters.
    expect(legacyPhoneVariants('0+66812345678')).toEqual([
      '0+66812345678',
      '06812345678',
    ]);
    expect(legacyPhoneVariants('0+66812345678')).toEqual(
      legacyVariantsFromDeletedCode('0+66812345678'),
    );
  });

  it('does not trim — legacy searched the stored value verbatim', () => {
    // Trimming would invent a `0812345678` lookup that the money path never made.
    expect(legacyPhoneVariants(' 0812345678')).toEqual([
      ' 0812345678',
      '0 0812345678',
    ]);
    expect(legacyPhoneVariants('  ')).toEqual(['  ', '0  ']);
    expect(legacyPhoneVariants('  ')).toEqual(
      legacyVariantsFromDeletedCode('  '),
    );
  });

  it('returns nothing only when legacy skipped the phone stage entirely', () => {
    // Legacy gated on `if (user?.mobile)` — raw truthiness.
    expect(legacyPhoneVariants(undefined)).toEqual([]);
    expect(legacyPhoneVariants(null)).toEqual([]);
    expect(legacyPhoneVariants('')).toEqual([]);
  });

  it('collapses the pair only where legacy asked for the same value twice', () => {
    // `$or: [{phoneNumber: '0'}, {phoneNumber: '0'}]` is the single clause, so
    // de-duplicating is behaviour-preserving.
    expect(legacyPhoneVariants('+66')).toEqual(['+66', '0']);
    expect(legacyPhoneVariants('0')).toEqual(['0', '00']);
  });
});

describe('legacyEmailQueryValue', () => {
  it('passes the stored value through verbatim', () => {
    expect(legacyEmailQueryValue('Someone@Example.com')).toBe(
      'Someone@Example.com',
    );
    // Not trimmed: legacy anchored `^ a@b.com $` and found nothing. Trimming
    // would manufacture an email match the money path never made.
    expect(legacyEmailQueryValue(' a@b.com ')).toBe(' a@b.com ');
  });

  it('skips the stage exactly where legacy did', () => {
    expect(legacyEmailQueryValue(undefined)).toBeNull();
    expect(legacyEmailQueryValue(null)).toBeNull();
    expect(legacyEmailQueryValue('')).toBeNull();
  });
});

describe('resolveLegacyMyCashbackCandidates stage precedence (#810)', () => {
  const PHONE_ACCOUNT = 'account-P';
  const EMAIL_ACCOUNT = 'account-E';

  /**
   * A MyCashback collection holding ONE account per stored phoneNumber/email.
   * `phoneRows` is keyed by the exact stored `phoneNumber`, so a lookup only
   * matches if the variant set actually contains that string.
   */
  function lookup(fixture: {
    phoneRows?: Record<string, string>;
    emailRows?: Record<string, string>;
  }) {
    const calls: string[] = [];
    return {
      calls,
      findByPhone: async (variants: string[]) => {
        calls.push(`phone:${variants.join('|')}`);
        return variants
          .map((variant) => fixture.phoneRows?.[variant])
          .filter((id): id is string => typeof id === 'string');
      },
      findByEmail: async (email: string) => {
        calls.push(`email:${email}`);
        const id = fixture.emailRows?.[email.toLowerCase()];
        return id === undefined ? [] : [id];
      },
    };
  }

  it('keeps the EMAIL candidate when only an invented +66 variant would match a phone', async () => {
    // THE DEFECT-1 REGRESSION. This user stores `0812345678`. A MyCashback
    // account exists under `+66812345678` (account P) and a different one under
    // the user's email (account E). Legacy looked up {0812345678, 00812345678},
    // matched nothing by phone, and settled against E — so this user's withdraw
    // rows are stamped [E].
    //
    // A matcher that derives `+66812345678` reaches P, and because the phone
    // stage early-returns on its first non-empty result it SUPPRESSES the email
    // stage: the user gets linked to P, the recycled-number attribution #810
    // exists to close, and the deduction query (scoped to the linked ids) stops
    // seeing their [E] history entirely.
    const fixture = lookup({
      phoneRows: { '+66812345678': PHONE_ACCOUNT },
      emailRows: { 'someone@example.com': EMAIL_ACCOUNT },
    });

    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: '0812345678', email: 'someone@example.com' },
      fixture,
    );

    expect(resolution).toEqual({
      candidates: [EMAIL_ACCOUNT],
      matchedBy: 'email',
    });
    expect(resolution.candidates).not.toContain(PHONE_ACCOUNT);
    // Proof it is the variant set, not luck: the phone stage ran and asked only
    // for what legacy asked for.
    expect(fixture.calls).toEqual([
      'phone:0812345678|00812345678',
      'email:someone@example.com',
    ]);
  });

  it('still lets the phone stage win when legacy would have matched by phone', async () => {
    const fixture = lookup({
      phoneRows: { '0812345678': PHONE_ACCOUNT },
      emailRows: { 'someone@example.com': EMAIL_ACCOUNT },
    });

    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: '0812345678', email: 'someone@example.com' },
      fixture,
    );

    expect(resolution).toEqual({
      candidates: [PHONE_ACCOUNT],
      matchedBy: 'phone',
    });
    // Email is never consulted once the phone stage produced a hit.
    expect(fixture.calls).toEqual(['phone:0812345678|00812345678']);
  });

  it("uses legacy's '0'+mobile hit for a bare 9-digit number", async () => {
    const fixture = lookup({ phoneRows: { '0812345678': PHONE_ACCOUNT } });
    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: '812345678' },
      fixture,
    );
    expect(resolution).toEqual({
      candidates: [PHONE_ACCOUNT],
      matchedBy: 'phone',
    });
  });

  it('reports none when neither stage matches, without inventing variants', async () => {
    const fixture = lookup({ phoneRows: { '+66812345678': PHONE_ACCOUNT } });
    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: '0812345678', email: 'absent@example.com' },
      fixture,
    );
    expect(resolution).toEqual({ candidates: [], matchedBy: 'none' });
  });

  it('skips the phone stage entirely for a user with no mobile', async () => {
    const fixture = lookup({
      emailRows: { 'someone@example.com': EMAIL_ACCOUNT },
    });
    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: undefined, email: 'someone@example.com' },
      fixture,
    );
    expect(resolution).toEqual({
      candidates: [EMAIL_ACCOUNT],
      matchedBy: 'email',
    });
    expect(fixture.calls).toEqual(['email:someone@example.com']);
  });

  it('returns every phone hit so the caller can call it ambiguous', async () => {
    const fixture = lookup({
      phoneRows: { '0812345678': 'account-1', '00812345678': 'account-2' },
    });
    const resolution = await resolveLegacyMyCashbackCandidates(
      { mobile: '0812345678' },
      fixture,
    );
    expect(resolution.matchedBy).toBe('phone');
    expect(resolution.candidates).toEqual(['account-1', 'account-2']);
  });
});
