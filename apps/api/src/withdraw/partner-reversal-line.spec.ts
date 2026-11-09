import { Types } from 'mongoose';
import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import { classifyRejectionReason } from 'src/common/conversion-rejection-reason';
import { resolveCustomerOfferName } from 'src/offer/offer-display-name';

import { applyPartnerReversal } from './partner-reversal-line';
import { REFERRAL_BONUS_OFFER_NAME } from './synthetic-payout-conversion';

type Doc = Record<string, unknown>;

const USER = 'aaaaaaaaaaaaaaaaaaaa3107';
const ROW_ID = new Types.ObjectId('64b000000000000000003107');
const NOW = new Date('2026-10-29T03:00:00.000Z');
const ON = { PARTNER_REVERSAL_LINE_ENABLED: '1' };
const BRAND =
  resolveCustomerOfferName({ offer_name: 'Lazada TH - CPS' }) || 'Partner';
const TAKE_BACK_KEY = 'partner-reversal:64b000000000000000003107:1:take_back';
const RESTORE_KEY = 'partner-reversal:64b000000000000000003107:1:restore';
const REJECT = {
  adapter: 'postback',
  authoritative: false,
  partnerWord: 'rejected',
};
const PULL_APPROVED = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'approved',
};
const CUT_OVER_ENV = {
  ...ON,
  PAID_ONLY_WITHDRAW_FROM: '2026-10-01T00:00:00+07:00',
};
const OFFER_CAP_30 = { offer_id: 10, source: 'involve', max_cap: 30 };
const OFFER_CAP_OFF = { offer_id: 10, source: 'involve', max_cap: 0 };
const NO_SAVED_TERMS = {
  terms_fee_percent: undefined,
  terms_max_cap: undefined,
};
/** An order whose take-back line (episode 2) is open. */
const TAKEN_BACK = { partner_reversal_open_at: NOW, partner_reversal_count: 2 };

afterEach(() => {
  delete process.env.PARTNER_REVERSAL_LINE_ENABLED;
  delete process.env.PAID_ONLY_WITHDRAW_FROM;
  delete process.env.CASHBACK_LOCK_ENABLED;
  delete process.env.MAX_CAP_ENFORCE_FROM;
  delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
});

/** A Confirmed Involve purchase: approved, 170 payout, 20% fee, saved cap 50. */
function confirmedRow(over: Doc = {}): Doc {
  return {
    _id: ROW_ID,
    conversion_id: 900001,
    source: 'involve',
    offer_id: 10,
    offer_name: 'Lazada TH - CPS',
    user_id: new Types.ObjectId(USER),
    aff_sub1: `user_id:${USER}`,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 170,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
    createdAt: new Date('2026-10-20T00:05:00.000Z'),
    ...over,
  };
}

/** The partner's notice as the ingest hands it over. */
function notice(over: Doc = {}): Doc {
  return {
    conversion_id: 900001,
    source: 'involve',
    conversion_status: 'rejected',
    rejection_reason_type: 'cancelled_or_returned',
    ...over,
  };
}

// The marker write's filter: the row by id, and the marker fields it expects.
function markerMatches(doc: Doc, filter: Doc): boolean {
  if (String(doc._id) !== String(filter._id)) return false;
  const open = filter.partner_reversal_open_at as Doc | undefined;
  if (
    open !== undefined &&
    (doc.partner_reversal_open_at !== undefined) !== open.$exists
  ) {
    return false;
  }
  const count = filter.partner_reversal_count;
  if (count !== undefined) {
    if (typeof count === 'object' && count !== null) {
      if (
        (doc.partner_reversal_count !== undefined) !==
        (count as Doc).$exists
      ) {
        return false;
      }
    } else if (doc.partner_reversal_count !== count) {
      return false;
    }
  }
  return true;
}

type HarnessOptions = {
  row: Doc | null;
  offers?: Doc[];
  fee?: Doc | null;
  lines?: Doc[];
  env?: Record<string, string>;
  feeModel?: boolean;
  lineModel?: boolean;
};

function harness({
  row,
  offers = [],
  fee = { system: 20, max_cap: 100 },
  lines = [],
  env = ON,
  feeModel = true,
  lineModel = true,
}: HarnessOptions) {
  const conversions: Doc[] = row ? [row] : [];
  const conversionModel = {
    findOne: jest.fn((filter: Doc) => ({
      lean: async () => {
        const found = conversions.find(
          (doc) => doc.conversion_id === filter.conversion_id,
        );
        return found ? { ...found } : null;
      },
    })),
    updateOne: jest.fn(
      async (filter: Doc, update: { $set?: Doc; $unset?: Doc }) => {
        const doc = conversions.find((candidate) =>
          markerMatches(candidate, filter),
        );
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
        return { matchedCount: 1, modifiedCount: 1 };
      },
    ),
  };
  const offerModel = { find: jest.fn(() => ({ lean: async () => offers })) };
  const feeRateModel = feeModel
    ? { findOne: jest.fn(() => ({ lean: async () => fee })) }
    : null;
  const lineDocs: Doc[] = [...lines];
  // `{ $in: [...] }`: a line looked up on a merged owner and its kept account (#5862 X2).
  const sameLine = (doc: Doc, userId: unknown, key: unknown) => {
    const owners = (userId as { $in?: unknown[] } | null)?.$in;
    return (
      (owners
        ? owners.map(String).includes(String(doc.user_id))
        : String(doc.user_id) === String(userId)) && doc.idempotency_key === key
    );
  };
  const walletAdjustmentModel = lineModel
    ? {
        findOne: jest.fn((filter: Doc) => ({
          lean: async () =>
            lineDocs.find((doc) =>
              sameLine(doc, filter.user_id, filter.idempotency_key),
            ) ?? null,
        })),
        create: jest.fn(async (doc: Doc) => {
          if (
            lineDocs.some((line) =>
              sameLine(line, doc.user_id, doc.idempotency_key),
            )
          ) {
            throw Object.assign(new Error('E11000 duplicate key'), {
              code: 11000,
            });
          }
          lineDocs.push(doc);
          return doc;
        }),
      }
    : null;
  const deps = {
    conversionModel,
    offerModel,
    feeRateModel,
    walletAdjustmentModel,
    env,
    now: () => NOW,
  };
  return { deps, conversions, lineDocs };
}

