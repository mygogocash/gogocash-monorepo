import path from 'node:path';

import { Logger, Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { convertToTHB } from 'src/utils/helper';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { PointController } from './point.controller';
import { PointService } from './point.service';
import { POINT_LEDGER_READ_PORT_PROVIDER } from './point-ledger-read.mongo.adapter';
import { POINT_STORE_PORT_PROVIDER } from './point-store.mongo.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestMediaWriteService } from './quest-media-write.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { Point, PointSchema } from './schemas/point.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from './schemas/social-reward.schema';
import { TasksService } from './tasksService';

/**
 * #6403 Part 11, PR A (slice 3, plan id 11r-3): the quest rank lists of
 * `point/point.service.ts`, recorded on main before their calls move behind
 * the data-access layer. Nothing here changes production code.
 *
 * The call sites, by method (line numbers on main 760cec5cb):
 * - `getQuestRankList` (1422 Conversion aggregate, 1446 User findOne per
 *   member, 1449 Conversion find per member), reached by the admin route
 *   `GET /point/quest-list/:startDate/:endDate`;
 * - `getMyQuestRankList` (1545 User findOne), which no route reaches (the
 *   controller's call is commented out): service-call steps;
 * - `getQuestRankListOfPoint` (1626 referral, 1667 purchase and 1765 social
 *   Point aggregates), reached through the range board by
 *   `GET /point/my-quest-list/...` and the public `GET /point/check-points/...`;
 *   its member filter no route sends: service-call steps;
 * - `getMyQuestRankListOfPoint` (2087 User findOne), `my-quest-list`;
 * - `getTaskV2QuestRankListOfPoint` (2148 Point aggregate), reached when the
 *   quest covering the range scores on task_v2; with a member id only by a
 *   service call.
 *
 * The covering-quest read and the extra-point offer read the rank list makes
 * first are slice 2's (`point-quest-admin-reads`); here they run as they are,
 * so their commands appear in the log too.
 *
 * STAND-INS: the scoring read (`QuestProvisionalScoreReadService`) decides
 * whether a board comes from the live projection, and `convertToTHB` of
 * `utils/helper` (the USD rate the legacy board reads over the network)
 * answers a fixed synthetic rate; both log their calls.
 *
 * ORDER. Mongo does not fix the order of `$group` output or of `$addToSet`
 * arrays. So every board seeded here has distinct totals (or a tie the
 * service breaks by member id), and a member whose whole row a step answers
 * has one purchase and one merchant. `getQuestRankList` reads each listed
 * member in one `Promise.all`: every member's User read starts before any
 * answer comes back, and each member's Conversion read starts when its User
 * read answers, so with two members or more the commands go out in no fixed
 * order. Those steps (`memberReadsTogether`) record the kinds of command in
 * the order sent (`sent`) and the commands themselves sorted by JSON text
 * (`commands`); step 01a, with one member, pins the whole order.
 *
 * Every step starts from its own fixture: each collection the slice touches
 * is emptied and seeded again, and the service's range-board cache is
 * emptied, so a step never depends on the steps before it. Fixtures are
 * written and row changes are read through a second connection that does not
 * monitor commands, so a step's `commands` hold only what the service sent.
 * These reads write nothing; `rows` lists any collection whose rows a step
 * changed (none).
 *
 * The harness pieces come from slice 1 (`point-service.recorded.mongo.spec.ts`)
 * by way of slice 2, copied rather than shared so the slices stay
 * independent: the quiet second connection, `wire`, the extended command
 * summary, the error log and the failing-view fault. Slice 1's `scrub`,
 * `sortedKeys` and pinned ObjectId counter are left out: these reads mint no
 * id and their answers keep the store's key order.
 */

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return { ...actual, convertToTHB: jest.fn() };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Every collection the slice reads. */
const COLLECTIONS = [
  'quests',
  'offers',
  'users',
  'points',
  'conversions',
] as const;

type CollectionName = (typeof COLLECTIONS)[number];
type Fixture = Partial<Record<CollectionName, Record<string, unknown>[]>>;

const oid = (suffix: string) =>
  new Types.ObjectId(`64030d${suffix.padStart(18, '0')}`);
const at = (iso: string) => new Date(iso);

/** `row` without `key`: the driver would store an undefined field as null. */
function without<T extends Record<string, unknown>>(row: T, key: string): T {
  const copy: Record<string, unknown> = { ...row };
  delete copy[key];
  return copy as T;
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

const U1 = oid('201');
const U2 = oid('202');
const U3 = oid('203');
const U4 = oid('204');
const U5 = oid('205');
const U6 = oid('206');
/** Has purchases and ledger rows, but no member row. */
const GONE = oid('298');
const UNKNOWN_MEMBER = oid('299');

function member(
  id: Types.ObjectId,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: id,
    id_firebase: `fb-${name}`,
    username: name,
    email: `${name}@gogocash.test`,
    mobile: '',
    country: 'TH',
    market: 'TH',
    disabled: false,
    createdAt: at('2026-10-01T03:00:00.000Z'),
    ...extra,
  };
}

const MEMBERS = [
  member(U1, 'member.one'),
  member(U2, 'member.two', { country: 'VN', market: 'VN' }),
  member(U3, 'member.three'),
  member(U4, 'member.four'),
  member(U5, 'member.five'),
  member(U6, 'member.six'),
];

const memberCaller = (id: Types.ObjectId | string) => ({
  sub: typeof id === 'string' ? id : id.toHexString(),
});
const HQ = RECORDED_HQ_ADMIN;
const THAILAND_TEAM = {
  ...RECORDED_HQ_ADMIN,
  role: 'viewer',
  scope: { kind: 'country', countryCodes: ['TH'] },
};
const NO_COUNTRY_TEAM = {
  ...RECORDED_HQ_ADMIN,
  role: 'viewer',
  scope: { kind: 'country', countryCodes: [] },
};
const PUBLIC = {};

const NOVEMBER = ['2026-11-01', '2026-11-30'] as const;

// ---------------------------------------------------------------------------
// The sale-value board (getQuestRankList): approved conversions by member
// ---------------------------------------------------------------------------

function sale(
  n: number,
  userId: Types.ObjectId,
  amount: number,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 8000 + n,
    user_id: userId,
    aff_sub1: `user_id:${userId.toHexString()}`,
    offer_name: 'Programme 1 - CPS',
    merchant_id: 301,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: amount,
    market: 'TH',
    datetime_conversion: at('2026-11-05T03:00:00.000Z'),
    createdAt: at('2026-11-05T03:00:00.000Z'),
    ...extra,
  };
}

