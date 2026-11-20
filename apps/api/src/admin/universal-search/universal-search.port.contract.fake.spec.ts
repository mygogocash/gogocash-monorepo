import { Types } from 'mongoose';

import { TRACKED_ORDER_PROJECTION } from 'src/offer/missing-order-tracked-order';
import { TRACKING_TAP_MEMBER_OFFER_TIME_INDEX } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from 'src/withdraw/schemas/conversion.schema';

import { MongoUniversalSearchAdapter } from './universal-search.mongo.adapter';
import type { UniversalSearchPort } from './universal-search.port';
import {
  describeUniversalSearchPortContract,
  type StoreKind,
} from './universal-search.port.contract';
import {
  fakeSearchModels,
  type FakeSearchCall,
  type FakeSearchModels,
} from './testing/fake-universal-search-store';

/**
 * #6402 Part 8: the universal search port's shared contract, run in CI on the
 * REAL MongoDB adapter over the in-memory collections (filters evaluated,
 * values compared as MongoDB compares them, a method the reads do not use
 * refused). The same contract runs on a real replica set in
 * `universal-search.port.contract.mongo.spec.ts`.
 */
const adapterOn = (models: FakeSearchModels) =>
  new MongoUniversalSearchAdapter(
    models.conversions as never,
    models.claims as never,
    models.taps as never,
    models.payouts as never,
    models.compensations as never,
  );

describeUniversalSearchPortContract('in-memory collections', () => {
  let models = fakeSearchModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeSearchModels();
    },
    store: async (kind: StoreKind, ...rows) => {
      models[kind].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeSearchModels();
      for (const kind of [
        'conversions',
        'claims',
        'taps',
        'payouts',
        'compensations',
      ] as const) {
        broken[kind].failWith = new Error('store down');
      }
      return adapterOn(broken);
    },
  };
});

/**
 * The query each read sends, as main's service sent it: the filter, the
 * projection, the sort, the limit, the 3-second time limit, the two hints and
 * the lean flag. The recordings pin the driver command on a real replica set;
 * a lean flag changes no command, so only this call log shows it.
 */