describe('applyPartnerReversal (#3107 D3-B)', () => {
  it('records one take-back line for a partner rejection of a Confirmed order and refuses the notice', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toEqual({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(1);
    expect(lineDocs[0]).toMatchObject({
      type: 'debit',
      amount: 50,
      currency: 'THB',
      reason: `${BRAND} notice: Order was cancelled or returned`,
      admin_id: 'system:partner-reversal',
      admin_name: 'Partner notice (automatic)',
      idempotency_key: TAKE_BACK_KEY,
      partner_reversal: {
        kind: 'take_back',
        conversion_id: '900001',
        source: 'involve',
        episode: 1,
        partner_status: 'rejected',
        reason_type: 'cancelled_or_returned',
        brand: BRAND,
      },
    });
    expect(String(lineDocs[0].user_id)).toBe(USER);
    expect(
      String((lineDocs[0].partner_reversal as Doc).conversion_object_id),
    ).toBe(String(ROW_ID));
    expect(lineDocs[0].idempotency_effect_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
      conversion_status: 'approved',
      payout: 170,
    });
  });

  it('a repeated rejection writes no second line and is still refused', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });
    await applyPartnerReversal(deps, notice(), REJECT);

    const second = await applyPartnerReversal(deps, notice(), REJECT);

    expect(second).toEqual({
      refuseNotice: true,
      outcome: 'take_back_repeat',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(1);
    expect(deps.walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
  });

  it('a retry after a failed marker write reuses the line and writes the marker', async () => {
    const line = {
      user_id: new Types.ObjectId(USER),
      idempotency_key: TAKE_BACK_KEY,
      type: 'debit',
      amount: 50,
      currency: 'THB',
    };
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow(),
      lines: [line],
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict.outcome).toBe('take_back_recorded');
    expect(lineDocs).toHaveLength(1);
    expect(deps.walletAdjustmentModel.create).not.toHaveBeenCalled();
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('a racing writer that wins the unique key does not fail the notice', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    // The racing writer's line lands after our find and before our create.
    lineDocs.push({
      user_id: new Types.ObjectId(USER),
      idempotency_key: TAKE_BACK_KEY,
      type: 'debit',
      amount: 50,
      currency: 'THB',
    });
    deps.walletAdjustmentModel.findOne = jest.fn((_filter: Doc) => ({
      lean: async () => null,
    }));

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      refuseNotice: true,
      outcome: 'take_back_recorded',
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({ partner_reversal_count: 1 });
  });

  it('any other line-store error reaches the caller and no marker is written', async () => {
    const { deps, conversions } = harness({ row: confirmedRow() });
    deps.walletAdjustmentModel.create.mockRejectedValueOnce(new Error('boom'));

    await expect(applyPartnerReversal(deps, notice(), REJECT)).rejects.toThrow(
      'boom',
    );
    expect(conversions[0].partner_reversal_open_at).toBeUndefined();
  });

  it('a rejection of an order that is not Confirmed is left to the status move', async () => {
    const pending = harness({
      row: confirmedRow({ conversion_status: 'pending' }),
    });
    expect(await applyPartnerReversal(pending.deps, notice(), REJECT)).toEqual({
      refuseNotice: false,
      outcome: 'not_confirmed',
    });
    expect(pending.lineDocs).toHaveLength(0);
    expect(pending.conversions[0]).not.toHaveProperty(
      'partner_reversal_open_at',
    );

    const approvedAfterCutOverUnpaid = harness({
      row: confirmedRow({
        partner_approved_at: new Date('2026-10-15T00:00:00.000Z'),
      }),
      env: CUT_OVER_ENV,
    });
    expect(
      await applyPartnerReversal(
        approvedAfterCutOverUnpaid.deps,
        notice(),
        REJECT,
      ),
    ).toEqual({ refuseNotice: false, outcome: 'not_confirmed' });
    expect(approvedAfterCutOverUnpaid.lineDocs).toHaveLength(0);
    expect(approvedAfterCutOverUnpaid.conversions[0]).not.toHaveProperty(
      'partner_reversal_open_at',
    );
  });

  it('after the cut-over a paid order is Confirmed, so its rejection is taken back', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({
        partner_approved_at: new Date('2026-10-15T00:00:00.000Z'),
        partner_status: 'paid',
        partner_paid_at: new Date('2026-10-25T00:00:00.000Z'),
      }),
      env: CUT_OVER_ENV,
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict.outcome).toBe('take_back_recorded');
    expect(lineDocs).toHaveLength(1);
  });

  it('a take-back written while the cut-over is unset keeps the order counted once the cut-over is armed, and a restore clears it (#3107)', async () => {
    const CUT_OVER = new Date('2026-11-13T00:00:00+07:00');
    const armed = {
      ...ON,
      PAID_ONLY_WITHDRAW_FROM: '2026-11-13T00:00:00+07:00',
    };
    // Approved after the cut-over and not paid: Confirmed only while the cut-over is unset.
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({
        partner_approved_at: new Date('2026-11-20T00:00:00.000Z'),
      }),
    });

    expect(await applyPartnerReversal(deps, notice(), REJECT)).toMatchObject({
      outcome: 'take_back_recorded',
      amount: 50,
    });

    // Ops then arm the same cut-over: the order stays counted, so its debit offsets it.
    const armedDeps = { ...deps, env: armed };
    expect(isConfirmedConversion(conversions[0], CUT_OVER)).toBe(true);
    expect(await applyPartnerReversal(armedDeps, notice(), REJECT)).toEqual({
      refuseNotice: true,
      outcome: 'take_back_repeat',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(1);

    // The partner confirms the order again: the restore cancels the debit and the order leaves the count.
    expect(
      await applyPartnerReversal(
        armedDeps,
        notice({
          conversion_status: 'approved',
          rejection_reason_type: undefined,
        }),
        PULL_APPROVED,
      ),
    ).toMatchObject({ outcome: 'restored', episode: 1, amount: 50 });
    expect(lineDocs.map((line) => [line.type, line.amount])).toEqual([
      ['debit', 50],
      ['credit', 50],
    ]);
    expect(isConfirmedConversion(conversions[0], CUT_OVER)).toBe(false);
  });

  it.each(['admin', 'break_glass'])(
    'the %s approval is never judged and reads nothing',
    async (adapter) => {
      const { deps } = harness({ row: confirmedRow(TAKEN_BACK) });

      expect(
        await applyPartnerReversal(
          deps,
          notice({ conversion_status: 'approved' }),
          {
            adapter,
            authoritative: false,
            partnerWord: 'approved',
          },
        ),
      ).toEqual({
        refuseNotice: false,
        outcome: 'not_judged',
        reason: 'operator_write',
      });
      expect(deps.conversionModel.findOne).not.toHaveBeenCalled();
    },
  );

  it.each(['admin', 'break_glass'])(
    'a %s rejection of an order with no open take-back is not judged and writes nothing',
    async (adapter) => {
      const { deps, lineDocs } = harness({ row: confirmedRow() });

      expect(
        await applyPartnerReversal(deps, notice(), {
          adapter,
          authoritative: false,
          partnerWord: 'rejected',
        }),
      ).toEqual({
        refuseNotice: false,
        outcome: 'not_judged',
        reason: 'operator_write',
      });
      expect(lineDocs).toEqual([]);
      expect(deps.conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['admin', 'rejected'],
    ['admin', 'pending'],
    ['break_glass', 'cancelled'],
    ['admin', 'quarantined'],
    ['admin', ''],
  ])(
    'a %s write to "%s" of an order with an open take-back is refused',
    async (adapter, status) => {
      const { deps, lineDocs } = harness({ row: confirmedRow(TAKEN_BACK) });

      expect(
        await applyPartnerReversal(
          deps,
          notice({ conversion_status: status }),
          {
            adapter,
            authoritative: false,
            partnerWord: status,
          },
        ),
      ).toEqual({
        refuseNotice: true,
        outcome: 'operator_refused',
        reason: 'open_take_back',
        episode: 2,
      });
      expect(lineDocs).toEqual([]);
      expect(deps.conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it('the refusal holds with the switch off', async () => {
    const { deps } = harness({ row: confirmedRow(TAKEN_BACK), env: {} });

    expect(
      await applyPartnerReversal(deps, notice(), {
        adapter: 'admin',
        authoritative: false,
        partnerWord: 'rejected',
      }),
    ).toMatchObject({ refuseNotice: true, outcome: 'operator_refused' });
  });

  it('a legacy paid approval by an admin is never refused', async () => {
    const { deps } = harness({ row: confirmedRow(TAKEN_BACK) });

    expect(
      await applyPartnerReversal(
        deps,
        notice({ conversion_status: ' PAID ' }),
        {
          adapter: 'admin',
          authoritative: false,
          partnerWord: 'paid',
        },
      ),
    ).toEqual({
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'operator_write',
    });
    expect(deps.conversionModel.findOne).not.toHaveBeenCalled();
  });

  it.each([
    ['a referral bonus', { offer_name: REFERRAL_BONUS_OFFER_NAME }],
    ['a quest prize', { quest_synthetic_reward: true }],
  ])('money GoGoCash minted is never taken back: %s', async (_label, over) => {
    const { deps, lineDocs } = harness({ row: confirmedRow(over) });

    expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'minted_payout',
    });
    expect(lineDocs).toHaveLength(0);
  });

  it.each([
    ['(a) saved terms 20% and cap 50', {}, [], false, 50],
    [
      '(b) no saved terms, offer cap 30',
      NO_SAVED_TERMS,
      [OFFER_CAP_30],
      false,
      30,
    ],
    [
      '(c) no saved terms, offer cap 0 (Off) pays the global 100',
      NO_SAVED_TERMS,
      [OFFER_CAP_OFF],
      false,
      100,
    ],
    [
      '(d) no saved terms, offer cap 30, payout 12.3456 is cut, not rounded',
      { ...NO_SAVED_TERMS, payout: 12.3456 },
      [OFFER_CAP_30],
      false,
      9.87,
    ],
    [
      '(e) saved terms 20% and cap 0 (Off) pays the global 100',
      { payout: 500, terms_max_cap: 0 },
      [],
      false,
      100,
    ],
    [
      '(f) saved terms 20% and cap 50, with a #3106 locked cashback of 42.5',
      { locked_cashback: 42.5 },
      [],
      true,
      42.5,
    ],
  ])(
    'the line is the member cashback the gate counts, cut to 2 decimals: %s',
    async (_label, over, offers, lockOn, expected) => {
      if (lockOn) process.env.CASHBACK_LOCK_ENABLED = '1';
      const { deps, lineDocs } = harness({
        row: confirmedRow(over),
        offers,
      });

      const verdict = await applyPartnerReversal(deps, notice(), REJECT);

      expect(verdict.amount).toBe(expected);
      expect(lineDocs[0].amount).toBe(expected);
    },
  );

  it.each([
    ['no member', { user_id: undefined, aff_sub1: undefined }, {}, 'no_member'],
    ['currency VND', { currency: 'VND' }, {}, 'currency_unsupported'],
    ['unreadable payout', { payout: 'x' }, {}, 'payout_unreadable'],
    [
      'manual catalogue row without a catalogue cap',
      { catalog_offer_source: 'manual' },
      {},
      'price_unresolved',
    ],
    ['no fee singleton', {}, { feeModel: false }, 'fee_unreadable'],
    ['fee singleton null', {}, { fee: null }, 'fee_unreadable'],
    ['no line store', {}, { lineModel: false }, 'line_store_missing'],
    ['zero payout', { payout: 0 }, {}, 'nothing_to_take_back'],
  ])(
    'an order the line cannot price keeps the status move: %s',
    async (_label, over, opts, reason) => {
      const { deps, lineDocs, conversions } = harness({
        row: confirmedRow(over),
        ...opts,
      });

      expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
        refuseNotice: false,
        outcome: 'take_back_skipped',
        reason,
      });
      expect(lineDocs).toHaveLength(0);
      expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    },
  );

  it('the pull confirming the order again restores the same amount once', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await applyPartnerReversal(deps, notice(), REJECT);

    const restored = await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );

    expect(restored).toEqual({
      refuseNotice: false,
      outcome: 'restored',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs[1]).toMatchObject({
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: `${BRAND} notice: confirmed again`,
      idempotency_key: RESTORE_KEY,
      partner_reversal: {
        kind: 'restore',
        episode: 1,
        partner_status: 'approved',
      },
    });
    expect((lineDocs[1].partner_reversal as Doc).reason_type).toBeUndefined();
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    expect(conversions[0].partner_reversal_count).toBe(1);

    const again = await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );
    expect(again).toEqual({
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'no_open_take_back',
    });
    expect(lineDocs).toHaveLength(2);
  });

  it('a paid word from the pull restores too', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });
    await applyPartnerReversal(deps, notice(), REJECT);

    const restored = await applyPartnerReversal(
      deps,
      notice({ conversion_status: 'paid', rejection_reason_type: undefined }),
      { ...PULL_APPROVED, partnerWord: 'paid' },
    );

    expect(restored.outcome).toBe('restored');
    expect(lineDocs[1]).toMatchObject({
      type: 'credit',
      partner_reversal: { kind: 'restore', partner_status: 'paid' },
    });
  });

  it('a postback approval never restores', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await applyPartnerReversal(deps, notice(), REJECT);

    const verdict = await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      { adapter: 'postback', authoritative: false },
    );

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'not_authoritative',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('a second reversal after a restore is its own line', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await applyPartnerReversal(deps, notice(), REJECT);
    await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      outcome: 'take_back_recorded',
      episode: 2,
    });
    expect(lineDocs[2].idempotency_key).toBe(
      'partner-reversal:64b000000000000000003107:2:take_back',
    );
    expect(conversions[0]).toMatchObject({
      partner_reversal_count: 2,
      partner_reversal_open_at: NOW,
    });
  });

  it.each([
    {},
    { PARTNER_REVERSAL_LINE_ENABLED: 'true' },
    { PARTNER_REVERSAL_LINE_ENABLED: ' 1' },
  ])(
    'off (%o): nothing is written, and an approval reads nothing',
    async (env) => {
      const rejection = harness({ row: confirmedRow(), env });
      expect(
        await applyPartnerReversal(rejection.deps, notice(), REJECT),
      ).toEqual({ refuseNotice: false, outcome: 'off' });
      expect(rejection.lineDocs).toHaveLength(0);
      expect(rejection.conversions[0]).not.toHaveProperty(
        'partner_reversal_open_at',
      );

      const approval = harness({ row: confirmedRow(), env });
      expect(
        await applyPartnerReversal(
          approval.deps,
          notice({ conversion_status: 'approved' }),
          PULL_APPROVED,
        ),
      ).toEqual({ refuseNotice: false, outcome: 'off' });
      expect(approval.lineDocs).toHaveLength(0);
      expect(approval.conversions[0]).not.toHaveProperty(
        'partner_reversal_open_at',
      );
      expect(approval.deps.conversionModel.findOne).not.toHaveBeenCalled();
    },
  );

  it('off: a rejection for an order whose take-back is still open is still refused', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      }),
      env: {},
    });

    expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
      refuseNotice: true,
      outcome: 'take_back_repeat',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(0);
  });

  it('a notice that is neither a refusal nor an approval reads nothing', async () => {
    const { deps } = harness({ row: confirmedRow() });

    expect(
      await applyPartnerReversal(
        deps,
        notice({ conversion_status: 'pending' }),
        REJECT,
      ),
    ).toEqual({ refuseNotice: false, outcome: 'not_judged' });
    expect(deps.conversionModel.findOne).not.toHaveBeenCalled();
  });

  it('the type the ingest stamped wins over the status', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    await applyPartnerReversal(
      deps,
      notice({ rejection_reason_type: 'item_no_earn' }),
      REJECT,
    );

    expect(lineDocs[0]?.partner_reversal).toMatchObject({
      reason_type: 'item_no_earn',
    });
    expect(lineDocs[0]?.reason).toBe(
      `${BRAND} notice: This item does not earn cashback`,
    );
  });

  it('the reason type falls back to the partner note when none was stamped', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'cancelled',
        rejection_reason_type: undefined,
        affiliate_remarks: undefined,
      }),
      REJECT,
    );

    expect(lineDocs[0]?.partner_reversal).toMatchObject({
      reason_type: classifyRejectionReason({
        note: undefined,
        status: 'cancelled',
        source: 'involve',
        raw: undefined,
      }).type,
      partner_status: 'rejected',
    });
  });
});

