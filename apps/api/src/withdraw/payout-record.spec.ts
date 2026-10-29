import mongoose, { Types } from 'mongoose';

import {
  DecimalSum,
  payoutRecordFromConversion,
  payoutRecordFromWalletAdjustment,
  type PayoutMapping,
  type PayoutRecordDraft,
} from './payout-record';
import { PayoutRecordSchema } from './schemas/payout-record.schema';

const MEMBER = new Types.ObjectId('65f0c0ffee0000000000abcd');
const PAID_ON = new Date('2026-10-01T00:00:00Z');

function conversionRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    provider_account: 'admin-reward',
    reward_idempotency_key: 'k1',
    user_id: MEMBER,
    payout: 150.5,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: PAID_ON,
    ...overrides,
  };
}

function draftOf(mapping: PayoutMapping): PayoutRecordDraft | null {
  return mapping.ok ? mapping.draft : null;
}

function amountOf(mapping: PayoutMapping): string | null {
  return mapping.ok ? mapping.draft.amount.toString() : null;
}

describe('payout records from conversions', () => {
  it('given a Create Reward row > maps to a payout_point_cash record with its exact amount', () => {
    const mapped = payoutRecordFromConversion(conversionRow());

    expect(draftOf(mapped)).toMatchObject({
      record_type: 'payout_point_cash',
      kind: 'create_reward',
      origin_collection: 'conversions',
      origin_key: 'k1',
      status: 'approved',
    });
    expect(amountOf(mapped)).toBe('150.5');
  });

  it('given a quest rank prize, a legacy reward, a bare quest flag, a paid row or no status > maps the kind and status', () => {
    expect(
      draftOf(
        payoutRecordFromConversion(conversionRow({ quest_payout_key: 'q1' })),
      ),
    ).toMatchObject({ kind: 'quest_rank_prize' });

    expect(
      draftOf(
        payoutRecordFromConversion(
          conversionRow({
            quest_synthetic_reward: undefined,
            provider_account: undefined,
            reward_idempotency_key: undefined,
          }),
        ),
      ),
    ).toMatchObject({ kind: 'legacy_reward' });

    expect(
      draftOf(
        payoutRecordFromConversion(
          conversionRow({ offer_name: 'Renamed quest prize' }),
        ),
      ),
    ).toMatchObject({ record_type: 'payout_point_cash' });

    expect(
      draftOf(
        payoutRecordFromConversion(
          conversionRow({ conversion_status: 'paid' }),
        ),
      ),
    ).toMatchObject({ status: 'approved' });

    expect(
      draftOf(
        payoutRecordFromConversion(
          conversionRow({ conversion_status: undefined }),
        ),
      ),
    ).toMatchObject({ status: 'unknown' });
  });

  it('given a referral bonus > maps to a referral_bonus record that keeps its source conversion', () => {
    const mapped = payoutRecordFromConversion(
      conversionRow({
        offer_name: 'referral_bonus_conversion',
        quest_synthetic_reward: undefined,
        provider_account: undefined,
        reward_idempotency_key: undefined,
        conversion_status: 'pending',
        referral_bonus_payout_key: 'rb1',
        referral_bonus_source_conversion_id: 4242,
        payout: 21.333333333333332,
      }),
    );

    expect(draftOf(mapped)).toMatchObject({
      record_type: 'referral_bonus',
      kind: 'referral_bonus',
      status: 'pending',
      source_conversion_id: 4242,
    });
    expect(amountOf(mapped)).toBe('21.333333333333332');
  });

  it('given no user_id but an aff_sub1 that encodes one > takes the member from aff_sub1; given neither > no_member', () => {
    const fromAffSub1 = draftOf(
      payoutRecordFromConversion(
        conversionRow({
          user_id: undefined,
          aff_sub1: 'user_id:65f0c0ffee0000000000abcd',
        }),
      ),
    );

    expect(fromAffSub1?.user_id.toHexString()).toBe('65f0c0ffee0000000000abcd');
    expect(
      payoutRecordFromConversion(
        conversionRow({ user_id: undefined, aff_sub1: undefined }),
      ),
    ).toEqual({ ok: false, reason: 'no_member' });
  });

  it('given a NaN, negative, exponent or string amount > bad_amount; a padded currency is trimmed; an unknown currency > bad_currency; no date > no_date', () => {
    for (const payout of [Number.NaN, -1, 1e-7, '150']) {
      expect(payoutRecordFromConversion(conversionRow({ payout }))).toEqual({
        ok: false,
        reason: 'bad_amount',
      });
    }

    expect(
      draftOf(payoutRecordFromConversion(conversionRow({ currency: ' thb ' }))),
    ).toMatchObject({ currency: 'THB' });

    expect(
      payoutRecordFromConversion(conversionRow({ currency: 'BAHT' })),
    ).toEqual({ ok: false, reason: 'bad_currency' });

    expect(
      payoutRecordFromConversion(
        conversionRow({ datetime_conversion: undefined, createdAt: undefined }),
      ),
    ).toEqual({ ok: false, reason: 'no_date' });
  });

  it('given a partner order > is not a payout, while the same row under a payout name is one', () => {
    expect(payoutRecordFromConversion(conversionRow())).toMatchObject({
      ok: true,
    });

    expect(
      payoutRecordFromConversion(
        conversionRow({
          offer_name: 'Shopee TH',
          quest_synthetic_reward: undefined,
          provider_account: undefined,
          reward_idempotency_key: undefined,
        }),
      ),
    ).toEqual({ ok: false, reason: 'not_a_payout' });
  });

  it('given a payout-named row that ingest holds as quarantined > is held, not recorded, whatever its other fields', () => {
    expect(
      payoutRecordFromConversion(
        conversionRow({
          conversion_status: 'quarantined',
          flagged: true,
          flag_reason: 'forged_quest_reward_name',
        }),
      ),
    ).toEqual({ ok: false, reason: 'quarantined' });
  });
});

