import { ConflictException } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { TransactionPort } from 'src/data-access/transaction.port';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoDailyCheckinMemberAdapter } from './daily-checkin-member.mongo.adapter';
import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { DailyCheckinService } from './daily-checkin.service';
import {
  addDays,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  snapshotEnv,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';

/**
 * The daily check-in claim writes its check-in rows and its Point row in one
 * transaction, opened with `TransactionPort.run` (#6558 Draft 2). These
 * cases prove, on a REAL replica set and with no spy on any model, that a
 * failure inside the transaction leaves nothing behind in either collection.
 *
 * The claim writes in this order: the fence on the member's last check-in
 * row, then the Point row, then the new check-in row. So "the Point insert
 * fails after a check-in write" is the fence, and "a check-in row is written
 * and then something fails" needs a failure at the end of the transaction.
 * Both are here. Each fails if that check-in write leaves the transaction's
 * session (checked by hand with a mutant, see the Draft's handoff).
 *
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica set,
 * as the other *.mongo.spec.ts suites; runs in its own database.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const BASE_DAY = '2026-09-01';

suite('Daily Rewards claim rollback through the transaction port', () => {
  jest.setTimeout(120_000);

  const database = `daily_checkin_rollback_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connectReplicaSet(mongoUri, database);
    h = await makeHarness(connection, 'dc_rollback');
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
  });

  async function fenceOf(userHex: string, dayKey: string) {
    const row = await h.checkinModel
      .findOne({ user_id: new Types.ObjectId(userHex), day_key: dayKey })
      .lean();
    return row?.next_day_key;
  }

  it('a Point row already holding the key with another effect fails the claim and leaves no check-in write', async () => {
    const userHex = await h.member();
    const today = addDays(BASE_DAY, 200);
    await h.seedRun(userHex, addDays(today, -1), 6);
    // Written by another path, not by the claim: the same key, 7 points
    // instead of the 50 that Day 7 pays.
    await h.pointModel.collection.insertOne({
      user_id: new Types.ObjectId(userHex),
      conversion_id: 0,
      point: 7,
      type: 'add',
      action: 'daily_checkin',
      idempotency_key: `daily_checkin:${userHex}:${today}`,
    });

    await expect(
      h.service.claim(userHex, bangkokNoon(today)),
    ).rejects.toBeInstanceOf(ConflictException);

    // The fence was written first, in the same transaction, and rolled back.
    expect(await fenceOf(userHex, addDays(today, -1))).toBeUndefined();
    expect(await h.counts(userHex)).toEqual({ checkins: 6, points: 1 });
    expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(7);
  });

  it('a failure after the Point row and the check-in row are both written removes both', async () => {
    const userHex = await h.member();
    const today = addDays(BASE_DAY, 210);
    await h.seedRun(userHex, addDays(today, -1), 6);
    // The real transaction port, with one failure added at the very end of the
    // function, after every write of the claim has been made.
    const real = h.transactions;
    const failingAtTheEnd: TransactionPort = {
      run: (fn) =>
        real.run(async (tx) => {
          await fn(tx);
          throw new Error('the connection dropped before the commit');
        }),
    };
    const service = new DailyCheckinService(
      new MongoDailyCheckinAdapter(
        h.checkinModel as never,
        h.fenceModel as never,
      ),
      new MongoDailyCheckinMemberAdapter(h.userModel as never),
      new MongoPointAdapter(h.pointModel as never),
      failingAtTheEnd,
      { capture: h.capture } as never,
      { dailyCheckinBoost: async () => null } as never,
    );

    await expect(service.claim(userHex, bangkokNoon(today))).rejects.toThrow(
      'the connection dropped before the commit',
    );

    expect(await h.counts(userHex)).toEqual({ checkins: 6, points: 0 });
    expect(await fenceOf(userHex, addDays(today, -1))).toBeUndefined();
    expect(
      await h.checkinModel.countDocuments({
        user_id: new Types.ObjectId(userHex),
        day_key: today,
      }),
    ).toBe(0);
  });
});
