import {
  flagManualMemberRateAfterPartnerSync,
  isProgramManualFeeEnabled,
  manualFeeFlagBefore,
  manualFeeFlagPercent,
  manualMemberRateAfterPartnerSync,
  mayFlagManualMemberRate,
  programFeeModePatch,
} from './program-fee-mode';

/**
 * #4969 (BE-26 fee). Founder decision, 1 Nov 2026, option A: members get
 * exactly the rate the admin types; a partner resync never overwrites it; and
 * ops are flagged when the partner's new rate puts the typed rate above the
 * member-rate limit (partner x (1 - Fee Structure fee), cut to 2 decimals,
 * never rounded).
 */

const SYNC_ACTOR = {
  type: 'system' as const,
  id: 'catalogue-sync:involve',
  label: 'Involve catalogue sync',
};
const NOW = new Date('2026-11-04T05:00:00.000Z');

/** A Manual program as the sync reads it before its write. */
function manualProgram(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: '6720d0c0ffee000000004969',
    brand_id: '6720d0c0ffee00000000b001',
    source: 'involve',
    offer_id: 4969,
    fee_mode: 'manual',
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    ...overrides,
  };
}

describe('isProgramManualFeeEnabled (#4969)', () => {
  it('is on only for the literal 1', () => {
    expect(isProgramManualFeeEnabled({ PROGRAM_MANUAL_FEE_ENABLED: '1' })).toBe(
      true,
    );
  });

  it.each([
    ['unset', undefined],
    ['0', '0'],
    ['true', 'true'],
    ['padded 1', ' 1 '],
    ['yes', 'yes'],
    ['empty', ''],
  ])('is off when %s (fail closed)', (_label, value) => {
    expect(
      isProgramManualFeeEnabled(
        value === undefined ? {} : { PROGRAM_MANUAL_FEE_ENABLED: value },
      ),
    ).toBe(false);
  });
});

describe('programFeeModePatch (#4969)', () => {
  it('writes the mode the save sends', () => {
    expect(programFeeModePatch({ fee_mode: 'manual' })).toEqual({
      fee_mode: 'manual',
    });
    expect(programFeeModePatch({ fee_mode: 'auto' })).toEqual({
      fee_mode: 'auto',
    });
  });

  it('leaves the stored mode alone when the save sends none', () => {
    expect(programFeeModePatch({})).toEqual({});
  });
});

