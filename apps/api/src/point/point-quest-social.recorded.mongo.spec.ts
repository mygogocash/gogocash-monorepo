import {
  Injectable,
  Logger,
  Module,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { map } from 'rxjs';
import mongoose, { Types, type Connection, type mongo } from 'mongoose';
import request from 'supertest';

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
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import { legacyQuestPayoutConfigChecksum } from 'src/tasks/legacy-reward-manifest';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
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
 * #6403 Part 11, PR A (slice 5, plan id 11r-5): the legacy social rewards of
 * `point/point.service.ts`, recorded on main before their calls move behind
 * the data-access layer (move 11d).
 *
 * The call sites, by method: `getQuestSocial` (Quest findOne sorted, then the
 * member's SocialReward rows), `questSocial` (the reconciled legacy GGQ, then
 * the keyed SocialReward upsert) and `updateQuestSocial` (the member's
 * SocialReward row, its reconciled quest, the count of rewarded rows for the
 * cap, the 50-point credit through `addPointsToUser`, the guarded
 * `reward_status` flip and the read of a concurrent winner). Every one is
 * reached through its route: `GET /point/get-quest-social`,
 * `PATCH /point/quest-social/:type/:action` and
 * `PATCH /point/update-quest-social/:id`.
 *
 * The credit runs as it is (slice 1 records `addPointsToUser` on its own), so
 * its Point upsert, its analytics capture and its quest projection refresh
 * appear in the steps too. The race between the credit and the flip is
 * recorded at that seam: the projection refresh stand-in, which the claim
 * calls after the credit and before the flip, changes the row through the
 * quiet connection (steps u17, u18). One plain test (not a recording) sends
 * two identical claims at once and checks they credit once.
 *
 * Every step starts from its own fixture: each collection the slice touches is
 * emptied and seeded again and the ObjectId counter starts at zero, so a step
 * never depends on the steps before it. Fixtures are written and row changes
 * are read through a second connection that does not monitor commands, so a
 * step's `commands` hold only what the service sent. Ids the server mints for
 * an upsert are named in the order a step shows them.
 *
 * The harness pieces come from slices 1 and 2
 * (`point-service.recorded.mongo.spec.ts`,
 * `point-quest-admin-reads.recorded.mongo.spec.ts`), copied rather than
 * shared so the slices stay independent: the quiet second connection, the
 * server-minted id namer, `sortedKeys`, `wire`, the sort pairs, the extended
 * command summary, the failing view and the error log.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Every collection the slice reads or writes. */
const COLLECTIONS = ['quests', 'socialrewards', 'points'] as const;

type CollectionName = (typeof COLLECTIONS)[number];
type Fixture = Partial<Record<CollectionName, Record<string, unknown>[]>>;

const SEEDED_ID_PREFIX = '64035e';
const oid = (suffix: string) =>
  new Types.ObjectId(`${SEEDED_ID_PREFIX}${suffix.padStart(18, '0')}`);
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

/** The caller of every step but the ones that name another. */
const M1 = oid('201');
/** Another member, whose rows the caller must never see or claim. */
const M2 = oid('202');

const memberCaller = (id: Types.ObjectId | string) => ({
  sub: typeof id === 'string' ? id : id.toHexString(),
});
const MEMBER = memberCaller(M1);

// ---------------------------------------------------------------------------
// Quests (frozen clock: 12:00 on 15/11/2026 in Bangkok)
// ---------------------------------------------------------------------------

/** November 2026 in Bangkok. */
const NOV_START = at('2026-10-31T17:00:00.000Z');
const NOV_END = at('2026-11-30T16:59:59.999Z');

function quest(suffix: string, extra: Record<string, unknown> = {}) {
  return {
    _id: oid(`1${suffix}`),
    name: `Recorded quest ${suffix}`,
    description_en: `Recorded quest ${suffix} for the social rewards`,
    quest_type: 'ggq',
    status: 'open',
    publication_status: 'published',
    timezone: 'Asia/Bangkok',
    start_date: NOV_START,
    end_date: NOV_END,
    rewards: [
      { rank: 1, reward: 1000, currency: 'THB' },
      { rank: 2, reward: 500, currency: 'THB' },
    ],
    tasks: [],
    facebook_page: 'https://facebook.gogocash.test/page',
    facebook_post: 'https://facebook.gogocash.test/page/posts/1',
    line: '',
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...extra,
  };
}

/**
 * `row` reconciled at version 1, with the checksum of its own payout config
 * (computed, not written out: it is a SHA-256 under a field the secret
 * scanner reads as a credential).
 */
function reconciled<T extends Record<string, unknown>>(row: T) {
  return {
    ...row,
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    legacy_payout_config_checksum: legacyQuestPayoutConfigChecksum(
      row as unknown as Parameters<typeof legacyQuestPayoutConfigChecksum>[0],
    ),
  };
}

/**
 * The reconciled legacy GGQ of November with no `reward_model` field (a
 * historical row). Its Facebook page and post are set and its LINE is not, so
 * it offers facebook follow, like, comment and reply: four pairs.
 */
const LIVE = reconciled(quest('01', { name: 'November GGQ' }));
/**
 * Ties LIVE on start date with a lower id and is inserted first; marked
 * `legacy_v1` and offers LINE add_friend as well.
 */
const TIE = reconciled(
  quest('00', {
    name: 'Tied GGQ',
    reward_model: 'legacy_v1',
    line: 'https://line.gogocash.test/add',
  }),
);
// Each decoy below starts after LIVE and differs from a claimable quest in
// one respect, so a read that drops that clause takes it instead.
const SPONSOR = reconciled(
  quest('02', {
    name: 'Sponsor quest',
    quest_type: 'sponsor',
    start_date: at('2026-11-02T00:00:00.000Z'),
  }),
);
const DRAFT = reconciled(
  quest('03', {
    name: 'Draft GGQ',
    publication_status: 'draft',
    start_date: at('2026-11-03T00:00:00.000Z'),
  }),
);
const CLOSED = reconciled(
  quest('04', {
    name: 'Closed GGQ',
    status: 'close',
    start_date: at('2026-11-04T00:00:00.000Z'),
  }),
);
const NOT_STARTED = reconciled(
  quest('05', {
    name: 'Future GGQ',
    start_date: at('2026-11-20T00:00:00.000Z'),
  }),
);
const ENDED = reconciled(
  quest('06', {
    name: 'Ended GGQ',
    start_date: at('2026-11-05T00:00:00.000Z'),
    end_date: at('2026-11-10T00:00:00.000Z'),
  }),
);
/** Live and newer, but scored by tasks: the social list takes it, a claim does not. */
const TASK_GGQ = reconciled(
  quest('07', {
    name: 'Task GGQ',
    reward_model: 'task_v2',
    start_date: at('2026-11-06T00:00:00.000Z'),
  }),
);
/** Live and newer, but its reconciliation has not finished. */
const PENDING = {
  ...reconciled(
    quest('08', {
      name: 'Unreconciled GGQ',
      start_date: at('2026-11-07T00:00:00.000Z'),
    }),
  ),
  legacy_payout_reconciliation_status: 'pending',
};
/** Live and newer, but reconciled at another version. */
const OTHER_VERSION = {
  ...reconciled(
    quest('09', {
      name: 'Version 2 GGQ',
      start_date: at('2026-11-08T00:00:00.000Z'),
    }),
  ),
  legacy_payout_reconciliation_version: 2,
};

/** Every quest a claim must pass over, around the claimable ones. */
const CLAIM_DECOYS = [
  SPONSOR,
  DRAFT,
  CLOSED,
  NOT_STARTED,
  ENDED,
  TASK_GGQ,
  PENDING,
  OTHER_VERSION,
];
const CLAIM_QUESTS = [TIE, LIVE, ...CLAIM_DECOYS];
/** The quests of the social list without TASK_GGQ, PENDING and OTHER_VERSION. */
const LIST_QUESTS = [TIE, LIVE, SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED];

/** LIVE with its Facebook page changed after it was reconciled. */
const TAMPERED = {
  ...LIVE,
  facebook_page: 'https://facebook.gogocash.test/another-page',
};
/** LIVE reconciled with no checksum stored. */
const NO_CHECKSUM = without(LIVE, 'legacy_payout_config_checksum');

// ---------------------------------------------------------------------------
// Social reward rows
// ---------------------------------------------------------------------------

/** The legacy payout key, written out so a change to its form fails here. */
const socialKey = (
  questId: string,
  type: string,
  action: string,
  userId: Types.ObjectId,
) =>
  `legacy:quest:${questId}:social:${type}:${action}:user:${userId.toHexString()}`;

function socialRow(
  suffix: string,
  userId: Types.ObjectId,
  questId: Types.ObjectId,
  type: string,
  action: string,
  rewarded: boolean,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`3${suffix}`),
    user_id: userId,
    quest_id: questId,
    reward_status: rewarded,
    type,
    action,
    legacy_payout_key: socialKey(questId.toHexString(), type, action, userId),
    createdAt: at('2026-11-10T03:00:00.000Z'),
    updatedAt: at('2026-11-10T03:00:00.000Z'),
    __v: 0,
    ...extra,
  };
}

