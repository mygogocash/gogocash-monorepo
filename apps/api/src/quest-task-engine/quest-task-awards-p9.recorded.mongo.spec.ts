import { createRequire } from 'node:module';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from 'src/user/schemas/referral-claim.schema';

import {
  QuestContribution,
  QuestContributionSchema,
} from './schemas/quest-contribution.schema';
import {
  QuestConversionState,
  QuestConversionStateSchema,
} from './schemas/quest-conversion-state.schema';
import {
  QuestEventIngestion,
  QuestEventIngestionSchema,
} from './schemas/quest-event-ingestion.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';
import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import { QuestTaskProgressController } from './quest-task-progress.controller';
import {
  QuestTaskProgressService,
  questAwardIdentity,
  referralScopeKey,
} from './quest-task-progress.service';

/**
 * #6403 Part 9a: the commands and answers quest-task awards send today,
 * before those calls move behind the data-access layer.
 *
 * Entry points that reach the calls in `quest-task-progress.service.ts`:
 * the customer route `GET point/quest-progress` (the controller handler)
 * and the two methods the outbox consumer calls, `applyOutboxInSession`
 * and `questCompletionSnapshot`. The consumer file itself is Part 3 and
 * is not booted here. `quest-referral-earnings.service.ts` is founder-locked
 * and is not recorded. Conversion lifecycle is Part 9b.
 *
 * Each step is its own test. It restores `process.env` before it seeds,
 * freezes the clock before the seed, and can be run with `-t <step name>`.
 * Seeds live in `prepare`, so `effects.rows` is what the call changed.
 * A string field (`referred_by`, an audience tier id, an idempotency key,
 * a progress scope key) is seeded as a string. An ObjectId field is seeded
 * as an ObjectId.
 *
 * Every query predicate has a decoy row that matches the other predicates
 * and differs in that one, so dropping the predicate changes the answer or
 * the rows. Lists are seeded with three rows whose sort keys disagree.
 * No query in this file sets a limit; three rows is more than one, so a
 * limit of one would drop a row from the answer.
 *
 * Each step pins `Types.ObjectId` `PROCESS_UNIQUE` and `index` (not a
 * constructor mock) and freezes `Date` so a replay matches. Driver commands
 * keep the filter, update and upsert flag, and whether the command ran in
 * the transaction. `lsid`, `txnNumber` and `$db` are not recorded.
 */

const ENV_BEFORE = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!Object.prototype.hasOwnProperty.call(ENV_BEFORE, key)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(ENV_BEFORE)) {
    if (process.env[key] !== value) process.env[key] = value;
  }
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FROZEN = new Date('2026-07-17T05:00:00.000Z');
const WINDOW_START = new Date('2026-07-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-07-31T16:59:59.999Z');
const V2_LINE = new Date('2026-01-01T00:00:00.000Z');
const RECORDINGS = `${__dirname}/../test-support/recorded/quest-task-engine-p9`;

const LOGGED = [
  'quests',
  'users',
  'points',
  'memberships',
  'quest_event_ingestions',
  'quest_task_progress',
  'quest_task_contributions',
  'quest_task_conversion_state',
  'referralclaims',
  'brands',
  'offers',
] as const;

const REVENUE_CAT = {
  acceptedEnvironment: 'production' as const,
  enabled: false,
  entitlementId: 'gogopass',
  productIds: [] as string[],
  tierId: '',
};

// One step turns the quote and the GoGoPass lookup on. The next step's
// replay puts both back before it seeds, so a step never inherits them.
let fxQuote: { rate: number; source: string } | null = null;
let casBumpId: Types.ObjectId | null = null;
let activeSession: mongoose.ClientSession | null = null;
let eventFxOverride: {
  quoteToThb: (
    currency: string,
    at: Date,
  ) => Promise<{ rate: number; as_of: Date; source: string } | null>;
} | null = null;

function resetAwardFixtures(): void {
  REVENUE_CAT.enabled = false;
  REVENUE_CAT.tierId = '';
  REVENUE_CAT.productIds = [];
  fxQuote = null;
  casBumpId = null;
  eventFxOverride = null;
}

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const MEMBER = oid(1);
const DECOY = oid(2);
const FRIEND = oid(3);
const QUEST = oid(4);
const DRAFT = oid(5);
const CLOSED = oid(6);
const EXPIRED = oid(7);
const TIER = oid(8);
const BUYER = oid(9);
const BRAND_QUEST = oid(10);
const PARTNER_QUEST = oid(11);
const CAPPED = oid(12);
const SECOND = oid(13);
const MID = oid(14);
const LATE = oid(15);
const OTHER_QUEST = oid(16);
const FOURTH = oid(18);
const CLOSED_USER = oid(19);
const SPEND = oid(30);
const HELD = oid(60);
const KEPT = oid(17);
const OLD_QUEST = oid(20);
const LONG_QUEST = oid(26);
const JUNE_QUEST = oid(27);
const GONE = oid(28);
const BRAND_A = oid(36);
const BRAND_B = oid(37);
const BRAND_C = oid(38);
const OFFER_A = oid(39);
const OFFER_B = oid(40);

const driverObjectId = createRequire(require.resolve('mongodb/package.json'))(
  'bson',
).ObjectId as { PROCESS_UNIQUE: Uint8Array | null; index: number };

function wire(value: unknown): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = wire(inner);
    return out;
  }
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Date) return { $date: value.toISOString() };
  const bson = value as { _bsontype?: string; toHexString?: () => string };
  if (bson._bsontype === 'ObjectId' && typeof bson.toHexString === 'function') {
    return { $oid: bson.toHexString() };
  }
  if (Array.isArray(value)) return value.map(wire);
  const toJson = (value as { toJSON?: () => unknown }).toJSON;
  if (typeof toJson === 'function') {
    const plainValue = toJson.call(value);
    if (plainValue !== value) return wire(plainValue);
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = wire((value as Record<string, unknown>)[key]);
  }
  return out;
}

function pinObjectIds(): void {
  const unique = new Uint8Array([4, 1, 5, 9, 2]);
  for (const objectId of [Types.ObjectId, driverObjectId]) {
    const pinned = objectId as unknown as {
      PROCESS_UNIQUE: Uint8Array | null;
      index: number;
    };
    pinned.PROCESS_UNIQUE = unique;
    pinned.index = 0;
  }
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function storedRow(row: Record<string, unknown>): unknown {
  const value = plain(row) as Record<string, unknown>;
  const id = value._id as { $oid?: string } | undefined;
  // Seed rows use pinned ids (twenty leading zeros). A row an upsert inserts
  // gets its `_id` from mongod, and that id changes every run. A driver or
  // Mongoose insert gets a client id that `pinObjectIds` pins, but those ids
  // are dropped here too, so only seeded ids are compared.
  if (
    id &&
    typeof id.$oid === 'string' &&
    !id.$oid.startsWith('00000000000000000000')
  ) {
    delete value._id;
  }
  return value;
}

function thrown(error: unknown, database: string): Record<string, unknown> {
  const row = error as {
    name?: string;
    code?: number;
    codeName?: string;
    message?: string;
  };
  const message = String(row.message ?? error)
    .split(database)
    .join('<db>');
  return {
    name: row.name ?? 'Error',
    code: typeof row.code === 'number' ? row.code : null,
    codeName: typeof row.codeName === 'string' ? row.codeName : null,
    message,
  };
}

function referralTask(points = 100) {
  return {
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    completion_rule: 'account_created',
    points,
    sort_order: 0,
    enabled: true,
    wording_en: 'Refer a friend',
    wording_th: 'Refer a friend',
    notes: '',
  };
}

function questRow(
  id: Types.ObjectId,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    reward_model: 'task_v2',
    publication_status: 'published',
    status: 'open',
    config_revision: 1,
    timezone: 'Asia/Bangkok',
    start_date: WINDOW_START,
    end_date: WINDOW_END,
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
    tasks: [referralTask()],
    ...extra,
  };
}

function conversionEvent(input: {
  id: string;
  buyer: Types.ObjectId;
  version?: number;
  eventType?: string;
  purchasedAt?: Date;
  currency?: string;
  sale?: number;
  payout?: number;
  current?: Record<string, unknown>;
}) {
  const version = input.version ?? 1;
  const eventType = input.eventType ?? 'approved';
  const purchasedAt = input.purchasedAt ?? FROZEN;
  return {
    source_type: 'affiliate_conversion',
    source_event_id: `conversion:involve:default:${input.id}:transition:v${version}`,
    aggregate_id: `involve:default:${input.id}`,
    event_type: eventType,
    transition_version: version,
    occurred_at: FROZEN,
    payload: {
      event_type: eventType,
      occurred_at: FROZEN,
      transition_version: version,
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: input.id,
      current: {
        user_id: input.buyer.toHexString(),
        datetime_conversion: purchasedAt,
        conversion_status: eventType === 'reversed' ? 'rejected' : 'approved',
        sale_amount: input.sale ?? 500,
        payout: input.payout ?? 25,
        currency: input.currency ?? 'THB',
        offer_id: 10,
        merchant_id: 20,
        ...input.current,
      },
    },
  };
}

function signUp(
  referrer: Types.ObjectId,
  friend: Types.ObjectId,
  eventId: string,
) {
  return {
    source_type: 'account_registration',
    source_event_id: eventId,
    aggregate_id: friend.toHexString(),
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: FROZEN,
    payload: {
      user_id: friend.toHexString(),
      referrer_id: referrer.toHexString(),
      registration_source: 'line',
    } as Record<string, unknown>,
  };
}