describe('an unlocked Confirmed order is priced the way the withdraw gate prices it (#3106)', () => {
  it('with the lock switch off, a saved lock is not read and the take-back is the live figure', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({
        locked_cashback: 42.5,
        locked_payout: 170,
        locked_at: NOW,
      }),
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      outcome: 'take_back_recorded',
      amount: 50,
    });
    expect(lineDocs[0].amount).toBe(50);
  });

  it('with the lock switch on, an order not yet locked takes back the live figure', async () => {
    process.env.CASHBACK_LOCK_ENABLED = '1';
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      outcome: 'take_back_recorded',
      amount: 50,
    });
    expect(lineDocs[0].amount).toBe(50);
  });

  it('a stored payout of 0 is never locked, so there is nothing to take back and the status move proceeds', async () => {
    process.env.CASHBACK_LOCK_ENABLED = '1';
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({ payout: 0 }),
    });

    expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
      refuseNotice: false,
      outcome: 'take_back_skipped',
      reason: 'nothing_to_take_back',
    });
    expect(lineDocs).toHaveLength(0);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });
});

describe('marker writes are guarded on the state they read (#3107 D3-B)', () => {
  const takeBackLineOf = (episode: number): Doc => ({
    user_id: new Types.ObjectId(USER),
    idempotency_key: `partner-reversal:64b000000000000000003107:${episode}:take_back`,
    type: 'debit',
    amount: 50,
    currency: 'THB',
  });

  it('a take-back that read the order before its restore does not reopen it', async () => {
    const { deps, conversions } = harness({
      row: confirmedRow({ partner_reversal_count: 1 }),
      lines: [takeBackLineOf(1)],
    });
    deps.conversionModel.findOne.mockImplementation(() => ({
      lean: async () => confirmedRow(),
    }));

    await applyPartnerReversal(deps, notice(), REJECT);

    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    expect(conversions[0].partner_reversal_count).toBe(1);
  });

  it('a restore that read episode 1 does not close the episode-2 take-back', async () => {
    const { deps, conversions } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 2,
      }),
      lines: [takeBackLineOf(1), takeBackLineOf(2)],
    });
    deps.conversionModel.findOne.mockImplementation(() => ({
      lean: async () =>
        confirmedRow({
          partner_reversal_open_at: NOW,
          partner_reversal_count: 1,
        }),
    }));

    await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );

    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 2,
    });
  });

  it('a restore with no take-back line on record writes nothing and keeps the marker', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      }),
    });

    expect(
      await applyPartnerReversal(
        deps,
        notice({
          conversion_status: 'approved',
          rejection_reason_type: undefined,
        }),
        PULL_APPROVED,
      ),
    ).toEqual({
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'take_back_line_missing',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(0);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });
});

