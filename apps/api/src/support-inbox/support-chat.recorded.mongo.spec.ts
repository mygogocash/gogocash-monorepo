import { Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import { optionalLocalMongoUri } from '../test-support/local-mongo-uri';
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
import { SupportChatContextService } from './support-chat-context.service';
import { SupportChatController } from './support-chat.controller';
import { SUPPORT_CHAT_PORT_PROVIDER } from './support-chat.mongo.adapter';
import { SupportChatService } from './support-chat.service';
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
import { encodeSupportCursor } from './support-paging';

/**
 * #6468 Part 4. The four member chat routes (`GET /support/chat`, the page
 * read, the send and the read mark), recorded on the code before the move:
 * status, headers, body, every Nest log line, the rows each step changed in
 * both collections, and every driver command against the support collections,
 * whole and in the order its keys were sent. Recorded once, then left
 * unchanged.
 *
 * A thin module: the controller, the chat service, the inbox service it
 * calls and the context service, on the real models. The three guards are
 * stubbed to let the member in as `actor.sub`. Every step starts from empty
 * support collections and seeds its own rows with fixed ids, so a step does
 * not depend on another and a recording can be made again alone.
 *
 * The inbox service builds the support indexes before its first write. That
 * is done once, in `beforeAll`, outside any recording, so no step carries the
 * seven `createIndexes` commands. The ObjectId generator is pinned and
 * reset before each step; the clock is frozen by the harness.
 *
 * A server mints the `_id` of an upserted thread, so the one step that opens
 * a thread names it `<new thread>` in what it records.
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
    ]),
  ],
  controllers: [SupportChatController],
  providers: [
    SUPPORT_INBOX_NOTES_PORT_PROVIDER,
    SUPPORT_CHAT_PORT_PROVIDER,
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
    SupportChatContextService,
    SupportChatService,
  ],
})
class SupportChatRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64b0', n);
const threadId = (n: number) => hexId('64b1', n);
const messageId = (n: number) => hexId('64b2', n);
const itemId = (n: number) => hexId('64b3', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const MEMBER = memberId(1);
const OTHER_MEMBER = memberId(2);
const NEW_MEMBER = memberId(5);
const THREAD = 1;
const OTHER_THREAD = 2;

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';

const SEND_PATH = '/support/chat/messages';
const READ_PATH = '/support/chat/read';

const actor: { sub: string } = { sub: MEMBER };

/** UUIDv4-shaped client message ids, fixed. */
const clientId = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const providerId = (member: string, n: number) =>
  `in_app:${member}:${clientId(n)}`;

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

/** Extended JSON that keeps an ObjectId and a Date typed and a Map in order. */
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
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order its keys were sent, as a string, so a reordered key or a
 * dropped option is a different string. `stop` ends the listening, so a
 * read the other effect sources make after the request is not recorded, and
 * `take` hands over what was heard. While `muted` is set, a command is not
 * recorded: a hook that plays another request's part is not the service.
 */
function exactCommandLog(
  connection: () => Connection,
  collections: () => readonly string[],
  muted: () => boolean,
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
        if (muted()) return;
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

/**
 * Names a thread the step opened `<new thread>` in what `source` records: its
 * id is minted by the server and differs on every run.
 */
function nameNewThread(
  connection: () => Connection,
  source: EffectSource,
): EffectSource {
  let before = new Set<string>();
  const threadIds = async () =>
    (
      await connection()
        .collection(THREADS)
        .find({}, { projection: { _id: 1 } })
        .toArray()
    ).map((row) => String(row._id));
  return {
    begin: async () => {
      before = new Set(await threadIds());
      await source.begin();
    },
    end: async () => {
      let text = JSON.stringify(await source.end());
      for (const id of await threadIds()) {
        if (!before.has(id)) text = text.split(id).join('<new thread>');
      }
      return JSON.parse(text) as unknown;
    },
  };
}

type Row = Record<string, unknown>;

/**
 * What `inner` saw, with every key of every row in order, while `on()` is
 * true. MongoDB lays out the fields of a row an upsert creates in an order of
 * its own, which changes from run to run (`channel` and `channel_user_id`
 * swapped between two recordings of the same code, #6765 L3). The replay
 * compares objects without regard to key order, so it stays green either way,
 * but a second recording would differ in its bytes. Only the step that opens a
 * thread turns it on: the other steps change rows that were seeded, whose key
 * order is the seed's.
 */
function sortedKeysWhen(on: () => boolean, inner: EffectSource): EffectSource {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Row)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inside]) => [key, sorted(inside)]),
      );
    }
    return value;
  };
  return {
    begin: () => inner.begin(),
    end: async () => {
      const rows = await inner.end();
      return on() ? sorted(rows) : rows;
    },
  };
}

