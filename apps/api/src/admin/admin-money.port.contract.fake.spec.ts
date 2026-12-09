import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminMoneyAdapter } from './admin-money.mongo.adapter';
import { describeAdminMoneyPortContract } from './admin-money.port.contract';
import {
  FakeAdminMoneyStore,
  IN_THE_RUN,
  feeRateAsRead,
} from './testing/fake-admin-money-models';

/**
 * #6405 Part 32: the admin money port's contract in CI (the fee singleton
 * slice). The REAL MongoDB adapter runs over in-memory stand-ins for its two
 * models, and the real `MongoTransactionAdapter` over their connection, so
 * the adapter's own calls and its use of the transaction token are part of
 * the CI gate; `admin-money.port.contract.mongo.spec.ts` runs the same
 * contract on a real replica set.
 *
 * The cases after the contract pin each call the adapter sends against the
 * call `AdminService` sends today (`admin.service.ts` at `fc068fcfbd`):
 * model, method, arguments, chain order, and the run's session where main
 * passed it.
 */
const store = FakeAdminMoneyStore.working();
const broken = FakeAdminMoneyStore.broken();

const adapterOn = (on: FakeAdminMoneyStore, withTerms = true) =>
  new MongoAdminMoneyAdapter(
    on.feeRateModel as never,
    withTerms ? (on.termsModel as never) : undefined,
  );

describeAdminMoneyPortContract('fake models', () => ({
  port: () => adapterOn(store),
  portWithoutTerms: () => adapterOn(store, false),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  uniqueSystemKey: async () => store.uniqueSystemKey(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) => store.rows(kind),
  asRead: (row) => feeRateAsRead(row),
  brokenPort: () => adapterOn(broken),
}));

describe('MongoAdminMoneyAdapter: the calls main sends (#6405 Part 32)', () => {
  const id = '6405f3000000000000000001';
  const transactions = () =>
    new MongoTransactionAdapter(store.connection as never);
  const callsAfter = async (act: () => Promise<unknown>) => {
    store.reset();
    store.insert('feeRates', [
      { _id: new Types.ObjectId(id), system: 20, referral_bonus_percent: 10 },
    ]);
    await act();
    return store.calls.map(({ model, method, args, chain }) => ({
      model,
      method,
      args,
      chain,
    }));
  };

  it('listFeeRates sends find() then exec, as getFeeRate does', async () => {
    await expect(
      callsAfter(() => adapterOn(store).listFeeRates()),
    ).resolves.toEqual([
      { model: 'FeeRate', method: 'find', args: [], chain: ['exec'] },
    ]);
  });

  it('firstFeeRate sends findOne() then exec, hydrated, as the conversion list and its export do', async () => {
    await expect(
      callsAfter(() => adapterOn(store).firstFeeRate()),
    ).resolves.toEqual([
      { model: 'FeeRate', method: 'findOne', args: [], chain: ['exec'] },
    ]);
  });

  it("referralBonusPercentRow sends findOne().select('referral_bonus_percent').lean(), awaited without exec, as getReferralBonusPercent does", async () => {
    await expect(
      callsAfter(() => adapterOn(store).referralBonusPercentRow()),
    ).resolves.toEqual([
      {
        model: 'FeeRate',
        method: 'findOne',
        args: [],
        chain: ['select', 'lean', 'then'],
      },
    ]);
  });

  it("feeRateInRun sends findOne({ _id: ObjectId }).session(the run's).lean().exec(), as updateFeeRate does", async () => {
    const calls = await callsAfter(() =>
      transactions().run((tx) => adapterOn(store).feeRateInRun(id, tx)),
    );
    expect(calls).toEqual([
      {
        model: 'FeeRate',
        method: 'findOne',
        args: [{ _id: new Types.ObjectId(id) }],
        chain: ['session', 'lean', 'exec'],
      },
    ]);
    expect((calls[0].args[0] as { _id: unknown })._id).toBeInstanceOf(
      Types.ObjectId,
    );
  });

  it("setFeeRate sends findOneAndUpdate({ _id: ObjectId }, { $set }, { upsert, returnDocument: 'after', session }).exec(), as updateFeeRate does", async () => {
    const calls = await callsAfter(() =>
      transactions().run((tx) =>
        adapterOn(store).setFeeRate(id, { system: 25, store: 4 }, tx),
      ),
    );
    expect(calls).toEqual([
      {
        model: 'FeeRate',
        method: 'findOneAndUpdate',
        args: [
          { _id: new Types.ObjectId(id) },
          { $set: { system: 25, store: 4 } },
          { upsert: true, returnDocument: 'after', session: IN_THE_RUN },
        ],
        chain: ['exec'],
      },
    ]);
    expect(Object.keys(calls[0].args[2] as object)).toEqual([
      'upsert',
      'returnDocument',
      'session',
    ]);
  });

  it("createFeeRate builds new FeeRate(fields) and sends save({ session }) with the run's session, as updateFeeRate does", async () => {
    const calls = await callsAfter(() =>
      transactions().run((tx) =>
        adapterOn(store).createFeeRate({ system: 18 }, tx),
      ),
    );
    expect(calls).toEqual([
      { model: 'FeeRate', method: 'new', args: [{ system: 18 }], chain: [] },
      {
        model: 'FeeRate',
        method: 'save',
        args: [{ session: IN_THE_RUN }],
        chain: [],
      },
    ]);
  });

  it("addFeeTermsVersion sends create([record], { session }) with the run's session, as updateFeeRate does", async () => {
    const record = { scope: 'fee_structure', fee_rate_id: id };
    const calls = await callsAfter(() =>
      transactions().run((tx) =>
        adapterOn(store).addFeeTermsVersion(
          {
            ...record,
            effective_from: new Date('2026-11-15T05:11:00.000Z'),
            before: { fee_percent: 20 },
            after: { fee_percent: 25 },
          },
          tx,
        ),
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: 'BrandTermsVersion',
      method: 'create',
      chain: [],
    });
    expect(calls[0].args).toHaveLength(2);
    expect(calls[0].args[0]).toEqual([expect.objectContaining(record)]);
    expect(calls[0].args[1]).toEqual({ session: IN_THE_RUN });
  });
});
