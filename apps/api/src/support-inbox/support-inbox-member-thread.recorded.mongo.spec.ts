import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from '../test-support/recorded-boot';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { recordedServiceCalls } from '../test-support/recorded-service-call';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';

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
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 8. `SupportInboxService.getOrCreateMemberThread`, the member's own
 * in-app chat, recorded call by call on the code before its write and its
 * read after a lost race move behind the data-access layer. No admin route
 * reaches it, and the member's send route (recorded by Part 4) cannot reach
 * its duplicate-key catch: on MongoDB 8 two upserts on the same unique key
 * never raise 11000, the server retries the loser itself. So each step calls
 * the method on a real replica set and records what its one caller reads (the
 * chat's id) or what it throws, every Nest log line, the rows changed in
 * `support_threads`, and every driver command against the chats, whole and in
 * the order its keys were sent. Recorded once, then left unchanged.
 *
 * The steps cover a first chat, an existing one (its retention moved forward,
 * or kept when later), a lost race (the store refuses the write with 11000 and
 * the winner's chat is read), a lost race whose winner is gone or belongs to
 * another member, the refusals that are not a duplicate (11001, 11000 as
 * text, any other failure), a chat under the key that is another member's or
 * nobody's, a member id in capitals, an id that is not one, a link stored as
 * the member's id in text, and a failure of the read after a lost race.
 *
 * Every step stores the same rows again before it runs, through a second
 * connection, and resets the id generator, so a step replays alone. Two decoy
 * chats are stored first in every step: another member's in-app chat, and a
 * LINE chat whose LINE id is this member's id.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);

const MEMBER = '64b5000000000000000000a1';
const OTHER_MEMBER = '64b5000000000000000000a2';
const DECOY_MEMBER = '64b5000000000000000000a9';
const MEMBER_THREAD = '64b5000000000000000000c1';
const DECOY_IN_APP_THREAD = '64b5000000000000000000c8';
const DECOY_LINE_THREAD = '64b5000000000000000000c9';
const THREADS = 'support_threads';
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-member-thread',
);

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

const oid = (hex: string) => new Types.ObjectId(hex);

/** Extended JSON that keeps an ObjectId, a Date and a Map's order. */
function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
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

/** Every driver command against the chats during one step, as sent. */
function exactCommandLog(connection: () => Connection): EffectSource {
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
    begin() {
      seen.length = 0;
      stop();
      listener = (event) => {
        if (event.command[event.commandName] !== THREADS) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!DROPPED_COMMAND_FIELDS.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
      };
      client().on('commandStarted', listener);
    },
    end() {
      stop();
      return seen.splice(0);
    },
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
            lines.push([level, String(message)]);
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

/** The member's in-app chat as the service stores one, with `over` on top. */
const inAppThread = (id: string, member: string, over: Row = {}): Row => ({
  _id: oid(id),
  channel: 'in_app',
  channel_user_id: member,
  gogocash_user_id: oid(member),
  linked_how: 'app_session',
  status: 'open',
  last_inbound_at: ago(60),
  messaging_window_ends_at: null,
  last_message_at: ago(60),
  retain_until: ago(-60 * 24 * 700),
  createdAt: ago(60 * 24),
  updatedAt: ago(60),
  __v: 0,
  ...over,
});

/** Stored first in every step: another member's chat, and a LINE chat under this member's id. */
const DECOYS: Row[] = [
  inAppThread(DECOY_IN_APP_THREAD, DECOY_MEMBER),
  {
    _id: oid(DECOY_LINE_THREAD),
    channel: 'line_oa',
    channel_user_id: MEMBER,
    gogocash_user_id: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: ago(30),
    messaging_window_ends_at: null,
    last_message_at: ago(30),
    retain_until: ago(-60 * 24 * 700),
    createdAt: ago(60 * 24),
    updatedAt: ago(30),
    __v: 0,
  },
];

/** A refusal the store would raise, with its code. */
const refusal = (code: unknown) => () =>
  Object.assign(new Error('made-up refusal of the chat write'), { code });

type Step = {
  name: string;
  member: string;
  /** Chats stored after the decoys. */
  stored?: Row[];
  /** The upsert's query rejects with this error instead of being sent. */
  upsertFails?: () => Error;
  /** The read after a lost race rejects with this error instead of being sent. */
  readFails?: () => Error;
};

const STEPS: Step[] = [
  { name: '01-creates-the-members-first-chat', member: MEMBER },
  {
    name: '02-finds-the-members-chat-and-moves-its-retention',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, { retain_until: ago(60 * 24 * 30) }),
    ],
  },
  {
    name: '03-finds-the-members-chat-and-keeps-a-later-retention',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
  },
  {
    name: '04-a-lost-race-reads-the-winners-chat',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
    upsertFails: refusal(11000),
  },
  {
    name: '05-a-lost-race-whose-winner-is-gone-is-404',
    member: MEMBER,
    upsertFails: refusal(11000),
  },
  {
    name: '06-a-lost-race-to-another-members-chat-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: oid(OTHER_MEMBER),
      }),
    ],
    upsertFails: refusal(11000),
  },
  {
    name: '07-a-refusal-with-11001-is-thrown',
    member: MEMBER,
    upsertFails: refusal(11001),
  },
  {
    name: '08-a-refusal-with-11000-as-text-is-thrown',
    member: MEMBER,
    upsertFails: refusal('11000'),
  },
  {
    name: '09-a-store-failure-is-thrown',
    member: MEMBER,
    upsertFails: () => new Error('made-up failure: the chat write is down'),
  },
  {
    name: '10-another-members-chat-under-the-key-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: oid(OTHER_MEMBER),
      }),
    ],
  },
  {
    name: '11-an-unlinked-chat-under-the-key-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: null,
        linked_how: null,
      }),
    ],
  },
  {
    name: '12-a-member-id-in-capitals-makes-a-chat-then-is-404',
    member: MEMBER.toUpperCase(),
  },
  {
    name: '13-an-id-that-is-not-an-id-is-404-before-any-read',
    member: 'not-a-member-id',
  },
  {
    name: '14-a-link-stored-as-the-members-id-in-text-is-found',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER, { gogocash_user_id: MEMBER })],
  },
  {
    name: '15-the-read-after-a-lost-race-fails',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
    upsertFails: refusal(11000),
    readFails: () => new Error('made-up failure: the chat read is down'),
  },
];

