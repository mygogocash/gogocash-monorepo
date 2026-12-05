import {
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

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

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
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
import { SupportInboxNotesPort } from './support-inbox-notes.port';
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
      const holder = globalThis as { __supportInboxP10aUuid?: number };
      const n = (holder.__supportInboxP10aUuid ?? 0) + 1;
      holder.__supportInboxP10aUuid = n;
      const tail = n.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    },
  };
});

/**
 * #6468 Part 10a, PR A. The support inbox's own member reads, recorded on
 * today's code before they move behind the data-access layer.
 *
 * Part 10a moves the module's `User` reads: the late Messenger reply's
 * merge-link read and member read (`planLateMessengerReply`), the notes'
 * merge-link read, member read and closed-account read
 * (`requireMemberInScope`), the chat snapshot's country read
 * (`snapshotForThread`), the LINE auto-link read (`tryAutoLink`), the member
 * chat's locale read (`resolveLocale`) and the wake push's market read.
 * Main's recorded sets already hold the last four, and the notes reads for
 * an HQ admin. This file adds what none of them steps: every gate of the
 * late Messenger reply (added after those sets were made, #7149), the notes
 * member read under a country admin's markets and across a merge, the
 * snapshot's country shapes, and a store failure at each of those reads.
 *
 * Entry points: POST /admin/customer-inbox/:threadId/send,
 * GET /admin/customer-inbox/members/:userId/notes and
 * GET /admin/customer-inbox/:threadId. Each step records the status,
 * headers and body, every Nest log line, the admin activity rows, the rows
 * changed in support_threads and support_messages, every driver command
 * against the chats, their messages, the notes, the members, the
 * conversions, the missing orders and the activity log (without lsid,
 * txnNumber, $clusterTime or $db), and every provider call. The provider is
 * a stand-in: this file never reaches LINE or Facebook. Recorded once, then
 * left unchanged.
 *
 * Push stays off, which is how the process ships. PUSH_ENABLED is pinned
 * unset, with the LINE and Facebook tokens. A step that needs a token sets
 * it. The wake push is the real service; its preference and dispatcher
 * stand-ins throw if a step reaches them.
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

/**
 * Both index builds run once per process and log once. They run here, at
 * start, so no step's recording depends on which step ran first. The notes
 * build runs on the first notes list; an empty list reads nothing.
 */
@Injectable()
class WarmSupportIndexes implements OnApplicationBootstrap {
  constructor(
    private readonly inbox: SupportInboxService,
    private readonly notesPort: SupportInboxNotesPort,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.inbox.ensureSupportIndexes();
    await this.notesPort.listMemberNotes([]);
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
  controllers: [AdminSupportInboxController, AdminSupportInboxNotesController],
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
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    WarmSupportIndexes,
    { provide: NotificationPreferenceService, useValue: preferenceStub },
    { provide: PushDispatcherService, useValue: dispatcherStub },
  ],
})
class SupportInboxMemberReadsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * `test:mongo` passes no jest option, so `-t` cannot pick a step. With
 * `SUPPORT_P10A_STEPS` set to step names (comma-separated), only those run
 * (declared with `it.only`) and the rest are skipped; this is how each step
 * is run alone, one process each. A focused run outside CI is a narrowed run
 * to `checkEveryStepReplayed`, which then warns about the recordings it did
 * not replay instead of failing. Unset, every step runs and every recording
 * must be replayed.
 */