/** U1: two Thai sales, one paid, and a Vietnamese one; decoys around them. */
const U1_SALES = [
  sale(1, U1, 1000),
  sale(2, U1, 250.5, {
    conversion_status: 'paid',
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  sale(3, U1, 120, { market: 'VN' }),
  // Out of the range, and pending: in no total.
  sale(4, U1, 900, { datetime_conversion: at('2026-10-20T03:00:00.000Z') }),
  sale(5, U1, 900, { conversion_status: 'pending' }),
];

/** U2: a USD sale priced by the rate, and a THB one, both in Vietnam. */
const U2_SALES = [
  sale(11, U2, 20, { currency: 'USD', market: 'VN' }),
  sale(12, U2, 100, { market: 'VN' }),
];

/**
 * U3: one listed sale. Its member read also counts a legacy row with no
 * user_id (aff_sub1 only) and a row whose status is approved in another
 * spelling; neither would list U3 alone. A VND row is logged and left out.
 */
const U3_SALES = [
  sale(21, U3, 300),
  without(sale(22, U3, 60), 'user_id'),
  sale(23, U3, 40, { conversion_status: ' Approved ' }),
  sale(24, U3, 500, { currency: 'VND' }),
];

/** A member with sales and no member row: listed with no name. */
const GONE_SALES = [sale(31, GONE, 50)];

/**
 * U4 is on no board: each row misses one clause of the list's filter. The
 * last is approved in another spelling, which the list's exact match skips.
 */
const U4_DECOYS = [
  sale(41, U4, 700, { conversion_status: 'pending' }),
  sale(42, U4, 700, { datetime_conversion: at('2026-10-31T16:59:59.000Z') }),
  // After `new Date('2026-11-30')`, midnight UTC: the last day is cut short.
  sale(43, U4, 700, { datetime_conversion: at('2026-11-30T10:00:00.000Z') }),
  without(sale(44, U4, 700), 'user_id'),
  sale(45, U4, 700, { conversion_status: 'APPROVED' }),
];

const SALES = [
  ...U1_SALES,
  ...U2_SALES,
  ...U3_SALES,
  ...GONE_SALES,
  ...U4_DECOYS,
];

/**
 * An approved, listed sale with no aff_sub1: its group's member id reads as
 * '', which is not an ObjectId. Seeded alone, so no other member read is in
 * flight when the request fails.
 */
const SALE_WITHOUT_AFF_SUB1 = without(sale(51, U6, 10), 'aff_sub1');

// ---------------------------------------------------------------------------
// The points board (getQuestRankListOfPoint): quests, offers and the ledger
// ---------------------------------------------------------------------------

/** November 2026 in Bangkok. */
const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

function offer(n: number, extra: Record<string, unknown> = {}) {
  return {
    _id: oid(`3${String(n).padStart(2, '0')}`),
    offer_id: 1300 + n,
    merchant_id: 300 + n,
    offer_name: `Programme ${n} - CPS`,
    offer_name_display: `Recorded shop ${n}`,
    tracking_link: `https://track.gogocash.test/o/${n}`,
    extra_point: 1,
    status: 'active',
    disabled: false,
    countries_iso: ['TH'],
    countries: 'TH',
    ...extra,
  };
}

/** Shop 1 pays 25 extra unless a quest task prices it; shop 2 pays 30. */
const OFFERS = [
  offer(1, { extra_point: 25 }),
  offer(2, { extra_point: 30 }),
  offer(3, { extra_point: 1 }),
];

function quest(suffix: string, extra: Record<string, unknown> = {}) {
  return {
    _id: oid(`1${suffix}`),
    name: `Recorded quest ${suffix}`,
    quest_type: 'ggq',
    status: 'open',
    publication_status: 'published',
    reward_model: 'legacy_v1',
    start_date: NOV_START,
    end_date: NOV_END,
    rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
    tasks: [],
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

/** The legacy GGQ covering November; its task prices shop 1 at 40. */
const LEGACY_GGQ = quest('01', {
  name: 'November GGQ',
  tasks: [
    {
      task_key: 't-shop-1',
      task_type: 'brand_purchase',
      offer: OFFERS[0]._id,
      offer_id: OFFERS[0].offer_id,
      merchant_id: OFFERS[0].merchant_id,
      points: 40,
      sort_order: 1,
      enabled: true,
    },
  ],
});

/** A task_v2 GGQ covering November, with its own ledger. */
const TASK_GGQ = quest('02', {
  name: 'November task GGQ',
  reward_model: 'task_v2',
});
const TASK_GGQ_ID = TASK_GGQ._id.toHexString();

function ledgerRow(
  suffix: string,
  userId: Types.ObjectId,
  type: string,
  point: number,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`5${suffix}`),
    user_id: userId,
    type,
    point,
    conversion_id: null,
    action: 'purchase',
    createdAt: at('2026-11-03T03:00:00.000Z'),
    updatedAt: at('2026-11-03T03:00:00.000Z'),
    ...extra,
  };
}

function purchase(
  conversionId: number,
  merchantId: number,
  when = '2026-11-05T03:00:00.000Z',
) {
  return {
    _id: oid(`7${String(conversionId - 9000).padStart(2, '0')}`),
    conversion_id: conversionId,
    merchant_id: merchantId,
    offer_name: `Programme ${merchantId - 300} - CPS`,
    conversion_status: 'approved',
    currency: 'THB',
    datetime_conversion: at(when),
    createdAt: at(when),
  };
}

/** The purchases the ledger's credits name, by conversion_id. */
const PURCHASES = [
  purchase(9001, 301),
  purchase(9002, 302),
  purchase(9003, 302, '2026-11-12T03:00:00.000Z'),
  purchase(9004, 303),
  purchase(9005, 301),
  purchase(9006, 301, '2026-10-20T03:00:00.000Z'),
  purchase(9007, 301, '2026-11-30T10:00:00.000Z'),
  purchase(9008, 302),
];

/** U2's second credit: a step whose answer holds U2's whole row drops it. */
const U2_SECOND_CREDIT = ledgerRow('03', U2, 'add', 30, {
  conversion_id: 9003,
});

/**
 * Expected board: U1 280 + 40 for shop 1 = 320, over 300 so + 50 = 370;
 * U2 180 + 30 for shop 2 + 10 referral = 220; U3 100 + 15 social = 115;
 * U5 60 referral + 20 social = 80 and U6 80 social, a tie U5 wins by id.
 */
const LEDGER = [
  // Purchase credits.
  ledgerRow('01', U1, 'add', 280, { conversion_id: 9001 }),
  ledgerRow('02', U2, 'add', 150, { conversion_id: 9002 }),
  U2_SECOND_CREDIT,
  ledgerRow('04', U3, 'add', 100, { conversion_id: 9004 }),
  // Referral credits.
  ledgerRow('11', U2, 'add', 10, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('12', U5, 'add', 60, {
    action: 'referral',
    createdAt: at('2026-11-08T03:00:00.000Z'),
  }),
  // Social rewards, counted by when they were last updated.
  ledgerRow('21', U3, 'add', 15, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('22', U5, 'add', 20, {
    action: 'reward_quest_social_tiktok',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('23', U6, 'add', 80, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  // U4 is on no board: each row misses one clause.
  ledgerRow('31', U4, 'remove', 500, { conversion_id: 9005 }),
  ledgerRow('32', U4, 'add', 500, {
    conversion_id: 9005,
    action: 'purchase_balance_only',
  }),
  // A task_v2 award (of a quest not seeded here) keeps conversion_id 0,
  // which names no purchase.
  ledgerRow('33', U4, 'add', 500, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: `quest:${oid('199').toHexString()}:task:t1:user:${U4.toHexString()}`,
  }),
  ledgerRow('34', U4, 'add', 500, { conversion_id: 9006 }),
  ledgerRow('35', U4, 'add', 500, { conversion_id: 9007 }),
  ledgerRow('36', U4, 'add', 500, {
    action: 'referral',
    createdAt: at('2026-10-20T03:00:00.000Z'),
  }),
  ledgerRow('37', U4, 'remove', 500, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('38', U4, 'add', 500, {
    action: 'x_reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
  ledgerRow('39', U4, 'add', 500, {
    action: 'reward_quest_social',
    updatedAt: at('2026-10-20T03:00:00.000Z'),
  }),
  // No member row: every aggregate's member lookup drops these.
  ledgerRow('41', GONE, 'add', 500, { conversion_id: 9008 }),
  ledgerRow('42', GONE, 'add', 500, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  ledgerRow('43', GONE, 'add', 500, {
    action: 'reward_quest_social',
    updatedAt: at('2026-11-09T03:00:00.000Z'),
  }),
];

const taskKey = (task: string, who: string, id: string) =>
  `quest:${TASK_GGQ_ID}:task:${task}:${who}:${id}`;

/** The task GGQ's own ledger: U1 nets 50, U2 nets 25, U3 earns 10 inviting. */
const TASK_LEDGER = [
  ledgerRow('51', U1, 'add', 50, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t1', 'user', U1.toHexString()),
  }),
  ledgerRow('52', U2, 'add', 30, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t3', 'user', U2.toHexString()),
  }),
  ledgerRow('53', U2, 'remove', 5, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t3', 'user', `${U2.toHexString()}:rev`),
  }),
  ledgerRow('54', U3, 'add', 10, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t4', 'referrer', U3.toHexString()),
  }),
  // Neither add nor remove.
  ledgerRow('55', U4, 'hold', 99, {
    conversion_id: 0,
    action: 'quest_task',
    idempotency_key: taskKey('t1', 'user', `${U4.toHexString()}:hold`),
  }),
];

const BOARD: Fixture = {
  quests: [LEGACY_GGQ],
  offers: OFFERS,
  users: MEMBERS,
  points: LEDGER,
  conversions: PURCHASES,
};

const TASK_BOARD: Fixture = {
  ...BOARD,
  quests: [TASK_GGQ],
  points: [...LEDGER, ...TASK_LEDGER],
};

// ---------------------------------------------------------------------------
// Stand-ins
// ---------------------------------------------------------------------------

/** Set by a step whose quest is scored from the live projection. */
let projectionServes = false;
const scoringCalls = callLog();
const PROJECTED_ROWS = [
  {
    _id: U2,
    user_id: U2,
    username: 'member.two',
    email: 'member.two@gogocash.test',
    point: 77,
  },
  {
    _id: U1,
    user_id: U1,
    username: 'member.one',
    email: 'member.one@gogocash.test',
    point: 70,
  },
];

const questId = (row: unknown) => String((row as { _id?: unknown })._id);

const scoringStandIn = {
  shouldServeProjection(row: unknown) {
    scoringCalls.record('shouldServeProjection', questId(row));
    return projectionServes;
  },
  async leaderboard(row: unknown, userId?: string) {
    scoringCalls.record(
      'leaderboard',
      questId(row),
      userId === undefined ? '<no member>' : userId,
    );
    return PROJECTED_ROWS.map((projected) => ({ ...projected }));
  },
  publicMetadata(row: unknown) {
    scoringCalls.record('publicMetadata', questId(row));
    return undefined;
  },
};

/** The synthetic USD rate; a step may take it away. */
const USD_RATE = 35;
let rateAvailable = true;
const fxCalls = callLog();
const fx = convertToTHB as jest.MockedFunction<typeof convertToTHB>;

// ---------------------------------------------------------------------------
// Command log
// ---------------------------------------------------------------------------

/** A value of a command field the shared summary leaves out, as JSON keeps it. */
function wire(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map(wire);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (bson._bsontype === 'ObjectId' && bson.toHexString) {
      return { $oid: bson.toHexString() };
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        wire(inner),
      ]),
    );
  }
  return value;
}

/**
 * A sort as ordered pairs. The driver hands a find's sort over as a `Map`,
 * which the shared summary reads as `{}`, and a replay compares objects
 * without their key order; pairs keep both the fields and their order.
 */
function sortPairs(sort: unknown): unknown {
  if (sort === undefined || sort === null) return null;
  const entries =
    sort instanceof Map
      ? [...sort.entries()]
      : Object.entries(sort as Record<string, unknown>);
  return entries.map(([key, direction]) => [key, wire(direction)]);
}

/**
 * The shared summary, plus what it drops from these reads: a find's sort as
 * ordered pairs and its `maxTimeMS`, and each `$sort` stage of a pipeline as
 * ordered pairs.
 */
function summarize(commandName: string, command: Record<string, unknown>) {
  return summarizeMongoCommand(commandName, command).map((row) => {
    const out: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
    };
    if (commandName === 'find') {
      out.sort = sortPairs(command.sort);
      if (command.maxTimeMS !== undefined) out.maxTimeMS = command.maxTimeMS;
    }
    if (commandName === 'aggregate' && Array.isArray(command.pipeline)) {
      out.pipeline = (command.pipeline as Record<string, unknown>[]).map(
        (stage) =>
          stage.$sort === undefined
            ? wire(stage)
            : { $sort: sortPairs(stage.$sort) },
      );
    }
    return out;
  });
}

/** Set by a step whose sale-value board lists two members or more. */
let memberReadsTogether = false;

/**
 * The command log. For a step whose members are read together, the kinds of
 * command in the order sent, and the commands sorted by JSON text: the
 * per-member reads of one `Promise.all` reach the wire in no fixed order.
 */
function commandLog(connection: () => Connection): EffectSource {
  const source = mongoCommandLog(connection, COLLECTIONS, summarize);
  return {
    begin: () => source.begin(),
    async end() {
      const rows = (await source.end()) as Record<string, unknown>[];
      if (!memberReadsTogether) return rows;
      return {
        sent: rows.map((row) => `${String(row.op)} ${String(row.collection)}`),
        commands: rows
          .map((row) => JSON.stringify(wire(row)))
          .sort()
          .map((text) => JSON.parse(text) as unknown),
      };
    },
  };
}

/** The first argument of each Nest `Logger.error` call, never the stack. */
function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      // The error filter's arrow is written `->`, so the recordings stay ASCII.
      const lines = (spy?.mock.calls ?? []).map((call) =>
        String(call[0]).replace(/→/g, '->'),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/** The collection a refusal step turned into a failing view, if any. */
let refusedCollection: CollectionName | undefined;

/**
 * The collections whose rows a step changed, by name; empty for a read. A
 * collection the step turned into a failing view has no rows to read.
 */
function changedCollections(connection: () => Connection): EffectSource {
  const sources = COLLECTIONS.map(
    (name) => [name, changedRowsIn(connection, name)] as const,
  );
  return {
    async begin() {
      for (const [name, source] of sources) {
        if (name !== refusedCollection) await source.begin();
      }
    },
    async end() {
      const changed: Record<string, unknown> = {};
      for (const [name, source] of sources) {
        if (name === refusedCollection) continue;
        const rows = (await source.end()) as unknown[];
        if (rows.length > 0) changed[name] = rows;
      }
      return changed;
    },
  };
}

// ---------------------------------------------------------------------------
// The module
// ---------------------------------------------------------------------------

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Point.name, schema: PointSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Quest.name, schema: QuestSchema },
      // Injected by PointService; these reads never use them.
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [PointController],
  providers: [
    PointService,
    POINT_LEDGER_READ_PORT_PROVIDER,
    POINT_STORE_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: AnalyticsService, useValue: { capture: async () => undefined } },
    // The scoring read decides whether a board comes from the projection.
    { provide: QuestProvisionalScoreReadService, useValue: scoringStandIn },
    // PointService's quest collaborators; these reads never call them.
    { provide: QuestMediaWriteService, useValue: {} },
    { provide: QuestEconomicMutationPolicy, useValue: {} },
    // The controller's other routes; these steps never reach them.
    { provide: TasksService, useValue: {} },
    { provide: QuestMediaQaService, useValue: {} },
    { provide: QuestTaskCatalogService, useValue: {} },
    { provide: QuestRevisionService, useValue: {} },
    { provide: ReferralProgrammeService, useValue: {} },
  ],
})
class PointQuestRankListsRecordedModule {}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

