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
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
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
 * #6403 Part 11, PR A (slice 2, plan id 11r-2): the quest admin and customer
 * quest reads of `point/point.service.ts`, recorded on main before their calls
 * move behind the data-access layer (moves 11a-1, 11a-2 and 11a-3).
 *
 * The call sites, by method: `findLiveQuestById` (Quest findOne),
 * `getQuestLiveRankBundleForQuest` and `getQuestLiveRankBundle` (User findOne),
 * `findPublishedQuestCoveringRange` (Quest findOne, sorted),
 * `getLatestAvailableQuestLeaderboardRange` (Point aggregate),
 * `getQuestExtraPointTasksForRange` (Offer find), `getQuestAdminLeaderboard`
 * (Quest findById, populated for a country team), `questRankPayoutIndex`
 * (Conversion find), `getQuestTaskDeeplinkSummary` (Quest findById populated,
 * Deeplink aggregate), `getLiveQuests`, `getQuestOpen` (populated, then the
 * Brand names), `getQuestAdmin` (populated), `getQuestAll` (Quest finds),
 * `getQuestEndTRound` (Conversion find) and `userIdsInMarketScope` (User
 * find). Every one is reached through its route.
 *
 * The rank lists the routes build on (`getQuestRankListOfPoint`, the task_v2
 * board) are slice 3's to record on their own; here they run as they are, so
 * their commands appear in the log too.
 *
 * Every step starts from its own fixture: each collection the slice touches is
 * emptied and seeded again, and the service's range-board cache is emptied,
 * so a step never depends on the steps before it. Fixtures are written and row
 * changes are read through a second connection that does not monitor commands,
 * so a step's `commands` hold only what the service sent. The service writes
 * nothing; `rows` lists any collection whose rows a step changed (none).
 *
 * The harness pieces come from slice 1 (`point-service.recorded.mongo.spec.ts`),
 * copied rather than shared so the slices stay independent: the quiet second
 * connection, `wire`, the extended command summary and the error log.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Every collection the slice reads. */
const COLLECTIONS = [
  'quests',
  'offers',
  'brands',
  'users',
  'points',
  'conversions',
  'deeplinks',
] as const;

type CollectionName = (typeof COLLECTIONS)[number];
type Fixture = Partial<Record<CollectionName, Record<string, unknown>[]>>;

const oid = (suffix: string) =>
  new Types.ObjectId(`64030c${suffix.padStart(18, '0')}`);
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

/** U1 in Thailand, U2 in Vietnam, U3 with no market, U4 never ranked. */
const MEMBERS = [
  member(U1, 'member.one'),
  member(U2, 'member.two', { country: 'VN', market: 'VN' }),
  without(member(U3, 'member.three'), 'market'),
  member(U4, 'member.four'),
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

// ---------------------------------------------------------------------------
// Brands and offers
// ---------------------------------------------------------------------------

const B1 = oid('401');
const B2 = oid('402');

const BRANDS = [
  { _id: B1, brand_name: 'Recorded Brand One', disabled: false },
  // Switched off: its offer keeps the programme's own display name.
  { _id: B2, brand_name: 'Recorded Brand Two', disabled: true },
];

function offer(n: number, extra: Record<string, unknown> = {}) {
  return {
    _id: oid(`3${String(n).padStart(2, '0')}`),
    offer_id: 1300 + n,
    merchant_id: 300 + n,
    offer_name: `Programme ${n} - CPS`,
    offer_name_display: `Recorded shop ${n}`,
    tracking_link: `https://track.gogocash.test/o/${n}`,
    logo: `https://cdn.gogocash.test/logo/${n}.png`,
    extra_point: 1,
    status: 'active',
    disabled: false,
    countries_iso: ['TH'],
    countries: 'TH',
    ...extra,
  };
}

const O1 = offer(1, { extra_point: 25, brand_id: B1 });
const O2 = offer(2, { extra_point: 30, brand_id: B2 });
const O3 = offer(3, {
  extra_point: 15,
  countries_iso: ['VN'],
  countries: 'VN',
});
// Each of these differs from a qualifying extra-point offer in one clause.
// O8 is still priced: point.service keeps a local active-offer filter that
// leaves partner availability out on purpose (the mint circuit flips it).
const O4_HIDDEN = offer(4, { extra_point: 40 });
const O5_NO_BONUS = offer(5, { extra_point: 1 });
const O6_DISABLED = offer(6, { extra_point: 50, disabled: true });
const O7_REJECTED = offer(7, { extra_point: 50, status: 'rejected' });
const O8_UNAVAILABLE = offer(8, {
  extra_point: 50,
  partner_availability: 'unavailable',
});
const O9_NO_CASHBACK = offer(9, { extra_point: 50, cashback_allowed: false });

const OFFERS = [
  O1,
  O2,
  O3,
  O4_HIDDEN,
  O5_NO_BONUS,
  O6_DISABLED,
  O7_REJECTED,
  O8_UNAVAILABLE,
  O9_NO_CASHBACK,
];

// ---------------------------------------------------------------------------
// Quests (frozen clock: 12:00 on 15/11/2026 in Bangkok)
// ---------------------------------------------------------------------------

/** November 2026 in Bangkok. */
const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

const brandTask = (
  key: string,
  source: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  task_key: key,
  task_type: 'brand_purchase',
  offer: source._id,
  offer_id: source.offer_id,
  merchant_id: source.merchant_id,
  points: 20,
  sort_order: 1,
  enabled: true,
  wording_en: `Shop at ${String(source.offer_name_display)}`,
  ...extra,
});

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
    rewards: [
      { rank: 2, reward: 500, currency: 'thb' },
      { rank: 1, reward: 1000, currency: 'THB' },
    ],
    tasks: [],
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