describe('manualMemberRateAfterPartnerSync (#4969)', () => {
  it('flags a Manual program when the partner lowers its rate under the typed rate', () => {
    // 5% x 0.7 = 3.50 holds 3.00; 4% x 0.7 = 2.80 does not.
    const check = manualMemberRateAfterPartnerSync({
      before: manualProgram(),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
    });

    expect(check).not.toBeNull();
    expect(check?.percent_ceiling).toBe(2.8);
    expect(check?.findings).toEqual([
      expect.objectContaining({
        field: 'commission_store',
        member: '3%',
        ceiling: '2.8%',
      }),
    ]);
  });

  it('never flags an Auto program, nor one that never saved a mode', () => {
    for (const fee_mode of ['auto', undefined, null, 'MANUAL']) {
      expect(
        manualMemberRateAfterPartnerSync({
          before: manualProgram({ fee_mode }),
          afterPatch: { commissions: [{ Commission: '4%' }] },
          feePercent: 30,
        }),
      ).toBeNull();
    }
  });

  it('does not flag when the partner rate did not change', () => {
    // Already above the limit before the sync: that was flagged when it was
    // saved. A resync that brings the same partner rate is not a new rate.
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram({ commissions: [{ Commission: '4%' }] }),
        afterPatch: { commissions: [{ Commission: '4%' }] },
        feePercent: 30,
      }),
    ).toBeNull();
  });

  it('does not flag a write that carries no partner rate', () => {
    // Review round 1, finding 6 (mutant E): already above the limit (typed
    // 3.00% on a 4% partner rate, limit 2.80), so only the "no partner rate"
    // guard keeps every unrelated write from flagging it again.
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram({ commissions: [{ Commission: '4%' }] }),
        afterPatch: { currency: 'THB', tracking_days: 30 },
        feePercent: 30,
      }),
    ).toBeNull();
  });

  it('does not flag when the typed rate is still within the new limit', () => {
    // 4.3% x 0.7 = 3.01 holds 3.00.
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram(),
        afterPatch: { commissions: [{ Commission: '4.3%' }] },
        feePercent: 30,
      }),
    ).toBeNull();
  });

  it('cuts the new limit to 2 decimals and never rounds it up', () => {
    // 4.21% x 0.7 = 2.947. Cut: 2.94, so a typed 2.95 is above it. Rounded,
    // the limit would read 2.95 and the typed rate would slip through.
    const check = manualMemberRateAfterPartnerSync({
      before: manualProgram({ commission_store: 2.95 }),
      afterPatch: { commissions: [{ Commission: '4.21%' }] },
      feePercent: 30,
    });

    expect(check?.percent_ceiling).toBe(2.94);
    expect(check?.findings[0]).toEqual(
      expect.objectContaining({ member: '2.95%', ceiling: '2.94%' }),
    );
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram({ commission_store: 2.94 }),
        afterPatch: { commissions: [{ Commission: '4.21%' }] },
        feePercent: 30,
      }),
    ).toBeNull();
  });

  it('reads the limit on the digits, so float noise never flags a typed rate at the limit', () => {
    // 4.2 x 0.7 is 2.9399999999999995 in binary. A plain floor of x 100 gives
    // 2.93 and would flag a typed 2.94; the shared money cut reads 2.94.
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram({ commission_store: 2.94 }),
        afterPatch: { commissions: [{ Commission: '4.2%' }] },
        feePercent: 30,
      }),
    ).toBeNull();
  });

  // #5466 (review round 2 of #5445): the rule's other "above the limit"
  // status. A partner that pays a fixed amount beside a percent, with the
  // typed headline rate above the percent's limit, reads as a fixed amount
  // shown as a percent. It is still above the limit, so it is flagged; the
  // mutant `above_partner` -> `status === 'over_ceiling'` lets it through.
  it('flags a typed rate above the limit when the partner also pays a fixed amount (fixed_amount_shown_as_percent)', () => {
    // 4% x 0.7 = 2.80 does not hold the typed 3.00; THB 50 is the amount.
    const check = manualMemberRateAfterPartnerSync({
      before: manualProgram(),
      afterPatch: {
        commissions: [{ Commission: '4%' }, { Commission: 'THB 50' }],
      },
      feePercent: 30,
    });

    expect(check).not.toBeNull();
    expect(check?.status).toBe('fixed_amount_shown_as_percent');
    expect(check?.above_partner).toBe(true);
    expect(check?.percent_ceiling).toBe(2.8);
    expect(check?.amount_ceilings).toEqual({ THB: 35 });
    expect(check?.findings).toEqual([
      expect.objectContaining({
        field: 'commission_store',
        member: '3%',
        ceiling: '2.8%',
      }),
    ]);
  });

  it("uses Fee Structure's fee for the limit", () => {
    // At a 20% fee members may get 4% x 0.8 = 3.20, which holds 3.00.
    expect(
      manualMemberRateAfterPartnerSync({
        before: manualProgram(),
        afterPatch: { commissions: [{ Commission: '4%' }] },
        feePercent: 20,
      }),
    ).toBeNull();
  });

  it('checks the typed product rows the same way', () => {
    const check = manualMemberRateAfterPartnerSync({
      before: manualProgram({
        commission_store: 2,
        product_type: [{ name: 'Fashion', commission_info: '3.2' }],
      }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
    });

    expect(check?.findings).toEqual([
      expect.objectContaining({
        field: 'product_type:Fashion',
        member: '3.2%',
        ceiling: '2.8%',
      }),
    ]);
  });
});

// #5466: a writer inside a transaction keeps only the writes that can flag
// until its commit (the Involve catalogue sync), so a whole-catalogue run
// holds the Manual programs alone.
describe('mayFlagManualMemberRate (#5466)', () => {
  const OLD = process.env.PROGRAM_MANUAL_FEE_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    else process.env.PROGRAM_MANUAL_FEE_ENABLED = OLD;
  });

  it('is true for a Manual program with a fee while the switch is on', () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';

    expect(
      mayFlagManualMemberRate({ before: manualProgram(), feePercent: 30 }),
    ).toBe(true);
  });

  it.each([
    ['an Auto program', { before: manualProgram({ fee_mode: 'auto' }) }],
    [
      'a program that never saved a mode',
      { before: manualProgram({ fee_mode: undefined }) },
    ],
    ['no stored program', { before: null }],
    ['no fee read', { before: manualProgram(), feePercent: undefined }],
  ])('is false for %s', (_label, over) => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';

    expect(
      mayFlagManualMemberRate({
        before: manualProgram(),
        feePercent: 30,
        ...over,
      }),
    ).toBe(false);
  });

  it('is false while the switch is off, even for a Manual program', () => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;

    expect(
      mayFlagManualMemberRate({ before: manualProgram(), feePercent: 30 }),
    ).toBe(false);
  });
});