type Fault = (
  connection: Connection,
  models: (name: string) => Model<unknown>,
) => Promise<() => Promise<void>>;

type RouteStep = {
  name: string;
  fixture: Fixture;
  caller: Record<string, unknown>;
  request: RecordedRequest;
  /** Something wrong with the store or a stand-in; returns the undo. */
  fault?: Fault;
  memberReadsTogether?: true;
};

type CallStep = {
  name: string;
  fixture: Fixture;
  call: { method: string; args: unknown[] };
  fault?: Fault;
};

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

/**
 * Replaces `collection` with a view whose every read fails (its pipeline
 * divides by zero over one row). The undo puts an empty collection back with
 * the model's indexes, as the boot built it.
 */
function refuseReads(collection: CollectionName, model: string): Fault {
  return async (connection, models) => {
    const db = connection.db!;
    await db.dropCollection(collection).catch(() => undefined);
    await db.collection(`${collection}_base`).insertOne({ _id: oid('999') });
    await db.createCollection(collection, {
      viewOn: `${collection}_base`,
      pipeline: [{ $project: { refused: { $divide: [1, 0] } } }],
    });
    refusedCollection = collection;
    return async () => {
      refusedCollection = undefined;
      await db.dropCollection(collection);
      await db.dropCollection(`${collection}_base`);
      await db.createCollection(collection);
      await models(model).createIndexes();
    };
  };
}

