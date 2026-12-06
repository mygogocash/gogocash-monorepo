import { Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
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
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { MyCashbackClaimService } from './mycashback-claim.service';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import {
  ReferralCodeEntry,
  ReferralCodeEntrySchema,
} from './schemas/referral-code-entry.schema';
import {
  ReferralShare,
  ReferralShareSchema,
} from './schemas/referral-share.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { UserController } from './user.controller';
import { UserService } from './user.service';

/**
 * #6399 Part 7b, half 1 (routes): records the 8 HTTP routes in
 * `UserController` that hit the 12 reachable non-identity `User` call sites
 * in `UserService` (`581, 991, 1106, 1169, 1174, 1229, 1451, 1457, 2189, 2225,
 * 2246, 3965`), on today's code before any call moves behind a port:
 * - POST /user/referral-share
 * - POST /user/referral-inviter
 * - POST /user/referral-claim
 * - GET  /user
 * - POST /user/account-deletion
 * - POST /user/account-deletion/cancel
 * - GET  /user/balance/me/mycashback
 * - GET  /user/balance/me/mycashback/admin/:id
 *
 * (The 14 erasure-cron calls are half 2 in a separate spec; dead helper
 * `findMemberByInvite` at :1301-:1302 has 0 callers on `origin/main`.)
 */

type Row = Record<string, unknown>;
type Around = (go: () => Promise<void>) => Promise<void>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const EARLIER = new Date('2026-11-10T05:00:00.000Z');
const EXISTING_SCHEDULED_FOR = new Date('2026-12-10T05:00:00.000Z');
const MS_DAY = 24 * 60 * 60 * 1000;
const READ_EVENT_RETENTION_MS = 365 * MS_DAY;

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6399${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const hex = (id: Types.ObjectId) => id.toHexString();

function pinObjectIds(processUnique = [6, 3, 9, 9, 1]): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array(processUnique);
  objectId.index = 0;
}

function stepNow(name: string, base: Date = STEP_BASE): Date {
  const number = Number.parseInt(name, 10);
  return new Date(
    base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000,
  );
}

function setStepClock(name: string, base: Date = STEP_BASE): void {
  jest.setSystemTime(stepNow(name, base));
}

function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

function asciiDeep(value: unknown): unknown {
  if (typeof value === 'string') return asciiOnly(value);
  if (Array.isArray(value)) return Array.from(value as unknown[], asciiDeep);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[asciiOnly(key)] = asciiDeep(inner);
    }
    return out;
  }
  return value;
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], sortedKeys);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const out: Row = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortedKeys((value as Row)[key]);
    }
    return out;
  }
  return value;
}

function onTheWire(command: Row): Row {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  ) as Row;
}

function textOf(value: unknown): string {
  return value &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
    ? (value as { toHexString(): string }).toHexString()
    : JSON.stringify(value);
}

function setsInOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(setsInOrder);
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype || value instanceof Date) {
      return value;
    }
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] =
        key === '$in' && Array.isArray(inner)
          ? inner
              .map(setsInOrder)
              .sort((a, b) => (textOf(a) < textOf(b) ? -1 : 1))
          : setsInOrder(inner);
    }
    return out;
  }
  return value;
}

function pairs(sort: unknown): unknown {
  return sort && typeof sort === 'object'
    ? Object.entries(sort as Row).map(([key, dir]) => [key, dir])
    : null;
}

function summarize(commandName: string, command: Row): Row[] {
  const rows = summarizeMongoCommand(commandName, command) as Row[];
  if (rows.length === 0) {
    if (commandName === 'insert' && Array.isArray(command.documents)) {
      return command.documents.map((doc) => {
        const copy = { ...(doc as Row) };
        delete copy._id;
        return {
          op: 'insert',
          collection: command.insert,
          document: copy,
        };
      });
    }
    const named =
      commandName === 'getMore' ? command.collection : command[commandName];
    return typeof named === 'string'
      ? [{ op: commandName, collection: named }]
      : [];
  }
  return rows.map((row) => {
    const out: Row = { ...row };
    if (row.op === 'find') out.sort = pairs(command.sort);
    if (row.op === 'findAndModify') {
      out.sort = pairs(command.sort);
      out.fields = command.fields ?? null;
    }
    return out;
  });
}

const READS = new Set(['find', 'aggregate', 'count']);
const SETTLE_QUIET_MS = 25;
const SETTLE_GIVE_UP_MS = 5_000;
type Activity = { inFlight: number; lastEvent: number };

async function settled(activity: Activity): Promise<void> {
  const giveUp = performance.now() + SETTLE_GIVE_UP_MS;
  while (performance.now() < giveUp) {
    if (
      activity.inFlight <= 0 &&
      performance.now() - activity.lastEvent >= SETTLE_QUIET_MS
    ) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(
    `A command was still in flight ${SETTLE_GIVE_UP_MS} ms after the answer`,
  );
}

function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  const seen: Row[] = [];
  const activity: Activity = { inFlight: 0, lastEvent: 0 };
  let listener:
    ((event: { commandName: string; command: Row }) => void) | undefined;
  let finished: (() => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (listener) client().off('commandStarted', listener);
    if (finished) {
      client().off('commandSucceeded', finished);
      client().off('commandFailed', finished);
    }
    listener = undefined;
    finished = undefined;
  };
  return {
    begin() {
      seen.length = 0;
      detach();
      activity.inFlight = 0;
      activity.lastEvent = performance.now();
      const names = new Set(collections());
      finished = () => {
        activity.inFlight = Math.max(0, activity.inFlight - 1);
        activity.lastEvent = performance.now();
      };
      listener = (event) => {
        activity.inFlight += 1;
        activity.lastEvent = performance.now();
        const wire = setsInOrder(onTheWire(event.command)) as Row;
        for (const row of summarize(event.commandName, wire)) {
          if (typeof row.collection === 'string' && names.has(row.collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
      client().on('commandSucceeded', finished);
      client().on('commandFailed', finished);
    },
    async end() {
      await settled(activity);
      detach();
      const taken = seen.splice(0);
      const isRead = (row: Row) => READS.has(String(row.op));
      const out: Row[] = [];
      for (let i = 0; i < taken.length;) {
        if (!isRead(taken[i])) {
          out.push(taken[i]);
          i += 1;
          continue;
        }
        let j = i;
        while (j < taken.length && isRead(taken[j])) j += 1;
        const key = (row: Row) =>
          `${String(row.collection)}\u0000${JSON.stringify(row)}`;
        out.push(
          ...taken.slice(i, j).sort((a, b) => (key(a) < key(b) ? -1 : 1)),
        );
        i = j;
      }
      return asciiDeep(out);
    },
  };
}

function rowChanges(
  side: () => Connection,
  collections: () => readonly string[],
  omitInsertedId: () => readonly string[] = () => [],
): EffectSource {
  let sources: Array<[string, EffectSource]> = [];
  return {
    async begin() {
      const omit = new Set(omitInsertedId());
      sources = collections().map((name) => [
        name,
        changedRowsIn(side, name, { omitInsertedId: omit.has(name) }),
      ]);
      for (const [, source] of sources) await source.begin();
    },
    async end() {
      const out: Row = {};
      for (const [name, source] of sources) {
        const changes = (await source.end()) as Array<{
          op: string;
          row: Row;
        }>;
        if (changes.length > 0) {
          out[name] = changes.map((change) => ({
            op: change.op,
            row: sortedKeys(change.row),
          }));
        }
      }
      return asciiDeep(out);
    },
  };
}

function activityRows(side: () => Connection): EffectSource {
  let before = new Set<string>();
  const rows = () =>
    side()
      .collection('admin_activity_events')
      .find({}, { sort: { $natural: 1 } })
      .toArray();
  return {
    begin: async () => {
      before = new Set((await rows()).map((row) => String(row._id)));
    },
    end: async () =>
      asciiDeep(
        (await rows())
          .filter((row) => !before.has(String(row._id)))
          .map((row) => {
            const copy: Row = { ...row };
            delete copy._id;
            delete copy.__v;
            const occurred = copy.occurred_at;
            const expire = copy.expire_at;
            if (
              occurred instanceof Date &&
              expire instanceof Date &&
              expire.getTime() - occurred.getTime() === READ_EVENT_RETENTION_MS
            ) {
              copy.expire_at = 'occurred_at + 365 days';
            }
            return sortedKeys(copy);
          }),
      ),
  };
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

async function asCaller<T>(
  caller: Row,
  change: Row,
  run: () => Promise<T>,
): Promise<T> {
  const saved = { ...caller };
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, change);
  try {
    return await run();
  } finally {
    for (const key of Object.keys(caller)) delete caller[key];
    Object.assign(caller, saved);
  }
}

type Method = (...args: unknown[]) => unknown;

function failCalls(
  target: object,
  method: string,
  failing: number[],
  error: () => unknown = () => new Error('mongo down'),
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    if (!failing.includes(calls)) return original.apply(this, args);
    return Promise.reject(error());
  });
}

function failWhenRun(
  target: object,
  method: string,
  failing: number[],
  error: () => unknown = () => new Error('mongo down'),
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const query = original.apply(this, args) as {
      exec?: () => Promise<unknown>;
      then?: unknown;
    };
    if (!failing.includes(calls)) return query;
    query.exec = () => Promise.reject(error());
    query.then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.reject(error()).then(resolve, reject);
    return query;
  });
}

