import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
  type CampaignInboxCursorDocument,
} from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
  type CampaignInboxItemDocument,
} from '../notification-campaign/schemas/campaign-inbox-item.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  captureEveryLog,
  type EveryLogCapture,
} from '../test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { createFailingView } from '../test-support/mongo-port-contract';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { recordedServiceCalls } from '../test-support/recorded-service-call';

import {
  SupportMessage,
  SupportMessageSchema,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import { MongoSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import {
  SupportRetentionService,
  type SupportRetentionSweepOptions,
} from './support-retention.service';

/**
 * #6468 Part 3. The support retention sweep, recorded on the code before the
 * thread and message calls moved behind a port. The service then took the five
 * models itself; since the move `buildService` wraps the thread and message
 * models in the real adapter. That construction and its import are the only
 * lines of this file that changed, and no recording changed.
 *
 * The sweep answers no request, so each step replays one `sweep` call (or two,
 * where a run continues the one before) and compares its report or its error,
 * everything it logged at any level or wrote to a stream, the row changes in
 * all five collections, and the ordered trace of every driver command on them
 * (the order is the point: the unscheduled count, a page of due threads, the
 * dispute read, then per thread the bounded message delete, the conditional
 * thread delete and the straggler delete, and last the "GoGoCash updates"
 * purge).
 *
 * `NOW` is the `now` the caller passes. Commands drop `$db`, `lsid` and
 * `txnNumber`; a find's `sort`, which the driver sends as a `Map`, is kept in
 * sent order. A store error's message names the database, so that name is
 * rewritten to `recorded_db`. Three stand-ins sit below the service: a view
 * that fails every read, a view that reads the real rows and refuses every
 * write, and a wrapper on the message delete that runs a writer's step
 * between the two deletes of a thread or refuses the straggler delete. Data is
 * synthetic.
 *
 * #6468 Part 10b, PR A added steps 20 to 33 on the same code, before the
 * missing-order read and the "GoGoCash updates" purge move into the module's
 * own adapter: the purge's pages, caps and dry-run counts, its rows at the
 * 12-month line and in each stored form of a missing time, a cursor moved
 * between its page read and its delete, and a failure at each of those reads
 * and deletes (`arrangeCall`, on the models the service is given). Steps 01
 * to 19 and their recordings are unchanged.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const daysAhead = (days: number) => new Date(NOW.getTime() + days * DAY);
const msFrom = (ms: number) => new Date(NOW.getTime() + ms);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const MISSING_ORDERS = 'missionorders';
const CAMPAIGN_ITEMS = 'campaign_inbox_items';
const CAMPAIGN_CURSORS = 'campaign_inbox_cursors';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_THREADS_SOURCE = 'support_threads_failing_source';
const FAILING_MESSAGES = 'support_messages_failing';
const FAILING_MESSAGES_SOURCE = 'support_messages_failing_source';
const READ_ONLY_THREADS = 'support_threads_read_only';
const READ_ONLY_MESSAGES = 'support_messages_read_only';
const KEPT_COLLECTIONS = new Set<string>([
  THREADS,
  MESSAGES,
  MISSING_ORDERS,
  CAMPAIGN_ITEMS,
  CAMPAIGN_CURSORS,
  FAILING_THREADS,
  FAILING_MESSAGES,
  READ_ONLY_THREADS,
  READ_ONLY_MESSAGES,
]);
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

/**
 * Extended JSON, keys sorted, so a second run records the same bytes. A `Map`
 * (the driver's `sort`) keeps its entries in sent order, because the order of
 * a sort's keys is part of the sort.
 */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value instanceof Map) {
    return {
      $map: [...value.entries()].map(([key, entry]) => [key, plain(entry)]),
    };
  }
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

/** `thread` ids and the like: 24 hex characters from a prefix and a number. */
function hex(prefix: string, n: number): string {
  return `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
}
const threadId = (n: number) => new Types.ObjectId(hex('64b1', n));
const messageId = (n: number) => new Types.ObjectId(hex('64b2', n));
const memberId = (n: number) => new Types.ObjectId(hex('64b3', n));
const orderId = (n: number) => new Types.ObjectId(hex('64b4', n));
const cursorId = (n: number) => new Types.ObjectId(hex('64b5', n));
const campaignId = (n: number) => new Types.ObjectId(hex('64b6', n));
/** An id whose embedded time is `at` and whose other bytes are fixed. */
const itemIdAt = (at: Date, n: number) =>
  new Types.ObjectId(
    `${Math.floor(at.getTime() / 1000)
      .toString(16)
      .padStart(8, '0')}${'0'.repeat(10)}${n.toString(16).padStart(6, '0')}`,
  );

type Row = Record<string, unknown>;

function threadRow(n: number, over: Row = {}): Row {
  return {
    _id: threadId(n),
    channel: 'line_oa',
    channel_user_id: `synthetic-line-user-${n}`,
    gogocash_user_id: null,
    linked_how: null,
    status: 'closed',
    last_inbound_at: daysAgo(800),
    last_message_at: daysAgo(800),
    retain_until: daysAgo(1),
    createdAt: daysAgo(900),
    updatedAt: daysAgo(800),
    __v: 0,
    ...over,
  };
}

/** A message of thread `thread`. A missing `createdAt` leaves the field out. */
function messageRow(
  n: number,
  thread: number,
  createdAt: Date | undefined,
  over: Row = {},
): Row {
  const row: Row = {
    _id: messageId(n),
    thread_id: threadId(thread),
    channel: 'line_oa',
    provider_message_id: `synthetic-provider-message-${n}`,
    direction: 'inbound',
    body: `synthetic member text ${n}`,
    kind: 'text',
    __v: 0,
    ...over,
  };
  if (createdAt) {
    row.createdAt = createdAt;
    row.updatedAt = createdAt;
  }
  return row;
}

type World = {
  threads?: Row[];
  messages?: Row[];
  orders?: Row[];
  items?: Row[];
  cursors?: Row[];
};

type Stores = {
  threads: Model<SupportThreadDocument>;
  messages: Model<SupportMessageDocument>;
  missingOrders: Model<MissionOrder>;
  campaignItems: Model<CampaignInboxItemDocument>;
  campaignCursors: Model<CampaignInboxCursorDocument>;
};

/**
 * The one place the service is built. Today it takes the five models; the
 * move changes this function and nothing else in the file.
 */
function buildService(stores: Stores): SupportRetentionService {
  return new SupportRetentionService(
    new MongoSupportRetentionAdapter(stores.threads, stores.messages),
    new MongoSupportInboxMemberRecordsAdapter(
      stores.missingOrders as never,
      undefined as never,
      undefined as never,
    ),
    new MongoSupportCampaignInboxPurgeAdapter(
      stores.campaignItems,
      stores.campaignCursors,
    ),
  );
}

type Flag = 'on' | 'off';

/** What `beforeAll` needs of a model to create its collection and indexes. */
type Creatable = {
  createCollection(): Promise<unknown>;
  createIndexes(): Promise<unknown>;
  collection: { name: string };
};

describeLocalMongo('support retention sweep, recorded (#6468 Part 3)', () => {
  jest.setTimeout(120_000);
  const previousFlag = process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
  let connection: Connection;
  let reader: Connection;
  let database = '';
  let stores: Stores;
  let service: SupportRetentionService;
  let threadsDown: SupportRetentionService;
  let messagesDown: SupportRetentionService;
  let threadsReadOnly: SupportRetentionService;
  let messagesReadOnly: SupportRetentionService;
  let messageModel: Model<SupportMessageDocument>;
  let readOnlyMessageModel: Model<SupportMessageDocument>;

  /** One ordered list of the driver commands a step sent, as they ran. */
  const trace: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;

  // The step's row changes are read through a second connection that does not
  // monitor commands, so the harness's own reads stay out of the trace.
  const readerConn = () => reader;

  const orderedTrace: EffectSource = {
    begin() {
      trace.length = 0;
      const client = connection.getClient();
      if (listener) client.off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const collection = commandCollection(event.command);
        if (!collection || !KEPT_COLLECTIONS.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        trace.push(kept);
      };
      client.on('commandStarted', listener);
    },
    end() {
      if (listener) connection.getClient().off('commandStarted', listener);
      listener = undefined;
      return trace.splice(0);
    },
  };

  /** Everything logged at any level, and every stream write, during a step. */
  function everyLog(): EffectSource {
    let capture: EveryLogCapture | undefined;
    return {
      begin() {
        capture?.restore();
        capture = captureEveryLog();
      },
      end() {
        const seen = capture;
        capture = undefined;
        if (!seen) return { calls: [], writes: [] };
        const out = {
          calls: seen.calls.map((call) => ({
            via: call.via,
            args: call.args.map((arg) => String(arg)),
          })),
          writes: [...seen.writes],
        };
        seen.restore();
        return out;
      },
    };
  }

  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/support-retention'),
    {
      effects: {
        logged: everyLog(),
        threads: changedRowsIn(readerConn, THREADS),
        messages: changedRowsIn(readerConn, MESSAGES),
        missingOrders: changedRowsIn(readerConn, MISSING_ORDERS),
        campaignItems: changedRowsIn(readerConn, CAMPAIGN_ITEMS),
        campaignCursors: changedRowsIn(readerConn, CAMPAIGN_CURSORS),
        trace: orderedTrace,
      },
    },
  );

  function scrub(message: string): string {
    return database.length > 0
      ? message.split(database).join('recorded_db')
      : message;
  }

  /** What a sweep answered: its report, or the error it threw, scrubbed. */
  async function settle(
    run: () => Promise<unknown>,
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

  /** Empties the five collections, then stores the world in the order given. */
  async function seed(world: World, flag: Flag): Promise<void> {
    if (flag === 'on') process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    else delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    const collections: Array<[string, Row[] | undefined]> = [
      [THREADS, world.threads],
      [MESSAGES, world.messages],
      [MISSING_ORDERS, world.orders],
      [CAMPAIGN_ITEMS, world.items],
      [CAMPAIGN_CURSORS, world.cursors],
    ];
    for (const [name, rows] of collections) {
      await connection.collection(name).deleteMany({});
      if (rows && rows.length > 0) {
        await connection.collection(name).insertMany(rows, { ordered: true });
      }
    }
  }

  /**
   * One thread of every kind the sweep must tell apart, each with two
   * messages: due and unlinked, due and settled, due with an open dispute, not
   * yet due, and never scheduled. Plus a missing-order claim per case, and
   * "GoGoCash updates" rows on both sides of the 12-month line.
   */
  function fullWorld(): World {
    const settled = memberId(1);
    const disputed = memberId(2);
    const items: Row[] = [
      {
        _id: itemIdAt(daysAgo(400), 1),
        user_id: memberId(11),
        campaign_id: campaignId(21),
        created_at: daysAgo(400),
      },
      {
        _id: itemIdAt(daysAgo(330), 2),
        user_id: memberId(12),
        campaign_id: campaignId(21),
        created_at: daysAgo(330),
      },
    ];
    const threadSet = [
      threadRow(1, { retain_until: daysAgo(3) }),
      threadRow(2, {
        channel: 'in_app',
        channel_user_id: String(settled),
        gogocash_user_id: settled,
        retain_until: daysAgo(1),
      }),
      threadRow(3, {
        channel: 'in_app',
        channel_user_id: String(disputed),
        gogocash_user_id: disputed,
        retain_until: daysAgo(2),
      }),
      threadRow(4, { channel: 'messenger', retain_until: daysAhead(10) }),
      (() => {
        const row = threadRow(5);
        delete row.retain_until;
        return row;
      })(),
    ];
    const messages: Row[] = [];
    let n = 1;
    for (const thread of [1, 2, 3, 4, 5]) {
      messages.push(messageRow(n++, thread, daysAgo(800)));
      messages.push(messageRow(n++, thread, daysAgo(740)));
    }
    return {
      threads: threadSet,
      messages,
      orders: [
        { _id: orderId(1), user_id: disputed, status: 'under_review' },
        { _id: orderId(2), user_id: settled, status: 'approved' },
        { _id: orderId(3), user_id: settled, status: 'rejected' },
      ],
      items,
      cursors: [
        {
          _id: cursorId(1),
          user_id: memberId(11),
          read_through_at: daysAgo(400),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(390),
        },
        {
          _id: cursorId(2),
          user_id: memberId(12),
          read_through_at: daysAgo(400),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(3),
        },
        {
          _id: cursorId(3),
          user_id: memberId(13),
          read_through_at: daysAgo(2),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(2),
        },
      ],
    };
  }

  /**
   * Wraps the message model's `deleteMany` for one step: `afterFirst` runs
   * once, right after the first delete answers (a writer's step between the
   * two deletes); `refuseFrom` makes that call and every later one reject. The
   * model underneath is the real one.
   */
  function wrapMessageDelete(options: {
    afterFirst?: () => Promise<void>;
    refuseFrom?: number;
  }): void {
    // Typed by hand: `jest.spyOn` over Mongoose's whole `Model` type makes the
    // native compiler run for minutes and use tens of gigabytes.
    const target = messageModel as unknown as {
      deleteMany: (...args: unknown[]) => Promise<unknown>;
    };
    const original = target.deleteMany.bind(messageModel);
    let calls = 0;
    jest.spyOn(target, 'deleteMany').mockImplementation((...args) => {
      calls += 1;
      const nth = calls;
      if (options.refuseFrom !== undefined && nth >= options.refuseFrom) {
        return Promise.reject(
          new Error(`stand-in: message delete number ${nth} refused`),
        );
      }
      const run = async () => {
        const result = await original(...args);
        if (nth === 1 && options.afterFirst) await options.afterFirst();
        return result;
      };
      return run();
    });
  }

  /**
   * #6468 Part 10b. Arranges call number `nth` of `method` on one of the
   * three models the sweep reads for other modules (the missing orders, the
   * "GoGoCash updates" items and their read cursors): `fail` makes it reject
   * when awaited, sending no command; `before` runs a writer's step through
   * the reader connection right before it is sent. Either way the call
   * returns the real query, so the chain still builds. The model underneath
   * is the one the service is given, so the arrangement holds wherever that
   * model's calls are made.
   */
  function arrangeCall(
    model: 'missingOrders' | 'campaignItems' | 'campaignCursors',
    method: 'find' | 'countDocuments' | 'deleteMany',
    nth: number,
    plan: { fail: true } | { before: () => Promise<unknown> },
  ): void {
    // Typed by hand, as in `wrapMessageDelete`.
    const owner = stores[model] as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = owner[method].bind(stores[model]);
    let calls = 0;
    jest.spyOn(owner, method).mockImplementation((...args) => {
      calls += 1;
      const query = original(...args) as { exec: () => Promise<unknown> };
      if (calls !== nth) return query;
      const exec = query.exec.bind(query);
      query.exec =
        'fail' in plan
          ? () =>
              Promise.reject(
                new Error(`stand-in: ${model} ${method} number ${nth} fails`),
              )
          : () => plan.before().then(() => exec());
      return query;
    });
  }

  async function sweepOf(
    target: SupportRetentionService,
    options: SupportRetentionSweepOptions,
  ): Promise<Record<string, unknown>> {
    return settle(() => target.sweep(options));
  }

  beforeAll(async () => {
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
    database = `recorded_support_retention_${process.pid}_${Date.now()}`;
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
    const threads = connection.model<SupportThreadDocument>(
      SupportThread.name,
      SupportThreadSchema,
    );
    const messages = connection.model<SupportMessageDocument>(
      SupportMessage.name,
      SupportMessageSchema,
    );
    const missingOrders = connection.model<MissionOrder>(
      MissionOrder.name,
      MissionOrderSchema,
    );
    const campaignItems = connection.model<CampaignInboxItemDocument>(
      CampaignInboxItem.name,
      CampaignInboxItemSchema,
    );
    const campaignCursors = connection.model<CampaignInboxCursorDocument>(
      CampaignInboxCursor.name,
      CampaignInboxCursorSchema,
    );
    // Every collection the sweep seeds is created with the schema's own
    // indexes, the unique ones included, so no seed can hold a pair the real
    // collection refuses.
    const created: Array<[Creatable, string]> = [
      [threads, THREADS],
      [messages, MESSAGES],
      [missingOrders, MISSING_ORDERS],
      [campaignItems, CAMPAIGN_ITEMS],
      [campaignCursors, CAMPAIGN_CURSORS],
    ];
    for (const [model, name] of created) {
      await model.createCollection();
      await model.createIndexes();
      if (model.collection.name !== name) {
        throw new Error(`${name} collection is ${model.collection.name}`);
      }
    }

    // A view that fails every read, and one that reads the real rows but
    // refuses every write, for each of the two support collections.
    await connection.db!.createCollection(FAILING_THREADS_SOURCE);
    await connection.db!.createCollection(FAILING_MESSAGES_SOURCE);
    await createFailingView(
      connection,
      FAILING_THREADS_SOURCE,
      FAILING_THREADS,
    );
    await createFailingView(
      connection,
      FAILING_MESSAGES_SOURCE,
      FAILING_MESSAGES,
    );
    await connection.db!.createCollection(READ_ONLY_THREADS, {
      viewOn: THREADS,
      pipeline: [],
    });
    await connection.db!.createCollection(READ_ONLY_MESSAGES, {
      viewOn: MESSAGES,
      pipeline: [],
    });
    // One model per view, each over a clone of the schema that names the view
    // as its collection. Written out for each model on purpose: a generic
    // helper over `Schema` and `Model` makes the native compiler run for
    // minutes.
    const failingThreadsSchema = SupportThreadSchema.clone();
    failingThreadsSchema.set('collection', FAILING_THREADS);
    const failingThreads = connection.model<SupportThreadDocument>(
      'SupportThreadFailing',
      failingThreadsSchema,
      FAILING_THREADS,
    );
    const failingMessagesSchema = SupportMessageSchema.clone();
    failingMessagesSchema.set('collection', FAILING_MESSAGES);
    const failingMessages = connection.model<SupportMessageDocument>(
      'SupportMessageFailing',
      failingMessagesSchema,
      FAILING_MESSAGES,
    );
    const readOnlyThreadsSchema = SupportThreadSchema.clone();
    readOnlyThreadsSchema.set('collection', READ_ONLY_THREADS);
    const readOnlyThreads = connection.model<SupportThreadDocument>(
      'SupportThreadReadOnly',
      readOnlyThreadsSchema,
      READ_ONLY_THREADS,
    );
    const readOnlyMessagesSchema = SupportMessageSchema.clone();
    readOnlyMessagesSchema.set('collection', READ_ONLY_MESSAGES);
    readOnlyMessageModel = connection.model<SupportMessageDocument>(
      'SupportMessageReadOnly',
      readOnlyMessagesSchema,
      READ_ONLY_MESSAGES,
    );

    messageModel = messages;
    stores = {
      threads,
      messages,
      missingOrders,
      campaignItems,
      campaignCursors,
    };
    service = buildService(stores);
    threadsDown = buildService({ ...stores, threads: failingThreads });
    messagesDown = buildService({ ...stores, messages: failingMessages });
    threadsReadOnly = buildService({ ...stores, threads: readOnlyThreads });
    messagesReadOnly = buildService({
      ...stores,
      messages: readOnlyMessageModel,
    });
  });

  afterAll(async () => {
    if (previousFlag === undefined) {
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    } else {
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = previousFlag;
    }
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('01-dry-run-reports-and-writes-nothing', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '01-dry-run-reports-and-writes-nothing',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('02-apply-is-refused-while-the-flag-is-off', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '02-apply-is-refused-while-the-flag-is-off',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('03-apply-deletes-the-due-threads-and-the-old-updates', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '03-apply-deletes-the-due-threads-and-the-old-updates',
      { first: options, again: options },
      async () => ({
        first: await sweepOf(service, options),
        again: await sweepOf(service, options),
      }),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('04-thread-boundaries-just-inside-stay-and-just-past-go', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '04-thread-boundaries-just-inside-stay-and-just-past-go',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: msFrom(-1) }),
              threadRow(2, { retain_until: msFrom(0) }),
              threadRow(3, { retain_until: msFrom(1) }),
              threadRow(4, { retain_until: daysAhead(700) }),
              threadRow(5, { retain_until: null }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(800)),
              messageRow(2, 2, daysAgo(800)),
              messageRow(3, 3, daysAgo(800)),
              messageRow(4, 4, daysAgo(800)),
              messageRow(5, 5, daysAgo(800)),
            ],
          },
          'on',
        ),
    );
  });

  it('05-thread-active-during-the-sweep-is-kept-with-its-new-message', async () => {
    const options = { dryRun: false, now: NOW };
    const retainUntil = daysAgo(1);
    await replay(
      '05-thread-active-during-the-sweep-is-kept-with-its-new-message',
      options,
      () => {
        wrapMessageDelete({
          // A member writes in the same instant: a new message, and
          // `retain_until` moves.
          afterFirst: async () => {
            await reader.collection(MESSAGES).insertOne(
              messageRow(9, 1, NOW, {
                provider_message_id: 'synthetic-provider-message-9',
              }),
            );
            await reader
              .collection(THREADS)
              .updateOne(
                { _id: threadId(1) },
                { $set: { retain_until: daysAhead(730) } },
              );
          },
        });
        return sweepOf(service, options);
      },
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: retainUntil }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              // Exactly at retain_until goes with the first delete.
              messageRow(1, 1, retainUntil),
              // One millisecond newer stays.
              messageRow(2, 1, new Date(retainUntil.getTime() + 1)),
              // Never had a creation time: goes with the first delete.
              messageRow(3, 1, undefined),
              // Older than retain_until goes with the first delete.
              messageRow(4, 1, daysAgo(731)),
              // Another thread's messages stay.
              messageRow(5, 2, daysAgo(731)),
              messageRow(6, 2, retainUntil),
            ],
          },
          'on',
        ),
    );
  });

  it('06-message-landing-between-the-two-deletes-goes-with-the-thread', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '06-message-landing-between-the-two-deletes-goes-with-the-thread',
      options,
      () => {
        wrapMessageDelete({
          // A writer inserts after the bounded delete but has not moved
          // `retain_until` yet, so the conditional thread delete still matches.
          afterFirst: async () => {
            await reader.collection(MESSAGES).insertOne(messageRow(9, 1, NOW));
          },
        });
        return sweepOf(service, options);
      },
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: daysAgo(1) }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(731)),
              messageRow(2, 2, daysAgo(731)),
            ],
          },
          'on',
        ),
    );
  });

  it('07-dry-run-counts-every-message-of-a-due-thread', async () => {
    const dry = { dryRun: true, now: NOW };
    const apply = { dryRun: false, now: NOW };
    const retainUntil = daysAgo(1);
    await replay(
      '07-dry-run-counts-every-message-of-a-due-thread',
      { dry, apply },
      async () => ({
        dry: await sweepOf(service, dry),
        apply: await sweepOf(service, apply),
      }),
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: retainUntil }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(731)),
              // A staff reply whose thread write failed: newer than retain_until.
              messageRow(2, 1, daysAgo(0.5)),
              messageRow(3, 1, undefined),
              messageRow(4, 2, daysAgo(731)),
            ],
          },
          'on',
        ),
    );
  });

  it('08-open-dispute-states-pause-a-thread-and-settled-ones-do-not', async () => {
    const options = { dryRun: false, now: NOW };
    const threads: Row[] = [];
    const messages: Row[] = [];
    const orders: Row[] = [];
    // Member n has thread n. 1: pending, 2: under_review, 3: investigating
    // (the legacy name), 4: approved, 5: rejected, 6: no claim at all,
    // 7: a claim that is open but belongs to the member of no thread here.
    const statuses: Array<string | null> = [
      'pending',
      'under_review',
      'investigating',
      'approved',
      'rejected',
      null,
    ];
    statuses.forEach((status, index) => {
      const n = index + 1;
      threads.push(
        threadRow(n, {
          channel: 'in_app',
          channel_user_id: String(memberId(n)),
          gogocash_user_id: memberId(n),
          retain_until: daysAgo(n),
        }),
      );
      messages.push(messageRow(n, n, daysAgo(800)));
      if (status) {
        orders.push({ _id: orderId(n), user_id: memberId(n), status });
      }
    });
    orders.push({ _id: orderId(7), user_id: memberId(99), status: 'pending' });
    await replay(
      '08-open-dispute-states-pause-a-thread-and-settled-ones-do-not',
      options,
      () => sweepOf(service, options),
      () => seed({ threads, messages, orders }, 'on'),
    );
  });

  it('09-stops-at-the-cap-and-the-next-run-continues', async () => {
    const first = { dryRun: false, now: NOW, maxThreads: 2 };
    const rest = { dryRun: false, now: NOW };
    const threads = [1, 2, 3, 4, 5].map((n) =>
      threadRow(n, { retain_until: daysAgo(10 - n) }),
    );
    const messages = [1, 2, 3, 4, 5].map((n) => messageRow(n, n, daysAgo(800)));
    await replay(
      '09-stops-at-the-cap-and-the-next-run-continues',
      { first, rest },
      async () => ({
        first: await sweepOf(service, first),
        rest: await sweepOf(service, rest),
      }),
      () => seed({ threads, messages }, 'on'),
    );
  });

  it('10-pages-past-paused-threads-by-the-keyset', async () => {
    const options = { dryRun: false, now: NOW, maxThreads: 1, pageSize: 2 };
    const disputed = memberId(1);
    const threads: Row[] = [
      threadRow(1, {
        channel: 'in_app',
        channel_user_id: 'a',
        gogocash_user_id: disputed,
        retain_until: daysAgo(20),
      }),
      threadRow(2, {
        channel: 'in_app',
        channel_user_id: 'b',
        gogocash_user_id: disputed,
        retain_until: daysAgo(19),
      }),
      threadRow(3, {
        channel: 'in_app',
        channel_user_id: 'c',
        gogocash_user_id: disputed,
        retain_until: daysAgo(18),
      }),
      threadRow(4, { retain_until: daysAgo(1) }),
      // Two threads due at one instant: the id breaks the tie.
      threadRow(5, { retain_until: daysAgo(1) }),
    ];
    await replay(
      '10-pages-past-paused-threads-by-the-keyset',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads,
            messages: [1, 2, 3, 4, 5].map((n) =>
              messageRow(n, n, daysAgo(800)),
            ),
            orders: [{ _id: orderId(1), user_id: disputed, status: 'pending' }],
          },
          'on',
        ),
    );
  });

  it('11-a-cap-of-zero-stops-at-once', async () => {
    const options = { dryRun: false, now: NOW, maxThreads: 0 };
    await replay(
      '11-a-cap-of-zero-stops-at-once',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('12-now-left-out-reads-the-clock', async () => {
    const options = { dryRun: true };
    await replay(
      '12-now-left-out-reads-the-clock',
      options,
      () => sweepOf(service, options),
      async () => {
        jest.setSystemTime(NOW);
        await seed(fullWorld(), 'off');
      },
    );
  });

  it('13-an-empty-store-answers-zeros', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '13-an-empty-store-answers-zeros',
      options,
      () => sweepOf(service, options),
      () => seed({}, 'on'),
    );
  });

  it('14-unscheduled-threads-are-counted-and-never-swept', async () => {
    const options = { dryRun: false, now: NOW };
    const absent = threadRow(1);
    delete absent.retain_until;
    await replay(
      '14-unscheduled-threads-are-counted-and-never-swept',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads: [
              absent,
              threadRow(2, { retain_until: null }),
              threadRow(3, { retain_until: daysAhead(3) }),
            ],
            messages: [1, 2, 3].map((n) => messageRow(n, n, daysAgo(800))),
          },
          'on',
        ),
    );
  });

  it('15-the-thread-store-is-down', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '15-the-thread-store-is-down',
      options,
      () => sweepOf(threadsDown, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('16-the-message-store-is-down-in-a-dry-run', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '16-the-message-store-is-down-in-a-dry-run',
      options,
      () => sweepOf(messagesDown, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('17-the-first-message-delete-is-refused', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '17-the-first-message-delete-is-refused',
      options,
      () => sweepOf(messagesReadOnly, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('18-the-thread-delete-is-refused-after-the-messages-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '18-the-thread-delete-is-refused-after-the-messages-went',
      options,
      () => sweepOf(threadsReadOnly, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('19-the-straggler-delete-is-refused-after-the-thread-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '19-the-straggler-delete-is-refused-after-the-thread-went',
      options,
      () => {
        wrapMessageDelete({ refuseFrom: 2 });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  // ---- #6468 Part 10b: the reads and deletes for other modules' records ----
  // Recorded before the missing-order read and the "GoGoCash updates" purge
  // move into the module's own adapter (founder rule, 18 Nov 2026, #6402
  // question 2, option A). Steps 01 to 19 above are unchanged.

  const CUTOFF = daysAgo(365);
  const justBefore = (at: Date) => new Date(at.getTime() - 1);

  /** An item of member `n` (one per member: the unique key is per member and campaign). */
  function itemRow(n: number, createdAt: unknown, idAt: Date): Row {
    const row: Row = {
      _id: itemIdAt(idAt, n),
      user_id: memberId(100 + n),
      campaign_id: campaignId(21),
    };
    if (createdAt !== undefined) row.created_at = createdAt;
    return row;
  }

  /** A read cursor of member `n` (the unique key is the member). */
  function cursorRow(n: number, readThrough: unknown, updatedAt: unknown): Row {
    const row: Row = {
      _id: cursorId(n),
      user_id: memberId(200 + n),
      createdAt: daysAgo(500),
    };
    if (readThrough !== undefined) row.read_through_at = readThrough;
    if (updatedAt !== undefined) row.updatedAt = updatedAt;
    return row;
  }

  /** Five old items and four old cursors, one fresh of each, no threads. */
  function campaignWorld(): World {
    const items = [1, 2, 3, 4, 5].map((n) =>
      itemRow(n, daysAgo(400 + 10 * (6 - n)), daysAgo(400 + 10 * (6 - n))),
    );
    items.push(itemRow(6, daysAgo(30), daysAgo(30)));
    const cursors = [1, 2, 3, 4].map((n) =>
      cursorRow(n, daysAgo(400), daysAgo(390)),
    );
    cursors.push(cursorRow(5, daysAgo(400), daysAgo(3)));
    return { items, cursors };
  }

  it('20-campaign-purge-pages-to-its-cap-and-the-next-run-continues', async () => {
    const first = {
      dryRun: false,
      now: NOW,
      maxCampaignRows: 3,
      campaignPageSize: 2,
    };
    const rest = { dryRun: false, now: NOW };
    await replay(
      '20-campaign-purge-pages-to-its-cap-and-the-next-run-continues',
      { first, rest },
      async () => ({
        first: await sweepOf(service, first),
        rest: await sweepOf(service, rest),
      }),
      () => seed(campaignWorld(), 'on'),
    );
  });

  it('21-campaign-dry-run-counts-one-past-its-cap', async () => {
    const options = { dryRun: true, now: NOW, maxCampaignRows: 2 };
    await replay(
      '21-campaign-dry-run-counts-one-past-its-cap',
      options,
      () => sweepOf(service, options),
      () => seed(campaignWorld(), 'off'),
    );
  });

  it('22-an-uncapped-campaign-dry-run-counts-every-row-with-no-limit', async () => {
    // The recorded call shows Infinity as null (JSON); the trace shows the
    // counts sent with no `limit`.
    const options = { dryRun: true, now: NOW, maxCampaignRows: Infinity };
    await replay(
      '22-an-uncapped-campaign-dry-run-counts-every-row-with-no-limit',
      options,
      () => sweepOf(service, options),
      () => seed(campaignWorld(), 'off'),
    );
  });

  it('23-campaign-rows-at-the-line-and-in-each-stored-form', async () => {
    const options = { dryRun: false, now: NOW };
    const old = daysAgo(400);
    await replay(
      '23-campaign-rows-at-the-line-and-in-each-stored-form',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            items: [
              // One millisecond past the line, its id a second before it: goes.
              itemRow(1, justBefore(CUTOFF), justBefore(CUTOFF)),
              // Exactly at the line: stays.
              itemRow(2, CUTOFF, CUTOFF),
              // Old, but its id was minted after the line: the id bound keeps it.
              itemRow(3, old, daysAgo(10)),
              // Its id is old, its delivery recent: stays.
              itemRow(4, daysAgo(10), old),
              // A null, an absent and a text delivery time: each stays.
              itemRow(5, null, old),
              itemRow(6, undefined, old),
              itemRow(7, '2024-01-01T00:00:00.000Z', old),
            ],
            cursors: [
              // Neither moved nor written for a year, by a millisecond: goes.
              cursorRow(1, old, justBefore(CUTOFF)),
              // Written exactly at the line: stays.
              cursorRow(2, old, CUTOFF),
              // Moved exactly at the line: stays.
              cursorRow(3, CUTOFF, old),
              // A null and an absent read time: each stays.
              cursorRow(4, null, old),
              cursorRow(5, undefined, old),
              // No write time stored: stays.
              cursorRow(6, old, undefined),
            ],
          },
          'on',
        ),
    );
  });

  it('24-a-campaign-page-of-exactly-the-page-size-reads-one-more-page', async () => {
    const options = { dryRun: false, now: NOW, campaignPageSize: 2 };
    await replay(
      '24-a-campaign-page-of-exactly-the-page-size-reads-one-more-page',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            items: [1, 2].map((n) => itemRow(n, daysAgo(400), daysAgo(400))),
            cursors: [1, 2].map((n) =>
              cursorRow(n, daysAgo(400), daysAgo(390)),
            ),
          },
          'on',
        ),
    );
  });

  it('25-a-campaign-cap-of-zero-deletes-nothing-and-reports-more', async () => {
    const options = { dryRun: false, now: NOW, maxCampaignRows: 0 };
    await replay(
      '25-a-campaign-cap-of-zero-deletes-nothing-and-reports-more',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('26-a-cursor-moved-after-its-page-was-read-is-kept', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '26-a-cursor-moved-after-its-page-was-read-is-kept',
      options,
      () => {
        // The member reads their updates between the page read and the
        // delete: the delete repeats the rule, so this cursor stays.
        arrangeCall('campaignCursors', 'deleteMany', 1, {
          before: () =>
            reader
              .collection(CAMPAIGN_CURSORS)
              .updateOne(
                { _id: cursorId(2) },
                { $set: { read_through_at: NOW, updatedAt: NOW } },
              ),
        });
        return sweepOf(service, options);
      },
      () => seed(campaignWorld(), 'on'),
    );
  });

  it('27-the-missing-order-read-fails-and-no-thread-goes', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '27-the-missing-order-read-fails-and-no-thread-goes',
      options,
      () => {
        arrangeCall('missingOrders', 'find', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('28-the-campaign-item-count-fails-in-a-dry-run', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '28-the-campaign-item-count-fails-in-a-dry-run',
      options,
      () => {
        arrangeCall('campaignItems', 'countDocuments', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'off'),
    );
  });

  it('29-the-cursor-count-fails-in-a-dry-run-after-the-items-were-counted', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '29-the-cursor-count-fails-in-a-dry-run-after-the-items-were-counted',
      options,
      () => {
        arrangeCall('campaignCursors', 'countDocuments', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'off'),
    );
  });

  it('30-the-campaign-item-page-read-fails-after-the-threads-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '30-the-campaign-item-page-read-fails-after-the-threads-went',
      options,
      () => {
        arrangeCall('campaignItems', 'find', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('31-the-campaign-item-delete-is-refused-after-its-page-was-read', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '31-the-campaign-item-delete-is-refused-after-its-page-was-read',
      options,
      () => {
        arrangeCall('campaignItems', 'deleteMany', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('32-the-cursor-page-read-fails-after-the-items-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '32-the-cursor-page-read-fails-after-the-items-went',
      options,
      () => {
        arrangeCall('campaignCursors', 'find', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('33-the-cursor-delete-is-refused-after-its-page-was-read', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '33-the-cursor-delete-is-refused-after-its-page-was-read',
      options,
      () => {
        arrangeCall('campaignCursors', 'deleteMany', 1, { fail: true });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });
});
