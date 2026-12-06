import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { Logger, ServiceUnavailableException } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from 'src/user/schemas/referral-claim.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import { MongoQuestOutboxDrainAdapter } from './quest-outbox-drain.mongo.adapter';
import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import { QuestTaskProgressService } from './quest-task-progress.service';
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
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

/**
 * #6403 Part 3, slice C: the commands and answers of the quest outbox drain
 * today, before its calls move behind the data-access layer. The drain is
 * where quest points are written (the 15 Nov correction to the Plan), so this
 * is a money Part, and every step runs on a real replica set.
 *
 * Entry points, both in `quest-outbox-consumer.service.ts`: `drainOne`, and
 * `scheduledDrain`, which calls it up to 20 times a tick.
 *
 * Stand-ins, each logged in `timeline` when it is called:
 * - `QuestTaskTransactionService` (not a Part 3 file): its switch and its
 *   readiness check.
 * - `QuestTaskProgressService` (Part 9, money, recorded on its own in
 *   `quest-task-awards-p9.recorded.mongo.spec.ts`): in steps 01 to 72 a
 *   script that writes award rows through the session it is given and
 *   answers an outcome, so a step shows what the drain does with each
 *   answer. Steps 80 to 83 run the real service on its real adapter, so the
 *   award's own writes sit in the drain's transaction.
 * - The outside calls: the THB quote provider, the mail service and the
 *   analytics client. None of them leaves the process.
 * The ad-double reversal after the commit (`src/ads/ad-double-reversal.ts`)
 * runs for real on the drain's own Point model.
 *
 * Each step is its own test and can be run alone with `-t <step name>`. It
 * empties every collection, puts the clock at 12:00 Bangkok on 17 July 2026
 * plus as many minutes as its number (a step numbered `30b` varies step 30
 * and keeps its clock), pins the lease token (`randomUUID`)
 * and new ObjectIds, holds REFERRAL_V2_ENABLED off, and seeds in `prepare`
 * through a second connection, so `rows` shows only what the call changed
 * and no seed is a command of the step. Rows are read through that second
 * connection too.
 *
 * `timeline` keeps, in the order they happened: every driver command on the
 * logged collections with whether it ran in the transaction, each
 * `commitTransaction` and `abortTransaction` under `(transaction)`, every
 * stand-in call, and each rival write a step makes. The lease's sort is kept
 * as a list of pairs, so its key order counts. A failed drain releases its
 * row and marks its source event retryable in one `Promise.all`; the two
 * calls' commands start in no fixed order, so the timeline lists them as one
 * `together` entry, each call's commands in their own order. A step ends
 * only when every command it started has been answered.
 *
 * `logs` keeps every line a step logs, in call order: Nest `Logger` lines at
 * all six levels, from an instance (`warn`, `error`, `log`, `debug`,
 * `verbose`, `fatal`) or a static call (`Logger.warn` and so on), and
 * `console` lines (`console.log` and so on). An empty `logs` is silence at
 * every level.
 *
 * Every lease predicate has a decoy that meets the other predicates and
 * fails that one, created before the row the lease should take, and each
 * time bound has a row exactly on it. The rows the lease could take disagree
 * on creation order, `_id` order and insertion order, so only the sort by
 * `createdAt` picks the expected one.
 */

