import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';

import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import { describeMissingOrdersPortContract } from './missing-orders.port.contract';
import {
  BROKEN_MISSING_ORDERS_STORE_MESSAGE,
  brokenMissingOrdersModel,
  fakeMissingOrdersStores,
} from './testing/fake-missing-orders-store';

/**
 * #6402 Parts 33 and 34: the missing-orders port's contract on the real
 * MongoDB adapter over in-memory stand-ins for its eight models and its
 * connection (`testing/fake-missing-orders-store.ts`), so the contract runs in
 * CI, where the real-MongoDB spec skips.
 */
describeMissingOrdersPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeMissingOrdersStores();
  return {
    port: () =>
      new MongoMissingOrdersAdapter(
        stores.claimModel as never,
        stores.offerModel as never,
        stores.userModel as never,
        stores.conversionModel as never,
        stores.feeRateModel as never,
        stores.deeplinkModel as never,
        stores.activationModel as never,
        stores.trackingTapModel as never,
      ),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    storedClaims: async () => stores.storedClaims(),
    idOf: (hex) => new Types.ObjectId(hex),
    hexOf: (id) => (id as Types.ObjectId).toHexString(),
    brokenPort: () =>
      new MongoMissingOrdersAdapter(
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_MISSING_ORDERS_STORE_MESSAGE,
  };
});

/**
 * What the store-neutral contract cannot see: the exact calls the two tap
 * reads and the compare-and-set send (a time box, a hint, an update shape),
 * and the rejection of a hint that names an index the store does not have.
 */
describe('on the stand-ins only (#6402 Part 34)', () => {
  const MEMBER = '6402340000000000000000a1';
  const CLAIM = '6402340000000000000000c1';
  const WINDOW = {
    from: new Date('2026-09-01T00:00:00.000Z'),
    to: new Date('2026-10-01T00:00:00.000Z'),
  };
  const adapterOn = (stores: ReturnType<typeof fakeMissingOrdersStores>) =>
    new MongoMissingOrdersAdapter(
      stores.claimModel as never,
      stores.offerModel as never,
      stores.userModel as never,
      stores.conversionModel as never,
      stores.feeRateModel as never,
      stores.deeplinkModel as never,
      stores.activationModel as never,
      stores.trackingTapModel as never,
    );

  it("reads a member's failed taps hinted to the member index, time-boxed to 2000 ms", async () => {
    const stores = fakeMissingOrdersStores();
    await adapterOn(stores).findMemberFailedTaps(MEMBER, WINDOW, 200);
    expect(stores.calls).toHaveLength(1);
    expect(stores.calls[0]).toMatchObject({
      model: 'TrackingTap',
      method: 'find',
    });
    expect(stores.calls[0].chain).toEqual([
      ['select', 'partner offer_id failure_code occurred_at'],
      ['sort', { occurred_at: -1 }],
      ['limit', 200],
      ['maxTimeMS', 2000],
      ['hint', TRACKING_TAP_MEMBER_OFFER_TIME_INDEX],
      ['lean'],
      ['exec'],
    ]);
  });

  it("reads the tap log's oldest row hinted to the result and time index, time-boxed to 2000 ms", async () => {
    const stores = fakeMissingOrdersStores();
    await adapterOn(stores).findOldestTap();
    expect(stores.calls).toHaveLength(1);
    expect(stores.calls[0]).toMatchObject({
      model: 'TrackingTap',
      method: 'findOne',
      args: [{ result: { $in: ['success', 'failure'] } }],
    });
    expect(stores.calls[0].chain).toEqual([
      ['sort', { occurred_at: 1 }],
      ['select', 'occurred_at'],
      ['maxTimeMS', 2000],
      ['hint', TRACKING_TAP_RESULT_TIME_INDEX],
      ['lean'],
      ['exec'],
    ]);
  });

  it('rejects the failed-tap read when the member index is gone, and still reads the tap log start', async () => {
    const stores = fakeMissingOrdersStores();
    stores.dropTapIndex(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
    const port = adapterOn(stores);
    await expect(
      port.findMemberFailedTaps(MEMBER, WINDOW, 200),
    ).rejects.toThrow(/hint provided does not correspond to an existing index/);
    await expect(port.findOldestTap()).resolves.toBeNull();
  });

  it('rejects the tap log start read when the result and time index is gone, and still reads the failed taps', async () => {
    const stores = fakeMissingOrdersStores();
    stores.dropTapIndex(TRACKING_TAP_RESULT_TIME_INDEX);
    const port = adapterOn(stores);
    await expect(port.findOldestTap()).rejects.toThrow(
      /hint provided does not correspond to an existing index/,
    );
    await expect(
      port.findMemberFailedTaps(MEMBER, WINDOW, 200),
    ).resolves.toEqual([]);
  });

  it('sends the compare-and-set as one updateOne on the claim model, the fields as one $set', async () => {
    const stores = fakeMissingOrdersStores();
    await adapterOn(stores).applyPartnerRecord(CLAIM, 'under_review', {
      partner_record_status: 'pending',
    });
    expect(stores.calls).toHaveLength(1);
    expect(stores.calls[0]).toMatchObject({
      model: 'MissionOrder',
      method: 'updateOne',
    });
    expect(stores.calls[0].args[0]).toEqual({
      _id: new Types.ObjectId(CLAIM),
      status: 'under_review',
    });
    expect(stores.calls[0].args[1]).toEqual({
      $set: { partner_record_status: 'pending' },
    });
    expect(stores.calls[0].chain).toEqual([['exec']]);
  });
});
