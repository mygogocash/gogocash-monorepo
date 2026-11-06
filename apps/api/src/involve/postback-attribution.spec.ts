import {
  applyAttributionQuarantine,
  applyCompensatedOrderHold,
  applyFlaggedProgrammeHold,
  applyPostbackIntegrityQuarantine,
  applyPostbackTrustQuarantine,
  FORGED_QUEST_REWARD_NAME_REASON,
  OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
  ORDER_COMPENSATED_REASON,
  PREDATES_MINT_REASON,
  PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
  PROGRAMME_HOLD_FIELD,
  programmeHoldOf,
  CAP_CURRENCY_HOLD_FIELD,
  capCurrencyHoldOf,
  programmeNoCashbackHoldEnabled,
  QUARANTINE_STATUS,
  UNATTRIBUTED_GUEST_REASON,
  UNATTRIBUTED_LINK_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
  UNMATCHED_ATTRIBUTION_REASON,
} from './postback-attribution';
import { RELEASABLE_QUARANTINE_REASONS } from 'src/common/conversion-status';

describe('applyAttributionQuarantine', () => {
  const approved = {
    conversion_id: 999,
    conversion_status: 'approved',
    payout: 5000,
    raw: { source: 'involve_postback' },
  };

  it('given a matched mint > returns the payload unchanged', () => {
    const result = applyAttributionQuarantine(approved, true);
    expect(result).toEqual(approved);
  });

  it('given no matched mint > forces the quarantined status', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
  });

  it('given no matched mint > flags the row with a reason', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.flagged).toBe(true);
    expect(result.flag_reason).toBe(UNMATCHED_ATTRIBUTION_REASON);
  });

  it('given no matched mint > preserves the original status for ops review', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(
      (result.raw as Record<string, unknown>).original_conversion_status,
    ).toBe('approved');
  });

  it('given no matched mint > does not mutate the input payload', () => {
    applyAttributionQuarantine(approved, false);
    expect(approved.conversion_status).toBe('approved');
  });

  it('given a quarantined row > never reports the approved status any balance query matches', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.conversion_status).not.toBe('approved');
  });

  it('given no parsable user > labels it as an unattributed link, not a mismatch', () => {
    const result = applyAttributionQuarantine(
      approved,
      false,
      UNATTRIBUTED_LINK_REASON,
    );
    expect(result.flag_reason).toBe('unattributed_manual_link');
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
  });

  describe('flag_reason precedence (seam with the mapper-set reasons)', () => {
    it('given an incoming payload already flagged amount_out_of_range > the quarantine reason wins but the original is preserved', () => {
      const outOfRange = {
        ...approved,
        flagged: true,
        flag_reason: 'amount_out_of_range',
      };
      const result = applyAttributionQuarantine(outOfRange, false);
      expect(result.flag_reason).toBe(UNMATCHED_ATTRIBUTION_REASON);
      expect((result.raw as Record<string, unknown>).original_flag_reason).toBe(
        'amount_out_of_range',
      );
    });

    it('given an incoming payload already flagged missing_merchant_id > the quarantine reason wins but the original is preserved', () => {
      const missingMerchant = {
        ...approved,
        flagged: true,
        flag_reason: 'missing_merchant_id',
      };
      const result = applyAttributionQuarantine(missingMerchant, false);
      expect(result.flag_reason).toBe(UNMATCHED_ATTRIBUTION_REASON);
      expect((result.raw as Record<string, unknown>).original_flag_reason).toBe(
        'missing_merchant_id',
      );
    });

    it('given an incoming payload with no prior flag_reason > raw gains no original_flag_reason key at all', () => {
      const result = applyAttributionQuarantine(approved, false);
      expect(
        Object.prototype.hasOwnProperty.call(
          result.raw as Record<string, unknown>,
          'original_flag_reason',
        ),
      ).toBe(false);
    });

    it('given a matched mint carrying a prior flag_reason > the payload (and its reason) pass through unchanged', () => {
      const outOfRange = {
        ...approved,
        flagged: true,
        flag_reason: 'amount_out_of_range',
      };
      const result = applyAttributionQuarantine(outOfRange, true);
      expect(result).toEqual(outOfRange);
      expect(result.flag_reason).toBe('amount_out_of_range');
    });
  });
});

