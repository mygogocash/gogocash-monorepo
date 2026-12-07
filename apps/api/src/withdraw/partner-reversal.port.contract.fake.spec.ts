import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MERGE_LINK_PROJECTION } from 'src/user/merged-account';

import { MongoPartnerReversalAdapter } from './partner-reversal.mongo.adapter';
import {
  describePartnerReversalPortContract,
  type PartnerReversalOptionalStore,
} from './partner-reversal.port.contract';
import {
  FakePartnerReversalStore,
  IN_THE_RUN,
  brokenModel,
} from './testing/fake-partner-reversal-models';
import { UPSIZE_MAX_CAP_FIELDS } from './upsize-max-cap';

/**
 * #6405 Part 34b, PR B: the partner reversal port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its five models
 * (`testing/fake-partner-reversal-models.ts`), and the real
 * `MongoTransactionAdapter` over their connection, so the adapter's own calls
 * and its use of the token are part of the CI gate.
 * `partner-reversal.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set and stays the authority.
 *
 * The cases after the contract pin each call the adapter sends against the
 * call `withdraw/partner-reversal-line.ts` sends at `474bd33233`: model,
 * method, arguments (key order included), the chain after it, the session
 * where main passes one and no options at all where main passes none.
 */
const NOW = new Date('2026-12-06T05:00:00.000Z');
const store = new FakePartnerReversalStore(() => NOW);

type Models = {
  conversion: unknown;
  offer: unknown;
  walletAdjustment?: unknown;
  feeRate?: unknown;
  user?: unknown;
};

const adapterOver = (models: Models) =>
  new MongoPartnerReversalAdapter(
    models.conversion as never,
    models.offer as never,
    models.walletAdjustment as never,
    models.feeRate as never,
    models.user as never,
  );

const workingModels = (): Models => ({
  conversion: store.conversionModel,
  offer: store.offerModel,
  walletAdjustment: store.walletAdjustmentModel,
  feeRate: store.feeRateModel,
  user: store.userModel,
});

const MODEL_OF: Record<PartnerReversalOptionalStore, keyof Models> = {
  walletAdjustments: 'walletAdjustment',
  feeRates: 'feeRate',
  users: 'user',
};

const without = (
  models: Models,
  missing?: PartnerReversalOptionalStore,
): Models => (missing ? { ...models, [MODEL_OF[missing]]: undefined } : models);

describePartnerReversalPortContract('fake models', () => ({
  port: () => adapterOver(workingModels()),
  portWithout: (missing) => adapterOver(without(workingModels(), missing)),
  brokenPort: (missing) =>
    adapterOver(
      without(
        {
          conversion: brokenModel(),
          offer: brokenModel(),
          walletAdjustment: brokenModel(),
          feeRate: brokenModel(),
          user: brokenModel(),
        },
        missing,
      ),
    ),
  racedPort: (rival) =>
    adapterOver({
      ...workingModels(),
      walletAdjustment: store.racedLineModel(rival),
    }),
  failingCreatePort: (failure) =>
    adapterOver({
      ...workingModels(),
      walletAdjustment: {
        ...store.walletAdjustmentModel,
        create: async () => {
          throw failure;
        },
      },
    }),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  storeInRun: async (tx, kind, ...rows) =>
    store.insertInRun(mongoSessionOf(tx), kind, rows),
  stored: async (kind) => store.rows(kind),
}));

