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
import { QuestTaskProgressController } from './quest-task-progress.controller';
import { QuestTaskProgressService } from './quest-task-progress.service';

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
 * Each step pins `Types.ObjectId` `PROCESS_UNIQUE` and `index` (not a
 * constructor mock) and freezes `Date` so a replay matches. Driver commands
 * keep the filter, update and upsert flag, and whether the command ran in
 * the transaction. `lsid`, `txnNumber` and `$db` are not recorded.
 */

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
const HELD = oid(60);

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
  // Seed rows use pinned ids (twenty leading zeros). An insert that omits
  // `_id` is minted by mongod, and that id changes every process.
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
    },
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
      connection = await mongoose.createConnection(
        localMongoDatabaseUri(baseMongoUri!, database),
        { autoIndex: false, autoCreate: false, monitorCommands: true },
      );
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
      ]);
      await Promise.all([
        quests.createIndexes(),
        users.createIndexes(),
        connection.model(Point.name).createIndexes(),
        ingestions.createIndexes(),
        progress.createIndexes(),
        connection.model(QuestContribution.name).createIndexes(),
        connection.model(QuestConversionState.name).createIndexes(),
      ]);
      service = new QuestTaskProgressService(
        quests as never,
        users as never,
        connection.model(Membership.name) as never,
        connection.model(Point.name) as never,
        ingestions as never,
        progress as never,
        connection.model(QuestContribution.name) as never,
        connection.model(QuestConversionState.name) as never,
        { quoteToThb: async () => null } as never,
        { afterStage: async () => undefined } as never,
        REVENUE_CAT as never,
        connection.model(ReferralClaim.name) as never,
        (async () => V2_LINE) as never,
        connection.model(Brand.name) as never,
      );
      controller = new QuestTaskProgressController(service);
    });

    afterAll(async () => {
      expect(recorded.unreplayed()).toEqual([]);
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
        if (listed[0]?.type === 'view') await db.dropCollection(name);
        if ((await db.listCollections({ name }).toArray()).length === 0) {
          await db.createCollection(name);
        }
        await db.collection(name).deleteMany({});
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
      delete process.env.REFERRAL_V2_ENABLED;
      await resetStore();
    });

    afterEach(() => {
      jest.useRealTimers();
      delete process.env.REFERRAL_V2_ENABLED;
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
        let outcome: unknown;
        await session.withTransaction(async () => {
          outcome = await service.applyOutboxInSession(outbox, session);
        });
        return outcome;
      } finally {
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

    it('records the customer route when the member has progress and a decoy does too', async () => {
      await replay(
        '01-route-progress-found',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          run(async () => {
            await quests.collection.insertMany([
              questRow(QUEST),
              questRow(DRAFT, { publication_status: 'draft' }),
              questRow(CLOSED, { status: 'close' }),
              questRow(EXPIRED, {
                start_date: new Date('2026-01-01T00:00:00.000Z'),
                end_date: new Date('2026-01-31T00:00:00.000Z'),
              }),
            ]);
            await progress.collection.insertMany([
              {
                _id: oid(21),
                quest_id: QUEST,
                task_key: 'task_friend_referral_001',
                task_type: 'friend_referral',
                progress_scope_key: 'referrer:a:referee:b:stage:joined',
                beneficiary_user_id: MEMBER,
                referee_user_id: FRIEND,
                current_value: 1,
                target_value: 1,
                completed: true,
                active_award: true,
                award_epoch: 0,
                active_awarded_points: 100,
                cap_reached: false,
              },
              {
                _id: oid(22),
                quest_id: QUEST,
                task_key: 'task_friend_referral_001',
                task_type: 'friend_referral',
                progress_scope_key: 'referrer:decoy:referee:x:stage:joined',
                beneficiary_user_id: DECOY,
                referee_user_id: oid(23),
                current_value: 1,
                target_value: 1,
                completed: true,
                active_award: true,
                award_epoch: 0,
                active_awarded_points: 100,
                cap_reached: false,
              },
            ]);
            return controller.getCustomerProgress({
              user: { sub: MEMBER.toHexString() },
            } as never);
          }),
      );
    });

    it('records the route for a bad id and for a member with no live quest', async () => {
      await replay(
        '02-route-progress-bad-id',
        { route: 'GET /point/quest-progress', user: 'not-an-id' },
        () =>
          run(() =>
            controller.getCustomerProgress({
              user: { sub: 'not-an-id' },
            } as never),
          ),
      );
      await replay(
        '03-route-progress-empty',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          run(() =>
            controller.getCustomerProgress({
              user: { sub: MEMBER.toHexString() },
            } as never),
          ),
      );
    });

    it('records the route when the quest store is down', async () => {
      await replay(
        '04-route-progress-store-down',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          run(() =>
            controller.getCustomerProgress({
              user: { sub: MEMBER.toHexString() },
            } as never),
          ),
        async () => {
          const db = connection.db!;
          await db.dropCollection('quests');
          await db.createCollection('quests_base');
          await createFailingView(connection, 'quests_base', 'quests');
        },
      );
    });

    it('records the audience gate, eligible and not', async () => {
      await replay(
        '05-route-progress-audience',
        {
          route: 'GET /point/quest-progress',
          user: MEMBER.toHexString(),
          gate: 'membership_tiers',
        },
        () =>
          run(async () => {
            await quests.collection.insertOne(
              questRow(QUEST, {
                audience: {
                  kind: 'membership_tiers',
                  tier_ids: [TIER.toHexString()],
                },
              }),
            );
            await connection.collection('memberships').insertOne({
              _id: oid(31),
              user_id: MEMBER,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            });
            const eligible = await controller.getCustomerProgress({
              user: { sub: MEMBER.toHexString() },
            } as never);
            const hidden = await controller.getCustomerProgress({
              user: { sub: DECOY.toHexString() },
            } as never);
            return { eligible, hidden };
          }),
      );
    });

    it('records the completion snapshot, including a legacy row with no __v', async () => {
      await replay(
        '06-snapshot-found',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          run(async () => {
            await quests.collection.insertOne(questRow(QUEST));
            await progress.collection.insertOne({
              _id: oid(41),
              quest_id: QUEST,
              task_key: 'task_friend_referral_001',
              beneficiary_user_id: MEMBER,
              referee_user_id: FRIEND,
              completed: true,
              active_award: true,
              award_epoch: 0,
              active_awarded_points: 40,
            });
            return service.questCompletionSnapshot(
              QUEST.toHexString(),
              MEMBER.toHexString(),
            );
          }),
      );
      await replay(
        '07-snapshot-missing',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          run(() =>
            service.questCompletionSnapshot(
              QUEST.toHexString(),
              MEMBER.toHexString(),
            ),
          ),
      );
      await replay(
        '08-snapshot-legacy-no-version',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          run(async () => {
            await quests.collection.insertOne(questRow(QUEST));
            await progress.collection.insertOne({
              _id: oid(42),
              quest_id: QUEST,
              task_key: 'task_friend_referral_001',
              beneficiary_user_id: MEMBER,
              completed: true,
              active_award: false,
              award_epoch: 0,
              active_awarded_points: 15,
            });
            return service.questCompletionSnapshot(
              QUEST.toHexString(),
              MEMBER.toHexString(),
            );
          }),
      );
    });

    it('records a referral award, its duplicate, an expired window and a bad date', async () => {
      await replay(
        '09-award-friend-found',
        { call: 'applyOutboxInSession', source: 'account_registration' },
        () =>
          run(async () => {
            await user(MEMBER, 'firebase-member');
            await user(FRIEND, 'firebase-friend', {
              verified_phone_e164: '+66812345678',
              createdAt: FROZEN,
            });
            await quests.collection.insertOne(questRow(QUEST));
            return apply(signUp(MEMBER, FRIEND, 'signup-found'));
          }),
      );
      await replay(
        '10-award-duplicate-completed',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          prior: 'completed',
        },
        () =>
          run(async () => {
            await ingestions.collection.insertOne({
              _id: oid(51),
              source_type: 'account_registration',
              source_event_id: 'signup-done',
              status: 'completed',
              outcome: { effects: [], effect_count: 0 },
            });
            return apply(signUp(MEMBER, FRIEND, 'signup-done'));
          }),
      );
      await replay(
        '11-award-expired-window',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'expired',
        },
        () =>
          run(async () => {
            await user(MEMBER, 'firebase-member-expired');
            await quests.collection.insertOne(
              questRow(EXPIRED, {
                start_date: new Date('2026-01-01T00:00:00.000Z'),
                end_date: new Date('2026-01-31T00:00:00.000Z'),
              }),
            );
            return apply(signUp(MEMBER, FRIEND, 'signup-expired'));
          }),
      );
      await replay(
        '12-award-invalid-date',
        { call: 'applyOutboxInSession', occurred_at: 'not-a-date' },
        () =>
          run(async () => {
            const outbox = signUp(MEMBER, FRIEND, 'signup-bad-date');
            outbox.occurred_at = 'not-a-date' as unknown as Date;
            return apply(outbox);
          }),
      );
    });

    it('records the referral v2 phone gate both ways', async () => {
      await replay(
        '13-award-v2-phone-missing',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'missing',
        },
        () =>
          run(async () => {
            process.env.REFERRAL_V2_ENABLED = 'true';
            await user(MEMBER, 'firebase-v2-member');
            await user(FRIEND, 'firebase-v2-friend', { createdAt: FROZEN });
            await quests.collection.insertOne(questRow(QUEST));
            return apply(signUp(MEMBER, FRIEND, 'signup-v2-nophone'));
          }),
      );
      await replay(
        '14-award-v2-phone-present',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'present',
        },
        () =>
          run(async () => {
            process.env.REFERRAL_V2_ENABLED = 'true';
            await user(MEMBER, 'firebase-v2b-member');
            await user(FRIEND, 'firebase-v2b-friend', {
              verified_phone_e164: '+66812345678',
              createdAt: FROZEN,
            });
            await quests.collection.insertOne(questRow(QUEST));
            return apply(signUp(MEMBER, FRIEND, 'signup-v2-phone'));
          }),
      );
    });

    it('records a brand-purchase upsert and a referral with no cap', async () => {
      await replay(
        '15-award-brand-purchase-upsert',
        {
          call: 'applyOutboxInSession',
          source: 'affiliate_conversion',
          task: 'brand_purchase',
        },
        () =>
          run(async () => {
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
            return apply({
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
            });
          }),
      );
      await replay(
        '16-award-friend-cap-missing',
        { call: 'applyOutboxInSession', cap: 'missing' },
        () =>
          run(async () => {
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
            return apply(signUp(MEMBER, FRIEND, 'signup-no-cap'));
          }),
      );
    });

    it('records a partner-action award and a refused ingestion write', async () => {
      await replay(
        '17-award-partner-action',
        { call: 'applyOutboxInSession', source: 'partner_action' },
        () =>
          run(async () => {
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
            return apply({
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
            });
          }),
      );
      await replay(
        '18-award-ingestion-write-refused',
        { call: 'applyOutboxInSession', store: 'refused' },
        () => run(() => apply(signUp(MEMBER, FRIEND, 'signup-refused'))),
        async () => {
          await connection.db!.command({
            collMod: 'quest_event_ingestions',
            validator: { source_type: { $eq: 'never' } },
            validationLevel: 'strict',
            validationAction: 'error',
          });
        },
      );
    });

    it('records a merged beneficiary refusal and a full referral cap', async () => {
      await replay(
        '20-award-merged-beneficiary',
        { call: 'applyOutboxInSession', gate: 'merged' },
        () =>
          run(async () => {
            await user(DECOY, 'firebase-kept');
            await user(MEMBER, 'firebase-merged-member', {
              merged_into_user_id: DECOY,
            });
            await user(FRIEND, 'firebase-merged-friend', { createdAt: FROZEN });
            await quests.collection.insertOne(questRow(QUEST));
            return apply(signUp(MEMBER, FRIEND, 'signup-merged'));
          }),
      );
      await replay(
        '21-award-friend-cap-reached',
        { call: 'applyOutboxInSession', gate: 'cap-reached' },
        () =>
          run(async () => {
            await user(MEMBER, 'firebase-full-member');
            await user(FRIEND, 'firebase-full-held', { createdAt: FROZEN });
            await user(SECOND, 'firebase-full-next', { createdAt: FROZEN });
            await quests.collection.insertOne(
              questRow(QUEST, {
                reward_caps: {
                  max_awards_per_user: null,
                  max_referrals_per_user: 1,
                },
              }),
            );
            await progress.collection.insertOne({
              _id: HELD,
              quest_id: QUEST,
              task_key: 'task_friend_referral_001',
              task_type: 'friend_referral',
              progress_scope_key: `referrer:${MEMBER.toHexString()}:referee:${FRIEND.toHexString()}:stage:joined`,
              beneficiary_user_id: MEMBER,
              referee_user_id: FRIEND,
              completed: true,
              active_award: true,
              award_epoch: 0,
              current_value: 1,
              target_value: 1,
              config_revision: 1,
            });
            return apply(signUp(MEMBER, SECOND, 'signup-capped'));
          }),
      );
    });

    it('records the unique indexes the award writes rely on', async () => {
      await replay('19-unique-indexes', { call: 'listIndexes' }, async () => {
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
        return { ok: indexes };
      });
    });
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
