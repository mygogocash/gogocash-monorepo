import mongoose from 'mongoose';
import { Conversion, ConversionSchema } from './conversion.schema';

/**
 * Schema-level defaults are the safety net that makes the multi-network rollout
 * byte-identical for live (Involve-only) data: a conversion created without an
 * explicit `source` must read back as 'involve', so the source-scoped balance
 * joins keep matching legacy rows exactly as before.
 */
describe('Conversion schema source default', () => {
  const ConversionModel = (mongoose.models[Conversion.name] ??
    mongoose.model(Conversion.name, ConversionSchema)) as mongoose.Model<any>;

  function makeDoc(over: Record<string, unknown> = {}) {
    return new ConversionModel({
      conversion_id: 1,
      offer_id: 2,
      offer_name: 'x',
      merchant_id: 3,
      conversion_status: 'pending',
      datetime_conversion: new Date(),
      sale_amount: 0,
      payout: 0,
      ...over,
    });
  }

  it('Conversion > given no source > then defaults to involve', () => {
    expect(makeDoc().source).toBe('involve');
  });

  it('Conversion > given an explicit optimise source > then it is preserved', () => {
    expect(makeDoc({ source: 'optimise' }).source).toBe('optimise');
  });

  it('Conversion > given no network_account > then it is undefined (no default)', () => {
    expect(makeDoc().network_account).toBeUndefined();
  });

  /*
   * The strict-schema trap, and the reason this test exists at all. Mongoose
   * silently DROPS a field the schema does not declare, so a payout writer can
   * set a mark, every unit test with a fake model can pass, and the mark never
   * reaches the database. For this field that failure is invisible and
   * expensive: the mark is what says an inviter is still owed their bonus, so
   * losing it silently restores exactly the bug it was added to fix.
   */
  it('Conversion > keeps the referral bonus dispatch mark the payout writer sets', () => {
    expect(
      makeDoc({ referral_bonus_dispatch_status: 'pending' })
        .referral_bonus_dispatch_status,
    ).toBe('pending');
  });

  it('Conversion > keeps the whole referral bonus dispatch record, not just the mark', () => {
    const settledAt = new Date('2026-09-19T00:00:00.000Z');
    const doc = makeDoc({
      referral_bonus_dispatch_status: 'settled',
      referral_bonus_dispatch_outcome: 'friend_limit_reached',
      referral_bonus_dispatch_settled_at: settledAt,
    });
    expect(doc.referral_bonus_dispatch_outcome).toBe('friend_limit_reached');
    expect(doc.referral_bonus_dispatch_settled_at).toEqual(settledAt);
  });

  it('Conversion > keeps the retry bookkeeping for a bonus that failed', () => {
    const retryAt = new Date('2026-09-19T00:15:00.000Z');
    const doc = makeDoc({
      referral_bonus_dispatch_status: 'failed',
      referral_bonus_dispatch_attempts: 3,
      referral_bonus_dispatch_last_error: 'MongoServerError',
      referral_bonus_dispatch_next_attempt_at: retryAt,
    });
    expect(doc.referral_bonus_dispatch_attempts).toBe(3);
    expect(doc.referral_bonus_dispatch_last_error).toBe('MongoServerError');
    expect(doc.referral_bonus_dispatch_next_attempt_at).toEqual(retryAt);
  });

  it('Conversion > keeps the referral rate pinned to the purchase', () => {
    expect(
      makeDoc({ referral_bonus_dispatch_percent: 15 })
        .referral_bonus_dispatch_percent,
    ).toBe(15);
  });

  it('Conversion > preserves verified manual catalogue attribution fields', () => {
    const activationId = new mongoose.Types.ObjectId();
    const doc = makeDoc({
      attribution_source: 'shop_detail_manual',
      activation_event_id: activationId,
      catalog_offer_id: 116955730846111,
      catalog_offer_source: 'manual',
      catalog_max_cap: 250,
      catalog_currency: 'thb',
      catalog_policy_version: 1785412800000,
    });

    expect(doc.toObject()).toMatchObject({
      attribution_source: 'shop_detail_manual',
      activation_event_id: activationId,
      catalog_offer_id: 116955730846111,
      catalog_offer_source: 'manual',
      catalog_max_cap: 250,
      catalog_currency: 'THB',
      catalog_policy_version: 1785412800000,
    });
  });

  it('Conversion > given an out-of-enum source > then validation reports it', async () => {
    await expect(makeDoc({ source: 'bogus' }).validate()).rejects.toMatchObject(
      {
        errors: { source: expect.anything() },
      },
    );
  });

  it('uniquely constrains nonempty admin reward Idempotency-Key values', () => {
    const indexes = ConversionSchema.indexes();

    expect(indexes).toContainEqual([
      { reward_idempotency_key: 1 },
      {
        name: 'uniq_conversion_reward_idempotency_key',
        unique: true,
        partialFilterExpression: {
          reward_idempotency_key: { $type: 'string', $gt: '' },
        },
      },
    ]);
  });

  // #1890 — denormalised launch market so the admin conversion ledger can be
  // scoped without a $lookup into users on every aggregation page.
  describe('market denormalisation', () => {
    it('Conversion > given an explicit market > then it is persisted', () => {
      expect(makeDoc({ market: 'VN' }).market).toBe('VN');
    });

    it('Conversion > given a padded lowercase market > then it canonicalises on write', () => {
      expect(makeDoc({ market: ' la ' }).market).toBe('LA');
    });

    // No schema default: a legacy conversion must stay unmarked rather than be
    // retro-labelled TH by any incidental save. The read filter folds missing
    // into TH instead (`marketListFilterMatch`).
    it('Conversion > given no market > then it stays undefined', () => {
      expect(makeDoc().market).toBeUndefined();
    });

    it('Conversion > declares the market index the admin ledger filter needs', () => {
      const indexes = ConversionSchema.indexes();
      const market = indexes.find(
        ([key]) => (key as Record<string, unknown>).market === 1,
      );

      expect(market).toBeDefined();
    });
  });

  it('Conversion > keeps the release receipt a reviewed release writes (#3108)', () => {
    const at = new Date('2026-10-22T03:00:00.000Z');
    const receipt = {
      at,
      by: 'ops@gogocash.co',
      reason: 'unmatched_attribution',
    };

    expect(makeDoc({ hold_release: receipt }).hold_release).toEqual(receipt);
  });

  it('Conversion > keeps the partner approval time the ingest stamps (#3107 D3)', () => {
    const approvedAt = new Date('2026-11-20T03:00:00.000Z');

    expect(
      makeDoc({ partner_approved_at: approvedAt }).partner_approved_at,
    ).toEqual(approvedAt);
  });

  it('Conversion > keeps which rate priced an ingest FX row (#3097)', () => {
    const doc = makeDoc({
      ingest_fx_source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      ingest_fx_bot_day: '2026-10-02',
      ingest_fx_last_good: true,
    });
    expect({
      source: doc.ingest_fx_source,
      botDay: doc.ingest_fx_bot_day,
      lastGood: doc.ingest_fx_last_good,
    }).toEqual({
      source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      botDay: '2026-10-02',
      lastGood: true,
    });
  });

  it('preserves the write-once manual conversion effect hash', () => {
    const effectHash = 'a'.repeat(64);
    expect(
      makeDoc({ admin_manual_effect_hash: effectHash }).toObject(),
    ).toMatchObject({ admin_manual_effect_hash: effectHash });
  });

  it('Conversion > keeps the Shopee shop fields the ingest stamps (#2835)', () => {
    expect(
      makeDoc({
        provider_shop_id: '123456789',
        provider_shop_type: 'PREFERRED_CB',
        provider_same_shop: false,
      }).toObject(),
    ).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: false,
    });
  });

  it('Conversion > stores the Shopee shop id as text, never a number (#2835)', () => {
    expect(makeDoc({ provider_shop_id: 123456789 }).provider_shop_id).toBe(
      '123456789',
    );
  });

  it('Conversion > keeps the flagged-programme hold time the ingest sets (#3118 item 5)', () => {
    const heldAt = new Date('2026-10-30T04:00:00.000Z');
    expect(
      makeDoc({ programme_cashback_held_at: heldAt })
        .programme_cashback_held_at,
    ).toEqual(heldAt);
  });

  it('Conversion > keeps the cap-currency hold time the ingest sets (#5438 slice 2)', () => {
    const heldAt = new Date('2026-11-06T04:00:00.000Z');
    expect(
      makeDoc({ cap_currency_held_at: heldAt }).cap_currency_held_at,
    ).toEqual(heldAt);
  });
});