/** Ties GGQ_NOW on start date with a lower id, and is inserted first. */
const GGQ_TIE = quest('00', { quest_type: null, name: 'Tied GGQ' });
/** The newest live GGQ: the open quest and the covering quest of November. */
const GGQ_NOW = quest('01', {
  name: 'November GGQ',
  hidden_backup_offer_ids: [O4_HIDDEN._id.toHexString(), 'not-an-offer-id'],
  tasks: [
    brandTask('t-shop-1', O1, { points: 20, sort_order: 2 }),
    // Switched off: neither priced nor counted.
    brandTask('t-shop-2', O2, { points: 30, sort_order: 1, enabled: false }),
    // Worth 1 point: not an extra-point task.
    brandTask('t-shop-5', O5_NO_BONUS, { points: 1, sort_order: 3 }),
    {
      task_key: 't-friend',
      task_type: 'friend_referral',
      points: 50,
      sort_order: 4,
      enabled: true,
      completion_rule: 'account_created',
    },
  ],
});
/** A live GGQ that started earlier and covers November too. */
const GGQ_OLDER = quest('02', {
  name: 'Long GGQ',
  start_date: at('2026-10-20T00:00:00.000Z'),
  end_date: at('2026-12-10T00:00:00.000Z'),
});
/** A live sponsor quest covering November, newer than every GGQ. */
const SPONSOR = quest('03', {
  name: 'Sponsor quest',
  quest_type: 'sponsor',
  start_date: at('2026-10-31T16:00:00.000Z'),
  createdAt: at('2026-11-02T03:00:00.000Z'),
  tasks: [brandTask('t-shop-3', O3)],
});
/** Live with no window and no kind at all. */
const OPEN_ENDED = (() => {
  const row: Record<string, unknown> = quest('04', { name: 'Open-ended' });
  delete row.start_date;
  delete row.end_date;
  delete row.quest_type;
  delete row.publication_status;
  return row;
})();
// Each decoy below is live in every respect but one.
const DRAFT = quest('05', {
  name: 'Draft GGQ',
  publication_status: 'draft',
  start_date: at('2026-10-31T18:00:00.000Z'),
});
const CLOSED = quest('06', { name: 'Closed GGQ', status: 'close' });
const NOT_STARTED = quest('07', {
  name: 'Future GGQ',
  start_date: at('2026-11-16T00:00:00.000Z'),
});
const ENDED = quest('08', {
  name: 'Ended GGQ',
  start_date: at('2026-10-01T00:00:00.000Z'),
  end_date: at('2026-11-14T00:00:00.000Z'),
});
/** A live task_v2 quest with its own ledger. */
const V2 = quest('10', {
  name: 'Task quest',
  quest_type: 'sponsor',
  reward_model: 'task_v2',
  rewards: [
    { rank: 1, reward: 1000, currency: 'THB' },
    { rank: 2, reward: 500, currency: 'THB' },
  ],
  tasks: [
    brandTask('t1', O1, { points: 20, sort_order: 2 }),
    brandTask('t3', O3, { points: 15, sort_order: 1 }),
    brandTask('t2', O2, { points: 30, sort_order: 3, enabled: false }),
    {
      task_key: 't4',
      task_type: 'friend_referral',
      points: 50,
      sort_order: 4,
      enabled: true,
      completion_rule: 'account_created',
    },
  ],
});

