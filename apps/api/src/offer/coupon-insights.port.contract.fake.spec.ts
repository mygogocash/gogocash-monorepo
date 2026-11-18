import { Types } from 'mongoose';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import {
  describeCouponInsightsLegacyCountContract,
  describeCouponInsightsPortContract,
  type CouponInsightsContractHarness,
} from './coupon-insights.port.contract';
import { plainRows } from './offer-plain-rows';
import {
  BROKEN_INSIGHTS_STORE_MESSAGE,
  brokenCouponInsightsStores,
  expectedQuantityPipeline,
  fakeCouponInsightsStores,
} from './testing/fake-coupon-insights-store';

/**
 * #6463 Part 14: the coupon insights port's shared contract, run on the real
 * `MongoCouponInsightsAdapter` over in-memory stand-ins for its three models. The
 * real MongoDB specs skip in CI, so this is the run CI sees: the adapter's
 * filters, its sort, its page, its upsert and its update pipeline are all under
 * the same contract the replica set runs.
 *
 * The stand-in is checked against MongoDB by the contract itself: the one suite
 * passes on both, and a behaviour the fake got wrong would fail on one of them.
 */
type Row = Record<string, unknown>;

const HEX_ID = /^[a-f0-9]{24}$/i;
const ID_FIELDS = ['_id', 'offer_id', 'coupon_id', 'brand_id'] as const;

/** A row as a store keeps it: hex ids become ids. */
function stored(row: Row): Row {
  const out: Row = { ...row };
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

const stores = fakeCouponInsightsStores();

const adapterOver = (models: {
  couponModel: unknown;
  activityModel: unknown;
  offerModel: unknown;
}) =>
  new MongoCouponInsightsAdapter(
    models.couponModel as never,
    models.activityModel as never,
    models.offerModel as never,
  );

const harness = (): CouponInsightsContractHarness => ({
  port: () => adapterOver(stores),
  reset: async () => stores.clear(),
  insertCoupons: async (rows) => stores.insertCoupons(rows.map(stored)),
  insertOffers: async (rows) => stores.insertOffers(rows.map(stored)),
  insertActivities: async (rows) => stores.insertActivities(rows.map(stored)),
  storedActivities: async () => plainRows(stores.activities()),
  storedCoupon: async (id) =>
    plainRows(stores.coupons()).find((row) => row._id === id) ?? null,
  idAt: (n) => n.toString(16).padStart(24, '0'),
  brokenPort: () => adapterOver(brokenCouponInsightsStores()),
  isStoreDownError: (error) =>
    error instanceof Error && error.message === BROKEN_INSIGHTS_STORE_MESSAGE,
});

describeCouponInsightsPortContract(
  'MongoCouponInsightsAdapter over the fake store',
  harness,
);
describeCouponInsightsLegacyCountContract(
  'MongoCouponInsightsAdapter over the fake store',
  harness,
);

describe('the fake coupon insights store, on what it refuses', () => {
  const COUPON = new Types.ObjectId('64e000000000000000000001');
  beforeEach(() => {
    stores.clear();
    stores.insertCoupons([{ _id: COUPON, quantity_used: 1 }]);
  });

  const coupons = () =>
    stores.couponModel as {
      updateOne(filter: Row, update: unknown, options?: Row): Promise<unknown>;
    };

  it('refuses an update pipeline sent without updatePipeline: true, as Mongoose 9 does', async () => {
    await expect(
      coupons().updateOne({ _id: COUPON }, expectedQuantityPipeline(3)),
    ).rejects.toThrow('updatePipeline');
  });

  it('refuses a pipeline other than the quantity_used floor', async () => {
    const changed = expectedQuantityPipeline(3);
    (
      changed[0].$set.quantity_used.$max[0] as { $convert: { to: string } }
    ).$convert.to = 'int';

    await expect(
      coupons().updateOne({ _id: COUPON }, changed, { updatePipeline: true }),
    ).rejects.toThrow('runs only the quantity_used floor');
  });

  it('refuses a pipeline that gains a stage', async () => {
    await expect(
      coupons().updateOne(
        { _id: COUPON },
        [...expectedQuantityPipeline(3), { $set: { extra: 1 } }],
        { updatePipeline: true },
      ),
    ).rejects.toThrow('runs only the quantity_used floor');
  });

  it('answers a hydrated document, not a plain row, for a read that never called lean', async () => {
    const found = await (
      stores.couponModel as { findById(id: unknown): Promise<unknown> }
    ).findById(COUPON);

    expect(Object.getPrototypeOf(found)).not.toBe(Object.prototype);
  });

  it('refuses a second stored fact under a stored dedupe key, with the server error code', () => {
    stores.insertActivities([{ _id: new Types.ObjectId(), dedupe_key: 'k' }]);

    expect(() =>
      stores.insertActivities([{ _id: new Types.ObjectId(), dedupe_key: 'k' }]),
    ).toThrow(expect.objectContaining({ code: 11000 }));
  });
});