/** The name a chat the step made is recorded under: the server mints its id. */
const NEW_THREAD = '<new thread>';

/** A row with its keys sorted: MongoDB lays out an upserted row in an order of its own. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Row)
        .sort()
        .map((key) => [key, sortedKeys((value as Row)[key])]),
    );
  }
  return value;
}

/**
 * What `inner` recorded, with each chat the step made named `NEW_THREAD` and
 * every row's keys sorted, so a run records the same bytes as the last.
 */
function withNewThreadsNamed(
  inner: EffectSource,
  isNew: (id: string) => boolean,
  storedIds: () => Promise<string[]>,
): EffectSource {
  return {
    begin: () => inner.begin(),
    end: async () => {
      let text = JSON.stringify(sortedKeys(await inner.end()));
      for (const id of await storedIds()) {
        if (isNew(id)) text = text.split(id).join(NEW_THREAD);
      }
      return JSON.parse(text) as unknown;
    },
  };
}

/** What the one caller reads: the chat's id, or what was thrown. */
async function outcome(
  run: () => Promise<{ _id: unknown }>,
  isNew: (id: string) => boolean,
): Promise<unknown> {
  try {
    const thread = await run();
    const id = String(thread._id);
    return { threadId: isNew(id) ? NEW_THREAD : id };
  } catch (error) {
    const thrown = error as Error & { code?: unknown };
    return {
      throws: {
        name: thrown.constructor.name,
        message: thrown.message,
        ...(error instanceof HttpException
          ? { status: error.getStatus(), body: error.getResponse() }
          : {}),
        ...(thrown.code === undefined ? {} : { code: thrown.code }),
      },
    };
  }
}

