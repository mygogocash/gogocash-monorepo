import { randomUUID } from 'node:crypto';

import { Logger, Module } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type ClientSession, type Connection } from 'mongoose';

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
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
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
import {
  QUEST_TASK_STATE_INSPECTOR,
  type QuestTaskCandidateWindow,
  type QuestTaskStateInspection,
  type QuestTaskStateInspector,
} from './quest-task.contract';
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
 * A new task's key is `task_` and a random UUID. Each step numbers them from
 * one, so a recording holds the same keys on every run.
 */
jest.mock('node:crypto', () => {
  const crypto =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { ...crypto, randomUUID: jest.fn(crypto.randomUUID) };
});

/**
 * #6403 Part 11, PR A, slice 4 (11r-4): the quest writes of
 * `point/point.service.ts`, recorded on main before their calls move behind
 * the data-access layer (moves 11b-1 and 11b-2).
 *
 * Routes (`recorded/point-quest-writes/`): the task save
 * (`PATCH /point/admin-quest/:id/tasks`: `updateQuestTasks`, its Offer read in
 * `normalizeQuestTasks`, the member-tier read in
 * `assertActiveMembershipAudienceTiers`, the Offer writes in
 * `mirrorActiveQuestExtraPoints` and the write in `persist`), the prize save
 * (`PATCH /point/admin-quest/:id/rewards`: `updateQuestRewards` and its
 * `persist`), the campaign save (`PATCH /point/admin-quest/:id/campaign` and
 * `POST /point/create-quest`: `createQuest`'s three reads and the write of its
 * banner-less `persist`) and the close (`PATCH /point/close-quest`).
 *
 * A task_v2 save runs inside the quest-task engine's config fence
 * (`QUEST_TASK_STATE_INSPECTOR.withTaskConfigEditFence`). That service belongs
 * to `quest-task-engine` and moved behind its own port in Part 3, so here it is
 * a stand-in: it records the quest id and window it is asked for, opens a real
 * transaction through the repository's `MongoTransactionAdapter`, and hands the
 * callback the state a step sets (no outbox, progress or award unless the step
 * says so). Every command the service sends is recorded with the transaction
 * it ran in (`transaction`: 1 for the first transaction of the step, null for
 * a command outside one), and the commit or abort of each transaction is
 * recorded beside them, so a move that drops a session or splits a
 * transaction changes the recording.
 *
 * `QuestEconomicMutationPolicy` and `AdminActivityService` are the real ones.
 * `QuestMediaWriteService` is a stand-in that records any call: no step sends
 * a banner, so the campaign save takes the banner-less path whose write is in
 * `point.service.ts`, and the media write (Part 12's port) is never reached.
 *
 * Every step starts from its own fixture: each collection the slice touches is
 * emptied and seeded again, the ObjectId counter starts at zero and the task
 * key counter at one, so a step never depends on the steps before it.
 * Fixtures are written and row changes are read through a second connection
 * that does not monitor commands, so a step's `commands` hold only what the
 * service sent.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Every collection the slice reads or writes. */
const COLLECTIONS = [
  'quests',
  'offers',
  'membershiptiers',
  'admin_activity_events',
] as const;

type CollectionName = (typeof COLLECTIONS)[number];
type Fixture = Partial<Record<CollectionName, Record<string, unknown>[]>>;

const oid = (suffix: string) =>
  new Types.ObjectId(`6403b4${suffix.padStart(18, '0')}`);

const QUEST_ID = oid('1');
const OTHER_QUEST_ID = oid('2');
const MISSING_QUEST_ID = oid('99');
const TIER_GOLD_ID = oid('c1');
const TIER_SILVER_ID = oid('c2');

const at = (iso: string) => new Date(iso);

/**
 * Windows against the frozen clock (12:00 on 15/11/2026 in Bangkok). Each
 * starts and ends on a Bangkok day boundary, as the admin form sends them.
 */
const WINDOWS = {
  /** November 2026: running now. */
  live: {
    start_date: at('2026-10-31T17:00:00.000Z'),
    end_date: at('2026-11-30T16:59:59.999Z'),
  },
  /** December 2026: not started. */
  scheduled: {
    start_date: at('2026-11-30T17:00:00.000Z'),
    end_date: at('2026-12-31T16:59:59.999Z'),
  },
  /** October 2026: ended. */
  ended: {
    start_date: at('2026-09-30T17:00:00.000Z'),
    end_date: at('2026-10-31T16:59:59.999Z'),
  },
  /** January 2027: a later campaign. */
  january: {
    start_date: at('2026-12-31T17:00:00.000Z'),
    end_date: at('2027-01-31T16:59:59.999Z'),
  },
} as const;

