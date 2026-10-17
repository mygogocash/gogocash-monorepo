import mongoose, { Connection } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import {
  conversionCapTimeExpression,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
} from './withdraw-conversion-cap';

/*
 * SEC-9 — the customer display (listCheckWithdrawNew) decides the Max cap
 * exemption inside an aggregation, while the withdrawal gate decides it in
 * `effectiveMaxCap`. The two must agree on every row, or a member reads one
 * balance and can withdraw another. Mongo expressions cannot be unit-tested
 * without Mongo, so this runs the real expression against the same rows the
 * JS rule is checked against.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI to
 * a loopback mongodb:// URI to run it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('conversionCapTimeExpression (local Mongo)', () => {
  const databaseName = `gogocash_cap_time_${process.pid}_${Date.now()}`;
  const cutoff = DEFAULT_MAX_CAP_ENFORCE_FROM;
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

  const rows: Array<{
    name: string;
    datetime_conversion?: unknown;
    createdAt?: unknown;
  }> = [
    { name: 'dated after', datetime_conversion: new Date('2026-09-01') },
    { name: 'dated before', datetime_conversion: new Date('2026-06-01') },
    {
      name: 'dated before, stored after',
      datetime_conversion: new Date('2026-06-01'),
      createdAt: new Date('2026-10-01'),
    },
    { name: 'undated, stored after', createdAt: new Date('2026-10-01') },
    { name: 'undated, stored before', createdAt: new Date('2026-06-01') },
    {
      name: 'null date, stored after',
      datetime_conversion: null,
      createdAt: new Date('2026-10-01'),
    },
    {
      name: 'string date, stored after',
      datetime_conversion: '2020-01-01',
      createdAt: new Date('2026-10-01'),
    },
    {
      name: 'garbage date, stored after',
      datetime_conversion: 'not-a-date',
      createdAt: new Date('2026-10-01'),
    },
    { name: 'nothing at all' },
  ];

  it('given every shape of purchase time > then the display and the gate agree on who is capped', async () => {
    const collection = connection.collection('cap_time_rows');
    await collection.insertMany(rows.map((row) => ({ ...row })));

    const evaluated = await collection
      .aggregate<{ name: string; capped: boolean }>([
        {
          $project: {
            _id: 0,
            name: 1,
            capped: {
              $not: [{ $lt: [conversionCapTimeExpression(), cutoff] }],
            },
          },
        },
      ])
      .toArray();

    const fromMongo = Object.fromEntries(
      evaluated.map((row) => [row.name, row.capped]),
    );
    const fromGate = Object.fromEntries(
      rows.map((row) => [
        row.name,
        Number.isFinite(
          effectiveMaxCap({
            datetimeConversion: row.datetime_conversion as never,
            firstStoredAt: row.createdAt as never,
            cutoff,
            offerMaxCap: 50,
            feeMaxCap: 1000,
          }),
        ),
      ]),
    );

    expect(fromMongo).toEqual(fromGate);
    // And the rule itself, so agreeing on the wrong answer cannot pass.
    expect(fromMongo).toEqual({
      'dated after': true,
      'dated before': false,
      'dated before, stored after': false,
      'undated, stored after': true,
      'undated, stored before': false,
      'null date, stored after': true,
      // A readable legacy string is read as a date on both sides.
      'string date, stored after': false,
      'garbage date, stored after': true,
      'nothing at all': true,
    });
  });
});