const R_FOLLOW_PENDING = socialRow(
  '01',
  M1,
  LIVE._id,
  'facebook',
  'follow',
  false,
);
const R_LIKE_DONE = socialRow('02', M1, LIVE._id, 'facebook', 'like', true);
const R_COMMENT_DONE = socialRow(
  '03',
  M1,
  LIVE._id,
  'facebook',
  'comment',
  true,
);
const R_REPLY_DONE = socialRow('04', M1, LIVE._id, 'facebook', 'reply', true);
/** M2's own follow claim on LIVE. */
const R_OTHER_MEMBER = socialRow(
  '05',
  M2,
  LIVE._id,
  'facebook',
  'follow',
  false,
);
/** The caller's rewarded follow on a quest that has ended. */
const R_ENDED_QUEST = socialRow(
  '06',
  M1,
  ENDED._id,
  'facebook',
  'follow',
  true,
);
/** A historical rewarded row with no payout key, of a pair no quest offers now. */
const R_HISTORICAL = without(
  socialRow('07', M1, LIVE._id, 'facebook', 'share', true),
  'legacy_payout_key',
);
/** A pending LINE claim on LIVE, which does not offer LINE. */
const R_LINE_PENDING = socialRow(
  '08',
  M1,
  LIVE._id,
  'line',
  'add_friend',
  false,
);
/** A pending comment claim on LIVE with no payout key. */
const R_UNKEYED_PENDING = without(
  socialRow('09', M1, LIVE._id, 'facebook', 'comment', false),
  'legacy_payout_key',
);
/** A pending follow claim on the quest scored by tasks. */
const R_TASK_QUEST_PENDING = socialRow(
  '10',
  M1,
  TASK_GGQ._id,
  'facebook',
  'follow',
  false,
);

