import { createHash } from 'node:crypto';
import {
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { NotificationPreferenceService } from '../notification/notification-preference.service';
import { PushDispatcherService } from '../notification/push-dispatcher.service';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import {
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import {
  SupportMemberNote,
  SupportMemberNoteSchema,
} from './schemas/support-member-note.schema';
import {
  SupportMessage,
  SupportMessageSchema,
} from './schemas/support-message.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
} from './schemas/support-saved-reply.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from './schemas/support-thread.schema';
import { SUPPORT_INBOX_LIST_PORT_PROVIDER } from './support-inbox-list.mongo.adapter';
import { SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER } from './support-inbox-member-records.mongo.adapter';
import { SUPPORT_INBOX_MEMBER_PORT_PROVIDER } from './support-inbox-member.mongo.adapter';
import { SUPPORT_INBOX_NOTES_PORT_PROVIDER } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { SUPPORT_INBOX_SEND_PORT_PROVIDER } from './support-inbox-send.mongo.adapter';
import { SUPPORT_INBOX_STORE_PORT_PROVIDER } from './support-inbox-store.mongo.adapter';
import { SUPPORT_INBOX_THREAD_PORT_PROVIDER } from './support-inbox-thread.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER } from './support-line-auto-ack.mongo.adapter';
import { SupportWakePushService } from './support-wake-push';
import { SUPPORT_WAKE_PUSH_PORT_PROVIDER } from './support-wake-push.mongo.adapter';

/**
 * The service calls randomUUID for a claim's retry key. A spy installed
 * after the service loads does not see that binding, so the key changes
 * every run. This mock is in place before the service loads, and each step
 * resets the counter so the key is the same when the step runs alone.
 */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const holder = globalThis as { __supportInboxRecordedUuid?: number };
      const n = (holder.__supportInboxRecordedUuid ?? 0) + 1;
      holder.__supportInboxRecordedUuid = n;
      const tail = n.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    },
  };
});

/**
 * #6468 Part 9a. Staff send and the outbound claim, recorded on today's
 * code before those calls move behind the data-access layer.
 *
 * Entry point: POST /admin/customer-inbox/:threadId/send. Each step records
 * the status, headers and body, every Nest log line, the admin activity
 * rows, the rows changed in support_threads and support_messages, every
 * driver command against the chats, their messages, the members and the
 * activity log (without lsid, txnNumber or $db), and whether a provider
 * call was made. The provider call is a stand-in: this file never reaches
 * LINE or Facebook. Recorded once, then left unchanged.
 *
 * Part 9b (store, snapshot, gather and erase) is a separate pair. The
 * shared helpers holdThreadForWrite and markOutbound are on this path and
 * are recorded here.
 *
 * Push stays off, which is how the process ships: PUSH_ENABLED is pinned
 * unset in the app's `env`, with the LINE and Facebook tokens, so nothing
 * exported in the shell reaches a step. A step that needs a token sets it.
 * The wake push is the real service, so the log line is the one it writes
 * when push is off. Its preference and dispatcher stand-ins throw if a
 * step reaches them.
 */

const preferenceStub = {
  getPreferences(): never {
    throw new Error('push is off, so preferences stay unread');
  },
};

const dispatcherStub = {
  dispatchToUser(): never {
    throw new Error('push is off, so nothing is dispatched');
  },
};

@Injectable()
class WarmSupportIndexes implements OnApplicationBootstrap {
  constructor(private readonly inbox: SupportInboxService) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.inbox.ensureSupportIndexes();
  }
}

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SupportThread.name, schema: SupportThreadSchema },
      { name: SupportMessage.name, schema: SupportMessageSchema },
      { name: SupportMemberNote.name, schema: SupportMemberNoteSchema },
      { name: SupportSavedReply.name, schema: SupportSavedReplySchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [AdminSupportInboxController],
  providers: [
    SUPPORT_INBOX_NOTES_PORT_PROVIDER,
    SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER,
    SUPPORT_INBOX_LIST_PORT_PROVIDER,
    SUPPORT_INBOX_THREAD_PORT_PROVIDER,
    SUPPORT_INBOX_SEND_PORT_PROVIDER,
    SUPPORT_INBOX_STORE_PORT_PROVIDER,
    // #6468 Part 10a: the services read members through it.
    SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
    SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
    SUPPORT_WAKE_PUSH_PORT_PROVIDER,
    SupportInboxNotesService,
    SupportInboxService,
    SupportWakePushService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    WarmSupportIndexes,
    { provide: NotificationPreferenceService, useValue: preferenceStub },
    { provide: PushDispatcherService, useValue: dispatcherStub },
  ],
})
class SupportInboxSendRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok: the instant useRecordedApp freezes. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEDUPE_WINDOW_MS = 2 * 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);
/** Messenger's reply window closes 24 hours after the last inbound message. */
const DAY_AGO = new Date(NOW.getTime() - DAY_MS);
const DAY_AGO_PLUS_1_MS = new Date(NOW.getTime() - DAY_MS + 1);
/**
 * 90 s into NOW's 2-minute bucket. NOW sits on a bucket edge, where floor,
 * ceil and round give one bucket; 90 s in, ceil and round give the next.
 */
const MID_BUCKET = new Date(NOW.getTime() + 90 * 1000);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const ACTIVITY = 'admin_activity_events';
const INBOX_PATH = '/admin/customer-inbox';

const REPLY = 'made up reply';
const DERIVED = 'made up derived reply';
const FAILED_BODY = 'made up failed reply';
const OTHER_BODY = 'made up other reply';
const MID_BUCKET_BODY = 'made up mid-bucket derived reply';
const TWO_BACK_BODY = 'made up derived reply two buckets back';
/**
 * The longest reply the DTO takes (SUPPORT_STAFF_TEXT_MAX, 5000), with no
 * edge whitespace, so the service's clip keeps every character.
 */
const LONGEST_REPLY = 'made up longest reply'.padEnd(5000, '.');