describe('MongoUniversalSearchAdapter query shapes (#6402 Part 8)', () => {
  const member = '640208010000000000000001';
  const memberId = new Types.ObjectId(member);
  const thing = '640208030000000000000001';
  const thingId = new Types.ObjectId(thing);
  const CONVERSION_PROJECTION = `${TRACKED_ORDER_PROJECTION} source provider_account user_id market tap_id`;
  const CLAIM_PROJECTION = {
    _id: 1,
    order_id: 1,
    orderId: 1,
    status: 1,
    user_id: 1,
    purchase_date: 1,
    createdAt: 1,
    'offer_snapshot.name': 1,
    partner_record_status: 1,
    partner_record_conversion_ids: 1,
  };
  const TAP_PROJECTION = {
    _id: 1,
    user_id: 1,
    offer_id: 1,
    partner: 1,
    flow: 1,
    result: 1,
    occurred_at: 1,
  };
  const PAYOUT_PROJECTION = {
    _id: 1,
    user_id: 1,
    status: 1,
    rejection_code: 1,
    amount_net: 1,
    currency: 1,
    market: 1,
    createdAt: 1,
  };
  const COMPENSATION_PROJECTION = {
    _id: 1,
    user_id: 1,
    amount: 1,
    currency: 1,
    createdAt: 1,
    'compensation_order.partner': 1,
    'compensation_order.shop_offer_id': 1,
    'compensation_order.shop_name': 1,
    'compensation_order.order_number': 1,
  };
  const pattern = (text: string) => ({
    $regex: `(^|\\|)\\s*${text}\\s*(\\||$)`,
    $options: 'i',
  });
  const conversions = (
    filter: Record<string, unknown>,
    limit: number,
    hint?: string,
  ): FakeSearchCall => ({
    model: 'Conversion',
    filter,
    select: CONVERSION_PROJECTION,
    sort: { datetime_conversion: -1 },
    limit,
    maxTimeMS: 3000,
    ...(hint ? { hint } : {}),
    lean: true,
  });

  const SHAPES: Array<
    [string, (port: UniversalSearchPort) => Promise<unknown>, FakeSearchCall]
  > = [
    [
      'findConversionsById',
      (p) => p.findConversionsById('640208001', ['VN', 'TH'], 5),
      conversions(
        {
          conversion_id: { $in: ['640208001', 640208001] },
          market: { $in: ['VN', 'TH', null] },
        },
        5,
      ),
    ],
    [
      'findConversionsByIds',
      (p) => p.findConversionsByIds([640208001, 640208002], 'all', 20),
      conversions({ conversion_id: { $in: [640208001, 640208002] } }, 20),
    ],
    [
      'findConversionsOfMembers',
      (p) => p.findConversionsOfMembers(['not-an-id', member], ['VN'], 20),
      conversions(
        { user_id: { $in: [memberId] }, market: { $in: ['VN'] } },
        20,
      ),
    ],
    [
      'findConversionsByOrderKey',
      (p) => p.findConversionsByOrderKey('ORD-1', 'all', 20),
      conversions(
        { order_number_keys: 'ORD-1' },
        20,
        CONVERSION_ORDER_NUMBER_KEYS_INDEX,
      ),
    ],
    [
      'findMemberConversionsForOrder',
      (p) => p.findMemberConversionsForOrder(member, 'ORD-1', 'all', 10),
      conversions(
        {
          user_id: memberId,
          $or: ['adv_sub1', 'adv_sub2', 'adv_sub3', 'adv_sub4', 'adv_sub5'].map(
            (field) => ({ [field]: pattern('ORD-1') }),
          ),
        },
        10,
      ),
    ],
    [
      'findClaims',
      (p) => p.findClaims({ claimId: thing, orderNumber: 'ORD.1' }, 5),
      {
        model: 'MissionOrder',
        filter: {
          $or: [
            { _id: thingId },
            { order_id: { $regex: '^\\s*ORD\\.1\\s*$', $options: 'i' } },
            { orderId: { $regex: '^\\s*ORD\\.1\\s*$', $options: 'i' } },
          ],
        },
        select: CLAIM_PROJECTION,
        sort: { createdAt: -1 },
        limit: 5,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
    [
      'findClaimsOfMembers',
      (p) => p.findClaimsOfMembers([member], 20),
      {
        model: 'MissionOrder',
        filter: { user_id: { $in: [memberId] } },
        select: CLAIM_PROJECTION,
        sort: { createdAt: -1 },
        limit: 20,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
    [
      'findTapById',
      (p) => p.findTapById(thing, 5),
      {
        model: 'TrackingTap',
        filter: { _id: thingId },
        select: TAP_PROJECTION,
        sort: { occurred_at: -1 },
        limit: 5,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
    [
      'findTapsOfMembers',
      (p) => p.findTapsOfMembers([member], 20),
      {
        model: 'TrackingTap',
        filter: { user_id: { $in: [memberId] } },
        select: TAP_PROJECTION,
        sort: { occurred_at: -1 },
        limit: 20,
        maxTimeMS: 3000,
        hint: TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
        lean: true,
      },
    ],
    [
      'findPayoutById',
      (p) => p.findPayoutById(thing, ['TH'], 5),
      {
        model: 'Withdraw',
        filter: { _id: thingId, market: { $in: ['TH', null] } },
        select: PAYOUT_PROJECTION,
        sort: { createdAt: -1 },
        limit: 5,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
    [
      'findPayoutsOfMembers',
      (p) => p.findPayoutsOfMembers([member], 'all', 20),
      {
        model: 'Withdraw',
        filter: { user_id: { $in: [memberId] } },
        select: PAYOUT_PROJECTION,
        sort: { createdAt: -1 },
        limit: 20,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
    [
      'findCompensationsOfMembers',
      (p) => p.findCompensationsOfMembers([member], 20),
      {
        model: 'WalletAdjustment',
        filter: {
          user_id: { $in: [memberId] },
          type: 'credit',
          reward_kind: 'compensation',
        },
        select: COMPENSATION_PROJECTION,
        sort: { createdAt: -1 },
        limit: 20,
        maxTimeMS: 3000,
        lean: true,
      },
    ],
  ];

  for (const [method, read, shape] of SHAPES) {
    it(`${method} sends one lean read with main's filter, projection, sort, limit and time limit`, async () => {
      const models = fakeSearchModels();
      await read(adapterOn(models));
      expect(models.calls).toStrictEqual([shape]);
    });
  }

  it('reads a claim by its id alone, or by its number alone, with only that branch', async () => {
    const models = fakeSearchModels();
    const port = adapterOn(models);
    await port.findClaims({ claimId: thing }, 5);
    await port.findClaims({ orderNumber: 'ORD-1' }, 5);
    expect(models.calls.map((call) => call.filter)).toStrictEqual([
      { $or: [{ _id: thingId }] },
      {
        $or: [
          { order_id: { $regex: '^\\s*ORD-1\\s*$', $options: 'i' } },
          { orderId: { $regex: '^\\s*ORD-1\\s*$', $options: 'i' } },
        ],
      },
    ]);
  });

  for (const [method, read, shape] of SHAPES) {
    it(`${method} rejects, never throws at once, when its model throws as the query is built`, async () => {
      const models = fakeSearchModels();
      const kind = (
        {
          Conversion: 'conversions',
          MissionOrder: 'claims',
          TrackingTap: 'taps',
          Withdraw: 'payouts',
          WalletAdjustment: 'compensations',
        } as const
      )[shape.model as 'Conversion'];
      models[kind].throwAtBuild = new Error(`built badly: ${shape.model}`);
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = read(adapterOn(models));
      }).not.toThrow();
      await expect(pending).rejects.toThrow(`built badly: ${shape.model}`);
    });
  }
});
