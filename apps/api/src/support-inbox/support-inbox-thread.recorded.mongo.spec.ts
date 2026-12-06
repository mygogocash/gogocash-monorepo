import { Logger, Module } from '@nestjs/common';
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
import { SUPPORT_INBOX_SEND_PORT_PROVIDER } from './support-inbox-send.mongo.adapter';
import { SUPPORT_INBOX_STORE_PORT_PROVIDER } from './support-inbox-store.mongo.adapter';
import { SUPPORT_INBOX_THREAD_PORT_PROVIDER } from './support-inbox-thread.mongo.adapter';
import { SUPPORT_INBOX_NOTES_PORT_PROVIDER } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { SupportInboxService } from './support-inbox.service';
import { SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER } from './support-line-auto-ack.mongo.adapter';

/**
 * #6468 Part 8. The admin routes of one chat, recorded on the code before its
 * reads and flag writes move behind the data-access layer: the thread view
 * (`GET /admin/customer-inbox/:threadId`, the legacy view and `paged=1`), the
 * link, close, read, mute, unread, following, alerts, block and unblock
 * writes. Each step records the status, headers and body, every Nest log
 * line, the admin activity rows, the rows changed in `support_threads` and
 * `support_messages`, and every driver command against the chats, their
 * messages, the members, their conversions and their missing orders, whole
 * and in the order its keys were sent. Recorded once, then left unchanged.
 *
 * The steps cover a head-office admin, a country admin (TH, which folds a
 * member with no market or a null one into the home market, and VN) and an
 * empty country assignment; a chat that is missing, an id that is not one,
 * an unlinked chat, a member who no longer exists, and a member link stored
 * as id text and as other text (legacy rows: the path never cast); a stored
 * chat with every optional field absent and a message with no time; every
 * page of the paged view, a cursor on a tie and a bad cursor; every refusal
 * of the writes; a rival write between a route's read and its write (another
 * admin, or an erasure); and a store failure of each read and write, the
 * close's system line among them (swallowed and logged, or a duplicate and
 * not logged).
 *
 * A thin module: the admin inbox controller, the inbox service and the notes
 * service on the real models. Guards are stubbed. Every value made up here
 * (usernames, LINE and Messenger ids, message words, block reasons, admin
 * names) is plainly fake text, and the ids are synthetic.
 *
 * Every step stores the same world again before it runs, through a second
 * connection whose commands are not recorded, and resets the id generator,
 * so a step replays alone and in any order. The controller coalesces the
 * access log per admin, view and members for 5 minutes, so each step is made
 * by an admin of its own.
 *
 * #6468 Part 10b, PR A added steps 105 to 111 on the same code, before the
 * snapshot's conversion and missing-order reads move into the module's own
 * adapter: a tie on the conversion time, a time stored as text, null or
 * absent, a date against text in the sort, a member with neither, decoys
 * under another member or under the member id as text, and a failure of each
 * read. Those steps alone also store chats 30 to 34 (`snapshotRows`), so
 * steps 01 to 104 and their recordings are unchanged.
 */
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
    SupportInboxNotesService,
    SupportInboxService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
  ],
})
class SupportInboxThreadRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok: the instant `useRecordedApp` freezes. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);
const inDays = (days: number) =>
  new Date(NOW.getTime() + days * DAY_MS).toISOString();

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);
const conversionId = (n: number) => hexId('64f3', n);
const missingOrderId = (n: number) => hexId('64f4', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const ACTIVITY = 'admin_activity_events';
const INBOX_PATH = '/admin/customer-inbox';

/** A member link stored as text that is no id (a legacy row on a Mixed path). */
const OTHER_TEXT_LINK = 'made-up-legacy-link';

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

/**
 * Extended JSON that keeps an ObjectId and a Date typed and a Map in order:
 * the driver sends a `find`'s sort as a Map, and without this branch it
 * would read as `{}`, so a changed sort key would not show. A value with a
 * `toBSON` function is recorded as what that returns, which is what the
 * driver serializes: a Mongoose subdocument in an update reaches the command
 * event as itself, and its own keys are Mongoose's internal state.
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

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order its keys were sent, as a string, so a reordered key (a
 * sort's keys among them) or a dropped option is a different string.
 */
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

/** The first argument of every Nest log call during one step, with its level. */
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
            // A store error names the test database, which carries a pid and a
            // time. Only the first argument is kept: the second is a stack.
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

/** Who calls: a head-office admin unless a step says otherwise. */
const actor: {
  sub: string;
  username: string;
  role: string;
  scope: Scope;
} = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const TH_ADMIN: Scope = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN: Scope = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_ADMIN: Scope = { kind: 'country', countryCodes: [] };

/** The chat `n`'s path, or a path made of `id` as written. */
const chat = (n: number | string) =>
  `${INBOX_PATH}/${typeof n === 'number' ? threadId(n) : n}`;

const view = (n: number | string, query = ''): RecordedRequest => ({
  method: 'GET',
  path: query ? `${chat(n)}?${query}` : chat(n),
});

const post = (n: number | string, action: string, body?: unknown) =>
  ({
    method: 'POST',
    path: `${chat(n)}/${action}`,
    ...(body === undefined ? {} : { body }),
  }) satisfies RecordedRequest;

const unblock = (n: number | string): RecordedRequest => ({
  method: 'DELETE',
  path: `${chat(n)}/block`,
});

/** A cursor as the service makes it: base64url of `<ms>:<message id>`. */
const cursorAt = (at: Date, message: number) =>
  Buffer.from(`${at.getTime()}:${messageId(message)}`, 'utf8').toString(
    'base64url',
  );

/** A chat that no row holds. */
const ABSENT_CHAT = threadId(0xabc);

/** The models of the recorded app, by name. */
type ModelName =
  | typeof SupportThread.name
  | typeof SupportMessage.name
  | typeof User.name
  | typeof Conversion.name
  | typeof MissionOrder.name;

/**
 * What a step does to the store around its request: a failure of the nth
 * call of a model method, or a rival write that lands right before the nth
 * call (another admin, or an erasure, between the route's read and its
 * write). A rival writes through the second connection, so its row changes
 * belong to the step and its commands do not.
 */
type Arrangement =
  | {
      kind: 'fail';
      model: ModelName;
      method: string;
      nth: number;
      /** `query` for a call whose query the service awaits or chains, `promise` for `create`. */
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
  /** Rows stored with the world for this step only. */
  extraMessages?: Row[];
  /**
   * #6468 Part 10b: also store the snapshot chats 30 to 34, their members,
   * conversions and missing orders. Only the steps that set it see them, so
   * no earlier step's world changes.
   */
  snapshotRows?: true;
};

/** A rejection a step injects where the store would fail. */
const storeError = (what: string) => () =>
  new Error(`made-up failure: the ${what} is down`);

/** A store refusal that carries a code, as MongoDB errors do. */
const codedError = (code: unknown) => () =>
  Object.assign(new Error('made-up refusal of the system line'), { code });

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

/** A rival that changes chat `n` with `set`. */
const rivalSets =
  (n: number, set: Row) =>
  (side: Connection): Promise<unknown> =>
    side
      .collection(THREADS)
      .updateOne({ _id: oid(threadId(n)) }, { $set: set });

/** A rival that erases chat `n` (a member erasure or the retention sweep). */
const rivalErases =
  (n: number) =>
  (side: Connection): Promise<unknown> =>
    side.collection(THREADS).deleteOne({ _id: oid(threadId(n)) });

const STEPS: Step[] = [
  // ---- the legacy thread view -------------------------------------------
  {
    name: '01-view-in-app-chat-delivered-messages-oldest-first',
    request: view(1),
  },
  { name: '02-view-unlinked-line-chat', request: view(2) },
  { name: '03-view-chat-of-a-member-who-is-gone', request: view(5) },
  { name: '04-view-closed-chat-with-a-rating', request: view(4) },
  {
    name: '05-view-legacy-chat-with-every-optional-field-absent',
    request: view(9),
  },
  {
    name: '06-view-chat-with-a-block-a-mute-and-every-team-flag',
    request: view(6),
  },
  { name: '07-view-chat-linked-by-id-text', request: view(7) },
  {
    name: '08-view-chat-linked-by-other-text-fails-at-the-names',
    request: view(8),
  },
  { name: '09-view-missing-chat', request: view(ABSENT_CHAT) },
  { name: '10-view-id-that-is-not-an-id', request: view('not-an-id') },
  {
    name: '11-view-id-in-capitals',
    request: view(threadId(1).toUpperCase()),
  },
  // ---- the market scope -------------------------------------------------
  {
    name: '12-thai-admin-views-thai-member-chat',
    request: view(1),
    scope: TH_ADMIN,
  },
  {
    name: '13-vietnam-admin-views-thai-member-chat-is-404',
    request: view(1),
    scope: VN_ADMIN,
  },
  {
    name: '14-thai-admin-views-unlinked-chat-is-404-without-a-member-read',
    request: view(2),
    scope: TH_ADMIN,
  },
  {
    name: '15-thai-admin-views-chat-of-a-member-who-is-gone-is-404',
    request: view(5),
    scope: TH_ADMIN,
  },
  {
    name: '16-empty-country-assignment-views-linked-chat-is-404',
    request: view(1),
    scope: NO_COUNTRY_ADMIN,
  },
  {
    name: '17-thai-admin-views-member-with-no-market',
    request: view(4),
    scope: TH_ADMIN,
  },
  {
    name: '18-thai-admin-views-member-with-null-market',
    request: view(6),
    scope: TH_ADMIN,
  },
  {
    name: '19-vietnam-admin-views-member-with-no-market-is-404',
    request: view(4),
    scope: VN_ADMIN,
  },
  {
    name: '20-vietnam-admin-views-vietnam-member-chat',
    request: view(3),
    scope: VN_ADMIN,
  },
  {
    name: '21-thai-admin-views-chat-linked-by-id-text',
    request: view(7),
    scope: TH_ADMIN,
  },
  {
    name: '22-thai-admin-views-chat-linked-by-other-text-fails',
    request: view(8),
    scope: TH_ADMIN,
  },
  // ---- the paged thread view --------------------------------------------
  { name: '23-paged-default-limit', request: view(10, 'paged=1') },
  { name: '24-paged-first-page-of-two', request: view(10, 'paged=1&limit=2') },
  {
    name: '25-paged-second-page',
    request: view(10, `paged=1&limit=2&before=${cursorAt(ago(10), 1006)}`),
  },
  {
    name: '26-paged-cursor-on-a-tie-takes-the-smaller-id',
    request: view(10, `paged=1&limit=2&before=${cursorAt(ago(30), 1004)}`),
  },
  {
    name: '27-paged-last-page-has-no-cursor',
    request: view(10, `paged=1&limit=2&before=${cursorAt(ago(40), 1002)}`),
  },
  {
    name: '28-paged-bad-cursor-is-refused-after-the-chat-read',
    request: view(10, 'paged=1&before=YWJj'),
  },
  {
    name: '29-paged-limit-that-is-not-a-number-is-refused-before-any-read',
    request: view(10, 'paged=1&limit=lots'),
  },
  {
    name: '30-paged-shows-pending-and-failed-claims',
    request: view(1, 'paged=1'),
  },
  {
    name: '31-paged-legacy-message-with-no-time-ends-the-paging',
    request: view(9, 'paged=1&limit=2'),
  },
  {
    name: '32-paged-vietnam-admin-on-thai-member-chat-is-404',
    request: view(1, 'paged=1'),
    scope: VN_ADMIN,
  },
  { name: '33-paged-missing-chat', request: view(ABSENT_CHAT, 'paged=1') },
  // ---- store failures of the views --------------------------------------
  {
    name: '34-view-chat-read-fails',
    request: view(1),
    arrange: [
      fail('SupportThread', 'findById', 1, 'query', storeError('chat read')),
    ],
  },
  {
    name: '35-view-message-read-fails',
    request: view(1),
    arrange: [
      fail('SupportMessage', 'find', 1, 'query', storeError('message read')),
    ],
  },
  {
    name: '36-view-member-scope-read-fails',
    request: view(1),
    scope: TH_ADMIN,
    arrange: [fail('User', 'findOne', 1, 'query', storeError('member read'))],
  },
  {
    name: '37-paged-message-read-fails',
    request: view(10, 'paged=1&limit=2'),
    arrange: [
      fail('SupportMessage', 'find', 1, 'query', storeError('message page')),
    ],
  },
  // ---- link -------------------------------------------------------------
  {
    name: '38-link-unlinked-line-chat',
    request: post(2, 'link', { userId: memberId(6) }),
  },
  {
    name: '39-link-to-a-member-who-is-not-there',
    request: post(2, 'link', { userId: memberId(4) }),
  },
  {
    name: '40-link-in-app-chat-is-refused',
    request: post(1, 'link', { userId: memberId(6) }),
  },
  {
    name: '41-link-chat-already-linked-is-refused',
    request: post(3, 'link', { userId: memberId(6) }),
  },
  {
    name: '42-link-lost-to-a-rival-link',
    request: post(2, 'link', { userId: memberId(6) }),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(2, {
          gogocash_user_id: oid(memberId(2)),
          linked_how: 'admin',
        }),
      ),
    ],
  },
  {
    name: '43-link-lost-to-an-erasure',
    request: post(2, 'link', { userId: memberId(6) }),
    arrange: [rival('SupportThread', 'updateOne', 1, rivalErases(2))],
  },
  {
    name: '44-link-by-a-thai-admin-on-unlinked-chat-is-404',
    request: post(2, 'link', { userId: memberId(6) }),
    scope: TH_ADMIN,
  },
  {
    name: '45-link-user-id-that-is-not-an-id-is-refused-before-any-read',
    request: post(2, 'link', { userId: 'not-an-id' }),
  },
  {
    name: '46-link-member-read-fails',
    request: post(2, 'link', { userId: memberId(6) }),
    arrange: [fail('User', 'findById', 1, 'query', storeError('member read'))],
  },
  {
    name: '47-link-write-fails',
    request: post(2, 'link', { userId: memberId(6) }),
    arrange: [
      fail('SupportThread', 'updateOne', 1, 'query', storeError('link write')),
    ],
  },
  {
    name: '48-link-missing-chat',
    request: post(ABSENT_CHAT, 'link', { userId: memberId(6) }),
  },
  // ---- close ------------------------------------------------------------
  { name: '49-close-open-in-app-chat', request: post(1, 'close') },
  { name: '50-close-open-line-chat', request: post(2, 'close') },
  { name: '51-close-closed-chat-changes-nothing', request: post(4, 'close') },
  {
    name: '52-close-lost-to-a-rival-close',
    request: post(1, 'close'),
    arrange: [
      rival(
        'SupportThread',
        'findOneAndUpdate',
        1,
        rivalSets(1, {
          status: 'closed',
          closed_at: ago(1),
          closed_by_admin_id: 'made-up-rival-admin',
          resolved_via: 'staff',
        }),
      ),
    ],
  },
  {
    name: '53-close-system-line-already-stored-is-not-logged',
    request: post(1, 'close'),
    extraMessages: [
      {
        _id: oid(messageId(1999)),
        thread_id: oid(threadId(1)),
        channel: 'in_app',
        provider_message_id: `sys:closed:${threadId(1)}:${NOW.getTime()}`,
        direction: 'outbound',
        body: 'made up system line stored first',
        sent_by_admin_id: null,
        kind: 'system',
        system_code: 'closed',
        system_vars: { resolved_via: 'staff' },
        delivery_kind: 'in_app',
        createdAt: ago(0),
        updatedAt: ago(0),
        __v: 0,
      },
    ],
  },
  {
    name: '54-close-system-line-refused-with-a-code-is-logged',
    request: post(1, 'close'),
    arrange: [fail('SupportMessage', 'create', 1, 'promise', codedError(121))],
  },
  {
    name: '55-close-system-line-fails-with-no-code-is-logged',
    request: post(1, 'close'),
    arrange: [
      fail('SupportMessage', 'create', 1, 'promise', storeError('message')),
    ],
  },
  {
    name: '56-close-system-line-refused-with-11001-is-logged',
    request: post(1, 'close'),
    arrange: [
      fail('SupportMessage', 'create', 1, 'promise', codedError(11001)),
    ],
  },
  {
    name: '57-close-system-line-refused-with-11000-as-text-is-logged',
    request: post(1, 'close'),
    arrange: [
      fail('SupportMessage', 'create', 1, 'promise', codedError('11000')),
    ],
  },
  {
    name: '58-close-write-fails',
    request: post(1, 'close'),
    arrange: [
      fail(
        'SupportThread',
        'findOneAndUpdate',
        1,
        'query',
        storeError('close write'),
      ),
    ],
  },
  {
    name: '59-close-read-again-after-a-lost-race-fails',
    request: post(1, 'close'),
    arrange: [
      rival(
        'SupportThread',
        'findOneAndUpdate',
        1,
        rivalSets(1, { status: 'closed', closed_at: ago(1) }),
      ),
      fail('SupportThread', 'findById', 3, 'query', storeError('chat read')),
    ],
  },
  { name: '60-close-missing-chat', request: post(ABSENT_CHAT, 'close') },
  {
    name: '61-close-by-a-thai-admin',
    request: post(1, 'close'),
    scope: TH_ADMIN,
  },
  // ---- mark read --------------------------------------------------------
  { name: '62-mark-read', request: post(1, 'read') },
  {
    name: '63-mark-read-keeps-a-later-read-time',
    request: post(1, 'read'),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(1, { staff_last_read_at: ago(-5) }),
      ),
    ],
  },
  { name: '64-mark-read-clears-mark-as-unread', request: post(6, 'read') },
  {
    name: '65-mark-read-write-fails',
    request: post(1, 'read'),
    arrange: [
      fail('SupportThread', 'updateOne', 1, 'query', storeError('read write')),
    ],
  },
  {
    name: '66-mark-read-lost-to-an-erasure-still-answers',
    request: post(1, 'read'),
    arrange: [rival('SupportThread', 'updateOne', 1, rivalErases(1))],
  },
  { name: '67-mark-read-missing-chat', request: post(ABSENT_CHAT, 'read') },
  // ---- mute -------------------------------------------------------------
  {
    name: '68-mute-in-app-chat-for-a-day',
    request: post(1, 'mute', { until: inDays(1) }),
  },
  {
    name: '69-mute-again-until-the-same-time-changes-nothing',
    request: post(6, 'mute', { until: inDays(2) }),
  },
  {
    name: '70-mute-moves-an-active-mute',
    request: post(6, 'mute', { until: inDays(5) }),
  },
  { name: '71-lift-a-mute', request: post(6, 'mute', { until: null }) },
  {
    name: '72-lift-when-not-muted-changes-nothing',
    request: post(1, 'mute', { until: null }),
  },
  {
    name: '73-mute-line-chat-is-refused',
    request: post(2, 'mute', { until: inDays(1) }),
  },
  {
    name: '74-mute-until-the-past-is-refused',
    request: post(1, 'mute', { until: ago(1).toISOString() }),
  },
  {
    name: '75-mute-past-thirty-days-is-refused',
    request: post(1, 'mute', { until: inDays(31) }),
  },
  {
    name: '76-mute-write-fails',
    request: post(1, 'mute', { until: inDays(1) }),
    arrange: [
      fail('SupportThread', 'updateOne', 1, 'query', storeError('mute write')),
    ],
  },
  {
    name: '77-mute-after-a-rival-mute-writes-its-own-time',
    request: post(1, 'mute', { until: inDays(1) }),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(1, { support_blocked_until: new Date(inDays(3)) }),
      ),
    ],
  },
  {
    name: '78-mute-by-a-vietnam-admin-on-thai-member-chat-is-404',
    request: post(1, 'mute', { until: inDays(1) }),
    scope: VN_ADMIN,
  },
  // ---- mark as unread, following, alerts --------------------------------
  { name: '79-mark-unread', request: post(1, 'unread') },
  {
    name: '80-mark-unread-when-already-unread-changes-nothing',
    request: post(6, 'unread'),
  },
  { name: '81-follow', request: post(1, 'following', { following: true }) },
  {
    name: '82-unfollow-when-never-followed-changes-nothing',
    request: post(1, 'following', { following: false }),
  },
  {
    name: '83-unfollow-a-followed-chat',
    request: post(6, 'following', { following: false }),
  },
  { name: '84-alerts-off', request: post(1, 'alerts', { muted: true }) },
  {
    name: '85-alerts-on-when-already-on-changes-nothing',
    request: post(1, 'alerts', { muted: false }),
  },
  { name: '86-alerts-on', request: post(6, 'alerts', { muted: false }) },
  {
    name: '87-mark-unread-lost-to-an-erasure-is-404',
    request: post(1, 'unread'),
    arrange: [rival('SupportThread', 'updateOne', 1, rivalErases(1))],
  },
  {
    name: '88-follow-set-first-by-another-admin-changes-nothing',
    request: post(1, 'following', { following: true }),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(1, { staff_following: true }),
      ),
    ],
  },
  {
    name: '89-team-flag-write-fails',
    request: post(1, 'alerts', { muted: true }),
    arrange: [
      fail('SupportThread', 'updateOne', 1, 'query', storeError('flag write')),
    ],
  },
  {
    name: '90-team-flag-chat-count-fails',
    request: post(1, 'alerts', { muted: true }),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(1, { staff_alerts_muted: true }),
      ),
      fail(
        'SupportThread',
        'countDocuments',
        1,
        'query',
        storeError('chat count'),
      ),
    ],
  },
  { name: '91-mark-unread-missing-chat', request: post(ABSENT_CHAT, 'unread') },
  // ---- block and unblock ------------------------------------------------
  {
    name: '92-block-in-app-chat',
    request: post(1, 'block', { reason: '  made up reason for a block  ' }),
  },
  {
    name: '93-block-replaces-a-block',
    request: post(6, 'block', { reason: 'made up second reason' }),
  },
  {
    name: '94-block-line-chat-is-refused',
    request: post(2, 'block', { reason: 'made up reason' }),
  },
  {
    name: '95-block-lost-to-an-erasure-is-404',
    request: post(1, 'block', { reason: 'made up reason' }),
    arrange: [rival('SupportThread', 'updateOne', 1, rivalErases(1))],
  },
  {
    name: '96-block-write-fails',
    request: post(1, 'block', { reason: 'made up reason' }),
    arrange: [
      fail('SupportThread', 'updateOne', 1, 'query', storeError('block write')),
    ],
  },
  { name: '97-unblock', request: unblock(6) },
  {
    name: '98-unblock-when-not-blocked-changes-nothing',
    request: unblock(1),
  },
  { name: '99-unblock-line-chat-is-refused', request: unblock(2) },
  {
    name: '100-unblock-lost-to-an-erasure-is-404',
    request: unblock(6),
    arrange: [rival('SupportThread', 'updateOne', 1, rivalErases(6))],
  },
  {
    name: '101-unblock-write-fails',
    request: unblock(6),
    arrange: [
      fail(
        'SupportThread',
        'updateOne',
        1,
        'query',
        storeError('unblock write'),
      ),
    ],
  },
  {
    name: '102-unblock-lifted-first-by-another-admin-changes-nothing',
    request: unblock(6),
    arrange: [
      rival(
        'SupportThread',
        'updateOne',
        1,
        rivalSets(6, { support_block: null }),
      ),
    ],
  },
  {
    name: '103-block-by-a-thai-admin',
    request: post(6, 'block', { reason: 'made up reason' }),
    scope: TH_ADMIN,
  },
  {
    name: '104-block-by-an-empty-country-assignment-is-404',
    request: post(1, 'block', { reason: 'made up reason' }),
    scope: NO_COUNTRY_ADMIN,
  },
  // ---- #6468 Part 10b: the snapshot's conversion and missing-order reads ---
  // Recorded before those reads move into the module's own adapter (founder
  // rule, 18 Nov 2026, #6402 question 2, option A). Steps 01 to 104 are
  // unchanged.
  {
    name: '105-view-snapshot-takes-the-newer-record-on-a-time-tie-and-counts-only-open-orders',
    request: view(30),
    snapshotRows: true,
  },
  {
    name: '106-view-snapshot-conversion-time-stored-as-text-and-no-status',
    request: view(31),
    snapshotRows: true,
  },
  {
    name: '107-view-snapshot-conversion-time-null-or-absent-is-null',
    request: view(32),
    snapshotRows: true,
  },
  {
    name: '108-view-snapshot-a-time-stored-as-a-date-sorts-above-one-stored-as-text',
    request: view(33),
    snapshotRows: true,
  },
  {
    name: '109-view-snapshot-member-with-no-conversion-and-no-open-order',
    request: view(34),
    snapshotRows: true,
  },
  {
    name: '110-view-snapshot-conversion-read-fails',
    request: view(30),
    snapshotRows: true,
    arrange: [
      fail(
        Conversion.name,
        'findOne',
        1,
        'query',
        storeError('conversion read'),
      ),
    ],
  },
  {
    name: '111-view-snapshot-missing-order-count-fails',
    request: view(30),
    snapshotRows: true,
    arrange: [
      fail(
        MissionOrder.name,
        'countDocuments',
        1,
        'query',
        storeError('missing-order count'),
      ),
    ],
  },
];