type WindowName = keyof typeof WINDOWS;

/** Offers 1 to 5 are the stored tasks' shops; 6 is free; 7 is switched off. */
function offer(n: number, extra: Record<string, unknown> = {}) {
  return {
    _id: oid(`a${n}`),
    offer_id: 7100 + n,
    merchant_id: 8100 + n,
    offer_name: `Shop ${n}`,
    offer_name_display: `Shop ${n}`,
    disabled: false,
    status: 'approved',
    cashback_allowed: true,
    extra_point: 1,
    ...extra,
  };
}

/** Points of stored task n: 50, 60, 70, 80, 90. */
const STORED_POINTS = [0, 50, 60, 70, 80, 90];

/** The social links as stored, sent back unchanged. */
const STORED_LINKS = {
  facebook_post: 'https://example.test/post',
  facebook_page: 'https://example.test/page',
  line: 'https://example.test/line',
};

function storedTask(n: number, extra: Record<string, unknown> = {}) {
  const points = STORED_POINTS[n];
  return {
    task_key: `task_seed_brand_0${n}`,
    task_type: 'brand_purchase',
    offer: oid(`a${n}`),
    offer_id: 7100 + n,
    merchant_id: 8100 + n,
    points,
    extra_point: points,
    sort_order: n - 1,
    enabled: true,
    wording: `Order from Shop ${n}`,
    wording_en: `Order from Shop ${n}`,
    wording_th: '',
    notes: '',
    ...extra,
  };
}

const STORED_TASKS = [1, 2, 3, 4, 5].map((n) => storedTask(n));

/** The offers a running quest has mirrored its task points onto. */
const MIRRORED_OFFERS = [1, 2, 3, 4, 5].map((n) =>
  offer(n, { extra_point: STORED_POINTS[n] }),
);
const PLAIN_OFFERS = [1, 2, 3, 4, 5].map((n) => offer(n));
const FREE_OFFER = offer(6);
const SWITCHED_OFF_OFFER = offer(7, { disabled: true });

function quest(
  window: WindowName,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const { start_date, end_date } = WINDOWS[window];
  return {
    _id: QUEST_ID,
    name: 'GGQ test campaign',
    start_date,
    end_date,
    status: window === 'scheduled' ? 'scheduled' : 'open',
    publication_status: 'published',
    reward_model: 'legacy_v1',
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    config_revision: 3,
    campaign_revision: 2,
    tasks: STORED_TASKS,
    rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: end_date,
    blocked_decisions: [],
    ...STORED_LINKS,
    ...extra,
  };
}

const taskV2 = { reward_model: 'task_v2' };

/** Another GGQ, in January, for the overlap read. */
const JANUARY_QUEST = {
  ...quest('january'),
  _id: OTHER_QUEST_ID,
  name: 'GGQ January',
  status: 'scheduled',
};

function tier(id: Types.ObjectId, name: string, isActive: boolean) {
  return {
    _id: id,
    name,
    is_active: isActive,
    createdAt: at('2026-10-01T03:00:00.000Z'),
  };
}

/** A task as the admin sends it: a stored one keeps its key. */
/** Points of a new task (shop 6 or 7). */
const NEW_TASK_POINTS = 55;

function sentTask(
  n: number,
  options: { keyed?: boolean; points?: number; wording?: string } = {},
) {
  return {
    task_type: 'brand_purchase',
    ...(options.keyed === false ? {} : { task_key: `task_seed_brand_0${n}` }),
    offer: oid(`a${n}`).toHexString(),
    points: options.points ?? STORED_POINTS[n] ?? NEW_TASK_POINTS,
    enabled: true,
    wording_en: options.wording ?? `Order from Shop ${n}`,
  };
}

const ALL_AUDIENCE = { kind: 'all' };
const NO_CAPS = { max_awards_per_user: null, max_referrals_per_user: null };

function taskSave(
  body: {
    tasks: Record<string, unknown>[];
    reward_model?: string;
    expected_config_revision?: number;
    audience?: Record<string, unknown>;
  },
  id: Types.ObjectId = QUEST_ID,
): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/tasks`,
    body: {
      reward_model: body.reward_model ?? 'legacy_v1',
      expected_config_revision: body.expected_config_revision ?? 3,
      timezone: 'Asia/Bangkok',
      audience: body.audience ?? ALL_AUDIENCE,
      reward_caps: NO_CAPS,
      tasks: body.tasks,
    },
  };
}

const UNCHANGED_TASKS = [1, 2, 3, 4, 5].map((n) => sentTask(n));

function prizeSave(
  body: Record<string, unknown>,
  id: Types.ObjectId = QUEST_ID,
): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/rewards`,
    body: { expected_config_revision: 3, ...body },
  };
}