const ONLY_STEPS = (process.env.SUPPORT_P10A_STEPS ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter((name) => name.length > 0);

function runsInThisProcess(name: string): boolean {
  return ONLY_STEPS.length === 0 || ONLY_STEPS.includes(name);
}

/** 12:00 on 15/11/2026 in Bangkok: the instant useRecordedApp freezes. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);
/** Past Messenger's 24-hour window, so every Messenger send here is late. */
const TWO_DAYS_AGO = ago(60 * 48);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64e0', n);
const threadId = (n: number) => hexId('64e1', n);
const noteId = (n: number) => hexId('64e3', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const NOTES = 'support_member_notes';
const ACTIVITY = 'admin_activity_events';
const INBOX_PATH = '/admin/customer-inbox';

const REPLY = 'made up late reply';
const ACTOR = 'recorder-admin';
const MESSENGER_USER = 'PSID-made-up';
const LINE_USER = 'U-made-up-line';

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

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
type ProviderMode = 'block' | 'ok';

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

/**
 * A fault on the members model. `nth` counts calls of `method` on that
 * model in the step, whoever makes them: Mongoose's `findById` calls
 * `findOne`, so a merge-link read counts as a `findOne` too. Each step's
 * recording shows which read the fault took: that read sends no command.
 */
type Arrangement = {
  method: 'findById' | 'findOne' | 'find';
  nth: number;
};

type Step = {
  name: string;
  request: RecordedRequest;
  scope?: Scope;
  arrange?: Arrangement[];
  env?: Record<string, string | undefined>;
  provider?: ProviderMode;
};

const memberDown = (
  method: Arrangement['method'],
  nth: number,
): Arrangement => ({ method, nth });

const send = (n: number, key: string): RecordedRequest => ({
  method: 'POST',
  path: `${INBOX_PATH}/${threadId(n)}/send`,
  body: { body: REPLY, client_request_id: key },
});

const notes = (member: string): RecordedRequest => ({
  method: 'GET',
  path: `${INBOX_PATH}/members/${member}/notes`,
});

const view = (n: number): RecordedRequest => ({
  method: 'GET',
  path: `${INBOX_PATH}/${threadId(n)}`,
});

/** A distinct client key per step, so no step reuses another's claim. */
const key = (n: number) =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-${n
    .toString(16)
    .padStart(12, '0')}`;

let providerMode: ProviderMode = 'block';
const providerCalls: Array<{
  url: string;
  status: number;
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
    if (providerMode === 'block') {
      throw new Error(`unexpected provider call ${url}`);
    }
    const headers = init?.headers ?? {};
    // Whether a retry key in LINE's documented format was sent, never the
    // key itself.
    const retryKey = LINE_RETRY_KEY.test(headers['X-Line-Retry-Key'] ?? '');
    providerCalls.push({
      url,
      status: 200,
      body: String(init?.body ?? ''),
      retryKey,
    });
    return new Response('', { status: 200 });
  }) as typeof fetch;
}

/**
 * The counter is reset at the start of each step, so a step that mints an
 * id replays alone.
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
  (globalThis as { __supportInboxP10aUuid?: number }).__supportInboxP10aUuid =
    0;
}

describeLocalMongo(
  'support inbox member reads, recorded (#6468 Part 10a, PR A)',
  () => {
    const { replay, connection } = useRecordedApp(
      'support-inbox-p10a',
      baseMongoUri!,
      {
        modules: [SupportInboxMemberReadsRecordedModule],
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
      NOTES,
      usersCollection(),
      conversionsCollection(),
      missingOrdersCollection(),
      ACTIVITY,
    ]);
    let side: Connection;

    const member = (n: number, over: Row = {}): Row => ({
      _id: oid(memberId(n)),
      id_firebase: `made-up-firebase-uid-${n}`,
      username: `made-up-member-${n}`,
      createdAt: ago(60 * 24 * 90),
      updatedAt: ago(60 * 24 * 90),
      __v: 0,
      ...over,
    });

    const MEMBERS: Row[] = [
      // Stored first: a member read that drops `_id` finds this Thai member,
      // who is live and in every Thai admin's markets.
      member(20, { market: 'TH', country: 'TH' }),
      member(1, { market: 'TH', country: 'TH' }),
      member(2, { market: 'VN', country: 'VN' }),
      // Stored before the #1890 market field: no `market` key at all.
      member(3, { country: 'TH' }),
      member(4, {
        market: 'TH',
        country: 'TH',
        anonymized_at: ago(60 * 24),
      }),
      // A closed Vietnamese account merged into a kept Thai account.
      member(5, {
        market: 'VN',
        country: 'VN',
        merged_into_user_id: oid(memberId(6)),
      }),
      member(6, {
        market: 'TH',
        country: 'TH',
        merged_account_ids: [
          oid(memberId(5)),
          oid(memberId(21)),
          oid(memberId(22)),
        ],
      }),
      // Listed by member 6 but merged into member 1: not one of 6's.
      member(21, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: oid(memberId(1)),
      }),
      // Merged into member 6, then erased: its notes are not shown.
      member(22, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: oid(memberId(6)),
        anonymized_at: ago(60 * 24),
      }),
      member(7, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: 'made-up-pointer',
      }),
      member(8, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: oid(memberId(9)),
      }),
      member(9, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: oid(memberId(8)),
      }),
      // Points at member 99, who has no row.
      member(10, {
        market: 'TH',
        country: 'TH',
        merged_into_user_id: oid(memberId(99)),
      }),
      member(11, { market: 'TH', country: 'TH' }),
      member(12, { market: 'TH', country: 'TH' }),
      member(15, { market: 'TH', country: '  th ' }),
      member(16, { market: 'TH', country: 42 }),
    ];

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

    /** A Messenger chat whose window closed two days ago, linked by admin. */
    const lateMessenger = (n: number, link: unknown): Row =>
      thread(n, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-${n}`,
        gogocash_user_id: link,
        linked_how: link === null ? null : 'admin',
        status: 'open',
        last_inbound_at: TWO_DAYS_AGO,
        last_message_at: TWO_DAYS_AGO,
      });

    const lineChat = (
      n: number,
      owner: number,
      lastInboundMinutesAgo: number,
    ): Row =>
      thread(n, {
        channel: 'line_oa',
        channel_user_id: `${LINE_USER}-${n}`,
        gogocash_user_id: oid(memberId(owner)),
        linked_how: 'id_line',
        status: 'open',
        last_inbound_at: ago(lastInboundMinutesAgo),
        last_message_at: ago(lastInboundMinutesAgo),
      });

    const THREAD_ROWS: Row[] = [
      lateMessenger(1, oid(memberId(1))),
      lateMessenger(2, oid(memberId(11))),
      lateMessenger(3, oid(memberId(12))),
      // A link stored as text that is not an id.
      lateMessenger(4, 'made-up-text-link'),
      // A member id stored as text, in capitals.
      lateMessenger(5, memberId(1).toUpperCase()),
      lateMessenger(6, oid(memberId(5))),
      lateMessenger(7, oid(memberId(7))),
      lateMessenger(8, oid(memberId(8))),
      lateMessenger(9, oid(memberId(10))),
      // Linked to an id with no member row.
      lateMessenger(10, oid(memberId(98))),
      lateMessenger(11, oid(memberId(4))),
      lateMessenger(12, oid(memberId(3))),
      lateMessenger(13, oid(memberId(2))),
      // The newest LINE chat of all belongs to member 20: a newest-chat read
      // that drops the member clause picks it.
      lineChat(22, 20, 5),
      // A Messenger chat of member 11, newer than either LINE chat: a read
      // that drops the channel clause picks it.
      thread(23, {
        channel: 'messenger',
        channel_user_id: `${MESSENGER_USER}-23`,
        gogocash_user_id: oid(memberId(11)),
        linked_how: 'admin',
        status: 'open',
        last_inbound_at: ago(10),
        last_message_at: ago(10),
      }),
      // Member 11's LINE chats: the older one first.
      lineChat(20, 11, 180),
      lineChat(21, 11, 60),
      // Member 6's own in-app chat, which a reroute to member 6 reuses.
      thread(30, {
        channel: 'in_app',
        channel_user_id: memberId(6),
        gogocash_user_id: oid(memberId(6)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
      // The snapshot's country shapes.
      thread(40, {
        channel: 'in_app',
        channel_user_id: memberId(15),
        gogocash_user_id: oid(memberId(15)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(41, {
        channel: 'in_app',
        channel_user_id: memberId(16),
        gogocash_user_id: oid(memberId(16)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      thread(42, {
        channel: 'in_app',
        channel_user_id: memberId(1),
        gogocash_user_id: oid(memberId(1)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(20),
        last_message_at: ago(20),
      }),
      // The in-app chats of members 3 and 11, which a reroute reuses. An
      // in-app chat the reroute had to make would take an id the server
      // makes, which changes every run.
      thread(43, {
        channel: 'in_app',
        channel_user_id: memberId(3),
        gogocash_user_id: oid(memberId(3)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
      thread(44, {
        channel: 'in_app',
        channel_user_id: memberId(11),
        gogocash_user_id: oid(memberId(11)),
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: ago(60 * 24 * 3),
        last_message_at: ago(60 * 24 * 3),
      }),
    ];

    const note = (n: number, owner: number, minutesAgo: number): Row => ({
      _id: oid(noteId(n)),
      user_id: oid(memberId(owner)),
      text: `made up note ${n}`,
      author_id: 'made-up-earlier-admin',
      author_label: 'earlier@gogocash.co',
      createdAt: ago(minutesAgo),
      updatedAt: ago(minutesAgo),
      __v: 0,
    });

    const NOTE_ROWS: Row[] = [
      note(20, 20, 5),
      note(1, 1, 30),
      note(2, 2, 30),
      note(3, 3, 30),
      note(5, 5, 50),
      note(6, 6, 40),
      note(21, 21, 45),
      note(22, 22, 35),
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

    async function storeTheWorld(): Promise<void> {
      for (const row of MEMBERS) {
        assertSeededId(row, '_id', 'objectId');
        assertSeededId(row, 'id_firebase', 'string');
      }
      for (const row of NOTE_ROWS) assertSeededId(row, 'user_id', 'objectId');
      const stores: Array<[string, Row[]]> = [
        [THREADS, THREAD_ROWS],
        [MESSAGES, []],
        [NOTES, NOTE_ROWS],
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

    const spies: jest.SpyInstance[] = [];

    function arrange(step: Step): void {
      for (const plan of step.arrange ?? []) {
        const model = conn().model(User.name) as unknown as Record<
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
            const query = original.apply(this, args) as {
              exec: () => Promise<unknown>;
            };
            query.exec = () =>
              Promise.reject(
                new Error(
                  `made-up failure: the member store is down (${plan.method})`,
                ),
              );
            return query;
          }),
        );
      }
    }

    function applyEnv(env: Step['env']): NodeJS.ProcessEnv | null {
      if (env === undefined) return null;
      const before = { ...process.env };
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      return before;
    }

    function restoreEnv(before: NodeJS.ProcessEnv | null): void {
      if (before === null) return;
      const env = process.env as Record<string, string | undefined>;
      for (const name of Object.keys(env)) {
        if (!(name in before)) delete env[name];
      }
      Object.assign(env, before);
    }

    const IN_APP_OFF = { SUPPORT_CHAT_ENABLED: undefined };
    const LINE_ON = {
      SUPPORT_CHAT_ENABLED: undefined,
      LINE_MESSAGING_CHANNEL_TOKEN: 'made-up-line-token',
    };

    const STEPS: Step[] = [
      // planLateMessengerReply: the merge-link read, then the member read.
      {
        name: 'l01-late-messenger-reply-to-a-linked-member-goes-in-app',
        request: send(1, key(1)),
      },
      {
        name: 'l02-in-app-off-pushes-to-the-newest-line-chat',
        request: send(2, key(2)),
        env: LINE_ON,
        provider: 'ok',
      },
      {
        name: 'l03-in-app-off-and-no-line-chat-is-403',
        request: send(3, key(3)),
        env: IN_APP_OFF,
      },
      {
        name: 'l04-link-text-that-is-no-id-is-403-before-any-member-read',
        request: send(4, key(4)),
      },
      {
        name: 'l05-id-stored-as-text-in-capitals-reads-the-member-by-id',
        request: send(5, key(5)),
      },
      {
        name: 'l06-closed-account-is-followed-to-the-kept-account',
        request: send(6, key(6)),
      },
      {
        name: 'l07-malformed-merge-pointer-is-403',
        request: send(7, key(7)),
      },
      {
        name: 'l08-merge-cycle-is-403',
        request: send(8, key(8)),
      },
      {
        name: 'l09-merge-pointer-to-a-missing-account-is-403',
        request: send(9, key(9)),
      },
      {
        name: 'l10-link-to-an-id-with-no-member-row-is-403',
        request: send(10, key(10)),
      },
      {
        name: 'l11-erased-member-is-403',
        request: send(11, key(11)),
      },
      {
        name: 'l12-thai-admin-reaches-a-thai-member',
        request: send(1, key(12)),
        scope: TH_ADMIN,
      },
      {
        name: 'l13-thai-admin-reaches-a-member-with-no-market',
        request: send(12, key(13)),
        scope: TH_ADMIN,
      },
      {
        name: 'l14-vietnam-admin-on-a-vietnam-member-chat-merged-into-a-thai-account',
        request: send(6, key(14)),
        scope: VN_ADMIN,
      },
      {
        name: 'l15-merge-link-read-down-is-500',
        request: send(1, key(16)),
        arrange: [memberDown('findById', 1)],
      },
      {
        name: 'l16-member-read-down-is-500',
        request: send(1, key(17)),
        arrange: [memberDown('findOne', 2)],
      },
      {
        name: 'l17-in-app-on-is-chosen-before-a-line-chat',
        request: send(2, key(18)),
      },
      // requireMemberInScope: the merge-link read, the member read under the
      // admin's markets, and the closed-account read.
      {
        name: 'n01-thai-admin-reads-a-thai-member-notes',
        request: notes(memberId(1)),
        scope: TH_ADMIN,
      },
      {
        name: 'n02-thai-admin-on-a-vietnam-member-is-404',
        request: notes(memberId(2)),
        scope: TH_ADMIN,
      },
      {
        name: 'n03-thai-admin-reads-a-member-with-no-market',
        request: notes(memberId(3)),
        scope: TH_ADMIN,
      },
      {
        name: 'n04-vietnam-admin-on-a-member-with-no-market-is-404',
        request: notes(memberId(3)),
        scope: VN_ADMIN,
      },
      {
        name: 'n05-kept-account-shows-its-live-closed-accounts-notes',
        request: notes(memberId(6)),
      },
      {
        name: 'n06-closed-account-asked-for-is-followed-to-the-kept-account',
        request: notes(memberId(5)),
        scope: TH_ADMIN,
      },
      {
        name: 'n07-vietnam-admin-on-a-closed-vietnam-account-of-a-thai-member-is-404',
        request: notes(memberId(5)),
        scope: VN_ADMIN,
      },
      {
        name: 'n08-member-read-down-is-500',
        request: notes(memberId(1)),
        arrange: [memberDown('findOne', 2)],
      },
      {
        name: 'n09-closed-account-read-down-is-500',
        request: notes(memberId(6)),
        arrange: [memberDown('find', 1)],
      },
      {
        name: 'n10-merge-link-read-down-is-500',
        request: notes(memberId(1)),
        arrange: [memberDown('findById', 1)],
      },
      // snapshotForThread: the country read.
      {
        name: 't01-country-in-lower-case-with-spaces-is-trimmed-and-upper-cased',
        request: view(40),
      },
      {
        name: 't02-country-that-is-not-text-is-null',
        request: view(41),
      },
      {
        name: 't03-country-read-down-is-500',
        request: view(42),
        arrange: [memberDown('findById', 1)],
      },
    ];

    async function replayStep(name: string, step: Step): Promise<void> {
      jest.setSystemTime(NOW);
      await storeTheWorld();
      pinObjectIds();
      pinUuids();
      actor.sub = ACTOR;
      actor.scope = step.scope ?? { kind: 'hq' };
      providerMode = step.provider ?? 'block';
      const saved = applyEnv(step.env);
      arrange(step);
      try {
        await replay(name, step.request);
      } finally {
        for (const spy of spies) spy.mockRestore();
        spies.length = 0;
        restoreEnv(saved);
        jest.setSystemTime(NOW);
        providerMode = 'block';
        actor.sub = ACTOR;
        actor.scope = { kind: 'hq' };
      }
    }

    const table = STEPS.map((step) => [step.name, step] as const);
    if (ONLY_STEPS.length === 0) {
      it.each(table)('%s', replayStep);
    } else {
      const chosen = table.filter(([name]) => runsInThisProcess(name));
      const others = table.filter(([name]) => !runsInThisProcess(name));
      if (chosen.length > 0) it.only.each(chosen)('%s', replayStep);
      if (others.length > 0) it.skip.each(others)('%s', replayStep);
    }
  },
);
