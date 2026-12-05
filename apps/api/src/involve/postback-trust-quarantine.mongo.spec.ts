import mongoose, { Connection, Model, Types } from 'mongoose';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { buildApprovedUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  PREDATES_MINT_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
  UNMATCHED_ATTRIBUTION_REASON,
} from './postback-attribution';
import { selectedPlanUsesNamedIxscan } from './mongo-explain-index-proof';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

/*
 * SEC-9 end to end, on the writer production runs today: the lifecycle's
 * legacy path (no durable journal yet). Proves on a real database that a held
 * row stays out of the withdrawable balance, that replaying the postback does
 * not release it, and that the daily authoritative pull does.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI to
 * a loopback mongodb:// URI to run it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('postback trust quarantine (local Mongo)', () => {
  const databaseName = `gogocash_postback_trust_${process.pid}_${Date.now()}`;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const userId = new Types.ObjectId();
  let connection: Connection;
  let conversionModel: Model<Conversion>;
  let ingest: ConversionIngestService;

  const involveStamp = (at: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
      `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
      `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
    );
  };

  const withdrawable = () =>
    conversionModel.countDocuments(buildApprovedUserConversionsFilter(userId));

  const stored = (conversionId: number) =>
    conversionModel
      .findOne({ conversion_id: conversionId })
      .lean<Record<string, unknown>>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    conversionModel = connection.model(Conversion.name, ConversionSchema);
    const offerModel = connection.model(Offer.name, OfferSchema);
    const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
    const userModel = connection.model(User.name, UserSchema);
    const lifecycle = new QuestConversionLifecycleService(
      connection,
      new MongoConversionLifecycleAdapter(
        conversionModel as never,
        connection.model(
          QuestConversionTransition.name,
          QuestConversionTransitionSchema,
        ) as never,
        connection.model(
          QuestConversionQuarantine.name,
          QuestConversionQuarantineSchema,
        ) as never,
        connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
        connection,
      ),
      // Production today: no task-v2 fence, so the legacy writer runs.
      { durableJournalRequired: async () => false } as never,
      {} as never,
    );
    ingest = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle,
    );

    // Schemas are autoIndex:false; build the production index set so the
    // plan assertion below sees what Atlas has.
    await conversionModel.createIndexes();
    await connection
      .collection('offers')
      .insertOne({ offer_id: 10, source: 'involve', merchant_id: 77 });
    // Raw insert so `createdAt` is the one we choose, not "now".
    await connection.collection('deeplinks').insertOne({
      source: 'involve',
      user_id: userId,
      offer_id: 10,
      merchant_id: 77,
      createdAt: new Date(Date.now() - 30 * DAY_MS),
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  const postback = (conversionId: number, over: Record<string, string>) =>
    ingest.upsertFromPostback({
      conversion_id: String(conversionId),
      offer_id: '10',
      offer_name: 'Shop',
      datetime_conversion: involveStamp(new Date(Date.now() - 2 * DAY_MS)),
      payout: '50',
      sale_amount: '1000',
      aff_sub: `user_id:${userId.toHexString()}`,
      ...over,
    });

  it('given a first-seen approved postback > then it is held out of the balance until the pull confirms it', async () => {
    await postback(7001, { status: 'approved' });
    expect(await stored(7001)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
    });
    expect(await withdrawable()).toBe(0);

    // Replaying the same forged postback must not release it.
    await postback(7001, { status: 'approved' });
    expect((await stored(7001))?.conversion_status).toBe('quarantined');
    expect(await withdrawable()).toBe(0);

    // The daily pull reads Involve's own API and applies its status.
    await ingest.upsertFromAuthoritativePull(
      {
        conversion_id: 7001,
        offer_id: 10,
        merchant_id: 77,
        offer_name: 'Shop',
        conversion_status: 'approved',
        datetime_conversion: (await stored(7001))?.datetime_conversion,
        currency: 'THB',
        sale_amount: 1000,
        payout: 50,
        aff_sub1: `user_id:${userId.toHexString()}`,
      },
      'involve',
    );
    expect((await stored(7001))?.conversion_status).toBe('approved');
    expect(await withdrawable()).toBe(1);
    // Recorded as a release, and unflagged so quest scoring counts it.
    expect(await stored(7001)).toMatchObject({
      flagged: false,
      flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      hold_release: expect.objectContaining({
        by: 'authoritative_pull',
        reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      }),
      raw: expect.objectContaining({ released_by: 'authoritative_pull' }),
    });
  });

  it('given a postback backdated before the member got the link > then it is held', async () => {
    await postback(7002, {
      status: 'pending',
      datetime_conversion: involveStamp(new Date(Date.now() - 300 * DAY_MS)),
    });

    expect(await stored(7002)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: PREDATES_MINT_REASON,
    });
    // And its approval later stays held: the postback cannot lift it.
    await postback(7002, {
      status: 'approved',
      datetime_conversion: involveStamp(new Date(Date.now() - 300 * DAY_MS)),
    });
    expect((await stored(7002))?.conversion_status).toBe('quarantined');
  });

  it('given an operator releases a backdated hold > then later postbacks do not hold it again', async () => {
    // 7002 is held as predates_mint by the test above.
    await expect(
      ingest.releaseQuarantinedAttribution('7002', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toMatchObject({ released: true, restored_status: 'approved' });

    // The writer replaces `raw` on every write; the release must survive two.
    for (let replay = 0; replay < 2; replay += 1) {
      await postback(7002, {
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 300 * DAY_MS)),
      });
      expect(await stored(7002)).toMatchObject({
        conversion_status: 'approved',
        hold_release: expect.objectContaining({
          by: 'ops@gogocash.co',
          reason: PREDATES_MINT_REASON,
        }),
        raw: expect.objectContaining({ released_by: 'ops@gogocash.co' }),
      });
    }
  });

  it('given a pending postback and then its approval > then it is credited normally', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    const before = await withdrawable();
    await postback(7003, { status: 'pending' });
    expect((await stored(7003))?.conversion_status).toBe('pending');

    await postback(7003, { status: 'approved' });
    expect((await stored(7003))?.conversion_status).toBe('approved');
    expect(await withdrawable()).toBe(before + 1);
  });

  it('given an operator releases a held pending order > then a pull keeps it pending, and a postback does not approve it', async () => {
    // A member with no mint: the postback is held as unmatched_attribution.
    const member = new Types.ObjectId().toHexString();
    await postback(7005, { status: 'pending', aff_sub: `user_id:${member}` });
    expect(await stored(7005)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: UNMATCHED_ATTRIBUTION_REASON,
      raw: expect.objectContaining({ original_conversion_status: 'pending' }),
    });

    await expect(
      ingest.releaseQuarantinedAttribution('7005', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toMatchObject({ released: true, restored_status: 'pending' });

    // A postback names the member but cannot approve a released pending order.
    await postback(7005, { status: 'approved', aff_sub: `user_id:${member}` });
    expect((await stored(7005))?.conversion_status).not.toBe('approved');

    // The pull's re-read finds the receipt through the real projection: without
    // hold_release in the select, this pull holds the row again.
    await ingest.upsertFromAuthoritativePull(
      {
        conversion_id: 7005,
        conversion_status: 'pending',
        offer_id: 10,
        merchant_id: 77,
        offer_name: 'Shop',
        datetime_conversion: (await stored(7005))?.datetime_conversion,
        currency: 'THB',
        sale_amount: 1000,
        payout: 50,
        aff_sub1: `user_id:${member}`,
      },
      'involve',
    );
    expect(await stored(7005)).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      hold_release: expect.objectContaining({ by: 'ops@gogocash.co' }),
    });
  });

  it('looks up the stored row on the conversion_id index, never a collection scan', async () => {
    // One extra read per postback; it must stay an index lookup as the
    // collection grows. Same filter shape findPostbackPredecessor sends.
    const explain = await connection.db!.command({
      explain: {
        find: 'conversions',
        filter: { conversion_id: 7003, source: { $in: ['involve', null] } },
        projection: {
          conversion_status: 1,
          flag_reason: 1,
          user_id: 1,
          aff_sub1: 1,
          hold_release: 1,
          'raw.released_at': 1,
          'raw.released_by': 1,
          'raw.released_from_status': 1,
          'raw.release_note': 1,
        },
        limit: 1,
      },
      verbosity: 'executionStats',
    });

    expect(selectedPlanUsesNamedIxscan(explain, 'conversion_id_1')).toBe(true);
  });
});