const STORED_PRIZES = [{ rank: 1, reward: 1000, currency: 'THB' }];

function campaignSave(
  body: Record<string, unknown>,
  id: Types.ObjectId = QUEST_ID,
): RecordedRequest {
  return {
    method: 'PATCH',
    path: `/point/admin-quest/${id.toHexString()}/campaign`,
    body: {
      request_key: 'quest-campaign:recorded-0001',
      campaign_revision: 2,
      expected_config_revision: 3,
      ...body,
    },
  };
}

const iso = (date: Date) => date.toISOString();
const sentWindow = (window: WindowName) => ({
  start_date: iso(WINDOWS[window].start_date),
  end_date: iso(WINDOWS[window].end_date),
});

function close(body: Record<string, unknown>): RecordedRequest {
  return {
    method: 'PATCH',
    path: '/point/close-quest',
    body: {
      quest_id: QUEST_ID.toHexString(),
      expected_campaign_revision: 2,
      status: 'close',
      ...body,
    },
  };
}

const OBJECT_ID = /^[0-9a-f]{24}$/;
/** Every seeded id starts so (`oid`). */
const SEEDED_ID_PREFIX = '6403b4';
/**
 * Every id this process mints: the frozen clock (12:00 on 15/11/2026 in
 * Bangkok) and the pinned process part (`PROCESS_UNIQUE` below).
 */
const CLIENT_ID_PREFIX = `${Math.floor(
  Date.parse('2026-11-15T05:00:00.000Z') / 1000,
)
  .toString(16)
  .padStart(8, '0')}0604b40411`;

/**
 * Ids the server minted during the current step, named in the order the step
 * shows them. None is expected (no step upserts); a name in a recording would
 * show a write that let the server mint its id. Reset before each step.
 */
const serverIds = new Map<string, string>();

function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (
      OBJECT_ID.test(value) &&
      !value.startsWith(SEEDED_ID_PREFIX) &&
      !value.startsWith(CLIENT_ID_PREFIX)
    ) {
      let name = serverIds.get(value);
      if (!name) {
        name = `<server-minted id ${serverIds.size + 1}>`;
        serverIds.set(value, name);
      }
      return name;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        scrub(inner),
      ]),
    );
  }
  return value;
}

/**
 * Object keys in sorted order: a `$set` that adds a field lays the row out in
 * an order of the server's own; the replay ignores key order, and sorting
 * keeps a re-record byte-identical.
 */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [
          key,
          sortedKeys((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function scrubbed(
  source: EffectSource,
  options: { sortKeys?: boolean } = {},
): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const value = scrub(await source.end());
      return options.sortKeys ? sortedKeys(value) : value;
    },
  };
}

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
 * The transactions of the current step, numbered from one in the order their
 * first command is sent. A transaction is one logical session and one
 * transaction number; only a transaction's commands send `autocommit: false`
 * (a retryable write also carries a `txnNumber`). Reset before each step.
 */
const transactionNumbers = new Map<string, number>();

function transactionOf(command: Record<string, unknown>): number | null {
  if (command.autocommit !== false) return null;
  const lsid = command.lsid as { id?: { toString(encoding: string): string } };
  const key = `${lsid?.id?.toString('hex') ?? '?'}:${String(command.txnNumber)}`;
  let number = transactionNumbers.get(key);
  if (number === undefined) {
    number = transactionNumbers.size + 1;
    transactionNumbers.set(key, number);
  }
  return number;
}

/**
 * A command value as the driver serializes it. Mongoose casts an array in an
 * update into its own array type, which the shared summary cannot walk; the
 * BSON serializer reads such a value through its `toBSON`, and so does this.
 * Plain objects and arrays are walked; everything else (a Date, an ObjectId,
 * a Map) is kept as it is, as the shared summary expects.
 */
function driverValue(value: unknown): unknown {
  let current = value;
  if (
    current &&
    typeof current === 'object' &&
    !(current as { _bsontype?: unknown })._bsontype &&
    typeof (current as { toBSON?: unknown }).toBSON === 'function'
  ) {
    current = (current as { toBSON: () => unknown }).toBSON();
  }
  if (Array.isArray(current)) return Array.from(current, driverValue);
  if (current && typeof current === 'object') {
    const proto = Object.getPrototypeOf(current);
    if (proto === Object.prototype || proto === null) {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>).map(
          ([key, inner]) => [key, driverValue(inner)],
        ),
      );
    }
  }
  return current;
}

