import {
  resolveMyCashbackLinkGaps,
  summarizeGapFunding,
  sumMyCashbackThb,
  type GapResolution,
  type GapSettledOwnerIndex,
  type GapUserScan,
} from './mycashback-link-gaps';

const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const USER_C = 'cccccccccccccccccccccccc';
const ACCOUNT_1 = '111111111111111111111111';
const ACCOUNT_2 = '222222222222222222222222';
const ACCOUNT_3 = '333333333333333333333333';

function scan(
  overrides: Partial<GapUserScan> & Pick<GapUserScan, 'userId'>,
): GapUserScan {
  return {
    matchedBy: 'phone',
    maskedMobile: '***5678',
    maskedEmail: '(none)',
    alreadyLinked: false,
    candidates: [],
    ...overrides,
  };
}

function emptySettled(): GapSettledOwnerIndex {
  return { usersByAccount: new Map() };
}

function settledOwners(
  entries: Array<[string, string[]]>,
): GapSettledOwnerIndex {
  return {
    usersByAccount: new Map(
      entries.map(([account, users]) => [account, new Set(users)]),
    ),
  };
}

describe('sumMyCashbackThb', () => {
  it('sums THB amounts and treats missing currency as THB', () => {
    expect(
      sumMyCashbackThb([
        { amount: 100, currency: 'THB' },
        { amount: 50.5 },
        { amount: 10, currency: 'USD' },
        { amount: 0, currency: 'thb' },
      ]),
    ).toBe(150.5);
  });

  it('returns 0 for empty or non-array input', () => {
    expect(sumMyCashbackThb([])).toBe(0);
    expect(sumMyCashbackThb(null)).toBe(0);
    expect(sumMyCashbackThb(undefined)).toBe(0);
  });
});

describe('resolveMyCashbackLinkGaps > exclusive-bundle', () => {
  it('given unlinked user with 2+ exclusive candidates > then links all', () => {
    const user = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
        {
          mycashbackId: ACCOUNT_2,
          buyerId: 'buyer-2',
          balanceSummary: '50 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [user],
      emptySettled(),
      new Map(),
    );

    expect(skips).toEqual([]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      kind: 'exclusive-bundle',
      userId: USER_A,
      mycashbackIds: [ACCOUNT_1, ACCOUNT_2],
      matchedBy: 'phone',
    });
  });
});

describe('resolveMyCashbackLinkGaps > ambiguous-shared', () => {
  it('given multi-candidate set shared with another user > then skips', () => {
    const multi = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
        {
          mycashbackId: ACCOUNT_2,
          buyerId: 'buyer-2',
          balanceSummary: '50 THB',
        },
      ],
    });
    const other = scan({
      userId: USER_B,
      matchedBy: 'email',
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_2,
          buyerId: 'buyer-2',
          balanceSummary: '50 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [multi, other],
      emptySettled(),
      new Map(),
    );

    expect(links).toEqual([]);
    expect(skips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'ambiguous-shared',
          userId: USER_A,
          mycashbackIds: [ACCOUNT_1, ACCOUNT_2],
          otherUserIds: [USER_B],
        }),
      ]),
    );
  });
});