describeLocalMongo('support chat member routes, recorded (#6468)', () => {
  jest.setTimeout(120_000);
  const conn = () => connection();
  let hookRunning = false;
  let sortThreadKeys = false;
  const collections = () => [
    THREADS,
    MESSAGES,
    conn().model(User.name).collection.name,
    conn().model(MissionOrder.name).collection.name,
    conn().model(Withdraw.name).collection.name,
  ];
  const commandLog = exactCommandLog(conn, collections, () => hookRunning);
  const { replay, connection, server } = useRecordedApp(
    'support-chat',
    baseMongoUri!,
    {
      modules: [SupportChatRecordedModule],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
      user: actor,
      env: { SUPPORT_CHAT_ENABLED: '1', SUPPORT_HOURS_JSON: undefined },
      mongo: { monitorCommands: true },
      // The order matters. `begin` runs in this order, so the command log
      // starts last, after the other sources have read their "before" rows.
      // `end` runs in this order too, so `stopCommands` ends the listening
      // before any other source reads its "after" rows.
      effects: {
        stopCommands: {
          begin: () => undefined,
          end: () => commandLog.stop(),
        },
        logs: nestLogLines(),
        threads: sortedKeysWhen(
          () => sortThreadKeys,
          nameNewThread(
            conn,
            changedRowsIn(conn, THREADS, { omitInsertedId: true }),
          ),
        ),
        messages: nameNewThread(conn, changedRowsIn(conn, MESSAGES)),
        commands: nameNewThread(conn, {
          begin: () => commandLog.start(),
          end: () => commandLog.take(),
        }),
      },
    },
  );

  const threadsCollection = () => conn().collection(THREADS);
  const messagesCollection = () => conn().collection(MESSAGES);
  const threadModel = () => conn().model(SupportThread.name);
  const messageModel = () => conn().model(SupportMessage.name);

  /** Runs what a hook does to the store as another request would: unrecorded. */
  async function asAnotherRequest<T>(run: () => Promise<T>): Promise<T> {
    hookRunning = true;
    try {
      return await run();
    } finally {
      hookRunning = false;
    }
  }

  /** Spies a step installs, restored after it. */
  const spies: jest.SpyInstance[] = [];
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    spies.length = 0;
    sortThreadKeys = false;
    process.env.SUPPORT_CHAT_ENABLED = '1';
  });

  beforeAll(async () => {
    // Build the support indexes outside any recording: the first write
    // request does it, and a kind mismatch is refused right after.
    actor.sub = MEMBER;
    await request(server())
      .post(SEND_PATH)
      .send({ client_message_id: clientId(0), kind: 'topic' });
  });

  beforeEach(async () => {
    actor.sub = MEMBER;
    await threadsCollection().deleteMany({});
    await messagesCollection().deleteMany({});
    for (const name of [User.name, MissionOrder.name, Withdraw.name]) {
      await conn().model(name).collection.deleteMany({});
    }
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
  });

  async function seedThread(
    member: string,
    n: number,
    over: Row = {},
  ): Promise<void> {
    await threadsCollection().insertOne({
      _id: oid(threadId(n)),
      channel: 'in_app',
      channel_user_id: member,
      gogocash_user_id: oid(member),
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: at(-60_000),
      messaging_window_ends_at: null,
      last_message_at: at(-60_000),
      member_last_read_at: null,
      member_last_read_id: null,
      staff_last_read_at: null,
      last_auto_ack_at: null,
      retain_until: at(730 * DAY_MS),
      createdAt: at(-3_600_000),
      updatedAt: at(-3_600_000),
      __v: 0,
      ...over,
    });
  }

  function message(
    threadN: number,
    n: number,
    offsetMs: number,
    over: Row = {},
  ): Row {
    return {
      _id: oid(messageId(n)),
      thread_id: oid(threadId(threadN)),
      channel: 'in_app',
      provider_message_id: `seed:${n}`,
      direction: 'inbound',
      body: `Seeded message ${n}`,
      sent_by_admin_id: null,
      kind: 'text',
      system_code: null,
      system_vars: null,
      topic: null,
      context: null,
      outcome: null,
      sender_display_name: null,
      delivery_kind: null,
      createdAt: at(offsetMs),
      updatedAt: at(offsetMs),
      __v: 0,
      ...over,
    };
  }

  const outbound = (over: Row = {}): Row => ({
    direction: 'outbound',
    sent_by_admin_id: 'admin-7',
    sender_display_name: 'Synthetic Agent',
    delivery_kind: 'in_app',
    ...over,
  });

  /**
   * One thread of messages at known times: a pair at the same millisecond, a
   * row at exactly 2 s behind a cursor and a row 1 ms before that, and
   * staff claims that are in flight or failed (the member never sees them).
   * Another member's thread holds rows in the same time range.
   *
   *   row: offset, direction
   *    1: -10000 in      2: -9000 out        3: -8000 in      4: -8000 out
   *    5: -7000 out pending (hidden)         6: -6000 in sent 7: -5000 out failed (hidden)
   *    8: -4000 out auto reply               9: -3001 in     10: -3000 in
   *   11: -2500 out system                  12: -2000 in topic
   *   13: -1000 out     14: -1000 in        15: -500 in      16: 0 out
   */
  async function seedWorld(): Promise<void> {
    await seedThread(MEMBER, THREAD, { staff_last_read_at: at(-8_000) });
    await seedThread(OTHER_MEMBER, OTHER_THREAD);
    const rows: Row[] = [
      message(THREAD, 1, -10_000),
      message(THREAD, 2, -9_000, outbound()),
      message(THREAD, 3, -8_000),
      message(THREAD, 4, -8_000, outbound()),
      message(THREAD, 5, -7_000, outbound({ delivery_state: 'pending' })),
      message(THREAD, 6, -6_000, { delivery_state: 'sent' }),
      message(THREAD, 7, -5_000, outbound({ delivery_state: 'failed' })),
      message(
        THREAD,
        8,
        -4_000,
        outbound({
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: {},
          sent_by_admin_id: null,
          sender_display_name: null,
        }),
      ),
      message(THREAD, 9, -3_001),
      message(THREAD, 10, -3_000),
      message(
        THREAD,
        11,
        -2_500,
        outbound({
          kind: 'system',
          system_code: 'closed',
          system_vars: {},
          sent_by_admin_id: null,
          sender_display_name: null,
        }),
      ),
      message(THREAD, 12, -2_000, { kind: 'topic', topic: 'coupon' }),
      message(THREAD, 13, -1_000, outbound()),
      message(THREAD, 14, -1_000),
      message(THREAD, 15, -500),
      message(THREAD, 16, 0, outbound()),
      // Another member's thread, in the same time range.
      message(OTHER_THREAD, 101, -9_500),
      message(OTHER_THREAD, 102, -1_500, outbound()),
      message(OTHER_THREAD, 103, 0),
    ];
    await messagesCollection().insertMany(rows);
  }

  const cursorOfRow = (n: number, offsetMs: number) =>
    encodeSupportCursor(at(offsetMs), messageId(n));

  const getMessages = (query = ''): RecordedRequest => ({
    method: 'GET',
    path: `${SEND_PATH}${query}`,
  });
  const postMessage = (body: unknown): RecordedRequest => ({
    method: 'POST',
    path: SEND_PATH,
    body,
  });
  const postRead = (through: string): RecordedRequest => ({
    method: 'POST',
    path: READ_PATH,
    body: { through },
  });
  const getHome = (query = '?locale=en'): RecordedRequest => ({
    method: 'GET',
    path: `/support/chat${query}`,
  });
  const text = (n: number, body: string) => ({
    client_message_id: clientId(n),
    kind: 'text',
    body,
  });

  /** A rejection a step injects where the store would fail. */
  const storeError = (what: string) => new Error(`the ${what} is down`);

  /** `find().sort().limit().lean()` whose `lean` rejects: the read fails. */
  function failNextFind(model: Model<never>, error: Error): void {
    spies.push(
      jest.spyOn(model, 'find').mockImplementationOnce((() => {
        const chain = {
          sort: () => chain,
          limit: () => chain,
          lean: () => Promise.reject(error),
        };
        return chain;
      }) as never),
    );
  }

  /** `findOne().lean()` whose `lean` rejects. */
  function failNextFindOne(model: Model<never>, error: Error): void {
    spies.push(
      jest.spyOn(model, 'findOne').mockImplementationOnce((() => ({
        lean: () => Promise.reject(error),
      })) as never),
    );
  }

  /** `countDocuments` whose promise rejects: the count fails. */
  function failNextCount(model: Model<never>, error: Error): void {
    spies.push(
      jest
        .spyOn(model, 'countDocuments')
        .mockImplementationOnce((() => Promise.reject(error)) as never),
    );
  }

  /**
   * Runs `run` while the server itself refuses, with code 121 (not a duplicate
   * key), every write to `collection` whose result fails `validator`: a store
   * failure of exactly one write, whatever code sends it, so the same step
   * replays on the code after a move. The collection writes freely again
   * afterwards.
   */
  async function whileRefusing<T>(
    collection: string,
    validator: Row,
    run: () => Promise<T>,
  ): Promise<T> {
    await conn().db!.command({
      collMod: collection,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    try {
      return await run();
    } finally {
      await conn().db!.command({
        collMod: collection,
        validator: {},
        validationLevel: 'off',
      });
    }
  }

  /**
   * Rejects the thread `updateOne` whose update is only a `$max`: the bump an
   * auto-reply makes after it is stored. The status writes and the ack claim
   * carry a `$set` and run as usual.
   */
  function failTheThreadBump(error: Error): void {
    const model = threadModel() as unknown as {
      updateOne: (...args: unknown[]) => unknown;
    };
    const original = model.updateOne.bind(model);
    spies.push(
      jest.spyOn(model, 'updateOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        const update = args[1] as Row;
        return Object.keys(update).join() === '$max'
          ? Promise.reject(error)
          : original(...args);
      }) as never),
    );
  }

  /** Runs `action` after the member's thread is read or made, before the insert. */
  function afterThreadOpens(action: () => Promise<void>): void {
    const original = SupportInboxService.prototype.getOrCreateMemberThread;
    spies.push(
      jest
        .spyOn(SupportInboxService.prototype, 'getOrCreateMemberThread')
        .mockImplementationOnce(async function (
          this: SupportInboxService,
          userId: string,
          now: Date,
        ) {
          const thread = await original.call(this, userId, now);
          await action();
          return thread;
        }),
    );
  }

  /** Wraps the next `create` of a message: `wrap` gets the real one to run. */
  function aroundNextCreate(
    wrap: (create: () => Promise<unknown>) => Promise<unknown>,
  ): void {
    const model = messageModel() as unknown as {
      create: (...args: unknown[]) => Promise<unknown>;
    };
    const original = model.create.bind(model);
    spies.push(
      jest
        .spyOn(model, 'create')
        .mockImplementationOnce(((...args: unknown[]) =>
          wrap(() => original(...args))) as never),
    );
  }

  /** The row another request would have stored first under the same key. */
  const competitor = (member: string, n: number, body: string): Row =>
    message(THREAD, 900 + n, -1_000, {
      provider_message_id: providerId(member, n),
      body,
      createdAt: at(-1_000),
    });

  // ---- GET /support/chat/messages ----------------------------------------

  it('01-list-flag-off', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '0';
    await replay('01-list-flag-off', getMessages());
  });

  it('02-list-both-cursors', async () => {
    await seedWorld();
    await replay(
      '02-list-both-cursors',
      getMessages(
        `?before=${cursorOfRow(8, -4_000)}&after=${cursorOfRow(8, -4_000)}`,
      ),
    );
  });

  it('03-list-bad-cursor', async () => {
    await seedWorld();
    await replay('03-list-bad-cursor', getMessages('?before=not-a-cursor!'));
  });

  it('04-list-limit-zero', async () => {
    await seedWorld();
    await replay('04-list-limit-zero', getMessages('?limit=0'));
  });

  it('05-list-no-thread', async () => {
    await seedWorld();
    actor.sub = NEW_MEMBER;
    await replay('05-list-no-thread', getMessages('?locale=en'));
  });

  it('06-list-owner-mismatch', async () => {
    await seedWorld();
    await seedThread(NEW_MEMBER, 7, { gogocash_user_id: oid(OTHER_MEMBER) });
    actor.sub = NEW_MEMBER;
    await replay('06-list-owner-mismatch', getMessages('?locale=en'));
  });

  it('07-list-newest-page', async () => {
    await seedWorld();
    await replay('07-list-newest-page', getMessages('?limit=4&locale=en'));
  });

  it('08-list-default-limit-reads-one-more', async () => {
    await seedThread(MEMBER, THREAD);
    await messagesCollection().insertMany(
      Array.from({ length: 32 }, (_, index) =>
        message(
          THREAD,
          index + 1,
          -40_000 + index * 1_000,
          index % 2 === 0 ? {} : outbound(),
        ),
      ),
    );
    await replay(
      '08-list-default-limit-reads-one-more',
      getMessages('?locale=en'),
    );
  });

  it('09-list-before-page', async () => {
    await seedWorld();
    await replay(
      '09-list-before-page',
      getMessages(`?before=${cursorOfRow(12, -2_000)}&limit=3&locale=en`),
    );
  });

  it('10-list-before-the-same-millisecond', async () => {
    await seedWorld();
    await replay(
      '10-list-before-the-same-millisecond',
      getMessages(`?before=${cursorOfRow(14, -1_000)}&limit=2&locale=en`),
    );
  });

  it('11-list-before-the-oldest', async () => {
    await seedWorld();
    await replay(
      '11-list-before-the-oldest',
      getMessages(`?before=${cursorOfRow(3, -8_000)}&limit=5&locale=en`),
    );
  });

  it('12-list-after-nothing-newer', async () => {
    await seedWorld();
    const after = cursorOfRow(16, 0);
    await replay(
      '12-list-after-nothing-newer',
      getMessages(`?after=${after}&locale=en`),
    );
  });

  it('13-list-after-newer-with-overlap', async () => {
    await seedWorld();
    await replay(
      '13-list-after-newer-with-overlap',
      getMessages(`?after=${cursorOfRow(14, -1_000)}&locale=en`),
    );
  });

  it('14-list-after-each-read-has-its-own-limit', async () => {
    await seedWorld();
    await replay(
      '14-list-after-each-read-has-its-own-limit',
      getMessages(`?after=${cursorOfRow(4, -8_000)}&limit=2&locale=en`),
    );
  });

  it('15-list-user-locale', async () => {
    await seedWorld();
    await conn()
      .model(User.name)
      .collection.insertOne({
        _id: oid(MEMBER),
        id_firebase: 'recorded-member',
        locale: 'th',
        market: 'TH',
      });
    await replay('15-list-user-locale', getMessages('?limit=10'));
  });

  it('16-list-locale-thai', async () => {
    await seedWorld();
    await replay('16-list-locale-thai', getMessages('?limit=10&locale=th'));
  });

  it('17-list-the-message-store-is-down', async () => {
    await seedWorld();
    failNextFind(messageModel() as Model<never>, storeError('message store'));
    await replay(
      '17-list-the-message-store-is-down',
      getMessages('?locale=en'),
    );
  });

  it('18-list-after-the-first-read-fails', async () => {
    await seedWorld();
    failNextFind(messageModel() as Model<never>, storeError('message store'));
    await replay(
      '18-list-after-the-first-read-fails',
      getMessages(`?after=${cursorOfRow(14, -1_000)}&locale=en`),
    );
  });

  it('19-list-the-thread-read-fails', async () => {
    await seedWorld();
    failNextFindOne(threadModel() as Model<never>, storeError('thread store'));
    await replay('19-list-the-thread-read-fails', getMessages('?locale=en'));
  });

  // ---- POST /support/chat/messages ---------------------------------------

  it('20-send-bad-client-id', async () => {
    await seedWorld();
    await replay(
      '20-send-bad-client-id',
      postMessage({
        client_message_id: 'not-a-uuid',
        kind: 'text',
        body: 'Hi',
      }),
    );
  });

  it('21-send-kind-mismatch', async () => {
    await seedWorld();
    await replay(
      '21-send-kind-mismatch',
      postMessage({ client_message_id: clientId(21), kind: 'topic' }),
    );
  });

  it('22-send-empty-text', async () => {
    await seedWorld();
    await replay('22-send-empty-text', postMessage(text(22, '  \n  ')));
  });

  it('23-send-text-too-long', async () => {
    await seedWorld();
    await replay(
      '23-send-text-too-long',
      postMessage(text(23, 'x'.repeat(2001))),
    );
  });

  it('24-send-attachments-are-off', async () => {
    await seedWorld();
    await replay(
      '24-send-attachments-are-off',
      postMessage({ ...text(24, 'Hi'), attachment_ids: ['abc'] }),
    );
  });

  it('25-send-opens-the-first-thread', async () => {
    actor.sub = NEW_MEMBER;
    sortThreadKeys = true;
    await replay(
      '25-send-opens-the-first-thread',
      postMessage(text(25, 'Where is my cashback from order 7731?')),
    );
  });

  it('26-send-into-the-existing-thread', async () => {
    await seedWorld();
    await replay(
      '26-send-into-the-existing-thread',
      postMessage(text(26, 'Still waiting on my cashback.')),
    );
  });

  it('27-send-the-same-request-again-replays', async () => {
    await seedWorld();
    await messagesCollection().insertOne(
      message(THREAD, 300, -2_000, {
        provider_message_id: providerId(MEMBER, 27),
        body: 'Replay me',
      }),
    );
    await replay(
      '27-send-the-same-request-again-replays',
      postMessage(text(27, 'Replay me')),
    );
  });

  it('28-send-key-reused-with-other-text', async () => {
    await seedWorld();
    await messagesCollection().insertOne(
      message(THREAD, 300, -2_000, {
        provider_message_id: providerId(MEMBER, 28),
        body: 'The first words',
      }),
    );
    await replay(
      '28-send-key-reused-with-other-text',
      postMessage(text(28, 'Different words')),
    );
  });

  it('29-send-key-reused-with-another-kind', async () => {
    await seedWorld();
    await messagesCollection().insertOne(
      message(THREAD, 300, -2_000, {
        provider_message_id: providerId(MEMBER, 29),
        body: 'Topic: Coupon',
        kind: 'topic',
        topic: 'coupon',
      }),
    );
    await replay(
      '29-send-key-reused-with-another-kind',
      postMessage(text(29, 'Topic: Coupon')),
    );
  });

  it('30-send-key-held-by-another-thread', async () => {
    await seedWorld();
    await messagesCollection().insertOne(
      message(OTHER_THREAD, 300, -2_000, {
        provider_message_id: providerId(MEMBER, 30),
        body: 'Held elsewhere',
      }),
    );
    await replay(
      '30-send-key-held-by-another-thread',
      postMessage(text(30, 'Held elsewhere')),
    );
  });

  it('31-send-key-held-by-an-outbound-row', async () => {
    await seedWorld();
    await messagesCollection().insertOne(
      message(
        THREAD,
        300,
        -2_000,
        outbound({
          provider_message_id: providerId(MEMBER, 31),
          body: 'Held by staff',
        }),
      ),
    );
    await replay(
      '31-send-key-held-by-an-outbound-row',
      postMessage(text(31, 'Held by staff')),
    );
  });

  it('32-send-a-topic', async () => {
    await seedWorld();
    await replay(
      '32-send-a-topic',
      postMessage({
        client_message_id: clientId(32),
        kind: 'topic',
        topic: 'withdrawal',
      }),
    );
  });

  it('33-send-the-coupon-topic', async () => {
    await seedWorld();
    await replay(
      '33-send-the-coupon-topic',
      postMessage({
        client_message_id: clientId(33),
        kind: 'topic',
        topic: 'coupon',
      }),
    );
  });

  it('34-send-a-missing-order-context', async () => {
    await seedWorld();
    await conn()
      .model(MissionOrder.name)
      .collection.insertMany([
        {
          _id: oid(itemId(1)),
          user_id: oid(MEMBER),
          status: 'under_review',
          currency: 'THB',
          purchase_date: at(-2 * DAY_MS),
          offer_snapshot: { name: 'Synthetic Shop' },
          createdAt: at(-DAY_MS),
        },
      ]);
    await replay(
      '34-send-a-missing-order-context',
      postMessage({
        client_message_id: clientId(34),
        kind: 'context',
        context: { type: 'missing_order', ref_id: itemId(1) },
      }),
    );
  });

  it('35-send-a-withdrawal-context', async () => {
    await seedWorld();
    await conn()
      .model(Withdraw.name)
      .collection.insertOne({
        _id: oid(itemId(2)),
        user_id: oid(MEMBER),
        status: 'paid',
        currency: 'THB',
        createdAt: at(-3 * DAY_MS),
      });
    await replay(
      '35-send-a-withdrawal-context',
      postMessage({
        client_message_id: clientId(35),
        kind: 'context',
        context: { type: 'withdrawal', ref_id: itemId(2) },
      }),
    );
  });

  it('36-send-a-context-of-another-member', async () => {
    await seedWorld();
    await conn()
      .model(MissionOrder.name)
      .collection.insertOne({
        _id: oid(itemId(3)),
        user_id: oid(OTHER_MEMBER),
        status: 'approved',
        currency: 'THB',
        createdAt: at(-DAY_MS),
      });
    await replay(
      '36-send-a-context-of-another-member',
      postMessage({
        client_message_id: clientId(36),
        kind: 'context',
        context: { type: 'missing_order', ref_id: itemId(3) },
      }),
    );
  });

  it('37-send-i-still-need-help', async () => {
    await seedWorld();
    await replay(
      '37-send-i-still-need-help',
      postMessage({
        client_message_id: clientId(37),
        kind: 'self_serve_outcome',
        outcome: 'need_help',
      }),
    );
  });

  it('38-send-that-answers-it-closes-the-thread', async () => {
    await seedWorld();
    await replay(
      '38-send-that-answers-it-closes-the-thread',
      postMessage({
        client_message_id: clientId(38),
        kind: 'self_serve_outcome',
        outcome: 'helped',
      }),
    );
  });

  it('39-send-refused-while-the-chat-is-blocked', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      {
        $set: {
          support_block: {
            reason: 'Synthetic block reason',
            at: at(-DAY_MS),
            by_admin_id: 'admin-7',
            by_label: 'Synthetic Agent',
          },
        },
      },
    );
    await replay(
      '39-send-refused-while-the-chat-is-blocked',
      postMessage(text(39, 'Hello?')),
    );
  });

  it('40-send-refused-while-the-chat-is-muted', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: { support_blocked_until: at(3_600_000) } },
    );
    await replay(
      '40-send-refused-while-the-chat-is-muted',
      postMessage(text(40, 'Hello?')),
    );
  });

  it('41-send-the-daily-cap-is-reached', async () => {
    await seedThread(MEMBER, THREAD);
    await messagesCollection().insertMany(
      Array.from({ length: 200 }, (_, index) =>
        message(THREAD, index + 1, -DAY_MS + 60_000 + index * 1_000),
      ),
    );
    await replay(
      '41-send-the-daily-cap-is-reached',
      postMessage(text(41, 'One more')),
    );
  });

  it('42-send-one-under-the-daily-cap', async () => {
    await seedThread(MEMBER, THREAD);
    await messagesCollection().insertMany([
      ...Array.from({ length: 199 }, (_, index) =>
        message(THREAD, index + 1, -DAY_MS + 60_000 + index * 1_000),
      ),
      // Not counted: older than a day, and staff rows.
      message(THREAD, 500, -DAY_MS - 1_000),
      message(THREAD, 501, -1_000, outbound()),
    ]);
    await replay(
      '42-send-one-under-the-daily-cap',
      postMessage(text(42, 'The last one')),
    );
  });

  it('43-send-a-concurrent-request-won-the-insert-and-it-replays', async () => {
    await seedWorld();
    afterThreadOpens(() =>
      asAnotherRequest(async () => {
        await messagesCollection().insertOne(
          competitor(MEMBER, 43, 'Same words'),
        );
      }),
    );
    await replay(
      '43-send-a-concurrent-request-won-the-insert-and-it-replays',
      postMessage(text(43, 'Same words')),
    );
  });

  it('44-send-a-concurrent-request-won-with-other-text', async () => {
    await seedWorld();
    afterThreadOpens(() =>
      asAnotherRequest(async () => {
        await messagesCollection().insertOne(
          competitor(MEMBER, 44, 'The other words'),
        );
      }),
    );
    await replay(
      '44-send-a-concurrent-request-won-with-other-text',
      postMessage(text(44, 'These words')),
    );
  });

  it('45-send-the-duplicate-winner-is-gone', async () => {
    await seedWorld();
    afterThreadOpens(() =>
      asAnotherRequest(async () => {
        await messagesCollection().insertOne(
          competitor(MEMBER, 45, 'Gone again'),
        );
      }),
    );
    aroundNextCreate(async (create) => {
      try {
        return await create();
      } catch (error) {
        await asAnotherRequest(async () => {
          await messagesCollection().deleteOne({
            provider_message_id: providerId(MEMBER, 45),
          });
        });
        throw error;
      }
    });
    await replay(
      '45-send-the-duplicate-winner-is-gone',
      postMessage(text(45, 'Gone again')),
    );
  });

  it('46-send-the-insert-fails-for-another-reason', async () => {
    await seedWorld();
    const error = storeError('message store');
    aroundNextCreate(() => Promise.reject(error));
    await replay(
      '46-send-the-insert-fails-for-another-reason',
      postMessage(text(46, 'Will not be stored')),
    );
  });

  it('47-send-the-first-read-fails', async () => {
    await seedWorld();
    failNextFindOne(
      messageModel() as Model<never>,
      storeError('message store'),
    );
    await replay(
      '47-send-the-first-read-fails',
      postMessage(text(47, 'Nothing is written')),
    );
  });

  it('48-send-the-thread-was-erased-under-the-insert', async () => {
    await seedWorld();
    aroundNextCreate(async (create) => {
      const created = await create();
      await asAnotherRequest(async () => {
        await threadsCollection().deleteOne({ _id: oid(threadId(THREAD)) });
      });
      return created;
    });
    await replay(
      '48-send-the-thread-was-erased-under-the-insert',
      postMessage(text(48, 'Erased before it landed')),
    );
  });

  it('49-send-the-thread-was-erased-and-the-delete-fails', async () => {
    await seedWorld();
    aroundNextCreate(async (create) => {
      const created = await create();
      await asAnotherRequest(async () => {
        await threadsCollection().deleteOne({ _id: oid(threadId(THREAD)) });
      });
      return created;
    });
    spies.push(
      jest
        .spyOn(messageModel(), 'deleteOne')
        .mockImplementationOnce((() =>
          Promise.reject(storeError('message store'))) as never),
    );
    await replay(
      '49-send-the-thread-was-erased-and-the-delete-fails',
      postMessage(text(49, 'Erased and stuck')),
    );
  });

  // ---- POST /support/chat/messages: the thread, the cap, the status --------
  // #6468 Part 5. The calls that read the member's thread, count the unread
  // and the day's messages, set the thread's status after a send, and write the
  // auto-replies. Each store failure is one write or read failing alone.

  /** A thread a person on staff closed, with the fields the close leaves. */
  const closeTheThread = () =>
    threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      {
        $set: {
          status: 'closed',
          closed_at: at(-DAY_MS),
          closed_by_admin_id: 'admin-7',
          resolved_via: 'admin',
        },
      },
    );
  const setThread = (over: Row) =>
    threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: over },
    );
  const sendTopic = (n: number) =>
    postMessage({
      client_message_id: clientId(n),
      kind: 'topic',
      topic: 'withdrawal',
    });
  const sendOutcome = (n: number, outcome: 'helped' | 'need_help') =>
    postMessage({
      client_message_id: clientId(n),
      kind: 'self_serve_outcome',
      outcome,
    });
  /** The quiet time after an ack before the next one: 12 hours. */
  const ACK_WINDOW_MS = 12 * 60 * 60 * 1000;

  it('50-send-the-daily-cap-count-fails', async () => {
    await seedWorld();
    failNextCount(messageModel() as Model<never>, storeError('message store'));
    await replay(
      '50-send-the-daily-cap-count-fails',
      postMessage(text(50, 'Nothing is written')),
    );
  });

  it('51-send-the-daily-cap-counts-a-message-exactly-a-day-old', async () => {
    await seedThread(MEMBER, THREAD);
    await messagesCollection().insertMany([
      ...Array.from({ length: 199 }, (_, index) =>
        message(THREAD, index + 1, -DAY_MS + 60_000 + index * 1_000),
      ),
      // Exactly a day old, so inside the window: the 200th.
      message(THREAD, 500, -DAY_MS),
    ]);
    await replay(
      '51-send-the-daily-cap-counts-a-message-exactly-a-day-old',
      postMessage(text(51, 'One too many')),
    );
  });

  it('52-send-text-reopens-a-closed-thread', async () => {
    await seedWorld();
    await closeTheThread();
    await replay(
      '52-send-text-reopens-a-closed-thread',
      postMessage(text(52, 'It is still not fixed.')),
    );
  });

  it('53-send-a-topic-into-a-closed-thread-reopens-it-as-self-serve', async () => {
    await seedWorld();
    await closeTheThread();
    await replay(
      '53-send-a-topic-into-a-closed-thread-reopens-it-as-self-serve',
      sendTopic(53),
    );
  });

  it('54-send-that-answers-it-into-a-closed-thread-changes-nothing', async () => {
    await seedWorld();
    await closeTheThread();
    await replay(
      '54-send-that-answers-it-into-a-closed-thread-changes-nothing',
      sendOutcome(54, 'helped'),
    );
  });

  it('55-send-the-open-write-fails', async () => {
    await seedWorld();
    await closeTheThread();
    await whileRefusing(THREADS, { status: { $ne: 'open' } }, () =>
      replay(
        '55-send-the-open-write-fails',
        postMessage(text(55, 'Stored, then refused')),
      ),
    );
  });

  it('56-send-the-close-write-fails', async () => {
    await seedWorld();
    await whileRefusing(THREADS, { status: { $ne: 'closed' } }, () =>
      replay('56-send-the-close-write-fails', sendOutcome(56, 'helped')),
    );
  });

  it('57-send-the-self-serve-write-fails', async () => {
    await seedWorld();
    await closeTheThread();
    await whileRefusing(THREADS, { status: { $ne: 'self_serve' } }, () =>
      replay('57-send-the-self-serve-write-fails', sendTopic(57)),
    );
  });

  it('58-send-the-stamp-fails', async () => {
    await seedWorld();
    await whileRefusing(THREADS, { last_inbound_at: { $ne: NOW } }, () =>
      replay(
        '58-send-the-stamp-fails',
        postMessage(text(58, 'Stored, then not stamped')),
      ),
    );
  });

  it('59-send-no-second-ack-inside-the-window', async () => {
    await seedWorld();
    await setThread({ last_auto_ack_at: at(-3_600_000) });
    await replay(
      '59-send-no-second-ack-inside-the-window',
      postMessage(text(59, 'Anyone there?')),
    );
  });

  it('90-send-an-ack-exactly-at-the-cutoff-is-not-claimed', async () => {
    await seedWorld();
    await setThread({ last_auto_ack_at: at(-ACK_WINDOW_MS) });
    await replay(
      '90-send-an-ack-exactly-at-the-cutoff-is-not-claimed',
      postMessage(text(90, 'Anyone there?')),
    );
  });

  it('91-send-an-ack-a-millisecond-before-the-cutoff-is-claimed', async () => {
    await seedWorld();
    await setThread({ last_auto_ack_at: at(-ACK_WINDOW_MS - 1) });
    await replay(
      '91-send-an-ack-a-millisecond-before-the-cutoff-is-claimed',
      postMessage(text(91, 'Anyone there?')),
    );
  });

  it('92-send-the-ack-claim-fails', async () => {
    await seedWorld();
    await whileRefusing(THREADS, { last_auto_ack_at: { $ne: NOW } }, () =>
      replay(
        '92-send-the-ack-claim-fails',
        postMessage(text(92, 'Is anyone there?')),
      ),
    );
  });

  it('93-send-the-ack-insert-fails', async () => {
    await seedWorld();
    await whileRefusing(MESSAGES, { kind: { $ne: 'auto_reply' } }, () =>
      replay(
        '93-send-the-ack-insert-fails',
        postMessage(text(93, 'Hello again')),
      ),
    );
  });

  it('94-send-the-ack-is-already-stored', async () => {
    await seedWorld();
    // The ack's key is `auto:ack:<the message just stored>`: another request
    // writes it between the member's insert and the ack's.
    aroundNextCreate(async (create) => {
      const created = (await create()) as { _id: Types.ObjectId };
      await asAnotherRequest(async () => {
        await messagesCollection().insertOne(
          message(
            THREAD,
            950,
            -500,
            outbound({
              provider_message_id: `auto:ack:${String(created._id)}`,
              body: 'An ack stored first',
              kind: 'auto_reply',
              system_code: 'ack',
              system_vars: {},
              sent_by_admin_id: null,
              sender_display_name: null,
            }),
          ),
        );
      });
      return created;
    });
    await replay(
      '94-send-the-ack-is-already-stored',
      postMessage(text(94, 'Hello once more')),
    );
  });

  it('95-send-the-ack-thread-bump-fails', async () => {
    await seedWorld();
    failTheThreadBump(storeError('thread store'));
    await replay(
      '95-send-the-ack-thread-bump-fails',
      postMessage(text(95, 'Hello, any news?')),
    );
  });

  // Rows from before the fields existed, and values a legacy writer stored in
  // another type. The move must read each one as the service always did.

  it('77-send-into-a-legacy-thread-with-no-times-and-no-version', async () => {
    // No `__v`, no `last_message_at`, no `retain_until`, no read position and
    // no ack time: each stamp and the ack claim meet a missing field.
    await threadsCollection().insertOne({
      _id: oid(threadId(THREAD)),
      channel: 'in_app',
      channel_user_id: MEMBER,
      gogocash_user_id: oid(MEMBER),
      status: 'open',
      last_inbound_at: at(-60_000),
      createdAt: at(-3_600_000),
      updatedAt: at(-3_600_000),
    });
    await replay(
      '77-send-into-a-legacy-thread-with-no-times-and-no-version',
      postMessage(text(77, 'Is this thread still mine?')),
    );
  });

  it('96-send-refused-while-the-block-is-an-empty-object', async () => {
    await seedWorld();
    await setThread({ support_block: {} });
    await replay(
      '96-send-refused-while-the-block-is-an-empty-object',
      postMessage(text(96, 'Hello?')),
    );
  });

  it('97-send-the-thread-read-fails', async () => {
    await seedWorld();
    failNextFindOne(threadModel() as Model<never>, storeError('thread store'));
    await replay(
      '97-send-the-thread-read-fails',
      postMessage(text(97, 'Nothing is written')),
    );
  });

  // ---- POST /support/chat/read -------------------------------------------

  /** A thread whose read position is `(offsetMs, row)`, or none. */
  const readAt = (position: [number, number | null] | null): Row =>
    position
      ? {
          member_last_read_at: at(position[0]),
          member_last_read_id:
            position[1] === null ? null : oid(messageId(position[1])),
        }
      : {};

  const threadRead = async () =>
    (await threadsCollection().findOne({ _id: oid(threadId(THREAD)) })) as Row;

  it('60-read-a-bad-cursor', async () => {
    await seedWorld();
    await replay('60-read-a-bad-cursor', postRead('nope'));
  });

  it('61-read-with-no-thread', async () => {
    await seedWorld();
    actor.sub = NEW_MEMBER;
    await replay('61-read-with-no-thread', postRead(cursorOfRow(14, -1_000)));
  });

  it('62-read-the-first-position', async () => {
    await seedWorld();
    await replay(
      '62-read-the-first-position',
      postRead(cursorOfRow(14, -1_000)),
    );
    expect((await threadRead()).member_last_read_at).toEqual(at(-1_000));
  });

  it('63-read-a-thread-that-never-had-a-position', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $unset: { member_last_read_at: '', member_last_read_id: '' } },
    );
    await replay(
      '63-read-a-thread-that-never-had-a-position',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('64-read-a-later-millisecond', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-5_000, 7]) },
    );
    await replay(
      '64-read-a-later-millisecond',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('65-read-a-later-id-in-the-same-millisecond', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, 13]) },
    );
    await replay(
      '65-read-a-later-id-in-the-same-millisecond',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('66-read-a-smaller-id-in-the-same-millisecond-moves-nothing', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, 14]) },
    );
    await replay(
      '66-read-a-smaller-id-in-the-same-millisecond-moves-nothing',
      postRead(cursorOfRow(13, -1_000)),
    );
  });

  it('67-read-an-earlier-position-moves-nothing', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-500, 15]) },
    );
    await replay(
      '67-read-an-earlier-position-moves-nothing',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('68-read-the-same-position-again-moves-nothing', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, 14]) },
    );
    await replay(
      '68-read-the-same-position-again-moves-nothing',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('69-read-a-future-cursor-is-clamped-to-now', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, 14]) },
    );
    await replay(
      '69-read-a-future-cursor-is-clamped-to-now',
      postRead(cursorOfRow(16, 3_600_000)),
    );
  });

  it('70-read-a-clamped-cursor-after-a-position-at-now', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([0, 16]) },
    );
    await replay(
      '70-read-a-clamped-cursor-after-a-position-at-now',
      postRead(cursorOfRow(16, 3_600_000)),
    );
  });

  it('71-read-a-null-id-already-covers-the-millisecond', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, null]) },
    );
    await replay(
      '71-read-a-null-id-already-covers-the-millisecond',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('72-read-never-moves-another-members-thread', async () => {
    await seedWorld();
    await replay(
      '72-read-never-moves-another-members-thread',
      postRead(cursorOfRow(14, -1_000)),
    );
    const other = (await threadsCollection().findOne({
      _id: oid(threadId(OTHER_THREAD)),
    })) as Row;
    expect(other.member_last_read_at).toBeNull();
  });

  it('73-read-the-first-write-fails', async () => {
    await seedWorld();
    spies.push(
      jest
        .spyOn(threadModel(), 'updateOne')
        .mockImplementationOnce((() =>
          Promise.reject(storeError('thread store'))) as never),
    );
    await replay(
      '73-read-the-first-write-fails',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('74-read-the-second-write-fails', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-1_000, 13]) },
    );
    const model = threadModel() as unknown as {
      updateOne: (...args: unknown[]) => unknown;
    };
    const original = model.updateOne.bind(model);
    let calls = 0;
    spies.push(
      jest.spyOn(model, 'updateOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        calls += 1;
        return calls === 2
          ? Promise.reject(storeError('thread store'))
          : original(...args);
      }) as never),
    );
    await replay(
      '74-read-the-second-write-fails',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  it('75-read-the-thread-read-fails', async () => {
    await seedWorld();
    failNextFindOne(threadModel() as Model<never>, storeError('thread store'));
    await replay(
      '75-read-the-thread-read-fails',
      postRead(cursorOfRow(14, -1_000)),
    );
  });

  // ---- GET /support/chat -------------------------------------------------

  it('80-home-has-no-thread', async () => {
    await seedWorld();
    actor.sub = NEW_MEMBER;
    await replay('80-home-has-no-thread', getHome());
  });

  it('81-home-counts-what-is-unread', async () => {
    await seedWorld();
    await threadsCollection().updateOne(
      { _id: oid(threadId(THREAD)) },
      { $set: readAt([-6_000, 6]) },
    );
    await replay('81-home-counts-what-is-unread', getHome());
  });

  it('82-home-answers-304-for-the-same-tag', async () => {
    await seedWorld();
    const first = await request(server())
      .get(getHome().path)
      .set('Accept', 'application/json');
    await replay('82-home-answers-304-for-the-same-tag', {
      ...getHome(),
      headers: { 'If-None-Match': String(first.headers.etag) },
    });
  });

  it('83-home-unread-stops-at-99', async () => {
    await seedThread(MEMBER, THREAD);
    await messagesCollection().insertMany(
      Array.from({ length: 101 }, (_, index) =>
        message(THREAD, index + 1, -DAY_MS + index * 1_000, outbound()),
      ),
    );
    await replay('83-home-unread-stops-at-99', getHome());
  });

  it('84-home-the-thread-read-fails', async () => {
    await seedWorld();
    failNextFindOne(threadModel() as Model<never>, storeError('thread store'));
    await replay('84-home-the-thread-read-fails', getHome());
  });

  it('85-home-a-line-thread-is-not-the-members', async () => {
    // The same user id under another channel: not the member's in-app thread.
    await seedThread(MEMBER, 9, { channel: 'line_oa' });
    await seedThread(OTHER_MEMBER, OTHER_THREAD);
    await replay('85-home-a-line-thread-is-not-the-members', getHome());
  });

  it('86-home-a-thread-with-no-owner', async () => {
    await seedThread(MEMBER, THREAD, { gogocash_user_id: null });
    await replay('86-home-a-thread-with-no-owner', getHome());
  });

  it('87-home-unread-after-a-time-only-position', async () => {
    await seedWorld();
    await setThread(readAt([-6_000, null]));
    await replay('87-home-unread-after-a-time-only-position', getHome());
  });

  it('89-home-a-read-position-whose-id-is-stored-as-text', async () => {
    // Not an ObjectId, so only the time of the position counts.
    await seedWorld();
    await setThread({
      member_last_read_at: at(-6_000),
      member_last_read_id: messageId(6),
    });
    await replay(
      '89-home-a-read-position-whose-id-is-stored-as-text',
      getHome(),
    );
  });

  it('98-home-an-owner-stored-as-text', async () => {
    await seedWorld();
    await setThread({ gogocash_user_id: MEMBER });
    await replay('98-home-an-owner-stored-as-text', getHome());
  });

  it('88-home-the-unread-count-fails', async () => {
    await seedWorld();
    failNextCount(messageModel() as Model<never>, storeError('message store'));
    await replay('88-home-the-unread-count-fails', getHome());
  });
});