/**
 * The shared summary, plus a findAndModify's projection and sort and the
 * transaction each command ran in.
 */
function summarize(commandName: string, command: Record<string, unknown>) {
  const transaction = transactionOf(command);
  const sent = driverValue(command) as Record<string, unknown>;
  return summarizeMongoCommand(commandName, sent).map((row) => {
    const out: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
    };
    if (commandName === 'findAndModify') {
      out.fields = wire(sent.fields ?? null);
      out.sort = wire(sent.sort ?? null);
    }
    out.transaction = transaction;
    return out;
  });
}

/** How each transaction of the step ended: the commit or abort command sent. */
function transactionEnds(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  return {
    begin() {
      seen.length = 0;
      if (listener) connection().getClient().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({
            op: event.commandName,
            transaction: transactionOf(event.command),
          });
        }
      };
      connection().getClient().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        connection().getClient().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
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
      const lines = (spy?.mock.calls ?? []).map((call) =>
        String(call[0]).replace(/\u2192/g, '->'),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

const fenceCalls = callLog();
const mediaWriteCalls = callLog();
const analyticsCalls = callLog();

const NO_EFFECTS: QuestTaskStateInspection = {
  has_outbox: false,
  has_progress: false,
  has_award: false,
};
/** What the config fence reports to the callback. A step may change it. */
let fenceState: QuestTaskStateInspection = { ...NO_EFFECTS };

const windowOf = (candidate?: QuestTaskCandidateWindow) =>
  candidate
    ? {
        start_at: new Date(candidate.start_at).toISOString(),
        end_at: new Date(candidate.end_at).toISOString(),
      }
    : null;

/**
 * The quest-task engine's config fence, as `point.service.ts` sees it: one
 * real transaction per call, the session handed to the callback.
 */
class RecordedConfigFence implements QuestTaskStateInspector {
  private readonly transaction: MongoTransactionAdapter;

  constructor(connection: Connection) {
    this.transaction = new MongoTransactionAdapter(connection);
  }

  withTaskConfigEditFence<T>(
    questId: string,
    operation: (
      state: QuestTaskStateInspection,
      session: ClientSession,
    ) => Promise<T>,
    candidateWindow?: QuestTaskCandidateWindow,
  ): Promise<T> {
    fenceCalls.record(questId, windowOf(candidateWindow));
    return this.transaction.run((tx) =>
      operation({ ...fenceState }, mongoSessionOf(tx)),
    );
  }
}

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Quest.name, schema: QuestSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      // Injected by PointService; the quest writes never read them.
      { name: User.name, schema: UserSchema },
      { name: Point.name, schema: PointSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
    ]),
  ],
  controllers: [PointController],
  providers: [
    PointService,
    POINT_LEDGER_READ_PORT_PROVIDER,
    POINT_STORE_PORT_PROVIDER,
    // The real policy: it decides which saves reach the write.
    QuestEconomicMutationPolicy,
    // The audit rows, on their real model (inside the transaction when the
    // service passes its session).
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    {
      provide: QUEST_TASK_STATE_INSPECTOR,
      inject: [getConnectionToken()],
      useFactory: (connection: Connection) =>
        new RecordedConfigFence(connection),
    },
    {
      // Reached only by a campaign save that sends a banner; none does.
      provide: QuestMediaWriteService,
      useValue: {
        execute: async (...args: unknown[]) => {
          mediaWriteCalls.record(...args);
          throw new Error('the media write is not part of this slice');
        },
      },
    },
    {
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          analyticsCalls.record(...args);
        },
      },
    },
    // The controller's other routes; these steps never reach them.
    { provide: TasksService, useValue: {} },
    { provide: QuestMediaQaService, useValue: {} },
    { provide: QuestTaskCatalogService, useValue: {} },
    { provide: QuestRevisionService, useValue: {} },
    { provide: ReferralProgrammeService, useValue: {} },
  ],
})
class PointQuestWritesRecordedModule {}

type RouteStep = {
  name: string;
  fixture: Fixture;
  request: RecordedRequest;
  /** Something about the store or a collaborator; returns the undo. */
  fault?: (connection: Connection) => Promise<() => Promise<void>>;
};

/** The audit collection refuses every row, inside a transaction too. */
async function refuseAuditRows(connection: Connection) {
  const db = connection.db!;
  await db.command({
    collMod: 'admin_activity_events',
    validator: { $expr: false },
    validationAction: 'error',
  });
  return async () => {
    await db.command({ collMod: 'admin_activity_events', validator: {} });
  };
}

/** The config fence reports progress on the quest. */
async function progressExists() {
  fenceState = { ...NO_EFFECTS, has_progress: true };
  return async () => {
    fenceState = { ...NO_EFFECTS };
  };
}