describe('resolveMyCashbackLinkGaps > contested-phone-over-email', () => {
  it('given exactly 2 claimants one phone one email > then links phone', () => {
    const byPhone = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const byEmail = scan({
      userId: USER_B,
      matchedBy: 'email',
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [byPhone, byEmail],
      emptySettled(),
      new Map(),
    );

    expect(skips).toEqual([]);
    expect(links).toEqual([
      expect.objectContaining({
        kind: 'contested-phone-over-email',
        userId: USER_A,
        mycashbackIds: [ACCOUNT_1],
        matchedBy: 'phone',
      }),
    ]);
  });
});

describe('resolveMyCashbackLinkGaps > contested-settled-owner', () => {
  it('given exactly 2 claimants and one settled owner > then links that user', () => {
    const first = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const second = scan({
      userId: USER_B,
      matchedBy: 'phone',
      maskedMobile: '***9999',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [first, second],
      settledOwners([[ACCOUNT_1, [USER_B]]]),
      new Map(),
    );

    expect(skips).toEqual([]);
    expect(links).toEqual([
      expect.objectContaining({
        kind: 'contested-settled-owner',
        userId: USER_B,
        mycashbackIds: [ACCOUNT_1],
      }),
    ]);
  });

  it('prefers settled owner over phone-vs-email when both apply', () => {
    const byPhone = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const byEmail = scan({
      userId: USER_B,
      matchedBy: 'email',
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links } = resolveMyCashbackLinkGaps(
      [byPhone, byEmail],
      settledOwners([[ACCOUNT_1, [USER_B]]]),
      new Map(),
    );

    expect(links).toEqual([
      expect.objectContaining({
        kind: 'contested-settled-owner',
        userId: USER_B,
      }),
    ]);
  });
});

describe('resolveMyCashbackLinkGaps > both-phone skip', () => {
  it('given exactly 2 phone claimants with no settled owner > then skips both', () => {
    const first = scan({
      userId: USER_A,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const second = scan({
      userId: USER_B,
      matchedBy: 'phone',
      maskedMobile: '***9999',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [first, second],
      emptySettled(),
      new Map(),
    );

    expect(links).toEqual([]);
    expect(skips).toHaveLength(2);
    expect(skips.every((skip) => skip.kind === 'both-phone')).toBe(true);
    expect(skips.map((skip) => skip.userId).sort()).toEqual([USER_A, USER_B]);
  });
});

describe('resolveMyCashbackLinkGaps > both-email and contested-many', () => {
  it('skips both-email when two email claimants contest one account', () => {
    const first = scan({
      userId: USER_A,
      matchedBy: 'email',
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const second = scan({
      userId: USER_B,
      matchedBy: 'email',
      maskedEmail: '***.org',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [first, second],
      emptySettled(),
      new Map(),
    );

    expect(links).toEqual([]);
    expect(skips.every((skip) => skip.kind === 'both-email')).toBe(true);
  });

  it('skips contested-many when three claimants share one account', () => {
    const claimants = [USER_A, USER_B, USER_C].map((userId, index) =>
      scan({
        userId,
        matchedBy: 'phone',
        maskedMobile: `***${index}000`,
        candidates: [
          {
            mycashbackId: ACCOUNT_3,
            buyerId: 'buyer-3',
            balanceSummary: '10 THB',
          },
        ],
      }),
    );

    const { links, skips } = resolveMyCashbackLinkGaps(
      claimants,
      emptySettled(),
      new Map(),
    );

    expect(links).toEqual([]);
    expect(skips).toHaveLength(3);
    expect(skips.every((skip) => skip.kind === 'contested-many')).toBe(true);
  });
});

describe('resolveMyCashbackLinkGaps > alreadyLinked contested claimants', () => {
  it('given already-linked heuristic claimant plus phone/email pair on AccX > then skips unlinked (no phone-over-email steal)', () => {
    // M already linked to AccOther, but legacy heuristic still resolves to AccX.
    // U1 (phone) + U2 (email) also resolve only to AccX. Contested must count M
    // so AccX stays operator-held — not collapse to phone-over-email → U1.
    const alreadyLinked = scan({
      userId: USER_A,
      matchedBy: 'phone',
      alreadyLinked: true,
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const byPhone = scan({
      userId: USER_B,
      matchedBy: 'phone',
      maskedMobile: '***1111',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const byEmail = scan({
      userId: USER_C,
      matchedBy: 'email',
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [alreadyLinked, byPhone, byEmail],
      emptySettled(),
      new Map([[ACCOUNT_2, USER_A]]),
    );

    expect(links).toEqual([]);
    expect(skips.map((skip) => skip.userId).sort()).toEqual([USER_B, USER_C]);
    expect(skips.every((skip) => skip.kind === 'ambiguous-shared')).toBe(true);
  });

  it('given already-linked claimant and one unlinked co-claimant > then skips the unlinked user', () => {
    const alreadyLinked = scan({
      userId: USER_A,
      matchedBy: 'email',
      alreadyLinked: true,
      maskedEmail: '***.com',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });
    const unlinkedPhone = scan({
      userId: USER_B,
      matchedBy: 'phone',
      candidates: [
        {
          mycashbackId: ACCOUNT_1,
          buyerId: 'buyer-1',
          balanceSummary: '100 THB',
        },
      ],
    });

    const { links, skips } = resolveMyCashbackLinkGaps(
      [alreadyLinked, unlinkedPhone],
      emptySettled(),
      new Map([[ACCOUNT_2, USER_A]]),
    );

    expect(links).toEqual([]);
    expect(skips).toEqual([
      expect.objectContaining({
        kind: 'ambiguous-shared',
        userId: USER_B,
        mycashbackIds: [ACCOUNT_1],
        otherUserIds: [USER_A],
      }),
    ]);
  });
});

/*
 * The dry-run summary reports COUNTS only — scanned, zero, decisions, skips.
 * "47 gaps need operator review" says nothing about whether that is 47 baht or
 * 47,000, and that figure is what the decision to reopen linking turns on.
 *
 * The trap this guards: a contested gap is 2+ claimants on ONE account, so
 * summing balances per claimant reports the same money twice or three times —
 * overstating the residual worst exactly where ownership is most disputed.
 */
describe('summarizeGapFunding', () => {
  const thb = new Map<string, number>([
    [ACCOUNT_1, 200],
    [ACCOUNT_2, 50],
    [ACCOUNT_3, 1000],
  ]);

  it('given two claimants on one account > then counts that money once, not twice', () => {
    const resolution: GapResolution = {
      links: [],
      skips: [
        {
          kind: 'contested-many',
          userId: USER_A,
          mycashbackIds: [ACCOUNT_1],
          matchedBy: 'phone',
          maskedMobile: '***5678',
          maskedEmail: '(none)',
          otherUserIds: [USER_B],
        },
        {
          kind: 'contested-many',
          userId: USER_B,
          mycashbackIds: [ACCOUNT_1],
          matchedBy: 'email',
          maskedMobile: '(none)',
          maskedEmail: '***@x.com',
          otherUserIds: [USER_A],
        },
      ],
    };

    const summary = summarizeGapFunding(resolution, thb);

    expect(summary.skips['contested-many']).toEqual({
      users: 2,
      accounts: 1,
      thb: 200,
    });
    expect(summary.totalThb).toBe(200);
  });

  it('given a bundle of accounts for one user > then sums every account once', () => {
    const summary = summarizeGapFunding(
      {
        links: [
          {
            kind: 'exclusive-bundle',
            userId: USER_C,
            mycashbackIds: [ACCOUNT_2, ACCOUNT_3],
            matchedBy: 'phone',
            maskedMobile: '***1111',
            maskedEmail: '(none)',
          },
        ],
        skips: [],
      },
      thb,
    );

    expect(summary.links['exclusive-bundle']).toEqual({
      users: 1,
      accounts: 2,
      thb: 1050,
    });
    expect(summary.totalThb).toBe(1050);
  });

  it('given one account appearing in two different buckets > then totalThb counts it once', () => {
    const summary = summarizeGapFunding(
      {
        links: [
          {
            kind: 'contested-settled-owner',
            userId: USER_A,
            mycashbackIds: [ACCOUNT_1],
            matchedBy: 'phone',
            maskedMobile: '***5678',
            maskedEmail: '(none)',
          },
        ],
        skips: [
          {
            kind: 'ambiguous-shared',
            userId: USER_B,
            mycashbackIds: [ACCOUNT_1],
            matchedBy: 'email',
            maskedMobile: '(none)',
            maskedEmail: '***@x.com',
            otherUserIds: [USER_A],
          },
        ],
      },
      thb,
    );

    // Each bucket reports the money it is responsible for...
    expect(summary.links['contested-settled-owner'].thb).toBe(200);
    expect(summary.skips['ambiguous-shared'].thb).toBe(200);
    // ...but the residual is 200 THB, not 400.
    expect(summary.totalThb).toBe(200);
  });

  it('given an account with no known balance > then treats it as zero, not NaN', () => {
    const summary = summarizeGapFunding(
      {
        links: [],
        skips: [
          {
            kind: 'both-phone',
            userId: USER_A,
            mycashbackIds: ['999999999999999999999999'],
            matchedBy: 'phone',
            maskedMobile: '***5678',
            maskedEmail: '(none)',
            otherUserIds: [],
          },
        ],
      },
      thb,
    );

    expect(summary.skips['both-phone']).toEqual({
      users: 1,
      accounts: 1,
      thb: 0,
    });
  });

  it('given no gaps at all > then every bucket is zero', () => {
    const summary = summarizeGapFunding({ links: [], skips: [] }, thb);

    expect(summary.totalThb).toBe(0);
    expect(summary.skips['contested-many']).toEqual({
      users: 0,
      accounts: 0,
      thb: 0,
    });
  });
});