describe('applyPostbackIntegrityQuarantine', () => {
  const approved = {
    conversion_id: 999,
    conversion_status: 'approved',
    offer_name: 'Shopee TH',
    payout: 5000,
    raw: { source: 'involve_postback' },
  };

  it('given a matched attributed row with a normal offer > leaves the payload unchanged', () => {
    expect(applyPostbackIntegrityQuarantine(approved)).toEqual(approved);
  });

  it('given a matched mint with amount_out_of_range > quarantines so the row cannot hit balance', () => {
    // Attribution only soft-flags magnitude; without this second gate a
    // paid+minted postback with payout=99999999999 would stay approved and
    // become fully withdrawable via buildApprovedUserConversionsFilter.
    const outOfRange = {
      ...approved,
      flagged: true,
      flag_reason: 'amount_out_of_range',
    };
    const result = applyPostbackIntegrityQuarantine(outOfRange);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
    expect(result.flag_reason).toBe(OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON);
    expect(result.conversion_status).not.toBe('approved');
    expect(
      (result.raw as Record<string, unknown>).original_conversion_status,
    ).toBe('approved');
  });

  it('given a matched mint whose offer_name claims a quest reward > quarantines', () => {
    // Quest rewards are written only by admin/quest pipelines with
    // quest_synthetic_reward: true. Postback query strings control offer_name,
    // so trusting reward_conversion_quest here would fee-exempt + uncapped
    // spendable credit (checkWithdraw / listCheckWithdrawNew).
    const forgedQuest = {
      ...approved,
      offer_name: 'reward_conversion_quest',
    };
    const result = applyPostbackIntegrityQuarantine(forgedQuest);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
    expect(result.flag_reason).toBe(FORGED_QUEST_REWARD_NAME_REASON);
  });

  it('given a feed row whose offer_name claims a referral bonus > quarantines it like the quest name (#3484)', () => {
    // The bonus row is ours: it is fee-exempt and uncapped on withdrawal. A feed
    // can name any offer, so a row that claims the bonus name is held.
    const forgedBonus = {
      ...approved,
      offer_name: 'referral_bonus_conversion',
    };
    const result = applyPostbackIntegrityQuarantine(forgedBonus);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
    expect(result.flag_reason).toBe('forged_referral_bonus_name');
  });

  it('given a row already quarantined for attribution > does not overwrite the primary reason', () => {
    const already = applyAttributionQuarantine(
      {
        ...approved,
        flagged: true,
        flag_reason: 'amount_out_of_range',
        offer_name: 'reward_conversion_quest',
      },
      false,
    );
    const result = applyPostbackIntegrityQuarantine(already);
    expect(result.flag_reason).toBe(UNMATCHED_ATTRIBUTION_REASON);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
  });
});

describe('applyCompensatedOrderHold (#3114)', () => {
  const COMPENSATION = {
    adjustmentId: '6a1b2c3d4e5f60718293a4b5',
    compensatedAt: '2026-10-20T03:00:00.000Z',
  };
  const pending = {
    conversion_id: 900003524,
    conversion_status: 'pending',
    payout: 30,
    raw: { source: 'involve_postback' },
  };

  it('holds a pending or approved order as order_compensated, keeping the partner status and the compensation', () => {
    expect(applyCompensatedOrderHold(pending, COMPENSATION)).toMatchObject({
      conversion_status: QUARANTINE_STATUS,
      flagged: true,
      flag_reason: ORDER_COMPENSATED_REASON,
      raw: {
        source: 'involve_postback',
        original_conversion_status: 'pending',
        compensation_adjustment_id: COMPENSATION.adjustmentId,
        compensated_at: COMPENSATION.compensatedAt,
      },
    });
  });

  it('keeps the earlier attribution hold as the original reason when it replaces it', () => {
    const attributed = applyAttributionQuarantine(
      { ...pending, conversion_status: 'approved' },
      false,
      UNMATCHED_ATTRIBUTION_REASON,
    );
    expect(applyCompensatedOrderHold(attributed, COMPENSATION)).toMatchObject({
      conversion_status: QUARANTINE_STATUS,
      flag_reason: ORDER_COMPENSATED_REASON,
      raw: {
        original_flag_reason: UNMATCHED_ATTRIBUTION_REASON,
        original_conversion_status: 'approved',
        compensation_adjustment_id: COMPENSATION.adjustmentId,
      },
    });
  });

  it('passes a rejection through unchanged, because it pays nobody', () => {
    const rejected = { ...pending, conversion_status: 'rejected' };
    expect(applyCompensatedOrderHold(rejected, COMPENSATION)).toBe(rejected);
  });

  it('keeps the reason of a row held for a reason that is neither ours nor releasable, and still records the compensation', () => {
    const outOfRange = applyPostbackIntegrityQuarantine({
      ...pending,
      conversion_status: 'approved',
      payout: 99999999,
    });
    expect(outOfRange.flag_reason).toBe(OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON);
    expect(applyCompensatedOrderHold(outOfRange, COMPENSATION)).toMatchObject({
      conversion_status: QUARANTINE_STATUS,
      flag_reason: OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
      raw: {
        compensation_adjustment_id: COMPENSATION.adjustmentId,
        compensated_at: COMPENSATION.compensatedAt,
      },
    });
  });

  it('is never releasable: release refuses order_compensated', () => {
    expect(RELEASABLE_QUARANTINE_REASONS).not.toContain(
      ORDER_COMPENSATED_REASON,
    );
  });
});

