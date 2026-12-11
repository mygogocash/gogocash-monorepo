import path from 'node:path';

import { Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';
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
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { adminPointLedgerKey } from './admin-point-grant';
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
 * #6403 Part 11, PR A (first slice): the Point ledger half of
 * `point/point.service.ts`, recorded on main before its calls move behind the
 * data-access layer.
 *
 * Routes (`recorded/point-service/`): the member balance (`GET /point`), the
 * invited-friends list (`GET /point/referral-list`), the monthly sums
 * (`GET /point/get-my-point-sum-all-month`) and the operator's points grant
 * (`POST /point/admin-create-point`, its transaction, recipient checks and
 * refusals). Service calls no route reaches (`recorded/point-service-calls/`):
 * `netPointsForAction`, `addPointsToUser`, `removePointsFromUser` and
 * `hasOtherPurchaseCredit`.
 *
 * Every step starts from its own fixture: each collection the slice touches is
 * emptied and seeded again, and the ObjectId counter starts at zero, so a step
 * never depends on the steps before it. Fixtures are written and row changes
 * are read through a second connection that does not monitor commands, so a
 * step's `commands` hold only what the service sent.
 *
 * A grant's ledger key is a SHA-256 under a field named `idempotency_key`,
 * which the secret scanner takes for a credential. Every such key is replaced
 * by a label only after it equals the key recomputed from the step's own
 * inputs (`adminPointLedgerKey`); a key that matches none stays in the output
 * as it is, and the replay fails. The keys the steps seed are written out in
 * `PINNED_LEDGER_KEYS`, not recomputed, and a test checks the function still
 * derives them.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Every collection the slice reads or writes. `conversion` is the $lookup's. */
const COLLECTIONS = [
  'points',
  'users',
  'conversions',
  'conversion',
  'referralpayouts',
  'quests',
  'admin_activity_events',
] as const;

type CollectionName = (typeof COLLECTIONS)[number];
type Fixture = Partial<Record<CollectionName, Record<string, unknown>[]>>;

const oid = (suffix: string) =>
  new Types.ObjectId(`64030b${suffix.padStart(18, '0')}`);

const MEMBER_ID = oid('1');
const OTHER_ID = oid('2');
const INVITER_ID = oid('31');
const FRIEND_A_ID = oid('11');
const FRIEND_B_ID = oid('12');
const FRIEND_C_ID = oid('13');
const FRIEND_D_ID = oid('15');
const STRANGER_ID = oid('14');
const LONER_ID = oid('16');
const FROZEN_ID = oid('21');
const CLOSED_ID = oid('22');
const DISABLED_ID = oid('23');
const MERGED_ID = oid('24');
const OWN_ACCOUNT_ID = oid('25');
const TWIN_UPPER_ID = oid('26');
const TWIN_LOWER_ID = oid('27');
const MISSING_ID = oid('99');

const ADMIN_EMAIL = 'recorder@gogocash.co';
const MEMBER_MOBILE = '0812345671';

/** The admin who grants: the harness's head-office Super Admin, with an email. */
const ADMIN_CALLER = { ...RECORDED_HQ_ADMIN, email: ADMIN_EMAIL };
const memberCaller = (id: Types.ObjectId) => ({ sub: id.toHexString() });

const at = (iso: string) => new Date(iso);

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
    wallet_frozen: false,
    disabled: false,
    createdAt: at('2026-10-01T03:00:00.000Z'),
    ...extra,
  };
}

const MEMBER = member(MEMBER_ID, 'member.one', { mobile: MEMBER_MOBILE });
const OTHER = member(OTHER_ID, 'member.two');

