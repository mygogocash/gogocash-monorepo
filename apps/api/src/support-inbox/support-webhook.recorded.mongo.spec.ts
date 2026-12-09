import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';

import {
  Logger,
  Module,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection } from 'mongoose';

import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import {
  callLog,
  recordedResponses,
  type EffectSource,
  type RecordedRequest,
} from '../test-support/recorded-response';
import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  bootProgress,
  tearDownRecordedApp,
  withBootBudget,
  type BootProgress,
} from '../test-support/recorded-boot';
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
import { SupportWebhookController } from './support-webhook.controller';

/**
 * #6468 Part 6. The three webhook routes (`POST /webhooks/line-messaging`,
 * `GET` and `POST /webhooks/facebook-messenger`), recorded on the code before
 * the LINE auto-ack's six calls move: status, headers, body, every Nest log
 * line, the rows each step changed in both support collections, every driver
 * command against the support collections and `users`, whole and in the order
 * its keys were sent, and every call the auto-ack makes to LINE. Recorded
 * once, then left unchanged.
 *
 * Signed as the providers sign. The channel secret, the app secret and the
 * verify token are made up here (hashed from a phrase at run time, so no
 * secret-shaped literal sits in the file) and never a real one; each body is
 * signed over the exact bytes the request carries (`JSON.stringify`, which is
 * what the HTTP client sends), with the same HMAC the service checks.
 *
 * A thin module: the webhook controller, the inbox service and the notes
 * service on the real models. The app is started here, not by
 * `useRecordedApp`, because the routes read `req.rawBody` and the shared
 * harness has no switch for Nest's `rawBody: true` (it may not be edited in a
 * move). The rest is the harness's own: the module on a real MongoDB, every
 * `Date` frozen at 15/11/2026 12:00 in Bangkok, the global pipe and filter of
 * main.ts, and `recordedResponses` to compare each answer with its file.
 *
 * LINE is never called: `fetch` is replaced for every step. A step that sends
 * nothing proves it by recording no call, and a call in a step that did not
 * expect one is recorded too, so that step stops matching its file. The reply
 * token and the channel token in a recorded call are made up too.
 *
 * Every step starts from empty support collections and seeds its own rows with
 * fixed ids, so a step does not depend on another and a recording can be made
 * again alone. The support indexes are built once, in `beforeAll`, outside any
 * recording. The ObjectId generator is pinned and reset before each step.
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
  controllers: [SupportWebhookController],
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
  ],
})
class SupportWebhookRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok, a Sunday: every Date in this spec reads it. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64c0', n);
const threadId = (n: number) => hexId('64c1', n);
const messageId = (n: number) => hexId('64c2', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';

const LINE_PATH = '/webhooks/line-messaging';
const FACEBOOK_PATH = '/webhooks/facebook-messenger';

/** Made up for this spec, from a phrase, at run time. Never a real secret. */
const madeUp = (phrase: string) =>
  createHash('sha256').update(`recorded ${phrase}, not real`).digest('hex');
const LINE_SECRET = madeUp('line channel signing key');
const OTHER_LINE_SECRET = madeUp('some other line signing key');
const FACEBOOK_SECRET = madeUp('messenger app signing key');
const OTHER_FACEBOOK_SECRET = madeUp('some other messenger signing key');
const FACEBOOK_VERIFY_TOKEN = madeUp('messenger verify token');
const LINE_TOKEN = 'test-token-not-real';

/** The text each inbound message of a step carries, as a member writes it. */
const MEMBER_TEXT = 'Hello, my order is missing';

/** What every step starts with. A step changes what it needs and no more. */
const BASE_ENV: Record<string, string | undefined> = {
  LINE_MESSAGING_CHANNEL_SECRET: LINE_SECRET,
  LINE_MESSAGING_CHANNEL_TOKEN: LINE_TOKEN,
  LINE_REPLY_ACK_ENABLED: undefined,
  FACEBOOK_MESSENGER_VERIFY_TOKEN: FACEBOOK_VERIFY_TOKEN,
  FACEBOOK_MESSENGER_APP_SECRET: FACEBOOK_SECRET,
  FACEBOOK_PAGE_ACCESS_TOKEN: undefined,
  SUPPORT_HOURS_JSON: undefined,
};

function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** The raw bytes the HTTP client sends for a JSON body. */
const bytesOf = (body: unknown) => Buffer.from(JSON.stringify(body));

const lineSignature = (body: unknown, secret = LINE_SECRET) =>
  createHmac('sha256', secret).update(bytesOf(body)).digest('base64');

const facebookSignature = (body: unknown, secret = FACEBOOK_SECRET) =>
  `sha256=${createHmac('sha256', secret).update(bytesOf(body)).digest('hex')}`;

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
 * dropped option is a different string. `stop` ends the listening, so a read
 * the other effect sources make after the request is not recorded, and `take`
 * hands over what was heard. While `muted` is set, a command is not recorded:
 * a hook that plays another request's part is not the service.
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
 * id is minted by the server and differs on every run. `removed` lists the
 * ids of threads a hook deleted during the step, which the store no longer
 * shows.
 */
function nameNewThread(
  connection: () => Connection,
  source: EffectSource,
  removed: () => readonly string[] = () => [],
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
      // A thread a hook removed during the step is no longer in the store.
      for (const id of removed()) text = text.split(id).join('<new thread>');
      return JSON.parse(text) as unknown;
    },
  };
}

type Row = Record<string, unknown>;

/**
 * What `inner` saw, with every key of every row in order. MongoDB lays out the
 * fields of a row an upsert creates in an order of its own, which changes from
 * run to run (#6765 L3). The replay compares objects without regard to key
 * order, so it stays green either way, but a second recording would differ in
 * its bytes. The exact order each write sent is in the recorded commands.
 */
function sortedKeys(inner: EffectSource): EffectSource {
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
    end: async () => sorted(await inner.end()),
  };
}