describeLocalMongo('support inbox thread routes, recorded (#6468)', () => {
  jest.setTimeout(120_000);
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
  ]);
  /** The second connection: seeds, rivals and row reads, never recorded. */
  let side: Connection;
  const sideConn = (): Connection => side;
  const { replay, connection } = useRecordedApp(
    'support-inbox-thread',
    baseMongoUri!,
    {
      modules: [SupportInboxThreadRecordedModule],
      guards: [AuthAdminGuard, RolesGuard],
      user: actor,
      env: { JWT_ADMIN_SECRET: 'recorded-secret' },
      mongo: { monitorCommands: true },
      // `begin` runs in this order, so the command log starts last; `end`
      // runs in this order too, so the listening stops before any other
      // source reads its "after" rows.
      effects: {
        stopCommands: {
          begin: () => undefined,
          end: () => commandLog.stop(),
        },
        logs: nestLogLines(),
        activity: changedRowsIn(sideConn, ACTIVITY, { omitInsertedId: true }),
        threads: changedRowsIn(sideConn, THREADS),
        messages: changedRowsIn(sideConn, MESSAGES),
        commands: {
          begin: () => commandLog.start(),
          end: () => commandLog.take(),
        },
      },
    },
  );

  // ---- the world -----------------------------------------------------------

  /** A member as the app stores one; `username`, `market` and `country` only when given. */
  const member = (n: number, over: Row = {}): Row => ({
    _id: oid(memberId(n)),
    id_firebase: `made-up-firebase-uid-${n}`,
    createdAt: ago(60 * 24 * 90),
    updatedAt: ago(60 * 24 * 90),
    __v: 0,
    ...over,
  });

  /** A chat as the service leaves one after S4, every optional field set. */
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
    retain_until: ago(-60 * 24 * 730),
    assigned_admin_id: null,
    createdAt: ago(60 * 24 * 7),
    updatedAt: ago(10),
    __v: 0,
    ...over,
  });

  /** A delivered member message unless `over` says otherwise. */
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
    sent_by_admin_id: null,
    kind: 'text',
    topic: null,
    context: null,
    createdAt: ago(0),
    updatedAt: ago(0),
    __v: 0,
    ...over,
  });

  const MEMBERS: Row[] = [
    member(1, {
      market: 'TH',
      username: 'made-up-member-one',
      country: ' th ',
    }),
    member(2, { market: 'VN', username: 'made-up-member-two', country: 'VN' }),
    // A member from before markets were stored: the home market (TH).
    member(3, { username: 'made-up-member-three' }),
    // Member 4 no longer exists: chat 5 keeps the link.
    member(5, { market: null, username: 'made-up-member-five' }),
    member(6, { market: 'TH', username: 'made-up-member-six' }),
    member(7, {
      market: 'TH',
      username: 'made-up-member-seven',
      country: 'TH',
    }),
  ];

  const THREAD_ROWS: Row[] = [
    thread(1, {
      channel: 'in_app',
      channel_user_id: memberId(1),
      gogocash_user_id: oid(memberId(1)),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: ago(20),
      last_message_at: ago(20),
      member_last_read_at: ago(50),
      staff_last_read_at: ago(40),
    }),
    thread(2, {
      channel: 'line_oa',
      channel_user_id: 'U-made-up-line-two',
      status: 'open',
      last_inbound_at: ago(90),
      last_message_at: ago(85),
    }),
    thread(3, {
      channel: 'messenger',
      channel_user_id: 'made-up-psid-three',
      gogocash_user_id: oid(memberId(2)),
      linked_how: 'admin',
      status: 'waiting_customer',
      last_inbound_at: ago(120),
      messaging_window_ends_at: ago(-60 * 20),
      last_message_at: ago(100),
    }),
    thread(4, {
      channel: 'in_app',
      channel_user_id: memberId(3),
      gogocash_user_id: oid(memberId(3)),
      linked_how: 'app_session',
      status: 'closed',
      last_inbound_at: ago(300),
      last_message_at: ago(200),
      closed_at: ago(200),
      closed_by_admin_id: 'made-up-closing-admin',
      resolved_via: 'staff',
      csat: { score: 'not_helpful', reason: 'too_slow', at: ago(190) },
    }),
    thread(5, {
      channel: 'line_oa',
      channel_user_id: 'U-made-up-line-five',
      gogocash_user_id: oid(memberId(4)),
      linked_how: 'id_line',
      status: 'open',
      last_inbound_at: ago(400),
      last_message_at: ago(400),
    }),
    thread(6, {
      channel: 'in_app',
      channel_user_id: memberId(5),
      gogocash_user_id: oid(memberId(5)),
      linked_how: 'app_session',
      status: 'awaiting_draft',
      last_inbound_at: ago(10),
      last_message_at: ago(10),
      staff_last_read_at: ago(5),
      support_blocked_until: new Date(inDays(2)),
      support_block: {
        reason: 'made up reason for the first block',
        at: ago(60),
        by_admin_id: 'made-up-blocking-admin',
        by_label: 'made-up-blocker@example.invalid',
      },
      staff_marked_unread: true,
      staff_following: true,
      staff_alerts_muted: true,
    }),
    // A link stored as the member's id in text, as no writer stores it today.
    thread(7, {
      channel: 'line_oa',
      channel_user_id: 'U-made-up-line-seven',
      gogocash_user_id: memberId(7),
      linked_how: 'admin',
      status: 'open',
      last_inbound_at: ago(500),
      last_message_at: ago(500),
    }),
    // A link stored as text that is no id.
    thread(8, {
      channel: 'messenger',
      channel_user_id: 'made-up-psid-eight',
      gogocash_user_id: OTHER_TEXT_LINK,
      linked_how: 'admin',
      status: 'open',
      last_inbound_at: ago(600),
      last_message_at: ago(600),
    }),
    // A chat from before S4: no optional field, no status, no times, no `__v`.
    {
      _id: oid(threadId(9)),
      channel: 'messenger',
      channel_user_id: 'made-up-psid-nine',
      last_inbound_at: ago(700),
    },
    thread(10, {
      channel: 'in_app',
      channel_user_id: memberId(6),
      gogocash_user_id: oid(memberId(6)),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: ago(5),
      last_message_at: ago(5),
    }),
  ];

  const MESSAGE_ROWS: Row[] = [
    // Chat 1: every kind of message, two of them never delivered.
    message(101, 1, 'in_app', {
      provider_message_id: `in_app:${memberId(1)}:made-up-101`,
      body: 'made up question about a late cashback',
      createdAt: ago(60),
      updatedAt: ago(60),
    }),
    message(102, 1, 'in_app', {
      provider_message_id: `out:${threadId(1)}:made-up-102`,
      direction: 'outbound',
      body: 'made up staff answer',
      sent_by_admin_id: 'made-up-staff-admin',
      sender_display_name: 'Made Up Desk',
      delivery_kind: 'in_app',
      delivery_state: 'sent',
      createdAt: ago(55),
      updatedAt: ago(55),
    }),
    message(103, 1, 'in_app', {
      provider_message_id: `out:${threadId(1)}:made-up-103`,
      direction: 'outbound',
      body: 'made up reply still pending',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'in_app',
      delivery_state: 'pending',
      createdAt: ago(50),
      updatedAt: ago(50),
    }),
    message(104, 1, 'in_app', {
      provider_message_id: `out:${threadId(1)}:made-up-104`,
      direction: 'outbound',
      body: 'made up reply that failed',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'in_app',
      delivery_state: 'failed',
      createdAt: ago(45),
      updatedAt: ago(45),
    }),
    message(105, 1, 'in_app', {
      provider_message_id: `sys:made-up-105`,
      direction: 'outbound',
      body: 'made up system words',
      kind: 'system',
      system_code: 'closed',
      system_vars: { resolved_via: 'self_serve' },
      delivery_kind: 'in_app',
      createdAt: ago(40),
      updatedAt: ago(40),
    }),
    message(106, 1, 'in_app', {
      provider_message_id: `in_app:${memberId(1)}:made-up-106`,
      body: '',
      kind: 'context',
      context: {
        type: 'missing_order',
        ref_id: oid(missingOrderId(1)),
        snapshot: {
          shop_name: 'Made Up Shop',
          source_status: 'pending',
          amount_minor: 12345,
          currency: 'THB',
          occurred_at: ago(60 * 24),
        },
      },
      createdAt: ago(35),
      updatedAt: ago(35),
    }),
    message(107, 1, 'in_app', {
      provider_message_id: `in_app:${memberId(1)}:made-up-107`,
      body: '',
      kind: 'topic',
      topic: 'missing_cashback',
      createdAt: ago(30),
      updatedAt: ago(30),
    }),
    message(108, 1, 'in_app', {
      provider_message_id: `in_app:${memberId(1)}:made-up-108`,
      body: 'made up photo caption',
      attachment_ids: ['made-up-attachment-key-1'],
      createdAt: ago(25),
      updatedAt: ago(25),
    }),
    message(109, 1, 'in_app', {
      provider_message_id: `in_app:${memberId(1)}:made-up-109`,
      body: '',
      kind: 'self_serve_outcome',
      outcome: 'helped',
      createdAt: ago(20),
      updatedAt: ago(20),
    }),
    // Chat 2 (LINE).
    message(201, 2, 'line_oa', {
      body: 'made up hello from line',
      createdAt: ago(90),
      updatedAt: ago(90),
    }),
    message(202, 2, 'line_oa', {
      direction: 'outbound',
      body: 'made up line answer',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'line_push',
      delivery_state: 'sent',
      createdAt: ago(85),
      updatedAt: ago(85),
    }),
    message(301, 3, 'messenger', {
      body: 'made up hello from messenger',
      createdAt: ago(120),
      updatedAt: ago(120),
    }),
    message(401, 4, 'in_app', {
      provider_message_id: `in_app:${memberId(3)}:made-up-401`,
      body: 'made up thanks',
      createdAt: ago(300),
      updatedAt: ago(300),
    }),
    message(601, 6, 'in_app', {
      provider_message_id: `in_app:${memberId(5)}:made-up-601`,
      body: 'made up words from a blocked member',
      createdAt: ago(10),
      updatedAt: ago(10),
    }),
    message(701, 7, 'line_oa', {
      body: 'made up words from a text-linked member',
      createdAt: ago(500),
      updatedAt: ago(500),
    }),
    // Chat 9: from before S4, two messages with no time at all.
    {
      _id: oid(messageId(901)),
      thread_id: oid(threadId(9)),
      channel: 'messenger',
      provider_message_id: 'made-up-provider-message-901',
      direction: 'inbound',
      body: 'made up legacy words with no time',
    },
    {
      _id: oid(messageId(903)),
      thread_id: oid(threadId(9)),
      channel: 'messenger',
      provider_message_id: 'made-up-provider-message-903',
      direction: 'inbound',
      body: 'made up second legacy words with no time',
    },
    message(902, 9, 'messenger', {
      body: 'made up legacy words with a time',
      kind: null,
      createdAt: ago(700),
      updatedAt: ago(700),
    }),
    // Chat 10: a page-by-page history, two messages in one millisecond.
    message(1001, 10, 'in_app', {
      provider_message_id: `in_app:${memberId(6)}:made-up-1001`,
      body: 'made up first words',
      createdAt: ago(50),
      updatedAt: ago(50),
    }),
    message(1002, 10, 'in_app', {
      provider_message_id: `out:${threadId(10)}:made-up-1002`,
      direction: 'outbound',
      body: 'made up first answer',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'in_app',
      delivery_state: 'sent',
      createdAt: ago(40),
      updatedAt: ago(40),
    }),
    message(1003, 10, 'in_app', {
      provider_message_id: `in_app:${memberId(6)}:made-up-1003`,
      body: 'made up words sent in the same millisecond',
      createdAt: ago(30),
      updatedAt: ago(30),
    }),
    message(1004, 10, 'in_app', {
      provider_message_id: `out:${threadId(10)}:made-up-1004`,
      direction: 'outbound',
      body: 'made up answer still pending',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'in_app',
      delivery_state: 'pending',
      createdAt: ago(30),
      updatedAt: ago(30),
    }),
    message(1005, 10, 'in_app', {
      provider_message_id: `out:${threadId(10)}:made-up-1005`,
      direction: 'outbound',
      body: 'made up answer that failed',
      sent_by_admin_id: 'made-up-staff-admin',
      delivery_kind: 'in_app',
      delivery_state: 'failed',
      createdAt: ago(20),
      updatedAt: ago(20),
    }),
    message(1006, 10, 'in_app', {
      provider_message_id: `in_app:${memberId(6)}:made-up-1006`,
      body: '',
      kind: 'topic',
      topic: 'coupon',
      createdAt: ago(10),
      updatedAt: ago(10),
    }),
    message(1007, 10, 'in_app', {
      provider_message_id: `sys:made-up-1007`,
      direction: 'outbound',
      body: 'made up system line',
      kind: 'system',
      system_code: 'closed',
      system_vars: { resolved_via: 'staff' },
      delivery_kind: 'in_app',
      createdAt: ago(5),
      updatedAt: ago(5),
    }),
  ];

  /** The newest conversion of member 1 is pending; member 7 has one stored by id text. */
  const CONVERSIONS: Row[] = [
    {
      _id: oid(conversionId(1)),
      user_id: oid(memberId(1)),
      conversion_status: 'approved',
      datetime_conversion: ago(60 * 24 * 3),
      createdAt: ago(60 * 24 * 3),
    },
    {
      _id: oid(conversionId(2)),
      user_id: oid(memberId(1)),
      conversion_status: 'pending',
      datetime_conversion: ago(60 * 24),
      createdAt: ago(60 * 24),
    },
    {
      _id: oid(conversionId(3)),
      user_id: memberId(7),
      conversion_status: 'rejected',
      datetime_conversion: ago(60 * 24 * 2),
      createdAt: ago(60 * 24 * 2),
    },
    {
      _id: oid(conversionId(4)),
      user_id: oid(memberId(7)),
      conversion_status: 'approved',
      datetime_conversion: ago(60 * 24 * 5),
      createdAt: ago(60 * 24 * 5),
    },
  ];

  const MISSING_ORDERS: Row[] = [
    {
      _id: oid(missingOrderId(1)),
      user_id: oid(memberId(1)),
      status: 'pending',
    },
    {
      _id: oid(missingOrderId(2)),
      user_id: oid(memberId(1)),
      status: 'under_review',
    },
    {
      _id: oid(missingOrderId(3)),
      user_id: oid(memberId(1)),
      status: 'approved',
    },
    { _id: oid(missingOrderId(4)), user_id: memberId(7), status: 'pending' },
  ];

  /**
   * #6468 Part 10b. Five more linked in-app chats (30 to 34), one member
   * each, with conversions and missing orders in the shapes the snapshot
   * reads: a tie on the conversion time, a time stored as text, null or
   * absent, a member with none, and decoys stored under another member or
   * with the member id as text (which an ObjectId filter does not match).
   */
  const snapshotChat = (n: number): Row =>
    thread(n, {
      channel: 'in_app',
      channel_user_id: memberId(n),
      gogocash_user_id: oid(memberId(n)),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: ago(20),
      last_message_at: ago(20),
    });
  const conversion = (n: number, owner: unknown, over: Row): Row => ({
    _id: oid(conversionId(n)),
    user_id: owner,
    ...over,
  });
  const order = (n: number, owner: unknown, status?: string): Row => ({
    _id: oid(missingOrderId(n)),
    user_id: owner,
    ...(status === undefined ? {} : { status }),
  });
  const TWO_DAYS = 60 * 24 * 2;
  const SNAPSHOT_ROWS = {
    members: [30, 31, 32, 33, 34].map((n) =>
      member(n, { market: 'TH', country: 'TH' }),
    ),
    threads: [30, 31, 32, 33, 34].map(snapshotChat),
    conversions: [
      // Member 30: two at one time, the later stored wins; an older time
      // stored last; a newer one of member 99 (no chat) and one under
      // member 30's id as text.
      conversion(30, oid(memberId(30)), {
        conversion_status: 'approved',
        datetime_conversion: ago(TWO_DAYS),
        createdAt: ago(TWO_DAYS + 10),
      }),
      conversion(31, oid(memberId(30)), {
        conversion_status: 'pending',
        datetime_conversion: ago(TWO_DAYS),
        createdAt: ago(TWO_DAYS),
      }),
      conversion(32, oid(memberId(30)), {
        conversion_status: 'rejected',
        datetime_conversion: ago(TWO_DAYS + 60),
        createdAt: ago(1),
      }),
      conversion(33, oid(memberId(99)), {
        conversion_status: 'paid',
        datetime_conversion: ago(60),
        createdAt: ago(60),
      }),
      conversion(34, memberId(30), {
        conversion_status: 'paid',
        datetime_conversion: ago(5),
        createdAt: ago(5),
      }),
      // Member 31: a time stored as text, no status.
      conversion(35, oid(memberId(31)), {
        datetime_conversion: '2026-11-15T03:00:00.000Z',
        createdAt: ago(30),
      }),
      // Member 32: a null time and status, and an absent time stored later.
      conversion(36, oid(memberId(32)), {
        conversion_status: null,
        datetime_conversion: null,
        createdAt: ago(TWO_DAYS),
      }),
      conversion(37, oid(memberId(32)), {
        conversion_status: 'approved',
        createdAt: ago(TWO_DAYS - 60),
      }),
      // Member 33: an older time stored as a date, a newer one as text.
      conversion(38, oid(memberId(33)), {
        conversion_status: 'approved',
        datetime_conversion: ago(TWO_DAYS * 3),
        createdAt: ago(TWO_DAYS * 3),
      }),
      conversion(39, oid(memberId(33)), {
        conversion_status: 'pending',
        datetime_conversion: '2026-11-15T04:00:00.000Z',
        createdAt: ago(60),
      }),
    ],
    orders: [
      // Member 30: two open, the legacy name and the settled ones are not;
      // another member's open claim and member 30's id as text are not his.
      order(30, oid(memberId(30)), 'pending'),
      order(31, oid(memberId(30)), 'under_review'),
      order(32, oid(memberId(30)), 'investigating'),
      order(33, oid(memberId(30)), 'approved'),
      order(34, oid(memberId(30)), 'rejected'),
      order(35, oid(memberId(30))),
      order(36, oid(memberId(99)), 'pending'),
      order(37, memberId(30), 'pending'),
      // Member 34: only settled claims.
      order(38, oid(memberId(34)), 'approved'),
    ],
  };
  const SNAPSHOT_NONE = {
    members: [],
    threads: [],
    conversions: [],
    orders: [],
  };

  function pinObjectIds(): void {
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
  }

  /** Every collection a step reads or writes, stored again as the world holds it. */
  async function storeTheWorld(
    extraMessages: Row[],
    snapshotRows: boolean,
  ): Promise<void> {
    const extra = snapshotRows ? SNAPSHOT_ROWS : SNAPSHOT_NONE;
    const stores: Array<[string, Row[]]> = [
      [THREADS, [...THREAD_ROWS, ...extra.threads]],
      [MESSAGES, [...MESSAGE_ROWS, ...extraMessages]],
      [usersCollection(), [...MEMBERS, ...extra.members]],
      [conversionsCollection(), [...CONVERSIONS, ...extra.conversions]],
      [missingOrdersCollection(), [...MISSING_ORDERS, ...extra.orders]],
      [ACTIVITY, []],
    ];
    for (const [name, rows] of stores) {
      await side.collection(name).deleteMany({});
      // Shallow copies: the driver must never hand a seed its own `_id`, and
      // an ObjectId must stay an ObjectId (a deep clone makes it an object).
      if (rows.length > 0) {
        await side.collection(name).insertMany(rows.map((row) => ({ ...row })));
      }
    }
  }

  beforeAll(async () => {
    side = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, conn().db!.databaseName),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    // The support indexes, as production has them: the system line's unique
    // key among them. Built outside any step.
    await conn().model(SupportThread.name).createIndexes();
    await conn().model(SupportMessage.name).createIndexes();
  });

  afterAll(async () => {
    await side?.close();
  });

  // ---- what a step does to the store ---------------------------------------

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
          // The real query, so a chain still works; it rejects when awaited
          // and sends no command.
          const query = original.apply(this, args) as {
            exec: () => Promise<unknown>;
          };
          query.exec = () => Promise.reject(error);
          return query;
        }),
      );
    }
  }

  it.each(STEPS.map((step) => [step.name, step] as const))(
    '%s',
    async (name, step) => {
      await storeTheWorld(step.extraMessages ?? [], step.snapshotRows === true);
      pinObjectIds();
      // An admin of the step's own, so the access log's 5-minute coalescing
      // never joins two steps.
      actor.sub = `recorder-admin-${name.split('-')[0]}`;
      actor.scope = step.scope ?? { kind: 'hq' };
      arrange(step);
      try {
        await replay(name, step.request);
      } finally {
        for (const spy of spies) spy.mockRestore();
        spies.length = 0;
        actor.sub = 'recorder-admin';
        actor.scope = { kind: 'hq' };
      }
    },
  );
});