describe('defensive guards in applyPartnerReversal (#3107 D3-B)', () => {
  it.each([
    ['on', ON, 'not_judged'],
    ['off', {}, 'off'],
  ])(
    'switch %s: a refusal for an order not stored yet proceeds',
    async (_label, env, outcome) => {
      const { deps, lineDocs } = harness({ row: null, env });

      expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
        refuseNotice: false,
        outcome,
        reason: 'not_stored',
      });
      expect(lineDocs).toHaveLength(0);
    },
  );

  it.each([
    ['awaiting an FX rate', { ingest_fx_pending: true }, {}, 'fx_pending'],
    [
      'above the ledger maximum',
      { ...NO_SAVED_TERMS, payout: 2e9 },
      { fee: { system: 20, max_cap: 1e12 } },
      'amount_out_of_range',
    ],
    [
      'a member id that is not an ObjectId',
      { user_id: 'legacy-member-7', aff_sub1: undefined },
      {},
      'no_member',
    ],
  ])(
    'an order the line cannot price keeps the status move: %s',
    async (_label, over, opts, reason) => {
      const { deps, lineDocs, conversions } = harness({
        row: confirmedRow(over),
        ...opts,
      });

      expect(await applyPartnerReversal(deps, notice(), REJECT)).toEqual({
        refuseNotice: false,
        outcome: 'take_back_skipped',
        reason,
      });
      expect(lineDocs).toHaveLength(0);
      expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    },
  );

  it('a restore with no line store keeps the marker', async () => {
    const { deps, conversions } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      }),
      lineModel: false,
    });

    expect(
      await applyPartnerReversal(
        deps,
        notice({
          conversion_status: 'approved',
          rejection_reason_type: undefined,
        }),
        PULL_APPROVED,
      ),
    ).toEqual({
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'line_store_missing',
      episode: 1,
    });
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('with no partner word, the line keeps the notice status word', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    await applyPartnerReversal(
      deps,
      notice({ conversion_status: 'cancelled' }),
      {
        adapter: 'postback',
        authoritative: false,
      },
    );

    expect(lineDocs[0]?.partner_reversal).toMatchObject({
      partner_status: 'cancelled',
    });
  });
});