function answerWhenRun(
  target: object,
  method: string,
  calls: number[],
  value: unknown,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let count = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    count += 1;
    const query = original.apply(this, args) as {
      exec?: () => Promise<unknown>;
      then?: unknown;
    };
    if (!calls.includes(count)) return query;
    query.exec = () => Promise.resolve(value);
    query.then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(value).then(resolve, reject);
    return query;
  });
}

const failing =
  (...spies: Array<() => jest.SpyInstance>): Around =>
  async (go) => {
    const installed = spies.map((spy) => spy());
    try {
      await go();
    } finally {
      for (const spy of installed) spy.mockRestore();
    }
  };

async function dropTtlIndexes(connection: Connection): Promise<void> {
  for (const model of Object.values(connection.models)) {
    const indexes = await model.collection.indexes().catch(() => []);
    for (const index of indexes) {
      if (typeof index.expireAfterSeconds === 'number' && index.name) {
        await model.collection.dropIndex(index.name).catch(() => undefined);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Test modules and shared stand-in state
// ---------------------------------------------------------------------------

const standInCalls = callLog();
let closurePayoutError: Error | undefined;
let closurePayoutCancelError: Error | undefined;
let analyticsError: Error | undefined;

const sharedProviders = [
  { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
  { provide: getModelToken(WithdrawMethod.name), useValue: {} },
  { provide: StoredMediaService, useValue: {} },
  { provide: GoGoPassAccountLifecycleService, useValue: {} },
  { provide: MyCashbackClaimService, useValue: {} },
  RolesGuard,
];

const analyticsProvider = {
  provide: AnalyticsService,
  useValue: {
    capture: async (event: string, actor: unknown, props: unknown) => {
      standInCalls.record('analytics.capture', event, actor, props);
      if (analyticsError) throw analyticsError;
    },
  },
};

function attachClosureHandlers(
  service: UserService,
  options: { withCancel?: boolean } = { withCancel: true },
): void {
  service.setAccountClosurePayout(async (userId) => {
    standInCalls.record('accountClosurePayout', userId);
    if (closurePayoutError) throw closurePayoutError;
  });
  if (options.withCancel !== false) {
    service.setAccountClosurePayoutCancel(async (userId) => {
      standInCalls.record('accountClosurePayoutCancel', userId);
      if (closurePayoutCancelError) throw closurePayoutCancelError;
    });
  }
}

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: ReferralShare.name, schema: ReferralShareSchema },
      { name: ReferralClaim.name, schema: ReferralClaimSchema },
      { name: ReferralCodeEntry.name, schema: ReferralCodeEntrySchema },
      { name: ReferralVisit.name, schema: ReferralVisitSchema },
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [UserController],
  providers: [
    UserService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    analyticsProvider,
    ...sharedProviders,
  ],
})
class UserP7bRoutesRecordedModule {
  constructor(private readonly userService: UserService) {
    attachClosureHandlers(this.userService);
  }
}

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: ReferralClaim.name, schema: ReferralClaimSchema },
      { name: ReferralCodeEntry.name, schema: ReferralCodeEntrySchema },
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [UserController],
  providers: [
    UserService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    analyticsProvider,
    ...sharedProviders,
  ],
})
class UserP7bRoutesWithoutOptionalModule {
  constructor(private readonly userService: UserService) {
    attachClosureHandlers(this.userService);
  }
}

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [UserController],
  providers: [
    UserService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    ...sharedProviders,
  ],
})
class UserP7bRoutesWithoutClaimModule {
  constructor(private readonly userService: UserService) {
    attachClosureHandlers(this.userService, { withCancel: false });
  }
}

// ---------------------------------------------------------------------------
// Synthetic world
// ---------------------------------------------------------------------------

const memberId = (n: number) => fixedId(1, n);
const mcbId = (n: number) => fixedId(2, n);
const claimId = (n: number) => fixedId(3, n);
const visitId = (n: number) => fixedId(4, n);

const MEMBER_DECOY = memberId(1);
const MEMBER_INVITER = memberId(2);
const MEMBER_INVITER_MERGED = memberId(3);
const MEMBER_ONE = memberId(4);
const MEMBER_BLANK_CODE = memberId(5);
const MEMBER_NO_CODE = memberId(6);
const MEMBER_FRESH = memberId(7);
const MEMBER_BOUNDARY_OK = memberId(8);
const MEMBER_BOUNDARY_EXPIRED = memberId(9);
const MEMBER_NO_CREATED_AT = memberId(10);
const MEMBER_ALREADY = memberId(11);
const MEMBER_CYCLE_TOP = memberId(12);
const MEMBER_CYCLE_MID = memberId(13);
const MEMBER_EMPTY_REFERRED = memberId(14);
const MEMBER_NULL_REFERRED = memberId(15);
const MEMBER_BONUS_FALSE = memberId(16);
const MEMBER_BONUS_MISSING = memberId(17);
const MEMBER_BONUS_STRING = memberId(18);
const MEMBER_FRIEND_EMAIL = memberId(19);
const MEMBER_FRIEND_PHONE = memberId(20);
const MEMBER_FRIEND_ID = memberId(21);
const MEMBER_FRIEND_REFERRED = memberId(22);
const MEMBER_FRIEND_PENDING = memberId(23);
const MEMBER_FRIEND_DECIDED = memberId(24);
const MEMBER_CYCLE_INVITER = memberId(25);
const MEMBER_PENDING_CLOSURE = memberId(26);
const MEMBER_HALF_STAMPED = memberId(27);
const MEMBER_ANONYMIZED = memberId(28);
const MEMBER_ONE_LINK = memberId(29);
const MEMBER_TWO_LINKS = memberId(30);
const MEMBER_UNLINKED = memberId(31);
const MEMBER_DANGLING = memberId(32);
const MEMBER_VN = memberId(33);
const MEMBER_NO_MARKET = memberId(34);
const MEMBER_NULL_MARKET = memberId(35);
const MEMBER_REGEX = memberId(36);
const MEMBER_REGEX_DECOY = memberId(37);
const MEMBER_SEARCH_ID = memberId(38);
const MEMBER_CYCLE_TARGET = memberId(39);
const MEMBER_PENDING_DECOY = memberId(40);
/** Requester whose deletion stamps are stored null, as after a cancel. */
const MEMBER_STORED_NULL_REQUEST = memberId(41);
/** Pending closure whose row has no `anonymized_at` key. */
const MEMBER_PENDING_NO_ANONYMIZED_KEY = memberId(42);
/**
 * #6399 Part 8b, PR A: links two accounts in the reverse of their stored
 * order, so the answer shows whether it follows the store or the links.
 */