const FOLLOW_KEY = R_FOLLOW_PENDING.legacy_payout_key;

/** The ledger row an earlier attempt of the follow claim already wrote. */
function earlierCredit(point: number) {
  return {
    _id: oid('501'),
    user_id: M1,
    point,
    conversion_id: 0,
    type: 'add',
    action: `reward_quest_social:facebook:follow:${R_FOLLOW_PENDING._id.toHexString()}`,
    idempotency_key: FOLLOW_KEY,
    createdAt: at('2026-11-12T03:00:00.000Z'),
    updatedAt: at('2026-11-12T03:00:00.000Z'),
    __v: 0,
  };
}

/** Another member's ledger row: no claim may read or change it. */
const LEDGER_DECOY = {
  _id: oid('502'),
  user_id: M2,
  point: 50,
  conversion_id: 0,
  type: 'add',
  action: `reward_quest_social:facebook:follow:${R_OTHER_MEMBER._id.toHexString()}`,
  idempotency_key: R_OTHER_MEMBER.legacy_payout_key,
  createdAt: at('2026-11-12T03:00:00.000Z'),
  updatedAt: at('2026-11-12T03:00:00.000Z'),
  __v: 0,
};

// ---------------------------------------------------------------------------
// Server-minted ids and the scrub
// ---------------------------------------------------------------------------

