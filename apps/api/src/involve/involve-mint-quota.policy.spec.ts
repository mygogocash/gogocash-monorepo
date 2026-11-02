import {
  classifyInvolveMintTier,
  involveMintQuotaCovers,
  involveMintQuotaHeadroom,
  involveMintQuotaWarns,
  involveMintQuotaWindowStart,
  readInvolveMintQuotaPolicy,
  shouldRationInvolveMint,
} from './involve-mint-quota.policy';

const policy = readInvolveMintQuotaPolicy({});

describe('involve mint quota policy (#2258)', () => {
  it('defaults to the ticket floors and a 1,000 cap', () => {
    expect(policy).toEqual({
      cap: 1000,
      windowDays: 30,
      warnPct: 70,
      highWaterPct: 85,
      floorPct: { regular: 55, new: 25, top: 20 },
    });
  });

  it('treats cap 0 as disabled', () => {
    const disabled = readInvolveMintQuotaPolicy({
      INVOLVE_MINT_QUOTA_CAP: '0',
    });
    expect(disabled.cap).toBe(0);
    expect(
      shouldRationInvolveMint({
        policy: disabled,
        usedTotal: 999,
        usedByTier: { new: 0, regular: 0, top: 999 },
        thisTier: 'top',
      }),
    ).toBe(false);
    expect(involveMintQuotaWarns({ policy: disabled, usedTotal: 999 })).toBe(
      false,
    );
  });

  it('classifies 1 brand as new, 2–4 as regular, 5+ as top', () => {
    expect(classifyInvolveMintTier(1)).toBe('new');
    expect(classifyInvolveMintTier(2)).toBe('regular');
    expect(classifyInvolveMintTier(4)).toBe('regular');
    expect(classifyInvolveMintTier(5)).toBe('top');
  });

  it('does not ration below the high-water mark', () => {
    expect(
      shouldRationInvolveMint({
        policy,
        usedTotal: 849,
        usedByTier: { new: 0, regular: 0, top: 849 },
        thisTier: 'top',
      }),
    ).toBe(false);
  });

  it('warns from 70% even when rationing is still off', () => {
    expect(involveMintQuotaWarns({ policy, usedTotal: 699 })).toBe(false);
    expect(involveMintQuotaWarns({ policy, usedTotal: 700 })).toBe(true);
  });

  it('still allows a starved new-member mint above high water', () => {
    expect(
      shouldRationInvolveMint({
        policy,
        usedTotal: 900,
        usedByTier: { new: 10, regular: 700, top: 190 },
        thisTier: 'new',
      }),
    ).toBe(false);
  });

  it('refuses a top mint that would starve other floors above high water', () => {
    expect(
      shouldRationInvolveMint({
        policy,
        usedTotal: 900,
        usedByTier: { new: 10, regular: 500, top: 390 },
        thisTier: 'top',
      }),
    ).toBe(true);
  });

  it('reads floors from env without a deploy', () => {
    const custom = readInvolveMintQuotaPolicy({
      INVOLVE_MINT_QUOTA_CAP: '500',
      INVOLVE_MINT_QUOTA_HIGH_WATER_PCT: '90',
      INVOLVE_MINT_QUOTA_FLOOR_NEW_PCT: '30',
    });
    expect(custom.cap).toBe(500);
    expect(custom.highWaterPct).toBe(90);
    expect(custom.floorPct.new).toBe(30);
  });

  it('counts the same rolling window the quota service uses, and treats cap 0 as uncapped', () => {
    const now = new Date('2026-11-01T00:00:00.000Z');
    expect(involveMintQuotaWindowStart(policy, now).toISOString()).toBe(
      '2026-10-02T00:00:00.000Z',
    );
    const room = involveMintQuotaHeadroom(policy, 40);
    expect(room).toEqual({ capped: true, left: 960 });
    expect(involveMintQuotaCovers(room, 960)).toBe(true);
    expect(involveMintQuotaCovers(room, 961)).toBe(false);
    const open = involveMintQuotaHeadroom(
      readInvolveMintQuotaPolicy({ INVOLVE_MINT_QUOTA_CAP: '0' }),
      5000,
    );
    expect(open.capped).toBe(false);
    expect(involveMintQuotaCovers(open, 5000)).toBe(true);
  });
});