const QUESTS = [
  GGQ_TIE,
  GGQ_NOW,
  GGQ_OLDER,
  SPONSOR,
  OPEN_ENDED,
  DRAFT,
  CLOSED,
  NOT_STARTED,
  ENDED,
  V2,
];

const V2_ID = V2._id.toHexString();

/**
 * The quests of the range reads without CLOSED. The covering-range read has no
 * status clause, so CLOSED (same start as GGQ_NOW, higher id) would cover
 * November; step 21a records that on its own.
 */
const RANGE_QUESTS = QUESTS.filter((row) => row !== CLOSED);

// ---------------------------------------------------------------------------
// Ledger rows
// ---------------------------------------------------------------------------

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
    conversion_id: 0,
    action: 'purchase',
    createdAt: at('2026-11-03T03:00:00.000Z'),
    updatedAt: at('2026-11-03T03:00:00.000Z'),
    ...extra,
  };
}

const v2Key = (questId: string, task: string, who: string, id: string) =>
  `quest:${questId}:task:${task}:${who}:${id}`;

/** U1 nets 50, U2 nets 25, U3 earns 10 as an inviter; decoys around them. */
const V2_LEDGER = [
  ledgerRow('01', U1, 'add', 50, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't1', 'user', U1.toHexString()),
  }),
  ledgerRow('02', U2, 'add', 30, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't3', 'user', U2.toHexString()),
  }),
  ledgerRow('03', U2, 'remove', 5, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't3', 'user', `${U2.toHexString()}:rev`),
  }),
  ledgerRow('04', U3, 'add', 10, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't4', 'referrer', U3.toHexString()),
  }),
  // Another quest's award: counted only if the board drops its quest.
  ledgerRow('05', U4, 'add', 99, {
    action: 'quest_task',
    idempotency_key: v2Key(
      GGQ_NOW._id.toHexString(),
      't1',
      'user',
      U4.toHexString(),
    ),
  }),
  // Neither add nor remove.
  ledgerRow('06', U4, 'hold', 99, {
    action: 'quest_task',
    idempotency_key: v2Key(V2_ID, 't1', 'user', `${U4.toHexString()}:hold`),
  }),
];

function purchase(
  n: number,
  userId: Types.ObjectId,
  merchantId: number,
  when: string,
) {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 5000 + n,
    user_id: userId,
    merchant_id: merchantId,
    offer_name: `Programme ${merchantId - 300} - CPS`,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 40,
    datetime_conversion: at(when),
    createdAt: at(when),
  };
}

/** November purchases: U1 at shop 1, U2 at shop 3. October: U3 at shop 1. */
const NOVEMBER_PURCHASES = [
  purchase(1, U1, 301, '2026-11-05T03:00:00.000Z'),
  purchase(2, U2, 303, '2026-11-06T03:00:00.000Z'),
];
const OCTOBER_PURCHASES = [purchase(3, U3, 301, '2026-10-10T03:00:00.000Z')];

const NOVEMBER_LEDGER = [
  ledgerRow('11', U1, 'add', 120, { conversion_id: 5001 }),
  ledgerRow('12', U2, 'add', 80, { conversion_id: 5002 }),
  ledgerRow('13', U2, 'add', 10, {
    action: 'referral',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
];
const OCTOBER_LEDGER = [
  ledgerRow('14', U3, 'add', 60, {
    conversion_id: 5003,
    createdAt: at('2026-10-10T03:00:00.000Z'),
  }),
];

/** The prizes already paid out for the task quest, with a decoy per clause. */
function prize(
  n: number,
  userId: Types.ObjectId,
  rank: number,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 7000 + n,
    user_id: userId,
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    conversion_status: 'approved',
    adv_sub3: V2_ID,
    adv_sub5: String(rank),
    currency: 'THB',
    payout: 1000,
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
    createdAt: at('2026-11-12T03:00:00.000Z'),
    ...extra,
  };
}

const V2_PRIZES = [
  // Rank 1, paid.
  prize(21, U1, 1),
  // Rank 2: each row is unpaid in one clause.
  prize(22, U2, 2, { conversion_status: 'pending' }),
  prize(23, U2, 2, { quest_synthetic_reward: false }),
  prize(24, U2, 2, { offer_name: 'Programme 1 - CPS' }),
  // Rank 2 of another quest.
  prize(25, U2, 2, { adv_sub3: GGQ_NOW._id.toHexString() }),
];

/** Round prizes for November, by `adv_sub2`, inserted newest first. */
const ROUND = 'Reward Quest 2026-11-01 - 2026-11-30';
function roundPrize(
  n: number,
  userId: Types.ObjectId,
  createdAt: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`6${String(n).padStart(2, '0')}`),
    conversion_id: 7100 + n,
    user_id: userId,
    offer_name: 'reward_conversion_quest',
    adv_sub2: ROUND,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 500,
    market: 'TH',
    createdAt: at(createdAt),
    ...extra,
  };
}