const OBJECT_ID = /^[0-9a-f]{24}$/;
/**
 * Every id this process mints: the frozen clock (12:00 on 15/11/2026 in
 * Bangkok) and the pinned process part (`PROCESS_UNIQUE` below).
 */
const CLIENT_ID_PREFIX = `${Math.floor(
  Date.parse('2026-11-15T05:00:00.000Z') / 1000,
)
  .toString(16)
  .padStart(8, '0')}060400035e`;

/**
 * Ids the server minted during the current step (an upsert that inserts),
 * named in the order the step shows them. Reset before each step.
 */
const serverIds = new Map<string, string>();

/** The current run's database name, which a store error's text carries. */
let databaseName = '';

/**
 * A recorded value with each server-minted id replaced by its name and the
 * run's database name by `<database>`. Every other value stays exact.
 */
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
    return databaseName ? value.split(databaseName).join('<database>') : value;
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
 * Object keys in sorted order. MongoDB lays out a row an upsert creates in an
 * order of its own that changes between runs; the replay ignores key order,
 * and sorting keeps a re-record byte-identical.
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
 * The shared summary, plus what it drops from these calls: a find's sort as
 * ordered pairs and its `maxTimeMS`, a findAndModify's projection and sort, a
 * pipeline in full (the cap's count is an aggregate), and whether the command
 * ran inside a transaction (only a transaction's commands send `autocommit`).
 */
function summarize(commandName: string, command: Record<string, unknown>) {
  const inTransaction = command.autocommit === false;
  return summarizeMongoCommand(commandName, command).map((row) => {
    const out: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
    };
    if (commandName === 'find') {
      out.sort = sortPairs(command.sort);
      if (command.maxTimeMS !== undefined) out.maxTimeMS = command.maxTimeMS;
    }
    if (commandName === 'findAndModify') {
      out.fields = wire(command.fields ?? null);
      out.sort = wire(command.sort ?? null);
    }
    if (commandName === 'aggregate' && Array.isArray(command.pipeline)) {
      out.pipeline = (command.pipeline as Record<string, unknown>[]).map(
        (stage) =>
          stage.$sort === undefined
            ? wire(stage)
            : { $sort: sortPairs(stage.$sort) },
      );
    }
    out.inTransaction = inTransaction;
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
 * The rows a step changed in `name`, with server-minted ids named and keys
 * sorted. A collection the step turned into a failing view has no rows to
 * read, so it records none.
 */
function changedRows(
  connection: () => Connection,
  name: CollectionName,
): EffectSource {
  const source = scrubbed(changedRowsIn(connection, name), { sortKeys: true });
  return {
    begin: async () => {
      if (name !== refusedCollection) await source.begin();
    },
    end: async () => (name === refusedCollection ? [] : source.end()),
  };
}

/**
 * A claim's first call answers the row its upsert just inserted, and the
 * server mints that row's `_id` from its own clock and machine bytes, so the
 * answer differs on every run. This interceptor, which lives only in this
 * spec's module, turns a handler's result into JSON as Nest's response would
 * and names each server-minted id in it, as the effects do. An answer that
 * holds such a row also has its keys sorted: MongoDB lays out a row an upsert
 * creates in an order of its own that changes between runs, and the replay
 * compares the answer's bytes. Every other answer stays exact, and an error
 * answer never passes through it.
 */
@Injectable()
class NameServerMintedIds implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      map((body: unknown) => {
        if (body === undefined || body === null) return body;
        const named = scrub(JSON.parse(JSON.stringify(body)));
        return serverIds.size > 0 ? sortedKeys(named) : named;
      }),
    );
  }
}

// ---------------------------------------------------------------------------
// Stand-ins
// ---------------------------------------------------------------------------

const analyticsCalls = callLog();
const projectionCalls = callLog();
/** Set by a step whose quest projection refresh fails. */
let projectionFails = false;
/**
 * Run once by the projection refresh stand-in: the seam between the claim's
 * credit and its `reward_status` flip, where a competing request can win.
 */
let atRefresh: (() => Promise<void>) | undefined;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Quest.name, schema: QuestSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: Point.name, schema: PointSchema },
      // Injected by PointService; the social rewards never use them.
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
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
    {
      // Captured once per fresh credit.
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          analyticsCalls.record(...args);
        },
      },
    },
    {
      // Refreshed after a `reward_quest_social:*` credit, before the flip.
      provide: QuestProvisionalScoreService,
      useValue: {
        refreshPointDerivedProjection: async (id: unknown) => {
          projectionCalls.record(String(id));
          const hook = atRefresh;
          atRefresh = undefined;
          await hook?.();
          if (projectionFails) throw new Error('projection down');
        },
      },
    },
    // PointService's quest collaborators; the social rewards never call them.
    { provide: QuestMediaWriteService, useValue: {} },
    { provide: QuestEconomicMutationPolicy, useValue: {} },
    // The controller's other routes; these steps never reach them.
    { provide: TasksService, useValue: {} },
    { provide: QuestMediaQaService, useValue: {} },
    { provide: QuestTaskCatalogService, useValue: {} },
    { provide: QuestRevisionService, useValue: {} },
    { provide: ReferralProgrammeService, useValue: {} },
    { provide: APP_INTERCEPTOR, useClass: NameServerMintedIds },
  ],
})
class PointQuestSocialRecordedModule {}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