describe('applyFlaggedProgrammeHold (#3118 item 5)', () => {
  const pending = {
    conversion_id: 900031180,
    conversion_status: 'pending',
    payout: 30,
    raw: { source: 'involve_postback' },
  };

  it('P1: holds a pending order for the flag and keeps the status it would have had', () => {
    expect(applyFlaggedProgrammeHold(pending)).toMatchObject({
      conversion_status: QUARANTINE_STATUS,
      flagged: true,
      flag_reason: PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
      raw: {
        source: 'involve_postback',
        original_conversion_status: 'pending',
      },
    });
  });

  it('P2 (PIN): returns a rejection unchanged, because it pays nobody', () => {
    const rejected = { ...pending, conversion_status: 'rejected' };
    expect(applyFlaggedProgrammeHold(rejected)).toBe(rejected);
  });

  it('P3: takes over a hold another review could lift, keeping that reason as the original', () => {
    const unmatched = applyAttributionQuarantine(
      { ...pending, conversion_status: 'approved' },
      false,
    );
    expect(applyFlaggedProgrammeHold(unmatched)).toMatchObject({
      conversion_status: QUARANTINE_STATUS,
      flag_reason: PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
      raw: {
        original_conversion_status: 'approved',
        original_flag_reason: UNMATCHED_ATTRIBUTION_REASON,
      },
    });
    const untagged = applyAttributionQuarantine(
      pending,
      false,
      UNATTRIBUTED_LINK_REASON,
    );
    expect(applyFlaggedProgrammeHold(untagged)).toMatchObject({
      flag_reason: PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
      raw: { original_flag_reason: UNATTRIBUTED_LINK_REASON },
    });
  });

  it('P4 (PIN): leaves a hold no review can lift with its own reason', () => {
    const outOfRange = applyPostbackIntegrityQuarantine({
      ...pending,
      conversion_status: 'approved',
      payout: 99999999,
    });
    expect(applyFlaggedProgrammeHold(outOfRange)).toBe(outOfRange);
    const compensated = applyCompensatedOrderHold(pending, {
      adjustmentId: '6a1b2c3d4e5f60718293a4b5',
      compensatedAt: '2026-10-20T03:00:00.000Z',
    });
    expect(applyFlaggedProgrammeHold(compensated)).toBe(compensated);
    const guest = applyAttributionQuarantine(
      pending,
      false,
      UNATTRIBUTED_GUEST_REASON,
    );
    expect(applyFlaggedProgrammeHold(guest)).toBe(guest);
  });

  it('P5 (PIN): is not releasable until the admin change adds it to both lists', () => {
    expect(RELEASABLE_QUARANTINE_REASONS).not.toContain(
      PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
    );
  });

  it('P6: programmeHoldOf reads only a valid time', () => {
    const at = new Date('2026-10-30T04:00:00.000Z');
    expect(PROGRAMME_HOLD_FIELD).toBe('programme_cashback_held_at');
    expect(programmeHoldOf({ [PROGRAMME_HOLD_FIELD]: at })).toEqual(at);
    expect(
      programmeHoldOf({ [PROGRAMME_HOLD_FIELD]: at.toISOString() }),
    ).toEqual(at);
    for (const value of ['not a date', 0, true, null, undefined]) {
      expect(programmeHoldOf({ [PROGRAMME_HOLD_FIELD]: value })).toBeNull();
    }
    expect(programmeHoldOf(null)).toBeNull();
    expect(programmeHoldOf([])).toBeNull();
  });
});