const ROUND_PRIZES = [
  roundPrize(31, U1, '2026-12-01T03:00:00.000Z'),
  roundPrize(32, U2, '2026-12-01T02:00:00.000Z', { market: 'VN' }),
  without(roundPrize(33, U3, '2026-12-01T01:00:00.000Z'), 'market'),
  // Another round and another kind of row.
  roundPrize(34, U1, '2026-11-01T03:00:00.000Z', {
    adv_sub2: 'Reward Quest 2026-10-01 - 2026-10-31',
  }),
  roundPrize(35, U1, '2026-11-01T04:00:00.000Z', {
    offer_name: 'Programme 1 - CPS',
  }),
];

/** Deep links made for the task quest's shops, and decoys. */
function link(
  n: number,
  offerId: number,
  merchantId: number,
  clicks: string[],
) {
  return {
    _id: oid(`7${String(n).padStart(2, '0')}`),
    offer_id: offerId,
    merchant_id: merchantId,
    user_id: U1,
    deeplink: `https://go.gogocash.test/d/${n}`,
    click_date: clicks.map(at),
    source: 'involve',
  };
}

const DEEPLINKS = [
  link(1, 1301, 301, ['2026-11-02T03:00:00.000Z', '2026-11-09T03:00:00.000Z']),
  link(2, 1301, 301, ['2026-11-04T03:00:00.000Z']),
  link(3, 1303, 303, []),
  // Offer of one task with the merchant of another.
  link(4, 1301, 303, ['2026-11-10T03:00:00.000Z']),
  // The switched-off task's shop.
  link(5, 1302, 302, ['2026-11-10T03:00:00.000Z']),
];

// ---------------------------------------------------------------------------
// The scoring read stand-in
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

const questId = (quest: unknown) => String((quest as { _id?: unknown })._id);

const scoringStandIn = {
  shouldServeProjection(quest: unknown) {
    scoringCalls.record('shouldServeProjection', questId(quest));
    return projectionServes;
  },
  async leaderboard(quest: unknown, userId?: string) {
    scoringCalls.record(
      'leaderboard',
      questId(quest),
      userId === undefined ? '<no member>' : userId,
    );
    return PROJECTED_ROWS.map((row) => ({ ...row }));
  },
  publicMetadata(quest: unknown) {
    scoringCalls.record('publicMetadata', questId(quest));
    return projectionServes
      ? { policy: 'tracked_pending_v1', state: 'live' }
      : undefined;
  },
};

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
      { name: Deeplink.name, schema: DeeplinkSchema },
      // The customer quest read names each shop after its linked Brand.
      { name: Brand.name, schema: BrandSchema },
      // Injected by PointService; these reads never use them.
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
class PointQuestAdminReadsRecordedModule {}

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
  /** Something wrong with the store or the scoring read; returns the undo. */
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

const inProduction: Fault = async () => {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  return async () => {
    process.env.NODE_ENV = before;
  };
};

const BOARD_FIXTURE: Fixture = {
  quests: QUESTS,
  offers: OFFERS,
  users: MEMBERS,
  points: V2_LEDGER,
};

const RANGE_FIXTURE: Fixture = {
  quests: RANGE_QUESTS,
  offers: OFFERS,
  users: MEMBERS,
  points: [...NOVEMBER_LEDGER, ...OCTOBER_LEDGER],
  conversions: [...NOVEMBER_PURCHASES, ...OCTOBER_PURCHASES],
};

const NOVEMBER = '/2026-11-01/2026-11-30';
const ADMIN_BOARD = (id: string, query = '') =>
  get(`/point/admin-quest/${id}/leaderboard${query}`);