type Fault = (connection: Connection) => Promise<() => Promise<void>>;

type RouteStep = {
  name: string;
  fixture: Fixture;
  caller: Record<string, unknown>;
  request: RecordedRequest;
  /** Something wrong with the store or a collaborator; returns the undo. */
  fault?: Fault;
};

const LIST: RecordedRequest = {
  method: 'GET',
  path: '/point/get-quest-social',
};
const CLAIM = (type: string, action: string): RecordedRequest => ({
  method: 'PATCH',
  path: `/point/quest-social/${type}/${action}`,
});
const COMPLETE = (id: Types.ObjectId | string): RecordedRequest => ({
  method: 'PATCH',
  path: `/point/update-quest-social/${typeof id === 'string' ? id : id.toHexString()}`,
});

/**
 * Replaces `collection` with a view whose every read fails (its pipeline
 * divides by zero over one row); a write to it is refused as well. The undo
 * puts an empty collection back with the model's indexes.
 */
function refuse(collection: CollectionName, schema: mongoose.Schema): Fault {
  return async (connection) => {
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
      for (const [fields, options] of schema.indexes()) {
        await db
          .collection(collection)
          .createIndex(
            fields as mongo.IndexSpecification,
            options as mongo.CreateIndexesOptions,
          );
      }
    };
  };
}

const refreshFails: Fault = async () => {
  projectionFails = true;
  return async () => {
    projectionFails = false;
  };
};

/** A competing claim flips the follow row between the credit and the flip. */
const competitorFlipsFirst: Fault = async (connection) => {
  atRefresh = async () => {
    await connection
      .collection('socialrewards')
      .updateOne(
        { _id: R_FOLLOW_PENDING._id },
        { $set: { reward_status: true } },
      );
  };
  return async () => {
    atRefresh = undefined;
  };
};