describeLocalMongo('support inbox member chat, recorded (#6468 Part 8)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let side: Connection;
  let threads: Model<SupportThreadDocument>;
  let service: SupportInboxService;
  const database = `recorded_support_member_thread_${process.pid}_${Date.now()}`;
  /** The chats stored when the step began: any other was made by the step. */
  let storedBefore = new Set<string>();
  const isNew = (id: string) => !storedBefore.has(id);
  const storedIds = async () =>
    (
      await side
        .collection(THREADS)
        .find({}, { projection: { _id: 1 } })
        .toArray()
    ).map((row) => String(row._id));
  const replay = recordedServiceCalls(RECORDINGS, {
    effects: {
      logs: nestLogLines(),
      threads: withNewThreadsNamed(
        changedRowsIn(() => side, THREADS),
        isNew,
        storedIds,
      ),
      commands: exactCommandLog(() => connection),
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
    side = await mongoose
      .createConnection(uri, { autoIndex: false, autoCreate: false })
      .asPromise();
    threads = connection.model<SupportThreadDocument>(
      SupportThread.name,
      SupportThreadSchema,
    );
    const messages = connection.model<SupportMessageDocument>(
      SupportMessage.name,
      SupportMessageSchema,
    );
    const users = connection.model<User>(User.name, UserSchema);
    const conversions = connection.model(Conversion.name, ConversionSchema);
    const missingOrders = connection.model(
      MissionOrder.name,
      MissionOrderSchema,
    );
    service = new SupportInboxService(
      new MongoSupportInboxMemberAdapter(users),
      new MongoSupportInboxMemberRecordsAdapter(
        missingOrders as never,
        undefined as never,
        conversions as never,
      ),
      new MongoSupportLineAutoAckAdapter(threads, messages, users),
      new MongoSupportInboxListAdapter(threads, users),
      new MongoSupportInboxThreadAdapter(threads, messages, users),
      new MongoSupportInboxSendAdapter(threads, messages),
      new MongoSupportInboxStoreAdapter(threads, messages),
    );
    // The unique fences, as production has them. Once built, the ready check
    // sends nothing, so no step records an index command.
    await service.ensureSupportIndexes();
    await service.requireSupportStorageReady();
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await side?.close();
    checkEveryStepReplayed(replay.unreplayed(), RECORDINGS, jestRunFilter());
  });

  function pinObjectIds(): void {
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 6]);
    objectId.index = 0;
  }

  /** Fails the first call of `method` on the chats: its query rejects and is never sent. */
  function failFirst(method: string, error: () => Error): jest.SpyInstance {
    const model = threads as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const original = model[method];
    let calls = 0;
    return jest.spyOn(model, method).mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      calls += 1;
      if (calls !== 1) return original.apply(this, args);
      const query = original.apply(this, args) as {
        exec: () => Promise<unknown>;
      };
      query.exec = () => Promise.reject(error());
      return query;
    });
  }

  it.each(STEPS.map((step) => [step.name, step] as const))(
    '%s',
    async (name, step) => {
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
      const spies: jest.SpyInstance[] = [];
      try {
        await replay(
          name,
          { method: 'getOrCreateMemberThread', member: step.member },
          async () => {
            if (step.upsertFails) {
              spies.push(failFirst('findOneAndUpdate', step.upsertFails));
            }
            if (step.readFails)
              spies.push(failFirst('findOne', step.readFails));
            return outcome(
              () => service.getOrCreateMemberThread(step.member, new Date()),
              isNew,
            );
          },
          async () => {
            await side.collection(THREADS).deleteMany({});
            await side
              .collection(THREADS)
              .insertMany(
                [...DECOYS, ...(step.stored ?? [])].map((row) => ({ ...row })),
              );
            storedBefore = new Set(await storedIds());
            pinObjectIds();
          },
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
        jest.useRealTimers();
      }
    },
  );
});