function ledgerRow(
  suffix: string,
  userId: Types.ObjectId,
  type: string,
  point: number,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(`7${suffix}`),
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

/**
 * The ledger keys the grant steps can produce, by label. A label names the
 * mode and the inputs, so a recording reads as what was keyed.
 */
const GRANT_NAMES = ['Welcome bonus', 'Mobile bonus'] as const;
const GRANT_AMOUNTS = [100, 25, 999] as const;
const REQUEST_KEYS = ['grant-req-0001', 'grant-req-0002'] as const;
const GRANT_RECIPIENTS: Record<string, Types.ObjectId> = {
  MEMBER: MEMBER_ID,
  OTHER: OTHER_ID,
  FROZEN: FROZEN_ID,
  CLOSED: CLOSED_ID,
  DISABLED: DISABLED_ID,
  MERGED: MERGED_ID,
  OWN_ACCOUNT: OWN_ACCOUNT_ID,
};

const LEDGER_KEY_LABELS = new Map<string, string>();
for (const [who, id] of Object.entries(GRANT_RECIPIENTS)) {
  for (const name of GRANT_NAMES) {
    for (const amount of GRANT_AMOUNTS) {
      LEDGER_KEY_LABELS.set(
        adminPointLedgerKey({
          userId: id.toHexString(),
          action: `admin_grant:${name}`,
          points: amount,
        }),
        `<ledger key: effect of ${amount} to ${who} as admin_grant:${name}>`,
      );
    }
  }
}
for (const requestKey of REQUEST_KEYS) {
  LEDGER_KEY_LABELS.set(
    adminPointLedgerKey({ userId: '', action: '', points: 0, requestKey }),
    `<ledger key: request key ${requestKey}>`,
  );
}

/**
 * The ledger keys of grants an earlier build already wrote, written out as
 * MongoDB holds them. Each digest is the SHA-256 of the exact JSON text
 * `adminPointLedgerKey` hashes today, worked out outside that function, so a
 * change to the hash input cannot move the seeds and the labels with it. Rows
 * seeded below carry these values; a retry against such a row finds it only
 * while the function still produces the same key.
 */
const PINNED_LEDGER_KEYS = {
  /** `{"version":1,"request_key":"grant-req-0001"}` */
  request0001:
    'admin-point:key:v1:92526b52f66e97ae8c4bd0c8a158bd53988c71116236e71142f4f96e546643db',
  /** `{"version":1,"request_key":"grant-req-0002"}` */
  request0002:
    'admin-point:key:v1:7822fbf55b8fc85be81fa80fad1c0f245f428b7b379086a19b8c936ae9fe46af',
  /** member 1, `admin_grant:Welcome bonus`, 100 points, no request key */
  effectWelcome100:
    'admin-point:effect:v1:3c84d81ce9a3f846671e54c95b0d467c607dde986b7e4ca645614910dd881ef8',
  /** member 1, `admin_grant:Mobile bonus`, 25 points, no request key */
  effectMobile25:
    'admin-point:effect:v1:1a649523976a6c0107cc30552bb30321f566041e2ac611d73d98756349a3cae7',
} as const;

const LEDGER_KEY = /^admin-point:(?:key|effect):v1:[0-9a-f]{64}$/;

const OBJECT_ID = /^[0-9a-f]{24}$/;
/** Every seeded id starts so (`oid`). */
const SEEDED_ID_PREFIX = '64030b';
/**
 * Every id this process mints: the frozen clock (12:00 on 15/11/2026 in
 * Bangkok) and the pinned process part (`PROCESS_UNIQUE` below).
 */
const CLIENT_ID_PREFIX = `${Math.floor(
  Date.parse('2026-11-15T05:00:00.000Z') / 1000,
)
  .toString(16)
  .padStart(8, '0')}060400030b`;

/**
 * Ids the server minted during the current step (an upsert that inserts),
 * named in the order the step shows them. Reset before each step.
 */
const serverIds = new Map<string, string>();

/**
 * A recorded value with each ledger key replaced by its verified label and
 * each server-minted id by its name. Every other value stays exact.
 */
function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (LEDGER_KEY.test(value)) return LEDGER_KEY_LABELS.get(value) ?? value;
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
 * The shared summary, plus what this slice's calls send that it drops:
 * `distinct` (the invited friends' purchases), a findAndModify's projection
 * and sort (the recipient lock), a find's `maxTimeMS` (the net points read),
 * and whether the command ran inside a transaction (a retryable write also
 * carries a `txnNumber`; only a transaction's commands send `autocommit`).
 */
function summarize(commandName: string, command: Record<string, unknown>) {
  const inTransaction = command.autocommit === false;
  if (commandName === 'distinct') {
    return [
      {
        op: 'distinct',
        collection: command.distinct,
        key: command.key,
        query: wire(command.query ?? {}),
        inTransaction,
      },
    ];
  }
  return summarizeMongoCommand(commandName, command).map((row) => {
    const out: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
    };
    if (commandName === 'findAndModify') {
      out.fields = wire(command.fields ?? null);
      out.sort = wire(command.sort ?? null);
    }
    if (commandName === 'find' && command.maxTimeMS !== undefined) {
      out.maxTimeMS = command.maxTimeMS;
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
        String(call[0]).replace(/\u2192/g, '->'),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

const analyticsCalls = callLog();
const projectionCalls = callLog();
/** Set by a step that makes the analytics capture fail after the commit. */
let analyticsFails = false;
/** Where the analytics stub notes a capture, for the grant timeline tests. */
let timelineSink: string[] | undefined;
/** Set by a step that makes the quest projection refresh fail. */
let projectionFails = false;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Point.name, schema: PointSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      // Injected by PointService; the Point ledger half never reads them.
      { name: Offer.name, schema: OfferSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [PointController],
  providers: [
    PointService,
    // #6403 Part 11c-1: PointService's ledger reads, over the real models.
    POINT_LEDGER_READ_PORT_PROVIDER,
    POINT_STORE_PORT_PROVIDER,
    // The grant's audit row, on its real model inside the grant transaction.
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    {
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          timelineSink?.push('analytics capture started');
          analyticsCalls.record(...args);
          if (analyticsFails) throw new Error('analytics down');
        },
      },
    },
    {
      // Refreshed after a `referral` or `reward_quest_social:*` credit.
      provide: QuestProvisionalScoreService,
      useValue: {
        refreshPointDerivedProjection: async (id: unknown) => {
          projectionCalls.record(String(id));
          if (projectionFails) throw new Error('projection down');
        },
      },
    },
    // PointService's quest collaborators; the Point ledger half never calls them.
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
class PointServiceRecordedModule {}

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

const grant = (
  body: Record<string, unknown>,
  requestKey?: string,
): RecordedRequest => ({
  method: 'POST',
  path: '/point/admin-create-point',
  ...(requestKey ? { headers: { 'idempotency-key': requestKey } } : {}),
  body,
});

type RouteStep = {
  name: string;
  fixture: Fixture;
  caller: Record<string, unknown>;
  request: RecordedRequest;
  /** Something wrong with the store or a collaborator; returns the undo. */
  fault?: (connection: Connection) => Promise<() => Promise<void>>;
};

/** The balance member's ledger, with a decoy for each predicate of the sums. */
const BALANCE_LEDGER = [
  ledgerRow('01', MEMBER_ID, 'add', 120, { conversion_id: 9001 }),
  ledgerRow('02', MEMBER_ID, 'add', 30.25, { action: 'rewarded_ad' }),
  ledgerRow('03', MEMBER_ID, 'remove', 40, { action: 'purchase_reversal' }),
  // Neither add nor remove: counted only if a sum drops its type.
  ledgerRow('04', MEMBER_ID, 'hold', 999),
  // Another member's credit and debit: counted only if a sum drops its member.
  ledgerRow('05', OTHER_ID, 'add', 500),
  ledgerRow('06', OTHER_ID, 'remove', 7),
];

const INVITED_AT = at('2026-10-20T03:00:00.000Z');

/**
 * The inviter's friends: A credited (legacy), B shopped and paid, C with only
 * rows that are not purchases (a decoy for each predicate of the purchase
 * read), and D paid a bonus that has no bonus row.
 */
const FRIENDS_FIXTURE: Fixture = {
  users: [
    member(INVITER_ID, 'inviter'),
    OTHER,
    member(FRIEND_A_ID, 'friend.a', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-02T03:00:00.000Z'),
    }),
    member(FRIEND_B_ID, 'friend.b', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: INVITED_AT,
    }),
    member(FRIEND_C_ID, 'friend.c', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-21T03:00:00.000Z'),
    }),
    // Paid a bonus with no bonus row; never shopped as far as the purchases show.
    member(FRIEND_D_ID, 'friend.d', {
      referred_by: INVITER_ID.toHexString(),
      createdAt: at('2026-10-22T03:00:00.000Z'),
    }),
    // Invited by someone else: listed only if the friend read drops its inviter.
    member(STRANGER_ID, 'stranger', { referred_by: OTHER_ID.toHexString() }),
  ],
  points: [
    // The flat 50-point era: a credited friend.
    ledgerRow('11', INVITER_ID, 'add', 50, {
      action: 'referral',
      referral_id: FRIEND_A_ID,
    }),
    // The inviter's own purchase credit: listed only if the read drops its action.
    ledgerRow('12', INVITER_ID, 'add', 70, { referral_id: FRIEND_B_ID }),
    // Another member's credit: listed only if the read drops its member.
    ledgerRow('13', OTHER_ID, 'add', 50, {
      action: 'referral',
      referral_id: FRIEND_B_ID,
    }),
  ],
  conversions: [
    // Friend B shopped.
    {
      _id: oid('41'),
      conversion_id: 8101,
      user_id: FRIEND_B_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Alpha',
      currency: 'THB',
      payout: 40,
      datetime_conversion: at('2026-10-25T03:00:00.000Z'),
    },
    // Friend C's own bonus row is not a purchase.
    {
      _id: oid('42'),
      conversion_id: 8102,
      user_id: FRIEND_C_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      currency: 'THB',
      payout: 3,
      datetime_conversion: at('2026-10-26T03:00:00.000Z'),
    },
    // Friend C's quest prize is not a purchase either.
    {
      _id: oid('43'),
      conversion_id: 8103,
      user_id: FRIEND_C_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Beta',
      quest_synthetic_reward: true,
      currency: 'THB',
      payout: 3,
      datetime_conversion: at('2026-10-26T04:00:00.000Z'),
    },
    // Friend C's purchase still pending: not shopped yet.
    {
      _id: oid('44'),
      conversion_id: 8104,
      user_id: FRIEND_C_ID,
      conversion_status: 'pending',
      offer_name: 'Shop Beta',
      currency: 'THB',
      payout: 9,
      datetime_conversion: at('2026-10-27T03:00:00.000Z'),
    },
    // The inviter's bonus rows: the paid one, and the one taken back.
    {
      _id: oid('45'),
      conversion_id: -8201,
      user_id: INVITER_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-b1',
      referral_bonus_settled_at: at('2026-11-01T03:00:00.000Z'),
      currency: 'THB',
      payout: 12,
      datetime_conversion: at('2026-11-01T03:00:00.000Z'),
    },
    {
      _id: oid('46'),
      conversion_id: -8202,
      user_id: INVITER_ID,
      conversion_status: 'rejected',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-b2',
      referral_bonus_reversal_open_at: at('2026-11-04T03:00:00.000Z'),
      referral_bonus_reversal_final_at: at('2026-11-05T03:00:00.000Z'),
      currency: 'USD',
      payout: 8,
      datetime_conversion: at('2026-11-06T03:00:00.000Z'),
    },
    // The inviter's later purchase: its currency is not the bonus currency.
    {
      _id: oid('47'),
      conversion_id: 8203,
      user_id: INVITER_ID,
      conversion_status: 'approved',
      offer_name: 'Shop Gamma',
      currency: 'VND',
      payout: 5,
      datetime_conversion: at('2026-11-12T03:00:00.000Z'),
    },
    // Another member's bonus row: read only through its key.
    {
      _id: oid('48'),
      conversion_id: -8204,
      user_id: OTHER_ID,
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'bonus-row-x1',
      currency: 'SGD',
      payout: 99,
      datetime_conversion: at('2026-11-13T03:00:00.000Z'),
    },
  ],
  referralpayouts: [
    {
      _id: oid('51'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 12,
      idempotency_key: 'bonus-row-b1',
      createdAt: at('2026-11-01T03:00:00.000Z'),
    },
    {
      _id: oid('52'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 8,
      idempotency_key: 'bonus-row-b2',
      voided_at: at('2026-11-05T03:00:00.000Z'),
      createdAt: at('2026-11-06T03:00:00.000Z'),
    },
    // A payout whose key has no bonus row: its state comes from the payout alone.
    {
      _id: oid('53'),
      referrer_id: INVITER_ID,
      referee_id: FRIEND_D_ID,
      bonus_amount: 5,
      idempotency_key: 'bonus-row-c1',
      createdAt: at('2026-11-07T03:00:00.000Z'),
    },
    // Another inviter's payout for friend B: counted only if the read drops its inviter.
    {
      _id: oid('54'),
      referrer_id: OTHER_ID,
      referee_id: FRIEND_B_ID,
      bonus_amount: 99,
      idempotency_key: 'bonus-row-x1',
      createdAt: at('2026-11-13T03:00:00.000Z'),
    },
    // The inviter's payout for someone not in the list: counted only if the read drops the friends.
    {
      _id: oid('55'),
      referrer_id: INVITER_ID,
      referee_id: STRANGER_ID,
      bonus_amount: 77,
      idempotency_key: 'bonus-row-s1',
      createdAt: at('2026-11-08T03:00:00.000Z'),
    },
  ],
};

/** Quests whose windows the monthly sums use, and the ledger they sum. */
const MONTHLY_FIXTURE: Fixture = {
  users: [MEMBER, OTHER],
  quests: [
    {
      _id: oid('61'),
      title: 'October quest',
      publication_status: 'published',
      start_date: at('2026-10-01T00:00:00.000Z'),
      end_date: at('2026-10-31T00:00:00.000Z'),
    },
    // A legacy quest with no publication status counts as published.
    {
      _id: oid('62'),
      title: 'November quest',
      start_date: at('2026-11-01T00:00:00.000Z'),
      end_date: at('2026-11-30T00:00:00.000Z'),
    },
    // A draft's window is not summed.
    {
      _id: oid('63'),
      title: 'Draft quest',
      publication_status: 'draft',
      start_date: at('2026-09-01T00:00:00.000Z'),
      end_date: at('2026-09-30T00:00:00.000Z'),
    },
  ],
  // The $lookup reads `conversion`, not `conversions`.
  conversion: [
    {
      _id: oid('64'),
      conversion_id: 7001,
      datetime_conversion: at('2026-10-15T03:00:00.000Z'),
    },
  ],
  conversions: [
    // The same id in `conversions` is never looked up.
    {
      _id: oid('65'),
      conversion_id: 7002,
      user_id: MEMBER_ID,
      conversion_status: 'approved',
      datetime_conversion: at('2026-09-15T03:00:00.000Z'),
    },
  ],
  points: [
    // Dated by its conversion (October), though written in November.
    ledgerRow('21', MEMBER_ID, 'add', 20, {
      conversion_id: 7001,
      createdAt: at('2026-11-20T03:00:00.000Z'),
    }),
    // No conversion found: dated by when it was written (November).
    ledgerRow('22', MEMBER_ID, 'add', 15, {
      conversion_id: 7002,
      createdAt: at('2026-11-05T03:00:00.000Z'),
    }),
    // After midnight on the end date: outside the window.
    ledgerRow('23', MEMBER_ID, 'add', 9, {
      createdAt: at('2026-11-30T10:00:00.000Z'),
    }),
    // Exactly the start instant: inside.
    ledgerRow('24', MEMBER_ID, 'add', 4, {
      action: 'reward_quest_social:line',
      createdAt: at('2026-10-01T00:00:00.000Z'),
    }),
    // A debit and another member's credit in November: not summed.
    ledgerRow('25', MEMBER_ID, 'remove', 6, {
      createdAt: at('2026-11-06T03:00:00.000Z'),
    }),
    ledgerRow('26', OTHER_ID, 'add', 50, {
      createdAt: at('2026-11-06T03:00:00.000Z'),
    }),
  ],
};

/** Every member a grant may be sent to. */
const GRANT_USERS = [
  MEMBER,
  OTHER,
  member(FROZEN_ID, 'frozen', { wallet_frozen: true }),
  member(CLOSED_ID, 'closed', {
    anonymized_at: at('2026-11-01T03:00:00.000Z'),
  }),
  member(DISABLED_ID, 'disabled', { disabled: true }),
  member(MERGED_ID, 'merged', { merged_into_user_id: MEMBER_ID }),
  member(OWN_ACCOUNT_ID, 'own.account', { email: ADMIN_EMAIL }),
  member(TWIN_UPPER_ID, 'twin.upper', { email: 'Twin@gogocash.test' }),
  member(TWIN_LOWER_ID, 'twin.lower', { email: 'twin@gogocash.test' }),
];

/** A grant row already on the ledger, as `adminCreatePoint` writes one. */
function grantRow(
  suffix: string,
  userId: Types.ObjectId,
  name: string,
  point: number,
  key: string,
) {
  return ledgerRow(suffix, userId, 'add', point, {
    action: `admin_grant:${name}`,
    idempotency_key: key,
  });
}

/** A collMod validator that refuses every new audit row: a store failure. */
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

const ROUTE_STEPS: RouteStep[] = [
  {
    name: '01-balance-adds-minus-removes',
    fixture: { users: [MEMBER, OTHER], points: BALANCE_LEDGER },
    caller: memberCaller(MEMBER_ID),
    request: get('/point'),
  },
  {
    name: '02-balance-below-zero-reads-zero',
    fixture: {
      users: [MEMBER],
      points: [
        ledgerRow('31', MEMBER_ID, 'add', 10),
        ledgerRow('32', MEMBER_ID, 'remove', 25),
      ],
    },
    caller: memberCaller(MEMBER_ID),
    request: get('/point'),
  },
  {
    name: '03-balance-with-no-ledger-rows',
    fixture: {
      users: [MEMBER, OTHER],
      points: [ledgerRow('33', OTHER_ID, 'add', 5)],
    },
    caller: memberCaller(MEMBER_ID),
    request: get('/point'),
  },
  {
    name: '04-balance-of-an-unknown-member',
    fixture: { users: [MEMBER], points: BALANCE_LEDGER },
    caller: memberCaller(MISSING_ID),
    request: get('/point'),
  },
  {
    name: '05-friends-credited-joined-and-shopped',
    fixture: FRIENDS_FIXTURE,
    caller: memberCaller(INVITER_ID),
    request: get('/point/referral-list'),
  },
  {
    name: '06-friends-of-a-member-who-invited-nobody',
    fixture: FRIENDS_FIXTURE,
    caller: memberCaller(OTHER_ID),
    request: get('/point/referral-list'),
  },
  {
    // Step 06's member has referral rows of its own (a legacy credit and a
    // stranger it invited); this one has neither relation.
    name: '06a-friends-of-a-member-with-no-referral-rows',
    fixture: {
      ...FRIENDS_FIXTURE,
      users: [...FRIENDS_FIXTURE.users!, member(LONER_ID, 'loner')],
    },
    caller: memberCaller(LONER_ID),
    request: get('/point/referral-list'),
  },
  {
    name: '07-friends-of-an-unknown-member',
    fixture: FRIENDS_FIXTURE,
    caller: memberCaller(MISSING_ID),
    request: get('/point/referral-list'),
  },
  {
    name: '08-monthly-sums-per-quest-window',
    fixture: MONTHLY_FIXTURE,
    caller: memberCaller(MEMBER_ID),
    request: get('/point/get-my-point-sum-all-month'),
  },
  {
    name: '09-monthly-sums-with-only-a-draft-quest',
    fixture: {
      ...MONTHLY_FIXTURE,
      quests: MONTHLY_FIXTURE.quests!.filter(
        (quest) => quest.publication_status === 'draft',
      ),
    },
    caller: memberCaller(MEMBER_ID),
    request: get('/point/get-my-point-sum-all-month'),
  },
  {
    name: '10-grant-by-member-id',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MEMBER_ID.toHexString(),
    }),
  },
  {
    name: '11-grant-by-email-with-a-request-key',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: '  Member.One@GoGoCash.test ',
      },
      'grant-req-0001',
    ),
  },
  {
    name: '12-grant-by-mobile',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Mobile bonus',
      point_amount: 25,
      user: '+66812345671',
    }),
  },
  {
    name: '13-same-grant-again-without-a-key-is-refused',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '41',
          MEMBER_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.effectWelcome100,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MEMBER_ID.toHexString(),
    }),
  },
  {
    name: '14-same-request-key-replays-the-grant',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '42',
          MEMBER_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.request0001,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: MEMBER_ID.toHexString(),
      },
      'grant-req-0001',
    ),
  },
  {
    name: '15-request-key-reused-for-another-amount',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '43',
          MEMBER_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.request0001,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 999,
        user: MEMBER_ID.toHexString(),
      },
      'grant-req-0001',
    ),
  },
  {
    name: '16-grant-to-an-unknown-member-id',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MISSING_ID.toHexString(),
    }),
  },
  {
    name: '17-grant-to-an-email-nobody-has',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: 'nobody@gogocash.test',
    }),
  },
  {
    name: '18-grant-to-an-email-two-members-share',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: 'Twin@gogocash.test',
    }),
  },
  {
    name: '19-grant-to-a-frozen-wallet-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: FROZEN_ID.toHexString(),
    }),
  },
  {
    name: '20-grant-to-a-closed-account-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: CLOSED_ID.toHexString(),
    }),
  },
  {
    name: '21-grant-to-a-disabled-account-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: DISABLED_ID.toHexString(),
    }),
  },
  {
    name: '22-grant-to-a-merged-account-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MERGED_ID.toHexString(),
    }),
  },
  {
    name: '23-grant-to-the-admins-own-account-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: OWN_ACCOUNT_ID.toHexString(),
    }),
  },
  {
    name: '24-a-fractional-grant-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 2.5,
      user: MEMBER_ID.toHexString(),
    }),
  },
  {
    name: '25-a-refused-audit-row-rolls-the-grant-back',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MEMBER_ID.toHexString(),
    }),
    fault: refuseAuditRows,
  },
  {
    name: '26-analytics-failure-after-the-commit-keeps-the-grant',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant({
      point_name: 'Welcome bonus',
      point_amount: 100,
      user: MEMBER_ID.toHexString(),
    }),
    fault: async () => {
      analyticsFails = true;
      return async () => {
        analyticsFails = false;
      };
    },
  },
  {
    name: '27-a-malformed-request-key-is-refused',
    fixture: { users: GRANT_USERS },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: MEMBER_ID.toHexString(),
      },
      'not a key!',
    ),
  },
  // A spent request key still replays its grant when the recipient has been
  // frozen, closed or merged since: the key is looked up before any recipient
  // check. The same grant id comes back as a duplicate and nothing is written.
  {
    name: '28-same-request-key-replays-for-a-frozen-recipient',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '44',
          FROZEN_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.request0001,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: FROZEN_ID.toHexString(),
      },
      'grant-req-0001',
    ),
  },
  {
    name: '29-same-request-key-replays-for-a-closed-recipient',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '45',
          CLOSED_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.request0001,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: CLOSED_ID.toHexString(),
      },
      'grant-req-0001',
    ),
  },
  {
    name: '30-same-request-key-replays-for-a-merged-recipient',
    fixture: {
      users: GRANT_USERS,
      points: [
        grantRow(
          '46',
          MERGED_ID,
          'Welcome bonus',
          100,
          PINNED_LEDGER_KEYS.request0001,
        ),
      ],
    },
    caller: ADMIN_CALLER,
    request: grant(
      {
        point_name: 'Welcome bonus',
        point_amount: 100,
        user: MERGED_ID.toHexString(),
      },
      'grant-req-0001',
    ),
  },
];