describe('values the line store would refuse or misread are made safe before the write (#3107 D3-B)', () => {
  it('a row with no currency is taken back in USD, as the withdraw gate counts it', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({ currency: undefined }),
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      outcome: 'take_back_recorded',
      currency: 'USD',
    });
    expect(lineDocs[0].currency).toBe('USD');
  });

  it('a lower-case currency is read as the ledger currency', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({ currency: 'thb' }),
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toMatchObject({
      outcome: 'take_back_recorded',
      currency: 'THB',
    });
    expect(lineDocs[0].currency).toBe('THB');
  });

  it('a partner word longer than the stored maximum is cut to 32 characters', async () => {
    const word = 'reversed by the shop after the member returned it';
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    await applyPartnerReversal(deps, notice(), {
      ...REJECT,
      partnerWord: word,
    });

    expect((lineDocs[0].partner_reversal as Doc).partner_status).toBe(
      word.slice(0, 32),
    );
  });

  it('a shop name longer than the stored maximum is cut to 200 characters', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({ offer_name: 'L'.repeat(250) }),
    });

    await applyPartnerReversal(deps, notice(), REJECT);

    expect((lineDocs[0].partner_reversal as Doc).brand).toBe('L'.repeat(200));
  });

  it('an order with no shop name is named Partner', async () => {
    const { deps, lineDocs } = harness({
      row: confirmedRow({ offer_name: '' }),
    });

    await applyPartnerReversal(deps, notice(), REJECT);

    expect(lineDocs[0]).toMatchObject({
      reason: 'Partner notice: Order was cancelled or returned',
      partner_reversal: { brand: 'Partner' },
    });
  });
});