describe('flagManualMemberRateAfterPartnerSync (#4969)', () => {
  const OLD = process.env.PROGRAM_MANUAL_FEE_ENABLED;
  beforeEach(() => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
  });
  afterEach(() => {
    if (OLD === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    else process.env.PROGRAM_MANUAL_FEE_ENABLED = OLD;
  });

  it('records one offer.member_rate.above_partner entry naming the sync, the fee and each value above the limit', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram(),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    expect(activity.append).toHaveBeenCalledTimes(1);
    expect(activity.append).toHaveBeenCalledWith({
      actor_type: 'system',
      actor_id: 'catalogue-sync:involve',
      actor_label: 'Involve catalogue sync',
      action: 'offer.member_rate.above_partner',
      entity_type: 'offer',
      entity_id: '6720d0c0ffee000000004969',
      summary:
        "The partner's new rate puts the Manual member rate above partner x 70% (over_ceiling)",
      occurred_at: NOW,
      metadata: {
        trigger: 'partner_sync',
        fee_mode: 'manual',
        source: 'involve',
        offer_id: 4969,
        brand_id: '6720d0c0ffee00000000b001',
        subject_ids: ['6720d0c0ffee00000000b001'],
        fee_percent: 30,
        status: 'over_ceiling',
        percent_ceiling: 2.8,
        amount_ceilings: {},
        findings: [
          { field: 'commission_store', member: '3%', ceiling: '2.8%' },
        ],
      },
    });
  });

  it('records nothing while PROGRAM_MANUAL_FEE_ENABLED is not 1', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = 'true';
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram(),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    expect(activity.append).not.toHaveBeenCalled();
  });

  it('records nothing without a fee, a stored program or a flag to raise', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram(),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: undefined,
      now: NOW,
    });
    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: null,
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });
    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram({ fee_mode: 'auto' }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });
    await flagManualMemberRateAfterPartnerSync(undefined, {
      actor: SYNC_ACTOR,
      before: manualProgram(),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    expect(activity.append).not.toHaveBeenCalled();
  });

  it('never fails the sync when the entry cannot be saved', async () => {
    const activity = {
      append: jest.fn().mockRejectedValue(new Error('mongo down')),
    };

    await expect(
      flagManualMemberRateAfterPartnerSync(activity, {
        actor: SYNC_ACTOR,
        before: manualProgram(),
        afterPatch: { commissions: [{ Commission: '4%' }] },
        feePercent: 30,
        now: NOW,
      }),
    ).resolves.toBeUndefined();
    expect(activity.append).toHaveBeenCalledTimes(1);
  });

  it('leaves out the brand when the program has none', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram({ brand_id: null }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    const metadata = activity.append.mock.calls[0][0].metadata;
    expect(metadata).not.toHaveProperty('brand_id');
    expect(metadata).not.toHaveProperty('subject_ids');
  });

  it('names the write that brought the new partner rate (the Impact CSV import)', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: { type: 'admin', id: 'admin-7', label: 'ploy.k' },
      before: manualProgram({ source: 'impact' }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
      trigger: 'impact_bulk_csv',
    });

    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: 'admin-7',
        metadata: expect.objectContaining({
          trigger: 'impact_bulk_csv',
          source: 'impact',
        }),
      }),
    );
  });

  // Review round 1, finding 4: the activity log shows an admin limited to
  // some countries only the rows that carry their market.
  it("puts the program's market on the entry, so an admin limited to its country sees it", async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram({ countries_iso: ['TH'] }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });
    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram({ countries: 'Thailand, Vietnam' }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    expect(
      activity.append.mock.calls.map(([entry]) => entry.metadata.market),
    ).toEqual(['TH', ['TH', 'VN']]);
    // A partner write's flag has no admin scope of its own.
    expect(activity.append.mock.calls[0][0].metadata).not.toHaveProperty(
      'scope_kind',
    );
  });

  // Review round 1, finding 6 (mutant D): a value with no partner rate to
  // compare with is not above a limit, so the flag does not list it.
  it('lists only the values above a limit, not one with no partner rate to compare with', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await flagManualMemberRateAfterPartnerSync(activity, {
      actor: SYNC_ACTOR,
      before: manualProgram({
        product_type: [
          { name: 'Gift card', pay_in: 'cash', amount: 50, currency: 'THB' },
        ],
      }),
      afterPatch: { commissions: [{ Commission: '4%' }] },
      feePercent: 30,
      now: NOW,
    });

    expect(activity.append.mock.calls[0][0].metadata.findings).toEqual([
      { field: 'commission_store', member: '3%', ceiling: '2.8%' },
    ]);
  });

  it('never fails the write it follows, even on a stored row it cannot read', async () => {
    // A BigInt cannot be compared as JSON: the check itself throws. The sync
    // or import that called the flag must still go on.
    const activity = { append: jest.fn().mockResolvedValue(undefined) };

    await expect(
      flagManualMemberRateAfterPartnerSync(activity, {
        actor: SYNC_ACTOR,
        before: manualProgram({ commissions: [{ Commission: BigInt(5) }] }),
        afterPatch: { commissions: [{ Commission: '4%' }] },
        feePercent: 30,
        now: NOW,
      }),
    ).resolves.toBeUndefined();
    expect(activity.append).not.toHaveBeenCalled();
  });
});