const UUID_SLOT = '__questOutboxConsumerP3Uuid';
/** The token a step's first lease takes: the step's first `randomUUID`. */
const FIRST_LEASE_TOKEN = '00000000-0000-4000-8000-000000000001';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_SLOT]?: number };
      slot[UUID_SLOT] = (slot[UUID_SLOT] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_SLOT]).padStart(12, '0')}`;
    },
  };
});

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_SLOT]?: number };
      slot[UUID_SLOT] = (slot[UUID_SLOT] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_SLOT]).padStart(12, '0')}`;
    },
  };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-outbox-consumer-p3`;
const OUTBOX = 'quest_outbox';
const INGESTIONS = 'quest_event_ingestions';
/** The name `timeline` lists a transaction's commit or abort under. */
const TRANSACTION = '(transaction)';
const LOGGED = [
  OUTBOX,
  INGESTIONS,
  'points',
  'quests',
  'users',
  'memberships',
  'quest_task_progress',
  'quest_task_contributions',
  'quest_task_conversion_state',
  'referralclaims',
  'brands',
] as const;
const LOGGED_SET = new Set<string>(LOGGED);

/** 12:00 in Bangkok on 17 July 2026. A step's clock adds its number in minutes. */
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const WINDOW_START = new Date('2026-07-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-07-31T16:59:59.999Z');
const V2_LINE = new Date('2026-01-01T00:00:00.000Z');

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
const OTHER_MEMBER = oid(2);
const FRIEND = oid(3);
const QUEST = oid(4);
const OTHER_QUEST = oid(5);
const PLAIN_TASK = 'task_signup_001';
const SIGN_UP_TASK = 'task_friend_referral_001';

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

/** Minutes before the step's clock. */
function ago(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

/** Milliseconds after the step's clock. */
function later(ms: number): Date {
  return new Date(Date.now() + ms);
}

const driverObjectId = createRequire(require.resolve('mongodb/package.json'))(
  'bson',
).ObjectId as { PROCESS_UNIQUE: Uint8Array | null; index: number };

function pinObjectIds(): void {
  const unique = new Uint8Array([6, 4, 0, 3, 3]);
  for (const objectId of [Types.ObjectId, driverObjectId]) {
    const pinned = objectId as unknown as {
      PROCESS_UNIQUE: Uint8Array | null;
      index: number;
    };
    pinned.PROCESS_UNIQUE = unique;
    pinned.index = 0;
  }
}

/** A stored value as JSON keeps it: keys sorted, dates and ids tagged. */
function plain(value: unknown): unknown {
  if (value instanceof Map) return plain(Object.fromEntries(value));
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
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

/**
 * The driver keeps a sort as a `Map`, which the shared summary would print
 * as `{}`. Every `Map` becomes a plain object first; other values stay as
 * they are, so the shared summary still tags ids and dates.
 */
function withoutMaps(value: unknown): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = withoutMaps(inner);
    return out;
  }
  if (Array.isArray(value)) return value.map(withoutMaps);
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = withoutMaps(inner);
    }
    return out;
  }
  return value;
}

/** A sort as `[key, direction]` pairs, so a change of key order shows. */
function sortPairs(sort: unknown): unknown {
  if (sort == null) return null;
  const entries =
    sort instanceof Map
      ? [...sort.entries()]
      : Object.entries(sort as Record<string, unknown>);
  return entries.map(([key, direction]) => [String(key), direction]);
}

type Entry = Record<string, unknown>;

/** A command as `timeline` keeps it, with whether it ran in the transaction. */
function summarize(commandName: string, raw: Record<string, unknown>): Entry[] {
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ op: commandName, collection: TRANSACTION }];
  }
  const command = withoutMaps(raw) as Record<string, unknown>;
  const inTransaction = command.autocommit === false;
  if (commandName === 'distinct') {
    const collection = command.distinct;
    if (typeof collection !== 'string' || !LOGGED_SET.has(collection)) {
      return [];
    }
    return [
      {
        op: 'distinct',
        collection,
        key: command.key ?? null,
        filter: plain(command.query ?? {}),
        inTransaction,
      },
    ];
  }
  return summarizeMongoCommand(commandName, command)
    .map((row) => row as Entry)
    .filter(
      (row) =>
        typeof row.collection === 'string' && LOGGED_SET.has(row.collection),
    )
    .map((row) =>
      commandName === 'findAndModify'
        ? {
            ...row,
            sort: sortPairs(raw.sort),
            fields: plain(raw.fields ?? null),
            inTransaction,
          }
        : { ...row, inTransaction },
    );
}

const LANES = [OUTBOX, INGESTIONS] as const;
type Lane = (typeof LANES)[number];

/**
 * Which call of the failure path's `Promise.all` an entry belongs to: the
 * row's release (the only outbox update outside a transaction) or the
 * event's retry mark (every event command outside a transaction). A rival
 * write during that path names its lane itself.
 */
function laneOf(entry: Entry): Lane | null {
  if (entry.lane === OUTBOX || entry.lane === INGESTIONS) return entry.lane;
  if (entry.inTransaction !== false) return null;
  if (entry.collection === OUTBOX && entry.op === 'update') return OUTBOX;
  if (entry.collection === INGESTIONS) return INGESTIONS;
  return null;
}

/** One `together` entry per drain for the commands of its failure path. */
function withLanes(entries: readonly Entry[]): Entry[] {
  const out: Entry[] = [];
  let together: Record<Lane, Entry[]> | null = null;
  for (const entry of entries) {
    if (entry.op === 'findAndModify' && entry.collection === OUTBOX) {
      together = null;
    }
    const lane = laneOf(entry);
    if (!lane) {
      out.push(entry);
      continue;
    }
    if (!together) {
      together = { [OUTBOX]: [], [INGESTIONS]: [] };
      out.push({ together });
    }
    const copy = { ...entry };
    delete copy.lane;
    together[lane].push(copy);
  }
  return out;
}

type Timeline = { note(entry: Entry): void; source: EffectSource };

type StartedCommand = {
  commandName: string;
  command: Record<string, unknown>;
  requestId?: number;
};

/** Commands, stand-in calls and rival writes, in the order they happened. */
function timelineLog(connection: () => Connection): Timeline {
  const seen: Entry[] = [];
  const unanswered = new Set<number>();
  let listening = false;
  let onStarted: ((event: StartedCommand) => void) | undefined;
  let onAnswered: ((event: { requestId?: number }) => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (onStarted) client().off('commandStarted', onStarted);
    if (onAnswered) {
      client().off('commandSucceeded', onAnswered);
      client().off('commandFailed', onAnswered);
    }
    onStarted = undefined;
    onAnswered = undefined;
    listening = false;
  };
  return {
    note(entry) {
      if (listening) seen.push(entry);
    },
    source: {
      begin() {
        detach();
        seen.length = 0;
        unanswered.clear();
        onStarted = (event) => {
          if (typeof event.requestId === 'number') {
            unanswered.add(event.requestId);
          }
          seen.push(...summarize(event.commandName, event.command));
        };
        onAnswered = (event) => {
          if (typeof event.requestId === 'number') {
            unanswered.delete(event.requestId);
          }
        };
        client().on('commandStarted', onStarted);
        client().on('commandSucceeded', onAnswered);
        client().on('commandFailed', onAnswered);
        listening = true;
      },
      async end() {
        // A drain that rejects inside its `Promise.all` can return while the
        // other call's command is still in flight: wait for every answer.
        await new Promise((resolve) => setImmediate(resolve));
        for (let tries = 0; unanswered.size > 0 && tries < 2_500; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        const open = unanswered.size;
        detach();
        if (open > 0) {
          throw new Error(`timeline: ${open} command(s) were never answered.`);
        }
        return withLanes(seen.splice(0));
      },
    },
  };
}

const LOGGER_LEVELS = [
  'warn',
  'error',
  'log',
  'debug',
  'verbose',
  'fatal',
] as const;
const CONSOLE_METHODS = [
  'log',
  'info',
  'warn',
  'error',
  'debug',
  'trace',
] as const;

type LogMethod = (...args: unknown[]) => unknown;

/**
 * Every line a step logs, in call order: a Nest `Logger` instance's line at
 * any level as `[level, ...]`, a static `Logger` call as `['Logger.<level>',
 * ...]` and a `console` line as `['console.<method>', ...]`.
 */
function loggerLines(): EffectSource {
  let spies: jest.SpyInstance[] = [];
  const lines: string[][] = [];
  const capture =
    (label: string): LogMethod =>
    (...args: unknown[]) => {
      lines.push([label, ...args.map((arg) => String(arg))]);
    };
  const spyOn = (
    target: object,
    methods: readonly string[],
    label: (method: string) => string,
  ) =>
    methods.map((method) =>
      jest
        .spyOn(target as Record<string, LogMethod>, method)
        .mockImplementation(capture(label(method))),
    );
  return {
    begin() {
      for (const spy of spies) spy.mockRestore();
      lines.length = 0;
      spies = [
        ...spyOn(Logger.prototype, LOGGER_LEVELS, (level) => level),
        ...spyOn(Logger, LOGGER_LEVELS, (level) => `Logger.${level}`),
        ...spyOn(console, CONSOLE_METHODS, (method) => `console.${method}`),
      ];
    },
    end() {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      return lines.splice(0);
    },
  };
}

/** The rows a step inserted, updated or deleted, per logged collection. */
function rowChanges(reader: () => Connection): EffectSource {
  const sources = LOGGED.map((name) => ({
    name,
    source: changedRowsIn(reader, name, { omitInsertedId: true }),
  }));
  return {
    async begin() {
      for (const { source } of sources) await source.begin();
    },
    async end() {
      const changes: Record<string, unknown> = {};
      for (const { name, source } of sources) {
        const rows = (await source.end()) as unknown[];
        if (rows.length > 0) changes[name] = rows;
      }
      return changes;
    },
  };
}

function eventOf(n: number): string {
  return `account:${oid(500 + n).toHexString()}:created:v1`;
}

/** A sign-up outbox row, pending, created at `createdAt`. */
function outboxRow(
  n: number,
  createdAt: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const friend = oid(500 + n).toHexString();
  return {
    _id: oid(100 + n),
    source_type: 'account_registration',
    source_event_id: eventOf(n),
    aggregate_id: friend,
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: createdAt,
    payload: {
      user_id: friend,
      referrer_id: MEMBER.toHexString(),
      registration_source: 'line',
    },
    status: 'pending',
    attempts: 0,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
}

function ingestionRow(
  n: number,
  sourceEventId: string,
  status: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: oid(200 + n),
    source_type: 'account_registration',
    source_event_id: sourceEventId,
    status,
    createdAt: ago(90),
    updatedAt: ago(90),
    ...extra,
  };
}

/** A plain task award's ledger key, as the award writes it. */
function plainKey(
  quest: Types.ObjectId,
  member: Types.ObjectId,
  epoch = 0,
  task = PLAIN_TASK,
): string {
  return `quest:${quest.toHexString()}:task:${task}:user:${member.toHexString()}:epoch:${epoch}`;
}

function doubleKey(quest: Types.ObjectId, member: Types.ObjectId): string {
  return `ad_double:v1:quest:${quest.toHexString()}:task:${PLAIN_TASK}:user:${member.toHexString()}`;
}

/** An award effect as the outcome lists it; `extra` overrides a field. */
function awardEffect(extra: Record<string, unknown> = {}) {
  return {
    quest_id: QUEST.toHexString(),
    task_key: PLAIN_TASK,
    completed: true,
    ledger_type: 'add',
    ledger_key: plainKey(QUEST, MEMBER),
    beneficiary_user_id: MEMBER.toHexString(),
    points_awarded: 50,
    ...extra,
  };
}

function signUpQuest(): Record<string, unknown> {
  return {
    _id: QUEST,
    reward_model: 'task_v2',
    publication_status: 'published',
    status: 'open',
    config_revision: 1,
    timezone: 'Asia/Bangkok',
    start_date: WINDOW_START,
    end_date: WINDOW_END,
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
    tasks: [
      {
        task_key: SIGN_UP_TASK,
        task_type: 'friend_referral',
        completion_rule: 'account_created',
        points: 100,
        sort_order: 0,
        enabled: true,
        wording_en: 'Invite a friend',
        wording_th: 'Invite a friend',
        notes: '',
      },
    ],
  };
}

/** The effect the real award answers for the seeded sign-up. */
function signUpEffect() {
  const member = MEMBER.toHexString();
  const friend = FRIEND.toHexString();
  const quest = QUEST.toHexString();
  return {
    quest_id: quest,
    task_key: SIGN_UP_TASK,
    scope_key: `referrer:${member}:referee:${friend}:stage:joined`,
    current: 1,
    completed: true,
    award_epoch: 0,
    ledger_key: `quest:${quest}:task:${SIGN_UP_TASK}:referrer:${member}:referee:${friend}:epoch:0`,
    ledger_type: 'add',
    beneficiary_user_id: member,
    points_awarded: 100,
  };
}

type ApplyScript = (
  owned: Record<string, unknown>,
  session: ClientSession,
  run: number,
) => Promise<unknown>;

/** `reject-text` refuses the capture with text, not an `Error`. */
type CaptureAnswer = 'resolve' | 'reject' | 'reject-text' | 'throw';

describeLocalMongo(
  'quest outbox drain recorded before the data-access move (#6403 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_outbox_consumer_p3_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let reader: Connection;
    let outboxes: Model<QuestOutbox>;
    let ingestions: Model<QuestEventIngestion>;
    let points: Model<Point>;
    let readerUsers: Model<User>;
    let realProgress: QuestTaskProgressService;

    const timeline = timelineLog(() => connection);
    /** Outside calls, also kept for the step whose timeline is not kept. */
    const outside: Entry[] = [];

    // ---- stand-ins ---------------------------------------------------------

    let gateOn = true;
    let readinessRefusal: Error | null = null;
    const transactions = {
      get enabled() {
        timeline.note({ gate: 'enabled', answer: gateOn });
        return gateOn;
      },
      assertReady: async () => {
        timeline.note({
          gate: 'assertReady',
          answer: readinessRefusal ? 'refused' : 'ready',
        });
        if (readinessRefusal) throw readinessRefusal;
        return {
          supported: true,
          topology: 'replica-set',
          logical_sessions: true,
        };
      },
    };

    /** What the stand-in's `prefetchOutboxFx` answers. */
    const PREFETCHED = Object.freeze({ quotes: 'prefetched by the stand-in' });
    let useRealAward = false;
    let prefetchScript: ((row: unknown) => Promise<unknown>) | null = null;
    let applyScript: ApplyScript = async () => ({
      effects: [],
      effect_count: 0,
    });
    let snapshotScript: (
      questId: string,
      userId: string,
    ) => Promise<unknown> = async () => null;
    let applyRuns = 0;
    let prefetched: unknown;

    function rowOf(doc: unknown): unknown {
      const value = doc as { toObject?: () => unknown } | null;
      return plain(
        value && typeof value.toObject === 'function' ? value.toObject() : doc,
      );
    }

    const progress = {
      prefetchOutboxFx: async (row: unknown) => {
        timeline.note({ call: 'progress.prefetchOutboxFx', row: rowOf(row) });
        prefetched = useRealAward
          ? await realProgress.prefetchOutboxFx(row as never)
          : prefetchScript
            ? await prefetchScript(row)
            : PREFETCHED;
        return prefetched;
      },
      applyOutboxInSession: async (
        owned: unknown,
        session: ClientSession,
        eventFx: unknown,
      ) => {
        applyRuns += 1;
        timeline.note({
          call: 'progress.applyOutboxInSession',
          run: applyRuns,
          row: rowOf(owned),
          session: session.inTransaction()
            ? 'in its transaction'
            : 'outside a transaction',
          eventFx:
            eventFx === prefetched ? 'the prefetched quotes' : 'other quotes',
        });
        return useRealAward
          ? realProgress.applyOutboxInSession(
              owned as never,
              session,
              eventFx as never,
            )
          : applyScript(owned as Record<string, unknown>, session, applyRuns);
      },
      questCompletionSnapshot: async (questId: string, userId: string) => {
        timeline.note({
          call: 'progress.questCompletionSnapshot',
          questId,
          userId,
        });
        return useRealAward
          ? realProgress.questCompletionSnapshot(questId, userId)
          : snapshotScript(questId, userId);
      },
    };

    let mailFailsFor = new Set<string>();
    const notifications = {
      dispatch: async (input: { occurrenceId: string }) => {
        const entry = { call: 'notifications.dispatch', input };
        timeline.note(entry);
        outside.push(entry);
        if (mailFailsFor.has(input.occurrenceId)) {
          throw new Error('the mail transport is down');
        }
      },
    };

    let captureAnswer: (event: string, run: number) => CaptureAnswer = () =>
      'resolve';
    let captures = 0;
    const analytics = {
      capture: (event: string, identity: unknown, properties: unknown) => {
        captures += 1;
        const entry = {
          call: 'analytics.capture',
          event,
          identity,
          properties,
        };
        timeline.note(entry);
        outside.push(entry);
        const answer = captureAnswer(event, captures);
        if (answer === 'throw') {
          throw new TypeError('capture threw before it returned');
        }
        if (answer === 'reject') {
          return Promise.reject(new RangeError('the analytics host refused'));
        }
        if (answer === 'reject-text') {
          const text: unknown = 'the analytics host answered text';
          return Promise.reject(text);
        }
        return Promise.resolve();
      },
    };

    const fx = {
      quoteToThb: async (currency: string, at: Date) => {
        const entry = { call: 'fx.quoteToThb', currency, at: plain(at) };
        timeline.note(entry);
        outside.push(entry);
        return null;
      },
    };

    let failAfter: string | null = null;
    const failureHook = {
      afterStage: async (stage: string) => {
        if (stage !== failAfter) return;
        failAfter = null;
        throw new Error(`the award failed after ${stage}`);
      },
    };

    // ---- harness -----------------------------------------------------------

    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        timeline: timeline.source,
        logs: loggerLines(),
        rows: rowChanges(() => reader),
      },
    });
    /**
     * For the race step, whose two drains' commands interleave in no fixed
     * order, and the tick-cap step, whose twenty drains repeat one timeline.
     */
    const recordedWithoutTimeline = recordedServiceCalls(RECORDINGS, {
      effects: {
        logs: loggerLines(),
        rows: rowChanges(() => reader),
      },
    });

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      reader = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      outboxes = connection.model(QuestOutbox.name, QuestOutboxSchema);
      ingestions = connection.model(
        QuestEventIngestion.name,
        QuestEventIngestionSchema,
      );
      points = connection.model(Point.name, PointSchema);
      const quests = connection.model(Quest.name, QuestSchema);
      const users = connection.model(User.name, UserSchema);
      const memberships = connection.model(Membership.name, MembershipSchema);
      const progressRows = connection.model(
        QuestTaskProgress.name,
        QuestTaskProgressSchema,
      );
      const contributions = connection.model(
        QuestContribution.name,
        QuestContributionSchema,
      );
      const conversionStates = connection.model(
        QuestConversionState.name,
        QuestConversionStateSchema,
      );
      const referralClaims = connection.model(
        ReferralClaim.name,
        ReferralClaimSchema,
      );
      const brands = connection.model(Brand.name, BrandSchema);
      readerUsers = reader.model(User.name, UserSchema);
      const models: Model<never>[] = [
        outboxes,
        ingestions,
        points,
        quests,
        users,
        memberships,
        progressRows,
        contributions,
        conversionStates,
        referralClaims,
        brands,
      ] as never;
      for (const model of models) await model.createCollection();
      // Memberships keep no indexes, as in the Part 9 recordings.
      for (const model of models) {
        if (model !== (memberships as unknown)) await model.createIndexes();
      }
      realProgress = new QuestTaskProgressService(
        new MongoQuestTaskAwardsAdapter(
          quests as never,
          users as never,
          memberships as never,
          points as never,
          ingestions as never,
          progressRows as never,
          contributions as never,
          conversionStates as never,
          referralClaims as never,
          brands as never,
        ),
        fx as never,
        failureHook as never,
        REVENUE_CAT as never,
        (async () => V2_LINE) as never,
      );
      (globalThis as { [UUID_SLOT]?: number })[UUID_SLOT] = 0;
      if (!randomUUID().startsWith('00000000-0000-4000-8000-')) {
        throw new Error('randomUUID is not pinned.');
      }
    });

    afterAll(async () => {
      const replayedByNeither = recorded
        .unreplayed()
        .filter((file) => recordedWithoutTimeline.unreplayed().includes(file));
      checkEveryStepReplayed(replayedByNeither, RECORDINGS, jestRunFilter());
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
      if (reader) await reader.close();
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: CLOCK_BASE,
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
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    function raw(name: (typeof LOGGED)[number]) {
      return reader.collection(name);
    }

    async function resetStore(): Promise<void> {
      for (const name of [INGESTIONS, 'points']) {
        await reader.db!.command({
          collMod: name,
          validator: {},
          validationLevel: 'off',
        });
      }
      for (const name of LOGGED) await raw(name).deleteMany({});
    }

    function resetFixtures(): void {
      gateOn = true;
      readinessRefusal = null;
      useRealAward = false;
      prefetchScript = null;
      applyScript = async () => ({ effects: [], effect_count: 0 });
      snapshotScript = async () => null;
      applyRuns = 0;
      prefetched = undefined;
      mailFailsFor = new Set();
      captureAnswer = () => 'resolve';
      captures = 0;
      failAfter = null;
      outside.length = 0;
      delete process.env.REFERRAL_V2_ENABLED;
      (globalThis as { [UUID_SLOT]?: number })[UUID_SLOT] = 0;
    }

    function record(
      name: string,
      call: unknown,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
      via: typeof recorded = recorded,
    ): void {
      it(name, () =>
        via(name, call, body, async () => {
          await resetStore();
          resetFixtures();
          jest.setSystemTime(stepClock(name));
          pinObjectIds();
          if (seed) await seed();
        }),
      );
    }

    function thrown(error: unknown): Record<string, unknown> {
      const row = error as {
        name?: string;
        code?: unknown;
        codeName?: unknown;
        message?: unknown;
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

    /** What the call answered, or what it threw. */
    async function outcome(body: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await body();
        return { ok: value === undefined ? { $undefined: true } : value };
      } catch (error) {
        return { threw: thrown(error) };
      }
    }

    function consumer(withMail = true): QuestOutboxConsumerService {
      return new QuestOutboxConsumerService(
        new MongoTransactionAdapter(connection),
        new MongoQuestOutboxDrainAdapter(
          outboxes as never,
          ingestions as never,
          points as never,
        ),
        progress as never,
        transactions as never,
        analytics as never,
        withMail ? (notifications as never) : undefined,
      );
    }

    const drain = (options: { now?: Date; withMail?: boolean } = {}) =>
      outcome(() => consumer(options.withMail ?? true).drainOne(options.now));

    const tick = () => outcome(() => consumer().scheduledDrain());

    const DRAIN = { method: 'drainOne' };
    const TICK = { method: 'scheduledDrain' };

    /** Writes an award row in the drain's transaction, as an award does. */
    async function awardInSession(
      session: ClientSession,
      n: number,
      key: string,
      point = 50,
      extra: Record<string, unknown> = {},
    ): Promise<void> {
      await points.collection.insertOne(
        {
          _id: oid(300 + n),
          user_id: MEMBER,
          point,
          type: 'add',
          action: 'quest_task_v2',
          idempotency_key: key,
          ...extra,
        },
        { session },
      );
    }

    /** Rows that match every predicate of an event read but one. */
    async function seedIngestionDecoys(sourceEventId: string): Promise<void> {
      await raw(INGESTIONS).insertMany([
        ingestionRow(81, sourceEventId, 'processing', {
          source_type: 'affiliate_conversion',
        }),
        ingestionRow(82, `${sourceEventId}:other`, 'processing'),
      ]);
    }

    /**
     * One row for every lease predicate, each meeting the others and failing
     * that one, all created before any row a lease step should take. Rows 6,
     * 8 and 9 (a lease with no expiry, a due time of null) are sensors: every
     * writer of the outbox stores a Date due time and the lease always sets
     * an expiry, so only a direct database write leaves those states.
     */
    async function seedLeaseDecoys(): Promise<void> {
      await raw(OUTBOX).insertMany([
        outboxRow(1, ago(60), {
          status: 'completed',
          available_at: ago(61),
          completed_at: ago(59),
        }),
        outboxRow(2, ago(59), { status: 'quarantined' }),
        outboxRow(3, ago(58), { available_at: later(1) }),
        outboxRow(4, ago(57), {
          status: 'retryable',
          available_at: later(1),
          attempts: 1,
          last_error: 'not due yet',
        }),
        outboxRow(5, ago(56), {
          status: 'leased',
          lease_token: 'held-by-another-drain',
          lease_expires_at: later(1),
          attempts: 1,
        }),
        outboxRow(6, ago(55), {
          status: 'leased',
          lease_token: 'leased-without-an-expiry',
          attempts: 1,
        }),
        outboxRow(7, ago(54), {
          status: 'completed',
          lease_expires_at: ago(1),
          completed_at: ago(2),
        }),
        outboxRow(8, ago(53), { available_at: null }),
        outboxRow(9, ago(52), {
          status: 'retryable',
          available_at: null,
          attempts: 1,
        }),
      ]);
    }

    /** A failing award, so the drain goes down its failure path. */
    function failingAward(message = 'the award was refused'): ApplyScript {
      return async (_owned, session) => {
        await awardInSession(session, 1, plainKey(QUEST, MEMBER));
        throw new Error(message);
      };
    }

    /**
     * A row that already holds the token the step's first lease takes,
     * leased until a millisecond from now, so the lease passes it by. It is
     * the decoy for the `_id` in the owned read, the completion and the
     * release. A sensor: the spec pins `randomUUID` and a real token is a
     * fresh UUID, so only a direct database write leaves this state.
     */
    function sameTokenRow(): Record<string, unknown> {
      return outboxRow(9, ago(30), {
        status: 'leased',
        lease_token: FIRST_LEASE_TOKEN,
        lease_expires_at: later(1),
        attempts: 1,
      });
    }

    // ---- 0x: the switch and the readiness check ----------------------------

    record(
      '01-drain-while-task-v2-is-off-answers-false-and-sends-nothing',
      DRAIN,
      () => drain(),
      async () => {
        gateOn = false;
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '02-drain-whose-readiness-check-fails-rejects-before-any-read',
      DRAIN,
      () => drain(),
      async () => {
        readinessRefusal = new ServiceUnavailableException(
          'Quest task-v2 readiness failed.',
        );
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '03-drain-with-nothing-due-answers-false-and-opens-no-transaction',
      DRAIN,
      () => drain(),
      () => seedLeaseDecoys(),
    );

    // ---- 1x: which row the lease takes -------------------------------------

    record(
      '10-lease-takes-the-oldest-due-row-past-a-decoy-for-every-predicate',
      DRAIN,
      () => drain(),
      async () => {
        await seedLeaseDecoys();
        // Due rows created after the one the lease should take, each with a
        // smaller `_id` and inserted before it.
        await raw(OUTBOX).insertMany([
          outboxRow(21, ago(20), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 1,
            last_error: 'created later',
          }),
          outboxRow(22, ago(10), {
            status: 'leased',
            lease_token: 'expired-drain',
            lease_expires_at: ago(1),
            attempts: 1,
          }),
          outboxRow(23, ago(5)),
          outboxRow(30, ago(30), { available_at: ago(29) }),
        ]);
      },
    );

    record(
      '11-lease-takes-a-pending-row-due-exactly-now',
      DRAIN,
      () => drain(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(20), { available_at: later(1) }),
          outboxRow(2, ago(10), { available_at: later(0) }),
        ]);
      },
    );

    record(
      // The null due time is a sensor (see `seedLeaseDecoys`): `$exists:
      // false` does not match a stored null, so such a row is never drained.
      '12-lease-takes-a-pending-row-with-no-due-time-and-never-one-due-at-null',
      DRAIN,
      () => drain(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(20), { available_at: null }),
          outboxRow(2, ago(10)),
        ]);
      },
    );

    record(
      '13-lease-takes-a-retryable-row-due-exactly-now',
      DRAIN,
      () => drain(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(20), {
            status: 'retryable',
            available_at: later(1),
            attempts: 1,
          }),
          outboxRow(2, ago(10), {
            status: 'retryable',
            available_at: later(0),
            attempts: 1,
            last_error: 'the last try failed',
          }),
        ]);
      },
    );

    record(
      '14-lease-takes-a-retryable-row-with-no-due-time-and-never-one-due-at-null',
      DRAIN,
      () => drain(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(20), {
            status: 'retryable',
            available_at: null,
            attempts: 1,
          }),
          outboxRow(2, ago(10), { status: 'retryable', attempts: 1 }),
        ]);
      },
    );

    record(
      '15-lease-takes-over-a-lease-that-expires-exactly-now-with-a-new-token-and-one-more-attempt',
      DRAIN,
      () => drain(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(30), {
            status: 'leased',
            lease_token: 'held-by-another-drain',
            lease_expires_at: later(1),
            attempts: 1,
          }),
          outboxRow(2, ago(20), {
            status: 'leased',
            lease_token: 'leased-without-an-expiry',
            attempts: 1,
          }),
          outboxRow(3, ago(10), {
            status: 'leased',
            lease_token: 'a-drain-that-stopped',
            lease_expires_at: later(0),
            attempts: 3,
            last_error: 'the last drain timed out',
          }),
        ]);
      },
    );

    record(
      '16-lease-takes-a-row-with-no-creation-time-before-every-dated-row',
      DRAIN,
      () => drain(),
      async () => {
        const undated = outboxRow(2, ago(5));
        delete undated.createdAt;
        await raw(OUTBOX).insertMany([outboxRow(1, ago(10)), undated]);
      },
    );

    record(
      // A sensor: every writer stores `attempts: 0`, so only a direct database
      // write leaves text there. The lease's `$inc` then fails on that row on
      // every drain, and it stays first in line, ahead of every due row.
      '17-a-row-whose-attempts-are-text-fails-every-lease-and-holds-up-the-rows-behind-it',
      { method: 'drainOne', times: 2 },
      async () => [await drain(), await drain()],
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(20), { attempts: '2' }),
          outboxRow(2, ago(10)),
        ]);
      },
    );

    record(
      '18-drain-at-an-explicit-time-leases-by-it-and-stamps-the-completion-by-the-clock',
      { method: 'drainOne', now: 'the clock plus ten minutes' },
      () => drain({ now: later(10 * 60_000) }),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(30), { available_at: later(10 * 60_000 + 1) }),
          outboxRow(2, ago(20), { available_at: later(5 * 60_000) }),
        ]);
      },
    );

    record(
      '19-drain-at-an-explicit-time-sets-the-retry-time-by-the-clock',
      { method: 'drainOne', now: 'the clock plus ten minutes' },
      () => drain({ now: later(10 * 60_000) }),
      async () => {
        applyScript = failingAward();
        await raw(OUTBOX).insertOne(
          outboxRow(2, ago(20), { available_at: later(5 * 60_000) }),
        );
      },
    );

    // ---- 2x: the award, its completion and what follows the commit -------

    record(
      '20-drain-commits-the-award-with-the-completion-then-mails-and-counts-after-the-commit',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return { effects: [awardEffect()], effect_count: 1 };
        };
        snapshotScript = async () => ({
          complete: true,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(
          outboxRow(1, ago(5), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 2,
            last_error: 'the last try failed',
          }),
        );
      },
    );

    record(
      '21-drain-whose-award-answers-nothing-completes-the-row-and-calls-nothing-after',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return undefined;
        };
        snapshotScript = async () => ({
          complete: true,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '21b-drain-whose-award-answers-effects-that-are-not-a-list-completes-the-row-and-calls-nothing-after',
      DRAIN,
      () => drain(),
      async () => {
        // The outcome holds one effect where a list belongs. The mail, the
        // counts and the reversal each read only a list, so none of them
        // reads this effect: the award commits and nothing is sent.
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return { effects: awardEffect(), effect_count: 1 };
        };
        snapshotScript = async () => ({
          complete: true,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '22-drain-whose-completion-meets-a-write-conflict-applies-again-and-keeps-only-the-last-outcome',
      DRAIN,
      () => drain(),
      async () => {
        // On the first run, while the award runs, another writer touches the
        // row (not its lease) and commits. The completion then meets a write
        // conflict, the transaction runs again, the row is still owned, and
        // the award runs again with what the rival left.
        applyScript = async (owned, session, run) => {
          if (run === 1) {
            await raw(OUTBOX).updateOne(
              { _id: owned._id as Types.ObjectId },
              { $set: { note: 'touched by another writer' } },
            );
            timeline.note({
              rival: 'another writer sets a field of the row and commits',
            });
          }
          await awardInSession(session, run, plainKey(QUEST, MEMBER), run * 10);
          return {
            effects: [awardEffect({ points_awarded: run * 10 })],
            effect_count: 1,
          };
        };
        snapshotScript = async () => ({
          complete: false,
          tasks_completed: 0,
          points_awarded: 0,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    // ---- 3x: losing the lease ----------------------------------------------

    record(
      '30-drain-whose-lease-another-drain-takes-before-the-transaction-applies-nothing-and-marks-the-event-retryable',
      DRAIN,
      () => drain(),
      async () => {
        // After the lease and before the transaction, the lease is taken by
        // another drain. The lease's own unset of the last error stays: no
        // later write of this drain matches the row.
        prefetchScript = async (row) => {
          await raw(OUTBOX).updateOne(
            { _id: (row as { _id: Types.ObjectId })._id },
            {
              $set: {
                lease_token: 'another-drain',
                lease_expires_at: later(60_000),
              },
            },
          );
          timeline.note({ rival: 'another drain takes the lease and commits' });
          return PREFETCHED;
        };
        await seedIngestionDecoys(eventOf(1));
        await raw(OUTBOX).insertOne(
          outboxRow(1, ago(5), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 1,
            last_error: 'the last try failed',
          }),
        );
      },
    );

    record(
      '30b-drain-whose-row-another-writer-completes-keeping-the-token-before-the-transaction-awards-nothing-and-leaves-it-completed',
      DRAIN,
      () => drain(),
      async () => {
        // As in step 30, but the other writer completes the row and keeps
        // this drain's token. Only the owned read's status keeps the award
        // from running on a completed row, and only the release's status
        // keeps the row from being released again. Row 9 holds the same
        // token, so the owned read and the release must match by `_id` too.
        prefetchScript = async (row) => {
          await raw(OUTBOX).updateOne(
            { _id: (row as { _id: Types.ObjectId })._id },
            { $set: { status: 'completed', completed_at: later(0) } },
          );
          timeline.note({
            rival:
              'another writer completes the row, keeps its token and commits',
          });
          return PREFETCHED;
        };
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return { effects: [awardEffect()], effect_count: 1 };
        };
        await raw(OUTBOX).insertMany([sameTokenRow(), outboxRow(1, ago(5))]);
      },
    );

    record(
      '31-drain-whose-lease-another-drain-takes-during-the-award-rolls-the-award-back',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = async (owned, session, run) => {
          if (run === 1) {
            await raw(OUTBOX).updateOne(
              { _id: owned._id as Types.ObjectId },
              {
                $set: {
                  lease_token: 'another-drain',
                  lease_expires_at: later(60_000),
                },
              },
            );
            timeline.note({
              rival: 'another drain takes the lease and commits',
            });
          }
          await awardInSession(session, run, plainKey(QUEST, MEMBER));
          return { effects: [awardEffect()], effect_count: 1 };
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '32-drain-whose-completion-matches-nothing-rolls-back-and-releases-the-row',
      DRAIN,
      () => drain(),
      async () => {
        // The award never writes the outbox row, and a write outside the
        // transaction meets a write conflict instead (step 31). Only a write
        // in the same session can make the completion match nothing: here
        // the stand-in moves the row out of `leased` in the session.
        applyScript = async (owned, session) => {
          await outboxes.collection.updateOne(
            { _id: owned._id as Types.ObjectId },
            { $set: { status: 'quarantined' } },
            { session },
          );
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return { effects: [awardEffect()], effect_count: 1 };
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '32b-drain-whose-award-swaps-the-lease-token-in-its-session-rolls-back-and-releases-the-row',
      DRAIN,
      () => drain(),
      async () => {
        // As in step 32, but the write in the session keeps the row leased
        // and swaps its token, so only the completion's token makes it match
        // nothing. Row 9 holds this drain's token and its lease ends first,
        // so a read or write that left out the `_id` would find row 9 first.
        applyScript = async (owned, session) => {
          await outboxes.collection.updateOne(
            { _id: owned._id as Types.ObjectId },
            { $set: { lease_token: 'swapped-in-the-session' } },
            { session },
          );
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          return { effects: [awardEffect()], effect_count: 1 };
        };
        await raw(OUTBOX).insertMany([sameTokenRow(), outboxRow(1, ago(5))]);
      },
    );

    // ---- 4x and 5x: the failure path ---------------------------------------

    record(
      '40-drain-whose-award-fails-rolls-it-back-and-releases-the-row-for-one-second',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await seedIngestionDecoys(eventOf(1));
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '41-the-second-failure-waits-two-seconds-and-turns-a-processing-event-retryable',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await seedIngestionDecoys(eventOf(1));
        await raw(INGESTIONS).insertOne(
          ingestionRow(1, eventOf(1), 'processing'),
        );
        await raw(OUTBOX).insertOne(
          outboxRow(1, ago(5), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 1,
            last_error: 'the first try failed',
          }),
        );
      },
    );

    record(
      '42-the-ninth-failure-waits-256-seconds-and-replaces-the-events-last-error',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await raw(INGESTIONS).insertOne(
          ingestionRow(1, eventOf(1), 'retryable', {
            error_code: 'an older failure',
          }),
        );
        await raw(OUTBOX).insertOne(
          outboxRow(1, ago(5), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 8,
          }),
        );
      },
    );

    record(
      '43-the-tenth-failure-still-waits-256-seconds',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await raw(OUTBOX).insertOne(
          outboxRow(1, ago(5), {
            status: 'retryable',
            available_at: ago(1),
            attempts: 9,
          }),
        );
      },
    );

    // The back-off's `leased.attempts ?? 1` (service :144) never takes its
    // `1`: the lease answers the row after its `$inc`, so the count there is
    // always a number. A row with no count gets 1, and a count that is not a
    // number fails the lease itself (step 17).
    record(
      '44-a-failure-of-a-row-whose-attempts-were-below-zero-waits-one-second',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5), { attempts: -1 }));
      },
    );

    // Steps 45 to 47: the early return for a final event (service :361-366)
    // cannot change an answer on its own. The guarded write after it
    // (:367-374) excludes the same three statuses, so without the early
    // return that write matches nothing and the event stays as it is. Only a
    // writer that moved a final event back between the read and the write
    // could tell them apart, and none does: the award skips a final event
    // (`quest-task-progress.service.ts:867-872`) and writes `processing`,
    // `completed` or `ignored` only in its own transaction, and every write
    // in this file excludes the final statuses. A change to that return
    // changes the command text only (one more write that matches nothing).
    for (const [number, status] of [
      ['45', 'completed'],
      ['46', 'ignored'],
      ['47', 'quarantined'],
    ] as const) {
      record(
        `${number}-a-failure-leaves-an-event-marked-${status}-as-it-is`,
        DRAIN,
        () => drain(),
        async () => {
          applyScript = failingAward();
          await raw(INGESTIONS).insertOne(
            ingestionRow(1, eventOf(1), status, {
              outcome: { effects: [], effect_count: 0 },
              completed_at: ago(80),
            }),
          );
          await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
        },
      );
    }

    record(
      '48-a-failure-leaves-an-event-that-completes-between-its-read-and-its-write-completed',
      DRAIN,
      () => {
        // Between the event read and the guarded write, the event completes
        // elsewhere and commits. The write's status guard then matches
        // nothing.
        const original = ingestions.updateOne.bind(ingestions);
        jest.spyOn(ingestions, 'updateOne').mockImplementationOnce(((
          ...args: unknown[]
        ) =>
          (async () => {
            await raw(INGESTIONS).updateOne(
              { _id: oid(201) },
              { $set: { status: 'completed', completed_at: later(0) } },
            );
            timeline.note({
              rival: 'the event completes elsewhere and commits',
              lane: INGESTIONS,
            });
            return (original as (...a: unknown[]) => unknown)(...args);
          })()) as never);
        return drain();
      },
      async () => {
        applyScript = failingAward();
        await raw(INGESTIONS).insertOne(
          ingestionRow(1, eventOf(1), 'processing'),
        );
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '49-a-failure-whose-event-insert-loses-to-another-drain-falls-back-to-the-guarded-write',
      DRAIN,
      () => {
        // The server retries this upsert itself on a duplicate key (its filter
        // is the unique key), so the lost race is made here: another drain
        // commits the event as completed, and the upsert is answered with the
        // real duplicate-key error a second insert of that row raises. The
        // upsert itself is never sent. The guarded write that follows
        // matches nothing, so the completed event stays as it is; the rows
        // of another source type and of another event are decoys for its
        // other two predicates. Step 49b records the race with no error
        // made up.
        jest.spyOn(ingestions, 'updateOne').mockImplementationOnce((() =>
          (async () => {
            const winner = ingestionRow(1, eventOf(1), 'completed', {
              outcome: { effects: [], effect_count: 0 },
              completed_at: later(0),
              createdAt: later(0),
              updatedAt: later(0),
            });
            await raw(INGESTIONS).insertOne({ ...winner });
            let duplicate: unknown = new Error('no duplicate key error');
            try {
              await raw(INGESTIONS).insertOne({ ...winner, _id: oid(299) });
            } catch (error) {
              duplicate = error;
            }
            timeline.note({
              rival:
                'another drain commits the event as completed first; the upsert gets its duplicate-key error',
              code: (duplicate as { code?: unknown }).code ?? null,
              lane: INGESTIONS,
            });
            throw duplicate;
          })()) as never);
        return drain();
      },
      async () => {
        applyScript = failingAward();
        await seedIngestionDecoys(eventOf(1));
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '49b-a-failure-whose-event-row-another-drain-inserts-before-its-upsert-leaves-that-row-as-it-is-but-for-its-updated-time',
      DRAIN,
      () => {
        // Between the event read and the upsert, another drain inserts the
        // event row and commits, a millisecond before the upsert. Nothing is
        // made up: the upsert is sent and matches that row, so it inserts
        // nothing and the row keeps its status and has no error, but the
        // schema's timestamps still move its updated time (step 66 shows
        // the same stamp on a Point row).
        const original = ingestions.updateOne.bind(ingestions);
        jest.spyOn(ingestions, 'updateOne').mockImplementationOnce(((
          ...args: unknown[]
        ) =>
          (async () => {
            await raw(INGESTIONS).insertOne(
              ingestionRow(1, eventOf(1), 'processing', {
                createdAt: later(-1),
                updatedAt: later(-1),
              }),
            );
            timeline.note({
              rival: 'another drain inserts the event row and commits',
              lane: INGESTIONS,
            });
            return (original as (...a: unknown[]) => unknown)(...args);
          })()) as never);
        return drain();
      },
      async () => {
        applyScript = failingAward();
        await seedIngestionDecoys(eventOf(1));
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '50-a-failure-whose-event-write-the-store-refuses-rejects-the-drain-after-releasing-the-row',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward();
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
        await reader.db!.command({
          collMod: INGESTIONS,
          validator: { status: { $ne: 'retryable' } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    );

    record(
      '51-a-failure-keeps-the-first-1000-characters-of-its-message',
      DRAIN,
      () => drain(),
      async () => {
        applyScript = failingAward(
          `${'the award was refused because '.repeat(34)}and this tail is cut`,
        );
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '52-a-failure-that-throws-text-keeps-the-text',
      DRAIN,
      () => drain(),
      async () => {
        const text: unknown = 'the award threw text, not an error';
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          throw text;
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '52b-a-failure-that-throws-text-longer-than-1000-characters-keeps-all-of-it',
      DRAIN,
      () => drain(),
      async () => {
        // Only an Error's message is cut at 1000 characters (step 51).
        const text: unknown = `${'the award threw text, not an error; '.repeat(30)}and this tail is kept`;
        applyScript = async (_owned, session) => {
          await awardInSession(session, 1, plainKey(QUEST, MEMBER));
          throw text;
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '53-a-quote-fetch-that-throws-opens-no-transaction-and-releases-the-row',
      DRAIN,
      () => drain(),
      async () => {
        // The real fetch never throws (it keeps a failed quote for the award
        // to read); the stand-in throws to show the drain's own handling.
        prefetchScript = async () => {
          throw new Error('the quote provider is down');
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    // ---- 6x: after the commit ----------------------------------------------

    record(
      '60-mail-goes-to-each-added-award-with-points-and-skips-the-rest',
      DRAIN,
      () => drain(),
      async () => {
        const quiet = { completed: false };
        applyScript = async () => ({
          effects: [
            awardEffect({ ...quiet, ledger_key: 'award-a' }),
            awardEffect({ ...quiet, ledger_type: 'remove', ledger_key: 'b' }),
            awardEffect({ ...quiet, ledger_key: 'c', points_awarded: 0 }),
            awardEffect({ ...quiet, ledger_key: 'd', points_awarded: -5 }),
            awardEffect({
              ...quiet,
              ledger_key: 'e',
              beneficiary_user_id: undefined,
            }),
            awardEffect({ ...quiet, ledger_key: undefined }),
            awardEffect({
              ...quiet,
              ledger_key: 'award-f',
              points_awarded: '7',
            }),
            awardEffect({
              ...quiet,
              ledger_key: 'award-g',
              beneficiary_user_id: OTHER_MEMBER.toHexString(),
              points_awarded: 20,
              quest_id: undefined,
            }),
            null,
            awardEffect({ ...quiet, ledger_type: undefined, ledger_key: 'h' }),
          ],
          effect_count: 10,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '60b-an-award-with-no-points-field-is-not-mailed-and-a-completion-with-no-quest-is-not-counted',
      DRAIN,
      () => drain(),
      async () => {
        // A field left out reads as empty: no points is zero points, so no
        // mail, and no quest is an empty quest, so no count. The first
        // effect is mailed and counted, to show that both run here.
        applyScript = async () => ({
          effects: [
            awardEffect({ ledger_key: 'award-a' }),
            awardEffect({
              completed: false,
              ledger_key: 'award-b',
              points_awarded: undefined,
            }),
            awardEffect({
              ledger_type: undefined,
              ledger_key: undefined,
              task_key: 'task_c',
              quest_id: undefined,
            }),
          ],
          effect_count: 3,
        });
        snapshotScript = async () => ({
          complete: false,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '61-mail-that-fails-for-one-award-still-goes-to-the-next',
      DRAIN,
      () => drain(),
      async () => {
        mailFailsFor = new Set(['award-a']);
        applyScript = async () => ({
          effects: [
            awardEffect({ completed: false, ledger_key: 'award-a' }),
            awardEffect({
              completed: false,
              ledger_key: 'award-b',
              beneficiary_user_id: OTHER_MEMBER.toHexString(),
            }),
          ],
          effect_count: 2,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '62-drain-without-a-mail-service-still-counts-the-award',
      { method: 'drainOne', mail: 'none' },
      () => drain({ withMail: false }),
      async () => {
        applyScript = async () => ({
          effects: [awardEffect()],
          effect_count: 1,
        });
        snapshotScript = async () => ({
          complete: true,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '63-analytics-count-each-completed-task-and-check-each-quest-and-member-once',
      DRAIN,
      () => drain(),
      async () => {
        const counted = { ledger_type: undefined, ledger_key: undefined };
        const other = OTHER_QUEST.toHexString();
        applyScript = async () => ({
          effects: [
            awardEffect({ ...counted, task_key: 'task_a' }),
            awardEffect({ ...counted, task_key: 'task_b' }),
            awardEffect({ ...counted, task_key: 'task_a', quest_id: other }),
            awardEffect({
              ...counted,
              task_key: 'task_a',
              beneficiary_user_id: OTHER_MEMBER.toHexString(),
            }),
            awardEffect({ ...counted, task_key: 'task_c', completed: false }),
            awardEffect({ ...counted, task_key: 'task_d', completed: 'true' }),
            awardEffect({ ...counted, task_key: undefined }),
            awardEffect({ ...counted, task_key: 'task_e', quest_id: '' }),
            awardEffect({
              ...counted,
              task_key: 'task_f',
              beneficiary_user_id: undefined,
            }),
          ],
          effect_count: 9,
        });
        snapshotScript = async (questId, userId) => {
          if (questId === other) {
            return { complete: false, tasks_completed: 1, points_awarded: 50 };
          }
          if (userId === OTHER_MEMBER.toHexString()) return null;
          return { complete: true, tasks_completed: 2, points_awarded: 100 };
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '64-analytics-that-fail-are-logged-by-error-name-and-never-stop-the-drain',
      DRAIN,
      () => drain(),
      async () => {
        const counted = { ledger_type: undefined, ledger_key: undefined };
        const other = OTHER_QUEST.toHexString();
        applyScript = async () => ({
          effects: [
            awardEffect({ ...counted, task_key: 'task_a' }),
            awardEffect({ ...counted, task_key: 'task_a', quest_id: other }),
          ],
          effect_count: 2,
        });
        // The first task count is refused, the second throws before it
        // returns, and the second quest's completion count is refused. The
        // first quest's snapshot throws.
        captureAnswer = (_event, run) =>
          run === 1 ? 'reject' : run === 2 ? 'throw' : 'reject';
        snapshotScript = async (questId) => {
          if (questId !== other) throw new Error('the snapshot read failed');
          return { complete: true, tasks_completed: 1, points_awarded: 50 };
        };
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    /**
     * The award row of epoch 0, the ad double of that task, and the outcome
     * of a drain whose award took epoch 0 back in its transaction.
     */
    async function seedReversal(): Promise<void> {
      await raw('points').insertMany([
        {
          _id: oid(301),
          user_id: MEMBER,
          point: 100,
          type: 'add',
          action: 'quest_task_v2',
          idempotency_key: plainKey(QUEST, MEMBER),
        },
        {
          _id: oid(302),
          user_id: MEMBER,
          conversion_id: 0,
          point: 50,
          type: 'add',
          action: 'quest_task_ad_double',
          idempotency_key: doubleKey(QUEST, MEMBER),
        },
      ]);
      applyScript = async (_owned, session) => {
        await awardInSession(
          session,
          3,
          `${plainKey(QUEST, MEMBER)}:compensation`,
          100,
          { type: 'remove' },
        );
        return {
          effects: [
            awardEffect({
              ledger_key: plainKey(QUEST, MEMBER, 0, 'task_other'),
              task_key: 'task_other',
            }),
            awardEffect({
              ledger_type: 'remove',
              ledger_key: `${plainKey(QUEST, MEMBER)}:compensation`,
              points_awarded: 100,
              completed: false,
            }),
          ],
          effect_count: 2,
        };
      };
      snapshotScript = async () => ({
        complete: false,
        tasks_completed: 1,
        points_awarded: 50,
      });
      await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
    }

    record(
      '65-a-reversed-award-takes-its-ad-double-back-after-the-mail-and-the-counts',
      DRAIN,
      () => drain(),
      () => seedReversal(),
    );

    record(
      // The upsert matches the stored reversal, so it inserts nothing, but
      // the Point schema's timestamps still set `updatedAt` on that row.
      '66-a-reversal-whose-double-was-already-taken-back-adds-no-row-but-moves-its-updated-time',
      DRAIN,
      () => drain(),
      async () => {
        await seedReversal();
        await raw('points').insertOne({
          _id: oid(304),
          user_id: MEMBER,
          conversion_id: 0,
          point: 50,
          type: 'remove',
          action: 'quest_task_ad_double',
          idempotency_key: `${doubleKey(QUEST, MEMBER)}:compensation`,
        });
      },
    );

    record(
      '67-a-reversal-the-store-refuses-is-logged-with-the-outbox-id-and-the-drain-still-succeeds',
      DRAIN,
      () => drain(),
      async () => {
        await seedReversal();
        await reader.db!.command({
          collMod: 'points',
          validator: {
            $or: [{ action: { $ne: 'quest_task_ad_double' } }, { type: 'add' }],
          },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    );

    record(
      '67b-failures-that-are-not-errors-are-logged-as-unknown-error-the-counts-before-the-reversal',
      DRAIN,
      () => {
        // The reversal's first read is answered with text, not an error.
        const text: unknown = 'the store answered text, not an error';
        jest.spyOn(points, 'find').mockImplementationOnce((() => ({
          lean: () => ({ exec: () => Promise.reject(text) }),
        })) as never);
        return drain();
      },
      async () => {
        // Both counts of the completed task are refused with text too. Each
        // failure is logged as "unknown error", never with what was thrown,
        // and the counts' lines come before the reversal's.
        captureAnswer = () => 'reject-text';
        applyScript = async () => ({
          effects: [
            awardEffect({ ledger_type: undefined, ledger_key: undefined }),
            awardEffect({
              ledger_type: 'remove',
              ledger_key: `${plainKey(QUEST, MEMBER)}:compensation`,
              completed: false,
            }),
          ],
          effect_count: 2,
        });
        snapshotScript = async () => ({
          complete: true,
          tasks_completed: 1,
          points_awarded: 50,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '68-reversal-reads-only-a-plain-task-award-of-the-member-it-names',
      DRAIN,
      () => drain(),
      async () => {
        const removal = { ledger_type: 'remove', completed: false };
        const member = MEMBER.toHexString();
        const friend = FRIEND.toHexString();
        applyScript = async () => ({
          effects: [
            awardEffect({
              ...removal,
              ledger_key: `quest:${QUEST.toHexString()}:task:${SIGN_UP_TASK}:referrer:${member}:referee:${friend}:epoch:0:compensation`,
            }),
            awardEffect({
              ...removal,
              ledger_key: `${plainKey(QUEST, OTHER_MEMBER)}:compensation`,
            }),
            awardEffect({
              ...removal,
              ledger_key: `${plainKey(QUEST, MEMBER)}:gogopass:v1:compensation`,
            }),
            awardEffect({ ...removal, ledger_key: undefined }),
            awardEffect({
              ...removal,
              beneficiary_user_id: undefined,
            }),
            // A plain key with no `:compensation` suffix is still read.
            awardEffect({ ...removal, ledger_key: plainKey(QUEST, MEMBER, 2) }),
          ],
          effect_count: 6,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '68b-reversal-reads-no-added-award-even-one-whose-current-award-was-taken-back',
      DRAIN,
      () => drain(),
      async () => {
        // A replayed outcome lists the award of epoch 0 as added, while the
        // ledger has since taken that award back and still holds its ad
        // double. Only removals are read, so the double stays.
        await raw('points').insertMany([
          {
            _id: oid(301),
            user_id: MEMBER,
            point: 100,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: plainKey(QUEST, MEMBER),
          },
          {
            _id: oid(302),
            user_id: MEMBER,
            conversion_id: 0,
            point: 50,
            type: 'add',
            action: 'quest_task_ad_double',
            idempotency_key: doubleKey(QUEST, MEMBER),
          },
          {
            _id: oid(303),
            user_id: MEMBER,
            point: 100,
            type: 'remove',
            action: 'quest_task_v2',
            idempotency_key: `${plainKey(QUEST, MEMBER)}:compensation`,
          },
        ]);
        applyScript = async () => ({
          duplicate: true,
          effects: [awardEffect({ completed: false, points_awarded: 100 })],
          effect_count: 1,
        });
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    // ---- 7x: the scheduled drain -------------------------------------------

    record(
      '70-scheduled-drain-drains-due-rows-until-none-is-due',
      TICK,
      () => tick(),
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(30)),
          outboxRow(2, ago(20)),
          outboxRow(3, ago(10), { available_at: later(1) }),
        ]);
      },
    );

    record(
      '71-scheduled-drain-while-task-v2-is-off-does-nothing',
      TICK,
      () => tick(),
      async () => {
        gateOn = false;
        await raw(OUTBOX).insertOne(outboxRow(1, ago(30)));
      },
    );

    record(
      '72-a-second-tick-while-the-first-runs-drains-nothing',
      { method: 'scheduledDrain', times: 'twice at once on one service' },
      async () => {
        const service = consumer();
        return Promise.all([
          outcome(() => service.scheduledDrain()),
          outcome(() => service.scheduledDrain()),
        ]);
      },
      async () => {
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(30)),
          outboxRow(2, ago(20)),
        ]);
      },
    );

    record(
      '73-a-second-tick-after-the-first-ends-drains-a-row-added-between-them',
      { method: 'scheduledDrain', times: 'twice in turn on one service' },
      async () => {
        const service = consumer();
        const first = await outcome(() => service.scheduledDrain());
        await raw(OUTBOX).insertOne(outboxRow(2, ago(4)));
        timeline.note({ rival: 'another writer adds a due row and commits' });
        const second = await outcome(() => service.scheduledDrain());
        return [first, second];
      },
      async () => {
        await raw(OUTBOX).insertOne(outboxRow(1, ago(5)));
      },
    );

    record(
      '74-a-tick-after-a-tick-whose-drain-rejects-drains-the-next-row',
      { method: 'scheduledDrain', times: 'twice in turn on one service' },
      async () => {
        const service = consumer();
        const first = await outcome(() => service.scheduledDrain());
        const second = await outcome(() => service.scheduledDrain());
        return [first, second];
      },
      async () => {
        // The first row's award fails and the store refuses its event's
        // retry mark (step 50), so the first tick rejects. The released row
        // waits a second, and the second tick drains the next row.
        const failFirst = failingAward();
        applyScript = async (owned, session, run) =>
          run === 1
            ? failFirst(owned, session, run)
            : { effects: [], effect_count: 0 };
        await raw(OUTBOX).insertMany([
          outboxRow(1, ago(10)),
          outboxRow(2, ago(5)),
        ]);
        await reader.db!.command({
          collMod: INGESTIONS,
          validator: { status: { $ne: 'retryable' } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    );

    record(
      // Twenty drains repeat one timeline twenty times, so this step keeps
      // the answer, the award count, the rows still due and the changed
      // rows only.
      '75-one-tick-drains-twenty-due-rows-and-leaves-the-twenty-first-for-the-next-tick',
      { method: 'scheduledDrain', due: 21 },
      async () => {
        const answer = await tick();
        const due = await raw(OUTBOX)
          .find({ status: 'pending' }, { sort: { _id: 1 } })
          .toArray();
        return {
          answer,
          awards: applyRuns,
          stillDue: due.map((row) => plain(row._id)),
        };
      },
      async () => {
        await raw(OUTBOX).insertMany(
          Array.from({ length: 21 }, (_, index) =>
            outboxRow(index + 1, ago(60 - index)),
          ),
        );
      },
      recordedWithoutTimeline,
    );

    // ---- 8x: the real award ------------------------------------------------

    /** A member, the friend they invited, a quest for it and its sign-up. */
    async function seedSignUp(
      outboxExtra: Record<string, unknown> = {},
    ): Promise<void> {
      useRealAward = true;
      await readerUsers.create({
        _id: MEMBER,
        id_firebase: 'firebase-member',
        email: 'firebase-member@example.com',
      });
      const friend: Record<string, unknown> = {
        _id: FRIEND,
        id_firebase: 'firebase-friend',
        email: 'firebase-friend@example.com',
        referred_by: MEMBER.toHexString(),
        createdAt: ago(2),
      };
      await readerUsers.create(friend as never);
      await raw('quests').insertOne(signUpQuest());
      await raw(OUTBOX).insertOne({
        _id: oid(180),
        source_type: 'account_registration',
        source_event_id: `account:${FRIEND.toHexString()}:created:v1`,
        aggregate_id: FRIEND.toHexString(),
        event_type: 'account_created',
        transition_version: 1,
        occurred_at: ago(2),
        payload: {
          user_id: FRIEND.toHexString(),
          referrer_id: MEMBER.toHexString(),
          registration_source: 'line',
        },
        status: 'pending',
        attempts: 0,
        createdAt: ago(1),
        updatedAt: ago(1),
        ...outboxExtra,
      });
    }

    record(
      '80-a-real-sign-up-award-commits-in-the-drains-transaction-with-the-completion',
      { method: 'drainOne', award: 'the real QuestTaskProgressService' },
      () => drain(),
      () => seedSignUp(),
    );

    record(
      '81-a-replayed-event-whose-award-committed-pays-nothing-again-and-mails-the-same-key',
      { method: 'drainOne', award: 'the real QuestTaskProgressService' },
      () => drain(),
      async () => {
        await seedSignUp();
        const effect = signUpEffect();
        await raw(INGESTIONS).insertOne({
          _id: oid(201),
          source_type: 'account_registration',
          source_event_id: `account:${FRIEND.toHexString()}:created:v1`,
          status: 'completed',
          outcome: { effects: [effect], effect_count: 1 },
          completed_at: ago(3),
          createdAt: ago(3),
          updatedAt: ago(3),
        });
        await raw('points').insertOne({
          _id: oid(301),
          user_id: MEMBER,
          referral_id: FRIEND,
          conversion_id: 0,
          point: 100,
          type: 'add',
          action: 'quest_task_v2',
          idempotency_key: effect.ledger_key,
        });
        await raw('quest_task_progress').insertOne({
          _id: oid(401),
          quest_id: QUEST,
          task_key: SIGN_UP_TASK,
          task_type: 'friend_referral',
          progress_scope_key: effect.scope_key,
          beneficiary_user_id: MEMBER,
          referee_user_id: FRIEND,
          current_value: 1,
          target_value: 1,
          completed: true,
          active_award: true,
          award_epoch: 0,
          active_awarded_points: 100,
          cap_reached: false,
        });
      },
    );

    record(
      '82-a-real-award-that-fails-after-its-last-write-rolls-every-write-back',
      {
        method: 'drainOne',
        award: 'the real QuestTaskProgressService',
        fails: 'after_outcome_update',
      },
      () => drain(),
      async () => {
        failAfter = 'after_outcome_update';
        await seedSignUp();
      },
    );

    record(
      '83-two-drains-at-once-pay-the-award-once',
      {
        method: 'drainOne',
        award: 'the real QuestTaskProgressService',
        times: 'two services at once',
      },
      async () => {
        const answers = await Promise.all([
          outcome(() => consumer().drainOne()),
          outcome(() => consumer().drainOne()),
        ]);
        return {
          answers: answers
            .map((answer) => JSON.stringify(answer))
            .sort()
            .map((text) => JSON.parse(text) as unknown),
          outside: [...outside],
        };
      },
      () => seedSignUp(),
      recordedWithoutTimeline,
    );
  },
);