/** The follow row is erased between the credit and the flip. */
const rowErasedMidClaim: Fault = async (connection) => {
  atRefresh = async () => {
    await connection
      .collection('socialrewards')
      .deleteOne({ _id: R_FOLLOW_PENDING._id });
  };
  return async () => {
    atRefresh = undefined;
  };
};

const ROUTE_STEPS: RouteStep[] = [
  // --- The member's social rewards list (getQuestSocial) ------------------
  {
    name: 'g01-list-shows-the-newest-live-ggq-and-every-row-of-the-member',
    fixture: {
      quests: LIST_QUESTS,
      socialrewards: [
        R_FOLLOW_PENDING,
        R_LIKE_DONE,
        R_OTHER_MEMBER,
        R_ENDED_QUEST,
        R_HISTORICAL,
      ],
    },
    caller: MEMBER,
    request: LIST,
  },
  {
    name: 'g02-list-takes-a-newer-live-ggq-whatever-its-reconciliation',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: LIST,
  },
  {
    name: 'g03-list-for-a-member-with-no-rows',
    fixture: { quests: LIST_QUESTS, socialrewards: [R_OTHER_MEMBER] },
    caller: MEMBER,
    request: LIST,
  },
  {
    name: 'g04-list-with-no-live-ggq-is-refused',
    fixture: {
      quests: [SPONSOR, DRAFT, CLOSED, NOT_STARTED, ENDED],
      socialrewards: [R_FOLLOW_PENDING],
    },
    caller: MEMBER,
    request: LIST,
  },
  {
    name: 'g05-list-for-a-caller-id-that-is-not-an-id',
    fixture: { quests: LIST_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: memberCaller('not-a-member-id'),
    request: LIST,
  },
  {
    name: 'g06-quest-store-refuses-the-list',
    fixture: { socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: LIST,
    fault: refuse('quests', QuestSchema),
  },
  {
    name: 'g07-social-store-refuses-the-list',
    fixture: { quests: LIST_QUESTS },
    caller: MEMBER,
    request: LIST,
    fault: refuse('socialrewards', SocialRewardSchema),
  },

  // --- Starting a claim (questSocial) -------------------------------------
  {
    name: 'c01-first-claim-stores-a-pending-row-on-the-reconciled-ggq',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [R_OTHER_MEMBER, R_ENDED_QUEST],
    },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c02-repeated-claim-returns-the-stored-row',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c03-claim-of-a-rewarded-pair-returns-the-rewarded-row',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LIKE_DONE] },
    caller: MEMBER,
    request: CLAIM('facebook', 'like'),
  },
  {
    name: 'c04-padded-identity-is-trimmed',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: CLAIM('%20facebook%20', 'reply%20'),
  },
  {
    name: 'c05-identity-with-a-colon-is-refused-before-any-read',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: CLAIM('facebook', 'fol:low'),
  },
  {
    name: 'c06-pair-the-quest-does-not-offer-is-refused',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: CLAIM('line', 'add_friend'),
  },
  {
    name: 'c07-pair-no-client-ever-sent-is-refused',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: CLAIM('facebook', 'share'),
  },
  {
    name: 'c08-no-reconciled-legacy-ggq-is-refused',
    fixture: { quests: CLAIM_DECOYS },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c09-claim-on-a-quest-marked-legacy-v1',
    fixture: { quests: [TIE, ...CLAIM_DECOYS] },
    caller: MEMBER,
    request: CLAIM('line', 'add_friend'),
  },
  {
    name: 'c10-quest-config-changed-after-reconciliation-is-refused',
    fixture: { quests: [TAMPERED, ...CLAIM_DECOYS] },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c11-quest-with-no-checksum-is-refused',
    fixture: { quests: [NO_CHECKSUM, ...CLAIM_DECOYS] },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c12-claim-for-a-caller-id-that-is-not-an-id',
    fixture: { quests: CLAIM_QUESTS },
    caller: memberCaller('not-a-member-id'),
    request: CLAIM('facebook', 'follow'),
  },
  {
    name: 'c13-quest-store-refuses-the-claim',
    fixture: {},
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
    fault: refuse('quests', QuestSchema),
  },
  {
    name: 'c14-social-store-refuses-the-claim-write',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: CLAIM('facebook', 'follow'),
    fault: refuse('socialrewards', SocialRewardSchema),
  },

  // --- Completing a claim (updateQuestSocial) -----------------------------
  {
    name: 'u01-claim-credits-50-points-and-marks-the-row-rewarded',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [R_FOLLOW_PENDING, R_LIKE_DONE, R_OTHER_MEMBER],
      points: [LEDGER_DECOY],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u02-claim-of-a-rewarded-row-returns-it-unchanged',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LIKE_DONE] },
    caller: MEMBER,
    request: COMPLETE(R_LIKE_DONE._id),
  },
  {
    name: 'u03-claim-of-another-members-row-is-not-found',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_OTHER_MEMBER] },
    caller: MEMBER,
    request: COMPLETE(R_OTHER_MEMBER._id),
  },
  {
    name: 'u04-claim-of-an-unknown-row-is-not-found',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(oid('399')),
  },
  {
    name: 'u05-claim-of-an-id-that-is-not-an-id',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE('not-a-row-id'),
  },
  {
    name: 'u06-claim-for-a-caller-id-that-is-not-an-id',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: memberCaller('not-a-member-id'),
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u07-claim-on-an-unreconciled-quest-is-refused',
    fixture: {
      quests: [
        { ...LIVE, legacy_payout_reconciliation_status: 'pending' },
        ...CLAIM_DECOYS,
      ],
      socialrewards: [R_FOLLOW_PENDING],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u08-claim-on-a-quest-scored-by-tasks-is-refused',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_TASK_QUEST_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_TASK_QUEST_PENDING._id),
  },
  {
    name: 'u09-claim-on-a-quest-reconciled-at-another-version-is-refused',
    fixture: {
      quests: [
        { ...LIVE, legacy_payout_reconciliation_version: 2 },
        ...CLAIM_DECOYS,
      ],
      socialrewards: [R_FOLLOW_PENDING],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u10-claim-after-the-quest-config-changed-is-refused',
    fixture: {
      quests: [TAMPERED, ...CLAIM_DECOYS],
      socialrewards: [R_FOLLOW_PENDING],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u11-claim-of-a-pair-the-quest-does-not-offer-is-refused',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_LINE_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_LINE_PENDING._id),
  },
  {
    name: 'u12-claim-of-a-row-without-its-payout-key-is-refused',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_UNKEYED_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_UNKEYED_PENDING._id),
  },
  {
    name: 'u13-claim-at-the-cap-counts-an-unkeyed-rewarded-row',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [
        R_FOLLOW_PENDING,
        R_LIKE_DONE,
        R_COMMENT_DONE,
        R_REPLY_DONE,
        // Rewarded with no payout key, of a pair LIVE does not offer: counted.
        R_HISTORICAL,
        // Rewarded, but another member's or another quest's: not counted.
        { ...R_OTHER_MEMBER, reward_status: true },
        R_ENDED_QUEST,
      ],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u13a-claim-one-under-the-cap-is-credited',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [
        R_FOLLOW_PENDING,
        R_LIKE_DONE,
        R_COMMENT_DONE,
        R_REPLY_DONE,
        { ...R_OTHER_MEMBER, reward_status: true },
        R_ENDED_QUEST,
      ],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u14-claim-with-the-credit-already-in-the-ledger',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [R_FOLLOW_PENDING],
      points: [earlierCredit(50), LEDGER_DECOY],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u15-claim-whose-ledger-key-holds-another-amount-is-refused',
    fixture: {
      quests: CLAIM_QUESTS,
      socialrewards: [R_FOLLOW_PENDING],
      points: [earlierCredit(40)],
    },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
  },
  {
    name: 'u16-claim-keeps-the-credit-when-the-projection-refresh-fails',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: refreshFails,
  },
  {
    name: 'u17-claim-returns-the-winner-when-a-competitor-flips-first',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: competitorFlipsFirst,
  },
  {
    name: 'u18-claim-whose-row-is-erased-mid-claim-is-refused',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: rowErasedMidClaim,
  },
  {
    name: 'u19-ledger-store-refuses-the-credit-and-the-row-stays-pending',
    fixture: { quests: CLAIM_QUESTS, socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: refuse('points', PointSchema),
  },
  {
    name: 'u20-social-store-refuses-the-claim-read',
    fixture: { quests: CLAIM_QUESTS },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: refuse('socialrewards', SocialRewardSchema),
  },
  {
    name: 'u21-quest-store-refuses-the-claim-read',
    fixture: { socialrewards: [R_FOLLOW_PENDING] },
    caller: MEMBER,
    request: COMPLETE(R_FOLLOW_PENDING._id),
    fault: refuse('quests', QuestSchema),
  },
];

describeLocalMongo(
  'point.service legacy social rewards, recorded (#6403 Part 11r-5, PR A)',
  () => {
    /** Fixtures and row reads: a connection that does not monitor commands. */
    let quiet: Connection | undefined;
    const quietRef = (): Connection => quiet!;
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = {};

    const effects: Record<string, EffectSource> = {
      commands: scrubbed(mongoCommandLog(connRef, COLLECTIONS, summarize)),
      socialrewards: changedRows(quietRef, 'socialrewards'),
      points: changedRows(quietRef, 'points'),
      'AnalyticsService.capture': scrubbed(analyticsCalls.source),
      // The refresh gets the credited row's id, server-minted on an upsert.
      'QuestProvisionalScoreService.refreshPointDerivedProjection': scrubbed(
        projectionCalls.source,
      ),
      warnings: scrubbed(loggerWarningLog()),
      errors: scrubbed(loggerErrorLog()),
    };

    const { replay, connection, server } = useRecordedApp(
      'point-quest-social',
      baseMongoUri!,
      {
        modules: [PointQuestSocialRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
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
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 0x5e]);
      databaseName = connection().name;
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
    }

    function callAs(who: Record<string, unknown>): void {
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, who);
    }

    describe('routes', () => {
      it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          callAs(step.caller);
          const undo = await step.fault?.(quietRef());
          try {
            await replay(name, step.request);
          } finally {
            await undo?.();
          }
        },
      );
    });

    /**
     * Not a recording: two identical completions of one claim at once. Both
     * answer the rewarded row, the ledger holds one 50-point credit under the
     * claim's payout key, and analytics hears of it once.
     */
    it('two identical claim completions at once credit once', async () => {
      await resetTo({
        quests: CLAIM_QUESTS,
        socialrewards: [R_FOLLOW_PENDING],
      });
      callAs(MEMBER);
      analyticsCalls.source.begin();
      const send = () =>
        request(server())
          .patch(
            `/point/update-quest-social/${R_FOLLOW_PENDING._id.toHexString()}`,
          )
          .send();
      const answers = await Promise.all([send(), send()]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      for (const answer of answers) {
        expect(answer.body._id).toBe(R_FOLLOW_PENDING._id.toHexString());
        expect(answer.body.reward_status).toBe(true);
      }
      const credits = await quietRef()
        .collection('points')
        .find({ user_id: M1 })
        .toArray();
      expect(credits).toHaveLength(1);
      expect(credits[0].idempotency_key).toBe(FOLLOW_KEY);
      expect(credits[0].point).toBe(50);
      expect(analyticsCalls.source.end()).toHaveLength(1);
      const row = await quietRef()
        .collection('socialrewards')
        .findOne({ _id: R_FOLLOW_PENDING._id });
      expect(row?.reward_status).toBe(true);
    });
  },
);