describeLocalMongo(
  'quest-task awards recorded before the data-access move (#6403 Part 9a)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_task_awards_p9_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let service: QuestTaskProgressService;
    let controller: QuestTaskProgressController;
    let quests: Model<Quest>;
    let users: Model<User>;
    let progress: Model<QuestTaskProgress>;
    let ingestions: Model<QuestEventIngestion>;

    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        warnings: loggerWarningLog(),
        commands: commandLog(() => connection),
        rows: rowChanges(() => connection),
      },
    });

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      quests = connection.model(Quest.name, QuestSchema);
      users = connection.model(User.name, UserSchema);
      connection.model(Membership.name, MembershipSchema);
      connection.model(Point.name, PointSchema);
      ingestions = connection.model(
        QuestEventIngestion.name,
        QuestEventIngestionSchema,
      );
      progress = connection.model(
        QuestTaskProgress.name,
        QuestTaskProgressSchema,
      );
      connection.model(QuestContribution.name, QuestContributionSchema);
      connection.model(QuestConversionState.name, QuestConversionStateSchema);
      connection.model(ReferralClaim.name, ReferralClaimSchema);
      connection.model(Brand.name, BrandSchema);
      connection.model(Offer.name, OfferSchema);
      await Promise.all([
        quests.createCollection(),
        users.createCollection(),
        connection.model(Membership.name).createCollection(),
        connection.model(Point.name).createCollection(),
        ingestions.createCollection(),
        progress.createCollection(),
        connection.model(QuestContribution.name).createCollection(),
        connection.model(QuestConversionState.name).createCollection(),
        connection.model(ReferralClaim.name).createCollection(),
        connection.model(Brand.name).createCollection(),
        connection.model(Offer.name).createCollection(),
      ]);
      await Promise.all([
        quests.createIndexes(),
        users.createIndexes(),
        connection.model(Membership.name).createIndexes(),
        connection.model(Point.name).createIndexes(),
        ingestions.createIndexes(),
        progress.createIndexes(),
        connection.model(QuestContribution.name).createIndexes(),
        connection.model(QuestConversionState.name).createIndexes(),
        connection.model(ReferralClaim.name).createIndexes(),
        connection.model(Brand.name).createIndexes(),
      ]);
      service = new QuestTaskProgressService(
        new MongoQuestTaskAwardsAdapter(
          quests as never,
          users as never,
          connection.model(Membership.name) as never,
          connection.model(Point.name) as never,
          ingestions as never,
          progress as never,
          connection.model(QuestContribution.name) as never,
          connection.model(QuestConversionState.name) as never,
          connection.model(ReferralClaim.name) as never,
          connection.model(Brand.name) as never,
        ),
        {
          quoteToThb: async (_currency: string, at: Date) => {
            if (!fxQuote) return null;
            return { rate: fxQuote.rate, as_of: at, source: fxQuote.source };
          },
        } as never,
        { afterStage: async () => undefined } as never,
        REVENUE_CAT as never,
        (async () => V2_LINE) as never,
      );
      controller = new QuestTaskProgressController(service);
    });

    afterAll(async () => {
      checkEveryStepReplayed(
        recorded.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function resetStore(): Promise<void> {
      pinObjectIds();
      const db = connection.db!;
      for (const name of LOGGED) {
        const listed = await db.listCollections({ name }).toArray();
        const wasView = listed[0]?.type === 'view';
        if (wasView) await db.dropCollection(name);
        if ((await db.listCollections({ name }).toArray()).length === 0) {
          await db.createCollection(name);
          // Step 04 turns `quests` into a failing view. Put its indexes back,
          // so a step after it runs on the store `beforeAll` built.
          if (wasView && name === 'quests') await quests.createIndexes();
        }
        await db.collection(name).deleteMany({});
      }
      if (
        (await db.listCollections({ name: 'quests_base' }).toArray()).length
      ) {
        await db.dropCollection('quests_base');
      }
      await db.command({
        collMod: 'quest_event_ingestions',
        validator: {},
        validationLevel: 'off',
      });
    }

    function replay(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) {
      return recorded(name, call, run, async () => {
        await resetStore();
        restoreEnv();
        resetAwardFixtures();
        jest.setSystemTime(FROZEN);
        if (prepare) await prepare();
      });
    }

    beforeEach(async () => {
      jest.useFakeTimers({
        now: FROZEN,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      restoreEnv();
      resetAwardFixtures();
      await resetStore();
    });

    afterEach(() => {
      jest.useRealTimers();
      restoreEnv();
    });

    async function user(
      id: Types.ObjectId,
      firebase: string,
      extra: Record<string, unknown> = {},
    ) {
      await users.create({
        _id: id,
        id_firebase: firebase,
        email: `${firebase}@example.com`,
        ...extra,
      });
    }

    async function apply(outbox: Record<string, unknown>) {
      const session = await connection.startSession();
      try {
        const eventFx = eventFxOverride
          ? eventFxOverride
          : fxQuote
            ? await service.prefetchOutboxFx(outbox)
            : null;
        let outcome: unknown;
        await session.withTransaction(async () => {
          activeSession = session;
          outcome = eventFx
            ? await service.applyOutboxInSession(
                outbox,
                session,
                eventFx as never,
              )
            : await service.applyOutboxInSession(outbox, session);
        });
        return outcome;
      } finally {
        activeSession = null;
        await session.endSession();
      }
    }

    async function run<T>(body: () => Promise<T>) {
      try {
        return { ok: await body() };
      } catch (error) {
        return { threw: thrown(error, database) };
      }
    }

    function step(
      name: string,
      call: unknown,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
    ) {
      return replay(name, call, () => run(body), seed);
    }

    function progressDoc(
      id: Types.ObjectId,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: id,
        quest_id: QUEST,
        task_key: 'task_friend_referral_001',
        task_type: 'friend_referral',
        progress_scope_key: `scope:${id.toHexString()}`,
        beneficiary_user_id: MEMBER,
        referee_user_id: FRIEND,
        current_value: 1,
        target_value: 1,
        completed: false,
        active_award: false,
        award_epoch: 0,
        active_awarded_points: 0,
        cap_reached: false,
        ...extra,
      };
    }

    async function questDecoys(): Promise<void> {
      await quests.collection.insertMany([
        questRow(DRAFT, { publication_status: 'draft' }),
        questRow(oid(82), { reward_model: 'legacy_v1' }),
        questRow(CLOSED, { status: 'close' }),
        questRow(oid(84), {
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          end_date: new Date('2026-08-31T00:00:00.000Z'),
        }),
        questRow(EXPIRED, {
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-01-31T00:00:00.000Z'),
        }),
      ]);
    }

    async function pointDecoy(): Promise<void> {
      await connection.collection('points').insertOne({
        _id: oid(90),
        idempotency_key: 'decoy-other-key',
        user_id: DECOY,
        type: 'add',
        action: 'quest_task_v2',
        point: 1,
      });
    }

    function purchaseReferralTask(points = 100) {
      return {
        ...referralTask(points),
        completion_rule: 'first_earning_conversion',
      };
    }

    function spendTask(points = 80, target = 20000) {
      return {
        task_key: 'task_spend_001',
        task_type: 'spend_target',
        target_thb_minor: target,
        points,
        sort_order: 0,
        enabled: true,
        wording_en: 'Spend',
        wording_th: 'Spend',
        notes: '',
      };
    }

    function partnerTask(points = 25) {
      return {
        task_key: 'task_partner_001',
        task_type: 'partner_action',
        partner_key: 'acme',
        action_key: 'signup',
        points,
        sort_order: 0,
        enabled: true,
        wording_en: 'Sign up',
        wording_th: 'Sign up',
        notes: '',
      };
    }

    function brandTask() {
      return {
        task_key: 'task_brand_001',
        task_type: 'brand_purchase',
        offer_id: 10,
        merchant_id: 20,
        points: 60,
        sort_order: 0,
        enabled: true,
        wording_en: 'Shop',
        wording_th: 'Shop',
        notes: '',
      };
    }

    function stateRow(
      id: Types.ObjectId,
      questId: Types.ObjectId,
      taskKey: string,
      scope: string,
      identity: string,
      version: number,
      extra: Record<string, unknown> = {},
    ) {
      return {
        _id: id,
        quest_id: questId,
        task_key: taskKey,
        progress_scope_key: scope,
        conversion_identity: identity,
        high_water_version: version,
        high_water_event_id: 'seed',
        status: 'approved',
        active_value: 1,
        ever_audience_qualified: true,
        ...extra,
      };
    }

    async function seedState(row: Record<string, unknown>): Promise<void> {
      await connection.collection('quest_task_conversion_state').insertOne(row);
    }

    function joinedKey() {
      return `${questAwardIdentity(
        QUEST.toHexString(),
        'task_friend_referral_001',
        MEMBER.toHexString(),
        FRIEND.toHexString(),
        'joined',
      )}:epoch:0`;
    }

    it('01-route-progress-found', () =>
      step(
        '01-route-progress-found',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          // Latest start_date first. The answer is start_date order.
          await quests.collection.insertMany([
            questRow(LATE, {
              start_date: new Date('2026-07-14T00:00:00.000Z'),
            }),
            questRow(MID, {
              start_date: new Date('2026-07-08T00:00:00.000Z'),
            }),
            questRow(QUEST, {
              tasks: [
                referralTask(),
                {
                  ...referralTask(40),
                  task_key: 'task_friend_referral_002',
                  enabled: false,
                },
              ],
            }),
          ]);
          await questDecoys();
          await progress.collection.insertMany([
            progressDoc(oid(21), {
              referee_user_id: FRIEND,
              completed: true,
              active_award: true,
              active_awarded_points: 100,
              progress_scope_key: 'referrer:a:referee:b:stage:joined',
            }),
            progressDoc(oid(22), {
              referee_user_id: SECOND,
              completed: true,
              active_award: true,
              active_awarded_points: 100,
              progress_scope_key: 'referrer:a:referee:c:stage:joined',
            }),
            progressDoc(oid(23), {
              beneficiary_user_id: DECOY,
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
            progressDoc(oid(24), {
              task_key: 'task_other',
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
            progressDoc(oid(25), {
              quest_id: OTHER_QUEST,
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
          ]);
        },
      ));

    it('02-route-progress-bad-id', () =>
      step(
        '02-route-progress-bad-id',
        { route: 'GET /point/quest-progress', user: 'not-an-id' },
        () =>
          controller.getCustomerProgress({
            user: { sub: 'not-an-id' },
          } as never),
      ));

    it('03-route-progress-empty', () =>
      step(
        '03-route-progress-empty',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
      ));

    it('04-route-progress-store-down', () =>
      step(
        '04-route-progress-store-down',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          const db = connection.db!;
          await db.dropCollection('quests');
          await db.createCollection('quests_base');
          await createFailingView(connection, 'quests_base', 'quests');
        },
      ));

    it('05-route-progress-audience', () =>
      step(
        '05-route-progress-audience',
        {
          route: 'GET /point/quest-progress',
          user: MEMBER.toHexString(),
          gate: 'membership_tiers',
        },
        async () => {
          const eligible = await controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never);
          const hidden = await controller.getCustomerProgress({
            user: { sub: BUYER.toHexString() },
          } as never);
          const hiddenExpired = await controller.getCustomerProgress({
            user: { sub: FOURTH.toHexString() },
          } as never);
          return { eligible, hidden, hiddenExpired };
        },
        async () => {
          await quests.collection.insertOne(
            questRow(QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
            }),
          );
          await connection.collection('memberships').insertMany([
            {
              _id: oid(30),
              user_id: DECOY,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(31),
              user_id: BUYER,
              tier_id: oid(88),
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(32),
              user_id: MEMBER,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(33),
              user_id: FOURTH,
              tier_id: TIER,
              status: 'expired',
              start_date: new Date('2026-06-01T00:00:00.000Z'),
              end_date: WINDOW_START,
              tier_assignment_started_at: new Date('2026-06-01T00:00:00.000Z'),
            },
          ]);
        },
      ));

    it('06-snapshot-found', () =>
      step(
        '06-snapshot-found',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await quests.collection.insertOne(questRow(QUEST));
          await progress.collection.insertMany([
            progressDoc(oid(41), {
              completed: true,
              active_award: true,
              active_awarded_points: 40,
            }),
            progressDoc(oid(42), {
              referee_user_id: SECOND,
              completed: true,
              active_awarded_points: 15,
              progress_scope_key: 'scope:second',
            }),
            progressDoc(oid(43), {
              beneficiary_user_id: DECOY,
              completed: true,
              active_awarded_points: 999,
            }),
            progressDoc(oid(44), {
              quest_id: OTHER_QUEST,
              completed: true,
              active_awarded_points: 999,
            }),
            progressDoc(oid(45), {
              task_key: 'task_other',
              completed: true,
              active_awarded_points: 999,
            }),
          ]);
        },
      ));

    it('07-snapshot-missing', () =>
      step(
        '07-snapshot-missing',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
      ));

    it('08-snapshot-legacy-no-version', () =>
      step(
        '08-snapshot-legacy-no-version',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await quests.collection.insertOne(questRow(QUEST));
          await progress.collection.insertMany([
            progressDoc(oid(46), {
              completed: true,
              active_award: false,
              active_awarded_points: 15,
            }),
            progressDoc(oid(47), {
              beneficiary_user_id: DECOY,
              completed: true,
              active_awarded_points: 999,
              __v: 0,
            }),
          ]);
        },
      ));

    it('08b-snapshot-disabled-task', () =>
      step(
        '08b-snapshot-disabled-task',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          gate: 'task-disabled',
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await quests.collection.insertOne(
            questRow(QUEST, {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
          );
          await progress.collection.insertOne(
            progressDoc(oid(48), {
              completed: true,
              active_award: true,
              active_awarded_points: 80,
            }),
          );
        },
      ));

    it('09-award-friend-found', () =>
      step(
        '09-award-friend-found',
        { call: 'applyOutboxInSession', source: 'account_registration' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-found')),
        async () => {
          await user(MEMBER, 'firebase-member');
          await user(FRIEND, 'firebase-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await user(DECOY, 'firebase-decoy');
          await quests.collection.insertOne(questRow(QUEST));
          await questDecoys();
          await quests.collection.insertOne(
            questRow(oid(86), {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
          );
          await pointDecoy();
          await progress.collection.insertOne(
            progressDoc(oid(49), {
              quest_id: OTHER_QUEST,
              progress_scope_key: 'scope:untouched',
            }),
          );
        },
      ));

    it('10-award-duplicate-completed', () =>
      step(
        '10-award-duplicate-completed',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          prior: 'completed',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-done')),
        async () => {
          await ingestions.collection.insertMany([
            {
              _id: oid(50),
              source_type: 'account_registration',
              source_event_id: 'signup-other',
              status: 'completed',
              outcome: { marker: 'decoy' },
            },
            {
              _id: oid(51),
              source_type: 'account_registration',
              source_event_id: 'signup-done',
              status: 'completed',
              outcome: { marker: 'done', effects: [], effect_count: 0 },
            },
          ]);
        },
      ));

    it('10b-award-ignored', () =>
      step(
        '10b-award-ignored',
        { call: 'applyOutboxInSession', prior: 'ignored' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-ignored')),
        async () => {
          await ingestions.collection.insertOne({
            _id: oid(52),
            source_type: 'account_registration',
            source_event_id: 'signup-ignored',
            status: 'ignored',
            outcome: { marker: 'ignored' },
          });
        },
      ));

    it('10c-award-quarantined', () =>
      step(
        '10c-award-quarantined',
        { call: 'applyOutboxInSession', prior: 'quarantined' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-quarantine')),
        async () => {
          await ingestions.collection.insertOne({
            _id: oid(53),
            source_type: 'account_registration',
            source_event_id: 'signup-quarantine',
            status: 'quarantined',
            outcome: { marker: 'quarantined' },
          });
        },
      ));

    it('10d-award-processing-resumed', () =>
      step(
        '10d-award-processing-resumed',
        { call: 'applyOutboxInSession', prior: 'processing' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-processing')),
        async () => {
          await user(MEMBER, 'firebase-processing-member');
          await user(FRIEND, 'firebase-processing-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
          await ingestions.collection.insertMany([
            {
              _id: oid(54),
              source_type: 'account_registration',
              source_event_id: 'signup-other-processing',
              status: 'processing',
            },
            {
              _id: oid(55),
              source_type: 'account_registration',
              source_event_id: 'signup-processing',
              status: 'processing',
            },
          ]);
        },
      ));

    it('11-award-expired-window', () =>
      step(
        '11-award-expired-window',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'expired',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-expired')),
        async () => {
          await user(MEMBER, 'firebase-member-expired');
          await user(FRIEND, 'firebase-friend-expired', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(
            questRow(EXPIRED, {
              start_date: new Date('2026-01-01T00:00:00.000Z'),
              end_date: new Date('2026-01-31T00:00:00.000Z'),
            }),
          );
          await quests.collection.insertOne(
            questRow(DRAFT, { publication_status: 'draft' }),
          );
          await quests.collection.insertOne(
            questRow(oid(82), { reward_model: 'legacy_v1' }),
          );
        },
      ));

    it('12-award-invalid-date', () =>
      step(
        '12-award-invalid-date',
        { call: 'applyOutboxInSession', occurred_at: 'not-a-date' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-bad-date');
          outbox.occurred_at = 'not-a-date' as unknown as Date;
          return apply(outbox);
        },
      ));

    it('13-award-v2-phone-missing', () =>
      step(
        '13-award-v2-phone-missing',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'missing',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-v2-nophone')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2-member');
          await user(FRIEND, 'firebase-v2-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    it('14-award-v2-phone-present', () =>
      step(
        '14-award-v2-phone-present',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'present',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-v2-phone')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2b-member');
          await user(FRIEND, 'firebase-v2b-friend', {
            verified_phone_e164: '+66812345678',
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    it('15-award-brand-purchase-upsert', () =>
      step(
        '15-award-brand-purchase-upsert',
        {
          call: 'applyOutboxInSession',
          source: 'affiliate_conversion',
          task: 'brand_purchase',
        },
        () =>
          apply({
            source_type: 'affiliate_conversion',
            source_event_id: 'conversion:involve:default:C-15:transition:v1',
            aggregate_id: 'involve:default:C-15',
            event_type: 'approved',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              event_type: 'approved',
              occurred_at: FROZEN,
              transition_version: 1,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'C-15',
              current: {
                user_id: BUYER.toHexString(),
                datetime_conversion: FROZEN,
                conversion_status: 'approved',
                sale_amount: 500,
                payout: 25,
                currency: 'THB',
                offer_id: 10,
                merchant_id: 20,
              },
            },
          }),
        async () => {
          await user(BUYER, 'firebase-buyer');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, {
              tasks: [
                {
                  task_key: 'task_brand_001',
                  task_type: 'brand_purchase',
                  offer_id: 10,
                  merchant_id: 20,
                  points: 60,
                  sort_order: 0,
                  enabled: true,
                  wording_en: 'Shop',
                  wording_th: 'Shop',
                  notes: '',
                },
              ],
            }),
          );
          await quests.collection.insertOne(
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [
                {
                  task_key: 'task_brand_001',
                  task_type: 'brand_purchase',
                  offer_id: 10,
                  merchant_id: 20,
                  points: 60,
                  sort_order: 0,
                  enabled: true,
                  wording_en: 'Shop',
                  wording_th: 'Shop',
                  notes: '',
                },
              ],
            }),
          );
        },
      ));

    it('15b-award-brand-offer-miss', () =>
      step(
        '15b-award-brand-offer-miss',
        {
          call: 'applyOutboxInSession',
          task: 'brand_purchase',
          offer: 'other',
        },
        () =>
          apply({
            source_type: 'affiliate_conversion',
            source_event_id: 'conversion:involve:default:C-15b:transition:v1',
            aggregate_id: 'involve:default:C-15b',
            event_type: 'approved',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              event_type: 'approved',
              occurred_at: FROZEN,
              transition_version: 1,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'C-15b',
              current: {
                user_id: BUYER.toHexString(),
                datetime_conversion: FROZEN,
                conversion_status: 'approved',
                sale_amount: 500,
                payout: 25,
                currency: 'THB',
                offer_id: 99,
                merchant_id: 20,
              },
            },
          }),
        async () => {
          await user(BUYER, 'firebase-buyer-miss');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, {
              tasks: [
                {
                  task_key: 'task_brand_001',
                  task_type: 'brand_purchase',
                  offer_id: 10,
                  merchant_id: 20,
                  points: 60,
                  sort_order: 0,
                  enabled: true,
                  wording_en: 'Shop',
                  wording_th: 'Shop',
                  notes: '',
                },
              ],
            }),
          );
        },
      ));

    it('16-award-friend-cap-missing', () =>
      step(
        '16-award-friend-cap-missing',
        { call: 'applyOutboxInSession', cap: 'missing' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-no-cap')),
        async () => {
          await user(MEMBER, 'firebase-cap-member');
          await user(FRIEND, 'firebase-cap-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(
            questRow(CAPPED, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
            }),
          );
          await quests.collection.insertOne(
            questRow(DRAFT, { publication_status: 'draft' }),
          );
        },
      ));

    it('17-award-partner-action', () =>
      step(
        '17-award-partner-action',
        { call: 'applyOutboxInSession', source: 'partner_action' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-17',
            aggregate_id: 'partner:acme:evt-17',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-partner-member');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 5,
                max_referrals_per_user: null,
              },
              tasks: [
                {
                  task_key: 'task_partner_001',
                  task_type: 'partner_action',
                  partner_key: 'acme',
                  action_key: 'signup',
                  points: 25,
                  sort_order: 0,
                  enabled: true,
                  wording_en: 'Sign up',
                  wording_th: 'Sign up',
                  notes: '',
                },
              ],
            }),
          );
        },
      ));

    it('17b-award-partner-key-miss', () =>
      step(
        '17b-award-partner-key-miss',
        {
          call: 'applyOutboxInSession',
          source: 'partner_action',
          partner: 'other',
        },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:other:evt-17b',
            aggregate_id: 'partner:other:evt-17b',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'other',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-partner-miss');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              tasks: [
                {
                  task_key: 'task_partner_001',
                  task_type: 'partner_action',
                  partner_key: 'acme',
                  action_key: 'signup',
                  points: 25,
                  sort_order: 0,
                  enabled: true,
                  wording_en: 'Sign up',
                  wording_th: 'Sign up',
                  notes: '',
                },
              ],
            }),
          );
        },
      ));

    it('18-award-ingestion-write-refused', () =>
      step(
        '18-award-ingestion-write-refused',
        { call: 'applyOutboxInSession', store: 'refused' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-refused')),
        async () => {
          await connection.db!.command({
            collMod: 'quest_event_ingestions',
            validator: { source_type: { $eq: 'never' } },
            validationLevel: 'strict',
            validationAction: 'error',
          });
        },
      ));

    it('19-unique-indexes', () =>
      step('19-unique-indexes', { call: 'listIndexes' }, async () => {
        const names = [
          'quest_event_ingestions',
          'quest_task_progress',
          'quest_task_contributions',
          'quest_task_conversion_state',
          'points',
        ];
        const indexes: Record<string, unknown> = {};
        for (const name of names) {
          const listed = await connection.db!.collection(name).indexes();
          indexes[name] = listed
            .filter((index) => index.unique === true)
            .map((index) => ({ name: index.name, key: index.key }))
            .sort((left, right) =>
              String(left.name).localeCompare(String(right.name)),
            );
        }
        return indexes;
      }));

    it('19b-unique-ingestion-key', () =>
      step(
        '19b-unique-ingestion-key',
        { call: 'insertOne', index: 'source_type_1_source_event_id_1' },
        async () => {
          try {
            await ingestions.collection.insertOne({
              _id: oid(57),
              source_type: 'account_registration',
              source_event_id: 'signup-unique',
              status: 'processing',
            });
            return { inserted: true };
          } catch (error) {
            return { threw: thrown(error, database) };
          }
        },
        async () => {
          await ingestions.collection.insertOne({
            _id: oid(56),
            source_type: 'account_registration',
            source_event_id: 'signup-unique',
            status: 'completed',
          });
        },
      ));

    it('20-award-merged-beneficiary', () =>
      step(
        '20-award-merged-beneficiary',
        { call: 'applyOutboxInSession', gate: 'merged' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-merged')),
        async () => {
          await user(DECOY, 'firebase-kept');
          await user(MEMBER, 'firebase-merged-member', {
            merged_into_user_id: DECOY,
          });
          await user(FRIEND, 'firebase-merged-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    it('21-award-friend-cap-or-branches', () =>
      step(
        '21-award-friend-cap-or-branches',
        { call: 'applyOutboxInSession', gate: 'cap-or' },
        () => apply(signUp(MEMBER, FOURTH, 'signup-or-cap')),
        async () => {
          await user(MEMBER, 'firebase-or-member');
          await user(FOURTH, 'firebase-or-next', { createdAt: FROZEN });
          await quests.collection.insertOne(
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 3,
              },
            }),
          );
          await progress.collection.insertMany([
            progressDoc(oid(61), {
              referee_user_id: FRIEND,
              active_award: true,
              completed: false,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
            }),
            progressDoc(oid(62), {
              referee_user_id: SECOND,
              active_award: false,
              completed: true,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, SECOND, 'joined'),
            }),
            progressDoc(oid(63), {
              referee_user_id: BUYER,
              active_award: false,
              completed: false,
              award_epoch: 1,
              progress_scope_key: referralScopeKey(MEMBER, BUYER, 'joined'),
            }),
          ]);
        },
      ));

    it('21b-award-friend-cap-predicates', () =>
      step(
        '21b-award-friend-cap-predicates',
        { call: 'applyOutboxInSession', gate: 'cap-predicates' },
        () => apply(signUp(MEMBER, FOURTH, 'signup-cap-predicates')),
        async () => {
          await user(MEMBER, 'firebase-pred-member');
          await user(FOURTH, 'firebase-pred-next', { createdAt: FROZEN });
          await quests.collection.insertOne(
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 1,
              },
            }),
          );
          await progress.collection.insertMany([
            progressDoc(oid(64), {
              beneficiary_user_id: DECOY,
              referee_user_id: FRIEND,
              active_award: true,
              progress_scope_key: referralScopeKey(DECOY, FRIEND, 'joined'),
            }),
            progressDoc(oid(65), {
              task_type: 'brand_purchase',
              task_key: 'task_brand_001',
              referee_user_id: SECOND,
              active_award: true,
              progress_scope_key: 'brand:decoy',
            }),
            progressDoc(oid(66), {
              referee_user_id: BUYER,
              active_award: false,
              completed: false,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, BUYER, 'joined'),
            }),
            progressDoc(oid(67), {
              quest_id: OTHER_QUEST,
              referee_user_id: HELD,
              active_award: true,
              progress_scope_key: referralScopeKey(MEMBER, HELD, 'joined'),
            }),
          ]);
        },
      ));

    it('22-award-already-paid', () =>
      step(
        '22-award-already-paid',
        { call: 'applyOutboxInSession', gate: 'already-paid' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-paid')),
        async () => {
          await user(MEMBER, 'firebase-paid-member');
          await user(FRIEND, 'firebase-paid-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(questRow(QUEST));
          const scope = referralScopeKey(MEMBER, FRIEND, 'joined');
          await progress.collection.insertMany([
            progressDoc(oid(68), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(69), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('22b-award-not-yet-paid', () =>
      step(
        '22b-award-not-yet-paid',
        { call: 'applyOutboxInSession', gate: 'not-yet-paid' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-unpaid')),
        async () => {
          await user(MEMBER, 'firebase-unpaid-member');
          await user(FRIEND, 'firebase-unpaid-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(questRow(QUEST));
          await progress.collection.insertOne(
            progressDoc(oid(70), {
              quest_id: OTHER_QUEST,
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
          );
        },
      ));

    it('23-award-audience-ineligible', () =>
      step(
        '23-award-audience-ineligible',
        { call: 'applyOutboxInSession', gate: 'audience' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-audience')),
        async () => {
          await user(MEMBER, 'firebase-audience-member');
          await user(FRIEND, 'firebase-audience-friend', { createdAt: FROZEN });
          await user(DECOY, 'firebase-audience-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
            }),
          );
          await connection.collection('memberships').insertMany([
            {
              _id: oid(34),
              user_id: DECOY,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(35),
              user_id: MEMBER,
              tier_id: oid(89),
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
          ]);
        },
      ));

    it('24-award-disabled-task', () =>
      step(
        '24-award-disabled-task',
        { call: 'applyOutboxInSession', gate: 'disabled' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-disabled')),
        async () => {
          await user(MEMBER, 'firebase-disabled-member');
          await user(FRIEND, 'firebase-disabled-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(
            questRow(QUEST, {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
          );
          await quests.collection.insertOne(
            questRow(DRAFT, { publication_status: 'draft' }),
          );
        },
      ));

    it('25-award-inviter-word', () =>
      step(
        '25-award-inviter-word',
        { call: 'applyOutboxInSession', gate: 'inviter-word' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-claim');
          outbox.payload = {
            ...(outbox.payload as Record<string, unknown>),
            base_referral_reconciliation_required: true,
          };
          return apply(outbox);
        },
        async () => {
          await user(MEMBER, 'firebase-claim-member');
          await user(FRIEND, 'firebase-claim-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await user(DECOY, 'firebase-claim-decoy');
          await quests.collection.insertOne(questRow(QUEST));
          await connection.collection('referralclaims').insertMany([
            {
              _id: oid(91),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(92),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(93),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'operator',
              evidence: 'shop_receipt',
            },
          ]);
        },
      ));

    it('26-award-same-account', () =>
      step(
        '26-award-same-account',
        { call: 'applyOutboxInSession', gate: 'self' },
        () => apply(signUp(MEMBER, MEMBER, 'signup-self')),
        async () => {
          await user(MEMBER, 'firebase-self');
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    it('27-award-no-referrer', () =>
      step(
        '27-award-no-referrer',
        { call: 'applyOutboxInSession', gate: 'no-referrer' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-noref');
          const payload = outbox.payload as Record<string, unknown>;
          delete payload.referrer_id;
          return apply(outbox);
        },
        async () => {
          await user(FRIEND, 'firebase-noref-friend', { createdAt: FROZEN });
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    it('28-award-retry-reclaim', () =>
      step(
        '28-award-retry-reclaim',
        { call: 'applyOutboxInSession', prior: 'retryable' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-retry')),
        async () => {
          await user(MEMBER, 'firebase-retry-member');
          await user(FRIEND, 'firebase-retry-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
          await ingestions.collection.insertMany([
            {
              _id: oid(120),
              source_type: 'account_registration',
              source_event_id: 'signup-other-retry',
              status: 'retryable',
              error_code: 'leave-me',
            },
            {
              _id: oid(121),
              source_type: 'account_registration',
              source_event_id: 'signup-retry',
              status: 'retryable',
              error_code: 'QUEST_FX_UNAVAILABLE',
            },
          ]);
        },
      ));

    it('29-award-ledger-same', () =>
      step(
        '29-award-ledger-same',
        { call: 'applyOutboxInSession', ledger: 'same' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-same-key')),
        async () => {
          await user(MEMBER, 'firebase-same-member');
          await user(FRIEND, 'firebase-same-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
          await pointDecoy();
          await connection.collection('points').insertOne({
            _id: oid(122),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 100,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: joinedKey(),
          });
        },
      ));

    it('29b-award-ledger-conflict', () =>
      step(
        '29b-award-ledger-conflict',
        { call: 'applyOutboxInSession', ledger: 'conflict' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-conflict-key')),
        async () => {
          await user(MEMBER, 'firebase-conflict-member');
          await user(FRIEND, 'firebase-conflict-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
          await pointDecoy();
          await connection.collection('points').insertOne({
            _id: oid(123),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 1,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: joinedKey(),
          });
        },
      ));

    it('30-conversion-high-water', () =>
      step(
        '30-conversion-high-water',
        { call: 'applyOutboxInSession', gate: 'high-water' },
        () => apply(conversionEvent({ id: 'C-30', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-water-buyer');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(124),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-other',
              2,
            ),
          );
          await seedState(
            stateRow(
              oid(125),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-30',
              5,
            ),
          );
        },
      ));

    it('31-conversion-cas', () =>
      step(
        '31-conversion-cas',
        { call: 'applyOutboxInSession', gate: 'cas' },
        () => apply(conversionEvent({ id: 'C-31', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-cas-buyer');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(126),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-other',
              1,
            ),
          );
          await seedState(
            stateRow(
              oid(127),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-31',
              1,
            ),
          );
        },
      ));

    it('31b-conversion-cas-lost', () =>
      step(
        '31b-conversion-cas-lost',
        { call: 'applyOutboxInSession', gate: 'cas-lost' },
        () =>
          apply(
            conversionEvent({
              id: 'C-31b',
              buyer: BUYER,
              version: 2,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          casBumpId = oid(128);
          eventFxOverride = {
            quoteToThb: async (_currency: string, at: Date) => {
              if (casBumpId && activeSession) {
                const id = casBumpId;
                casBumpId = null;
                await connection
                  .collection('quest_task_conversion_state')
                  .updateOne(
                    { _id: id },
                    { $inc: { high_water_version: 1 } },
                    { session: activeSession },
                  );
              }
              return { rate: 33, as_of: at, source: 'recorded-fx' };
            },
          };
          await user(BUYER, 'firebase-cas-lost-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
          await seedState(
            stateRow(
              oid(128),
              SPEND,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-31b',
              1,
              { active_thb_minor: 1000, active_value: 1000 },
            ),
          );
        },
      ));

    it('32-historical-contribution', () =>
      step(
        '32-historical-contribution',
        { call: 'applyOutboxInSession', gate: 'historical' },
        () => apply(conversionEvent({ id: 'C-32', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-history-buyer');
          await user(DECOY, 'firebase-history-decoy');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
              tasks: [brandTask()],
            }),
          );
          await connection.collection('memberships').insertOne({
            _id: oid(129),
            user_id: DECOY,
            tier_id: oid(89),
            status: 'active',
            start_date: WINDOW_START,
            end_date: WINDOW_END,
            tier_assignment_started_at: WINDOW_START,
          });
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(130),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-32',
              1,
              { active_value: 0, ever_audience_qualified: false },
            ),
          );
          await connection.collection('quest_task_contributions').insertMany([
            {
              _id: oid(131),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-other',
              source_transition_version: 1,
              source_event_id: 'other',
              delta_value: 1,
            },
            {
              _id: oid(132),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-32',
              source_transition_version: 9,
              source_event_id: 'zero',
              delta_value: 0,
            },
            {
              _id: oid(133),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-32',
              source_transition_version: 1,
              source_event_id: 'positive',
              delta_value: 1,
            },
          ]);
        },
      ));

    it('33-spend-fx', () =>
      step(
        '33-spend-fx',
        { call: 'applyOutboxInSession', gate: 'fx' },
        () =>
          apply(
            conversionEvent({
              id: 'C-33',
              buyer: BUYER,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          fxQuote = { rate: 33, source: 'recorded-fx' };
          await user(BUYER, 'firebase-fx-buyer');
          await quests.collection.insertOne(
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [spendTask(80, 1)],
            }),
          );
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
        },
      ));

    it('34-spend-reversal', () =>
      step(
        '34-spend-reversal',
        { call: 'applyOutboxInSession', gate: 'reversal' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34',
              buyer: BUYER,
              version: 2,
              eventType: 'reversed',
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-reversal-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          const identity = questAwardIdentity(
            SPEND.toHexString(),
            'task_spend_001',
            BUYER.toHexString(),
          );
          await progress.collection.insertOne(
            progressDoc(oid(134), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 50000,
              target_value: 20000,
              completed: true,
              active_award: true,
              award_epoch: 0,
              active_awarded_points: 96,
              active_gogopass_bonus_points: 16,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(135),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-34',
              1,
              { active_value: 50000, active_thb_minor: 50000 },
            ),
          );
          await connection.collection('points').insertMany([
            {
              _id: oid(136),
              user_id: BUYER,
              conversion_id: 0,
              point: 80,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: `${identity}:epoch:0`,
            },
            {
              _id: oid(137),
              user_id: BUYER,
              conversion_id: 0,
              point: 16,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${identity}:epoch:0:gogopass:v1`,
            },
            {
              _id: oid(138),
              user_id: DECOY,
              conversion_id: 0,
              point: 16,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: 'decoy-bonus-key',
            },
            {
              _id: oid(139),
              user_id: BUYER,
              conversion_id: 0,
              point: 80,
              type: 'add',
              action: 'quest_task_ad_double',
              idempotency_key: `ad_double:v1:${identity}`,
            },
          ]);
        },
      ));

    it('35-gogopass-bonus', () =>
      step(
        '35-gogopass-bonus',
        { call: 'applyOutboxInSession', gate: 'gogopass' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-35',
            aggregate_id: 'partner:acme:evt-35',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          REVENUE_CAT.enabled = true;
          REVENUE_CAT.tierId = TIER.toHexString();
          REVENUE_CAT.productIds = ['gogopass_monthly'];
          await user(MEMBER, 'firebase-pass-member');
          await user(DECOY, 'firebase-pass-decoy');
          await user(BUYER, 'firebase-pass-admin-member');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask(100)],
            }),
          );
          await connection.collection('memberships').insertMany([
            {
              _id: oid(140),
              user_id: DECOY,
              tier_id: TIER,
              source: 'revenuecat',
              provider_entitlement_id: 'gogopass',
              provider_environment: 'production',
              provider_product_id: 'gogopass_monthly',
              last_verified_at: FROZEN,
              benefits_terminated_at: WINDOW_START,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(141),
              user_id: BUYER,
              tier_id: TIER,
              source: 'admin',
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(142),
              user_id: MEMBER,
              tier_id: TIER,
              source: 'revenuecat',
              provider_entitlement_id: 'gogopass',
              provider_environment: 'production',
              provider_product_id: 'gogopass_monthly',
              last_verified_at: FROZEN,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
          ]);
        },
      ));

    it('36-partner-display', () =>
      step(
        '36-partner-display',
        { call: 'applyOutboxInSession', gate: 'display-only' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-36',
            aggregate_id: 'partner:acme:evt-36',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: false,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-display-member');
          await pointDecoy();
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
        },
      ));

    it('37-max-awards-reached', () =>
      step(
        '37-max-awards-reached',
        { call: 'applyOutboxInSession', gate: 'max-awards' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-37',
            aggregate_id: 'partner:acme:evt-37',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-cap-member');
          await user(DECOY, 'firebase-cap-decoy');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 1,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
          await progress.collection.insertMany([
            progressDoc(oid(143), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_002',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(144), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_001',
              task_type: 'partner_action',
              progress_scope_key: `user:${DECOY.toHexString()}`,
              beneficiary_user_id: DECOY,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(145), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(146), {
              quest_id: OTHER_QUEST,
              task_key: 'task_partner_001',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('37b-max-awards-predicates', () =>
      step(
        '37b-max-awards-predicates',
        { call: 'applyOutboxInSession', gate: 'max-awards-open' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-37b',
            aggregate_id: 'partner:acme:evt-37b',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-cap-open-member');
          await user(DECOY, 'firebase-cap-open-decoy');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 1,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
          await progress.collection.insertMany([
            progressDoc(oid(147), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(148), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_002',
              task_type: 'partner_action',
              progress_scope_key: `user:${DECOY.toHexString()}`,
              beneficiary_user_id: DECOY,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(149), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_003',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
          ]);
        },
      ));

    it('38-missing-beneficiary', () =>
      step(
        '38-missing-beneficiary',
        { call: 'applyOutboxInSession', gate: 'missing-beneficiary' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-38',
            aggregate_id: 'partner:acme:evt-38',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(DECOY, 'firebase-missing-decoy');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
        },
      ));

    it('39-outranked-task', () =>
      step(
        '39-outranked-task',
        { call: 'applyOutboxInSession', gate: 'outranked' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-outranked')),
        async () => {
          await user(MEMBER, 'firebase-rank-member');
          await user(FRIEND, 'firebase-rank-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(
            questRow(QUEST, {
              tasks: [
                {
                  ...referralTask(40),
                  sort_order: 1,
                  task_key: 'task_friend_referral_002',
                },
                referralTask(100),
              ],
            }),
          );
        },
      ));

    it('40-window-recheck', () =>
      step(
        '40-window-recheck',
        { call: 'applyOutboxInSession', gate: 'window-recheck' },
        () =>
          apply(
            conversionEvent({
              id: 'C-40',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-recheck-member');
          await user(FRIEND, 'firebase-recheck-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2026-06-01T00:00:00.000Z'),
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await quests.collection.insertOne(
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [purchaseReferralTask()],
            }),
          );
        },
      ));

    it('41-purchase-in-window', () =>
      step(
        '41-purchase-in-window',
        { call: 'applyOutboxInSession', gate: 'purchase-in-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-buy-member');
          await user(FRIEND, 'firebase-buy-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-buy-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await progress.collection.insertMany([
            progressDoc(oid(150), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
            progressDoc(oid(151), {
              quest_id: OTHER_QUEST,
              progress_scope_key: referralScopeKey(MEMBER, DECOY, 'purchased'),
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('41b-purchase-outside-window', () =>
      step(
        '41b-purchase-outside-window',
        { call: 'applyOutboxInSession', gate: 'purchase-outside-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-late-member');
          await user(FRIEND, 'firebase-late-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2025-01-02T00:00:00.000Z'),
          });
          await quests.collection.insertOne(
            questRow(QUEST, {
              start_date: new Date('2025-01-01T00:00:00.000Z'),
              end_date: new Date('2026-12-31T00:00:00.000Z'),
              tasks: [purchaseReferralTask()],
            }),
          );
        },
      ));

    it('42-merged-inviter', () =>
      step(
        '42-merged-inviter',
        { call: 'applyOutboxInSession', gate: 'merged-inviter' },
        () =>
          apply(
            conversionEvent({
              id: 'C-42',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-kept-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-closed-user', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-merged-friend', {
            referred_by: CLOSED_USER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('43-purchase-inviter-word', () =>
      step(
        '43-purchase-inviter-word',
        { call: 'applyOutboxInSession', gate: 'purchase-inviter-word' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-word-member');
          await user(FRIEND, 'firebase-word-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-word-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await connection.collection('referralclaims').insertMany([
            {
              _id: oid(152),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(153),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'operator',
              evidence: 'shop_receipt',
            },
            {
              _id: oid(154),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
          ]);
        },
      ));

    it('44-purchase-same-account', () =>
      step(
        '44-purchase-same-account',
        { call: 'applyOutboxInSession', gate: 'purchase-self' },
        () =>
          apply(
            conversionEvent({
              id: 'C-44',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(FRIEND, 'firebase-purchase-self', {
            referred_by: FRIEND.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('45-half-paid-merged', () =>
      step(
        '45-half-paid-merged',
        { call: 'applyOutboxInSession', gate: 'half-paid-merged' },
        () =>
          apply(
            conversionEvent({
              id: 'C-45',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-family-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const blocked = referralScopeKey(CLOSED_USER, FRIEND, 'purchased');
          await progress.collection.insertMany([
            progressDoc(oid(155), {
              quest_id: OTHER_QUEST,
              task_key: 'task_friend_referral_002',
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: blocked,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
            progressDoc(oid(156), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: DECOY,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                DECOY,
                'purchased',
              ),
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(157), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: blocked,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    /*
     * Fix round of 26 Nov 2026: steps for the first pass of 08e5ae2. Each
     * names the gate it answers (service line numbers), and a mutant of that
     * gate changes the step's answer, not only its commands or rows.
     */

    function partnerAction(eventId: string) {
      return {
        source_type: 'partner_action',
        source_event_id: `partner:acme:${eventId}`,
        aggregate_id: `partner:acme:${eventId}`,
        event_type: 'partner_action',
        transition_version: 1,
        occurred_at: FROZEN,
        payload: {
          partner_key: 'acme',
          action_key: 'signup',
          user_id: MEMBER.toHexString(),
          rank_bearing: true,
        },
      };
    }

    function rescue(eventId: string) {
      const outbox = signUp(MEMBER, FRIEND, eventId);
      outbox.payload = {
        ...outbox.payload,
        base_referral_reconciliation_required: true,
      };
      return outbox;
    }

    function noCaps(tasks: unknown[]) {
      return {
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
        tasks,
      };
    }

    function purchasedKey(questId: Types.ObjectId) {
      return `${questAwardIdentity(
        questId.toHexString(),
        'task_friend_referral_001',
        MEMBER.toHexString(),
        FRIEND.toHexString(),
        'purchased',
      )}:epoch:0`;
    }

    function gogopassMembership(id: Types.ObjectId) {
      return {
        _id: id,
        user_id: MEMBER,
        tier_id: TIER,
        source: 'revenuecat',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly',
        last_verified_at: FROZEN,
        status: 'active',
        start_date: WINDOW_START,
        end_date: WINDOW_END,
        tier_assignment_started_at: WINDOW_START,
      };
    }

    function gogopassOn(): void {
      REVENUE_CAT.enabled = true;
      REVENUE_CAT.tierId = TIER.toHexString();
      REVENUE_CAT.productIds = ['gogopass_monthly'];
    }

    // :982. A disabled partner task has no C3 fence behind the enabled check
    // (step 24's referral task does), so that check alone keeps it unpaid.
    it('24b-award-disabled-partner-task', () =>
      step(
        '24b-award-disabled-partner-task',
        { call: 'applyOutboxInSession', gate: 'disabled-partner-task' },
        () => apply(partnerAction('evt-24b')),
        async () => {
          await user(MEMBER, 'firebase-disabled-partner-member');
          await quests.collection.insertOne(
            questRow(
              PARTNER_QUEST,
              noCaps([
                { ...partnerTask(), enabled: false },
                {
                  ...partnerTask(30),
                  task_key: 'task_partner_002',
                  action_key: 'purchase',
                  sort_order: 1,
                },
              ]),
            ),
          );
        },
      ));

    // :955-977 and :1047-1091. An ended quest stored without config_revision,
    // which the award path can never freeze. No code writes that state:
    // config_revision entered the schema with task_v2 (a52ca7571), every
    // create sets it through the schema default, and updateQuestTasks always
    // increments it, so only a direct database write could leave it. The step
    // seeds it as a sensor. The quest read leaves the quest out by end_date;
    // a read without end_date would try to freeze it before the in-code
    // window check runs, and the event would throw. :991 re-checks every task
    // against an anchor the read already used, so the read's end_date and the
    // in-code check change no award on their own; this is the freeze they
    // keep from running.
    it('11b-award-ended-quest-left-alone', () =>
      step(
        '11b-award-ended-quest-left-alone',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'ended-quest-without-config-revision',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-ended-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-ended-member');
          await user(FRIEND, 'firebase-ended-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const ended = questRow(OLD_QUEST, {
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-01-31T00:00:00.000Z'),
          });
          delete ended.config_revision;
          await quests.collection.insertOne(ended);
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    // :1053. A wording edit bumps config_revision on a frozen quest
    // (point.service.ts updateQuestTasks has no state fence for a non-economic
    // change), so the frozen revision falls behind. The frozen quest is taken
    // as it is; freezing it again could never match its fence filter.
    it('47-award-frozen-quest-revised', () =>
      step(
        '47-award-frozen-quest-revised',
        { call: 'applyOutboxInSession', fence: 'frozen-then-revised' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-frozen-revised')),
        async () => {
          await user(MEMBER, 'firebase-frozen-member');
          await user(FRIEND, 'firebase-frozen-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(
            questRow(QUEST, {
              config_revision: 2,
              task_v2_state_frozen_at: WINDOW_START,
              task_v2_state_frozen_revision: 1,
              task_v2_state_frozen_reason: 'progress',
            }),
          );
        },
      ));

    // :1082, :1088. A live quest stored without config_revision. No code
    // writes that state (see 11b): point.service.ts updateQuestTasks only
    // tolerates it, as revision 0, and only a direct database write could
    // leave it. The step seeds it as a sensor. The freeze filter asks for
    // config_revision 0, which a missing field never matches, so the quest is
    // read again five times and the event throws; the transaction commits
    // nothing.
    it('48-award-quest-fence-unconverged', () =>
      step(
        '48-award-quest-fence-unconverged',
        { call: 'applyOutboxInSession', fence: 'no-config-revision' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-unfenced-member');
          await user(FRIEND, 'firebase-unfenced-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const live = questRow(QUEST);
          delete live.config_revision;
          await quests.collection.insertOne(live);
        },
      ));

    // :1780-1785. A stale approval delivered after the conversion was
    // reversed would pay the spend award again under the next epoch; the
    // high-water version is all that stops it. Another conversion of the
    // same buyer, at a lower version, sorts first in the state's unique index,
    // so a read without conversion_identity would find it.
    it('30b-conversion-stale-after-reversal', () =>
      step(
        '30b-conversion-stale-after-reversal',
        { call: 'applyOutboxInSession', gate: 'high-water-after-reversal' },
        () => apply(conversionEvent({ id: 'C-30b', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-stale-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(160),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-30a',
              1,
              { active_value: 0, active_thb_minor: 0 },
            ),
          );
          await seedState(
            stateRow(
              oid(161),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-30b',
              5,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
          await progress.collection.insertOne(
            progressDoc(oid(162), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 0,
              target_value: 20000,
              award_epoch: 1,
              active_gogopass_bonus_points: 0,
              compensated_at: new Date('2026-07-10T00:00:00.000Z'),
              config_revision: 1,
            }),
          );
        },
      ));

    // :98, :402. A USD spend with no prefetched quote throws the retryable
    // QuestFxUnavailableError, and the transaction commits nothing.
    it('33b-spend-fx-missing', () =>
      step(
        '33b-spend-fx-missing',
        { call: 'applyOutboxInSession', gate: 'fx-missing' },
        () =>
          apply(
            conversionEvent({
              id: 'C-33b',
              buyer: BUYER,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-fx-missing-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
        },
      ));

    // :381-390. A correction that lowers the sale and zeroes the payout
    // leaves the order earning nothing: the spend it counted comes off, and
    // the award with it. The sale is still above the target, so only the
    // disqualified arm takes the award back.
    it('34b-spend-disqualified', () =>
      step(
        '34b-spend-disqualified',
        { call: 'applyOutboxInSession', gate: 'disqualified' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34b',
              buyer: BUYER,
              version: 2,
              eventType: 'correction',
              sale: 400,
              payout: 0,
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-disqualified-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          const identity = questAwardIdentity(
            SPEND.toHexString(),
            'task_spend_001',
            BUYER.toHexString(),
          );
          await progress.collection.insertOne(
            progressDoc(oid(163), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 50000,
              target_value: 20000,
              completed: true,
              active_award: true,
              active_awarded_points: 80,
              active_gogopass_bonus_points: 0,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(164),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-34b',
              1,
              { active_value: 50000, active_thb_minor: 50000 },
            ),
          );
          await connection.collection('points').insertOne({
            _id: oid(165),
            user_id: BUYER,
            conversion_id: 0,
            point: 80,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: `${identity}:epoch:0`,
          });
        },
      ));

    // :329-336. A requalification after the quest ended counts no spend: the
    // order was bought in the window, but the quest's books are closed.
    it('50-conversion-requalified-late', () =>
      step(
        '50-conversion-requalified-late',
        { call: 'applyOutboxInSession', gate: 'requalified-after-end' },
        () =>
          apply(
            conversionEvent({
              id: 'C-50',
              buyer: BUYER,
              version: 3,
              eventType: 'requalified',
              purchasedAt: new Date('2026-06-20T00:00:00.000Z'),
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-late-requalified-buyer');
          await quests.collection.insertOne(
            questRow(JUNE_QUEST, {
              start_date: new Date('2026-06-01T00:00:00.000Z'),
              end_date: new Date('2026-06-30T16:59:59.999Z'),
              tasks: [spendTask()],
            }),
          );
          await seedState(
            stateRow(
              oid(166),
              JUNE_QUEST,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-50',
              2,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
        },
      ));

    // :329-336, the other side: requalified before the quest ends, the
    // spend counts again and the award is paid.
    it('50b-conversion-requalified-in-window', () =>
      step(
        '50b-conversion-requalified-in-window',
        { call: 'applyOutboxInSession', gate: 'requalified-in-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-50b',
              buyer: BUYER,
              version: 3,
              eventType: 'requalified',
              purchasedAt: new Date('2026-07-10T00:00:00.000Z'),
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-requalified-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
          await seedState(
            stateRow(
              oid(167),
              SPEND,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-50b',
              2,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
        },
      ));

    // :1566-1572. A claim that is still pending does not rest the friend's
    // inviter on their own word, so the half is paid. The query asks for
    // approved claims and attributionRestsOnInviterWord
    // (referral-claim-settle.ts:334) asks again, so dropping either one alone
    // changes no answer; dropping both does. Another friend's approved
    // inviter-word claim is stored first.
    it('43b-purchase-claim-pending', () =>
      step(
        '43b-purchase-claim-pending',
        { call: 'applyOutboxInSession', gate: 'purchase-claim-pending' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-pending-member');
          await user(FRIEND, 'firebase-pending-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-pending-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await connection.collection('referralclaims').insertMany([
            {
              _id: oid(168),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(169),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
          ]);
        },
      ));

    // :1536-1540. A closed account in the inviter's family holds a row for
    // this friend's purchased half that was refused and never paid. Only a
    // row that paid blocks the half, so the kept inviter is paid. Another
    // friend's half, paid to the closed account, is stored first.
    it('45b-half-unpaid-merged', () =>
      step(
        '45b-half-unpaid-merged',
        { call: 'applyOutboxInSession', gate: 'half-unpaid-merged' },
        () =>
          apply(
            conversionEvent({
              id: 'C-45b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-unpaid-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-unpaid-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-unpaid-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-unpaid-family-decoy');
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await progress.collection.insertMany([
            progressDoc(oid(170), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: DECOY,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                DECOY,
                'purchased',
              ),
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(171), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                FRIEND,
                'purchased',
              ),
              current_value: 0,
              cap_reached: true,
              cap_reason: 'max_referrals_per_user',
            }),
          ]);
        },
      ));

    // :1182-1186. The friend's joined half was already paid, in another
    // quest, to an account merged into the inviter. The inviter is that
    // person, so the half is not paid again.
    it('46-signup-half-paid-merged', () =>
      step(
        '46-signup-half-paid-merged',
        { call: 'applyOutboxInSession', gate: 'joined-half-paid-merged' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-family-paid')),
        async () => {
          await user(MEMBER, 'firebase-joined-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-joined-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-joined-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(questRow(QUEST));
          await progress.collection.insertOne(
            progressDoc(oid(172), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                FRIEND,
                'joined',
              ),
              active_award: true,
              completed: true,
              active_awarded_points: 100,
            }),
          );
        },
      ));

    // :1290-1323. A merge moved the friend's order to the kept account and
    // pinned the friend in merged_from_user_id. The purchased half belongs to
    // the friend's inviter, read through the pin; the kept account was
    // invited by someone else.
    it('49-purchase-moved-order', () =>
      step(
        '49-purchase-moved-order',
        { call: 'applyOutboxInSession', gate: 'pinned-friend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49',
              buyer: KEPT,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-pin-member');
          await user(DECOY, 'firebase-pin-decoy');
          await user(KEPT, 'firebase-pin-kept', {
            referred_by: DECOY.toHexString(),
            createdAt: WINDOW_START,
            merged_account_ids: [FRIEND],
          });
          await user(FRIEND, 'firebase-pin-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: KEPT,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    // :1324-1326. The account the friend was merged into is gone, so the pin
    // cannot be followed; the order still names that account. The half fails
    // closed and nothing is paid.
    it('49b-purchase-moved-order-link-missing', () =>
      step(
        '49b-purchase-moved-order-link-missing',
        { call: 'applyOutboxInSession', gate: 'pinned-friend-unresolved' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49b',
              buyer: GONE,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-gone-member');
          await user(FRIEND, 'firebase-gone-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: GONE,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    // :1330-1336. Two merges: the friend's account into KEPT, then KEPT into
    // the inviter, and the order still sits on KEPT. Followed through the
    // pin, the friend is the inviter now: a self-referral, paid nothing.
    it('49c-purchase-moved-order-self', () =>
      step(
        '49c-purchase-moved-order-self',
        { call: 'applyOutboxInSession', gate: 'pinned-friend-self' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49c',
              buyer: KEPT,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-self-pin-member', {
            merged_account_ids: [KEPT],
          });
          await user(KEPT, 'firebase-self-pin-kept', {
            createdAt: WINDOW_START,
            merged_into_user_id: MEMBER,
            merged_account_ids: [FRIEND],
          });
          await user(FRIEND, 'firebase-self-pin-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: KEPT,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    // :1702-1704. The cap counts friends, not halves. A friend whose joined
    // half holds the inviter's only slot still pays the purchased half.
    it('21c-award-cap-second-half', () =>
      step(
        '21c-award-cap-second-half',
        { call: 'applyOutboxInSession', gate: 'cap-counted-friend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-21c',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-second-half-member');
          await user(FRIEND, 'firebase-second-half-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 1,
              },
              tasks: [purchaseReferralTask()],
            }),
          );
          await progress.collection.insertOne(
            progressDoc(oid(173), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 50,
            }),
          );
        },
      ));

    // :1446-1448. With the v2 rules on, a friend who joined before the v2
    // line keeps the old rules: no verified phone is needed for the joined
    // half. The phone rescue pays it in a quest live since before they joined.
    it('14b-award-v2-before-line', () =>
      step(
        '14b-award-v2-before-line',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          friend: 'joined-before-line',
        },
        () => apply(rescue('signup-v2-before-line')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2-line-member');
          await user(FRIEND, 'firebase-v2-line-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2025-12-15T00:00:00.000Z'),
          });
          await quests.collection.insertOne(
            questRow(LONG_QUEST, {
              start_date: new Date('2025-12-01T00:00:00.000Z'),
              end_date: new Date('2026-12-31T16:59:59.999Z'),
            }),
          );
        },
      ));

    // :1001-1012 with :1586-1604. A quest stored before C3 holds two
    // referral tasks, and both paid this friend before the rule. The phone
    // rescue arrives: the outranked task holds an active award, so it stays
    // in the evaluation, where it can still be reversed.
    it('39b-outranked-task-held', () =>
      step(
        '39b-outranked-task-held',
        { call: 'applyOutboxInSession', gate: 'outranked-held' },
        () => apply(rescue('signup-outranked-held')),
        async () => {
          await user(MEMBER, 'firebase-held-member');
          await user(FRIEND, 'firebase-held-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await quests.collection.insertOne(
            questRow(QUEST, {
              tasks: [
                {
                  ...referralTask(40),
                  sort_order: 1,
                  task_key: 'task_friend_referral_002',
                },
                referralTask(100),
              ],
            }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'joined');
          await progress.collection.insertMany([
            progressDoc(oid(174), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 100,
            }),
            progressDoc(oid(175), {
              task_key: 'task_friend_referral_002',
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 40,
            }),
          ]);
        },
      ));

    // :1372-1399. Under the v2 rules a purchased half pays once per friend
    // across quests, but a half this quest already holds stays reversible:
    // the reversal still takes it back.
    it('41c-purchase-paid-elsewhere-reversed', () =>
      step(
        '41c-purchase-paid-elsewhere-reversed',
        { call: 'applyOutboxInSession', gate: 'paid-elsewhere-held' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-elsewhere-member');
          await user(FRIEND, 'firebase-elsewhere-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await progress.collection.insertMany([
            progressDoc(oid(176), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
            }),
            progressDoc(oid(177), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(178),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-41c',
              1,
            ),
          );
          await connection.collection('points').insertOne({
            _id: oid(179),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 50,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: purchasedKey(QUEST),
          });
        },
      ));

    // :1405-1415. The inviter rests on their own word now, so a new purchased
    // half pays nothing (step 43), but a half paid before the claim stays
    // reversible: the reversal takes it back.
    it('43c-purchase-inviter-word-reversed', () =>
      step(
        '43c-purchase-inviter-word-reversed',
        { call: 'applyOutboxInSession', gate: 'inviter-word-held' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-word-held-member');
          await user(FRIEND, 'firebase-word-held-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await connection.collection('referralclaims').insertOne({
            _id: oid(180),
            claimant_id: FRIEND,
            inviter_id: MEMBER,
            status: 'approved',
            decided_by: 'auto',
            evidence: 'inviter_report',
          });
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await progress.collection.insertOne(
            progressDoc(oid(181), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(182),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-43c',
              1,
            ),
          );
          await connection.collection('points').insertOne({
            _id: oid(183),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 50,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: purchasedKey(QUEST),
          });
        },
      ));

    // :2204-2229. A purchased half paid before #2819 R4 shared the joined
    // half's ledger key, so its GoGoPass bonus sits under that historical key.
    // The reversal finds no bonus under the current key and takes back what
    // the row recorded, read under the historical key. Another friend's bonus
    // under its own historical key is stored first.
    it('34c-purchase-reversal-old-bonus', () =>
      step(
        '34c-purchase-reversal-old-bonus',
        { call: 'applyOutboxInSession', gate: 'historical-bonus' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-old-bonus-member');
          await user(FRIEND, 'firebase-old-bonus-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const historical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            FRIEND.toHexString(),
          )}:epoch:0`;
          const otherHistorical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            DECOY.toHexString(),
          )}:epoch:0`;
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await progress.collection.insertMany([
            progressDoc(oid(184), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
            }),
            progressDoc(oid(185), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(186),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-34c',
              1,
            ),
          );
          await connection.collection('points').insertMany([
            {
              _id: oid(187),
              user_id: MEMBER,
              referral_id: DECOY,
              conversion_id: 0,
              point: 99,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${otherHistorical}:gogopass:v1`,
            },
            {
              _id: oid(188),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 50,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: historical,
            },
            {
              _id: oid(189),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 10,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${historical}:gogopass:v1`,
            },
          ]);
        },
      ));

    // :2097-2112. The GoGoPass bonus keeps the award's one-effect rule: a
    // bonus row already under its key with the same effect is accepted, and
    // nothing is written twice.
    it('35b-gogopass-bonus-ledger-same', () =>
      step(
        '35b-gogopass-bonus-ledger-same',
        { call: 'applyOutboxInSession', gate: 'gogopass-ledger-same' },
        () => apply(partnerAction('evt-35b')),
        async () => {
          gogopassOn();
          await user(MEMBER, 'firebase-pass-same-member');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, noCaps([partnerTask(100)])),
          );
          await connection
            .collection('memberships')
            .insertOne(gogopassMembership(oid(190)));
          const key = `${questAwardIdentity(
            PARTNER_QUEST.toHexString(),
            'task_partner_001',
            MEMBER.toHexString(),
          )}:epoch:0`;
          await connection.collection('points').insertMany([
            {
              _id: oid(191),
              user_id: MEMBER,
              conversion_id: 0,
              point: 100,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: key,
            },
            {
              _id: oid(192),
              user_id: MEMBER,
              conversion_id: 0,
              point: 20,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${key}:gogopass:v1`,
            },
          ]);
        },
      ));

    // :2111. The same key holding a different bonus amount is refused, and
    // the transaction commits nothing.
    it('35c-gogopass-bonus-ledger-conflict', () =>
      step(
        '35c-gogopass-bonus-ledger-conflict',
        { call: 'applyOutboxInSession', gate: 'gogopass-ledger-conflict' },
        () => apply(partnerAction('evt-35c')),
        async () => {
          gogopassOn();
          await user(MEMBER, 'firebase-pass-conflict-member');
          await quests.collection.insertOne(
            questRow(PARTNER_QUEST, noCaps([partnerTask(100)])),
          );
          await connection
            .collection('memberships')
            .insertOne(gogopassMembership(oid(193)));
          const key = `${questAwardIdentity(
            PARTNER_QUEST.toHexString(),
            'task_partner_001',
            MEMBER.toHexString(),
          )}:epoch:0`;
          await connection.collection('points').insertMany([
            {
              _id: oid(194),
              user_id: MEMBER,
              conversion_id: 0,
              point: 100,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: key,
            },
            {
              _id: oid(195),
              user_id: MEMBER,
              conversion_id: 0,
              point: 5,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${key}:gogopass:v1`,
            },
          ]);
        },
      ));

    // :585-608, :2297-2318. A shop task's offer is populated from offers and
    // named after its linked, enabled Brand, read once for every task. A
    // disabled Brand gives no name, so that shop keeps its display name; an
    // unlinked Brand is never read.
    it('01b-route-progress-shop', () =>
      step(
        '01b-route-progress-shop',
        {
          route: 'GET /point/quest-progress',
          user: MEMBER.toHexString(),
          tasks: 'brand_purchase',
        },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          await connection.collection('brands').insertMany([
            { _id: BRAND_C, brand_name: 'Unlinked Shop', disabled: false },
            { _id: BRAND_B, brand_name: 'Hidden Shop', disabled: true },
            { _id: BRAND_A, brand_name: 'Linked Shop', disabled: false },
          ]);
          await connection.collection('offers').insertMany([
            {
              _id: OFFER_A,
              offer_id: 10,
              merchant_id: 20,
              offer_name: 'Shop A - CPS TH',
              offer_name_display: 'Shop A display',
              logo: 'https://cdn.example.com/a.png',
              logo_desktop: 'https://cdn.example.com/a-desktop.png',
              brand_id: BRAND_A,
            },
            {
              _id: OFFER_B,
              offer_id: 11,
              merchant_id: 21,
              offer_name: 'Shop B - CPS TH',
              offer_name_display: 'Shop B display',
              logo_circle: 'https://cdn.example.com/b-circle.png',
              brand_id: BRAND_B,
            },
          ]);
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, {
              tasks: [
                { ...brandTask(), offer: OFFER_A },
                {
                  ...brandTask(),
                  task_key: 'task_brand_002',
                  offer_id: 11,
                  merchant_id: 21,
                  sort_order: 1,
                  offer: OFFER_B,
                },
              ],
            }),
          );
          await progress.collection.insertOne(
            progressDoc(oid(196), {
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              referee_user_id: null,
              completed: true,
              completed_at: new Date('2026-07-10T00:00:00.000Z'),
            }),
          );
        },
      ));

    // :172-178, used at :346-347 and :381. A conversion earns only when it is
    // approved, has a sale above 0 and has a payout above 0
    // (isEarningEligible). Step 34b holds the payout predicate (payout 0);
    // steps 51 to 51c hold the other two, each a paying conversion with one
    // predicate broken. The conversion lifecycle sends event_type 'pending'
    // for every new conversion that is not approved yet, and nothing earlier
    // on the award path reads the status. Here a pending conversion whose
    // sale (500 THB) is over the spend target (200 THB) counts nothing
    // toward it and pays nothing.
    it('51-earning-pending-spend', () =>
      step(
        '51-earning-pending-spend',
        { call: 'applyOutboxInSession', gate: 'earning-pending-spend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51',
              buyer: BUYER,
              eventType: 'pending',
              sale: 500,
              payout: 25,
              current: { conversion_status: 'pending' },
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-pending-spend-buyer');
          await quests.collection.insertOne(
            questRow(SPEND, { tasks: [spendTask()] }),
          );
        },
      ));

    // A pending conversion on the friend's first order pays the inviter no
    // purchased half. The users and the quest are step 41's, where an
    // approved order pays 50.
    it('51b-earning-pending-purchase', () =>
      step(
        '51b-earning-pending-purchase',
        { call: 'applyOutboxInSession', gate: 'earning-pending-purchase' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51b',
              buyer: FRIEND,
              eventType: 'pending',
              sale: 500,
              payout: 25,
              current: { conversion_status: 'pending' },
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-pending-buy-member');
          await user(FRIEND, 'firebase-pending-buy-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    // An approved conversion with no sale (0) and a positive payout pays the
    // inviter no purchased half. The users and the quest are step 41's.
    it('51c-earning-zero-sale-purchase', () =>
      step(
        '51c-earning-zero-sale-purchase',
        { call: 'applyOutboxInSession', gate: 'earning-zero-sale-purchase' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51c',
              buyer: FRIEND,
              sale: 0,
              payout: 25,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-zero-sale-member');
          await user(FRIEND, 'firebase-zero-sale-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    // :1790-1804. The historical read counts a prior contribution only when
    // it was positive. In step 32 the conversion also has a positive row, so
    // the read finds a row with or without delta_value: {$gt: 0}. Here the
    // conversion's only contribution is a zero-delta row, beside another
    // conversion's positive row. The buyer is outside the audience and was
    // never qualified, so the order does not count toward the brand task,
    // which step 32 completes.
    it('32b-historical-contribution-zero-only', () =>
      step(
        '32b-historical-contribution-zero-only',
        { call: 'applyOutboxInSession', gate: 'historical-zero-only' },
        () => apply(conversionEvent({ id: 'C-32b', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-history-zero-buyer');
          await quests.collection.insertOne(
            questRow(BRAND_QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
              tasks: [brandTask()],
            }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(197),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-32b',
              1,
              { active_value: 0, ever_audience_qualified: false },
            ),
          );
          const contribution = {
            quest_id: BRAND_QUEST,
            task_key: 'task_brand_001',
            progress_scope_key: scope,
            source_type: 'affiliate_conversion',
            source_transition_version: 1,
          };
          await connection.collection('quest_task_contributions').insertMany([
            {
              _id: oid(198),
              ...contribution,
              source_aggregate_id: 'involve:default:C-other',
              source_event_id: 'other',
              delta_value: 1,
            },
            {
              _id: oid(199),
              ...contribution,
              source_aggregate_id: 'involve:default:C-32b',
              source_event_id: 'zero',
              delta_value: 0,
            },
          ]);
        },
      ));

    // :955-977. The start_date twin of 11b: a quest that has not started
    // yet, stored without config_revision (a sensor state, see 11b), beside a
    // live quest that pays. The quest read leaves it out by start_date. A
    // read without start_date would return it, and adoptQuestRevision would
    // try to freeze it before the in-code window check skips it; the freeze
    // never converges and the event throws. A future quest that has
    // config_revision is frozen and then skipped, which changes rows only.
    it('11c-award-future-quest-left-alone', () =>
      step(
        '11c-award-future-quest-left-alone',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'future-quest-without-config-revision',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-future-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-future-member');
          await user(FRIEND, 'firebase-future-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const future = questRow(oid(206), {
            start_date: new Date('2026-08-01T00:00:00.000Z'),
            end_date: new Date('2026-08-31T00:00:00.000Z'),
          });
          delete future.config_revision;
          await quests.collection.insertOne(future);
          await quests.collection.insertOne(questRow(QUEST));
        },
      ));

    // :2227-2229. Step 34c, except that the bonus under the historical key is
    // 20, as the joined half that wrote it recorded, while the purchased row
    // recorded 10. That key was shared with the joined half, so what this
    // row recorded bounds the take-back: it takes back 50 and 10, not the
    // joined half's 20. No writer leaves this pair (before #2819 R4 the
    // purchased half matched or wrote the shared bonus with the same amount,
    // and assertSamePointLedgerEffect compares points), so the step is a
    // sensor for the bound.
    it('34d-purchase-reversal-old-bonus-bounded', () =>
      step(
        '34d-purchase-reversal-old-bonus-bounded',
        { call: 'applyOutboxInSession', gate: 'historical-bonus-bounded' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34d',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-bounded-bonus-member');
          await user(FRIEND, 'firebase-bounded-bonus-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await quests.collection.insertOne(
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const historical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            FRIEND.toHexString(),
          )}:epoch:0`;
          const otherHistorical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            DECOY.toHexString(),
          )}:epoch:0`;
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await progress.collection.insertMany([
            progressDoc(oid(200), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 70,
              active_gogopass_bonus_points: 20,
            }),
            progressDoc(oid(201), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(202),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-34d',
              1,
            ),
          );
          await connection.collection('points').insertMany([
            {
              _id: oid(203),
              user_id: MEMBER,
              referral_id: DECOY,
              conversion_id: 0,
              point: 99,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${otherHistorical}:gogopass:v1`,
            },
            {
              _id: oid(204),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 50,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: historical,
            },
            {
              _id: oid(205),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 20,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${historical}:gogopass:v1`,
            },
          ]);
        },
      ));
  },
);
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  const names = new Set<string>(LOGGED);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        const inTransaction = event.command.autocommit === false;
        if (event.commandName === 'distinct') {
          const collection = event.command.distinct;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              op: 'distinct',
              collection,
              key: event.command.key ?? null,
              filter: wire(event.command.query ?? {}),
              inTransaction,
            });
          }
          return;
        }
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection !== 'string' || !names.has(collection))
            continue;
          const summary = row as Record<string, unknown>;
          if (event.commandName === 'find' && event.command.sort != null) {
            const sort = wire(event.command.sort);
            if (
              sort &&
              typeof sort === 'object' &&
              Object.keys(sort as object).length > 0
            ) {
              summary.sort = sort;
            }
          }
          const filter = JSON.stringify(summary.filter ?? null);
          const sort = JSON.stringify(summary.sort ?? null);
          const projection = JSON.stringify(summary.projection ?? null);
          const harnessFind =
            event.commandName === 'find' &&
            filter === '{}' &&
            (sort === '{}' || sort === 'null' || sort === '{"_id":1}') &&
            (projection === 'null' || projection === '{}');
          if (harnessFind) continue;
          seen.push({ ...summary, inTransaction });
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function rowChanges(connection: () => Connection): EffectSource {
  let before = new Map<string, string>();
  const read = async () => {
    const rows = new Map<string, string>();
    const db = connection().db!;
    for (const name of LOGGED) {
      const info = await db.listCollections({ name }).toArray();
      if (info[0]?.type === 'view') {
        rows.set(name, JSON.stringify({ unread: 'view' }));
        continue;
      }
      const listed = await db
        .collection(name)
        .find({})
        .sort({ _id: 1 })
        .toArray();
      rows.set(name, JSON.stringify(listed.map((row) => storedRow(row))));
    }
    return rows;
  };
  return {
    begin: async () => {
      before = await read();
    },
    end: async () => {
      const after = await read();
      const changes: Record<string, unknown> = {};
      for (const name of LOGGED) {
        if (before.get(name) !== after.get(name)) {
          changes[name] = JSON.parse(after.get(name) ?? '[]');
        }
      }
      return changes;
    },
  };
}