const KEY_NEW = '11111111-1111-4111-8111-111111111111';
const KEY_PENDING = '22222222-2222-4222-8222-222222222222';
const KEY_SENT = '33333333-3333-4333-8333-333333333333';
const KEY_FAILED = '44444444-4444-4444-8444-444444444444';
const KEY_FAILED_NO_RETRY = '55555555-5555-4555-8555-555555555555';
const KEY_OTHER_BODY = '66666666-6666-4666-8666-666666666666';
const KEY_INBOUND = '77777777-7777-4777-8777-777777777777';
const KEY_OTHER_THREAD = '88888888-8888-4888-8888-888888888888';
const KEY_REREAD = '99999999-9999-4999-8999-999999999999';
const KEY_LEGACY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY_SCOPE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const KEY_RACE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const KEY_LINE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const KEY_MESSENGER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const KEY_CAPITALS = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const KEY_NO_STATE = '12121212-1212-4212-8212-121212121212';
const KEY_CLOSED = '13131313-1313-4313-8313-131313131313';
const KEY_RETAIN = '14141414-1414-4414-8414-141414141414';
const KEY_STATUS = '15151515-1515-4515-8515-151515151515';
const KEY_INBOUND_MOVED = '16161616-1616-4616-8616-161616161616';
const KEY_UNKNOWN = '17171717-1717-4717-8717-171717171717';
const KEY_NOT_DUP = '18181818-1818-4818-8818-181818181818';
const KEY_FAILED_DECOY = '19191919-1919-4919-8919-191919191919';
const KEY_LINE_RECLAIM = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const KEY_MSGR_RECLAIM = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const KEY_WAITING = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const KEY_HOLD_DOWN = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const KEY_REREAD_DOWN = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const KEY_MARK_DOWN = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const KEY_HOLD_MATCH = '20202020-2020-4020-8020-202020202020';
const KEY_DAY_EDGE = '21212121-2121-4121-8121-212121212121';
const KEY_DAY_INSIDE = '23232323-2323-4323-8323-232323232323';
const KEY_OLD_LINE = '24242424-2424-4424-8424-242424242424';
const KEY_OLD_IN_APP = '25252525-2525-4525-8525-252525252525';
const KEY_FLAG_FLIP = '26262626-2626-4626-8626-262626262626';
const KEY_LONGEST = '27272727-2727-4727-8727-272727272727';
const KEY_OTHER_ADMIN = '28282828-2828-4828-8828-282828282828';
const KEY_LATER_MESSAGE = '29292929-2929-4929-8929-292929292929';
const KEY_LINE_RACE = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
const KEY_AUTO_REPLIED = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b';
const KEY_PAGE_ECHO = '2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c';
const KEY_LINKED_LINE = '2d2d2d2d-2d2d-4d2d-8d2d-2d2d2d2d2d2d';
const LATER_RETAIN = new Date('2029-11-15T05:00:00.000Z');
/** One process, many races. The step fails if any race stores two rows. */
const RACE_ATTEMPTS = 60;

const ACTOR = 'recorder-admin';
const LINE_USER = 'U-made-up-line';
const MESSENGER_USER = 'PSID-made-up';

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

function derivedReplyKey(
  id: string,
  actorId: string,
  text: string,
  bucket: number,
): string {
  const digest = createHash('sha256')
    .update(`${actorId}\n${text}`)
    .digest('hex')
    .slice(0, 32);
  return `out:${id}:auto:${digest}:${bucket}`;
}

const BUCKET = Math.floor(NOW.getTime() / DEDUPE_WINDOW_MS);
const PREVIOUS_DERIVED_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  DERIVED,
  BUCKET - 1,
);
const FIRST_DERIVED = 'made up first derived reply';
const PREVIOUS_FIRST_DERIVED_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  FIRST_DERIVED,
  BUCKET - 1,
);
/** Older than the previous bucket, so the derived lookup must not reuse it. */
const TWO_BUCKETS_BACK_KEY = derivedReplyKey(
  threadId(1),
  ACTOR,
  TWO_BACK_BODY,
  BUCKET - 2,
);

/**
 * Extended JSON that keeps an ObjectId and a Date typed, a pattern as its
 * source and flags, and a Map in order. A value with toBSON is recorded as
 * what that returns, which is what the driver serializes.
 */
function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), exact(inner)]),
    );
  }
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      toBSON?: () => unknown;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    if (typeof bson.toBSON === 'function') return exact(bson.toBSON());
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

function exactCommandLog(
  connection: () => Connection,
  collections: () => readonly string[],
) {
  const seen: string[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  const stop = () => {
    if (listener) client().off('commandStarted', listener);
    listener = undefined;
  };
  return {
    start() {
      seen.length = 0;
      stop();
      const names = new Set(collections());
      listener = (event) => {
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!DROPPED_COMMAND_FIELDS.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
      };
      client().on('commandStarted', listener);
    },
    stop,
    take: () => seen.splice(0),
  };
}

function nestLogLines(): EffectSource {
  const levels = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;
  let spies: jest.SpyInstance[] = [];
  const lines: Array<[string, string]> = [];
  const stop = () => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      stop();
      lines.length = 0;
      spies = levels.map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((message: unknown) => {
            lines.push([
              level,
              String(message).replace(/recorded_[A-Za-z0-9_]+/g, '<database>'),
            ]);
          }),
      );
    },
    end() {
      stop();
      return lines.splice(0);
    },
  };
}

type Row = Record<string, unknown>;
type Scope = { kind: string; countryCodes?: string[] };
type ProviderMode = 'block' | 'ok' | 'refuse' | 'conflict' | 'down';