describe('MongoPartnerReversalAdapter: the calls main sends (#6405 Part 34b)', () => {
  const MEMBER = new Types.ObjectId('6405b3400000000000000a01');
  const KEPT = new Types.ObjectId('6405b3400000000000000a02');
  const ORDER = new Types.ObjectId('6405b3400000000000000c01');
  const KEY = `partner-reversal:${ORDER.toHexString()}:1:take_back`;
  const OPEN_AT = new Date('2026-12-06T03:04:05.000Z');
  const LINE = {
    user_id: MEMBER,
    type: 'debit',
    amount: 5,
    currency: 'THB',
    reason: 'Brand notice: Repeat order',
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: KEY,
    idempotency_effect_hash: 'b'.repeat(64),
  };

  const port = (models: Models = workingModels()) => adapterOver(models);
  const transactions = () =>
    new MongoTransactionAdapter(store.connection as never);

  /** The calls `act` sends, with no token and inside a run. */
  const callsOf = async (
    act: (tx: TransactionToken | null) => Promise<unknown>,
  ) => {
    const sent = async (inRun: boolean) => {
      store.reset();
      store.insert('conversions', [{ _id: ORDER, conversion_id: 9001 }]);
      if (inRun) await transactions().run((tx) => act(tx));
      else await act(null);
      return store.calls.map(({ model, method, args, chain }) => ({
        model,
        method,
        args,
        chain: [...chain],
      }));
    };
    return { none: await sent(false), run: await sent(true) };
  };

  const session = { session: IN_THE_RUN };

  it('findOrderRow sends findOne(storedRowFilter) then lean, or findOne(filter, null, { session }), as judgeOperatorWrite and applyPartnerReversal do', async () => {
    const calls = await callsOf((tx) =>
      port().findOrderRow(tx, { conversion_id: 9001, source: 'involve' }),
    );
    const filter = { conversion_id: 9001 };
    expect(calls.none).toEqual([
      {
        model: 'Conversion',
        method: 'findOne',
        args: [filter],
        chain: ['lean', 'then'],
      },
    ]);
    expect(calls.run).toEqual([
      {
        model: 'Conversion',
        method: 'findOne',
        args: [filter, null, session],
        chain: ['lean', 'then'],
      },
    ]);
  });

  it('openMarker sends updateOne(guard, $set) with no options, or with { session }, as openMarker does', async () => {
    const first = await callsOf((tx) =>
      port().openMarker(tx, ORDER, 1, OPEN_AT),
    );
    const guard1 = {
      _id: ORDER,
      partner_reversal_open_at: { $exists: false },
      partner_reversal_count: { $exists: false },
    };
    const update = {
      $set: { partner_reversal_open_at: OPEN_AT, partner_reversal_count: 1 },
    };
    expect(first.none).toEqual([
      {
        model: 'Conversion',
        method: 'updateOne',
        args: [guard1, update],
        chain: ['then'],
      },
    ]);
    expect(first.run).toEqual([
      {
        model: 'Conversion',
        method: 'updateOne',
        args: [guard1, update, session],
        chain: ['then'],
      },
    ]);
    expect(Object.keys(first.none[0].args[0] as object)).toEqual([
      '_id',
      'partner_reversal_open_at',
      'partner_reversal_count',
    ]);
    const third = await callsOf((tx) =>
      port().openMarker(tx, ORDER, 3, OPEN_AT),
    );
    expect(third.none[0].args).toEqual([
      { ...guard1, partner_reversal_count: 2 },
      {
        $set: { partner_reversal_open_at: OPEN_AT, partner_reversal_count: 3 },
      },
    ]);
  });

  it('closeMarker sends updateOne(guard, $unset) with no options, or with { session }, as closeMarker does', async () => {
    const calls = await callsOf((tx) => port().closeMarker(tx, ORDER, 2));
    const guard = {
      _id: ORDER,
      partner_reversal_open_at: { $exists: true },
      partner_reversal_count: 2,
    };
    const update = { $unset: { partner_reversal_open_at: '' } };
    expect(calls.none).toEqual([
      {
        model: 'Conversion',
        method: 'updateOne',
        args: [guard, update],
        chain: ['then'],
      },
    ]);
    expect(calls.run).toEqual([
      {
        model: 'Conversion',
        method: 'updateOne',
        args: [guard, update, session],
        chain: ['then'],
      },
    ]);
    expect(Object.keys(calls.none[0].args[0] as object)).toEqual([
      '_id',
      'partner_reversal_open_at',
      'partner_reversal_count',
    ]);
  });

  it('readFeeSingleton sends findOne() then lean, or findOne({}, null, { session }), as takeBackAmountOf does, and nothing without the fee store', async () => {
    const calls = await callsOf((tx) => port().readFeeSingleton(tx));
    expect(calls.none).toEqual([
      {
        model: 'FeeRate',
        method: 'findOne',
        args: [],
        chain: ['lean', 'then'],
      },
    ]);
    expect(calls.run).toEqual([
      {
        model: 'FeeRate',
        method: 'findOne',
        args: [{}, null, session],
        chain: ['lean', 'then'],
      },
    ]);
    const missing = await callsOf((tx) =>
      port(without(workingModels(), 'feeRates')).readFeeSingleton(tx),
    );
    expect(missing).toEqual({ none: [], run: [] });
  });

  it('readOfferMaxCaps sends loadOfferMaxCapIndex find(filter, projection) with no options, or with { session }, as offerReaderOf does', async () => {
    const calls = await callsOf((tx) =>
      port().readOfferMaxCaps(tx, [
        { offer_id: 501 },
        { offer_id: 502, catalog_offer_source: 'manual' },
      ]),
    );
    const filter = { offer_id: { $in: [501] } };
    const projection = {
      offer_id: 1,
      source: 1,
      max_cap: 1,
      ...Object.fromEntries(UPSIZE_MAX_CAP_FIELDS.map((field) => [field, 1])),
    };
    expect(calls.none).toEqual([
      {
        model: 'Offer',
        method: 'find',
        args: [filter, projection],
        chain: ['lean', 'then'],
      },
    ]);
    expect(calls.run).toEqual([
      {
        model: 'Offer',
        method: 'find',
        args: [filter, projection, session],
        chain: ['lean', 'then'],
      },
    ]);
  });

  it('mergeLinkLoader reads through rawMergeLinkLoader: findById(id, projection, { lean }) or with the session, as lineOwnerOf does', async () => {
    const calls = await callsOf(async (tx) =>
      port().mergeLinkLoader(tx)!(MEMBER),
    );
    expect(calls.none).toEqual([
      {
        model: 'User',
        method: 'findById',
        args: [MEMBER, MERGE_LINK_PROJECTION, { lean: true }],
        chain: ['then'],
      },
    ]);
    expect(calls.run).toEqual([
      {
        model: 'User',
        method: 'findById',
        args: [MEMBER, MERGE_LINK_PROJECTION, { lean: true, ...session }],
        chain: ['then'],
      },
    ]);
  });

  it('findLine sends findOne({ user_id, idempotency_key }) for one owner and { user_id: { $in } } for two, as findOwnedLine does', async () => {
    const one = await callsOf((tx) => port().findLine(tx, [MEMBER], KEY));
    expect(one.none).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'findOne',
        args: [{ user_id: MEMBER, idempotency_key: KEY }],
        chain: ['lean', 'then'],
      },
    ]);
    expect(one.run).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'findOne',
        args: [{ user_id: MEMBER, idempotency_key: KEY }, null, session],
        chain: ['lean', 'then'],
      },
    ]);
    const two = await callsOf((tx) => port().findLine(tx, [KEPT, MEMBER], KEY));
    expect(two.none[0].args).toEqual([
      { user_id: { $in: [KEPT, MEMBER] }, idempotency_key: KEY },
    ]);
    expect(Object.keys(two.none[0].args[0] as object)).toEqual([
      'user_id',
      'idempotency_key',
    ]);
    expect(two.run[0].args).toEqual([
      { user_id: { $in: [KEPT, MEMBER] }, idempotency_key: KEY },
      null,
      session,
    ]);
  });

  it('createLineOnce reads the key then sends create(doc), or create([doc], { session }), as writeLineOnce does', async () => {
    const calls = await callsOf((tx) =>
      port().createLineOnce(tx, MEMBER, KEY, LINE),
    );
    const read = { user_id: MEMBER, idempotency_key: KEY };
    expect(calls.none).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'findOne',
        args: [read],
        chain: ['lean', 'then'],
      },
      expect.objectContaining({
        model: 'WalletAdjustment',
        method: 'create',
        args: [LINE],
      }),
    ]);
    expect(calls.run).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'findOne',
        args: [read, null, session],
        chain: ['lean', 'then'],
      },
      expect.objectContaining({
        model: 'WalletAdjustment',
        method: 'create',
        args: [[LINE], session],
      }),
    ]);
  });

  it('createLineOnce outside a run, when a rival stores the key between the read and the create, sends findOne then create(doc), then nothing, and answers existed, as writeLineOnce does', async () => {
    store.reset();
    const rival = {
      _id: new Types.ObjectId('6405b3400000000000000e09'),
      ...LINE,
      amount: 7,
    };
    const raced = adapterOver({
      ...workingModels(),
      walletAdjustment: store.racedLineModel(rival),
    });
    await expect(raced.createLineOnce(null, MEMBER, KEY, LINE)).resolves.toBe(
      'existed',
    );
    // The rival goes in through the store itself, so it is not a call.
    expect(
      store.calls.map(({ model, method, args, chain }) => ({
        model,
        method,
        args,
        chain: [...chain],
      })),
    ).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'findOne',
        args: [{ user_id: MEMBER, idempotency_key: KEY }],
        chain: ['lean', 'then'],
      },
      expect.objectContaining({
        model: 'WalletAdjustment',
        method: 'create',
        args: [LINE],
      }),
    ]);
    expect(store.rows('walletAdjustments')).toEqual([rival]);
  });

  it('sends nothing for a line read or write without the line store', async () => {
    const models = without(workingModels(), 'walletAdjustments');
    const calls = await callsOf(async (tx) => {
      await port(models)
        .findLine(tx, [MEMBER], KEY)
        .catch(() => undefined);
      await port(models)
        .createLineOnce(tx, MEMBER, KEY, LINE)
        .catch(() => undefined);
    });
    expect(calls).toEqual({ none: [], run: [] });
  });
});