const serveFromProjection: Fault = async () => {
  projectionServes = true;
  return async () => {
    projectionServes = false;
  };
};

const noUsdRate: Fault = async () => {
  rateAvailable = false;
  return async () => {
    rateAvailable = true;
  };
};

const range = ([start, end]: readonly [string, string]) => `/${start}/${end}`;
const SALE_BOARD = (dates = range(NOVEMBER)) =>
  get(`/point/quest-list${dates}`);
const MY_PLACE = (dates = range(NOVEMBER)) =>
  get(`/point/my-quest-list${dates}`);
const PUBLIC_BOARD = (dates = range(NOVEMBER)) =>
  get(`/point/check-points${dates}`);

const ROUTE_STEPS: RouteStep[] = [
  // --- The admin sale-value board (getQuestRankList) ----------------------
  {
    name: '01-sale-board-ranks-members-by-thb-value',
    fixture: { users: MEMBERS, conversions: SALES },
    caller: HQ,
    request: SALE_BOARD(),
    memberReadsTogether: true,
  },
  {
    name: '01a-sale-board-of-one-member-in-wire-order',
    fixture: { users: MEMBERS, conversions: U1_SALES },
    caller: HQ,
    request: SALE_BOARD(),
  },
  {
    name: '02-sale-board-for-a-country-team-lists-its-market',
    fixture: { users: MEMBERS, conversions: SALES },
    caller: THAILAND_TEAM,
    request: SALE_BOARD(),
    memberReadsTogether: true,
  },
  {
    name: '03-sale-board-for-a-team-with-no-country-reads-nothing',
    fixture: { users: MEMBERS, conversions: SALES },
    caller: NO_COUNTRY_TEAM,
    request: SALE_BOARD(),
  },
  {
    name: '04-sale-board-with-no-usd-rate-counts-the-usd-sale-as-nothing',
    fixture: { users: MEMBERS, conversions: [...U1_SALES, ...U2_SALES] },
    caller: HQ,
    request: SALE_BOARD(),
    fault: noUsdRate,
    memberReadsTogether: true,
  },
  {
    name: '05-sale-board-with-a-listed-sale-without-aff-sub1-fails',
    fixture: { users: MEMBERS, conversions: [SALE_WITHOUT_AFF_SUB1] },
    caller: HQ,
    request: SALE_BOARD(),
  },
  {
    name: '06-sale-board-of-a-range-with-no-sales-is-empty',
    fixture: { users: MEMBERS, conversions: SALES },
    caller: HQ,
    request: SALE_BOARD(range(['2026-09-01', '2026-09-30'])),
  },
  {
    name: '07-conversion-store-refuses-the-sale-board',
    fixture: { users: MEMBERS },
    caller: HQ,
    request: SALE_BOARD(),
    fault: refuseReads('conversions', Conversion.name),
  },

  // --- The member's place on the points board (my-quest-list) -------------
  {
    name: '10-my-place-on-the-legacy-board-with-the-300-bonus',
    fixture: BOARD,
    caller: memberCaller(U1),
    request: MY_PLACE(),
  },
  {
    name: '11-my-place-from-referral-and-social-points-only',
    fixture: BOARD,
    caller: memberCaller(U5),
    request: MY_PLACE(),
  },
  {
    name: '12-my-place-from-social-points-only-loses-a-tie-by-id',
    fixture: BOARD,
    caller: memberCaller(U6),
    request: MY_PLACE(),
  },
  {
    name: '13-my-place-off-the-board-is-rank-0',
    fixture: BOARD,
    caller: memberCaller(U4),
    request: MY_PLACE(),
  },
  {
    name: '14-my-place-for-an-unknown-member',
    fixture: BOARD,
    caller: memberCaller(UNKNOWN_MEMBER),
    request: MY_PLACE(),
  },
  {
    name: '15-my-place-for-a-caller-id-that-is-not-an-id',
    fixture: BOARD,
    caller: memberCaller('not-a-member-id'),
    request: MY_PLACE(),
  },
  {
    name: '16-my-place-of-a-range-longer-than-allowed',
    fixture: BOARD,
    caller: memberCaller(U1),
    request: MY_PLACE(range(['2026-09-01', '2026-11-30'])),
  },
  {
    name: '17-my-place-with-no-covering-quest-prices-from-offers',
    fixture: { ...BOARD, quests: [] },
    caller: memberCaller(U1),
    request: MY_PLACE(),
  },
  {
    name: '18-my-place-on-a-covering-task-quest-from-its-ledger',
    fixture: TASK_BOARD,
    caller: memberCaller(U2),
    request: MY_PLACE(),
  },
  {
    name: '19-my-place-served-from-the-live-projection',
    fixture: BOARD,
    caller: memberCaller(U1),
    request: MY_PLACE(),
    fault: serveFromProjection,
  },
  {
    name: '20-point-store-refuses-my-place',
    fixture: { ...BOARD, points: [] },
    caller: memberCaller(U1),
    request: MY_PLACE(),
    fault: refuseReads('points', Point.name),
  },

  // --- The public points board (check-points) -----------------------------
  {
    name: '21-public-board-of-the-legacy-quest',
    fixture: BOARD,
    caller: PUBLIC,
    request: PUBLIC_BOARD(),
  },
  {
    name: '22-public-board-of-the-task-quest',
    fixture: TASK_BOARD,
    caller: PUBLIC,
    request: PUBLIC_BOARD(),
  },
  {
    name: '23-public-board-of-dates-that-are-not-days-reads-nothing',
    fixture: BOARD,
    caller: PUBLIC,
    request: PUBLIC_BOARD('/2026-11-01/2026-11-31'),
  },
  {
    name: '24-public-board-ending-before-it-starts-reads-nothing',
    fixture: BOARD,
    caller: PUBLIC,
    request: PUBLIC_BOARD('/2026-11-30/2026-11-01'),
  },
];