describe('capCurrencyHoldOf (#5438 slice 2, review L6)', () => {
  it('reads a stored time, as a Date or as text, and nothing else', () => {
    const at = new Date('2026-11-05T04:00:00.000Z');
    expect(CAP_CURRENCY_HOLD_FIELD).toBe('cap_currency_held_at');
    expect(capCurrencyHoldOf({ [CAP_CURRENCY_HOLD_FIELD]: at })).toEqual(at);
    expect(
      capCurrencyHoldOf({ [CAP_CURRENCY_HOLD_FIELD]: at.toISOString() }),
    ).toEqual(at);
    for (const value of ['not a date', 0, true, null, undefined]) {
      expect(
        capCurrencyHoldOf({ [CAP_CURRENCY_HOLD_FIELD]: value }),
      ).toBeNull();
    }
    expect(capCurrencyHoldOf(null)).toBeNull();
    expect(capCurrencyHoldOf([])).toBeNull();
  });
});

describe('programmeNoCashbackHoldEnabled (#3118 item 5, opt-in)', () => {
  it('P7: only the literal 1 or true turns the hold on', () => {
    expect(
      programmeNoCashbackHoldEnabled({
        PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1',
      }),
    ).toBe(true);
    expect(
      programmeNoCashbackHoldEnabled({
        PROGRAMME_NO_CASHBACK_HOLD_ENABLED: 'true',
      }),
    ).toBe(true);
  });

  it.each([
    undefined,
    '',
    '0',
    'false',
    'FALSE',
    'TRUE',
    'True',
    'yes',
    'on',
    ' 1',
    '1 ',
    'dry-run',
  ])("P8 (PIN): %p keeps today's crediting", (value) => {
    expect(
      programmeNoCashbackHoldEnabled({
        PROGRAMME_NO_CASHBACK_HOLD_ENABLED: value,
      }),
    ).toBe(false);
  });
});

/**
 * #5305: every hold these guards set is the system's own flag, so the
 * Transactions row says so and an admin's Remove flag can be refused for it.
 */
describe('postback holds carry the system flag source (#5305)', () => {
  const approved = {
    conversion_id: 999,
    conversion_status: 'approved',
    payout: 5000,
    raw: { source: 'involve_postback' },
  };

  it('an unmatched mint is held as a system flag', () => {
    expect(applyAttributionQuarantine(approved, false)).toMatchObject({
      flagged: true,
      flag_reason: UNMATCHED_ATTRIBUTION_REASON,
      flag_source: 'system',
    });
  });

  it('an integrity hold is a system flag', () => {
    expect(
      applyPostbackIntegrityQuarantine({
        ...approved,
        offer_name: 'reward_conversion_quest',
      }),
    ).toMatchObject({
      flagged: true,
      flag_reason: FORGED_QUEST_REWARD_NAME_REASON,
      flag_source: 'system',
    });
  });

  it('a trust hold is a system flag, and so is its new reason on a row another guard held', () => {
    expect(
      applyPostbackTrustQuarantine(approved, PREDATES_MINT_REASON),
    ).toMatchObject({
      flagged: true,
      flag_reason: PREDATES_MINT_REASON,
      flag_source: 'system',
    });
    const heldByAnother = applyAttributionQuarantine(approved, false);
    expect(
      applyPostbackTrustQuarantine(
        { ...heldByAnother, flag_source: 'admin' },
        UNCONFIRMED_FIRST_APPROVAL_REASON,
      ),
    ).toMatchObject({
      flagged: true,
      flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      flag_source: 'system',
    });
  });

  it('a compensated order and a flagged programme are held as system flags', () => {
    expect(
      applyCompensatedOrderHold(approved, {
        adjustmentId: 'adj-1',
        compensatedAt: '2026-10-01T00:00:00.000Z',
      }),
    ).toMatchObject({ flagged: true, flag_source: 'system' });
    expect(applyFlaggedProgrammeHold(approved)).toMatchObject({
      flagged: true,
      flag_reason: PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
      flag_source: 'system',
    });
  });

  it('a matched, clean postback gains no source', () => {
    expect(applyAttributionQuarantine(approved, true)).not.toHaveProperty(
      'flag_source',
    );
    expect(applyPostbackIntegrityQuarantine(approved)).not.toHaveProperty(
      'flag_source',
    );
  });
});
