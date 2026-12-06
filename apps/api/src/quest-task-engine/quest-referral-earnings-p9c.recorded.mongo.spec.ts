import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoQuestReferralEarningsAdapter } from './quest-referral-earnings.mongo.adapter';
import { QuestReferralEarningsService } from './quest-referral-earnings.service';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

/**
 * #6403 Part 9c, PR A: the commands and answers of the admin referral
 * earnings read (`QuestReferralEarningsService.getQuestReferralEarnings`,
 * route `GET point/quest-tasks/:questId/referral-earnings`), recorded on
 * main's code before its four model calls move behind the data-access layer.
 * Part 9a left this file out because it was founder-locked; step 3 of the
 * founder unlock of 29 Nov 2026 (K3) now covers it.
 *
 * The four calls, all reads:
 * - the quest by id, its task offers populated with `countries_iso` and
 *   `countries` only, lean;
 * - the quest's friend-referral progress rows, seven projected fields, at
 *   most 5001 rows, lean;
 * - the names of the inviters and friends those rows name (`username` only),
 *   by `_id` `$in`, lean;
 * - with `REFERRAL_V2_ENABLED=true`, a start line and a referral task: the
 *   count of referred members who joined inside the window and have no
 *   verified phone.
 *
 * Each filter clause has a decoy that differs in that clause alone, so a
 * dropped clause changes the answer or the commands. Each read also has a
 * step where the store refuses it (the collection replaced by a view whose
 * pipeline divides by zero), apart from the step where nothing is found.
 * The service writes nothing; the `rows` effect shows no collection changed.
 *
 * The service is called directly with the access the controller resolves,
 * head office or a country team. Driver commands keep the filter, the
 * projection, the limit and the sort; `lsid` and `$db` are not recorded.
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

const QUEST_START = new Date('2026-10-01T00:00:00.000Z');
const QUEST_END = new Date('2026-10-31T16:59:59.999Z');
const LINE_AFTER_START = new Date('2026-10-10T00:00:00.000Z');
const LINE_BEFORE_START = new Date('2026-09-01T00:00:00.000Z');

const LOGGED = ['quests', 'offers', 'users', 'quest_task_progress'] as const;

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const QUEST = oid(1);
const OTHER_QUEST = oid(2);
const BARE_QUEST = oid(3);
const INVITER_A = oid(10);
const INVITER_B = oid(11);
const INVITER_C = oid(12);
const FRIEND_1 = oid(20);
const FRIEND_2 = oid(21);
const FRIEND_3 = oid(22);
const FRIEND_4 = oid(23);
const FRIEND_5 = oid(24);
const FRIEND_6 = oid(25);
const STRANGER = oid(29);
const OFFER_TH = oid(40);
const OFFER_VN = oid(41);
const OFFER_UNLINKED = oid(42);

const THAI_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const PHILIPPINE_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['PH'] },
  countrySet: ['PH'],
};

// The start line the provider answers in this step, and how often the service
// asked for it. Each step's prepare puts both back.
let startLine: Date | null = LINE_AFTER_START;
let startLineReads = 0;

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

function thrown(error: unknown, database: string): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const row = error as {
    name?: string;
    code?: number;
    codeName?: string;
    message?: string;
  };
  return {
    name: row.name ?? 'Error',
    code: typeof row.code === 'number' ? row.code : null,
    codeName: typeof row.codeName === 'string' ? row.codeName : null,
    message: String(row.message ?? error)
      .split(database)
      .join('<db>'),
  };
}

function referralTask(extra: Record<string, unknown> = {}) {
  return {
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    completion_rule: 'first_earning_conversion',
    points: 101,
    sort_order: 1,
    enabled: true,
    wording_en: 'Refer a friend',
    wording_th: 'Refer a friend',
    notes: '',
    ...extra,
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
    start_date: QUEST_START,
    end_date: QUEST_END,
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 10 },
    tasks: [
      {
        task_key: 'task_purchase_001',
        task_type: 'purchase',
        points: 300,
        sort_order: 0,
        enabled: true,
        offer: OFFER_TH,
      },
      referralTask(),
    ],
    ...extra,
  };
}

let progressSeq = 0x1000;

function progressRow(
  inviter: unknown,
  friend: unknown,
  stage: 'joined' | 'purchased' | 'legacy',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  progressSeq += 1;
  const scope =
    stage === 'legacy'
      ? `referral:${String(inviter)}:${String(friend)}`
      : `referral:${String(inviter)}:${String(friend)}:stage:${stage}`;
  return {
    _id: oid(progressSeq),
    quest_id: QUEST,
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    progress_scope_key: scope,
    beneficiary_user_id: inviter,
    referee_user_id: friend,
    current_value: 1,
    target_value: 1,
    completed: true,
    active_award: false,
    award_epoch: 0,
    active_awarded_points: 0,
    cap_reached: false,
    ...extra,
  };
}

describeLocalMongo(
  'quest referral earnings recorded before the data-access move (#6403 Part 9c, PR A)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_referral_earnings_p9c_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let quests: Model<Quest>;
    let users: Model<User>;
    let progress: Model<QuestTaskProgress>;
    let offers: Model<Offer>;
    let service: QuestReferralEarningsService;
    let serviceWithoutLine: QuestReferralEarningsService;

    const recorded = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/quest-referral-earnings-p9c`,
      {
        effects: {
          commands: commandLog(() => connection),
          rows: rowChanges(() => connection),
          startLineReads: startLineReadLog(),
        },
      },
    );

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
      progress = connection.model(
        QuestTaskProgress.name,
        QuestTaskProgressSchema,
      );
      offers = connection.model(Offer.name, OfferSchema);
      await Promise.all([
        quests.createCollection(),
        users.createCollection(),
        progress.createCollection(),
        offers.createCollection(),
      ]);
      await Promise.all([
        quests.createIndexes(),
        users.createIndexes(),
        progress.createIndexes(),
      ]);
      service = new QuestReferralEarningsService(
        new MongoQuestReferralEarningsAdapter(quests, users, progress),
        async () => {
          startLineReads += 1;
          return startLine;
        },
      );
      serviceWithoutLine = new QuestReferralEarningsService(
        new MongoQuestReferralEarningsAdapter(quests, users, progress),
      );
    });

    afterAll(async () => {
      checkEveryStepReplayed(
        recorded.unreplayed(),
        `${__dirname}/../test-support/recorded/quest-referral-earnings-p9c`,
        jestRunFilter(),
      );
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function resetStore(): Promise<void> {
      const db = connection.db!;
      for (const name of LOGGED) {
        const listed = await db.listCollections({ name }).toArray();
        const wasView = listed[0]?.type === 'view';
        if (wasView) await db.dropCollection(name);
        if ((await db.listCollections({ name }).toArray()).length === 0) {
          await db.createCollection(name);
          // A refusal step turns a collection into a failing view. Put its
          // indexes back, so a step after it runs on the store beforeAll built.
          if (wasView && name === 'quests') await quests.createIndexes();
          if (wasView && name === 'users') await users.createIndexes();
          if (wasView && name === 'quest_task_progress') {
            await progress.createIndexes();
          }
        }
        await db.collection(name).deleteMany({});
      }
      for (const name of LOGGED) {
        const base = `${name}_base`;
        if ((await db.listCollections({ name: base }).toArray()).length) {
          await db.dropCollection(base);
        }
      }
    }

    /** Replace `name` with a view whose every read fails, over one row. */
    async function refuseReads(name: (typeof LOGGED)[number]) {
      const db = connection.db!;
      await db.collection(`${name}_base`).insertOne({ _id: oid(9999) });
      await db.dropCollection(name);
      await createFailingView(connection, `${name}_base`, name);
    }

    function step(
      name: string,
      call: Record<string, unknown>,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
    ) {
      return recorded(
        name,
        { method: 'getQuestReferralEarnings', ...call },
        async () => {
          try {
            return { ok: await body() };
          } catch (error) {
            return { threw: thrown(error, database) };
          }
        },
        async () => {
          await resetStore();
          restoreEnv();
          delete process.env.REFERRAL_V2_ENABLED;
          startLine = LINE_AFTER_START;
          progressSeq = 0x1000;
          if (seed) await seed();
          // Reads made while seeding are not the step's.
          startLineReads = 0;
        },
      );
    }

    afterEach(() => {
      restoreEnv();
    });

    async function seedOffers(): Promise<void> {
      await offers.collection.insertMany([
        {
          _id: OFFER_TH,
          offer_id: 9001,
          countries_iso: ['TH'],
          countries: 'Thailand',
          name: 'Thai shop',
        },
        {
          _id: OFFER_VN,
          offer_id: 9002,
          countries_iso: ['VN'],
          countries: 'Vietnam',
          name: 'Vietnam shop',
        },
        {
          _id: OFFER_UNLINKED,
          offer_id: 9003,
          countries_iso: ['PH'],
          countries: 'Philippines',
          name: 'Unlinked shop',
        },
      ]);
    }

    /** The quest, a second quest, and the offers its tasks link. */
    async function seedQuests(
      quest: Record<string, unknown> = {},
    ): Promise<void> {
      await seedOffers();
      await quests.collection.insertMany([
        questRow(OTHER_QUEST, {
          tasks: [referralTask({ points: 999 })],
        }),
        questRow(QUEST, quest),
      ]);
    }

    /**
     * Who earned what in the quest, each half state once, and one decoy for
     * each clause of the progress read: another quest, the quest id stored
     * as text, and another task type, each naming a stranger.
     */
    async function seedProgress(): Promise<void> {
      await progress.collection.insertMany([
        progressRow(INVITER_A, FRIEND_1, 'joined', {
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 50,
        }),
        progressRow(INVITER_A, FRIEND_1, 'purchased', {
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 51,
        }),
        progressRow(INVITER_A, FRIEND_2, 'joined', {
          award_epoch: 1,
          active_awarded_points: 50,
        }),
        progressRow(INVITER_B, FRIEND_3, 'joined', {
          completed: false,
          cap_reached: true,
          cap_reason: 'max_referrals_per_user',
        }),
        progressRow(INVITER_B, FRIEND_4, 'joined', {
          completed: false,
          cap_reason: 'max_referrals_per_user_missing',
        }),
        progressRow(INVITER_B, FRIEND_5, 'purchased', { completed: false }),
        // A row from before the halves split names no stage: the joined half.
        progressRow(INVITER_C, FRIEND_6, 'legacy', {
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 30,
        }),
        progressRow(STRANGER, FRIEND_1, 'joined', {
          quest_id: OTHER_QUEST,
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 500,
        }),
        progressRow(STRANGER, FRIEND_2, 'joined', {
          quest_id: QUEST.toHexString(),
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 600,
        }),
        progressRow(STRANGER, FRIEND_3, 'joined', {
          task_key: 'task_purchase_001',
          task_type: 'purchase',
          active_award: true,
          award_epoch: 1,
          active_awarded_points: 700,
        }),
      ]);
    }

    /** Names: trimmed, blank and missing; a stranger the read must not ask for. */
    async function seedNames(): Promise<void> {
      await users.collection.insertMany([
        { _id: INVITER_A, id_firebase: 'fb-inviter-a', username: '  alice  ' },
        { _id: INVITER_B, id_firebase: 'fb-inviter-b' },
        { _id: INVITER_C, id_firebase: 'fb-inviter-c', username: 'carol' },
        { _id: FRIEND_1, id_firebase: 'fb-friend-1', username: 'bob' },
        { _id: FRIEND_2, id_firebase: 'fb-friend-2', username: '   ' },
        { _id: FRIEND_3, id_firebase: 'fb-friend-3', username: 'dave' },
        { _id: FRIEND_4, id_firebase: 'fb-friend-4', username: 7 },
        { _id: FRIEND_6, id_firebase: 'fb-friend-6', username: 'frank' },
        { _id: STRANGER, id_firebase: 'fb-stranger', username: 'stranger' },
      ]);
    }

    /**
     * Referred members for the awaiting-phone count. Two count, at the two
     * window edges when the window opens at `from`; each other row differs
     * from a counted one in one clause.
     */
    async function seedReferredMembers(from: Date): Promise<void> {
      await users.collection.insertMany([
        {
          _id: oid(100),
          id_firebase: 'fb-r-from',
          referred_by: 'INVITE1',
          createdAt: from,
        },
        {
          _id: oid(101),
          id_firebase: 'fb-r-end',
          referred_by: 'INVITE1',
          createdAt: QUEST_END,
        },
        {
          _id: oid(102),
          id_firebase: 'fb-r-unreferred',
          createdAt: from,
        },
        {
          _id: oid(103),
          id_firebase: 'fb-r-null',
          referred_by: null,
          createdAt: from,
        },
        {
          _id: oid(104),
          id_firebase: 'fb-r-empty',
          referred_by: '',
          createdAt: from,
        },
        {
          _id: oid(105),
          id_firebase: 'fb-r-early',
          referred_by: 'INVITE1',
          createdAt: new Date(from.getTime() - 1),
        },
        {
          _id: oid(106),
          id_firebase: 'fb-r-late',
          referred_by: 'INVITE1',
          createdAt: new Date(QUEST_END.getTime() + 1),
        },
        {
          _id: oid(107),
          id_firebase: 'fb-r-verified',
          referred_by: 'INVITE1',
          createdAt: from,
          verified_phone_e164: '+66800000107',
        },
        {
          _id: oid(108),
          id_firebase: 'fb-r-between-lines',
          referred_by: 'INVITE1',
          createdAt: new Date('2026-10-05T00:00:00.000Z'),
        },
      ]);
    }

    const HQ = { scope: { kind: 'hq' }, countrySet: 'all' } as AdminGeoAccess;

    it('01-invalid-quest-id-reads-nothing', () =>
      step('01-invalid-quest-id-reads-nothing', { questId: 'not-an-id' }, () =>
        service.getQuestReferralEarnings('not-an-id', HQ),
      ));

    it('02-missing-quest-is-not-found', () =>
      step(
        '02-missing-quest-is-not-found',
        { questId: BARE_QUEST.toHexString() },
        () => service.getQuestReferralEarnings(BARE_QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedProgress();
        },
      ));

    it('03-quest-store-refuses-the-read', () =>
      step(
        '03-quest-store-refuses-the-read',
        { questId: QUEST.toHexString(), store: 'quests refuse reads' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedOffers();
          await seedProgress();
          await refuseReads('quests');
        },
      ));

    it('04-head-office-report-switch-off', () =>
      step(
        '04-head-office-report-switch-off',
        { questId: QUEST.toHexString(), access: 'hq', switch: 'unset' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('05-default-access-is-head-office', () =>
      step(
        '05-default-access-is-head-office',
        { questId: QUEST.toHexString(), access: 'default' },
        () => service.getQuestReferralEarnings(QUEST.toHexString()),
        async () => {
          await seedQuests({ tasks: [referralTask()] });
          await seedProgress();
          await seedNames();
        },
      ));

    it('06-country-team-sees-a-quest-in-its-market', () =>
      step(
        '06-country-team-sees-a-quest-in-its-market',
        { questId: QUEST.toHexString(), access: 'country TH' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), THAI_TEAM),
        async () => {
          await seedQuests({
            tasks: [
              {
                task_key: 'task_purchase_vn',
                task_type: 'purchase',
                points: 10,
                sort_order: 5,
                enabled: true,
                offer: OFFER_VN,
              },
              {
                task_key: 'task_purchase_001',
                task_type: 'purchase',
                points: 300,
                sort_order: 0,
                enabled: true,
                offer: OFFER_TH,
              },
              referralTask(),
            ],
          });
          await seedProgress();
          await seedNames();
        },
      ));

    it('07-country-team-refused-outside-its-market', () =>
      step(
        '07-country-team-refused-outside-its-market',
        { questId: QUEST.toHexString(), access: 'country PH' },
        () =>
          service.getQuestReferralEarnings(
            QUEST.toHexString(),
            PHILIPPINE_TEAM,
          ),
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
        },
      ));

    it('08-country-team-refused-a-quest-with-no-offer', () =>
      step(
        '08-country-team-refused-a-quest-with-no-offer',
        { questId: QUEST.toHexString(), access: 'country TH' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), THAI_TEAM),
        async () => {
          await seedQuests({ tasks: [referralTask()] });
          await seedProgress();
        },
      ));

    it('09-country-team-refused-when-the-linked-offer-is-gone', () =>
      step(
        '09-country-team-refused-when-the-linked-offer-is-gone',
        { questId: QUEST.toHexString(), access: 'country TH' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), THAI_TEAM),
        async () => {
          await seedQuests({
            tasks: [
              {
                task_key: 'task_purchase_gone',
                task_type: 'purchase',
                points: 300,
                sort_order: 0,
                enabled: true,
                offer: oid(49),
              },
              referralTask(),
            ],
          });
          await seedProgress();
        },
      ));

    it('10-the-first-enabled-referral-task-by-sort-order-sets-the-rules', () =>
      step(
        '10-the-first-enabled-referral-task-by-sort-order-sets-the-rules',
        { questId: QUEST.toHexString(), access: 'hq' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests({
            reward_caps: { max_referrals_per_user: 3 },
            tasks: [
              referralTask({
                task_key: 'task_friend_referral_003',
                completion_rule: 'first_earning_conversion',
                points: 55,
                sort_order: 3,
              }),
              referralTask({
                task_key: 'task_friend_referral_000',
                points: 999,
                sort_order: 0,
                enabled: false,
              }),
              referralTask({
                task_key: 'task_friend_referral_002',
                completion_rule: 'account_created',
                points: 40,
                sort_order: 2,
              }),
            ],
          });
          await seedProgress();
          await seedNames();
        },
      ));

    it('11-unreadable-task-rules-fall-back', () =>
      step(
        '11-unreadable-task-rules-fall-back',
        { questId: QUEST.toHexString(), access: 'hq' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests({
            reward_caps: { max_referrals_per_user: 0 },
            tasks: [
              referralTask({ completion_rule: 'on_signup', points: 12.5 }),
            ],
          });
          await seedProgress();
          await seedNames();
        },
      ));

    it('12-no-referral-task-with-the-switch-on-counts-nothing', () =>
      step(
        '12-no-referral-task-with-the-switch-on-counts-nothing',
        { questId: QUEST.toHexString(), access: 'hq', switch: 'true' },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests({
            reward_caps: {},
            tasks: [
              {
                task_key: 'task_purchase_001',
                task_type: 'purchase',
                points: 300,
                sort_order: 0,
                enabled: true,
                offer: OFFER_TH,
              },
              referralTask({ enabled: false }),
            ],
          });
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('13-switch-on-counts-friends-awaiting-a-phone-from-the-line', () =>
      step(
        '13-switch-on-counts-friends-awaiting-a-phone-from-the-line',
        {
          questId: QUEST.toHexString(),
          access: 'hq',
          switch: 'true',
          startLine: LINE_AFTER_START.toISOString(),
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('14-switch-on-counts-from-the-quest-start-after-an-earlier-line', () =>
      step(
        '14-switch-on-counts-from-the-quest-start-after-an-earlier-line',
        {
          questId: QUEST.toHexString(),
          access: 'hq',
          switch: 'true',
          startLine: LINE_BEFORE_START.toISOString(),
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          startLine = LINE_BEFORE_START;
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(QUEST_START);
        },
      ));

    it('15-switch-on-before-the-line-is-drawn-counts-nothing', () =>
      step(
        '15-switch-on-before-the-line-is-drawn-counts-nothing',
        {
          questId: QUEST.toHexString(),
          access: 'hq',
          switch: 'true',
          startLine: null,
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          startLine = null;
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('16-switch-on-with-no-line-provider-counts-nothing', () =>
      step(
        '16-switch-on-with-no-line-provider-counts-nothing',
        {
          questId: QUEST.toHexString(),
          access: 'hq',
          switch: 'true',
          provider: 'none',
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          return serviceWithoutLine.getQuestReferralEarnings(
            QUEST.toHexString(),
            HQ,
          );
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('17-a-switch-that-is-not-the-literal-true-stays-off', () =>
      step(
        '17-a-switch-that-is-not-the-literal-true-stays-off',
        { questId: QUEST.toHexString(), access: 'hq', switch: 'TRUE' },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'TRUE';
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
          await seedReferredMembers(LINE_AFTER_START);
        },
      ));

    it('18-no-progress-rows-read-no-names', () =>
      step(
        '18-no-progress-rows-read-no-names',
        { questId: QUEST.toHexString(), access: 'hq' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedNames();
          // Rows of other quests and task types exist; none is this quest's.
          await progress.collection.insertMany([
            progressRow(STRANGER, FRIEND_1, 'joined', {
              quest_id: OTHER_QUEST,
            }),
            progressRow(STRANGER, FRIEND_2, 'joined', {
              task_key: 'task_purchase_001',
              task_type: 'purchase',
            }),
          ]);
        },
      ));

    it('19-ids-that-are-not-object-ids-are-not-asked-for', () =>
      step(
        '19-ids-that-are-not-object-ids-are-not-asked-for',
        { questId: QUEST.toHexString(), access: 'hq' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedNames();
          await progress.collection.insertMany([
            progressRow(INVITER_A, 'legacy-friend-1', 'joined', {
              active_award: true,
              award_epoch: 1,
              active_awarded_points: 50,
            }),
            progressRow(INVITER_C.toHexString(), FRIEND_1, 'joined', {
              active_award: true,
              award_epoch: 1,
              active_awarded_points: 20,
            }),
            progressRow(null, FRIEND_3, 'joined', {
              active_award: true,
              award_epoch: 1,
              active_awarded_points: 80,
            }),
          ]);
        },
      ));

    it('20-exactly-5000-rows-are-not-truncated', () =>
      step(
        '20-exactly-5000-rows-are-not-truncated',
        { questId: QUEST.toHexString(), access: 'hq', rows: 5000 },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedNames();
          await progress.collection.insertMany(sameHalfRows(5000));
        },
      ));

    it('21-the-5001st-row-marks-the-report-truncated', () =>
      step(
        '21-the-5001st-row-marks-the-report-truncated',
        { questId: QUEST.toHexString(), access: 'hq', rows: 5001 },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedNames();
          await progress.collection.insertMany(sameHalfRows(5001));
        },
      ));

    it('22-progress-store-refuses-the-read', () =>
      step(
        '22-progress-store-refuses-the-read',
        { questId: QUEST.toHexString(), store: 'progress refuses reads' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedNames();
          await refuseReads('quest_task_progress');
        },
      ));

    it('23-user-store-refuses-the-name-read', () =>
      step(
        '23-user-store-refuses-the-name-read',
        { questId: QUEST.toHexString(), store: 'users refuse reads' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests();
          await seedProgress();
          await refuseReads('users');
        },
      ));

    it('24-user-store-refuses-the-awaiting-phone-count', () =>
      step(
        '24-user-store-refuses-the-awaiting-phone-count',
        {
          questId: QUEST.toHexString(),
          store: 'users refuse reads',
          switch: 'true',
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          return service.getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          // No progress rows, so the name read is skipped and the count is
          // the first users read.
          await seedQuests();
          await refuseReads('users');
        },
      ));

    it('25-the-line-provider-failing-stops-the-report', () =>
      step(
        '25-the-line-provider-failing-stops-the-report',
        {
          questId: QUEST.toHexString(),
          access: 'hq',
          switch: 'true',
          startLine: 'provider rejects',
        },
        () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          return new QuestReferralEarningsService(
            new MongoQuestReferralEarningsAdapter(quests, users, progress),
            async () => {
              startLineReads += 1;
              throw new Error('start line store down');
            },
          ).getQuestReferralEarnings(QUEST.toHexString(), HQ);
        },
        async () => {
          await seedQuests();
          await seedProgress();
          await seedNames();
        },
      ));

    // The three reads are lean, so a stored value the schema would cast is
    // read as stored: the text cap is no cap, the text `false` is not false,
    // the text `true` is not an active award, and a numeric name is no name.
    // A hydrated read would cast each one and answer differently.
    it('26-stored-values-the-schema-would-cast-are-read-as-stored', () =>
      step(
        '26-stored-values-the-schema-would-cast-are-read-as-stored',
        { questId: QUEST.toHexString(), access: 'hq' },
        () => service.getQuestReferralEarnings(QUEST.toHexString(), HQ),
        async () => {
          await seedQuests({
            reward_caps: { max_referrals_per_user: '5' },
            tasks: [
              referralTask({
                task_key: 'task_friend_referral_000',
                completion_rule: 'account_created',
                points: 60,
                sort_order: 0,
                enabled: 'false',
              }),
              referralTask(),
            ],
          });
          await seedNames();
          await progress.collection.insertMany([
            progressRow(INVITER_A, FRIEND_1, 'joined', {
              active_award: 'true',
              award_epoch: '1',
              active_awarded_points: '40',
            }),
            progressRow(INVITER_C, FRIEND_4, 'joined', {
              active_award: true,
              award_epoch: 1,
              active_awarded_points: 25,
            }),
          ]);
        },
      ));
  },
);

/**
 * `count` rows of one inviter's one friend, the same paid joined half each,
 * so the answer is the same whichever rows the limit keeps.
 */
function sameHalfRows(count: number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < count; index += 1) {
    rows.push({
      _id: oid(0x100000 + index),
      quest_id: QUEST,
      task_key: 'task_friend_referral_001',
      task_type: 'friend_referral',
      progress_scope_key: `referral:bulk:${index}:stage:joined`,
      beneficiary_user_id: INVITER_A,
      referee_user_id: FRIEND_1,
      current_value: 1,
      target_value: 1,
      completed: true,
      active_award: true,
      award_epoch: 1,
      active_awarded_points: 7,
      cap_reached: false,
    });
  }
  return rows;
}

/** How often the service asked for the start line during one step. */
function startLineReadLog(): EffectSource {
  return {
    begin() {
      startLineReads = 0;
    },
    end() {
      return startLineReads;
    },
  };
}

/** The comment the row snapshot sends, so the command log can leave it out. */
const ROW_SNAPSHOT = 'p9c-row-snapshot';

/**
 * Commands against the four collections, in the order the driver started
 * them. Only the row snapshot of `rowChanges`, which carries the
 * `ROW_SNAPSHOT` comment, is left out; every read the service sends, an
 * unprojected one included, is kept.
 */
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
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const summary = row as Record<string, unknown>;
          const collection = summary.collection;
          if (typeof collection !== 'string' || !names.has(collection)) {
            continue;
          }
          if (event.command.comment === ROW_SNAPSHOT) continue;
          seen.push(summary);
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

/** Collections whose rows changed during the step; the read changes none. */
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
        .find({}, { comment: ROW_SNAPSHOT })
        .sort({ _id: 1 })
        .toArray();
      rows.set(name, JSON.stringify(listed.map((row) => plain(row))));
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