const CALL_STEPS: CallStep[] = [
  // --- getMyQuestRankList: the sale-value board for one member ------------
  {
    name: 'c01-my-sale-rank-for-a-member',
    fixture: { users: MEMBERS, conversions: SALES },
    call: {
      method: 'getMyQuestRankList',
      args: [U3.toHexString(), ...NOVEMBER],
    },
  },
  {
    name: 'c02-my-sale-rank-for-a-member-with-no-sales',
    fixture: { users: MEMBERS, conversions: SALES },
    call: {
      method: 'getMyQuestRankList',
      args: [U5.toHexString(), ...NOVEMBER],
    },
  },
  {
    name: 'c03-my-sale-rank-for-an-unknown-member',
    fixture: { users: MEMBERS, conversions: SALES },
    call: {
      method: 'getMyQuestRankList',
      args: [UNKNOWN_MEMBER.toHexString(), ...NOVEMBER],
    },
  },

  // --- getQuestRankListOfPoint with a member: no route sends one ----------
  {
    name: 'c04-points-board-for-one-member-keeps-others-referral-and-social',
    fixture: BOARD,
    call: {
      method: 'getQuestRankListOfPoint',
      args: [...NOVEMBER, U1.toHexString()],
    },
  },
  {
    name: 'c05-task-board-for-one-member',
    fixture: TASK_BOARD,
    call: {
      method: 'getQuestRankListOfPoint',
      args: [...NOVEMBER, U2.toHexString()],
    },
  },
  {
    name: 'c06-points-board-for-a-member-off-the-task-board',
    fixture: TASK_BOARD,
    call: {
      method: 'getQuestRankListOfPoint',
      args: [...NOVEMBER, U5.toHexString()],
    },
  },
  {
    name: 'c07-points-board-takes-a-range-the-routes-refuse',
    fixture: {
      ...BOARD,
      quests: [],
      points: LEDGER.filter((row) => row !== U2_SECOND_CREDIT),
    },
    call: {
      method: 'getQuestRankListOfPoint',
      args: ['2026-09-01', '2026-11-30'],
    },
  },
];