type CallStep = {
  name: string;
  fixture: Fixture;
  call: { method: string; args: unknown[] };
  fault?: (connection: Connection) => Promise<() => Promise<void>>;
};

/** A ledger row for the add and remove writers, keyed by a synthetic key. */
const keyedRow = (
  suffix: string,
  type: 'add' | 'remove',
  point: number,
  key: string,
  extra: Record<string, unknown> = {},
) =>
  ledgerRow(suffix, MEMBER_ID, type, point, {
    conversion_id: 9301,
    action: type === 'add' ? 'purchase' : 'purchase_reversal',
    idempotency_key: key,
    ...extra,
  });

/** The rewarded-ad ledger, with a decoy for each predicate of the net read. */
const AD_LEDGER = [
  ledgerRow('51', MEMBER_ID, 'add', 5, { action: 'rewarded_ad' }),
  ledgerRow('52', MEMBER_ID, 'add', 7, { action: 'rewarded_ad' }),
  ledgerRow('53', MEMBER_ID, 'remove', 2, { action: 'rewarded_ad' }),
  ledgerRow('54', MEMBER_ID, 'add', 100, { action: 'purchase' }),
  ledgerRow('55', MEMBER_ID, 'hold', 50, { action: 'rewarded_ad' }),
  ledgerRow('56', OTHER_ID, 'add', 60, { action: 'rewarded_ad' }),
];