const withoutField = (row: Record<string, unknown>, field: string) => {
  const copy = { ...row };
  delete copy[field];
  return copy;
};

const ROUTE_STEPS: RouteStep[] = [
  // ---- updateQuestTasks -------------------------------------------------
  {
    name: '01-tasks-scheduled-legacy-swaps-a-shop',
    fixture: {
      quests: [quest('scheduled')],
      offers: [...PLAIN_OFFERS, FREE_OFFER],
    },
    request: taskSave({
      tasks: [1, 2, 3, 4]
        .map((n) => sentTask(n))
        .concat([sentTask(6, { keyed: false })]),
    }),
  },
  {
    name: '02-tasks-live-legacy-reprices-and-drops-a-shop',
    fixture: { quests: [quest('live')], offers: MIRRORED_OFFERS },
    request: taskSave({
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
      ],
    }),
  },
  {
    name: '03-tasks-live-legacy-wording-only',
    fixture: { quests: [quest('live')], offers: MIRRORED_OFFERS },
    request: taskSave({
      tasks: [
        sentTask(1),
        sentTask(2, { wording: 'Shop 2: any order counts' }),
        sentTask(3),
        sentTask(4),
        sentTask(5),
      ],
    }),
  },
  {
    name: '04-tasks-unchanged-answer-without-a-write',
    fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
    request: taskSave({ tasks: UNCHANGED_TASKS }),
  },
  {
    name: '05-tasks-stale-config-revision-is-refused',
    fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
    request: taskSave({ tasks: UNCHANGED_TASKS, expected_config_revision: 2 }),
  },
  {
    name: '06-tasks-unknown-quest-is-not-found',
    fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
    request: taskSave({ tasks: UNCHANGED_TASKS }, MISSING_QUEST_ID),
  },
  {
    name: '07-tasks-a-switched-off-shop-is-refused',
    fixture: {
      quests: [quest('scheduled')],
      offers: [...PLAIN_OFFERS, SWITCHED_OFF_OFFER],
    },
    request: taskSave({
      tasks: [1, 2, 3, 4]
        .map((n) => sentTask(n))
        .concat([sentTask(7, { keyed: false })]),
    }),
  },
  {
    name: '08-tasks-scheduled-quest-needs-five-tasks',
    fixture: { quests: [quest('scheduled')], offers: PLAIN_OFFERS },
    request: taskSave({ tasks: [1, 2, 3, 4].map((n) => sentTask(n)) }),
  },
  {
    name: '09-tasks-absent-config-revision-matches-zero',
    fixture: {
      quests: [withoutField(quest('scheduled'), 'config_revision')],
      offers: [...PLAIN_OFFERS, FREE_OFFER],
    },
    request: taskSave({
      expected_config_revision: 0,
      tasks: [1, 2, 3, 4]
        .map((n) => sentTask(n))
        .concat([sentTask(6, { keyed: false })]),
    }),
  },
  {
    name: '10-tasks-live-task-v2-reprices-in-one-transaction',
    fixture: { quests: [quest('live', taskV2)], offers: MIRRORED_OFFERS },
    request: taskSave({
      reward_model: 'task_v2',
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
      ],
    }),
  },
  {
    name: '11-tasks-live-task-v2-audit-refused-rolls-back',
    fixture: { quests: [quest('live', taskV2)], offers: MIRRORED_OFFERS },
    request: taskSave({
      reward_model: 'task_v2',
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
      ],
    }),
    fault: refuseAuditRows,
  },
  {
    name: '12-tasks-scheduled-task-v2-reads-member-tiers-in-the-transaction',
    fixture: {
      quests: [quest('scheduled', taskV2)],
      offers: PLAIN_OFFERS,
      membershiptiers: [
        tier(TIER_GOLD_ID, 'Gold', true),
        tier(TIER_SILVER_ID, 'Silver', true),
      ],
    },
    request: taskSave({
      reward_model: 'task_v2',
      audience: {
        kind: 'membership_tiers',
        tier_ids: [TIER_SILVER_ID.toHexString(), TIER_GOLD_ID.toHexString()],
      },
      tasks: UNCHANGED_TASKS,
    }),
  },
  {
    name: '13-tasks-an-inactive-member-tier-is-refused-in-the-transaction',
    fixture: {
      quests: [quest('scheduled', taskV2)],
      offers: PLAIN_OFFERS,
      membershiptiers: [
        tier(TIER_GOLD_ID, 'Gold', true),
        tier(TIER_SILVER_ID, 'Silver', false),
      ],
    },
    request: taskSave({
      reward_model: 'task_v2',
      audience: {
        kind: 'membership_tiers',
        tier_ids: [TIER_GOLD_ID.toHexString(), TIER_SILVER_ID.toHexString()],
      },
      tasks: UNCHANGED_TASKS,
    }),
  },
  {
    name: '14-tasks-scheduled-task-v2-with-progress-is-frozen',
    fixture: { quests: [quest('scheduled', taskV2)], offers: PLAIN_OFFERS },
    request: taskSave({
      reward_model: 'task_v2',
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
        sentTask(5),
      ],
    }),
    fault: progressExists,
  },
  {
    name: '15-tasks-live-task-v2-with-frozen-state-is-refused',
    fixture: {
      quests: [
        quest('live', {
          ...taskV2,
          task_v2_state_frozen_at: at('2026-11-10T03:00:00.000Z'),
          task_v2_state_frozen_reason: 'outbox',
        }),
      ],
      offers: MIRRORED_OFFERS,
    },
    request: taskSave({
      reward_model: 'task_v2',
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
        sentTask(5),
      ],
    }),
  },
  {
    name: '16-tasks-ended-legacy-economics-are-refused',
    fixture: { quests: [quest('ended')], offers: MIRRORED_OFFERS },
    request: taskSave({
      tasks: [
        sentTask(1, { points: 75 }),
        sentTask(2),
        sentTask(3),
        sentTask(4),
        sentTask(5),
      ],
    }),
  },

  // ---- updateQuestRewards -----------------------------------------------
  {
    name: '20-prizes-scheduled-legacy-change',
    fixture: { quests: [quest('scheduled')] },
    request: prizeSave({
      rewards: [
        { rank: 1, reward: 1500, currency: 'thb' },
        { rank: 2, reward: 500 },
      ],
    }),
  },
  {
    name: '21-prizes-scheduled-task-v2-change-in-a-transaction',
    fixture: { quests: [quest('scheduled', taskV2)] },
    request: prizeSave({
      rewards: [{ rank: 1, reward: 1500, currency: 'THB' }],
      reward_distribution_mode: 'after_days',
      reward_distribution_delay_days: 3,
    }),
  },
  {
    name: '22-prizes-task-v2-with-progress-is-frozen-in-the-fence',
    fixture: { quests: [quest('scheduled', taskV2)] },
    request: prizeSave({ rewards: [{ rank: 1, reward: 1500 }] }),
    fault: progressExists,
  },
  {
    name: '23-prizes-live-task-v2-is-frozen-in-the-fence',
    fixture: { quests: [quest('live', taskV2)] },
    request: prizeSave({
      rewards: [
        { rank: 1, reward: 1000 },
        { rank: 2, reward: 300 },
      ],
      acknowledge_live_reward_change: true,
    }),
  },
  {
    name: '24-prizes-live-legacy-without-acknowledgement-is-refused',
    fixture: { quests: [quest('live')] },
    request: prizeSave({
      rewards: [
        { rank: 1, reward: 1000 },
        { rank: 2, reward: 300 },
      ],
    }),
  },
  {
    name: '25-prizes-live-legacy-adds-a-rank-with-acknowledgement',
    fixture: { quests: [quest('live')] },
    request: prizeSave({
      rewards: [
        { rank: 1, reward: 1000 },
        { rank: 2, reward: 300 },
      ],
      acknowledge_live_reward_change: true,
    }),
  },
  {
    name: '26-prizes-live-legacy-changing-a-saved-prize-is-refused',
    fixture: { quests: [quest('live')] },
    request: prizeSave({
      rewards: [{ rank: 1, reward: 900 }],
      acknowledge_live_reward_change: true,
    }),
  },
  {
    name: '27-prizes-unchanged-answer-without-a-write',
    fixture: { quests: [quest('scheduled')] },
    request: prizeSave({ rewards: STORED_PRIZES }),
  },
  {
    name: '28-prizes-stale-config-revision-is-refused',
    fixture: { quests: [quest('scheduled')] },
    request: prizeSave({
      expected_config_revision: 4,
      rewards: [{ rank: 1, reward: 1500 }],
    }),
  },
  {
    name: '29-prizes-unknown-quest-is-not-found',
    fixture: { quests: [quest('scheduled')] },
    request: prizeSave(
      { rewards: [{ rank: 1, reward: 1500 }] },
      MISSING_QUEST_ID,
    ),
  },
  {
    name: '30-prizes-an-empty-list-is-refused',
    fixture: { quests: [quest('scheduled')] },
    request: prizeSave({ rewards: [] }),
  },
  {
    name: '31-prizes-a-draft-revision-adds-the-draft-clause',
    fixture: {
      quests: [
        quest('scheduled', {
          revision_of: OTHER_QUEST_ID,
          publication_status: 'draft',
        }),
      ],
    },
    request: prizeSave({ rewards: [{ rank: 1, reward: 1500 }] }),
  },
  {
    name: '32-prizes-absent-config-revision-matches-zero',
    fixture: { quests: [withoutField(quest('scheduled'), 'config_revision')] },
    request: prizeSave({
      expected_config_revision: 0,
      rewards: [{ rank: 1, reward: 1500 }],
    }),
  },
  {
    name: '33-prizes-task-v2-absent-config-revision-joins-both-clauses',
    fixture: {
      quests: [withoutField(quest('scheduled', taskV2), 'config_revision')],
    },
    request: prizeSave({
      expected_config_revision: 0,
      rewards: [{ rank: 1, reward: 1500 }],
    }),
  },

  // ---- createQuest (campaign save, banner-less) -------------------------
  {
    name: '40-campaign-renames-a-legacy-quest',
    fixture: { quests: [quest('scheduled'), JANUARY_QUEST] },
    request: campaignSave({
      name: 'GGQ December',
      ...sentWindow('scheduled'),
      ...STORED_LINKS,
    }),
  },
  {
    name: '41-campaign-moves-a-task-v2-window-in-a-transaction',
    fixture: { quests: [quest('scheduled', taskV2), JANUARY_QUEST] },
    request: campaignSave({
      ...STORED_LINKS,
      start_date: '2026-12-01T17:00:00.000Z',
      end_date: '2026-12-30T16:59:59.999Z',
    }),
  },
  {
    name: '42-campaign-task-v2-window-move-with-progress-is-frozen',
    fixture: { quests: [quest('scheduled', taskV2)] },
    request: campaignSave({
      ...STORED_LINKS,
      start_date: '2026-12-01T17:00:00.000Z',
      end_date: '2026-12-30T16:59:59.999Z',
    }),
    fault: progressExists,
  },
  {
    name: '43-campaign-an-overlapping-window-is-refused',
    fixture: { quests: [quest('scheduled'), JANUARY_QUEST] },
    request: campaignSave({
      start_date: iso(WINDOWS.scheduled.start_date),
      end_date: '2027-01-10T16:59:59.999Z',
      ...STORED_LINKS,
    }),
  },
  {
    name: '44-campaign-a-sponsor-quest-skips-the-overlap-read',
    fixture: {
      quests: [
        quest('scheduled', { quest_type: 'sponsor', ...taskV2 }),
        { ...JANUARY_QUEST, ...WINDOWS.scheduled },
      ],
    },
    request: campaignSave({
      name: 'Sponsor December',
      ...sentWindow('scheduled'),
      ...STORED_LINKS,
    }),
  },
  {
    name: '45-campaign-stale-campaign-revision-is-refused',
    fixture: { quests: [quest('scheduled')] },
    request: campaignSave({
      campaign_revision: 1,
      name: 'GGQ December',
      ...sentWindow('scheduled'),
      ...STORED_LINKS,
    }),
  },
  {
    name: '46-campaign-absent-campaign-revision-matches-zero',
    fixture: {
      quests: [withoutField(quest('scheduled'), 'campaign_revision')],
    },
    request: campaignSave({
      campaign_revision: 0,
      name: 'GGQ December',
      ...sentWindow('scheduled'),
      ...STORED_LINKS,
    }),
  },
  {
    name: '47-campaign-unknown-quest-is-not-found',
    fixture: { quests: [quest('scheduled')] },
    request: campaignSave(
      { name: 'GGQ December', ...sentWindow('january'), ...STORED_LINKS },
      MISSING_QUEST_ID,
    ),
  },
  {
    name: '48-campaign-window-move-with-a-stale-config-revision',
    fixture: { quests: [quest('scheduled')] },
    request: campaignSave({
      ...STORED_LINKS,
      expected_config_revision: 2,
      start_date: '2026-12-01T17:00:00.000Z',
      end_date: '2026-12-30T16:59:59.999Z',
    }),
  },
  {
    name: '49-campaign-moves-a-legacy-window-without-a-transaction',
    fixture: { quests: [quest('scheduled')] },
    request: campaignSave({
      start_date: '2026-12-01T17:00:00.000Z',
      end_date: '2026-12-30T16:59:59.999Z',
      line: '',
    }),
  },
  {
    name: '50-campaign-a-social-link-change-on-a-live-quest-is-refused',
    fixture: { quests: [quest('live')] },
    request: campaignSave({
      ...sentWindow('live'),
      ...STORED_LINKS,
      line: 'https://example.test/line-2',
    }),
  },
  {
    // The DTO leaves an omitted link out of the patch, but the change check
    // reads an omitted link as empty, so a rename that sends no links counts
    // as a change to the social rewards: the config revision fence and its
    // increment apply.
    name: '51-campaign-a-rename-without-the-links-counts-as-an-economic-change',
    fixture: { quests: [quest('scheduled')] },
    request: campaignSave({ name: 'GGQ December', ...sentWindow('scheduled') }),
  },

  // ---- closeQuest ---------------------------------------------------------
  {
    name: '60-close-a-published-quest',
    fixture: { quests: [quest('live')] },
    request: close({}),
  },
  {
    name: '61-close-revision-zero-matches-an-absent-revision',
    fixture: { quests: [withoutField(quest('live'), 'campaign_revision')] },
    request: close({ expected_campaign_revision: 0 }),
  },
  {
    name: '62-close-a-draft-revision-is-refused',
    fixture: {
      quests: [
        quest('scheduled', {
          revision_of: OTHER_QUEST_ID,
          publication_status: 'draft',
        }),
      ],
    },
    request: close({}),
  },
  {
    name: '63-close-a-closed-quest-is-refused',
    fixture: { quests: [quest('live', { status: 'close' })] },
    request: close({}),
  },
  {
    name: '64-close-stale-campaign-revision-is-refused',
    fixture: { quests: [quest('live')] },
    request: close({ expected_campaign_revision: 1 }),
  },
  {
    name: '65-close-an-unknown-quest-is-refused',
    fixture: { quests: [quest('live')] },
    request: close({ quest_id: MISSING_QUEST_ID.toHexString() }),
  },

  // ---- createQuest (a new campaign) --------------------------------------
  {
    name: '70-create-without-banners-is-refused-after-the-overlap-read',
    fixture: { quests: [quest('live')] },
    request: {
      method: 'POST',
      path: '/point/create-quest',
      body: {
        request_key: 'quest-campaign:recorded-0002',
        campaign_revision: 0,
        expected_config_revision: 0,
        name: 'GGQ December',
        ...sentWindow('scheduled'),
      },
    },
  },
  {
    name: '71-create-over-another-campaign-is-refused',
    fixture: { quests: [quest('scheduled')] },
    request: {
      method: 'POST',
      path: '/point/create-quest',
      body: {
        request_key: 'quest-campaign:recorded-0003',
        campaign_revision: 0,
        expected_config_revision: 0,
        name: 'GGQ December again',
        ...sentWindow('scheduled'),
      },
    },
  },
];

