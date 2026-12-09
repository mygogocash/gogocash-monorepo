import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import {
  claimedOrderFilter,
  TRACKED_ORDER_PROJECTION,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';

import { orderCompensationFilter } from './compensation-order';
import { MongoCompensationOrderAdapter } from './compensation-order.mongo.adapter';
import { describeCompensationOrderPortContract } from './compensation-order.port.contract';
import {
  FakeCompensationOrderStore,
  IN_THE_RUN,
} from './testing/fake-compensation-order-models';

/**
 * #6405 Part 17c: the compensation order port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its four models, and the
 * real `MongoTransactionAdapter` over their connection, so the adapter's own
 * calls and its use of the transaction token are part of the CI gate;
 * `compensation-order.port.contract.mongo.spec.ts` runs the same contract on
 * a real replica set.
 *
 * The cases after the contract pin each call the adapter sends against the
 * call the helper sends today (`compensation-order.ts` at `4592139325`):
 * model, method, filter and projection, every chain step with its
 * arguments, and the session (`.session(null)` outside a run, the run's
 * session inside one). The filters are built here by the same exported
 * builders the helper uses, so they are the helper's filters.
 */
const store = FakeCompensationOrderStore.working();
const broken = FakeCompensationOrderStore.broken();

const adapterOn = (on: FakeCompensationOrderStore) =>
  new MongoCompensationOrderAdapter(
    on.offerModel as never,
    on.walletAdjustmentModel as never,
    on.conversionModel as never,
    on.missionOrderModel as never,
  );

describeCompensationOrderPortContract('fake models', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  brokenPort: () => adapterOn(broken),
  expectStoreError: (error) => {
    expect(error).toBe(broken.failure);
  },
}));

describe('MongoCompensationOrderAdapter: the calls main sends (#6405 Part 17c)', () => {
  const member = new Types.ObjectId('6417c1000000000000000001');
  const key = 'SYN-17C-0001';
  const transactions = () =>
    new MongoTransactionAdapter(store.connection as never);
  const callsAfter = async (act: () => Promise<unknown>) => {
    store.reset();
    await act();
    return store.calls.map(({ model, method, args, chain }) => ({
      model,
      method,
      args,
      chain,
    }));
  };

  it.each([
    ['involve', { offer_id: 64170, source: 'involve' }],
    ['unset', { offer_id: 64170, source: { $exists: false } }],
  ] as const)(
    "findShopOffer('%s') sends findOne(filter).select('merchant_id offer_name').lean(), awaited, with no session, as resolveCompensationShop does",
    async (source, filter) => {
      await expect(
        callsAfter(() => adapterOn(store).findShopOffer(64170, source)),
      ).resolves.toEqual([
        {
          model: 'Offer',
          method: 'findOne',
          args: [filter],
          chain: [['select', 'merchant_id offer_name'], ['lean'], ['then']],
        },
      ]);
    },
  );

  it('findShopOffer sends the offer ID first and the source second, as the helper builds the filter', async () => {
    const calls = await callsAfter(() =>
      adapterOn(store).findShopOffer(64170, 'unset'),
    );
    expect(Object.keys(calls[0].args[0] as object)).toEqual([
      'offer_id',
      'source',
    ]);
  });

  it.each([
    ['outside a run', null, null],
    ['inside a run', 'run', IN_THE_RUN],
  ] as const)(
    'findEarliestOrderCompensation, %s, sends findOne(orderCompensationFilter).sort({ createdAt: 1 }).session(%s).lean(), as assertCompensationAllowed does',
    async (_label, way, session) => {
      const read = (
        tx: Parameters<
          MongoCompensationOrderAdapter['findEarliestOrderCompensation']
        >[0],
      ) => adapterOn(store).findEarliestOrderCompensation(tx, member, key);
      const calls = await callsAfter(() =>
        way === 'run' ? transactions().run((tx) => read(tx)) : read(null),
      );
      expect(calls).toEqual([
        {
          model: 'WalletAdjustment',
          method: 'findOne',
          args: [orderCompensationFilter(member, key)],
          chain: [
            ['sort', { createdAt: 1 }],
            ['session', session],
            ['lean'],
            ['then'],
          ],
        },
      ]);
    },
  );

  it.each([
    ['outside a run', null, null],
    ['inside a run', 'run', IN_THE_RUN],
  ] as const)(
    'findTrackedOrderRows, %s, sends find({ $and: [member scope, { $or: tracked order } ] }, TRACKED_ORDER_PROJECTION).session(%s).lean(), as assertCompensationAllowed does',
    async (_label, way, session) => {
      const read = (
        tx: Parameters<
          MongoCompensationOrderAdapter['findTrackedOrderRows']
        >[0],
      ) => adapterOn(store).findTrackedOrderRows(tx, member, key);
      const calls = await callsAfter(() =>
        way === 'run' ? transactions().run((tx) => read(tx)) : read(null),
      );
      expect(calls).toEqual([
        {
          model: 'Conversion',
          method: 'find',
          args: [
            {
              $and: [
                buildUserConversionScopeFilter(member),
                { $or: trackedOrderFilter(member, key).$or },
              ],
            },
            TRACKED_ORDER_PROJECTION,
          ],
          chain: [['session', session], ['lean'], ['then']],
        },
      ]);
    },
  );

  it.each([
    ['outside a run', null, null],
    ['inside a run', 'run', IN_THE_RUN],
  ] as const)(
    'findOpenOrderClaim, %s, sends findOne(claimedOrderFilter).session(%s).lean(), as assertCompensationAllowed does',
    async (_label, way, session) => {
      const read = (
        tx: Parameters<MongoCompensationOrderAdapter['findOpenOrderClaim']>[0],
      ) => adapterOn(store).findOpenOrderClaim(tx, member, key);
      const calls = await callsAfter(() =>
        way === 'run' ? transactions().run((tx) => read(tx)) : read(null),
      );
      expect(calls).toEqual([
        {
          model: 'MissionOrder',
          method: 'findOne',
          args: [claimedOrderFilter(member, key)],
          chain: [['session', session], ['lean'], ['then']],
        },
      ]);
    },
  );

  it('each refusal read sends the member id as the ObjectId it was given', async () => {
    const calls = await callsAfter(async () => {
      const port = adapterOn(store);
      await port.findEarliestOrderCompensation(null, member, key);
      await port.findTrackedOrderRows(null, member, key);
      await port.findOpenOrderClaim(null, member, key);
    });
    const [line, rows, claim] = calls.map((call) => call.args[0] as never);
    expect((line as { user_id: unknown }).user_id).toBe(member);
    expect(
      (rows as { $and: [{ $or: [{ user_id: unknown }] }] }).$and[0].$or[0]
        .user_id,
    ).toBeInstanceOf(Types.ObjectId);
    expect((claim as { user_id: unknown }).user_id).toBe(member);
  });
});