/** A purchase credit and the decoys `hasOtherPurchaseCredit` must not see. */
const PURCHASE_CREDITS = [
  // This payout's own earlier attempt: not another credit.
  ledgerRow('61', MEMBER_ID, 'add', 40, {
    conversion_id: 9401,
    idempotency_key: 'payout-own-9401',
  }),
  // A debit, another action, and another member: not purchase credits here.
  ledgerRow('62', MEMBER_ID, 'remove', 40, { conversion_id: 9402 }),
  ledgerRow('63', MEMBER_ID, 'add', 40, {
    conversion_id: 9403,
    action: 'rewarded_ad',
  }),
  ledgerRow('64', OTHER_ID, 'add', 40, { conversion_id: 9404 }),
  // The retired job's row: no key, conversion id stored as text.
  ledgerRow('65', MEMBER_ID, 'add', 40, { conversion_id: '9405' }),
];

const member1 = MEMBER_ID.toHexString();

const CALL_STEPS: CallStep[] = [
  {
    name: 'c01-net-points-for-one-action',
    fixture: { users: [MEMBER, OTHER], points: AD_LEDGER },
    call: { method: 'netPointsForAction', args: [member1, 'rewarded_ad'] },
  },
  {
    name: 'c02-add-with-a-key-inserts-once',
    fixture: { users: [MEMBER] },
    call: {
      method: 'addPointsToUser',
      args: [member1, 40, 9301, 'purchase', ' add-key-0001 '],
    },
  },
  {
    name: 'c03-add-with-a-stored-key-replays',
    fixture: {
      users: [MEMBER],
      points: [keyedRow('71', 'add', 40, 'add-key-0001')],
    },
    call: {
      method: 'addPointsToUser',
      args: [member1, 40, 9301, 'purchase', 'add-key-0001'],
    },
  },
  {
    name: 'c04-add-with-a-key-bound-to-another-amount',
    fixture: {
      users: [MEMBER],
      points: [keyedRow('72', 'add', 41, 'add-key-0001')],
    },
    call: {
      method: 'addPointsToUser',
      args: [member1, 40, 9301, 'purchase', 'add-key-0001'],
    },
  },
  {
    name: 'c05-add-with-a-blank-key-is-refused',
    fixture: { users: [MEMBER] },
    call: {
      method: 'addPointsToUser',
      args: [member1, 40, 9301, 'purchase', '   '],
    },
  },
  {
    name: 'c06-add-without-a-key-inserts-and-refreshes-the-quest',
    fixture: { users: [MEMBER] },
    call: {
      method: 'addPointsToUser',
      args: [member1, 15, 9302, 'referral'],
    },
  },
  {
    name: 'c07-add-without-a-key-returns-the-stored-credit',
    fixture: {
      users: [MEMBER, OTHER],
      points: [
        // Each decoy differs from the call in one predicate only.
        ledgerRow('73', MEMBER_ID, 'add', 15, { conversion_id: 9399 }),
        ledgerRow('74', MEMBER_ID, 'remove', 15, { conversion_id: 9302 }),
        ledgerRow('75', MEMBER_ID, 'add', 15, {
          conversion_id: 9302,
          action: 'purchase',
        }),
        ledgerRow('76', OTHER_ID, 'add', 15, {
          conversion_id: 9302,
          action: 'reward_quest_social:line',
        }),
        ledgerRow('77', MEMBER_ID, 'add', 15, {
          conversion_id: 9302,
          action: 'reward_quest_social:line',
        }),
      ],
    },
    call: {
      method: 'addPointsToUser',
      args: [member1, 15, 9302, 'reward_quest_social:line'],
    },
  },
  {
    name: 'c08-add-without-an-action-is-a-purchase',
    fixture: { users: [MEMBER] },
    call: { method: 'addPointsToUser', args: [member1, 12, 9303] },
  },
  {
    name: 'c09-a-failed-quest-refresh-keeps-the-credit',
    fixture: { users: [MEMBER] },
    call: {
      method: 'addPointsToUser',
      args: [member1, 15, 9304, 'referral', 'add-key-0002'],
    },
    fault: async () => {
      projectionFails = true;
      return async () => {
        projectionFails = false;
      };
    },
  },
  {
    name: 'c10-remove-with-a-key-inserts-once',
    fixture: { users: [MEMBER] },
    call: {
      method: 'removePointsFromUser',
      args: [member1, 40, 9301, undefined, 'remove-key-0001'],
    },
  },
  {
    name: 'c11-remove-with-a-stored-key-replays',
    fixture: {
      users: [MEMBER],
      points: [keyedRow('78', 'remove', 40, 'remove-key-0001')],
    },
    call: {
      method: 'removePointsFromUser',
      args: [member1, 40, 9301, 'purchase_reversal', 'remove-key-0001'],
    },
  },
  {
    name: 'c12-remove-with-a-key-bound-to-another-amount',
    fixture: {
      users: [MEMBER],
      points: [keyedRow('79', 'remove', 39, 'remove-key-0001')],
    },
    call: {
      method: 'removePointsFromUser',
      args: [member1, 40, 9301, 'purchase_reversal', 'remove-key-0001'],
    },
  },
  {
    name: 'c13-remove-a-fraction-is-refused',
    fixture: { users: [MEMBER] },
    call: {
      method: 'removePointsFromUser',
      args: [member1, 2.5, 9301, undefined, 'remove-key-0002'],
    },
  },
  {
    name: 'c14-remove-with-a-blank-key-is-refused',
    fixture: { users: [MEMBER] },
    call: {
      method: 'removePointsFromUser',
      args: [member1, 4, 9301, undefined, ''],
    },
  },
  {
    name: 'c15-another-purchase-credit-is-found',
    fixture: { users: [MEMBER, OTHER], points: PURCHASE_CREDITS },
    call: {
      method: 'hasOtherPurchaseCredit',
      args: [member1, 9405, 'payout-own-9405'],
    },
  },
  {
    name: 'c16-own-attempt-and-decoys-are-not-another-credit',
    fixture: { users: [MEMBER, OTHER], points: PURCHASE_CREDITS },
    call: {
      method: 'hasOtherPurchaseCredit',
      args: [member1, 9401, 'payout-own-9401'],
    },
  },
];