describeLocalMongo('support webhook routes, recorded (#6468)', () => {
  jest.setTimeout(120_000);

  let app: INestApplication | undefined;
  let started: Connection | undefined;
  /** What the boot has made so far, so a boot that ran out of time can be closed. */
  const handles: { app?: INestApplication; connection?: Connection } = {};
  let booting: Promise<void> | undefined;
  const conn = (): Connection => started!;
  const server = () => app!.getHttpServer();
  const savedEnv = new Map<string, string | undefined>();
  let hookRunning = false;
  /** Ids of the threads a step's hook deleted, so the recording can name them. */
  const removedThreadIds: string[] = [];
  const providerCalls = callLog();
  let providerAnswer: { ok: boolean; status: number } | Error = {
    ok: true,
    status: 200,
  };

  const collections = () => [
    THREADS,
    MESSAGES,
    conn().model(User.name).collection.name,
  ];
  const commandLog = exactCommandLog(conn, collections, () => hookRunning);
  const dir = path.join(__dirname, '../test-support/recorded/support-webhook');
  const replay = recordedResponses(server, dir, {
    // The order matters. `begin` runs in this order, so the command log starts
    // last, after the other sources have read their "before" rows. `end` runs
    // in this order too, so `stopCommands` ends the listening before any other
    // source reads its "after" rows.
    effects: {
      stopCommands: {
        begin: () => undefined,
        end: () => commandLog.stop(),
      },
      logs: nestLogLines(),
      provider: providerCalls.source,
      threads: sortedKeys(
        nameNewThread(
          conn,
          changedRowsIn(conn, THREADS, { omitInsertedId: true }),
          () => removedThreadIds,
        ),
      ),
      messages: nameNewThread(
        conn,
        changedRowsIn(conn, MESSAGES),
        () => removedThreadIds,
      ),
      commands: nameNewThread(
        conn,
        {
          begin: () => commandLog.start(),
          end: () => commandLog.take(),
        },
        () => removedThreadIds,
      ),
    },
  });

  /**
   * The boot, as `useRecordedApp` does it (one connection attempt, a name for
   * the phase it is in) but with `rawBody: true`, as main.ts has it: the routes
   * check the signature over the exact bytes, which Nest keeps on
   * `req.rawBody` for a JSON body.
   */
  async function boot(progress: BootProgress): Promise<void> {
    const database = `recorded_support_webhook_${process.pid}_${Date.now()}`;
    const compiled = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(localMongoDatabaseUri(baseMongoUri!, database), {
          monitorCommands: true,
          retryAttempts: 0,
          onConnectionCreate: (created: Connection) => {
            handles.connection = created;
            progress.enter('connect');
          },
          connectionFactory: (connected: Connection) => {
            progress.enter('module');
            return connected;
          },
        }),
        SupportWebhookRecordedModule,
      ],
    }).compile();
    const nest = compiled.createNestApplication({
      logger: false,
      rawBody: true,
    });
    handles.app = nest;
    nest.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    nest.useGlobalFilters(new SanitisedExceptionFilter());
    progress.enter('init');
    await nest.init();
    const connection = nest.get<Connection>(getConnectionToken());
    // Every collection exists before the first request.
    progress.enter('indexes');
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    // The inbox service builds the support indexes before its first write,
    // so no step carries the `createIndexes` commands.
    await nest.get(SupportInboxService).ensureSupportIndexes();
    app = nest;
    started = connection;
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries(BASE_ENV)) {
      savedEnv.set(key, process.env[key]);
      setEnv({ [key]: value });
    }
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
    const progress = bootProgress();
    booting = boot(progress);
    await withBootBudget(booting, RECORDED_BOOT_BUDGET_MS, progress);
  }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

  afterAll(
    () =>
      tearDownRecordedApp({
        booting,
        handles,
        booted: started !== undefined,
        restore: () => {
          jest.restoreAllMocks();
          jest.useRealTimers();
          for (const [key, value] of savedEnv) setEnv({ [key]: value });
        },
        unreplayed: replay.unreplayed,
        dir,
      }),
    RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  );

  const threadsCollection = () => conn().collection(THREADS);
  const messagesCollection = () => conn().collection(MESSAGES);
  const usersCollection = () =>
    conn().collection(conn().model(User.name).collection.name);
  const threadModel = () => conn().model(SupportThread.name);
  const userModel = () => conn().model(User.name);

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

  beforeEach(async () => {
    setEnv(BASE_ENV);
    providerAnswer = { ok: true, status: 200 };
    removedThreadIds.length = 0;
    // LINE is never called. A step that expects a call gets `providerAnswer`;
    // any other call is recorded too, so the step fails to match its file.
    spies.push(
      jest.spyOn(globalThis, 'fetch').mockImplementation((async (
        url: unknown,
        init?: { method?: string; headers?: unknown; body?: unknown },
      ) => {
        providerCalls.record(String(url), {
          method: init?.method,
          headers: init?.headers,
          body: JSON.parse(String(init?.body)) as unknown,
        });
        if (providerAnswer instanceof Error) throw providerAnswer;
        return { ok: providerAnswer.ok, status: providerAnswer.status };
      }) as never),
    );
    await threadsCollection().deleteMany({});
    await messagesCollection().deleteMany({});
    await usersCollection().deleteMany({});
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    spies.length = 0;
  });

  // ---- seeds ---------------------------------------------------------------

  const LINE_SENDER = (n: number) => `U-recorded-line-sender-${n}`;
  const LINE_MESSAGE = (n: number) => `recorded-line-message-${n}`;
  const REPLY_TOKEN = (n: number) => `recorded-reply-token-${n}`;

  /** A LINE thread as `storeInbound` leaves it, with the ack field only when given. */
  async function seedLineThread(
    sender: string,
    n: number,
    over: Row = {},
  ): Promise<void> {
    await threadsCollection().insertOne({
      _id: oid(threadId(n)),
      channel: 'line_oa',
      channel_user_id: sender,
      gogocash_user_id: null,
      linked_how: null,
      status: 'open',
      last_inbound_at: at(-3 * HOUR_MS),
      messaging_window_ends_at: null,
      last_message_at: at(-3 * HOUR_MS),
      retain_until: at(730 * DAY_MS),
      createdAt: at(-4 * HOUR_MS),
      updatedAt: at(-3 * HOUR_MS),
      __v: 0,
      ...over,
    });
  }

  /** A member row with only what the webhook reads: the LINE id and the locale. */
  async function seedMember(
    n: number,
    idLine: string | null,
    over: Row = {},
  ): Promise<void> {
    await usersCollection().insertOne({
      _id: oid(memberId(n)),
      ...(idLine === null ? {} : { id_line: idLine }),
      createdAt: at(-30 * DAY_MS),
      updatedAt: at(-30 * DAY_MS),
      __v: 0,
      ...over,
    });
  }

  /** A message row as the service leaves it, for a redelivery to find. */
  async function seedStoredMessage(
    n: number,
    threadN: number,
    channel: string,
    providerMessageId: string,
    over: Row = {},
  ): Promise<void> {
    await messagesCollection().insertOne({
      _id: oid(messageId(n)),
      thread_id: oid(threadId(threadN)),
      channel,
      provider_message_id: providerMessageId,
      direction: 'inbound',
      body: MEMBER_TEXT,
      sent_by_admin_id: null,
      kind: 'text',
      createdAt: at(-HOUR_MS),
      updatedAt: at(-HOUR_MS),
      __v: 0,
      ...over,
    });
  }

  // ---- requests ------------------------------------------------------------

  /** A LINE message event. `n` makes the id, the time and the reply token. */
  function lineEvent(
    n: number,
    sender: string,
    text: string,
    over: Row = {},
  ): Row {
    return {
      type: 'message',
      mode: 'active',
      timestamp: NOW.getTime() - 60_000 + n,
      source: { type: 'user', userId: sender },
      webhookEventId: `recorded-event-${n}`,
      deliveryContext: { isRedelivery: false },
      replyToken: REPLY_TOKEN(n),
      message: { id: LINE_MESSAGE(n), type: 'text', text },
      ...over,
    };
  }

  const linePayload = (...events: Row[]) => ({
    destination: 'U-recorded-destination',
    events,
  });

  function signedLine(
    payload: unknown,
    options: { signature?: string; secret?: string } = {},
  ): RecordedRequest {
    return {
      method: 'POST',
      path: LINE_PATH,
      headers: {
        'x-line-signature':
          options.signature ?? lineSignature(payload, options.secret),
      },
      body: payload,
    };
  }

  const lineWithoutSignature = (payload: unknown): RecordedRequest => ({
    method: 'POST',
    path: LINE_PATH,
    body: payload,
  });

  /** Opens the ack for the step: the flag is on (the channel token is set). */
  const ackOn = (extra: Record<string, string | undefined> = {}) =>
    setEnv({ LINE_REPLY_ACK_ENABLED: '1', ...extra });

  function verifyFacebook(query: string): RecordedRequest {
    return { method: 'GET', path: `${FACEBOOK_PATH}${query}` };
  }

  function signedFacebook(
    payload: unknown,
    options: { signature?: string; secret?: string } = {},
  ): RecordedRequest {
    return {
      method: 'POST',
      path: FACEBOOK_PATH,
      headers: {
        'x-hub-signature-256':
          options.signature ?? facebookSignature(payload, options.secret),
      },
      body: payload,
    };
  }

  const messengerPayload = (...messaging: Row[]) => ({
    object: 'page',
    entry: [{ id: 'recorded-page', time: NOW.getTime(), messaging }],
  });

  function messengerEvent(n: number, sender: string, text: string): Row {
    return {
      sender: { id: sender },
      recipient: { id: 'recorded-page' },
      timestamp: NOW.getTime() - 60_000 + n,
      message: { mid: `recorded-messenger-message-${n}`, text },
    };
  }

  function messengerEcho(n: number, recipient: string, text: string): Row {
    return {
      sender: { id: 'recorded-page' },
      recipient: { id: recipient },
      timestamp: NOW.getTime() - 60_000 + n,
      message: {
        mid: `recorded-messenger-echo-${n}`,
        text,
        is_echo: true,
      },
    };
  }

  // ---- store failures a step injects ---------------------------------------

  /** A rejection a step injects where the store would fail. */
  const storeError = (what: string) => new Error(`the ${what} is down`);

  /**
   * Makes the next thread `findOne` fail. The service awaits it as it is, so a
   * promise that rejects stands in for the query.
   */
  function failNextThreadFindOne(error: Error): void {
    spies.push(
      jest
        .spyOn(threadModel(), 'findOne')
        .mockImplementationOnce((() => Promise.reject(error)) as never),
    );
  }

  /** Runs `action` after the next thread `findOne` has read, and answers what it read. */
  function afterNextThreadFindOne(action: () => Promise<void>): void {
    const model = threadModel() as unknown as {
      findOne: (...args: unknown[]) => PromiseLike<unknown>;
    };
    const original = model.findOne.bind(model);
    spies.push(
      jest.spyOn(model, 'findOne').mockImplementationOnce(((
        ...args: unknown[]
      ) =>
        Promise.resolve(original(...args)).then(async (read) => {
          await action();
          return read;
        })) as never),
    );
  }

  /** Runs `action` before the next thread `findOne` reads. */
  function beforeNextThreadFindOne(action: () => Promise<void>): void {
    const model = threadModel() as unknown as {
      findOne: (...args: unknown[]) => PromiseLike<unknown>;
    };
    const original = model.findOne.bind(model);
    spies.push(
      jest.spyOn(model, 'findOne').mockImplementationOnce((async (
        ...args: unknown[]
      ) => {
        await action();
        return original(...args);
      }) as never),
    );
  }

  /** `findById().select().lean()` whose `lean` rejects: the member read fails. */
  function failNextMemberRead(error: Error): void {
    spies.push(
      jest.spyOn(userModel(), 'findById').mockImplementationOnce((() => ({
        select: () => ({ lean: () => Promise.reject(error) }),
      })) as never),
    );
  }

  /** Fails the `nth` (from 1) thread `updateOne` of the step; the others run. */
  function failThreadUpdate(nth: number, error: Error): void {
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
        return calls === nth ? Promise.reject(error) : original(...args);
      }) as never),
    );
  }

  /** Fails the `nth` (from 1) message `create` of the step with `error`; the others run. */
  function failMessageCreate(nth: number, error: Error): void {
    const model = conn().model(SupportMessage.name) as unknown as {
      create: (...args: unknown[]) => unknown;
    };
    const original = model.create.bind(model);
    let calls = 0;
    spies.push(
      jest.spyOn(model, 'create').mockImplementation(((...args: unknown[]) => {
        calls += 1;
        return calls === nth ? Promise.reject(error) : original(...args);
      }) as never),
    );
  }

  /** A store error that carries a code, as a driver error does. */
  const coded = (code: number) =>
    Object.assign(new Error(`the store refused with ${code}`), { code });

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

  // ---- POST /webhooks/line-messaging: the signature and the body ----------

  it('01-line-no-raw-body', async () => {
    await replay('01-line-no-raw-body', {
      method: 'POST',
      path: LINE_PATH,
    });
  });

  it('02-line-signature-missing', async () => {
    await replay(
      '02-line-signature-missing',
      lineWithoutSignature(
        linePayload(lineEvent(2, LINE_SENDER(2), MEMBER_TEXT)),
      ),
    );
  });

  it('03-line-signature-wrong-secret', async () => {
    await replay(
      '03-line-signature-wrong-secret',
      signedLine(linePayload(lineEvent(3, LINE_SENDER(3), MEMBER_TEXT)), {
        secret: OTHER_LINE_SECRET,
      }),
    );
  });

  it('04-line-signature-is-not-a-signature', async () => {
    await replay(
      '04-line-signature-is-not-a-signature',
      signedLine(linePayload(lineEvent(4, LINE_SENDER(4), MEMBER_TEXT)), {
        signature: 'this is not base64!',
      }),
    );
  });

  it('05-line-signing-secret-not-configured', async () => {
    setEnv({ LINE_MESSAGING_CHANNEL_SECRET: undefined });
    await replay(
      '05-line-signing-secret-not-configured',
      signedLine(linePayload(lineEvent(5, LINE_SENDER(5), MEMBER_TEXT))),
    );
  });

  it('06-line-no-events', async () => {
    await replay('06-line-no-events', signedLine(linePayload()));
  });

  it('07-line-events-that-are-not-text-messages-are-skipped', async () => {
    await replay(
      '07-line-events-that-are-not-text-messages-are-skipped',
      signedLine(
        linePayload(
          {
            type: 'follow',
            timestamp: NOW.getTime(),
            source: { type: 'user', userId: LINE_SENDER(7) },
            replyToken: REPLY_TOKEN(7),
          },
          lineEvent(8, LINE_SENDER(7), MEMBER_TEXT, {
            message: { id: LINE_MESSAGE(8), type: 'sticker' },
          }),
          lineEvent(9, LINE_SENDER(7), MEMBER_TEXT, {
            source: { type: 'user', userId: { $ne: '' } },
          }),
        ),
      ),
    );
  });

  // ---- POST /webhooks/line-messaging: stored, the ack flag off -------------

  it('08-line-first-message-is-stored-with-the-ack-flag-off', async () => {
    await replay(
      '08-line-first-message-is-stored-with-the-ack-flag-off',
      signedLine(linePayload(lineEvent(10, LINE_SENDER(10), MEMBER_TEXT))),
    );
  });

  it('09-line-redelivered-message-is-not-stored-again', async () => {
    await seedLineThread(LINE_SENDER(11), 13);
    await seedStoredMessage(1, 13, 'line_oa', LINE_MESSAGE(11));
    await replay(
      '09-line-redelivered-message-is-not-stored-again',
      signedLine(linePayload(lineEvent(11, LINE_SENDER(11), MEMBER_TEXT))),
    );
  });

  it('10-line-sender-with-an-id-line-is-linked-on-the-first-message', async () => {
    await seedMember(1, LINE_SENDER(12), { locale: 'en' });
    await replay(
      '10-line-sender-with-an-id-line-is-linked-on-the-first-message',
      signedLine(linePayload(lineEvent(12, LINE_SENDER(12), MEMBER_TEXT))),
    );
  });

  // ---- POST /webhooks/line-messaging: the auto-ack -------------------------

  it('20-ack-new-sender-is-answered-in-thai', async () => {
    ackOn();
    await replay(
      '20-ack-new-sender-is-answered-in-thai',
      signedLine(linePayload(lineEvent(20, LINE_SENDER(20), MEMBER_TEXT))),
    );
  });

  it('21-ack-linked-member-with-english-is-answered-in-english', async () => {
    ackOn();
    await seedMember(2, LINE_SENDER(21), { locale: 'en' });
    await replay(
      '21-ack-linked-member-with-english-is-answered-in-english',
      signedLine(linePayload(lineEvent(21, LINE_SENDER(21), MEMBER_TEXT))),
    );
  });

  it('22-ack-linked-member-with-thai-is-answered-in-thai', async () => {
    ackOn();
    await seedMember(3, LINE_SENDER(22), { locale: 'th' });
    await replay(
      '22-ack-linked-member-with-thai-is-answered-in-thai',
      signedLine(linePayload(lineEvent(22, LINE_SENDER(22), MEMBER_TEXT))),
    );
  });

  it('23-ack-linked-member-with-vietnamese-is-answered-in-english', async () => {
    ackOn();
    await seedMember(4, LINE_SENDER(23), { locale: 'vi' });
    await replay(
      '23-ack-linked-member-with-vietnamese-is-answered-in-english',
      signedLine(linePayload(lineEvent(23, LINE_SENDER(23), MEMBER_TEXT))),
    );
  });

  it('24-ack-linked-member-without-a-locale-is-answered-in-thai', async () => {
    ackOn();
    await seedMember(5, LINE_SENDER(24));
    await replay(
      '24-ack-linked-member-without-a-locale-is-answered-in-thai',
      signedLine(linePayload(lineEvent(24, LINE_SENDER(24), MEMBER_TEXT))),
    );
  });

  it('25-ack-linked-member-with-an-unknown-locale-is-answered-in-thai', async () => {
    ackOn();
    await seedMember(6, LINE_SENDER(25), { locale: 'xx' });
    await replay(
      '25-ack-linked-member-with-an-unknown-locale-is-answered-in-thai',
      signedLine(linePayload(lineEvent(25, LINE_SENDER(25), MEMBER_TEXT))),
    );
  });

  it('26-ack-linked-member-with-a-locale-that-is-not-text-is-answered-in-thai', async () => {
    ackOn();
    await seedMember(7, LINE_SENDER(26), { locale: 7 });
    await replay(
      '26-ack-linked-member-with-a-locale-that-is-not-text-is-answered-in-thai',
      signedLine(linePayload(lineEvent(26, LINE_SENDER(26), MEMBER_TEXT))),
    );
  });

  it('27-ack-thread-linked-to-a-member-that-is-gone-is-answered-in-thai', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(27), 1, {
      gogocash_user_id: oid(memberId(99)),
      linked_how: 'admin',
    });
    await replay(
      '27-ack-thread-linked-to-a-member-that-is-gone-is-answered-in-thai',
      signedLine(linePayload(lineEvent(27, LINE_SENDER(27), MEMBER_TEXT))),
    );
  });

  it('28-ack-inside-support-hours-says-the-hours', async () => {
    ackOn({
      SUPPORT_HOURS_JSON: '{"days":["sun"],"open":"09:00","close":"18:00"}',
    });
    await seedMember(8, LINE_SENDER(28), { locale: 'en' });
    await replay(
      '28-ack-inside-support-hours-says-the-hours',
      signedLine(linePayload(lineEvent(28, LINE_SENDER(28), MEMBER_TEXT))),
    );
  });

  it('29-ack-outside-support-hours-says-the-team-is-offline', async () => {
    ackOn({
      SUPPORT_HOURS_JSON:
        '{"days":["mon","tue"],"open":"09:00","close":"18:00"}',
    });
    await seedMember(9, LINE_SENDER(29), { locale: 'en' });
    await replay(
      '29-ack-outside-support-hours-says-the-team-is-offline',
      signedLine(linePayload(lineEvent(29, LINE_SENDER(29), MEMBER_TEXT))),
    );
  });

  it('30-ack-support-hours-config-that-is-invalid-is-warned-about-and-left-out', async () => {
    ackOn({
      SUPPORT_HOURS_JSON: '{"days":["sun"],"open":"18:00","close":"09:00"}',
    });
    await replay(
      '30-ack-support-hours-config-that-is-invalid-is-warned-about-and-left-out',
      signedLine(linePayload(lineEvent(30, LINE_SENDER(30), MEMBER_TEXT))),
    );
  });

  it('31-ack-channel-token-not-configured-skips-before-any-read', async () => {
    ackOn({ LINE_MESSAGING_CHANNEL_TOKEN: '  ' });
    await replay(
      '31-ack-channel-token-not-configured-skips-before-any-read',
      signedLine(linePayload(lineEvent(31, LINE_SENDER(31), MEMBER_TEXT))),
    );
  });

  it('32-ack-redelivery-carries-no-reply-token', async () => {
    ackOn();
    await replay(
      '32-ack-redelivery-carries-no-reply-token',
      signedLine(
        linePayload(
          lineEvent(32, LINE_SENDER(32), MEMBER_TEXT, {
            deliveryContext: { isRedelivery: true },
          }),
        ),
      ),
    );
  });

  it('33-ack-group-message-is-stored-and-never-answered', async () => {
    ackOn();
    await replay(
      '33-ack-group-message-is-stored-and-never-answered',
      signedLine(
        linePayload(
          lineEvent(33, LINE_SENDER(33), MEMBER_TEXT, {
            source: {
              type: 'group',
              groupId: 'G-recorded',
              userId: LINE_SENDER(33),
            },
          }),
        ),
      ),
    );
  });

  it('34-ack-two-messages-from-one-sender-send-one-ack', async () => {
    ackOn();
    await replay(
      '34-ack-two-messages-from-one-sender-send-one-ack',
      signedLine(
        linePayload(
          lineEvent(34, LINE_SENDER(34), MEMBER_TEXT),
          lineEvent(35, LINE_SENDER(34), 'And a second message'),
        ),
      ),
    );
  });

  it('35-ack-thread-with-no-ack-field-at-all-is-answered', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(36), 2);
    await replay(
      '35-ack-thread-with-no-ack-field-at-all-is-answered',
      signedLine(linePayload(lineEvent(36, LINE_SENDER(36), MEMBER_TEXT))),
    );
  });

  it('36-ack-thread-with-a-null-last-ack-is-answered', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(37), 3, { last_auto_ack_at: null });
    await replay(
      '36-ack-thread-with-a-null-last-ack-is-answered',
      signedLine(linePayload(lineEvent(37, LINE_SENDER(37), MEMBER_TEXT))),
    );
  });

  it('37-ack-last-ack-eleven-hours-ago-is-not-answered-again', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(38), 4, {
      last_auto_ack_at: at(-11 * HOUR_MS),
    });
    await replay(
      '37-ack-last-ack-eleven-hours-ago-is-not-answered-again',
      signedLine(linePayload(lineEvent(38, LINE_SENDER(38), MEMBER_TEXT))),
    );
  });

  it('38-ack-last-ack-exactly-twelve-hours-ago-is-not-answered-again', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(39), 5, {
      last_auto_ack_at: at(-12 * HOUR_MS),
    });
    await replay(
      '38-ack-last-ack-exactly-twelve-hours-ago-is-not-answered-again',
      signedLine(linePayload(lineEvent(39, LINE_SENDER(39), MEMBER_TEXT))),
    );
  });

  it('39-ack-last-ack-twelve-hours-and-a-millisecond-ago-is-answered', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(40), 6, {
      last_auto_ack_at: at(-12 * HOUR_MS - 1),
    });
    await replay(
      '39-ack-last-ack-twelve-hours-and-a-millisecond-ago-is-answered',
      signedLine(linePayload(lineEvent(40, LINE_SENDER(40), MEMBER_TEXT))),
    );
  });

  it('40-ack-last-ack-in-the-future-is-not-answered', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(41), 7, {
      last_auto_ack_at: at(HOUR_MS),
    });
    await replay(
      '40-ack-last-ack-in-the-future-is-not-answered',
      signedLine(linePayload(lineEvent(41, LINE_SENDER(41), MEMBER_TEXT))),
    );
  });

  it('41-ack-only-the-senders-own-thread-is-read-and-claimed', async () => {
    ackOn();
    // Other threads that share the sender id or the ack state, stored first.
    await seedLineThread(LINE_SENDER(42), 8, { channel: 'messenger' });
    await seedLineThread(LINE_SENDER(99), 9);
    await replay(
      '41-ack-only-the-senders-own-thread-is-read-and-claimed',
      signedLine(linePayload(lineEvent(42, LINE_SENDER(42), MEMBER_TEXT))),
    );
  });

  it('42-ack-thread-that-is-gone-before-the-ack-reads-it-is-skipped', async () => {
    ackOn();
    beforeNextThreadFindOne(() =>
      asAnotherRequest(async () => {
        const rows = await threadsCollection()
          .find({}, { projection: { _id: 1 } })
          .toArray();
        removedThreadIds.push(...rows.map((row) => String(row._id)));
        await threadsCollection().deleteMany({});
      }),
    );
    await replay(
      '42-ack-thread-that-is-gone-before-the-ack-reads-it-is-skipped',
      signedLine(linePayload(lineEvent(43, LINE_SENDER(43), MEMBER_TEXT))),
    );
  });

  it('43-ack-another-webhook-claims-the-slot-first', async () => {
    ackOn();
    afterNextThreadFindOne(() =>
      asAnotherRequest(async () => {
        await threadsCollection().updateOne(
          { channel: 'line_oa', channel_user_id: LINE_SENDER(44) },
          { $set: { last_auto_ack_at: at(-1_000) } },
        );
      }),
    );
    await replay(
      '43-ack-another-webhook-claims-the-slot-first',
      signedLine(linePayload(lineEvent(44, LINE_SENDER(44), MEMBER_TEXT))),
    );
  });

  it('44-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-none', async () => {
    ackOn();
    providerAnswer = { ok: false, status: 400 };
    await replay(
      '44-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-none',
      signedLine(linePayload(lineEvent(45, LINE_SENDER(45), MEMBER_TEXT))),
    );
  });

  it('45-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-the-earlier-ack', async () => {
    ackOn();
    providerAnswer = { ok: false, status: 429 };
    await seedLineThread(LINE_SENDER(46), 10, {
      last_auto_ack_at: at(-13 * HOUR_MS),
    });
    await replay(
      '45-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-the-earlier-ack',
      signedLine(linePayload(lineEvent(46, LINE_SENDER(46), MEMBER_TEXT))),
    );
  });

  it('46-ack-line-answers-5xx-and-the-slot-stays-claimed', async () => {
    ackOn();
    providerAnswer = { ok: false, status: 503 };
    await replay(
      '46-ack-line-answers-5xx-and-the-slot-stays-claimed',
      signedLine(linePayload(lineEvent(47, LINE_SENDER(47), MEMBER_TEXT))),
    );
  });

  it('47-ack-line-times-out-and-the-slot-stays-claimed', async () => {
    ackOn();
    providerAnswer = Object.assign(new Error('the request timed out'), {
      name: 'TimeoutError',
    });
    await replay(
      '47-ack-line-times-out-and-the-slot-stays-claimed',
      signedLine(linePayload(lineEvent(48, LINE_SENDER(48), MEMBER_TEXT))),
    );
  });

  it('48-ack-network-error-leaves-the-slot-claimed', async () => {
    ackOn();
    providerAnswer = storeError('network');
    await replay(
      '48-ack-network-error-leaves-the-slot-claimed',
      signedLine(linePayload(lineEvent(49, LINE_SENDER(49), MEMBER_TEXT))),
    );
  });

  it('49-ack-thread-read-fails', async () => {
    ackOn();
    failNextThreadFindOne(storeError('thread read'));
    await replay(
      '49-ack-thread-read-fails',
      signedLine(linePayload(lineEvent(50, LINE_SENDER(50), MEMBER_TEXT))),
    );
  });

  it('50-ack-member-read-fails', async () => {
    ackOn();
    await seedMember(10, LINE_SENDER(51), { locale: 'en' });
    failNextMemberRead(storeError('member read'));
    await replay(
      '50-ack-member-read-fails',
      signedLine(linePayload(lineEvent(51, LINE_SENDER(51), MEMBER_TEXT))),
    );
  });

  it('51-ack-claim-fails', async () => {
    ackOn();
    failThreadUpdate(1, storeError('thread claim'));
    await replay(
      '51-ack-claim-fails',
      signedLine(linePayload(lineEvent(52, LINE_SENDER(52), MEMBER_TEXT))),
    );
  });

  it('52-ack-release-fails-after-line-refused', async () => {
    ackOn();
    providerAnswer = { ok: false, status: 400 };
    failThreadUpdate(2, storeError('thread release'));
    await replay(
      '52-ack-release-fails-after-line-refused',
      signedLine(linePayload(lineEvent(53, LINE_SENDER(53), MEMBER_TEXT))),
    );
  });

  it('53-ack-row-already-stored-is-a-silent-duplicate', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(54), 11);
    await messagesCollection().insertOne({
      _id: oid(messageId(900)),
      thread_id: oid(threadId(11)),
      channel: 'line_oa',
      provider_message_id: `ack:${LINE_MESSAGE(54)}`,
      direction: 'outbound',
      body: 'An ack stored before',
      sent_by_admin_id: null,
      kind: 'auto_reply',
      system_code: 'ack',
      system_vars: { locale: 'th', hours: 'unset' },
      delivery_kind: 'line_reply',
      delivery_state: 'sent',
      createdAt: at(-HOUR_MS),
      updatedAt: at(-HOUR_MS),
      __v: 0,
    });
    await replay(
      '53-ack-row-already-stored-is-a-silent-duplicate',
      signedLine(linePayload(lineEvent(54, LINE_SENDER(54), MEMBER_TEXT))),
    );
  });

  it('54-ack-row-refused-by-the-store-logs-its-code', async () => {
    ackOn();
    await whileRefusing(MESSAGES, { kind: { $ne: 'auto_reply' } }, () =>
      replay(
        '54-ack-row-refused-by-the-store-logs-its-code',
        signedLine(linePayload(lineEvent(55, LINE_SENDER(55), MEMBER_TEXT))),
      ),
    );
  });

  it('55-ack-thread-bump-fails-after-the-row-is-stored', async () => {
    ackOn();
    failThreadUpdate(2, storeError('thread bump'));
    await replay(
      '55-ack-thread-bump-fails-after-the-row-is-stored',
      signedLine(linePayload(lineEvent(56, LINE_SENDER(56), MEMBER_TEXT))),
    );
  });

  // ---- POST /webhooks/line-messaging: awkward rows and codes ----------------
  // Added after the first 60 steps, and recorded on the code before the move
  // all the same: a differential probe of main's service against the port found
  // them, and each is a row or a code the 60 did not hold.

  it('74-ack-legacy-thread-with-only-its-key-and-times-is-answered', async () => {
    ackOn();
    await threadsCollection().insertOne({
      _id: oid(threadId(21)),
      channel: 'line_oa',
      channel_user_id: LINE_SENDER(101),
      status: 'open',
      last_inbound_at: at(-3 * HOUR_MS),
      createdAt: at(-4 * HOUR_MS),
      updatedAt: at(-3 * HOUR_MS),
    });
    await replay(
      '74-ack-legacy-thread-with-only-its-key-and-times-is-answered',
      signedLine(linePayload(lineEvent(101, LINE_SENDER(101), MEMBER_TEXT))),
    );
  });

  it('75-ack-thread-linked-by-a-hex-string-reads-the-member-language', async () => {
    ackOn();
    await seedMember(21, null, { locale: 'en' });
    await seedLineThread(LINE_SENDER(102), 22, {
      gogocash_user_id: memberId(21),
    });
    await replay(
      '75-ack-thread-linked-by-a-hex-string-reads-the-member-language',
      signedLine(linePayload(lineEvent(102, LINE_SENDER(102), MEMBER_TEXT))),
    );
  });

  it('76-ack-thread-linked-by-text-that-is-no-id-fails-the-member-read', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(103), 23, {
      gogocash_user_id: 'not-an-object-id',
    });
    await replay(
      '76-ack-thread-linked-by-text-that-is-no-id-fails-the-member-read',
      signedLine(linePayload(lineEvent(103, LINE_SENDER(103), MEMBER_TEXT))),
    );
  });

  it('77-ack-last-ack-stored-as-text-that-is-a-date-is-never-claimed', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(104), 24, {
      last_auto_ack_at: '2026-11-14T00:00:00.000Z',
    });
    await replay(
      '77-ack-last-ack-stored-as-text-that-is-a-date-is-never-claimed',
      signedLine(linePayload(lineEvent(104, LINE_SENDER(104), MEMBER_TEXT))),
    );
  });

  it('78-ack-last-ack-stored-as-text-that-is-no-date-is-never-claimed', async () => {
    ackOn();
    await seedLineThread(LINE_SENDER(105), 25, {
      last_auto_ack_at: 'yesterday',
    });
    await replay(
      '78-ack-last-ack-stored-as-text-that-is-no-date-is-never-claimed',
      signedLine(linePayload(lineEvent(105, LINE_SENDER(105), MEMBER_TEXT))),
    );
  });

  it('79-ack-row-write-raises-11001-and-is-logged', async () => {
    ackOn();
    failMessageCreate(2, coded(11001));
    await replay(
      '79-ack-row-write-raises-11001-and-is-logged',
      signedLine(linePayload(lineEvent(106, LINE_SENDER(106), MEMBER_TEXT))),
    );
  });

  it('80-ack-row-write-raises-a-bare-11000-and-stays-quiet', async () => {
    ackOn();
    failMessageCreate(2, coded(11000));
    await replay(
      '80-ack-row-write-raises-a-bare-11000-and-stays-quiet',
      signedLine(linePayload(lineEvent(107, LINE_SENDER(107), MEMBER_TEXT))),
    );
  });

  it('81-ack-thread-bump-raises-11000-and-stays-quiet', async () => {
    ackOn();
    failThreadUpdate(2, coded(11000));
    await replay(
      '81-ack-thread-bump-raises-11000-and-stays-quiet',
      signedLine(linePayload(lineEvent(108, LINE_SENDER(108), MEMBER_TEXT))),
    );
  });

  it('82-ack-member-locale-in-capitals-is-answered-in-thai', async () => {
    ackOn();
    await seedMember(22, LINE_SENDER(109), { locale: 'TH' });
    await replay(
      '82-ack-member-locale-in-capitals-is-answered-in-thai',
      signedLine(linePayload(lineEvent(109, LINE_SENDER(109), MEMBER_TEXT))),
    );
  });

  it('83-ack-inbound-message-id-with-colons-keys-the-ack-whole', async () => {
    ackOn();
    await replay(
      '83-ack-inbound-message-id-with-colons-keys-the-ack-whole',
      signedLine(
        linePayload(
          lineEvent(110, LINE_SENDER(110), MEMBER_TEXT, {
            message: { id: 'a:b:c', type: 'text', text: MEMBER_TEXT },
          }),
        ),
      ),
    );
  });

  it('84-ack-sender-id-with-pattern-characters-is-matched-as-text', async () => {
    ackOn();
    // A thread another sender holds, stored first: a sender id read as a
    // pattern would find it.
    await seedLineThread('U-a-sender-the-pattern-would-match', 26);
    await replay(
      '84-ack-sender-id-with-pattern-characters-is-matched-as-text',
      signedLine(linePayload(lineEvent(111, 'U.*', MEMBER_TEXT))),
    );
  });

  // ---- GET /webhooks/facebook-messenger ------------------------------------

  /**
   * The query Meta sends. The made-up token is never the last thing in a
   * recorded path, so no recording ends in `verify_token=<value>`.
   */
  const verifyQuery = (
    over: { mode?: string; token?: string; challenge?: string } = {},
  ) =>
    `?${new URLSearchParams({
      'hub.mode': over.mode ?? 'subscribe',
      'hub.verify_token': over.token ?? FACEBOOK_VERIFY_TOKEN,
      'hub.challenge': over.challenge ?? 'recorded-challenge-1',
    }).toString()}`;

  it('60-facebook-verify-not-configured', async () => {
    setEnv({ FACEBOOK_MESSENGER_VERIFY_TOKEN: undefined });
    await replay(
      '60-facebook-verify-not-configured',
      verifyFacebook(verifyQuery()),
    );
  });

  it('61-facebook-verify-wrong-token', async () => {
    await replay(
      '61-facebook-verify-wrong-token',
      verifyFacebook(verifyQuery({ token: 'a-token-that-is-not-ours' })),
    );
  });

  it('62-facebook-verify-wrong-mode', async () => {
    await replay(
      '62-facebook-verify-wrong-mode',
      verifyFacebook(verifyQuery({ mode: 'unsubscribe' })),
    );
  });

  it('63-facebook-verify-repeated-token-parameter', async () => {
    await replay('63-facebook-verify-repeated-token-parameter', {
      method: 'GET',
      path: `${FACEBOOK_PATH}?hub.mode=subscribe&hub.verify_token=${FACEBOOK_VERIFY_TOKEN}&hub.verify_token=${FACEBOOK_VERIFY_TOKEN}&hub.challenge=recorded-challenge-1`,
    });
  });

  it('64-facebook-verify-missing-challenge', async () => {
    await replay('64-facebook-verify-missing-challenge', {
      method: 'GET',
      path: `${FACEBOOK_PATH}?hub.verify_token=${FACEBOOK_VERIFY_TOKEN}&hub.mode=subscribe`,
    });
  });

  it('65-facebook-verify-answers-the-challenge', async () => {
    await replay(
      '65-facebook-verify-answers-the-challenge',
      verifyFacebook(verifyQuery()),
    );
  });

  // ---- POST /webhooks/facebook-messenger -----------------------------------

  it('66-facebook-post-no-raw-body', async () => {
    await replay('66-facebook-post-no-raw-body', {
      method: 'POST',
      path: FACEBOOK_PATH,
    });
  });

  it('67-facebook-post-signature-missing', async () => {
    await replay('67-facebook-post-signature-missing', {
      method: 'POST',
      path: FACEBOOK_PATH,
      body: messengerPayload(messengerEvent(1, 'recorded-psid-1', MEMBER_TEXT)),
    });
  });

  it('68-facebook-post-signature-wrong-secret', async () => {
    await replay(
      '68-facebook-post-signature-wrong-secret',
      signedFacebook(
        messengerPayload(messengerEvent(2, 'recorded-psid-2', MEMBER_TEXT)),
        { secret: OTHER_FACEBOOK_SECRET },
      ),
    );
  });

  it('69-facebook-post-app-secret-not-configured', async () => {
    setEnv({ FACEBOOK_MESSENGER_APP_SECRET: undefined });
    await replay(
      '69-facebook-post-app-secret-not-configured',
      signedFacebook(
        messengerPayload(messengerEvent(3, 'recorded-psid-3', MEMBER_TEXT)),
      ),
    );
  });

  it('70-facebook-inbound-message-is-stored', async () => {
    await replay(
      '70-facebook-inbound-message-is-stored',
      signedFacebook(
        messengerPayload(messengerEvent(4, 'recorded-psid-4', MEMBER_TEXT)),
      ),
    );
  });

  it('71-facebook-redelivered-message-is-not-stored-again', async () => {
    await seedLineThread('recorded-psid-5', 14, { channel: 'messenger' });
    await seedStoredMessage(2, 14, 'messenger', 'recorded-messenger-message-5');
    await replay(
      '71-facebook-redelivered-message-is-not-stored-again',
      signedFacebook(
        messengerPayload(messengerEvent(5, 'recorded-psid-5', MEMBER_TEXT)),
      ),
    );
  });

  it('72-facebook-echo-of-a-page-message-is-stored-as-outbound', async () => {
    await seedLineThread('recorded-psid-6', 12, { channel: 'messenger' });
    await replay(
      '72-facebook-echo-of-a-page-message-is-stored-as-outbound',
      signedFacebook(
        messengerPayload(
          messengerEcho(6, 'recorded-psid-6', 'Page reply text'),
        ),
      ),
    );
  });

  it('73-facebook-echo-for-an-unknown-thread-is-dropped', async () => {
    await replay(
      '73-facebook-echo-for-an-unknown-thread-is-dropped',
      signedFacebook(
        messengerPayload(
          messengerEcho(7, 'recorded-psid-7', 'Page reply text'),
        ),
      ),
    );
  });
});