describe('manualFeeFlagPercent (#4969)', () => {
  const OLD = process.env.PROGRAM_MANUAL_FEE_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    else process.env.PROGRAM_MANUAL_FEE_ENABLED = OLD;
  });

  function feeRates(row: unknown) {
    const lean = jest.fn().mockResolvedValue(row);
    return { findOne: jest.fn(() => ({ lean })) };
  }

  it("reads Fee Structure's system percent while the switch is on", async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    await expect(manualFeeFlagPercent(feeRates({ system: 20 }))).resolves.toBe(
      20,
    );
    await expect(
      manualFeeFlagPercent(feeRates({ system: '25' })),
    ).resolves.toBe(25);
  });

  it("uses the member-rate rule's 30% fallback when no fee row is usable", async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    await expect(manualFeeFlagPercent(feeRates(null))).resolves.toBe(30);
    await expect(
      manualFeeFlagPercent(feeRates({ system: 'abc' })),
    ).resolves.toBe(30);
  });

  it('reads nothing while the switch is off', async () => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    const reader = feeRates({ system: 20 });

    await expect(manualFeeFlagPercent(reader)).resolves.toBeUndefined();
    expect(reader.findOne).not.toHaveBeenCalled();
  });

  it('flags nothing rather than guess a fee when the sync has no Fee Structure model', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    await expect(manualFeeFlagPercent(undefined)).resolves.toBeUndefined();
  });

  it('never throws: a failed fee read flags nothing and the sync goes on', async () => {
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    const failing = {
      findOne: jest.fn(() => ({
        lean: jest.fn().mockRejectedValue(new Error('mongo down')),
      })),
    };

    await expect(manualFeeFlagPercent(failing)).resolves.toBeUndefined();
  });
});

// Review round 1, finding 3: a partner writer reads the program it is about
// to replace just before its write, not from a copy loaded when its run
// began, so the flag compares against what the write replaces.
describe('manualFeeFlagBefore (#4969)', () => {
  function offers(row: unknown) {
    const lean = jest.fn().mockResolvedValue(row);
    const select = jest.fn((_fields: string) => ({ lean }));
    return { findOne: jest.fn(() => ({ select })), select };
  }

  it("reads the program by the write's own filter, with every field the flag reads", async () => {
    const stored = { _id: 'p1', fee_mode: 'manual' };
    const reader = offers(stored);

    await expect(
      manualFeeFlagBefore(reader, { source: 'impact', offer_id: 7 }, 30),
    ).resolves.toEqual(stored);

    expect(reader.findOne).toHaveBeenCalledWith({
      source: 'impact',
      offer_id: 7,
    });
    expect(String(reader.select.mock.calls[0][0]).split(' ')).toEqual(
      expect.arrayContaining([
        '_id',
        'brand_id',
        'source',
        'offer_id',
        'fee_mode',
        'commission_store',
        'commissions',
        'product_type',
        'upsize_special_commission',
        'upsize_product_types',
        'countries_iso',
        'countries',
      ]),
    );
  });

  it('reads nothing without a fee (the switch is off) or a model', async () => {
    const reader = offers({ _id: 'p1' });

    await expect(
      manualFeeFlagBefore(reader, { _id: 'p1' }, undefined),
    ).resolves.toBeNull();
    await expect(
      manualFeeFlagBefore(undefined, { _id: 'p1' }, 30),
    ).resolves.toBeNull();
    expect(reader.findOne).not.toHaveBeenCalled();
  });

  it('answers null for a program that is gone', async () => {
    await expect(
      manualFeeFlagBefore(offers(null), { _id: 'p1' }, 30),
    ).resolves.toBeNull();
  });

  it('never throws: a failed read flags nothing and the write goes on', async () => {
    const failing = {
      findOne: jest.fn(() => ({
        select: jest.fn(() => ({
          lean: jest.fn().mockRejectedValue(new Error('mongo down')),
        })),
      })),
    };

    await expect(
      manualFeeFlagBefore(failing, { _id: 'p1' }, 30),
    ).resolves.toBeNull();
  });
});
