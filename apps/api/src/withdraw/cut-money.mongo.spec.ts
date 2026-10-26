import mongoose, { Connection } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { purchaseTermsPayoutExpression } from './conversion-payout-stages';
import {
  cutMoney2,
  cutMoney2Expression,
  cutMoneyToMinor,
  cutMoneyToMinorExpression,
} from './cut-money';
import {
  purchaseTermsNet,
  storedPurchaseTerms,
} from './withdraw-conversion-cap';

/*
 * #3106 — the wallet display cuts inside an aggregation, the withdrawal gate
 * and the referral bonus cut in JS. They must agree on every amount, or a
 * member reads one balance and can withdraw another. Runs the real
 * expressions on MongoDB against the JS rule.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI to
 * a loopback mongodb:// URI to run it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('cutMoney2Expression / terms payout (local Mongo)', () => {
  const databaseName = `gogocash_cut_money_${process.pid}_${Date.now()}`;
  let connection: Connection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  const amounts = [
    97.87000000000012,
    24.958,
    0.1 + 0.2,
    6.37,
    9.1 * 0.7,
    1.15,
    0.29,
    0.03,
    0.001,
    35.6545,
    12345.678,
    0,
    -24.958,
    -6.37,
  ];

  it('given awkward binary amounts > then MongoDB cuts exactly like cutMoney2', async () => {
    const collection = connection.collection('cut_rows');
    await collection.insertMany(amounts.map((amount, i) => ({ i, amount })));
    const rows = await collection
      .aggregate<{ i: number; cut: number }>([
        { $project: { _id: 0, i: 1, cut: cutMoney2Expression('$amount') } },
        { $sort: { i: 1 } },
      ])
      .toArray();
    expect(rows.map((row) => row.cut)).toEqual(
      amounts.map((amount) => cutMoney2(amount)),
    );
  });

  it('given awkward binary amounts > then a $sum of cut satang is the sum of the JS cut lines', async () => {
    const collection = connection.collection('cut_minor_rows');
    await collection.insertMany(amounts.map((amount, i) => ({ i, amount })));
    const [row] = await collection
      .aggregate<{ minor: number }>([
        {
          $group: {
            _id: null,
            minor: { $sum: cutMoneyToMinorExpression('$amount') },
          },
        },
      ])
      .toArray();
    expect(row.minor).toBe(
      amounts.reduce((sum, amount) => sum + cutMoneyToMinor(amount), 0),
    );
  });

  it('given saved terms > then the display amount equals purchaseTermsNet', async () => {
    const feeMaxCap = 1000;
    const terms = [
      { payout: 50.935, terms_fee_percent: 30 },
      { payout: 50.935, terms_fee_percent: 30, terms_max_cap: 20.555 },
      { payout: 100, terms_fee_percent: 30, terms_max_cap: 0 },
      { payout: 9.1, terms_fee_percent: 30 },
      { payout: 24.958, terms_fee_percent: 0 },
      { payout: 1000, terms_fee_percent: 25, terms_max_cap: 50 },
    ];
    const collection = connection.collection('terms_rows');
    await collection.insertMany(terms.map((row, i) => ({ i, ...row })));
    const rows = await collection
      .aggregate<{ i: number; net: number }>([
        {
          $project: {
            _id: 0,
            i: 1,
            net: purchaseTermsPayoutExpression(feeMaxCap),
          },
        },
        { $sort: { i: 1 } },
      ])
      .toArray();
    expect(rows.map((row) => row.net)).toEqual(
      terms.map((row) =>
        purchaseTermsNet(row.payout, storedPurchaseTerms(row, feeMaxCap)!),
      ),
    );
  });
});