describe('a take-back or restore a crash split is finished by the next notice (#3107 D3-B, review r2 LOW 1)', () => {
  const ARMED = { ...ON, PAID_ONLY_WITHDRAW_FROM: '2026-11-13T00:00:00+07:00' };
  const CUT_OVER = new Date('2026-11-13T00:00:00+07:00');
  /** Approved after that cut-over and not paid: Confirmed only while the cut-over is unset or a take-back is open. */
  const approvedAfterCutOver = () =>
    confirmedRow({ partner_approved_at: new Date('2026-11-20T00:00:00.000Z') });
  const approval = () =>
    notice({ conversion_status: 'approved', rejection_reason_type: undefined });
  const POSTBACK_APPROVED = {
    adapter: 'postback',
    authoritative: false,
    partnerWord: 'approved',
  };
  const TAKE_BACK_2_KEY =
    'partner-reversal:64b000000000000000003107:2:take_back';

  type Deps = ReturnType<typeof harness>['deps'];

  /** The take-back writes its debit, then the process stops before the marker. */
  async function splitTakeBack(deps: Deps): Promise<void> {
    deps.conversionModel.updateOne.mockRejectedValueOnce(new Error('crash'));
    await expect(applyPartnerReversal(deps, notice(), REJECT)).rejects.toThrow(
      'crash',
    );
  }

  /** A take-back, then the restore writes its credit and stops before clearing the marker. */
  async function splitRestore(deps: Deps): Promise<void> {
    await applyPartnerReversal(deps, notice(), REJECT);
    deps.conversionModel.updateOne.mockRejectedValueOnce(new Error('crash'));
    await expect(
      applyPartnerReversal(deps, approval(), PULL_APPROVED),
    ).rejects.toThrow('crash');
  }

  it('take-back split, then the switch is turned off: the next rejection writes the marker and is refused', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitTakeBack(deps);
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');

    const verdict = await applyPartnerReversal(
      { ...deps, env: {} },
      notice(),
      REJECT,
    );

    expect(verdict).toEqual({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(1);
    expect(deps.walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('take-back split, then the cut-over is armed: the next rejection writes the marker and is refused, and the order stays counted', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: approvedAfterCutOver(),
    });
    await splitTakeBack(deps);

    const verdict = await applyPartnerReversal(
      { ...deps, env: ARMED },
      notice(),
      REJECT,
    );

    expect(verdict).toEqual({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
    expect(isConfirmedConversion(conversions[0], CUT_OVER)).toBe(true);
  });

  it('take-back split: the next pull approval writes the marker and restores the line', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitTakeBack(deps);

    const verdict = await applyPartnerReversal(deps, approval(), PULL_APPROVED);

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restored',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(
      lineDocs.map((line) => [line.type, line.amount, line.idempotency_key]),
    ).toEqual([
      ['debit', 50, TAKE_BACK_KEY],
      ['credit', 50, RESTORE_KEY],
    ]);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    expect(conversions[0].partner_reversal_count).toBe(1);
  });

  it('take-back split: a postback approval writes the marker but restores nothing', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitTakeBack(deps);

    const verdict = await applyPartnerReversal(
      deps,
      approval(),
      POSTBACK_APPROVED,
    );

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'not_authoritative',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('restore split: the next rejection takes the order back again as episode 2', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitRestore(deps);
    expect(lineDocs).toHaveLength(2);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toEqual({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 2,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(3);
    expect(lineDocs[2]).toMatchObject({
      type: 'debit',
      amount: 50,
      idempotency_key: TAKE_BACK_2_KEY,
    });
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 2,
    });
  });

  it('restore split, then the switch is turned off: the next rejection clears the marker and leaves the status move', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitRestore(deps);

    const verdict = await applyPartnerReversal(
      { ...deps, env: {} },
      notice(),
      REJECT,
    );

    expect(verdict).toEqual({ refuseNotice: false, outcome: 'off' });
    expect(lineDocs).toHaveLength(2);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    expect(conversions[0].partner_reversal_count).toBe(1);
  });

  it('restore split, then the cut-over is armed: the next rejection of the unpaid order clears the marker and leaves the status move', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: approvedAfterCutOver(),
    });
    await splitRestore(deps);

    const verdict = await applyPartnerReversal(
      { ...deps, env: ARMED },
      notice(),
      REJECT,
    );

    expect(verdict).toEqual({ refuseNotice: false, outcome: 'not_confirmed' });
    expect(lineDocs).toHaveLength(2);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });

  it('restore split: the next pull approval writes no second credit and clears the marker', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    await splitRestore(deps);

    const verdict = await applyPartnerReversal(deps, approval(), PULL_APPROVED);

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restored',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(2);
    expect(deps.walletAdjustmentModel.create).toHaveBeenCalledTimes(2);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });

  it('take-back split of a USD order, then the switch is turned off: the next rejection writes the marker and is refused', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({ currency: 'USD' }),
    });
    await splitTakeBack(deps);
    expect(lineDocs).toHaveLength(1);
    expect(lineDocs[0]).toMatchObject({ type: 'debit', currency: 'USD' });

    const verdict = await applyPartnerReversal(
      { ...deps, env: {} },
      notice(),
      REJECT,
    );

    expect(verdict).toEqual({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 1,
      amount: 50,
      currency: 'USD',
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('take-back split of a USD order: the next pull approval writes the marker and restores the USD line', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({ currency: 'USD' }),
    });
    await splitTakeBack(deps);

    const verdict = await applyPartnerReversal(deps, approval(), PULL_APPROVED);

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restored',
      episode: 1,
      amount: 50,
      currency: 'USD',
    });
    expect(
      lineDocs.map((line) => [
        line.type,
        line.amount,
        line.currency,
        line.idempotency_key,
      ]),
    ).toEqual([
      ['debit', 50, 'USD', TAKE_BACK_KEY],
      ['credit', 50, 'USD', RESTORE_KEY],
    ]);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });

  it.each([
    ['amount 0', { amount: 0 }],
    ['a negative amount', { amount: -5 }],
    ['a currency the ledger does not hold', { currency: 'EUR' }],
    [
      'an amount stored as text, which the line schema never writes',
      { amount: '50' },
    ],
  ])(
    'a take-back line the ledger cannot read is never restored: %s',
    async (_label, over) => {
      const { deps, lineDocs, conversions } = harness({
        row: confirmedRow({
          partner_reversal_open_at: NOW,
          partner_reversal_count: 1,
        }),
        lines: [
          {
            user_id: new Types.ObjectId(USER),
            idempotency_key: TAKE_BACK_KEY,
            type: 'debit',
            amount: 50,
            currency: 'THB',
            ...over,
          },
        ],
      });

      const verdict = await applyPartnerReversal(
        deps,
        approval(),
        PULL_APPROVED,
      );

      expect(verdict).toEqual({
        refuseNotice: false,
        outcome: 'restore_skipped',
        reason: 'take_back_line_missing',
        episode: 1,
      });
      expect(lineDocs).toHaveLength(1);
      expect(conversions[0]).toMatchObject({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      });
    },
  );
});