const MEMBER_REVERSED_LINKS = memberId(43);
const MEMBER_OTHER = memberId(90);
const MISSING_MEMBER = memberId(99);

const MCB_DECOY = mcbId(1);
const MCB_1 = mcbId(2);
const MCB_2 = mcbId(3);
const MCB_3 = mcbId(4);
const MCB_UNLINKED = mcbId(5);
const MCB_VN = mcbId(6);
const MCB_NO_MARKET = mcbId(7);
const MCB_NULL_MARKET = mcbId(8);
const MCB_MISSING = mcbId(99);

function member(
  id: Types.ObjectId,
  n: number,
  row: Row = {},
  options: { omitCreatedAt?: boolean; omitMarket?: boolean } = {},
): Row {
  const out: Row = {
    _id: id,
    id_firebase: `synthetic-firebase-${n}`,
    username: `synthetic_member_${n}`,
    email: `member.${n}@example.invalid`,
    address: `0x00000000000000000000000000000000000000${n.toString(16).padStart(2, '0')}`,
    mobile: `0800000${n.toString().padStart(3, '0')}`,
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
  if (options.omitCreatedAt) {
    delete out.createdAt;
  }
  if (options.omitMarket) {
    delete out.market;
  }
  return out;
}

function mcbRow(id: Types.ObjectId, n: number, row: Row = {}): Row {
  return {
    _id: id,
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-buyer-token-${n.toString().padStart(4, '0')}`,
    phoneNumber: `0800100${n.toString().padStart(3, '0')}`,
    email: `buyer.${n}@example.invalid`,
    firstName: 'Synthetic',
    lastName: `Buyer${n}`,
    balance: [{ amount: 100 * n, currency: 'THB' }],
    banned: false,
    withdrawalPassword: 'synthetic-password-never-returned',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

type World = {
  users: Row[];
  cashbacks: Row[];
  shares: Row[];
  claims: Row[];
  codeEntries: Row[];
  visits: Row[];
  programmes: Row[];
  outbox: Row[];
};

function baseWorld(stepName: string): World {
  const now = stepNow(stepName);
  const fiveDaysAgo = new Date(now.getTime() - 5 * MS_DAY);
  const exactlyThirtyDaysAgo = new Date(now.getTime() - 30 * MS_DAY);
  const thirtyDaysPlusOneMsAgo = new Date(now.getTime() - (30 * MS_DAY + 1));

  return {
    users: [
      // Decoy seeded FIRST for every _id / filter check.
      member(MEMBER_DECOY, 1, {
        referral_code: 'D2C0Y1',
        referred_by: hex(MEMBER_OTHER),
        referral_bonus_eligible: true,
        // A day before every friend, so a join-date read of this first row
        // stores inviter_reported on the route-evidence claim (301).
        createdAt: new Date(SEEDED_AT.getTime() - MS_DAY),
        deletion_requested_at: null,
        deletion_scheduled_for: null,
        anonymized_at: null,
        mycashback_linked_ids: [MCB_DECOY],
      }),
      member(MEMBER_INVITER, 2, {
        referral_code: 'W4R8PT',
        createdAt: fiveDaysAgo,
        referral_bonus_eligible: true,
      }),
      member(MEMBER_INVITER_MERGED, 3, {
        referral_code: 'M7G5N3',
        merged_into_user_id: MEMBER_INVITER,
      }),
      member(MEMBER_ONE, 4, {
        referral_code: 'k7m2-qx',
      }),
      member(MEMBER_BLANK_CODE, 5, {
        referral_code: '   ',
      }),
      member(MEMBER_NO_CODE, 6),
      member(MEMBER_FRESH, 7, {
        createdAt: fiveDaysAgo,
        referral_bonus_eligible: true,
      }),
      member(MEMBER_BOUNDARY_OK, 8, {
        createdAt: exactlyThirtyDaysAgo,
        referral_bonus_eligible: true,
      }),
      member(MEMBER_BOUNDARY_EXPIRED, 9, {
        createdAt: thirtyDaysPlusOneMsAgo,
        referral_bonus_eligible: true,
      }),
      member(
        MEMBER_NO_CREATED_AT,
        10,
        { referral_bonus_eligible: true },
        { omitCreatedAt: true },
      ),
      member(MEMBER_ALREADY, 11, {
        createdAt: fiveDaysAgo,
        referred_by: hex(MEMBER_OTHER),
        referral_bonus_eligible: true,
      }),
      member(MEMBER_CYCLE_TOP, 12, {
        createdAt: fiveDaysAgo,
        referral_bonus_eligible: true,
      }),
      member(MEMBER_CYCLE_MID, 13, {
        createdAt: fiveDaysAgo,
        referred_by: hex(MEMBER_CYCLE_TOP),
        referral_code: 'C7C9E2',
      }),
      member(MEMBER_EMPTY_REFERRED, 14, {
        createdAt: fiveDaysAgo,
        referred_by: '',
        referral_bonus_eligible: true,
      }),
      member(MEMBER_NULL_REFERRED, 15, {
        createdAt: fiveDaysAgo,
        referred_by: null,
        referral_bonus_eligible: true,
      }),
      member(MEMBER_BONUS_FALSE, 16, {
        createdAt: fiveDaysAgo,
        referral_bonus_eligible: false,
      }),
      member(MEMBER_BONUS_MISSING, 17, {
        createdAt: fiveDaysAgo,
      }),
      member(MEMBER_BONUS_STRING, 18, {
        createdAt: fiveDaysAgo,
        referral_bonus_eligible: 'true',
      }),
      member(MEMBER_FRIEND_EMAIL, 19, {
        email: 'friend.one@example.invalid',
      }),
      member(MEMBER_FRIEND_PHONE, 20, {
        verified_phone_e164: '+66812345678',
      }),
      member(MEMBER_FRIEND_ID, 21),
      member(MEMBER_FRIEND_REFERRED, 22, {
        email: 'referred@example.invalid',
        referred_by: hex(MEMBER_OTHER),
      }),
      member(MEMBER_FRIEND_PENDING, 23, {
        email: 'pending@example.invalid',
      }),
      member(MEMBER_FRIEND_DECIDED, 24, {
        email: 'decided@example.invalid',
      }),
      member(MEMBER_CYCLE_TARGET, 39),
      member(MEMBER_CYCLE_INVITER, 25, {
        referred_by: hex(MEMBER_CYCLE_TARGET),
      }),
      member(MEMBER_PENDING_DECOY, 40, {
        deletion_requested_at: EARLIER,
        deletion_scheduled_for: new Date('2026-12-20T05:00:00.000Z'),
        anonymized_at: null,
      }),
      member(MEMBER_PENDING_CLOSURE, 26, {
        deletion_requested_at: EARLIER,
        deletion_scheduled_for: EXISTING_SCHEDULED_FOR,
        anonymized_at: null,
      }),
      member(MEMBER_HALF_STAMPED, 27, {
        deletion_requested_at: EARLIER,
        deletion_scheduled_for: null,
      }),
      member(MEMBER_ANONYMIZED, 28, {
        deletion_requested_at: EARLIER,
        deletion_scheduled_for: EXISTING_SCHEDULED_FOR,
        anonymized_at: EARLIER,
      }),
      member(MEMBER_ONE_LINK, 29, {
        mycashback_linked_ids: [MCB_1],
      }),
      member(MEMBER_TWO_LINKS, 30, {
        mycashback_linked_ids: [MCB_2, hex(MCB_3), hex(MCB_2), 'not-an-id'],
      }),
      member(MEMBER_UNLINKED, 31, {
        email: 'unlinked.match@example.invalid',
        mobile: '0819998888',
        mycashback_linked_ids: [],
      }),
      member(MEMBER_DANGLING, 32, {
        mycashback_linked_ids: [MCB_MISSING],
      }),
      member(MEMBER_VN, 33, {
        market: 'VN',
        mycashback_linked_ids: [MCB_VN],
      }),
      member(
        MEMBER_NO_MARKET,
        34,
        { mycashback_linked_ids: [MCB_NO_MARKET] },
        { omitMarket: true },
      ),
      member(MEMBER_NULL_MARKET, 35, {
        market: null,
        mycashback_linked_ids: [MCB_NULL_MARKET],
      }),
    ],
    cashbacks: [
      mcbRow(MCB_DECOY, 1, {
        balance: [{ amount: 999, currency: 'THB' }],
        buyerToken: 'synthetic-decoy-9999',
      }),
      mcbRow(MCB_1, 2, {
        balance: [
          { amount: 100, currency: 'THB' },
          { amount: 5, currency: 'USD' },
        ],
        buyerToken: 'synthetic-token-1234',
      }),
      mcbRow(MCB_2, 3, {
        balance: [
          { amount: 100, currency: 'THB' },
          { amount: 5, currency: 'USD' },
        ],
        buyerToken: 'synthetic-token-2234',
      }),
      mcbRow(MCB_3, 4, {
        balance: [
          { amount: 250, currency: '' },
          { amount: 0, currency: 'USD' },
        ],
        buyerToken: 'abcd',
        secretExtraField: 'must-be-stripped',
      }),
      mcbRow(MCB_UNLINKED, 5, {
        email: 'unlinked.match@example.invalid',
        phoneNumber: '0819998888',
        balance: [{ amount: 777, currency: 'THB' }],
      }),
      mcbRow(MCB_VN, 6, {
        balance: [{ amount: 50, currency: 'USD' }],
        buyerToken: 'synthetic-vn-6666',
      }),
      mcbRow(MCB_NO_MARKET, 7, {
        balance: [{ amount: 75, currency: 'THB' }],
        buyerToken: 'synthetic-nomkt-7777',
      }),
      mcbRow(MCB_NULL_MARKET, 8, {
        balance: [{ amount: 85, currency: 'THB' }],
        buyerToken: 'synthetic-nullmkt-8888',
      }),
    ],
    shares: [],
    claims: [
      {
        _id: claimId(1),
        claimant_id: MEMBER_FRIEND_PENDING,
        inviter_id: MEMBER_OTHER,
        named_by: 'email',
        masked: 'pendin\u2022\u2022\u2022',
        status: 'pending',
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      },
      {
        _id: claimId(2),
        claimant_id: MEMBER_FRIEND_DECIDED,
        inviter_id: MEMBER_OTHER,
        named_by: 'email',
        masked: 'decide\u2022\u2022\u2022',
        status: 'rejected',
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      },
    ],
    codeEntries: [],
    visits: [
      {
        _id: visitId(1),
        view_id: 'view-email-route',
        referral_code: 'W4R8PT',
        link_shape: 'ref',
        device: 'ios',
        consent_granted: true,
        steps_reached: ['landing', 'signup_completed'],
        trail: [],
        first_seen_at: SEEDED_AT,
        last_seen_at: SEEDED_AT,
        converted_user_id: MEMBER_FRIEND_EMAIL,
        converted_at: SEEDED_AT,
      },
      {
        _id: visitId(2),
        view_id: 'view-legacy-id-route',
        referral_code: hex(MEMBER_INVITER),
        link_shape: 'referral_id',
        device: 'android',
        consent_granted: true,
        steps_reached: ['landing', 'signup_completed'],
        trail: [],
        first_seen_at: SEEDED_AT,
        last_seen_at: SEEDED_AT,
        converted_user_id: MEMBER_FRIEND_ID,
        converted_at: SEEDED_AT,
      },
      {
        _id: visitId(3),
        view_id: 'view-after-signup',
        referral_code: 'W4R8PT',
        link_shape: 'ref',
        device: 'web',
        consent_granted: true,
        steps_reached: ['landing', 'signup_completed'],
        trail: [],
        first_seen_at: new Date(SEEDED_AT.getTime() + 1),
        last_seen_at: new Date(SEEDED_AT.getTime() + 1),
        converted_user_id: MEMBER_FRIEND_PHONE,
        converted_at: new Date(SEEDED_AT.getTime() + 1),
      },
    ],
    programmes: [
      {
        singleton_key: 'referral-programme',
        referral_bonus_paused: false,
      },
    ],
    outbox: [],
  };
}

/** Focused world for GET /user so each search $or arm & market gate is distinct. */
function listWorld(): World {
  const w = baseWorld('400');
  w.users = [
    member(MEMBER_DECOY, 1, {
      username: 'alpha_th_one',
      email: 'alpha.one@example.invalid',
      address: '0x1111111111111111111111111111111111111111',
      mobile: '0811111111',
      market: 'TH',
    }),
    member(MEMBER_ONE, 2, {
      username: 'bravo_th_two',
      email: 'bravo.two@example.invalid',
      address: '0x2222222222222222222222222222222222222222',
      mobile: '0822222222',
      market: 'TH',
    }),
    member(MEMBER_VN, 3, {
      username: 'charlie_vn_three',
      email: 'charlie.three@example.invalid',
      address: '0x3333333333333333333333333333333333333333',
      mobile: '0833333333',
      market: 'VN',
    }),
    member(
      MEMBER_NO_MARKET,
      4,
      {
        username: 'delta_nomarket_four',
        email: 'delta.four@example.invalid',
        address: '0x4444444444444444444444444444444444444444',
        mobile: '0844444444',
      },
      { omitMarket: true },
    ),
    member(MEMBER_NULL_MARKET, 5, {
      username: 'echo_nullmarket_five',
      email: 'echo.five@example.invalid',
      address: '0x5555555555555555555555555555555555555555',
      mobile: '0855555555',
      market: null,
    }),
    member(MEMBER_REGEX, 6, {
      username: 'a.b+c_exact',
      email: 'six@example.invalid',
      address: '0x6666',
      mobile: '0866666666',
      market: 'TH',
    }),
    member(MEMBER_REGEX_DECOY, 7, {
      username: 'axbc_exact',
      email: 'seven@example.invalid',
      address: '0x7777',
      mobile: '0877777777',
      market: 'TH',
    }),
    member(MEMBER_FRESH, 8, {
      username: 'UniqueUserToken',
      email: 'eight@example.invalid',
      address: '0x8888',
      mobile: '0888888888',
      market: 'TH',
    }),
    member(MEMBER_FRIEND_EMAIL, 9, {
      username: 'nine_user',
      email: 'unique.mail@example.invalid',
      address: '0x9999',
      mobile: '0890000009',
      market: 'TH',
    }),
    member(MEMBER_FRIEND_PHONE, 10, {
      username: 'ten_user',
      email: 'ten@example.invalid',
      address: '0xDEADBEEF99',
      mobile: '0890000010',
      market: 'TH',
    }),
    member(MEMBER_FRIEND_ID, 11, {
      username: 'eleven_user',
      email: 'eleven@example.invalid',
      address: '0x1110',
      mobile: '0899887766',
      market: 'TH',
    }),
    member(MEMBER_SEARCH_ID, 12, {
      username: 'twelve_user',
      email: 'twelve@example.invalid',
      address: '0x1212',
      mobile: '0890000012',
      market: 'TH',
    }),
  ];
  return w;
}

function listCapWorld(): World {
  const w = listWorld();
  w.users = Array.from({ length: 101 }, (_, i) =>
    member(fixedId(5, i + 1), i + 1, {
      username: `cap_member_${String(i + 1).padStart(3, '0')}`,
      email: `cap.${i + 1}@example.invalid`,
      mobile: `081000${String(i + 1).padStart(4, '0')}`,
      market: 'TH',
    }),
  );
  return w;
}

const THAILAND_ADMIN: Row = {
  ...RECORDED_HQ_ADMIN,
  scope: { kind: 'country', countryCodes: ['TH'] },
};
const NO_COUNTRIES_ADMIN: Row = {
  ...RECORDED_HQ_ADMIN,
  scope: { kind: 'country', countryCodes: [] },
};
const NON_VIEWER_ADMIN: Row = {
  ...RECORDED_HQ_ADMIN,
  role: 'synthetic-nonviewer',
};

const post = (path: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  ...(body === undefined ? {} : { body }),
});
const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const asMember = (id: Types.ObjectId | string): Row => ({
  sub: typeof id === 'string' ? id : hex(id),
});

type StepSpec = {
  name: string;
  req: RecordedRequest;
  as?: Row;
  edit?: (w: World) => World;
  around?: Around;
};

describeLocalMongo(
  'user part 7b HTTP routes, recorded responses (#6399 Part 7b half 1)',
  () => {
    jest.setTimeout(180_000);
    const caller: Row = structuredClone(RECORDED_HQ_ADMIN);
    let side: Connection;
    const sideConnection = (): Connection => side;

    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(User.name),
      collectionOf(UserMyCashback.name),
      collectionOf(ReferralShare.name),
      collectionOf(ReferralClaim.name),
      collectionOf(ReferralCodeEntry.name),
      collectionOf(ReferralVisit.name),
      collectionOf(ReferralProgramme.name),
      collectionOf(QuestOutbox.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const recordedCollections = () =>
      collections().filter((name) => name !== 'admin_activity_events');

    const { replay, connection } = useRecordedApp(
      'user-p7b-routes',
      baseMongoUri!,
      {
        modules: [UserP7bRoutesRecordedModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
          AuthAdminGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, recordedCollections, () => [
            collectionOf(QuestOutbox.name),
          ]),
          activity: activityRows(sideConnection),
          standInCalls: standInCalls.source,
          logs: everyLogEffect(),
        },
      },
    );

    const userModel = () => connection().model(User.name);
    const mcbModel = () => connection().model(UserMyCashback.name);
    const shareModel = () => connection().model(ReferralShare.name);
    const claimModel = () => connection().model(ReferralClaim.name);
    const entryModel = () => connection().model(ReferralCodeEntry.name);
    const programmeModel = () => connection().model(ReferralProgramme.name);

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      await dropTtlIndexes(connection());
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    async function seedWorld(
      name: string,
      edit?: (w: World) => World,
    ): Promise<void> {
      const w = edit ? edit(baseWorld(name)) : baseWorld(name);
      await replaceRows(side, collectionOf(User.name), w.users);
      await replaceRows(side, collectionOf(UserMyCashback.name), w.cashbacks);
      await replaceRows(side, collectionOf(ReferralShare.name), w.shares);
      await replaceRows(side, collectionOf(ReferralClaim.name), w.claims);
      await replaceRows(
        side,
        collectionOf(ReferralCodeEntry.name),
        w.codeEntries,
      );
      await replaceRows(side, collectionOf(ReferralVisit.name), w.visits);
      await replaceRows(
        side,
        collectionOf(ReferralProgramme.name),
        w.programmes,
      );
      await replaceRows(side, collectionOf(QuestOutbox.name), w.outbox);
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    async function runStep(step: StepSpec): Promise<void> {
      closurePayoutError = undefined;
      closurePayoutCancelError = undefined;
      analyticsError = undefined;
      await seedWorld(step.name, step.edit);
      try {
        await asCaller(caller, step.as ?? RECORDED_HQ_ADMIN, async () => {
          const go = () => replay(step.name, step.req);
          await (step.around ? step.around(go) : go());
        });
      } finally {
        closurePayoutError = undefined;
        closurePayoutCancelError = undefined;
        analyticsError = undefined;
      }
    }

    const withClosurePayoutFailure: Around = async (go) => {
      closurePayoutError = new Error('payout down');
      try {
        await go();
      } finally {
        closurePayoutError = undefined;
      }
    };
    const withClosurePayoutCancelFailure: Around = async (go) => {
      closurePayoutCancelError = new Error('payout cancel down');
      try {
        await go();
      } finally {
        closurePayoutCancelError = undefined;
      }
    };
    const withAnalyticsFailure: Around = async (go) => {
      analyticsError = new Error('analytics down');
      try {
        await go();
      } finally {
        analyticsError = undefined;
      }
    };

    const STEPS: StepSpec[] = [
      // -------------------------------------------------------------------
      // Gap 1: POST /user/referral-share
      // -------------------------------------------------------------------
      {
        name: '101-invite-share-records-trimmed-code-for-caller-not-decoy',
        req: post('/user/referral-share', { channel: 'line' }),
        as: asMember(MEMBER_ONE),
      },
      {
        name: '102-invite-share-skips-write-when-code-is-whitespace',
        req: post('/user/referral-share', { channel: 'copy' }),
        as: asMember(MEMBER_BLANK_CODE),
      },
      {
        name: '103-invite-share-skips-write-when-code-is-absent',
        req: post('/user/referral-share', { channel: 'copy' }),
        as: asMember(MEMBER_NO_CODE),
      },
      {
        name: '104-invite-share-skips-write-when-member-missing',
        req: post('/user/referral-share', { channel: 'copy' }),
        as: asMember(MISSING_MEMBER),
      },
      {
        name: '105-invite-share-skips-db-when-sub-invalid-object-id',
        req: post('/user/referral-share', { channel: 'copy' }),
        as: asMember('not-an-object-id'),
      },
      {
        name: '106-invite-share-skips-db-when-sub-empty',
        req: post('/user/referral-share', { channel: 'copy' }),
        as: asMember(''),
      },
      {
        name: '107-invite-share-rejects-unknown-channel-at-dto-pipe',
        req: post('/user/referral-share', { channel: 'sms' }),
        as: asMember(MEMBER_ONE),
      },
      {
        name: '108-invite-share-swallows-user-read-error',
        req: post('/user/referral-share', { channel: 'line' }),
        as: asMember(MEMBER_ONE),
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      },
      {
        name: '109-invite-share-swallows-share-create-error',
        req: post('/user/referral-share', { channel: 'line' }),
        as: asMember(MEMBER_ONE),
        around: failing(() => failCalls(shareModel(), 'create', [1])),
      },

      // -------------------------------------------------------------------
      // Gap 2: POST /user/referral-inviter
      // -------------------------------------------------------------------
      {
        name: '201-name-inviter-succeeds-with-default-source-and-bonus-true',
        req: post('/user/referral-inviter', { code: 'w4r8pt' }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '202-name-inviter-keeps-explicit-source-and-forwards-merged-inviter',
        req: post('/user/referral-inviter', {
          code: 'm7g5-n3',
          source: 'post_signup',
        }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '203-name-inviter-accepts-empty-string-referred-by',
        req: post('/user/referral-inviter', {
          code: 'W4R8PT',
          source: 'referral_page',
        }),
        as: asMember(MEMBER_EMPTY_REFERRED),
      },
      {
        name: '204-name-inviter-accepts-null-referred-by',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_NULL_REFERRED),
      },
      {
        name: '205-name-inviter-accepts-exact-30-day-window-boundary',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BOUNDARY_OK),
      },
      {
        name: '206-name-inviter-refuses-30-day-plus-1ms-window-expired',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BOUNDARY_EXPIRED),
      },
      {
        name: '207-name-inviter-refuses-missing-created-at-as-window-closed',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_NO_CREATED_AT),
      },
      {
        name: '208-name-inviter-refuses-missing-friend-row-as-window-closed',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MISSING_MEMBER),
      },
      {
        name: '209-name-inviter-refuses-invalid-sub-without-db',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember('not-an-id'),
      },
      {
        name: '210-name-inviter-refuses-unknown-code-and-still-writes-entry',
        req: post('/user/referral-inviter', { code: 'ZZZZZZ' }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '211-name-inviter-refuses-self-code',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '212-name-inviter-refuses-already-referred',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_ALREADY),
      },
      {
        name: '213-name-inviter-refuses-cycle',
        req: post('/user/referral-inviter', { code: 'C7C9E2' }),
        as: asMember(MEMBER_CYCLE_TOP),
      },
      {
        name: '214-name-inviter-order-unknown-code-beats-already-referred',
        req: post('/user/referral-inviter', { code: 'ZZZZZZ' }),
        as: asMember(MEMBER_ALREADY),
      },
      {
        name: '215-name-inviter-order-self-beats-already-referred-and-window',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_INVITER),
        edit: (w) => ({
          ...w,
          users: w.users.map((u) =>
            u._id === MEMBER_INVITER
              ? {
                  ...u,
                  referred_by: hex(MEMBER_OTHER),
                  createdAt: new Date(
                    stepNow('215').getTime() - (30 * MS_DAY + 1),
                  ),
                }
              : u,
          ),
        }),
      },
      {
        name: '216-name-inviter-order-already-referred-beats-window-closed',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BOUNDARY_EXPIRED),
        edit: (w) => ({
          ...w,
          users: w.users.map((u) =>
            u._id === MEMBER_BOUNDARY_EXPIRED
              ? { ...u, referred_by: hex(MEMBER_OTHER) }
              : u,
          ),
        }),
      },
      {
        name: '217-name-inviter-order-window-closed-beats-cycle',
        req: post('/user/referral-inviter', { code: 'C7C9E2' }),
        as: asMember(MEMBER_CYCLE_TOP),
        edit: (w) => ({
          ...w,
          users: w.users.map((u) =>
            u._id === MEMBER_CYCLE_TOP
              ? {
                  ...u,
                  createdAt: new Date(
                    stepNow('217').getTime() - (30 * MS_DAY + 1),
                  ),
                }
              : u,
          ),
        }),
      },
      {
        name: '218-name-inviter-bonus-false-when-stamp-false',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BONUS_FALSE),
      },
      {
        name: '219-name-inviter-bonus-false-when-stamp-missing',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BONUS_MISSING),
      },
      {
        name: '220-name-inviter-bonus-false-when-stamp-is-string-true',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_BONUS_STRING),
      },
      {
        name: '221-name-inviter-bonus-false-when-programme-paused',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        edit: (w) => ({
          ...w,
          programmes: [
            {
              singleton_key: 'referral-programme',
              referral_bonus_paused: true,
            },
          ],
        }),
      },
      {
        name: '222-name-inviter-bonus-false-when-eligibility-read-fails',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        around: failing(() => failWhenRun(userModel(), 'findById', [4])),
      },
      {
        name: '223-name-inviter-bonus-false-when-programme-read-fails',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        around: failing(() => failWhenRun(programmeModel(), 'findOne', [1])),
      },
      {
        name: '224-name-inviter-rejects-dto-invalid-source',
        req: post('/user/referral-inviter', {
          code: 'W4R8PT',
          source: 'bad_source',
        }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '225-name-inviter-throws-500-when-friend-read-fails',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      },
      {
        name: '226-name-inviter-swallows-entry-and-claim-create-errors',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        around: failing(
          () => failCalls(entryModel(), 'create', [1]),
          () => failCalls(claimModel(), 'create', [1]),
        ),
      },
      {
        name: '227-name-inviter-race-returns-already-referred-when-update-misses',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
        around: failing(() =>
          answerWhenRun(userModel(), 'updateOne', [1], { modifiedCount: 0 }),
        ),
      },

      // -------------------------------------------------------------------
      // Gap 3: POST /user/referral-claim
      // -------------------------------------------------------------------
      {
        name: '301-invite-claim-by-mixed-case-email-with-route-evidence',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'Friend.One@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '302-invite-claim-by-user-id-and-legacy-visit-gives-route-evidence',
        req: post('/user/referral-claim', {
          method: 'user_id',
          value: hex(MEMBER_FRIEND_ID),
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '303-invite-claim-by-local-thai-phone-after-signup-visit-gives-inviter-reported',
        req: post('/user/referral-claim', {
          method: 'phone',
          value: '0812345678',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '304-invite-claim-by-e164-phone-no-visit-gives-inviter-reported',
        req: post('/user/referral-claim', {
          method: 'phone',
          value: '+66812345678',
        }),
        as: asMember(MEMBER_INVITER),
        edit: (w) => ({ ...w, visits: [] }),
      },
      {
        name: '305-invite-claim-ignores-rejected-claim-and-files-pending',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'decided@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '306-invite-claim-unmatched-email-creates-unmatched-claim',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'nobody@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '307-invite-claim-malformed-email-creates-unmatched-claim',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'not-an-email',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '308-invite-claim-refuses-invalid-sub',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember('not-an-id'),
      },
      {
        name: '309-invite-claim-refuses-self-claim',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_FRIEND_EMAIL),
      },
      {
        name: '310-invite-claim-refuses-already-referred',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'referred@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '311-invite-claim-refuses-already-pending',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'pending@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '312-invite-claim-refuses-cycle',
        req: post('/user/referral-claim', {
          method: 'user_id',
          value: hex(MEMBER_CYCLE_TARGET),
        }),
        as: asMember(MEMBER_CYCLE_INVITER),
      },
      {
        name: '313-invite-claim-order-self-beats-already-referred',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'referred@example.invalid',
        }),
        as: asMember(MEMBER_FRIEND_REFERRED),
      },
      {
        name: '314-invite-claim-order-already-referred-beats-already-pending',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'pending@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        edit: (w) => ({
          ...w,
          users: w.users.map((u) =>
            u._id === MEMBER_FRIEND_PENDING
              ? { ...u, referred_by: hex(MEMBER_OTHER) }
              : u,
          ),
        }),
      },
      {
        name: '315-invite-claim-order-already-pending-beats-cycle',
        req: post('/user/referral-claim', {
          method: 'user_id',
          value: hex(MEMBER_CYCLE_TARGET),
        }),
        as: asMember(MEMBER_CYCLE_INVITER),
        edit: (w) => ({
          ...w,
          claims: [
            ...w.claims,
            {
              _id: claimId(3),
              claimant_id: MEMBER_CYCLE_TARGET,
              inviter_id: MEMBER_OTHER,
              named_by: 'user_id',
              masked: '\u2022\u2022\u20220027',
              status: 'pending',
              createdAt: SEEDED_AT,
              updatedAt: SEEDED_AT,
            },
          ],
        }),
      },
      {
        name: '316-invite-claim-e11000-race-on-pending-create-returns-already-pending',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'pending@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => answerWhenRun(claimModel(), 'exists', [1], null)),
      },
      {
        name: '317-invite-claim-swallows-member-lookup-error-as-unmatched',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => failWhenRun(userModel(), 'findOne', [1])),
      },
      {
        name: '318-invite-claim-swallows-route-evidence-inviter-read-error',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => failWhenRun(userModel(), 'findById', [2])),
      },
      {
        name: '319-invite-claim-swallows-route-evidence-friend-read-error',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => failWhenRun(userModel(), 'findById', [3])),
      },
      {
        name: '320-invite-claim-rethrows-non-11000-error-on-create',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => failCalls(claimModel(), 'create', [1])),
      },
      {
        name: '321-invite-claim-rethrows-chain-walk-error',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      },
      {
        name: '322-invite-claim-rejects-invalid-method-at-dto-pipe',
        req: post('/user/referral-claim', { method: 'bad', value: 'x' }),
        as: asMember(MEMBER_INVITER),
      },

      // -------------------------------------------------------------------
      // Gap 4: GET /user
      // -------------------------------------------------------------------
      {
        name: '401-list-users-hq-default-paging-and-projection',
        req: get('/user'),
        as: { ...RECORDED_HQ_ADMIN, role: 'viewer' },
        edit: listWorld,
      },
      {
        name: '402-list-users-hq-page-2',
        req: get('/user?page=2&limit=10'),
        edit: listWorld,
      },
      {
        name: '403-list-users-limit-0-and-page-0-default-to-10-and-1',
        req: get('/user?page=0&limit=0'),
        edit: listWorld,
      },
      {
        name: '404-list-users-limit-abc-defaults-to-10',
        req: get('/user?limit=abc'),
        edit: listWorld,
      },
      {
        name: '405-list-users-limit-negative-clamps-to-1',
        req: get('/user?limit=-1'),
        edit: listWorld,
      },
      {
        name: '406-list-users-limit-100-returns-100',
        req: get('/user?limit=100'),
        edit: listCapWorld,
      },
      {
        name: '407-list-users-limit-101-caps-at-100',
        req: get('/user?limit=101'),
        edit: listCapWorld,
      },
      {
        name: '408-list-users-search-matches-username-case-insensitive',
        req: get('/user?search=uniqueusertoken'),
        edit: listWorld,
      },
      {
        name: '409-list-users-search-matches-email',
        req: get('/user?search=unique.mail%40example.invalid'),
        edit: listWorld,
      },
      {
        name: '410-list-users-search-matches-address',
        req: get('/user?search=0xdeadbeef99'),
        edit: listWorld,
      },
      {
        name: '411-list-users-search-matches-mobile',
        req: get('/user?search=0899887766'),
        edit: listWorld,
      },
      {
        name: '412-list-users-search-matches-24hex-id',
        req: get(`/user?search=${hex(MEMBER_SEARCH_ID)}`),
        edit: listWorld,
      },
      {
        name: '413-list-users-search-escapes-regex-metacharacters',
        req: get('/user?search=a.b%2Bc'),
        edit: listWorld,
      },
      {
        name: '414-list-users-hq-market-th-includes-th-and-null-or-missing',
        req: get('/user?market=TH&limit=20'),
        edit: listWorld,
      },
      {
        name: '415-list-users-hq-market-vn-returns-vn-only',
        req: get('/user?market=VN&limit=20'),
        edit: listWorld,
      },
      {
        name: '416-list-users-hq-unsupported-market-ignored',
        req: get('/user?market=unsupported&limit=20'),
        edit: listWorld,
      },
      {
        name: '417-list-users-country-th-excludes-vn-and-missing-or-null-market',
        req: get('/user?limit=20'),
        as: THAILAND_ADMIN,
        edit: listWorld,
      },
      {
        name: '418-list-users-country-th-with-market-th-still-excludes-missing-market',
        req: get('/user?market=TH&limit=20'),
        as: THAILAND_ADMIN,
        edit: listWorld,
      },
      {
        name: '419-list-users-country-th-with-market-vn-returns-empty-with-zero-user-queries',
        req: get('/user?market=VN'),
        as: THAILAND_ADMIN,
        edit: listWorld,
      },
      {
        name: '420-list-users-empty-country-scope-returns-empty-with-zero-user-queries',
        req: get('/user'),
        as: NO_COUNTRIES_ADMIN,
        edit: listWorld,
      },
      {
        name: '421-list-users-refuses-non-viewer-role',
        req: get('/user'),
        as: NON_VIEWER_ADMIN,
        edit: listWorld,
      },
      {
        name: '422-list-users-throws-500-when-find-fails-without-audit',
        req: get('/user'),
        edit: listWorld,
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      },
      {
        name: '423-list-users-throws-500-when-count-fails-without-audit',
        req: get('/user'),
        edit: listWorld,
        around: failing(() => failWhenRun(userModel(), 'countDocuments', [1])),
      },

      // -------------------------------------------------------------------
      // Gap 5: POST /user/account-deletion
      // -------------------------------------------------------------------
      {
        name: '501-account-closure-request-stamps-dates-and-calls-payout-and-analytics',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '502-account-closure-request-repeat-returns-existing-date-without-moving-it',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_PENDING_CLOSURE),
      },
      {
        name: '503-account-closure-request-swallows-payout-error',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_FRESH),
        around: withClosurePayoutFailure,
      },
      {
        name: '504-account-closure-request-swallows-analytics-error',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_FRESH),
        around: withAnalyticsFailure,
      },
      {
        name: '505-account-closure-request-refuses-401-when-member-missing',
        req: post('/user/account-deletion'),
        as: asMember(MISSING_MEMBER),
      },
      {
        name: '506-account-closure-request-refuses-401-when-scheduled-for-missing',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_HALF_STAMPED),
      },
      {
        name: '507-account-closure-request-throws-500-when-update-fails',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_FRESH),
        around: failing(() =>
          failWhenRun(userModel(), 'findOneAndUpdate', [1]),
        ),
      },
      {
        name: '508-account-closure-request-throws-500-when-fallback-find-fails',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_PENDING_CLOSURE),
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      },
      {
        name: '509-account-closure-request-stamps-when-requested-at-is-stored-null',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_STORED_NULL_REQUEST),
        edit: (w) => ({
          ...w,
          users: [
            ...w.users,
            member(MEMBER_STORED_NULL_REQUEST, 41, {
              deletion_requested_at: null,
              deletion_scheduled_for: null,
            }),
          ],
        }),
      },
      {
        // The bearer is not an id. The CAS constructor throws before the
        // fallback find, so this 500 is the malformed id for both.
        name: '510-account-closure-request-throws-500-when-bearer-is-not-an-id',
        req: post('/user/account-deletion'),
        as: asMember('not-an-id'),
      },

      // -------------------------------------------------------------------
      // Gap 6: POST /user/account-deletion/cancel
      // -------------------------------------------------------------------
      {
        name: '601-account-closure-cancel-clears-dates-and-calls-payout-cancel',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_PENDING_CLOSURE),
      },
      {
        name: '602-account-closure-cancel-ignores-anonymized-member',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_ANONYMIZED),
      },
      {
        name: '603-account-closure-cancel-ignores-missing-member',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MISSING_MEMBER),
      },
      {
        name: '604-account-closure-cancel-swallows-payout-cancel-error',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_PENDING_CLOSURE),
        around: withClosurePayoutCancelFailure,
      },
      {
        name: '605-account-closure-cancel-throws-500-when-update-fails',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_PENDING_CLOSURE),
        around: failing(() =>
          failWhenRun(userModel(), 'findOneAndUpdate', [1]),
        ),
      },
      {
        name: '606-account-closure-cancel-clears-dates-when-anonymized-key-is-absent',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_PENDING_NO_ANONYMIZED_KEY),
        edit: (w) => ({
          ...w,
          users: [
            ...w.users,
            member(MEMBER_PENDING_NO_ANONYMIZED_KEY, 42, {
              deletion_requested_at: EARLIER,
              deletion_scheduled_for: EXISTING_SCHEDULED_FOR,
            }),
          ],
        }),
      },
      {
        name: '607-account-closure-cancel-throws-500-when-bearer-is-not-an-id',
        req: post('/user/account-deletion/cancel'),
        as: asMember('not-an-id'),
      },

      // -------------------------------------------------------------------
      // Gap 8: GET /user/balance/me/mycashback
      // -------------------------------------------------------------------
      {
        name: '801-my-mycashback-one-linked-account-masks-credentials',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_ONE_LINK),
      },
      {
        name: '802-my-mycashback-two-linked-accounts-dedups-and-defaults-thb',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_TWO_LINKS),
      },
      {
        name: '803-my-mycashback-unlinked-ignores-matching-email-and-phone',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_UNLINKED),
      },
      {
        name: '804-my-mycashback-dangling-link-returns-null',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_DANGLING),
      },
      {
        name: '805-my-mycashback-throws-401-when-member-missing',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MISSING_MEMBER),
      },
      {
        name: '806-my-mycashback-throws-500-when-user-read-fails',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_ONE_LINK),
        around: failing(() => failWhenRun(userModel(), 'findOne', [1])),
      },
      {
        name: '807-my-mycashback-throws-500-when-mycashback-read-fails',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_ONE_LINK),
        around: failing(() => failWhenRun(mcbModel(), 'find', [1])),
      },
      {
        name: '808-my-mycashback-throws-500-when-bearer-is-not-an-id',
        req: get('/user/balance/me/mycashback'),
        as: asMember('not-an-id'),
      },
      {
        // #6399 Part 8b, PR A. The links name MCB_3 before MCB_2; the store
        // holds MCB_2 first. The answer lists the rows in the order the read
        // returns them, and each currency's total keeps the other fields of
        // the last row's entry, so `sumBalance.THB.currency` is MCB_3's "".
        // `uniq_user_mycashback_linked_id` lets one member hold an account,
        // so MEMBER_TWO_LINKS gives its links up for this step.
        name: '809-my-mycashback-reversed-links-answer-in-store-order',
        req: get('/user/balance/me/mycashback'),
        as: asMember(MEMBER_REVERSED_LINKS),
        edit: (w) => ({
          ...w,
          users: [
            ...w.users.map((u) =>
              u._id === MEMBER_TWO_LINKS
                ? { ...u, mycashback_linked_ids: [] }
                : u,
            ),
            member(MEMBER_REVERSED_LINKS, 43, {
              mycashback_linked_ids: [MCB_3, MCB_2],
            }),
          ],
        }),
      },

      // -------------------------------------------------------------------
      // Gap 9: GET /user/balance/me/mycashback/admin/:id
      // -------------------------------------------------------------------
      {
        name: '901-admin-mycashback-hq-reads-vn-member-and-writes-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_VN)}`),
      },
      {
        name: '902-admin-mycashback-hq-reads-no-market-member-and-writes-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_NO_MARKET)}`),
      },
      {
        name: '903-admin-mycashback-th-reads-th-member-and-writes-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_ONE_LINK)}`),
        as: THAILAND_ADMIN,
      },
      {
        name: '904-admin-mycashback-th-refuses-vn-member-without-mcb-read-or-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_VN)}`),
        as: THAILAND_ADMIN,
      },
      {
        name: '905-admin-mycashback-th-refuses-null-market-member-without-audit',
        req: get(
          `/user/balance/me/mycashback/admin/${hex(MEMBER_NULL_MARKET)}`,
        ),
        as: THAILAND_ADMIN,
      },
      {
        name: '906-admin-mycashback-empty-country-scope-refuses-th-member',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_ONE_LINK)}`),
        as: NO_COUNTRIES_ADMIN,
      },
      {
        name: '907-admin-mycashback-order-missing-member-throws-401-before-scope',
        req: get(`/user/balance/me/mycashback/admin/${hex(MISSING_MEMBER)}`),
        as: THAILAND_ADMIN,
      },
      {
        name: '908-admin-mycashback-refuses-non-viewer-role',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_ONE_LINK)}`),
        as: NON_VIEWER_ADMIN,
      },
      {
        name: '909-admin-mycashback-throws-500-when-user-read-fails-without-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_ONE_LINK)}`),
        around: failing(() => failWhenRun(userModel(), 'findOne', [1])),
      },
      {
        name: '910-admin-mycashback-throws-500-when-id-is-not-an-id',
        req: get('/user/balance/me/mycashback/admin/not-an-id'),
      },
      {
        name: '911-admin-mycashback-th-reads-member-with-no-market-and-writes-audit',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_NO_MARKET)}`),
        as: THAILAND_ADMIN,
      },
    ];

    it.each(STEPS)('$name', (step) => runStep(step));
  },
);

describeLocalMongo(
  'user part 7b HTTP routes without optional scope/share/visit/programme (#6399 Part 7b half 1)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = structuredClone(RECORDED_HQ_ADMIN);
    let side: Connection;
    const sideConnection = (): Connection => side;

    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(User.name),
      collectionOf(UserMyCashback.name),
      collectionOf(ReferralClaim.name),
      collectionOf(ReferralCodeEntry.name),
      collectionOf(QuestOutbox.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const recordedCollections = () =>
      collections().filter((name) => name !== 'admin_activity_events');

    const { replay, connection } = useRecordedApp(
      'user-p7b-routes/without-optional',
      baseMongoUri!,
      {
        modules: [UserP7bRoutesWithoutOptionalModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
          AuthAdminGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, recordedCollections, () => [
            collectionOf(QuestOutbox.name),
          ]),
          activity: activityRows(sideConnection),
          standInCalls: standInCalls.source,
          logs: everyLogEffect(),
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      await dropTtlIndexes(connection());
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    async function runStep(step: StepSpec): Promise<void> {
      const w = baseWorld(step.name);
      await replaceRows(side, collectionOf(User.name), w.users);
      await replaceRows(side, collectionOf(UserMyCashback.name), w.cashbacks);
      await replaceRows(side, collectionOf(ReferralClaim.name), w.claims);
      await replaceRows(
        side,
        collectionOf(ReferralCodeEntry.name),
        w.codeEntries,
      );
      await replaceRows(side, collectionOf(QuestOutbox.name), w.outbox);
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(step.name, STEP_BASE);
      await asCaller(caller, step.as ?? RECORDED_HQ_ADMIN, () =>
        replay(step.name, step.req),
      );
    }

    const WITHOUT_OPTIONAL_STEPS: StepSpec[] = [
      {
        name: '001-invite-share-skips-db-without-share-model',
        req: post('/user/referral-share', { channel: 'line' }),
        as: asMember(MEMBER_ONE),
      },
      {
        name: '002-name-inviter-bonus-false-without-programme-model',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '003-invite-claim-falls-back-to-inviter-reported-without-visit-model',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '004-list-users-refuses-403-without-admin-scope-service',
        req: get('/user'),
      },
      {
        name: '005-admin-mycashback-refuses-403-without-admin-scope-service',
        req: get(`/user/balance/me/mycashback/admin/${hex(MEMBER_ONE_LINK)}`),
      },
    ];

    it.each(WITHOUT_OPTIONAL_STEPS)('$name', (step) => runStep(step));
  },
);

describeLocalMongo(
  'user part 7b HTTP routes without claim/entry/analytics (#6399 Part 7b half 1)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = structuredClone(RECORDED_HQ_ADMIN);
    let side: Connection;
    const sideConnection = (): Connection => side;

    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(User.name),
      collectionOf(UserMyCashback.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const recordedCollections = () =>
      collections().filter((name) => name !== 'admin_activity_events');

    const { replay, connection } = useRecordedApp(
      'user-p7b-routes/without-claim',
      baseMongoUri!,
      {
        modules: [UserP7bRoutesWithoutClaimModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
          AuthAdminGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, recordedCollections),
          activity: activityRows(sideConnection),
          standInCalls: standInCalls.source,
          logs: everyLogEffect(),
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      await dropTtlIndexes(connection());
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    async function runStep(step: StepSpec): Promise<void> {
      const w = baseWorld(step.name);
      await replaceRows(side, collectionOf(User.name), w.users);
      await replaceRows(side, collectionOf(UserMyCashback.name), w.cashbacks);
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(step.name, STEP_BASE);
      await asCaller(caller, step.as ?? RECORDED_HQ_ADMIN, () =>
        replay(step.name, step.req),
      );
    }

    const WITHOUT_CLAIM_STEPS: StepSpec[] = [
      {
        name: '011-name-inviter-returns-not-found-without-claim-or-entry-model',
        req: post('/user/referral-inviter', { code: 'W4R8PT' }),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '012-invite-claim-returns-not-found-without-claim-model',
        req: post('/user/referral-claim', {
          method: 'email',
          value: 'friend.one@example.invalid',
        }),
        as: asMember(MEMBER_INVITER),
      },
      {
        name: '013-account-closure-request-succeeds-without-analytics-service',
        req: post('/user/account-deletion'),
        as: asMember(MEMBER_FRESH),
      },
      {
        name: '014-account-closure-cancel-succeeds-without-payout-cancel-handler',
        req: post('/user/account-deletion/cancel'),
        as: asMember(MEMBER_PENDING_CLOSURE),
      },
    ];

    it.each(WITHOUT_CLAIM_STEPS)('$name', (step) => runStep(step));
  },
);