describeLocalMongo(
  'point.service Point ledger and grant, recorded (#6403 Part 11, PR A)',
  () => {
    /** Fixtures and row reads: a connection that does not monitor commands. */
    let quiet: Connection | undefined;
    const quietRef = (): Connection => quiet!;
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = {};

    const commands = scrubbed(mongoCommandLog(connRef, COLLECTIONS, summarize));
    const rowEffects: Record<string, EffectSource> = {
      points: scrubbed(changedRowsIn(quietRef, 'points'), { sortKeys: true }),
      users: changedRowsIn(quietRef, 'users'),
      admin_activity_events: changedRowsIn(quietRef, 'admin_activity_events'),
    };
    const effects: Record<string, EffectSource> = {
      commands,
      ...rowEffects,
      'AnalyticsService.capture': scrubbed(analyticsCalls.source),
      // The refresh gets the credited row's id, server-minted on a keyed upsert.
      'QuestProvisionalScoreService.refreshPointDerivedProjection': scrubbed(
        projectionCalls.source,
      ),
      errors: loggerErrorLog(),
    };

    const { replay, connection, server, nestApp } = useRecordedApp(
      'point-service',
      baseMongoUri!,
      {
        modules: [PointServiceRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
        env: {
          // Read per request by the money-approval check; unset is today's gate.
          WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: undefined,
        },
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
        'point-service-calls',
      ),
      { effects },
    );

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };

    beforeAll(async () => {
      // Every id this process mints is the frozen time, a fixed process part
      // and a counter that each step starts at zero.
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 11]);
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      // The $lookup's collection exists, as it may in production.
      await quiet.createCollection('conversion').catch(() => undefined);
    });

    afterAll(async () => {
      await quiet?.close();
      const orphans = replayCall.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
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

    describe('routes', () => {
      it.each(ROUTE_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          for (const key of Object.keys(caller)) delete caller[key];
          Object.assign(caller, step.caller);
          const undo = await step.fault?.(quietRef());
          try {
            await replay(name, step.request);
          } finally {
            await undo?.();
          }
        },
      );
    });

    describe('service calls no route reaches', () => {
      it.each(CALL_STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step.fixture);
          const undo = await step.fault?.(quietRef());
          try {
            const service = nestApp().get(PointService) as unknown as Record<
              string,
              (...args: unknown[]) => Promise<unknown>
            >;
            await replayCall(name, step.call, async () => {
              try {
                return {
                  outcome: 'returned',
                  value: sortedKeys(
                    scrub(
                      JSON.parse(
                        JSON.stringify(
                          await service[step.call.method](...step.call.args),
                        ) ?? 'null',
                      ),
                    ),
                  ),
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

    /**
     * Not a recording: the stored keys. Rows an earlier build wrote hold these
     * exact values, so a retry finds them only while the function derives the
     * same key. The seeds and the expected key of the steps above come from
     * the pinned values, so a changed hash input, even under the same `v1`
     * prefix, fails here and in every step that seeds or replays a key.
     */
    it('derives the ledger keys that earlier builds stored', () => {
      expect(
        adminPointLedgerKey({
          userId: '',
          action: '',
          points: 0,
          requestKey: 'grant-req-0001',
        }),
      ).toBe(PINNED_LEDGER_KEYS.request0001);
      expect(
        adminPointLedgerKey({
          userId: '',
          action: '',
          points: 0,
          requestKey: 'grant-req-0002',
        }),
      ).toBe(PINNED_LEDGER_KEYS.request0002);
      expect(
        adminPointLedgerKey({
          userId: MEMBER_ID.toHexString(),
          action: 'admin_grant:Welcome bonus',
          points: 100,
        }),
      ).toBe(PINNED_LEDGER_KEYS.effectWelcome100);
      expect(
        adminPointLedgerKey({
          userId: MEMBER_ID.toHexString(),
          action: 'admin_grant:Mobile bonus',
          points: 25,
        }),
      ).toBe(PINNED_LEDGER_KEYS.effectMobile25);
    });

    /**
     * Not a recording: the sort of each find. The driver hands a sort over as
     * a `Map`, which the shared command summary reads as `{}`, so the
     * recordings cannot tell one sort from another. This reads the field and
     * direction as ordered pairs. The latest referral bonus decides the
     * currency of the whole friends list, so its sort is part of the answer.
     *
     * One case for every friends-list step, each from the step's own fixture
     * and caller. Recordings 05 and 06 both hold a sorted find (`"sort": {}`),
     * so a sort that changes only on one of those paths fails its own case;
     * the other steps read no sorted find.
     */
    const latestBonusSort = {
      collection: 'conversions',
      sort: [['datetime_conversion', -1]],
    };
    const FRIENDS_LIST_SORTS: [string, unknown[]][] = [
      ['05-friends-credited-joined-and-shopped', [latestBonusSort]],
      ['06-friends-of-a-member-who-invited-nobody', [latestBonusSort]],
      ['06a-friends-of-a-member-with-no-referral-rows', []],
      ['07-friends-of-an-unknown-member', []],
    ];
    it.each(FRIENDS_LIST_SORTS)('reads the sorts of %s', async (name, want) => {
      const step = ROUTE_STEPS.find((candidate) => candidate.name === name)!;
      await resetTo(step.fixture);
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, step.caller);
      const client = connection().getClient();
      const sorts: { collection: unknown; sort: [string, unknown][] }[] = [];
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        const { sort } = event.command;
        if (event.commandName !== 'find' || !sort) return;
        sorts.push({
          collection: event.command.find,
          sort:
            sort instanceof Map
              ? [...sort.entries()]
              : Object.entries(sort as Record<string, unknown>),
        });
      };
      client.on('commandStarted', listener);
      try {
        const answer = await request(server()).get(step.request.path);
        expect(answer.status).toBe(200);
      } finally {
        client.off('commandStarted', listener);
      }
      expect(sorts).toEqual(want);
    });

    /**
     * Not a recording: the order of a grant's own events. The commit
     * acknowledgment and the analytics capture are put on one timeline, so a
     * capture that moves into the transaction fails here. An event for a grant
     * that later aborts must not be reported as committed: with the audit row
     * refused, the transaction aborts and no capture is made.
     */
    describe('analytics runs only after MongoDB acknowledges the commit', () => {
      async function grantTimeline(
        fault?: (connection: Connection) => Promise<() => Promise<void>>,
      ) {
        await resetTo({ users: GRANT_USERS });
        for (const key of Object.keys(caller)) delete caller[key];
        Object.assign(caller, ADMIN_CALLER);
        const events: string[] = [];
        const client = connection().getClient();
        const started = (event: {
          commandName: string;
          command: Record<string, unknown>;
        }) => {
          if (
            event.commandName === 'insert' &&
            event.command.insert === 'admin_activity_events'
          ) {
            events.push('audit insert sent');
          }
        };
        const succeeded = (event: { commandName: string }) => {
          if (event.commandName === 'commitTransaction') {
            events.push('commit acknowledged');
          }
        };
        client.on('commandStarted', started);
        client.on('commandSucceeded', succeeded);
        timelineSink = events;
        const undo = await fault?.(quietRef());
        try {
          const answer = await request(server())
            .post('/point/admin-create-point')
            .send({
              point_name: 'Welcome bonus',
              point_amount: 100,
              user: MEMBER_ID.toHexString(),
            });
          return { events, status: answer.status };
        } finally {
          await undo?.();
          timelineSink = undefined;
          client.off('commandStarted', started);
          client.off('commandSucceeded', succeeded);
        }
      }

      it('captures after the commit is acknowledged', async () => {
        const { events, status } = await grantTimeline();
        expect(status).toBe(201);
        expect(events).toEqual([
          'audit insert sent',
          'commit acknowledged',
          'analytics capture started',
        ]);
      });

      it('never captures a grant whose transaction aborted', async () => {
        const { events, status } = await grantTimeline(refuseAuditRows);
        expect(status).toBe(500);
        expect(events).toContain('audit insert sent');
        expect(events).not.toContain('commit acknowledged');
        expect(events).not.toContain('analytics capture started');
      });
    });

    /**
     * Not a recording: two identical grants with one request key at once. The
     * member row lock and the ledger key's unique index serialize them, so one
     * credits and the other answers as its replay. One ledger row, one audit
     * row, and the lock counter moves once.
     */
    it('two identical keyed grants at once credit once', async () => {
      await resetTo({ users: GRANT_USERS });
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, ADMIN_CALLER);
      const send = () =>
        request(server())
          .post('/point/admin-create-point')
          .set('idempotency-key', 'grant-req-0002')
          .send({
            point_name: 'Welcome bonus',
            point_amount: 100,
            user: MEMBER_ID.toHexString(),
          });
      const answers = await Promise.all([send(), send()]);
      expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
      expect(
        answers.map((answer) => answer.body.duplicate as boolean).sort(),
      ).toEqual([false, true]);
      expect(answers[0].body.point_id).toBe(answers[1].body.point_id);
      const rows = await quietRef()
        .collection('points')
        .find({ user_id: MEMBER_ID })
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0].idempotency_key).toBe(PINNED_LEDGER_KEYS.request0002);
      expect(rows[0].point).toBe(100);
      expect(
        await quietRef().collection('admin_activity_events').countDocuments(),
      ).toBe(1);
      const locked = await quietRef()
        .collection('users')
        .findOne({ _id: MEMBER_ID });
      expect(locked?.withdraw_lock_seq).toBe(1);
    });
  },
);
