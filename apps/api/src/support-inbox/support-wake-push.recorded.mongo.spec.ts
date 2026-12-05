import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { createFailingView } from '../test-support/mongo-port-contract';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { recordedServiceCalls } from '../test-support/recorded-service-call';
import { User, UserSchema } from '../user/schemas/user.schema';

import {
  SupportThread,
  SupportThreadSchema,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SUPPORT_WAKE_PUSH_COALESCE_MS,
  SupportWakePushService,
  type SupportWakePushResult,
} from './support-wake-push';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 2. The support-reply wake push, recorded on the code before the
 * thread claim moved behind a port. The service then took the thread model
 * itself; since the move this file wraps the same model in the real adapter,
 * and nothing else in the file or in the recordings changed. The module has no
 * route, so each step replays one `notifyStaffReply` call and compares its
 * answer, the log lines, the thread row, and the ordered trace of the member
 * read, the stand-ins for the preference read and the dispatcher, and the
 * push-slot claim (the order is the point: preferences, then the member, then
 * the claim, then the dispatch).
 *
 * `NOW` is the `now` the caller passes. The mocked system clock is one second
 * further on for each step, so `updatedAt` (stamped by Mongoose at write
 * time) is told apart from `last_member_push_at` (the caller's `now`) and
 * from the step before. Commands drop `$db`, `lsid` and `txnNumber`. A store
 * error is read only for its `code`, as the service reads it. The preference
 * read and the dispatcher are stand-ins: neither touches this module's data.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const OUTSIDER = '64b0000000000000000000a2';
const MISSING_MEMBER = '64b0000000000000000000a3';
const THREAD = '64b0000000000000000000c1';
const ABSENT_THREAD = '64b0000000000000000000c9';
/** Another member's thread with a free push slot, stored first in every step. */
const DECOY_THREAD = '64b0000000000000000000c0';
const DECOY_OWNER = '64b0000000000000000000a9';
const THREADS = 'support_threads';
const USERS = 'users';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_USERS = 'users_failing';
const FAILING_USERS_SOURCE = 'users_failing_source';
const KEPT_COLLECTIONS = [
  THREADS,
  USERS,
  FAILING_THREADS,
  FAILING_USERS,
] as const;
const DROPPED_COMMAND_FIELDS = new Set([
  '$clusterTime',
  '$db',
  '$readPreference',
  'lsid',
  'txnNumber',
]);
const COLLECTION_KEYS = [
  'find',
  'count',
  'aggregate',
  'insert',
  'update',
  'delete',
  'findAndModify',
] as const;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON, keys sorted, so a second run records the same bytes. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype && typeof boxed.toString === 'function') {
      return { $bson: boxed._bsontype, value: boxed.toString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function commandCollection(
  command: Record<string, unknown>,
): string | undefined {
  for (const key of COLLECTION_KEYS) {
    const value = command[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

type Preferences = { push: { enabled: boolean } };
type DispatchRequest = {
  userId: string;
  dedupeKey: string;
  payload: (locale: 'en' | 'th' | 'vi') => unknown;
};
type DispatchOutcome =
  { status: string } | { throws: { code: string; message: string } };

const BACKSLASH = String.fromCharCode(92);

/**
 * Text with every character outside printable ASCII written as a braced
 * unicode escape, so a recording holds no non-ASCII byte. The Thai copy of the
 * push is recorded this way.
 */
function asciiOnly(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    out +=
      code >= 32 && code < 127 ? char : `${BACKSLASH}u{${code.toString(16)}}`;
  }
  return out;
}

describeLocalMongo('support wake push, recorded (#6468 Part 2)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let database = '';
  let service: SupportWakePushService;
  let threadsDown: SupportWakePushService;
  let usersDown: SupportWakePushService;
  let threadRows: mongoose.Model<SupportThreadDocument>;

  /** What the two stand-ins answer in the step that is running. */
  let preferences: Preferences = { push: { enabled: true } };
  let dispatch: DispatchOutcome = { status: 'sent' };

  /** One ordered list: driver commands and the stand-in calls, as they ran. */
  const trace: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;

  // The step's row changes are read through a second connection that does not
  // monitor commands, so the harness's own reads stay out of the trace.
  let reader: Connection;
  const readerConn = () => reader;
  const names = new Set<string>(KEPT_COLLECTIONS);

  const orderedTrace: EffectSource = {
    begin() {
      trace.length = 0;
      const client = connection.getClient();
      if (listener) client.off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const collection = commandCollection(event.command);
        if (!collection || !names.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        trace.push({ driver: kept });
      };
      client.on('commandStarted', listener);
    },
    end() {
      if (listener) connection.getClient().off('commandStarted', listener);
      listener = undefined;
      return trace.splice(0);
    },
  };

  function loggerLines(level: 'log' | 'warn'): EffectSource {
    let spy: jest.SpyInstance | undefined;
    return {
      begin() {
        spy?.mockRestore();
        spy = jest
          .spyOn(Logger.prototype, level)
          .mockImplementation(() => undefined);
      },
      end() {
        const lines = (spy?.mock.calls ?? []).map((call) =>
          call.map((part) => String(part)),
        );
        spy?.mockRestore();
        spy = undefined;
        return lines;
      },
    };
  }

  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/support-wake-push'),
    {
      effects: {
        logs: loggerLines('log'),
        warnings: loggerLines('warn'),
        thread: changedRowsIn(readerConn, THREADS),
        trace: orderedTrace,
      },
    },
  );

  function thread(
    overrides: {
      id?: string;
      channel?: string;
      owner?: string;
      gogocashUser?: string | null;
    } = {},
  ) {
    const owner = overrides.owner ?? MEMBER;
    const linked =
      overrides.gogocashUser === undefined ? owner : overrides.gogocashUser;
    return {
      _id: new Types.ObjectId(overrides.id ?? THREAD),
      channel: overrides.channel ?? 'in_app',
      channel_user_id: owner,
      gogocash_user_id: linked === null ? null : new Types.ObjectId(linked),
    };
  }

  /** The thread as the store holds it before a step, with the claim field as given. */
  async function seedThread(
    claim: { present: false } | { present: true; at: Date | null },
    owner: string = MEMBER,
  ): Promise<void> {
    const row: Record<string, unknown> = {
      _id: new Types.ObjectId(THREAD),
      channel: 'in_app',
      channel_user_id: owner,
      gogocash_user_id: new Types.ObjectId(owner),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
      createdAt: new Date('2026-11-15T03:00:00.000Z'),
      updatedAt: new Date('2026-11-15T04:00:00.000Z'),
      __v: 0,
    };
    if (claim.present) row.last_member_push_at = claim.at;
    await threadRows.collection.deleteMany({});
    await threadRows.collection.insertMany([decoyThread(), row], {
      ordered: true,
    });
  }

  /**
   * Stored before the thread under test, with a free push slot. A claim that
   * lost its thread id would take this one's slot, and the step's row changes
   * would show it.
   */
  function decoyThread(): Record<string, unknown> {
    return {
      _id: new Types.ObjectId(DECOY_THREAD),
      channel: 'in_app',
      channel_user_id: DECOY_OWNER,
      gogocash_user_id: new Types.ObjectId(DECOY_OWNER),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
      last_member_push_at: null,
      createdAt: new Date('2026-11-15T03:00:00.000Z'),
      updatedAt: new Date('2026-11-15T04:00:00.000Z'),
      __v: 0,
    };
  }

  /** Runs before a step: its own clock, its own stand-in answers, its own thread. */
  async function prepare(
    step: number,
    options: {
      claim?: { present: false } | { present: true; at: Date | null };
      noThread?: boolean;
      optedIn?: boolean;
      dispatches?: DispatchOutcome;
    } = {},
  ): Promise<void> {
    jest.setSystemTime(new Date(NOW.getTime() + step * 1000));
    preferences = { push: { enabled: options.optedIn ?? true } };
    dispatch = options.dispatches ?? { status: 'sent' };
    if (options.noThread) {
      await threadRows.collection.deleteMany({});
      await threadRows.collection.insertOne(decoyThread());
    } else {
      await seedThread(options.claim ?? { present: true, at: null });
    }
  }

  function scrub(message: string): string {
    return database.length > 0
      ? message.split(database).join('recorded_db')
      : message;
  }

  async function settle(
    run: () => Promise<SupportWakePushResult>,
  ): Promise<Record<string, unknown>> {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: scrub(message),
      };
    }
  }

  function call(
    service_: SupportWakePushService,
    input: {
      thread: ReturnType<typeof thread>;
      messageId: string;
      now?: Date;
    },
  ) {
    return settle(() => service_.notifyStaffReply(input));
  }

  beforeAll(async () => {
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_ENABLED_MARKETS = 'TH';
    delete process.env.PUSH_INTERNAL_USER_IDS;
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    database = `recorded_support_wake_push_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    reader = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    threadRows = connection.model<SupportThreadDocument>(
      SupportThread.name,
      SupportThreadSchema,
    );
    const users = connection.model(User.name, UserSchema);
    await threadRows.createCollection();
    await users.createCollection();
    await connection.db!.createCollection(FAILING_THREADS_SOURCE);
    await connection.db!.createCollection(FAILING_USERS_SOURCE);
    await createFailingView(
      connection,
      FAILING_THREADS_SOURCE,
      FAILING_THREADS,
    );
    await createFailingView(connection, FAILING_USERS_SOURCE, FAILING_USERS);
    const failingThreadsSchema = SupportThreadSchema.clone();
    failingThreadsSchema.set('collection', FAILING_THREADS);
    const failingThreads = connection.model<SupportThreadDocument>(
      'SupportThreadFailing',
      failingThreadsSchema,
      FAILING_THREADS,
    );
    const failingUsersSchema = UserSchema.clone();
    failingUsersSchema.set('collection', FAILING_USERS);
    const failingUsers = connection.model(
      'UserFailing',
      failingUsersSchema,
      FAILING_USERS,
    );
    if (threadRows.collection.name !== THREADS) {
      throw new Error(`threads collection is ${threadRows.collection.name}`);
    }
    if (users.collection.name !== USERS) {
      throw new Error(`users collection is ${users.collection.name}`);
    }
    if (failingThreads.collection.name !== FAILING_THREADS) {
      throw new Error(
        `failing threads collection is ${failingThreads.collection.name}`,
      );
    }
    if (failingUsers.collection.name !== FAILING_USERS) {
      throw new Error(
        `failing users collection is ${failingUsers.collection.name}`,
      );
    }
    await users.collection.insertMany([
      { _id: new Types.ObjectId(MEMBER), market: 'TH', anonymized_at: null },
      { _id: new Types.ObjectId(OUTSIDER), market: 'VN', anonymized_at: null },
    ]);
    const stubPreferences = {
      getPreferences: async (userId: string) => {
        trace.push({ stub: 'preferences.getPreferences', userId });
        return {
          push: { ...preferences.push, available: true, comingSoon: false },
        };
      },
    };
    const stubDispatcher = {
      dispatchToUser: async (request: DispatchRequest) => {
        trace.push({
          stub: 'dispatcher.dispatchToUser',
          userId: request.userId,
          dedupeKey: request.dedupeKey,
          payloads: {
            en: request.payload('en'),
            th: asciiOnly(JSON.stringify(request.payload('th'))),
            vi: request.payload('vi'),
          },
        });
        if ('throws' in dispatch) {
          throw Object.assign(new Error(dispatch.throws.message), {
            code: dispatch.throws.code,
          });
        }
        return {
          status: dispatch.status,
          attempted: 1,
          sent: 1,
          retried: 0,
          pruned: 0,
          failed: 0,
        };
      },
    };
    service = new SupportWakePushService(
      new MongoSupportWakePushAdapter(threadRows),
      new MongoSupportInboxMemberAdapter(users as never),
      stubPreferences as never,
      stubDispatcher as never,
    );
    threadsDown = new SupportWakePushService(
      new MongoSupportWakePushAdapter(failingThreads),
      new MongoSupportInboxMemberAdapter(users as never),
      stubPreferences as never,
      stubDispatcher as never,
    );
    usersDown = new SupportWakePushService(
      new MongoSupportWakePushAdapter(threadRows),
      new MongoSupportInboxMemberAdapter(failingUsers as never),
      stubPreferences as never,
      stubDispatcher as never,
    );
  });

  afterAll(async () => {
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_ENABLED_MARKETS;
    await connection?.dropDatabase().catch(() => undefined);
    await reader?.close();
    await connection?.close();
    jest.useRealTimers();
    jest.restoreAllMocks();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  it('01-first-push-sent', async () => {
    const input = { thread: thread(), messageId: 'msg-1', now: NOW };
    await replay(
      '01-first-push-sent',
      input,
      () => call(service, input),
      () => prepare(1),
    );
  });

  it('02-legacy-thread-without-the-field-sent', async () => {
    const input = { thread: thread(), messageId: 'msg-2', now: NOW };
    await replay(
      '02-legacy-thread-without-the-field-sent',
      input,
      () => call(service, input),
      () => prepare(2, { claim: { present: false } }),
    );
  });

  it('03-coalesced-inside-the-window', async () => {
    const input = { thread: thread(), messageId: 'msg-3', now: NOW };
    await replay(
      '03-coalesced-inside-the-window',
      input,
      () => call(service, input),
      () =>
        prepare(3, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - 60_000),
          },
        }),
    );
  });

  it('04-claimed-exactly-at-the-cutoff', async () => {
    const input = { thread: thread(), messageId: 'msg-4', now: NOW };
    await replay(
      '04-claimed-exactly-at-the-cutoff',
      input,
      () => call(service, input),
      () =>
        prepare(4, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS),
          },
        }),
    );
  });

  it('05-coalesced-one-millisecond-inside-the-window', async () => {
    const input = { thread: thread(), messageId: 'msg-5', now: NOW };
    await replay(
      '05-coalesced-one-millisecond-inside-the-window',
      input,
      () => call(service, input),
      () =>
        prepare(5, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS + 1),
          },
        }),
    );
  });

  it('06-thread-row-gone', async () => {
    const input = {
      thread: thread({ id: ABSENT_THREAD }),
      messageId: 'msg-6',
      now: NOW,
    };
    await replay(
      '06-thread-row-gone',
      input,
      () => call(service, input),
      () => prepare(6, { noThread: true }),
    );
  });

  it('07-not-an-in-app-thread', async () => {
    const input = {
      thread: thread({ channel: 'line_oa' }),
      messageId: 'msg-7',
      now: NOW,
    };
    await replay(
      '07-not-an-in-app-thread',
      input,
      () => call(service, input),
      () => prepare(7),
    );
  });

  it('08-thread-linked-to-another-member', async () => {
    const input = {
      thread: thread({ gogocashUser: OUTSIDER }),
      messageId: 'msg-8',
      now: NOW,
    };
    await replay(
      '08-thread-linked-to-another-member',
      input,
      () => call(service, input),
      () => prepare(8),
    );
  });

  it('09-push-switched-off', async () => {
    const input = { thread: thread(), messageId: 'msg-9', now: NOW };
    await replay(
      '09-push-switched-off',
      input,
      async () => {
        delete process.env.PUSH_ENABLED;
        try {
          return await call(service, input);
        } finally {
          process.env.PUSH_ENABLED = '1';
        }
      },
      () => prepare(9),
    );
  });

  it('10-member-opted-out', async () => {
    const input = { thread: thread(), messageId: 'msg-10', now: NOW };
    await replay(
      '10-member-opted-out',
      input,
      () => call(service, input),
      () => prepare(10, { optedIn: false }),
    );
  });

  it('11-market-outside-the-rollout', async () => {
    const input = {
      thread: thread({ owner: OUTSIDER }),
      messageId: 'msg-11',
      now: NOW,
    };
    await replay(
      '11-market-outside-the-rollout',
      input,
      () => call(service, input),
      async () => {
        await prepare(11);
        await seedThread({ present: true, at: null }, OUTSIDER);
      },
    );
  });

  it('12-member-row-missing', async () => {
    const input = {
      thread: thread({ owner: MISSING_MEMBER }),
      messageId: 'msg-12',
      now: NOW,
    };
    await replay(
      '12-member-row-missing',
      input,
      () => call(service, input),
      async () => {
        await prepare(12);
        await seedThread({ present: true, at: null }, MISSING_MEMBER);
      },
    );
  });

  it('13-dispatch-throws-after-the-claim', async () => {
    const input = { thread: thread(), messageId: 'msg-13', now: NOW };
    await replay(
      '13-dispatch-throws-after-the-claim',
      input,
      () => call(service, input),
      () =>
        prepare(13, {
          dispatches: { throws: { code: 'E_BOOM', message: 'boom' } },
        }),
    );
  });

  it('14-no-device-still-burns-the-slot', async () => {
    const input = { thread: thread(), messageId: 'msg-14', now: NOW };
    await replay(
      '14-no-device-still-burns-the-slot',
      input,
      () => call(service, input),
      () => prepare(14, { dispatches: { status: 'skipped_no_devices' } }),
    );
  });

  it('15-claim-write-fails', async () => {
    const input = { thread: thread(), messageId: 'msg-15', now: NOW };
    await replay(
      '15-claim-write-fails',
      input,
      () => call(threadsDown, input),
      () => prepare(15),
    );
  });

  it('16-member-read-fails', async () => {
    const input = { thread: thread(), messageId: 'msg-16', now: NOW };
    await replay(
      '16-member-read-fails',
      input,
      () => call(usersDown, input),
      () => prepare(16),
    );
  });

  it('17-now-left-out-reads-the-clock', async () => {
    const input = { thread: thread(), messageId: 'msg-17' };
    await replay(
      '17-now-left-out-reads-the-clock',
      { ...input, now: null },
      () => call(service, input),
      () => prepare(17),
    );
  });
});