describe('FakePartnerReversalStore: a run commits only what it wrote (#6405 Part 34b)', () => {
  const ORDER = new Types.ObjectId('6405b3400000000000000c01');
  const SEEDED = new Types.ObjectId('6405b3400000000000000c02');
  const OUTSIDE_ORDER = new Types.ObjectId('6405b3400000000000000c03');
  const OUTSIDE_USER = new Types.ObjectId('6405b3400000000000000a09');
  const MEMBER = new Types.ObjectId('6405b3400000000000000a01');
  const KEY = `partner-reversal:${ORDER.toHexString()}:1:take_back`;
  const OPEN_AT = new Date('2026-12-06T03:04:05.000Z');
  const line = (extra: Record<string, unknown> = {}) => ({
    user_id: MEMBER,
    type: 'debit',
    amount: 5,
    currency: 'THB',
    reason: 'Brand notice: Repeat order',
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: KEY,
    idempotency_effect_hash: 'd'.repeat(64),
    ...extra,
  });
  const port = () => adapterOver(workingModels());
  const transactions = () =>
    new MongoTransactionAdapter(store.connection as never);

  beforeEach(() => store.reset());

  it('keeps the rows stored outside the run while it was open, in the collections it wrote and in those it did not, and applies its own writes', async () => {
    store.insert('conversions', [{ _id: SEEDED, conversion_id: 9002 }]);
    await transactions().run(async (tx) => {
      store.insertInRun(mongoSessionOf(tx), 'conversions', [
        { _id: ORDER, conversion_id: 9001 },
      ]);
      await expect(port().openMarker(tx, SEEDED, 1, OPEN_AT)).resolves.toBe(
        'changed',
      );
      // Committed by someone else before this run commits.
      store.insert('users', [{ _id: OUTSIDE_USER, name: 'outside' }]);
      store.insert('conversions', [
        { _id: OUTSIDE_ORDER, conversion_id: 9003 },
      ]);
    });
    expect(store.rows('users')).toEqual([
      { _id: OUTSIDE_USER, name: 'outside' },
    ]);
    const conversions = store.rows('conversions');
    expect(conversions.map((row) => row._id)).toEqual([
      SEEDED,
      OUTSIDE_ORDER,
      ORDER,
    ]);
    expect(conversions[0]).toEqual({
      _id: SEEDED,
      conversion_id: 9002,
      partner_reversal_open_at: OPEN_AT,
      partner_reversal_count: 1,
      updatedAt: NOW,
    });
    expect(conversions[1]).toEqual({
      _id: OUTSIDE_ORDER,
      conversion_id: 9003,
    });
    expect(conversions[2]).toEqual({ _id: ORDER, conversion_id: 9001 });
  });

  it('applies none of its writes when the commit meets a row stored outside the run under the same unique key', async () => {
    const rival = {
      _id: new Types.ObjectId('6405b3400000000000000e09'),
      ...line({ amount: 7 }),
    };
    const failure = await transactions()
      .run(async (tx) => {
        store.insertInRun(mongoSessionOf(tx), 'conversions', [
          { _id: ORDER, conversion_id: 9001 },
        ]);
        await expect(
          port().createLineOnce(tx, MEMBER, KEY, line()),
        ).resolves.toBe('created');
        // The rival commits after the run's read, so only the commit meets it.
        store.insert('walletAdjustments', [rival]);
        return 'finished';
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(DuplicateKeyError);
    expect(store.rows('walletAdjustments')).toEqual([rival]);
    expect(store.rows('conversions')).toEqual([]);
  });
});