describeLocalMongo(
  'point.service quest writes, recorded (#6403 Part 11, PR A, slice 4)',
  () => {
    /** Fixtures and row reads: a connection that does not monitor commands. */
    let quiet: Connection | undefined;
    const quietRef = (): Connection => quiet!;
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

    const effects: Record<string, EffectSource> = {
      commands: scrubbed(mongoCommandLog(connRef, COLLECTIONS, summarize)),
      transactions: transactionEnds(connRef),
      quests: scrubbed(changedRowsIn(quietRef, 'quests'), { sortKeys: true }),
      offers: changedRowsIn(quietRef, 'offers'),
      admin_activity_events: scrubbed(
        changedRowsIn(quietRef, 'admin_activity_events'),
        { sortKeys: true },
      ),
      'QuestTaskStateInspector.withTaskConfigEditFence': fenceCalls.source,
      'QuestMediaWriteService.execute': mediaWriteCalls.source,
      'AnalyticsService.capture': analyticsCalls.source,
      errors: loggerErrorLog(),
    };

    const { replay, connection } = useRecordedApp(
      'point-quest-writes',
      baseMongoUri!,
      {
        modules: [PointQuestWritesRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
        env: {
          // Read per request; unset is today's production gate.
          QUEST_REVISION_WORKFLOW_ENABLED: undefined,
          REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
        },
        mongo: { monitorCommands: true },
        effects,
      },
    );

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };

    beforeAll(async () => {
      // Every id this process mints is the frozen time, a fixed process part
      // and a counter that each step starts at zero.
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0xb4, 4, 0x11]);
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

    /** Empties what the slice touches and seeds `fixture`. */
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
      objectId.index = 0;
      serverIds.clear();
      transactionNumbers.clear();
      let sequence = 0;
      jest
        .mocked(randomUUID)
        .mockImplementation(
          () =>
            `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
        );
    }

    it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        await resetTo(step.fixture);
        const undo = await step.fault?.(quietRef());
        try {
          await replay(name, step.request);
        } finally {
          await undo?.();
        }
      },
    );
  },
);