describe('payout records from wallet adjustments', () => {
  it('given a wallet prize credit > is a payout_point_cash record; a debit > not_a_credit; a credit with no reward kind > no_reward_kind', () => {
    const credit = {
      _id: new Types.ObjectId(),
      type: 'credit',
      reward_kind: 'prize',
      user_id: MEMBER,
      amount: 99.99,
      currency: 'USD',
      createdAt: PAID_ON,
    };
    const mapped = payoutRecordFromWalletAdjustment(credit);

    expect(draftOf(mapped)).toMatchObject({
      record_type: 'payout_point_cash',
      kind: 'wallet_prize',
      status: 'approved',
      origin_collection: 'walletadjustments',
    });
    expect(amountOf(mapped)).toBe('99.99');
    expect(
      payoutRecordFromWalletAdjustment({ ...credit, type: 'debit' }),
    ).toEqual({ ok: false, reason: 'not_a_credit' });
    expect(
      payoutRecordFromWalletAdjustment({ ...credit, reward_kind: undefined }),
    ).toEqual({ ok: false, reason: 'no_reward_kind' });
  });
});

describe('exact decimal sums', () => {
  it('given plain decimal strings > adds them without binary rounding; an exponent string > throws', () => {
    expect(new DecimalSum().toString()).toBe('0');

    const cents = new DecimalSum();
    cents.add('0.1');
    cents.add('0.2');
    expect(cents.toString()).toBe('0.3');

    const long = new DecimalSum();
    long.add('21.333333333333332');
    long.add('0.000000000000001');
    expect(long.toString()).toBe('21.333333333333333');

    const whole = new DecimalSum();
    whole.add('100');
    whole.add('49.5');
    expect(whole.toString()).toBe('149.5');

    expect(() => new DecimalSum().add('1E-7')).toThrow();
  });
});

describe('the payout_records schema', () => {
  it('given the schema > keeps ObjectId and Decimal128 paths, a unique origin index, and validates a mapped draft', () => {
    expect(PayoutRecordSchema.path('user_id').instance).toBe('ObjectId');
    expect(PayoutRecordSchema.path('origin_id').instance).toBe('ObjectId');
    expect(PayoutRecordSchema.path('amount').instance).toBe('Decimal128');
    expect(PayoutRecordSchema.indexes()).toEqual(
      expect.arrayContaining([
        [
          { origin_collection: 1, origin_id: 1 },
          expect.objectContaining({
            name: 'uniq_payout_record_origin',
            unique: true,
          }),
        ],
      ]),
    );

    const now = new Date('2026-10-29T00:00:00Z');
    const draft = draftOf(payoutRecordFromConversion(conversionRow()));
    const Model =
      mongoose.models.PayoutRecordSpec ??
      mongoose.model(
        'PayoutRecordSpec',
        PayoutRecordSchema,
        'payout_record_spec',
      );
    expect(
      new Model({
        ...draft,
        first_synced_at: now,
        last_synced_at: now,
      }).validateSync(),
    ).toBeUndefined();
  });
});
