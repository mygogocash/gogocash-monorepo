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

  it('preserves the write-once manual conversion effect hash', () => {
    const effectHash = 'a'.repeat(64);
    expect(
      makeDoc({ admin_manual_effect_hash: effectHash }).toObject(),
    ).toMatchObject({ admin_manual_effect_hash: effectHash });
  });
});