describeLocalMongo(
  'point.service quest rank lists, recorded (#6403 Part 11r-3, PR A)',
  () => {
    /** Fixtures and row reads: a connection that does not monitor commands. */
    let quiet: Connection | undefined;
    const quietRef = (): Connection => quiet!;
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = {};

    const effects: Record<string, EffectSource> = {
      commands: commandLog(connRef),
      rows: changedCollections(quietRef),
      QuestProvisionalScoreReadService: scoringCalls.source,
      convertToTHB: fxCalls.source,
      warnings: loggerWarningLog(),
      errors: loggerErrorLog(),
    };

    const { replay, connection, nestApp } = useRecordedApp(
      'point-quest-rank-lists',
      baseMongoUri!,
      {
        modules: [PointQuestRankListsRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        effects,
      },
    );

    const replayCall = recordedServiceCalls(
      path.join(
        __dirname,
        '..',
        'test-support',
        'recorded',
        'point-quest-rank-lists-calls',
      ),
      { effects },
    );

    const models = (name: string) =>
      nestApp().get<Model<unknown>>(getModelToken(name), { strict: false });

    beforeAll(async () => {
      fx.mockImplementation(async (currency: string, amount: number) => {
        fxCalls.record('convertToTHB', currency, amount);
        return rateAvailable
          ? { amount: amount * USD_RATE, exchangeRate: USD_RATE }
          : { amount: null, exchangeRate: null };
      });
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
      const orphans = replayCall.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /** Empties what the slice touches, the range-board cache too, and seeds. */
    async function resetTo(fixture: Fixture): Promise<void> {
      for (const name of COLLECTIONS) {
        await quietRef().collection(name).deleteMany({});
      }
      for (const [name, rows] of Object.entries(fixture)) {
        if (rows?.length) {
          await quietRef()
            .collection(name)
            // A copy: insertMany writes `_id` into what it is given.
            .insertMany(rows.map((row) => ({ ...row })));
        }
      }
      // The customer range boards are cached for 30 s of a clock that is
      // frozen here, so one step's board would answer the next step.
      (
        nestApp().get(PointService) as unknown as {
          questRangeBoards: Map<string, unknown>;
        }
      ).questRangeBoards.clear();
    }

    describe('routes', () => {
      it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          for (const key of Object.keys(caller)) delete caller[key];
          Object.assign(caller, step.caller);
          memberReadsTogether = step.memberReadsTogether === true;
          const undo = await step.fault?.(quietRef(), models);
          try {
            await replay(name, step.request);
          } finally {
            await undo?.();
            memberReadsTogether = false;
          }
        },
      );
    });

    describe('service calls no route reaches', () => {
      it.each(CALL_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          const undo = await step.fault?.(quietRef(), models);
          try {
            const service = nestApp().get(PointService) as unknown as Record<
              string,
              (...args: unknown[]) => Promise<unknown>
            >;
            await replayCall(name, step.call, async () => {
              try {
                return {
                  outcome: 'returned',
                  value: JSON.parse(
                    JSON.stringify(
                      await service[step.call.method](...step.call.args),
                    ) ?? 'null',
                  ) as unknown,
                };
              } catch (error) {
                return {
                  outcome: 'threw',
                  name: error instanceof Error ? error.name : 'unknown',
                  message:
                    error instanceof Error ? error.message : String(error),
                  status: (error as { status?: unknown }).status ?? null,
                };
              }
            });
          } finally {
            await undo?.();
          }
        },
      );
    });
  },
);
