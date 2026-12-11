import mongoose from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoReferralProgrammeAdapter } from './referral-programme.mongo.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import {
  REFERRAL_PROGRAMME_SINGLETON_KEY,
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';

/**
 * #3960 item 3 against a REAL replica set: page 44's payouts hold and its
 * Platform activity row commit together or not at all, and a reason sent
 * with Pause or Resume rides on that same row as `hold_reason`, the key page
 * 71's close and pause reasons use. The unit specs fake the transaction, so
 * only this suite shows that a lost row rolls the hold back, and that the real
 * schema stores nothing for the reason. Skipped unless QA_LOCAL_MONGO_URI (or
 * MONGO_URI) is a loopback replica set, as the other *.mongo.spec.ts suites;
 * runs in its own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: '65f0c0ffee1234567890abcd',
  label: 'ops@gogocash.co',
  role: 'superadmin',
};

suite('The payouts hold and its reason on a real replica set (#3960)', () => {
  jest.setTimeout(120_000);

  const database = `referral_hold_reason_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let programmeModel: mongoose.Model<ReferralProgramme>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let service: ReferralProgrammeService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db.admin().command({ hello: 1 });
    if (!hello.setName) {
      await connection.close();
      throw new Error(
        'The payouts hold real-Mongo suite needs a loopback replica set ' +
          '(transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    programmeModel = connection.model<ReferralProgramme>(
      ReferralProgramme.name,
      ReferralProgrammeSchema,
    );
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    const feeRateModel = connection.model<FeeRate>(FeeRate.name, FeeRateSchema);
    // Every collection exists before the first transaction writes to it.
    await programmeModel.createCollection();
    await activityModel.createCollection();
    await feeRateModel.createCollection();
    // Round 2 delta N4: the indexes production has, the programme's unique
    // singleton key included (its schema keeps autoIndex on for it).
    await programmeModel.createIndexes();
    await activityModel.createIndexes();
    service = new ReferralProgrammeService(
      new MongoReferralProgrammeAdapter(feeRateModel, programmeModel),
      new MongoTransactionAdapter(connection),
      new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await programmeModel.deleteMany({});
    await activityModel.deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The next activity insert fails, as a lost audit write would. */
  function loseTheNextEvent() {
    jest
      .spyOn(activityModel, 'create')
      .mockRejectedValueOnce(new Error('activity insert failed') as never);
  }

  async function storedProgramme() {
    return (await programmeModel.findOne().lean().exec()) as unknown as Record<
      string,
      unknown
    > | null;
  }

  function holdRows() {
    return activityModel
      .find({ action: 'referral_programme.updated' })
      .sort({ _id: 1 })
      .lean()
      .exec();
  }

  function deferred() {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done) => {
      resolve = () => done();
    });
    return { promise, resolve };
  }

  /**
   * Review F1 (the reviewer's race probe): both saves finish their reads
   * before either writes. The save whose write sets the hold to `firstHold`
   * (or, given a function, the save whose `$set` it picks) commits first;
   * the other save's transaction starts after it, as a stale tab's save would.
   */
  function interleave(
    firstHold: boolean | ((set: Record<string, unknown>) => boolean),
  ) {
    const proto = ReferralProgrammeService.prototype as unknown as {
      writeWithAudit: (...args: unknown[]) => Promise<void>;
    };
    const original = proto.writeWithAudit;
    const both = deferred();
    const firstDone = deferred();
    let arrived = 0;
    jest
      .spyOn(service as never, 'writeWithAudit' as never)
      .mockImplementation(async function (this: unknown, ...args: unknown[]) {
        arrived += 1;
        const update = args[0] as { $set: Record<string, unknown> };
        const isFirst =
          typeof firstHold === 'function'
            ? firstHold(update.$set)
            : update.$set.referral_bonus_paused === firstHold;
        if (arrived === 2) both.resolve();
        await both.promise;
        if (!isFirst) await firstDone.promise;
        try {
          return await original.apply(this, args);
        } finally {
          if (isFirst) firstDone.resolve();
        }
      } as never);
  }

  async function trail() {
    return (await holdRows()).map((row) => ({
      by: row.actor_label,
      changes: (row.metadata as { changes: unknown }).changes,
    }));
  }

  const OTHER = {
    ...ACTOR,
    id: '65f0c0ffee1234567890abce',
    label: 'b@gogocash.co',
  };

  it('saves Pause with a reason and one row holding the hold and the reason', async () => {
    await service.save(
      {
        referral_bonus_paused: true,
        hold_reason: '  Partner payout file late ',
      },
      ACTOR,
    );

    const stored = await storedProgramme();
    expect(stored).toMatchObject({
      referral_bonus_paused: true,
      updated_by: ACTOR.label,
    });
    // The reason lives on the activity row only.
    expect(stored).not.toHaveProperty('hold_reason');
    const rows = await holdRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      entity_type: 'referral_programme',
      entity_id: REFERRAL_PROGRAMME_SINGLETON_KEY,
    });
    expect(rows[0].metadata).toEqual({
      changes: [
        { field: 'referral_bonus_paused', from: false, to: true },
        { field: 'hold_reason', from: null, to: 'Partner payout file late' },
      ],
    });
  });

  it('saves Resume with a reason on its own row', async () => {
    await programmeModel.create({ referral_bonus_paused: true });

    await service.save(
      { referral_bonus_paused: false, hold_reason: 'Partner file arrived' },
      ACTOR,
    );

    await expect(storedProgramme()).resolves.toMatchObject({
      referral_bonus_paused: false,
    });
    const rows = await holdRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toEqual({
      changes: [
        { field: 'referral_bonus_paused', from: true, to: false },
        { field: 'hold_reason', from: null, to: 'Partner file arrived' },
      ],
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['without a reason', { referral_bonus_paused: true }],
    [
      'with a reason',
      { referral_bonus_paused: true, hold_reason: 'Fraud review' },
    ],
  ])(
    'keeps payouts running when the row for a Pause %s is lost',
    async (_label, body) => {
      await programmeModel.create({ referral_bonus_paused: false });
      loseTheNextEvent();

      await expect(service.save(body as never, ACTOR)).rejects.toThrow(
        'activity insert failed',
      );

      await expect(storedProgramme()).resolves.toMatchObject({
        referral_bonus_paused: false,
      });
      await expect(holdRows()).resolves.toHaveLength(0);
    },
  );

  it('refuses a reason without Pause or Resume and writes nothing', async () => {
    await programmeModel.create({ referral_bonus_paused: true });

    await expect(
      service.save({ hold_reason: 'Fraud review' } as never, ACTOR),
    ).rejects.toMatchObject({
      response: {
        message:
          'Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.',
      },
    });

    const stored = await storedProgramme();
    expect(stored).toMatchObject({ referral_bonus_paused: true });
    expect(stored).not.toHaveProperty('updated_by');
    await expect(holdRows()).resolves.toHaveLength(0);
  });

  it("pauses with a reason over stored numbers and a period that fail today's rules (#5241 review M1)", async () => {
    // Written raw: the schema's own minimum refuses this ceiling today, as
    // the rules would refuse any other save over it.
    await programmeModel.collection.insertOne({
      inviter_max_conversions: 0,
      bonus_period_starts_at: new Date('2026-11-10T00:00:00.000Z'),
      bonus_period_ends_at: new Date('2026-11-01T00:00:00.000Z'),
      cash_tag_en: 'Always earning',
    });

    await service.save(
      { referral_bonus_paused: true, hold_reason: 'Emergency stop' },
      ACTOR,
    );

    await expect(storedProgramme()).resolves.toMatchObject({
      referral_bonus_paused: true,
      inviter_max_conversions: 0,
    });
    const rows = await holdRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toEqual({
      changes: [
        { field: 'referral_bonus_paused', from: false, to: true },
        { field: 'hold_reason', from: null, to: 'Emergency stop' },
      ],
    });
  });

  describe('two saves at the same moment (review F1)', () => {
    it('a stale Resume after a Pause with a reason records its own release, so the trail ends running', async () => {
      await programmeModel.create({ referral_bonus_paused: false });
      interleave(true);

      const results = await Promise.allSettled([
        service.save(
          { referral_bonus_paused: true, hold_reason: 'Fraud review' },
          ACTOR,
        ),
        service.save({ referral_bonus_paused: false }, OTHER),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      await expect(storedProgramme()).resolves.toMatchObject({
        referral_bonus_paused: false,
        updated_by: OTHER.label,
      });
      await expect(trail()).resolves.toEqual([
        {
          by: ACTOR.label,
          changes: [
            { field: 'referral_bonus_paused', from: false, to: true },
            { field: 'hold_reason', from: null, to: 'Fraud review' },
          ],
        },
        {
          by: OTHER.label,
          changes: [{ field: 'referral_bonus_paused', from: true, to: false }],
        },
      ]);
    });

    it('a stale Resume after a Pause with no reason records its release too (pre-existing on d081d8b97)', async () => {
      await programmeModel.create({ referral_bonus_paused: false });
      interleave(true);

      await Promise.all([
        service.save({ referral_bonus_paused: true }, ACTOR),
        service.save({ referral_bonus_paused: false }, OTHER),
      ]);

      await expect(storedProgramme()).resolves.toMatchObject({
        referral_bonus_paused: false,
      });
      await expect(trail()).resolves.toEqual([
        {
          by: ACTOR.label,
          changes: [{ field: 'referral_bonus_paused', from: false, to: true }],
        },
        {
          by: OTHER.label,
          changes: [{ field: 'referral_bonus_paused', from: true, to: false }],
        },
      ]);
    });

    it('a stale Pause with a reason after a Resume records the hold it put back, with its reason', async () => {
      await programmeModel.create({ referral_bonus_paused: true });
      interleave(false);

      await Promise.all([
        service.save({ referral_bonus_paused: false }, ACTOR),
        service.save(
          { referral_bonus_paused: true, hold_reason: 'Partner file late' },
          OTHER,
        ),
      ]);

      await expect(storedProgramme()).resolves.toMatchObject({
        referral_bonus_paused: true,
      });
      await expect(trail()).resolves.toEqual([
        {
          by: ACTOR.label,
          changes: [{ field: 'referral_bonus_paused', from: true, to: false }],
        },
        {
          by: OTHER.label,
          changes: [
            { field: 'referral_bonus_paused', from: false, to: true },
            { field: 'hold_reason', from: null, to: 'Partner file late' },
          ],
        },
      ]);
    });

    it('a second Pause with a reason, racing the first, keeps its reason on a reason-only row (F2)', async () => {
      await programmeModel.create({ referral_bonus_paused: false });
      // Both send Pause, so the first save is picked by who saved it.
      interleave((set) => set.updated_by === ACTOR.label);
      const pause = (actor: typeof ACTOR, reason?: string) =>
        service.save(
          {
            referral_bonus_paused: true,
            ...(reason ? { hold_reason: reason } : {}),
          },
          actor,
        );

      await Promise.all([pause(ACTOR), pause(OTHER, 'Fraud ring found')]);

      await expect(storedProgramme()).resolves.toMatchObject({
        referral_bonus_paused: true,
      });
      await expect(trail()).resolves.toEqual([
        {
          by: ACTOR.label,
          changes: [{ field: 'referral_bonus_paused', from: false, to: true }],
        },
        {
          by: OTHER.label,
          changes: [
            { field: 'hold_reason', from: null, to: 'Fraud ring found' },
          ],
        },
      ]);
    });
  });

  /*
   * Round 2 delta N3: withTransaction runs the whole callback again on a
   * transient error, so the row must be built afresh on each attempt. The
   * first row insert fails as a write conflict would.
   */
  it('rebuilds the row on a transaction retry, so a retried Pause records one clean row', async () => {
    await programmeModel.create({ referral_bonus_paused: false });
    const transient = new mongoose.mongo.MongoServerError({
      message: 'injected write conflict',
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    const create = jest
      .spyOn(activityModel, 'create')
      .mockRejectedValueOnce(transient as never);

    await service.save(
      { referral_bonus_paused: true, hold_reason: 'Retry me' },
      ACTOR,
    );

    // The first attempt was refused and the second committed.
    expect(create).toHaveBeenCalledTimes(2);
    await expect(storedProgramme()).resolves.toMatchObject({
      referral_bonus_paused: true,
    });
    const rows = await holdRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toBe(
      'Referral programme: referral_bonus_paused false → true; hold_reason (see changes)',
    );
    expect(rows[0].metadata).toEqual({
      changes: [
        { field: 'referral_bonus_paused', from: false, to: true },
        { field: 'hold_reason', from: null, to: 'Retry me' },
      ],
    });
  });

  /*
   * Round 2 delta N4: two Pauses at the same moment on an empty collection.
   * Both upsert; the unique singleton key makes one of them update the
   * other's document instead of inserting a second programme.
   */
  it('two Pauses at the same moment on an empty collection leave exactly one programme, and a true row for each', async () => {
    for (let round = 0; round < 3; round += 1) {
      await programmeModel.deleteMany({});
      await activityModel.deleteMany({});
      jest.restoreAllMocks();
      const original = (
        ReferralProgrammeService.prototype as unknown as {
          writeWithAudit: (...args: unknown[]) => Promise<void>;
        }
      ).writeWithAudit;
      const both = deferred();
      let arrived = 0;
      jest
        .spyOn(service as never, 'writeWithAudit' as never)
        .mockImplementation(async function (this: unknown, ...args: unknown[]) {
          arrived += 1;
          if (arrived === 2) both.resolve();
          await both.promise;
          return original.apply(this, args);
        } as never);

      const results = await Promise.allSettled([
        service.save(
          { referral_bonus_paused: true, hold_reason: 'A reason' },
          ACTOR,
        ),
        service.save(
          { referral_bonus_paused: true, hold_reason: 'B reason' },
          OTHER,
        ),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const programmes = await programmeModel.find().lean().exec();
      expect(programmes).toHaveLength(1);
      expect(programmes[0]).toMatchObject({
        referral_bonus_paused: true,
        singleton_key: REFERRAL_PROGRAMME_SINGLETON_KEY,
      });
      // One save flipped the hold; the other found it paused and kept its
      // own reason on a reason-only row.
      const rows = await trail();
      expect(rows).toHaveLength(2);
      const flips = rows.filter((row) =>
        (row.changes as { field: string }[]).some(
          (change) => change.field === 'referral_bonus_paused',
        ),
      );
      expect(flips).toHaveLength(1);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            by: ACTOR.label,
            changes: expect.arrayContaining([
              { field: 'hold_reason', from: null, to: 'A reason' },
            ]),
          },
          {
            by: OTHER.label,
            changes: expect.arrayContaining([
              { field: 'hold_reason', from: null, to: 'B reason' },
            ]),
          },
        ]),
      );
      const [flip] = flips;
      expect(
        (flip.changes as { field: string; from: unknown; to: unknown }[])[0],
      ).toEqual({ field: 'referral_bonus_paused', from: false, to: true });
    }
  });
});