const actor: {
  sub: string;
  username: string;
  role: string;
  scope: Scope;
} = {
  sub: ACTOR,
  username: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const TH_ADMIN: Scope = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN: Scope = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_ADMIN: Scope = { kind: 'country', countryCodes: [] };

type ModelName = typeof SupportThread.name | typeof SupportMessage.name;

type Arrangement =
  | {
      kind: 'fail';
      model: ModelName;
      method: string;
      nth: number;
      returns: 'query' | 'promise';
      error: () => Error;
    }
  | {
      kind: 'rival';
      model: ModelName;
      method: string;
      nth: number;
      write: (side: Connection) => Promise<unknown>;
    };

type Step = {
  name: string;
  request: RecordedRequest;
  scope?: Scope;
  arrange?: Arrangement[];
  extraMessages?: Row[];
  env?: Record<string, string | undefined>;
  provider?: ProviderMode;
  /** The clock during the request. The seed is always written at NOW. */
  at?: Date;
};

const storeError = (what: string) => () =>
  new Error(`made-up failure: the ${what} is down`);

const duplicateKey = () =>
  Object.assign(new Error('made-up duplicate with no row'), { code: 11000 });

const fail = (
  model: ModelName,
  method: string,
  nth: number,
  returns: 'query' | 'promise',
  error: () => Error,
): Arrangement => ({ kind: 'fail', model, method, nth, returns, error });

const rival = (
  model: ModelName,
  method: string,
  nth: number,
  write: (side: Connection) => Promise<unknown>,
): Arrangement => ({ kind: 'rival', model, method, nth, write });

const send = (
  n: number | string,
  body: string,
  clientRequestId?: string,
): RecordedRequest => ({
  method: 'POST',
  path: `${INBOX_PATH}/${typeof n === 'number' ? threadId(n) : n}/send`,
  body:
    clientRequestId === undefined
      ? { body }
      : { body, client_request_id: clientRequestId },
});

const claimKey = (n: number, key: string) => `out:${threadId(n)}:${key}`;

let providerMode: ProviderMode = 'block';
const providerCalls: Array<{
  url: string;
  status: number | null;
  body: string;
  retryKey: boolean;
}> = [];

/** LINE's retry key: a UUID in hexadecimal notation, generated by the caller. */
const LINE_RETRY_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publicUrl(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

const realFetch = globalThis.fetch.bind(globalThis);

function installProviderStandIn(): void {
  globalThis.fetch = (async (
    input: unknown,
    init?: { headers?: Record<string, string>; body?: unknown },
  ) => {
    const url = publicUrl(typeof input === 'string' ? input : String(input));
    const line = url.startsWith('https://api.line.me/');
    const facebook = url.startsWith('https://graph.facebook.com/');
    // Anything else is a bug in the stand-in. Falling through to the real
    // fetch would hide a call the step did not name.
    if (!line && !facebook) {
      throw new Error(`unexpected fetch ${url}`);
    }
    const headers = init?.headers ?? {};
    // Whether a retry key in LINE's documented format was sent, never the
    // key itself. A push that carries the claim key instead records false.
    const retryKey = LINE_RETRY_KEY.test(headers['X-Line-Retry-Key'] ?? '');
    if (providerMode === 'block') {
      throw new Error(`unexpected provider call ${url}`);
    }
    if (providerMode === 'down') {
      providerCalls.push({
        url,
        status: null,
        body: String(init?.body ?? ''),
        retryKey,
      });
      throw new TypeError('made-up network down');
    }
    const status =
      providerMode === 'ok' ? 200 : providerMode === 'conflict' ? 409 : 500;
    providerCalls.push({
      url,
      status,
      body: String(init?.body ?? ''),
      retryKey,
    });
    return new Response('', { status });
  }) as typeof fetch;
}

/**
 * The counter is reset at the start of each step. Pinning it in a
 * replacement constructor would keep counting across steps, and a step
 * that minted an id would not replay alone.
 */
function pinObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

function pinUuids(): void {
  (
    globalThis as { __supportInboxRecordedUuid?: number }
  ).__supportInboxRecordedUuid = 0;
}

describeLocalMongo(
  'support inbox send and claim, recorded (#6468 Part 9a)',
  () => {
    const { replay, connection, server } = useRecordedApp(
      'support-inbox-p9',
      baseMongoUri!,
      {
        modules: [SupportInboxSendRecordedModule],
        guards: [AuthAdminGuard, RolesGuard],
        user: actor,
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          SUPPORT_CHAT_ENABLED: '1',
          PUSH_ENABLED: undefined,
          LINE_MESSAGING_CHANNEL_TOKEN: undefined,
          FACEBOOK_PAGE_ACCESS_TOKEN: undefined,
        },
        mongo: { monitorCommands: true },
        effects: {
          stopCommands: {
            begin: () => undefined,
            end: () => commandLog.stop(),
          },
          logs: nestLogLines(),
          activity: changedRowsIn(() => side, ACTIVITY, {
            omitInsertedId: true,
          }),
          threads: changedRowsIn(() => side, THREADS),
          messages: changedRowsIn(() => side, MESSAGES),
          provider: {
            begin() {
              providerCalls.length = 0;
            },
            end() {
              return providerCalls.splice(0);
            },
          },
          commands: {
            begin: () => commandLog.start(),
            end: () => commandLog.take(),
          },
          // After the command log stops, so these reads are not part of it.
          // A dropped predicate changes one of these rows; the file shows the
          // row, not only the command.
          kept: {
            begin: () => undefined,
            async end() {
              const threads = await side
                .collection(THREADS)
                .find({
                  _id: {
                    $in: [oid(threadId(9)), oid(threadId(2)), oid(threadId(6))],
                  },
                })
                .project({
                  channel: 1,
                  status: 1,
                  last_message_at: 1,
                  last_inbound_at: 1,
                  retain_until: 1,
                })
                .sort({ _id: 1 })
                .toArray();
              const messages = await side
                .collection(MESSAGES)
                .find({
                  _id: {
                    $in: [
                      oid(messageId(1)),
                      oid(messageId(2)),
                      oid(messageId(19)),
                      oid(messageId(26)),
                    ],
                  },
                })
                .project({
                  channel: 1,
                  thread_id: 1,
                  provider_message_id: 1,
                  delivery_state: 1,
                  body: 1,
                  createdAt: 1,
                })
                .sort({ _id: 1 })
                .toArray();
              return { threads, messages };
            },
          },
        },
      },
    );

    const conn = (): Connection => connection();
    const usersCollection = () => conn().model(User.name).collection.name;
    const conversionsCollection = () =>
      conn().model(Conversion.name).collection.name;
    const missingOrdersCollection = () =>
      conn().model(MissionOrder.name).collection.name;
    const commandLog = exactCommandLog(conn, () => [
      THREADS,
      MESSAGES,
      usersCollection(),
      conversionsCollection(),
      missingOrdersCollection(),
      ACTIVITY,
    ]);
    let side: Connection;

    const member = (n: number, over: Row = {}): Row => ({
      _id: oid(memberId(n)),
      id_firebase: `made-up-firebase-uid-${n}`,
      createdAt: ago(60 * 24 * 90),
      updatedAt: ago(60 * 24 * 90),
      __v: 0,
      ...over,
    });

    const thread = (n: number, over: Row): Row => ({
      _id: oid(threadId(n)),
      gogocash_user_id: null,
      linked_how: null,
      messaging_window_ends_at: null,
      member_last_read_at: null,
      member_last_read_id: null,
      staff_last_read_at: null,
      last_member_push_at: null,
      last_auto_ack_at: null,
      closed_at: null,
      closed_by_admin_id: null,
      resolved_via: null,
      csat: null,
      support_blocked_until: null,
      support_block: null,
      staff_marked_unread: null,
      staff_following: null,
      staff_alerts_muted: null,
      retain_until: ago(60),
      assigned_admin_id: null,
      createdAt: ago(60 * 24 * 7),
      updatedAt: ago(30),
      __v: 0,
      ...over,
    });

    const message = (
      n: number,
      threadN: number,
      channel: string,
      over: Row,
    ): Row => ({
      _id: oid(messageId(n)),
      thread_id: oid(threadId(threadN)),
      channel,
      provider_message_id: `made-up-provider-message-${n}`,
      direction: 'inbound',
      body: 'made up member message',
      sent_by_admin_id: null,
      kind: 'text',
      delivery_state: 'sent',
      createdAt: ago(25),
      updatedAt: ago(25),
      __v: 0,
      ...over,
    });

    const outbound = (
      n: number,
      threadN: number,
      channel: string,
      key: string,
      over: Row,
    ): Row =>
      message(n, threadN, channel, {
        provider_message_id: claimKey(threadN, key),
        direction: 'outbound',
        sent_by_admin_id: ACTOR,
        delivery_kind: channel === 'in_app' ? 'in_app' : 'line_push',
        ...over,
      });

    const MEMBERS: Row[] = [
      member(1, {
        market: 'TH',
        username: 'made-up-member-one',
        country: 'TH',
      }),
      member(2, {
        market: 'VN',
        username: 'made-up-member-two',
        country: 'VN',
      }),
      member(7, {
        market: 'TH',
        username: 'made-up-member-seven',
        country: 'TH',
      }),
      member(9, {
        market: 'TH',
        username: 'made-up-member-nine',
        country: 'TH',
      }),
      member(16, {
        market: 'TH',
        username: 'made-up-member-sixteen',
        country: 'TH',
      }),
      member(17, {
        market: 'TH',
        username: 'made-up-member-seventeen',
        country: 'TH',
      }),
      member(19, {
        market: 'TH',
        username: 'made-up-member-nineteen',
        country: 'TH',
        id_line: `${LINE_USER}-linked`,
      }),
    ];

    const legacyThread = thread(7, {
      channel: 'in_app',
      channel_user_id: memberId(7),
      gogocash_user_id: oid(memberId(7)),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: ago(15),
      last_message_at: ago(15),
    });
    delete legacyThread.__v;

    const THREAD_ROWS: Row[] = [
      // Inserted first. A thread update that drops `_id` writes this chat,
      // because it shares chat 1's status and last inbound and updateOne
      // keeps the first match.
      thread(9, {
        channel: 'in_app',
        channel_user_id: memberId(9),
        gogocash_user_id: oid(memberId(9)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(1, {
        channel: 'in_app',
        channel_user_id: memberId(1),
        gogocash_user_id: oid(memberId(1)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(2, {
        channel: 'line_oa',
        channel_user_id: LINE_USER,
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(3, {
        channel: 'messenger',
        channel_user_id: MESSENGER_USER,
        status: 'open',
        last_inbound_at: ago(60 * 48),
        last_message_at: ago(60 * 48),
      }),
      thread(4, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-open`,
        status: 'open',
        last_inbound_at: ago(60),
        last_message_at: ago(60),
      }),
      thread(5, {
        channel: 'in_app',
        channel_user_id: 'made-up-closed-user',
        status: 'closed',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
        closed_at: ago(10),
      }),
      thread(6, {
        channel: 'in_app',
        channel_user_id: 'made-up-later-retain',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
        retain_until: LATER_RETAIN,
      }),
      thread(8, {
        channel: 'fax',
        channel_user_id: 'made-up-fax-user',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(10, {
        channel: 'in_app',
        channel_user_id: 'made-up-waiting-user',
        status: 'waiting_customer',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      // retain_until is already past the hold, and updatedAt is already the
      // frozen clock, so the hold matches and changes nothing.
      thread(12, {
        channel: 'in_app',
        channel_user_id: 'made-up-held-already',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
        retain_until: LATER_RETAIN,
        updatedAt: NOW,
      }),
      legacyThread,
      // Messenger alone has a reply window. Chat 13's last inbound message
      // is exactly 24 hours old (closed), chat 14's one millisecond less
      // (open). Chats 15 and 16 are two days old on LINE and in-app, which
      // have no window.
      thread(13, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-day-edge`,
        status: 'open',
        last_inbound_at: DAY_AGO,
        last_message_at: DAY_AGO,
      }),
      thread(14, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-day-inside`,
        status: 'open',
        last_inbound_at: DAY_AGO_PLUS_1_MS,
        last_message_at: DAY_AGO_PLUS_1_MS,
      }),
      thread(15, {
        channel: 'line_oa',
        channel_user_id: `${LINE_USER}-two-days`,
        status: 'open',
        last_inbound_at: ago(60 * 48),
        last_message_at: ago(60 * 48),
      }),
      thread(16, {
        channel: 'in_app',
        channel_user_id: memberId(16),
        gogocash_user_id: oid(memberId(16)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 48),
        last_message_at: ago(60 * 48),
      }),
      // Every chat above has the two times equal. Here an automatic reply a
      // minute after the member's last message moved last_message_at (and
      // retain_until) but not last_inbound_at, as the in-app auto reply and
      // the LINE auto ack do, so the chat is still open with its last
      // message later than its last inbound.
      thread(17, {
        channel: 'in_app',
        channel_user_id: memberId(17),
        gogocash_user_id: oid(memberId(17)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(19),
      }),
      // The member's last message is 25 hours old. A reply sent from the
      // page's own inbox an hour ago, stored from its echo, moved
      // last_message_at but not last_inbound_at. Only the member's message
      // opens the window.
      thread(18, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-page-reply`,
        status: 'open',
        last_inbound_at: ago(60 * 25),
        last_message_at: ago(60),
      }),
      // A LINE chat linked to member 19 by the member's LINE id. Its
      // channel_user_id is the LINE user, not the member id, as on every
      // linked LINE chat; on a linked in-app chat the two are the same id.
      thread(19, {
        channel: 'line_oa',
        channel_user_id: `${LINE_USER}-linked`,
        gogocash_user_id: oid(memberId(19)),
        linked_how: 'id_line',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
    ];

    const pending = outbound(20, 1, 'in_app', KEY_PENDING, {
      body: REPLY,
      delivery_state: 'pending',
      provider_retry_key: '00000000-0000-4000-8000-000000000020',
    });
    delete pending.__v;

    const preClaim = outbound(28, 1, 'in_app', KEY_NO_STATE, { body: REPLY });
    delete preClaim.delivery_state;

    const MESSAGE_ROWS: Row[] = [
      // Previous bucket of the first derived reply, on LINE. A lookup that
      // drops `channel` reuses this key; the real lookup does not see it.
      message(31, 2, 'line_oa', {
        provider_message_id: PREVIOUS_FIRST_DERIVED_KEY,
        body: 'made up line row with the previous in-app key',
      }),
      message(1, 1, 'in_app', { body: 'made up member message on the chat' }),
      // Same claim key as a new in-app send, on LINE, so a find that drops
      // the channel sees it.
      message(2, 2, 'line_oa', {
        provider_message_id: claimKey(1, KEY_NEW),
        body: 'made up line row with the in-app key',
      }),
      pending,
      outbound(21, 1, 'in_app', KEY_SENT, {
        body: REPLY,
        delivery_state: 'sent',
        provider_retry_key: '00000000-0000-4000-8000-000000000021',
      }),
      // Inserted before the failed claim a retry reclaims. A reclaim that
      // drops `_id` updates this row, the first one still marked failed.
      outbound(19, 1, 'in_app', KEY_FAILED_DECOY, {
        body: 'made up other failed claim',
        delivery_state: 'failed',
        provider_retry_key: '00000000-0000-4000-8000-000000000019',
      }),
      outbound(22, 1, 'in_app', KEY_FAILED, {
        body: FAILED_BODY,
        delivery_state: 'failed',
        provider_retry_key: '00000000-0000-4000-8000-000000000022',
      }),
      outbound(23, 1, 'in_app', KEY_FAILED_NO_RETRY, {
        body: FAILED_BODY,
        delivery_state: 'failed',
      }),
      outbound(24, 1, 'in_app', KEY_OTHER_BODY, {
        body: OTHER_BODY,
        delivery_state: 'sent',
      }),
      message(25, 1, 'in_app', {
        provider_message_id: claimKey(1, KEY_INBOUND),
        direction: 'inbound',
        body: REPLY,
      }),
      outbound(26, 9, 'in_app', KEY_OTHER_THREAD, {
        provider_message_id: claimKey(1, KEY_OTHER_THREAD),
        body: REPLY,
        delivery_state: 'sent',
      }),
      outbound(27, 1, 'in_app', 'derived-placeholder', {
        provider_message_id: PREVIOUS_DERIVED_KEY,
        body: DERIVED,
        delivery_state: 'sent',
        provider_retry_key: '00000000-0000-4000-8000-000000000027',
      }),
      preClaim,
      // Failed claims with no stored retry key. A reclaim that hands back
      // the row it read before the write sends LINE without a retry key.
      outbound(29, 2, 'line_oa', KEY_LINE_RECLAIM, {
        body: REPLY,
        delivery_state: 'failed',
      }),
      outbound(30, 4, 'messenger', KEY_MSGR_RECLAIM, {
        body: REPLY,
        delivery_state: 'failed',
        delivery_kind: 'messenger_send',
      }),
      // The re-read after a duplicate key, on LINE. A re-read that drops
      // `channel` finds this row, and the answer is a 409, not the winner.
      message(32, 2, 'line_oa', {
        provider_message_id: claimKey(1, KEY_REREAD),
        body: 'made up line row with the re-read key',
      }),
      // The same derived reply two buckets back. The derived lookup reads
      // only the previous bucket, so a send of this text is a new reply.
      outbound(33, 1, 'in_app', 'derived-two-back-placeholder', {
        provider_message_id: TWO_BUCKETS_BACK_KEY,
        body: TWO_BACK_BODY,
        delivery_state: 'sent',
        provider_retry_key: '00000000-0000-4000-8000-000000000033',
      }),
      // A failed claim another admin made. The reclaim records the admin
      // who retries it.
      outbound(34, 1, 'in_app', KEY_OTHER_ADMIN, {
        body: REPLY,
        delivery_state: 'failed',
        sent_by_admin_id: 'made-up-earlier-admin',
        provider_retry_key: '00000000-0000-4000-8000-000000000034',
      }),
    ];

    function assertSeededId(
      row: Row,
      field: string,
      kind: 'objectId' | 'string',
    ): void {
      const value = row[field];
      if (value === null || value === undefined) return;
      const objectId = value instanceof Types.ObjectId;
      if (kind === 'objectId' && !objectId) {
        throw new Error(
          `${field} is an ObjectId in the schema and was seeded as ${typeof value}`,
        );
      }
      if (kind === 'string' && typeof value !== 'string') {
        throw new Error(
          `${field} is a string in the schema and was seeded as ${objectId ? 'ObjectId' : typeof value}`,
        );
      }
    }

    function assertSeedShapes(
      rows: Row[],
      kind: 'member' | 'thread' | 'message',
    ): void {
      for (const row of rows) {
        assertSeededId(row, '_id', 'objectId');
        if (kind === 'member') {
          assertSeededId(row, 'id_firebase', 'string');
          assertSeededId(row, 'username', 'string');
        }
        if (kind === 'thread') {
          assertSeededId(row, 'channel', 'string');
          assertSeededId(row, 'channel_user_id', 'string');
          assertSeededId(row, 'gogocash_user_id', 'objectId');
          assertSeededId(row, 'linked_how', 'string');
          assertSeededId(row, 'status', 'string');
          assertSeededId(row, 'assigned_admin_id', 'string');
          assertSeededId(row, 'closed_by_admin_id', 'string');
        }
        if (kind === 'message') {
          assertSeededId(row, 'thread_id', 'objectId');
          assertSeededId(row, 'channel', 'string');
          assertSeededId(row, 'provider_message_id', 'string');
          assertSeededId(row, 'direction', 'string');
          assertSeededId(row, 'sent_by_admin_id', 'string');
          assertSeededId(row, 'kind', 'string');
          assertSeededId(row, 'delivery_state', 'string');
          assertSeededId(row, 'delivery_kind', 'string');
        }
      }
    }

    async function storeTheWorld(extraMessages: Row[] = []): Promise<void> {
      const messages = [...MESSAGE_ROWS, ...extraMessages];
      assertSeedShapes(MEMBERS, 'member');
      assertSeedShapes(THREAD_ROWS, 'thread');
      assertSeedShapes(messages, 'message');
      const stores: Array<[string, Row[]]> = [
        [THREADS, THREAD_ROWS],
        [MESSAGES, messages],
        [usersCollection(), MEMBERS],
        [conversionsCollection(), []],
        [missingOrdersCollection(), []],
        [ACTIVITY, []],
      ];
      for (const [name, rows] of stores) {
        await side.collection(name).deleteMany({});
        if (rows.length > 0) {
          await side
            .collection(name)
            .insertMany(rows.map((row) => ({ ...row })));
        }
      }
    }

    beforeAll(async () => {
      installProviderStandIn();
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, conn().db!.databaseName),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      await conn().model(SupportThread.name).createIndexes();
      await conn().model(SupportMessage.name).createIndexes();
    });

    afterAll(async () => {
      globalThis.fetch = realFetch;
      await side?.close();
    });

    const spies: jest.SpyInstance[] = [];

    function arrange(step: Step): void {
      for (const plan of step.arrange ?? []) {
        const model = conn().model(plan.model) as unknown as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        const original = model[plan.method];
        let calls = 0;
        spies.push(
          jest.spyOn(model, plan.method).mockImplementation(function (
            this: unknown,
            ...args: unknown[]
          ) {
            calls += 1;
            if (calls !== plan.nth) return original.apply(this, args);
            if (plan.kind === 'rival') {
              return plan.write(side).then(() => original.apply(this, args));
            }
            const error = plan.error();
            if (plan.returns === 'promise') return Promise.reject(error);
            const query = original.apply(this, args) as {
              exec: () => Promise<unknown>;
            };
            query.exec = () => Promise.reject(error);
            return query;
          }),
        );
      }
    }

    function applyEnv(env: Step['env']): NodeJS.ProcessEnv | null {
      if (env === undefined) return null;
      const before = { ...process.env };
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      return before;
    }

    function restoreEnv(before: NodeJS.ProcessEnv | null): void {
      if (before === null) return;
      const env = process.env as Record<string, string | undefined>;
      for (const key of Object.keys(env)) {
        if (!(key in before)) delete env[key];
      }
      Object.assign(env, before);
    }

    function pinClock(): void {
      jest.setSystemTime(NOW);
    }

    const STEPS: Step[] = [
      {
        name: '01-in-app-reply-with-a-client-key-is-sent',
        request: send(1, REPLY, KEY_NEW),
      },
      {
        name: '02-pending-claim-with-no-version-is-a-duplicate',
        request: send(1, REPLY, KEY_PENDING),
      },
      {
        name: '03-sent-claim-is-a-duplicate-and-calls-no-provider',
        request: send(1, REPLY, KEY_SENT),
      },
      {
        name: '04-derived-key-is-new-when-the-previous-bucket-is-absent',
        request: send(1, FIRST_DERIVED),
      },
      {
        name: '05-derived-key-reuses-the-previous-bucket',
        request: send(1, DERIVED),
      },
      {
        name: '06-empty-body-is-refused-before-any-read',
        request: send(1, ''),
      },
      {
        name: '07-whitespace-body-is-refused-after-the-scope-read',
        request: send(1, ' '),
      },
      {
        name: '08-missing-chat-is-404',
        request: send(threadId(0xabc), REPLY, KEY_NEW),
      },
      {
        name: '09-id-that-is-not-an-id-is-404',
        request: send('not-an-id', REPLY, KEY_NEW),
      },
      {
        name: '10-id-in-capitals-still-sends',
        request: send(threadId(1).toUpperCase(), REPLY, KEY_CAPITALS),
      },
      {
        name: '11-in-app-disabled-is-409-before-a-claim',
        request: send(1, REPLY, KEY_NEW),
        env: { SUPPORT_CHAT_ENABLED: undefined },
      },
      {
        name: '12-messenger-window-closed-is-403-before-a-claim',
        request: send(3, REPLY, KEY_MESSENGER),
      },
      {
        name: '13-messenger-window-open-but-not-configured-marks-the-claim-failed',
        request: send(4, REPLY, KEY_MESSENGER),
      },
      {
        name: '14-messenger-provider-refuses-and-the-claim-is-marked-failed',
        request: send(4, REPLY, KEY_MESSENGER),
        env: { FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token' },
        provider: 'refuse',
      },
      {
        name: '15-messenger-provider-accepts-and-the-claim-is-marked-sent',
        request: send(4, REPLY, KEY_MESSENGER),
        env: { FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token' },
        provider: 'ok',
      },
      {
        name: '16-line-not-configured-marks-the-claim-failed',
        request: send(2, REPLY, KEY_LINE),
      },
      {
        name: '17-line-provider-refuses-and-the-claim-is-marked-failed',
        request: send(2, REPLY, KEY_LINE),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'refuse',
      },
      {
        name: '18-line-provider-accepts-and-the-claim-is-marked-sent',
        request: send(2, REPLY, KEY_LINE),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'ok',
      },
      {
        name: '19-line-provider-409-with-a-retry-key-counts-as-sent',
        request: send(2, REPLY, KEY_LINE),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'conflict',
      },
      {
        name: '20-line-provider-network-down-marks-the-claim-failed',
        request: send(2, REPLY, KEY_LINE),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'down',
      },
      {
        name: '21-failed-claim-is-reclaimed-and-sent',
        request: send(1, FAILED_BODY, KEY_FAILED),
      },
      {
        name: '22-failed-claim-without-a-retry-key-mints-one',
        request: send(1, FAILED_BODY, KEY_FAILED_NO_RETRY),
      },
      {
        name: '23-same-key-different-text-is-409',
        request: send(1, REPLY, KEY_OTHER_BODY),
      },
      {
        name: '24-same-key-on-an-inbound-row-is-409',
        request: send(1, REPLY, KEY_INBOUND),
      },
      {
        name: '25-same-key-on-another-chat-is-409',
        request: send(1, REPLY, KEY_OTHER_THREAD),
      },
      {
        name: '26-bad-client-key-is-400-before-any-read',
        request: send(1, REPLY, 'not-a-uuid'),
      },
      {
        name: '27-chat-erased-before-the-hold-is-404',
        request: send(1, REPLY, KEY_NEW),
        arrange: [
          rival(SupportThread.name, 'updateOne', 1, (writer) =>
            writer.collection(THREADS).deleteOne({ _id: oid(threadId(1)) }),
          ),
        ],
      },
      {
        name: '28-duplicate-insert-then-the-re-read-finds-the-winner',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          rival(SupportMessage.name, 'create', 1, (writer) =>
            writer.collection(MESSAGES).insertOne({
              _id: oid(messageId(80)),
              thread_id: oid(threadId(1)),
              channel: 'in_app',
              provider_message_id: claimKey(1, KEY_REREAD),
              direction: 'outbound',
              body: REPLY,
              sent_by_admin_id: ACTOR,
              kind: 'text',
              delivery_kind: 'in_app',
              delivery_state: 'pending',
              provider_retry_key: '00000000-0000-4000-8000-000000000080',
              createdAt: NOW,
              updatedAt: NOW,
              __v: 0,
            }),
          ),
        ],
      },
      {
        name: '29-duplicate-insert-then-the-re-read-finds-nothing-is-503',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(SupportMessage.name, 'create', 1, 'promise', duplicateKey),
        ],
      },
      {
        name: '30-claim-insert-store-down-is-500',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(
            SupportMessage.name,
            'create',
            1,
            'promise',
            storeError('claim insert'),
          ),
        ],
      },
      {
        name: '31-claim-read-store-down-is-500',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(
            SupportMessage.name,
            'findOne',
            1,
            'query',
            storeError('claim read'),
          ),
        ],
      },
      {
        name: '32-mark-sent-store-down-still-answers-sent',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(
            SupportMessage.name,
            'updateOne',
            1,
            'query',
            storeError('mark sent'),
          ),
        ],
      },
      {
        name: '33-thread-last-message-write-down-still-answers-sent',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(
            SupportThread.name,
            'updateOne',
            2,
            'query',
            storeError('last message'),
          ),
        ],
      },
      {
        name: '34-thread-status-write-down-still-answers-sent',
        request: send(1, REPLY, KEY_REREAD),
        arrange: [
          fail(
            SupportThread.name,
            'updateOne',
            3,
            'query',
            storeError('thread status'),
          ),
        ],
      },
      {
        name: '35-failed-claim-lost-before-the-reclaim-answers-the-row-it-read',
        request: send(1, FAILED_BODY, KEY_FAILED),
        arrange: [
          rival(SupportMessage.name, 'findOneAndUpdate', 1, (writer) =>
            writer
              .collection(MESSAGES)
              .updateOne(
                { _id: oid(messageId(22)) },
                { $set: { delivery_state: 'sent' } },
              ),
          ),
        ],
      },
      {
        name: '36-legacy-chat-with-no-version-still-sends',
        request: send(7, REPLY, KEY_LEGACY),
      },
      {
        name: '37-thai-admin-sends-on-a-thai-member-chat',
        request: send(1, REPLY, KEY_SCOPE),
        scope: TH_ADMIN,
      },
      {
        name: '38-vietnam-admin-sends-on-a-thai-member-chat-is-404',
        request: send(1, REPLY, KEY_SCOPE),
        scope: VN_ADMIN,
      },
      {
        name: '39-empty-country-assignment-sends-on-a-linked-chat-is-404',
        request: send(1, REPLY, KEY_SCOPE),
        scope: NO_COUNTRY_ADMIN,
      },
      {
        name: '40-thai-admin-sends-on-an-unlinked-line-chat-is-404',
        request: send(2, REPLY, KEY_LINE),
        scope: TH_ADMIN,
      },
      {
        name: '42-pre-claim-row-with-no-delivery-state-answers-sent',
        request: send(1, REPLY, KEY_NO_STATE),
      },
      {
        name: '43-unknown-channel-is-refused-before-a-claim',
        request: send(8, REPLY, KEY_UNKNOWN),
      },
      {
        name: '44-closed-chat-is-sent-and-marked-waiting',
        request: send(5, REPLY, KEY_CLOSED),
      },
      {
        name: '45-retain-until-already-later-stays-later',
        request: send(6, REPLY, KEY_RETAIN),
      },
      {
        name: '46-status-changed-before-the-note-stays',
        request: send(1, REPLY, KEY_STATUS),
        arrange: [
          rival(SupportThread.name, 'updateOne', 3, (writer) =>
            writer
              .collection(THREADS)
              .updateOne(
                { _id: oid(threadId(1)) },
                { $set: { status: 'closed' } },
              ),
          ),
        ],
      },
      {
        name: '47-last-inbound-changed-before-the-note-keeps-the-status',
        request: send(1, REPLY, KEY_INBOUND_MOVED),
        arrange: [
          rival(SupportThread.name, 'updateOne', 3, (writer) =>
            writer
              .collection(THREADS)
              .updateOne(
                { _id: oid(threadId(1)) },
                { $set: { last_inbound_at: ago(1) } },
              ),
          ),
        ],
      },
      {
        name: '48-a-non-duplicate-claim-error-is-500',
        request: send(1, REPLY, KEY_NOT_DUP),
        arrange: [
          fail(SupportMessage.name, 'create', 1, 'promise', () =>
            Object.assign(new Error('made-up write error'), { code: 11001 }),
          ),
        ],
      },
      {
        name: '49-failed-line-claim-is-pushed-with-the-minted-retry-key',
        request: send(2, REPLY, KEY_LINE_RECLAIM),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'ok',
      },
      {
        name: '50-failed-messenger-claim-is-sent-with-the-claim-key',
        request: send(4, REPLY, KEY_MSGR_RECLAIM),
        env: { FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token' },
        provider: 'ok',
      },
      {
        name: '51-waiting-customer-chat-stays-waiting-after-a-send',
        request: send(10, REPLY, KEY_WAITING),
      },
      {
        name: '52-derived-lookup-store-down-is-500',
        request: send(1, 'made up lookup the store drops'),
        arrange: [
          fail(
            SupportMessage.name,
            'findOne',
            1,
            'query',
            storeError('derived lookup'),
          ),
        ],
      },
      {
        name: '53-hold-store-down-is-500',
        request: send(1, REPLY, KEY_HOLD_DOWN),
        arrange: [
          fail(SupportThread.name, 'updateOne', 1, 'query', storeError('hold')),
        ],
      },
      {
        name: '54-re-read-store-down-is-500',
        request: send(1, REPLY, KEY_REREAD_DOWN),
        arrange: [
          fail(SupportMessage.name, 'create', 1, 'promise', duplicateKey),
          fail(
            SupportMessage.name,
            'findOne',
            2,
            'query',
            storeError('claim re-read'),
          ),
        ],
      },
      {
        name: '55-reclaim-store-down-is-500',
        request: send(1, FAILED_BODY, KEY_FAILED),
        arrange: [
          fail(
            SupportMessage.name,
            'findOneAndUpdate',
            1,
            'query',
            storeError('reclaim'),
          ),
        ],
      },
      {
        name: '56-failed-mark-store-down-still-returns-the-provider-error',
        request: send(2, REPLY, KEY_MARK_DOWN),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'refuse',
        arrange: [
          fail(
            SupportMessage.name,
            'updateOne',
            1,
            'query',
            storeError('mark failed'),
          ),
        ],
      },
      {
        name: '57-hold-matches-when-retain-until-is-already-later',
        request: send(12, REPLY, KEY_HOLD_MATCH),
      },
      {
        name: '58-messenger-chat-exactly-24-hours-old-is-403-before-a-claim',
        request: send(13, REPLY, KEY_DAY_EDGE),
      },
      {
        name: '59-messenger-chat-1-ms-under-24-hours-old-is-sent',
        request: send(14, REPLY, KEY_DAY_INSIDE),
        env: { FACEBOOK_PAGE_ACCESS_TOKEN: 'made-up-page-token' },
        provider: 'ok',
      },
      {
        name: '60-line-chat-48-hours-old-is-sent',
        request: send(15, REPLY, KEY_OLD_LINE),
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'ok',
      },
      {
        name: '61-in-app-chat-48-hours-old-is-sent',
        request: send(16, REPLY, KEY_OLD_IN_APP),
      },
      {
        name: '62-in-app-turned-off-after-the-claim-is-409-and-marks-it-failed',
        request: send(1, REPLY, KEY_FLAG_FLIP),
        // Pinned on here so the step saves the environment and puts the flag
        // back afterwards: the rival below turns it off.
        env: { SUPPORT_CHAT_ENABLED: '1' },
        arrange: [
          // The gate before the claim read the flag on. It goes off just
          // before the claim insert, so only the re-check in
          // deliverStaffReply can refuse the delivery.
          rival(SupportMessage.name, 'create', 1, async () => {
            delete process.env.SUPPORT_CHAT_ENABLED;
          }),
        ],
      },
      {
        name: '63-in-app-flag-set-to-true-is-off-and-409-before-a-claim',
        request: send(1, REPLY, KEY_NEW),
        env: { SUPPORT_CHAT_ENABLED: 'true' },
      },
      {
        name: '64-reply-of-5000-characters-is-stored-whole',
        request: send(1, LONGEST_REPLY, KEY_LONGEST),
      },
      {
        name: '65-derived-key-90-seconds-into-a-bucket-uses-that-bucket',
        request: send(1, MID_BUCKET_BODY),
        at: MID_BUCKET,
      },
      {
        name: '66-derived-claim-two-buckets-back-is-not-reused',
        request: send(1, TWO_BACK_BODY),
      },
      {
        name: '67-failed-claim-of-another-admin-is-resent-as-the-retrying-admin',
        request: send(1, REPLY, KEY_OTHER_ADMIN),
      },
      {
        name: '68-later-last-message-time-written-before-the-send-stays',
        request: send(1, REPLY, KEY_LATER_MESSAGE),
        arrange: [
          // A member message stored by an instance whose clock runs a
          // minute ahead lands before the last-message write.
          rival(SupportThread.name, 'updateOne', 2, (writer) =>
            writer
              .collection(THREADS)
              .updateOne(
                { _id: oid(threadId(1)) },
                { $set: { last_message_at: ago(-1) } },
              ),
          ),
        ],
      },
      {
        // The status update guards on the last inbound time the send read
        // (20 minutes ago), not on the later last message time (19).
        name: '70-chat-whose-auto-reply-is-later-than-the-inbound-is-marked-waiting',
        request: send(17, REPLY, KEY_AUTO_REPLIED),
      },
      {
        name: '71-messenger-inbound-25-hours-old-and-a-message-1-hour-old-is-403-before-a-claim',
        request: send(18, REPLY, KEY_PAGE_ECHO),
      },
      {
        // The scope check reads the market of the linked member, not of the
        // chat's channel user.
        name: '72-thai-admin-sends-on-a-linked-line-chat-of-a-thai-member',
        request: send(19, REPLY, KEY_LINKED_LINE),
        scope: TH_ADMIN,
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        provider: 'ok',
      },
    ];

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        pinClock();
        await storeTheWorld(step.extraMessages ?? []);
        pinObjectIds();
        pinUuids();
        actor.sub = ACTOR;
        actor.scope = step.scope ?? { kind: 'hq' };
        providerMode = step.provider ?? 'block';
        const saved = applyEnv(step.env);
        arrange(step);
        try {
          if (step.at) jest.setSystemTime(step.at);
          await replay(name, step.request);
        } finally {
          for (const spy of spies) spy.mockRestore();
          spies.length = 0;
          restoreEnv(saved);
          pinClock();
          providerMode = 'block';
          actor.sub = ACTOR;
          actor.scope = { kind: 'hq' };
        }
      },
    );

    /**
     * Two sends of one claim key at once, RACE_ATTEMPTS times in one
     * process. Asserts only what every order keeps: both 201, one sent and
     * one duplicate, both naming the claim key, one stored message, and the
     * provider calls the one winner makes.
     */
    async function raceTwoClaims(input: {
      threadN: number;
      key: string;
      provider: ProviderMode;
      env?: Step['env'];
      calls: Array<{ url: string; status: number; retryKey: boolean }>;
    }): Promise<void> {
      const path = `${INBOX_PATH}/${threadId(input.threadN)}/send`;
      const body = { body: REPLY, client_request_id: input.key };
      const saved = applyEnv(input.env);
      try {
        for (let attempt = 0; attempt < RACE_ATTEMPTS; attempt += 1) {
          pinClock();
          await storeTheWorld();
          pinObjectIds();
          pinUuids();
          actor.sub = ACTOR;
          actor.scope = { kind: 'hq' };
          providerMode = input.provider;
          providerCalls.length = 0;
          const both = await Promise.all([
            request(server()).post(path).send(body),
            request(server()).post(path).send(body),
          ]);
          pinClock();
          const flags = both.map(
            (res) => (res.body as { duplicate?: boolean }).duplicate,
          );
          expect(both.map((res) => res.status)).toEqual([201, 201]);
          expect(flags.slice().sort()).toEqual([false, true]);
          const ids = both.map(
            (res) =>
              (res.body as { providerMessageId?: string }).providerMessageId,
          );
          const key = claimKey(input.threadN, input.key);
          expect(ids).toEqual([key, key]);
          const messages = await side
            .collection(MESSAGES)
            .find({ provider_message_id: key })
            .toArray();
          expect(messages).toHaveLength(1);
          expect(
            providerCalls.map(({ url, status, retryKey }) => ({
              url,
              status,
              retryKey,
            })),
          ).toEqual(input.calls);
        }
      } finally {
        restoreEnv(saved);
        providerMode = 'block';
      }
    }

    it('41-two-claims-at-once-store-one-message', async () => {
      await raceTwoClaims({
        threadN: 1,
        key: KEY_RACE,
        provider: 'block',
        calls: [],
      });
    }, 120_000);

    // In-app sends call no provider, so step 41 cannot see a second paid
    // push. On LINE every winner pushes once, so two pushes would show.
    it('69-two-line-claims-at-once-make-one-provider-call', async () => {
      await raceTwoClaims({
        threadN: 2,
        key: KEY_LINE_RACE,
        provider: 'ok',
        env: { LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token' },
        calls: [
          {
            url: 'https://api.line.me/v2/bot/message/push',
            status: 200,
            retryKey: true,
          },
        ],
      });
    }, 120_000);
  },
);