const DEEPLINKS_OF = (id: string) =>
  get(`/point/admin-quest/${id}/task-deeplinks`);

const ROUTE_STEPS: RouteStep[] = [
  // --- The customer's quest list, open quest and every quest --------------
  {
    name: '01-live-quests-put-ggq-first-and-drop-tasks',
    fixture: { quests: QUESTS, offers: OFFERS },
    caller: PUBLIC,
    request: get('/point/quests-live'),
  },
  {
    name: '02-no-live-quest-lists-nothing',
    fixture: { quests: [DRAFT, CLOSED, NOT_STARTED, ENDED] },
    caller: PUBLIC,
    request: get('/point/quests-live'),
  },
  {
    name: '03-open-quest-is-the-newest-live-ggq-with-brand-names',
    fixture: { quests: QUESTS, offers: OFFERS, brands: BRANDS },
    caller: PUBLIC,
    request: get('/point/get-quest-open'),
  },
  {
    name: '04-no-live-ggq-answers-an-empty-body',
    fixture: { quests: [SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED] },
    caller: PUBLIC,
    request: get('/point/get-quest-open'),
  },
  {
    name: '05-quest-store-refuses-the-open-quest-read',
    fixture: {},
    caller: PUBLIC,
    request: get('/point/get-quest-open'),
    fault: refuseReads('quests', Quest.name),
  },
  {
    name: '06-every-quest-but-drafts',
    fixture: { quests: QUESTS },
    caller: PUBLIC,
    request: get('/point/get-quest-all'),
  },
  {
    name: '07-only-drafts-is-refused',
    fixture: { quests: [DRAFT] },
    caller: PUBLIC,
    request: get('/point/get-quest-all'),
  },

  // --- One named quest's public board (findLiveQuestById) -----------------
  {
    name: '08-board-of-a-quest-id-that-is-not-an-id',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get('/point/quest-leaderboard/not-a-quest-id'),
  },
  {
    name: '09-board-of-a-closed-quest-is-not-found',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${CLOSED._id.toHexString()}`),
  },
  {
    name: '10-board-of-a-quest-not-started-is-not-found',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${NOT_STARTED._id.toHexString()}`),
  },
  {
    name: '11-board-of-a-live-task-quest-from-its-ledger',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${V2_ID}`),
  },
  {
    name: '12-board-of-a-live-sponsor-legacy-quest-is-refused',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${SPONSOR._id.toHexString()}`),
  },
  {
    name: '13-board-served-from-the-live-projection',
    fixture: BOARD_FIXTURE,
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${V2_ID}`),
    fault: serveFromProjection,
  },
  {
    name: '13a-quest-store-refuses-the-board-read',
    fixture: {},
    caller: PUBLIC,
    request: get(`/point/quest-leaderboard/${V2_ID}`),
    fault: refuseReads('quests', Quest.name),
  },

  // --- The member's place on one named quest ------------------------------
  {
    name: '14-quest-rank-for-a-caller-id-that-is-not-an-id',
    fixture: BOARD_FIXTURE,
    caller: memberCaller('not-a-member-id'),
    request: get(`/point/quest-rank/${V2_ID}`),
  },
  {
    name: '15-quest-rank-for-an-unknown-member',
    fixture: BOARD_FIXTURE,
    caller: memberCaller(UNKNOWN_MEMBER),
    request: get(`/point/quest-rank/${V2_ID}`),
  },
  {
    name: '16-quest-rank-of-a-ranked-member',
    fixture: BOARD_FIXTURE,
    caller: memberCaller(U2),
    request: get(`/point/quest-rank/${V2_ID}`),
  },
  {
    name: '17-quest-rank-of-a-member-off-the-board',
    fixture: BOARD_FIXTURE,
    caller: memberCaller(U4),
    request: get(`/point/quest-rank/${V2_ID}`),
  },
  {
    name: '18-quest-rank-of-a-quest-id-that-is-not-an-id',
    fixture: BOARD_FIXTURE,
    caller: memberCaller(U1),
    request: get('/point/quest-rank/not-a-quest-id'),
  },
  {
    name: '19-member-store-refuses-the-quest-rank-read',
    fixture: { quests: QUESTS },
    caller: memberCaller(U1),
    request: get(`/point/quest-rank/${V2_ID}`),
    fault: refuseReads('users', User.name),
  },

  // --- The member's place on the quest covering a range -------------------
  {
    name: '20-range-rank-for-an-unknown-member',
    fixture: RANGE_FIXTURE,
    caller: memberCaller(UNKNOWN_MEMBER),
    request: get(`/point/quest-live-rank${NOVEMBER}`),
  },
  {
    name: '21-range-rank-from-the-covering-legacy-ggq',
    fixture: RANGE_FIXTURE,
    caller: memberCaller(U1),
    request: get(`/point/quest-live-rank${NOVEMBER}`),
  },
  {
    name: '21a-range-rank-cover-read-takes-a-newer-closed-quest',
    fixture: { ...RANGE_FIXTURE, quests: QUESTS },
    caller: memberCaller(U1),
    request: get(`/point/quest-live-rank${NOVEMBER}`),
  },
  {
    name: '22-range-rank-from-a-covering-task-ggq',
    fixture: {
      ...BOARD_FIXTURE,
      quests: [
        { ...V2, quest_type: 'ggq', start_date: NOV_START, end_date: NOV_END },
      ],
    },
    caller: memberCaller(U1),
    request: get(`/point/quest-live-rank${NOVEMBER}`),
  },
  {
    name: '23-range-rank-with-no-covering-quest',
    fixture: {
      ...RANGE_FIXTURE,
      quests: [SPONSOR, DRAFT, ENDED, NOT_STARTED],
    },
    caller: memberCaller(U2),
    request: get(`/point/quest-live-rank${NOVEMBER}`),
  },
  {
    name: '24-range-rank-of-a-range-longer-than-allowed',
    fixture: RANGE_FIXTURE,
    caller: memberCaller(U1),
    request: get('/point/quest-live-rank/2026-01-01/2026-11-30'),
  },

  // --- The admin board of one quest ---------------------------------------
  {
    name: '25-admin-board-of-an-id-that-is-not-an-id',
    fixture: BOARD_FIXTURE,
    caller: HQ,
    request: ADMIN_BOARD('not-a-quest-id'),
  },
  {
    name: '26-admin-board-of-a-missing-quest',
    fixture: BOARD_FIXTURE,
    caller: HQ,
    request: ADMIN_BOARD(oid('199').toHexString()),
  },
  {
    name: '27-admin-board-of-a-task-quest-with-its-prizes',
    fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
    caller: HQ,
    request: ADMIN_BOARD(V2_ID),
  },
  {
    name: '28-admin-board-for-one-member',
    fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
    caller: HQ,
    request: ADMIN_BOARD(V2_ID, `?userId=${U2.toHexString()}`),
  },
  {
    name: '29-admin-board-of-a-legacy-quest-in-its-own-month',
    fixture: RANGE_FIXTURE,
    caller: HQ,
    request: ADMIN_BOARD(GGQ_NOW._id.toHexString()),
  },
  {
    name: '30-admin-board-of-an-empty-month-falls-back-to-the-latest',
    fixture: {
      quests: RANGE_QUESTS,
      offers: OFFERS,
      users: MEMBERS,
      points: OCTOBER_LEDGER,
      conversions: OCTOBER_PURCHASES,
    },
    caller: HQ,
    request: ADMIN_BOARD(GGQ_NOW._id.toHexString()),
  },
  {
    name: '31-admin-board-of-an-empty-month-in-production-stays-empty',
    fixture: {
      quests: RANGE_QUESTS,
      offers: OFFERS,
      users: MEMBERS,
      points: OCTOBER_LEDGER,
      conversions: OCTOBER_PURCHASES,
    },
    caller: HQ,
    request: ADMIN_BOARD(GGQ_NOW._id.toHexString()),
    fault: inProduction,
  },
  {
    name: '32-admin-board-for-a-country-team-keeps-its-market',
    fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
    caller: THAILAND_TEAM,
    request: ADMIN_BOARD(V2_ID),
  },
  {
    name: '33-admin-board-for-a-country-team-outside-its-market',
    fixture: BOARD_FIXTURE,
    caller: THAILAND_TEAM,
    request: ADMIN_BOARD(SPONSOR._id.toHexString()),
  },
  {
    name: '34-admin-board-for-a-team-with-no-country-is-refused',
    fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
    caller: NO_COUNTRY_TEAM,
    request: ADMIN_BOARD(V2_ID),
  },
  {
    name: '35-admin-board-served-from-the-live-projection',
    fixture: { ...BOARD_FIXTURE, conversions: V2_PRIZES },
    caller: HQ,
    request: ADMIN_BOARD(V2_ID),
    fault: serveFromProjection,
  },
  {
    name: '36-prize-store-refuses-the-admin-board-read',
    fixture: BOARD_FIXTURE,
    caller: HQ,
    request: ADMIN_BOARD(V2_ID),
    fault: refuseReads('conversions', Conversion.name),
  },

  // --- The deep links made for a quest's shops ----------------------------
  {
    name: '37-deeplinks-of-an-id-that-is-not-an-id',
    fixture: BOARD_FIXTURE,
    caller: HQ,
    request: DEEPLINKS_OF('not-a-quest-id'),
  },
  {
    name: '38-deeplinks-of-a-missing-quest',
    fixture: BOARD_FIXTURE,
    caller: HQ,
    request: DEEPLINKS_OF(oid('199').toHexString()),
  },
  {
    name: '39-deeplinks-per-switched-on-shop-task',
    fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
    caller: HQ,
    request: DEEPLINKS_OF(V2_ID),
  },
  {
    name: '40-deeplinks-of-a-quest-with-no-shop-task',
    fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
    caller: HQ,
    request: DEEPLINKS_OF(GGQ_OLDER._id.toHexString()),
  },
  {
    name: '41-deeplinks-for-a-country-team-outside-its-market',
    fixture: { ...BOARD_FIXTURE, deeplinks: DEEPLINKS },
    caller: THAILAND_TEAM,
    request: DEEPLINKS_OF(SPONSOR._id.toHexString()),
  },

  // --- The admin quest list -----------------------------------------------
  {
    name: '42-admin-quest-list-for-head-office',
    fixture: { quests: QUESTS, offers: OFFERS },
    caller: HQ,
    request: get('/point/admin-get-quest'),
  },
  {
    name: '43-admin-quest-list-for-a-country-team',
    fixture: { quests: QUESTS, offers: OFFERS },
    caller: THAILAND_TEAM,
    request: get('/point/admin-get-quest'),
  },

  // --- The round's prize rows ---------------------------------------------
  {
    name: '44-round-prizes-for-head-office-oldest-first',
    fixture: { conversions: ROUND_PRIZES },
    caller: HQ,
    request: get(`/point/get-quest-all${NOVEMBER}`),
  },
  {
    name: '45-round-prizes-for-a-country-team',
    fixture: { conversions: ROUND_PRIZES },
    caller: THAILAND_TEAM,
    request: get(`/point/get-quest-all${NOVEMBER}`),
  },
  {
    name: '46-round-with-no-prizes-is-refused',
    fixture: { conversions: ROUND_PRIZES },
    caller: HQ,
    request: get('/point/get-quest-all/2026-09-01/2026-09-30'),
  },
  {
    name: '47-round-prizes-for-a-team-with-no-country-read-nothing',
    fixture: { conversions: ROUND_PRIZES },
    caller: NO_COUNTRY_TEAM,
    request: get(`/point/get-quest-all${NOVEMBER}`),
  },
];

describeLocalMongo(
  'point.service quest admin reads, recorded (#6403 Part 11r-2, PR A)',
  () => {
    /** Fixtures and row reads: a connection that does not monitor commands. */
    let quiet: Connection | undefined;
    const quietRef = (): Connection => quiet!;
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = {};

    const effects: Record<string, EffectSource> = {
      commands: mongoCommandLog(connRef, COLLECTIONS, summarize),
      rows: changedCollections(quietRef),
      QuestProvisionalScoreReadService: scoringCalls.source,
      warnings: loggerWarningLog(),
      errors: loggerErrorLog(),
    };

    const { replay, connection, nestApp } = useRecordedApp(
      'point-quest-admin-reads',
      baseMongoUri!,
      {
        modules: [PointQuestAdminReadsRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        env: {
          // The admin board falls back to the latest month outside production.
          NODE_ENV: 'test',
        },
        mongo: { monitorCommands: true },
        effects,
      },
    );

    const models = (name: string) =>
      nestApp().get<Model<unknown>>(getModelToken(name), { strict: false });

    beforeAll(async () => {
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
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

    it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        await resetTo(step.fixture);
        for (const key of Object.keys(caller)) delete caller[key];
        Object.assign(caller, step.caller);
        const undo = await step.fault?.(quietRef(), models);
        try {
          await replay(name, step.request);
        } finally {
          await undo?.();
        }
      },
    );
  },
);