describe('a notice is judged only against its own order (#3107 D3-B, review r2 LOW 2)', () => {
  const OTHER_USER = 'bbbbbbbbbbbbbbbbbbbb3107';
  const approval = () =>
    notice({ conversion_status: 'approved', rejection_reason_type: undefined });
  const openTakeBack = (over: Doc = {}) =>
    confirmedRow({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
      ...over,
    });
  const takeBackLine: Doc = {
    user_id: new Types.ObjectId(USER),
    idempotency_key: TAKE_BACK_KEY,
    type: 'debit',
    amount: 50,
    currency: 'THB',
  };
  const OTHER_ORDER = {
    refuseNotice: false,
    outcome: 'not_judged',
    reason: 'other_order',
  };

  it.each(['optimise', 'accesstrade'])(
    'an Involve rejection that finds a stored %s order with the same number is not judged',
    async (source) => {
      const { deps, lineDocs, conversions } = harness({
        row: confirmedRow({ source }),
      });

      const verdict = await applyPartnerReversal(deps, notice(), REJECT);

      expect(verdict).toEqual(OTHER_ORDER);
      expect(lineDocs).toHaveLength(0);
      expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
    },
  );

  it("an Involve pull approval never restores another network's taken-back order", async () => {
    const { deps, lineDocs, conversions } = harness({
      row: openTakeBack({ source: 'accesstrade' }),
      lines: [takeBackLine],
    });

    const verdict = await applyPartnerReversal(deps, approval(), PULL_APPROVED);

    expect(verdict).toEqual(OTHER_ORDER);
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it("switch off: an Involve rejection is not refused by another network's open take-back", async () => {
    const { deps } = harness({
      row: openTakeBack({ source: 'optimise' }),
      env: {},
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toEqual(OTHER_ORDER);
  });

  it('a rejection naming another member is not judged', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    const verdict = await applyPartnerReversal(
      deps,
      notice({ aff_sub1: `user_id:${OTHER_USER}` }),
      REJECT,
    );

    expect(verdict).toEqual(OTHER_ORDER);
    expect(lineDocs).toHaveLength(0);
  });

  it('a pull approval naming another member restores nothing', async () => {
    const { deps, lineDocs, conversions } = harness({
      row: openTakeBack(),
      lines: [takeBackLine],
    });

    const verdict = await applyPartnerReversal(
      deps,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
        aff_sub1: `user_id:${OTHER_USER}`,
      }),
      PULL_APPROVED,
    );

    expect(verdict).toEqual(OTHER_ORDER);
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it('a stored row with no readable member is not the order of a notice that names one', async () => {
    const { deps } = harness({
      row: confirmedRow({ user_id: 'legacy-member-7', aff_sub1: undefined }),
    });

    const verdict = await applyPartnerReversal(
      deps,
      notice({ aff_sub1: `user_id:${USER}` }),
      REJECT,
    );

    expect(verdict).toEqual(OTHER_ORDER);
  });

  it.each([
    ['another network', { source: 'accesstrade' }, {}],
    ['another member', {}, { aff_sub1: `user_id:${OTHER_USER}` }],
  ])(
    'a half-written take-back of %s is not finished by this notice',
    async (_label, rowOver, noticeOver) => {
      const { deps, lineDocs, conversions } = harness({
        row: confirmedRow(rowOver),
        lines: [takeBackLine],
      });

      const verdict = await applyPartnerReversal(
        deps,
        notice(noticeOver),
        REJECT,
      );

      expect(verdict).toEqual(OTHER_ORDER);
      expect(lineDocs).toHaveLength(1);
      expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
      expect(deps.conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it("an Involve rejection never closes another network's half-restored take-back", async () => {
    const { deps, conversions } = harness({
      row: openTakeBack({ source: 'optimise' }),
      lines: [
        takeBackLine,
        { ...takeBackLine, idempotency_key: RESTORE_KEY, type: 'credit' },
      ],
    });

    const verdict = await applyPartnerReversal(deps, notice(), REJECT);

    expect(verdict).toEqual(OTHER_ORDER);
    expect(conversions[0]).toMatchObject({
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    });
  });

  it.each([
    ['a stored row with no source reads as Involve', { source: undefined }, {}],
    ['a notice with no source reads as Involve', {}, { source: undefined }],
    ['a padded, capitalised source', { source: ' Involve ' }, {}],
    [
      'the notice names the same member by tag',
      {},
      { aff_sub1: `user_id:${USER}` },
    ],
    [
      'the notice names the same member by id',
      {},
      { user_id: new Types.ObjectId(USER) },
    ],
  ])('the same order is judged: %s', async (_label, rowOver, noticeOver) => {
    const { deps, lineDocs } = harness({ row: confirmedRow(rowOver) });

    const verdict = await applyPartnerReversal(
      deps,
      notice(noticeOver),
      REJECT,
    );

    expect(verdict).toMatchObject({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      episode: 1,
    });
    expect(lineDocs).toHaveLength(1);
  });
});

/**
 * #5862 X2: a take-back or restore line belongs on the account the order's
 * owner ends on after merges, as conversion ingest forwards the order itself
 * (`forwardMergedOwner`). A line written to a closed (merged) account is
 * money nobody can reach: the late sweep is the backstop, this is the rule.
 */
describe('a line for an order whose owner was merged (#5862 X2)', () => {
  const KEPT = new Types.ObjectId('64b0000000000000000058a2');

  function usersWith(rows: Doc[]) {
    return {
      findById: jest.fn(
        async (id: unknown) =>
          rows.find((row) => String(row._id) === String(id)) ?? null,
      ),
    };
  }
  const merged = () =>
    usersWith([
      { _id: new Types.ObjectId(USER), merged_into_user_id: KEPT },
      { _id: KEPT },
    ]);

  it('a take-back for an order still owned by the merged account goes to the account it was merged into', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });
    const userModel = merged();

    const verdict = await applyPartnerReversal(
      { ...deps, userModel } as never,
      notice(),
      REJECT,
    );

    expect(verdict).toMatchObject({
      refuseNotice: true,
      outcome: 'take_back_recorded',
      amount: 50,
    });
    expect(lineDocs).toHaveLength(1);
    expect(String(lineDocs[0].user_id)).toBe(String(KEPT));
    expect(conversions[0].partner_reversal_count).toBe(1);
    expect(userModel.findById).toHaveBeenCalledWith(
      new Types.ObjectId(USER),
      { _id: 1, merged_into_user_id: 1 },
      { lean: true },
    );
  });

  it('a restore finds the take-back the merge moved to the kept account and gives it back there', async () => {
    const takeBack = {
      user_id: KEPT,
      idempotency_key: TAKE_BACK_KEY,
      type: 'debit',
      amount: 50,
      currency: 'THB',
    };
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      }),
      lines: [takeBack],
    });

    const verdict = await applyPartnerReversal(
      { ...deps, userModel: merged() } as never,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );

    expect(verdict).toEqual({
      refuseNotice: false,
      outcome: 'restored',
      episode: 1,
      amount: 50,
      currency: 'THB',
    });
    expect(lineDocs).toHaveLength(2);
    expect(lineDocs[1]).toMatchObject({
      type: 'credit',
      amount: 50,
      idempotency_key: RESTORE_KEY,
    });
    expect(String(lineDocs[1].user_id)).toBe(String(KEPT));
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });

  it('a take-back a racing write left on the merged account is that line: no second line on the kept account', async () => {
    const leftBehind = {
      user_id: new Types.ObjectId(USER),
      idempotency_key: TAKE_BACK_KEY,
      type: 'debit',
      amount: 50,
      currency: 'THB',
    };
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow(),
      lines: [leftBehind],
    });

    const verdict = await applyPartnerReversal(
      { ...deps, userModel: merged() } as never,
      notice(),
      REJECT,
    );

    expect(verdict).toMatchObject({
      refuseNotice: true,
      outcome: 'take_back_recorded',
    });
    expect(lineDocs).toHaveLength(1);
    expect(conversions[0].partner_reversal_count).toBe(1);
  });

  it('a restore a racing write left on the merged account is that restore: no second credit on the kept account', async () => {
    const takeBack = {
      user_id: KEPT,
      idempotency_key: TAKE_BACK_KEY,
      type: 'debit',
      amount: 50,
      currency: 'THB',
    };
    const leftBehind = {
      user_id: new Types.ObjectId(USER),
      idempotency_key: RESTORE_KEY,
      type: 'credit',
      amount: 50,
      currency: 'THB',
    };
    const { deps, lineDocs, conversions } = harness({
      row: confirmedRow({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      }),
      lines: [takeBack, leftBehind],
    });

    const verdict = await applyPartnerReversal(
      { ...deps, userModel: merged() } as never,
      notice({
        conversion_status: 'approved',
        rejection_reason_type: undefined,
      }),
      PULL_APPROVED,
    );

    expect(verdict).toMatchObject({ outcome: 'restored', amount: 50 });
    expect(lineDocs).toHaveLength(2);
    expect(deps.walletAdjustmentModel!.create).not.toHaveBeenCalled();
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });

  it('control: an owner never merged gets the line as before, looked up by its own id only', async () => {
    const { deps, lineDocs } = harness({ row: confirmedRow() });

    await applyPartnerReversal(
      {
        ...deps,
        userModel: usersWith([{ _id: new Types.ObjectId(USER) }]),
      } as never,
      notice(),
      REJECT,
    );

    expect(lineDocs).toHaveLength(1);
    expect(String(lineDocs[0].user_id)).toBe(USER);
    for (const [filter] of deps.walletAdjustmentModel!.findOne.mock
      .calls as unknown as [Doc][]) {
      expect(filter.user_id).toEqual(new Types.ObjectId(USER));
    }
  });

  it('an owner whose merge link cannot be followed writes nothing (fail closed), so the re-send tries again', async () => {
    const { deps, lineDocs, conversions } = harness({ row: confirmedRow() });

    await expect(
      applyPartnerReversal(
        {
          ...deps,
          userModel: usersWith([
            { _id: new Types.ObjectId(USER), merged_into_user_id: 'not-an-id' },
          ]),
        } as never,
        notice(),
        REJECT,
      ),
    ).rejects.toThrow('Merged account link unresolved (malformed)');
    expect(lineDocs).toHaveLength(0);
    expect(conversions[0]).not.toHaveProperty('partner_reversal_open_at');
  });
});
