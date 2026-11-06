import mongoose from 'mongoose';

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
    service = new ReferralProgrammeService(
      feeRateModel,
      programmeModel,
      new AdminActivityService(activityModel),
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
      .lean()
      .exec();
  }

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
});
