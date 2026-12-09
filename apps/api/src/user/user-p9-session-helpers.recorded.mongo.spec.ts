import path from 'node:path';

import { HttpException } from '@nestjs/common';
import type { CommandStartedEvent } from 'mongodb';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { mergedKeyOwners, refuseIfMerged } from './merged-account-lock';
import {
  MergedAccountUnresolvedError,
  rawMergeLinkLoader,
} from './merged-account';
import { MYCASHBACK_LINK_INDEX } from './mycashback-link-index.migration';
import { writeAdjudicatedLink } from './mycashback-link-subject';
import { User, UserSchema } from './schemas/user.schema';

/**
 * #6399 Part 9, PR A: what the session helpers send and answer today, on a
 * real replica set, before their model calls move behind the data-access
 * layer (Part 9, PR B). The helpers are called with a real `Model<User>`, as
 * their callers call them: `refuseIfMerged` and `mergedKeyOwners`
 * (`merged-account-lock.ts`), `rawMergeLinkLoader` (`merged-account.ts`) and
 * `writeAdjudicatedLink` (`mycashback-link-subject.ts`).
 *
 * Each step records:
 * - `commands`: every command on the watched collections, whole, as the
 *   driver sends it (a BSON round trip with `promoteValues: false`, written as
 *   canonical Extended JSON, so a changed number type changes the file),
 *   without the per-run fields (`$db`, `$clusterTime`, `lsid`, `txnNumber`,
 *   `recoveryToken`, and the value of `readConcern.afterClusterTime`).
 *   `autocommit` and `startTransaction` stay, and `commitTransaction` and
 *   `abortTransaction` are kept, so a command that leaves the transaction
 *   changes the file. `session` says whether the command ran on the session
 *   the step handed the helper (`caller`) or on one the driver made
 *   (`implicit`): a session dropped outside a transaction changes it too;
 * - `rows`: the `users` and `p9_rollback_markers` rows the step changed, read
 *   raw and written as canonical Extended JSON with sorted fields;
 * - the answer of each call, or its error: class, status and body for an HTTP
 *   refusal, class, code and code name for a store error (the store's message
 *   names the per-run database and is left out).
 *
 * Store failures are real server refusals, with no spy: a write to a view
 * (`users_broken`), and a read through a view that refuses only the rows
 * marked `p9_refuse_read: 0` (`users_refusing`), so a chain can fail on its
 * second read. The concurrency step records its commands as a set (the
 * driver sends the two writes in no fixed order) and names the two accounts
 * by outcome (`WINNER`, `LOSER`).
 */

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;

const NOW = new Date('2026-12-05T05:00:00.000Z');
const BEFORE = new Date('2026-12-01T05:00:00.000Z');
const LATER = new Date('2026-12-05T06:00:00.000Z');

const USERS = 'users';
const MARKERS = 'p9_rollback_markers';
const BROKEN_WRITES = 'users_broken';
const REFUSING_READS = 'users_refusing';
const WATCHED = new Set([USERS, MARKERS, BROKEN_WRITES, REFUSING_READS]);
const ROW_FIELDS = {
  _id: 1,
  merged_into_user_id: 1,
  merged_account_ids: 1,
  mycashback_linked_ids: 1,
  mycashback_linked_at: 1,
  mycashback_linked_by: 1,
  anonymized_at: 1,
  deletion_requested_at: 1,
} as const;

function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(`639909${n.toString(16).padStart(18, '0')}`);
}

const NEVER = fixtureId(1);
const NULL_POINTER = fixtureId(2);
const CLOSED = fixtureId(3);
const KEPT = fixtureId(0xfa);
const UPPER = fixtureId(5);
const TEXT = fixtureId(6);
const BLANK = fixtureId(7);
const NUMBER = fixtureId(8);
const OBJECT = fixtureId(9);
const C1 = fixtureId(10);
const C2 = fixtureId(11);
const C3 = fixtureId(12);
const Y1 = fixtureId(13);
const Y2 = fixtureId(14);
const DANGLING = fixtureId(15);
const MISSING = fixtureId(16);
const NO_ROW = fixtureId(17);
const M1 = fixtureId(18);
const M2 = fixtureId(19);
/** D0 to D9: nine pointers, one past `MERGE_CHAIN_MAX_HOPS`. */
const CHAIN = Array.from({ length: 10 }, (_, index) => fixtureId(20 + index));
const L_NONE = fixtureId(40);
const L_NULL = fixtureId(41);
const L_EMPTY = fixtureId(42);
const L_HELD = fixtureId(43);
const L_ERASED = fixtureId(44);
const L_DELETING = fixtureId(45);
/** `anonymized_at` stored as the number 0: a schema cast would make it a Date. */
const L_ZERO = fixtureId(46);
/** MyCashback account ids (not `users` rows). */
const ACCOUNT_A = fixtureId(50);
const ACCOUNT_B = fixtureId(51);
const ACCOUNT_C = fixtureId(52);
const MARKER = fixtureId(60);
const LINKED_BY = 'admin:p9-recorder';

const LABELS = new Map<string, string>(
  Object.entries({
    NEVER,
    NULL_POINTER,
    CLOSED,
    KEPT,
    UPPER,
    TEXT,
    BLANK,
    NUMBER,
    OBJECT,
    C1,
    C2,
    C3,
    Y1,
    Y2,
    DANGLING,
    MISSING,
    NO_ROW,
    M1,
    M2,
    L_NONE,
    L_NULL,
    L_EMPTY,
    L_HELD,
    L_ERASED,
    L_DELETING,
    L_ZERO,
    ACCOUNT_A,
    ACCOUNT_B,
    ACCOUNT_C,
    ...Object.fromEntries(CHAIN.map((id, index) => [`D${index}`, id])),
  }).map(([label, id]) => [id.toHexString(), label]),
);

function labelOf(id: Types.ObjectId): string {
  return LABELS.get(id.toHexString()) ?? id.toHexString();
}

/** Every `users` row a step may read, seeded raw (no schema cast). */
function seedRows(): Record<string, unknown>[] {
  return [
    { _id: NEVER, username: 'never merged' },
    { _id: NULL_POINTER, merged_into_user_id: null },
    { _id: CLOSED, merged_into_user_id: KEPT },
    { _id: KEPT, merged_account_ids: [CLOSED] },
    { _id: UPPER, merged_into_user_id: KEPT.toHexString().toUpperCase() },
    { _id: TEXT, merged_into_user_id: 'not-an-id' },
    { _id: BLANK, merged_into_user_id: '' },
    { _id: NUMBER, merged_into_user_id: 42 },
    { _id: OBJECT, merged_into_user_id: { x: 1 } },
    { _id: C1, merged_into_user_id: C2 },
    { _id: C2, merged_into_user_id: C3 },
    { _id: C3 },
    { _id: Y1, merged_into_user_id: Y2 },
    { _id: Y2, merged_into_user_id: Y1 },
    { _id: DANGLING, merged_into_user_id: MISSING },
    { _id: M1, merged_into_user_id: M2 },
    { _id: M2, merged_into_user_id: 'not-an-id' },
    ...CHAIN.map((id, index) =>
      index < CHAIN.length - 1
        ? { _id: id, merged_into_user_id: CHAIN[index + 1] }
        : { _id: id },
    ),
    { _id: L_NONE, username: 'no link field' },
    { _id: L_NULL, mycashback_linked_ids: null },
    { _id: L_EMPTY, mycashback_linked_ids: [] },
    {
      _id: L_HELD,
      mycashback_linked_ids: [ACCOUNT_A],
      mycashback_linked_at: BEFORE,
      mycashback_linked_by: 'admin:earlier',
    },
    { _id: L_ERASED, anonymized_at: BEFORE, deletion_requested_at: null },
    { _id: L_DELETING, deletion_requested_at: BEFORE, anonymized_at: null },
    { _id: L_ZERO, anonymized_at: 0 },
  ];
}

const { BSON } = mongoose.mongo;

/** As the driver puts it on the wire, in canonical Extended JSON. */
function wire(value: Record<string, unknown>): unknown {
  return BSON.EJSON.serialize(
    BSON.deserialize(BSON.serialize(value, { ignoreUndefined: false }), {
      promoteValues: false,
    }),
    { relaxed: false },
  );
}

/** A helper's answer in canonical Extended JSON (an ObjectId and its hex differ). */
function answerJson(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  return (
    BSON.EJSON.serialize({ value }, { relaxed: false }) as {
      value: unknown;
    }
  ).value;
}

function errorJson(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      class: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
      message: error.message,
    };
  }
  if (error instanceof MergedAccountUnresolvedError) {
    return {
      class: error.name,
      reason: error.reason,
      at: error.at,
      message: error.message,
    };
  }
  if (error instanceof mongoose.mongo.MongoServerError) {
    return {
      class: error.constructor.name,
      code: error.code ?? null,
      codeName: error.codeName ?? null,
      ...(error.code === 11000
        ? {
            keyPattern: answerJson(error.keyPattern),
            keyValue: answerJson(error.keyValue),
          }
        : {}),
    };
  }
  const named = error as { constructor?: { name?: string }; message?: unknown };
  return {
    class: named?.constructor?.name ?? typeof error,
    message: String(named?.message ?? error),
  };
}

async function outcome(call: () => Promise<unknown>): Promise<unknown> {
  try {
    return { answer: answerJson(await call()) };
  } catch (error) {
    return { error: errorJson(error) };
  }
}

/** The ids a step's effects should name by role instead of by value. */
let relabel = new Map<string, string>();
/** True for a step whose commands start together (recorded as a set). */
let unordered = false;
/** The session a step hands the helper, to tell its commands apart. */
let callerSession: ClientSession | undefined;

function relabelled(value: unknown): unknown {
  let text = JSON.stringify(value);
  for (const [hex, label] of relabel) text = text.split(hex).join(label);
  return JSON.parse(text);
}

function sessionBytes(id: unknown): string {
  const binary = (id as { buffer?: Uint8Array } | undefined)?.buffer;
  return binary ? Buffer.from(binary).toString('hex') : '';
}

function commandLog(connection: () => Connection): EffectSource {
  let seen: unknown[] = [];
  const started = ({ commandName, command }: CommandStartedEvent): void => {
    const ends =
      commandName === 'commitTransaction' || commandName === 'abortTransaction';
    if (!ends && !WATCHED.has(command[commandName] as string)) return;
    const {
      $db: _database,
      $clusterTime: _clusterTime,
      lsid,
      txnNumber: _transactionNumber,
      recoveryToken: _recoveryToken,
      ...body
    } = command;
    const readConcern = body.readConcern as Record<string, unknown> | undefined;
    if (readConcern?.afterClusterTime !== undefined) {
      body.readConcern = { ...readConcern, afterClusterTime: 'session-time' };
    }
    const own = sessionBytes((lsid as { id?: unknown } | undefined)?.id);
    const caller = sessionBytes(callerSession?.id?.id);
    seen.push({
      command: commandName,
      session: caller !== '' && own === caller ? 'caller' : 'implicit',
      body: wire(body),
    });
  };
  return {
    begin() {
      seen = [];
      connection().getClient().on('commandStarted', started);
    },
    end() {
      connection().getClient().off('commandStarted', started);
      return seen.splice(0);
    },
  };
}

type RowChange = { op: 'inserted' | 'updated' | 'deleted'; row: unknown };

function sortedFields(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}

function changedRows(
  connection: () => Connection,
  collection: string,
): EffectSource {
  let before = new Map<string, string>();
  const read = async () => {
    const rows = await connection()
      .db!.collection(collection)
      .find(
        {},
        {
          projection: collection === USERS ? ROW_FIELDS : undefined,
          sort: { _id: 1 },
          promoteValues: false,
        },
      )
      .toArray();
    return new Map(
      rows.map((row) => [
        String(row._id),
        JSON.stringify(
          sortedFields(
            BSON.EJSON.serialize(row, { relaxed: false }) as Record<
              string,
              unknown
            >,
          ),
        ),
      ]),
    );
  };
  return {
    async begin() {
      before = await read();
    },
    async end(): Promise<RowChange[]> {
      const after = await read();
      const changes: RowChange[] = [];
      for (const [id, text] of after) {
        const prior = before.get(id);
        if (prior === undefined)
          changes.push({ op: 'inserted', row: JSON.parse(text) });
        else if (prior !== text)
          changes.push({ op: 'updated', row: JSON.parse(text) });
      }
      for (const [id, text] of before) {
        if (!after.has(id))
          changes.push({ op: 'deleted', row: JSON.parse(text) });
      }
      return changes;
    },
  };
}

describeMongo('the session helpers before the Part 9 move', () => {
  jest.setTimeout(90_000);
  let connection: Connection;
  let users: Model<User>;
  let brokenWrites: Model<User>;
  let refusingReads: Model<User>;
  let session: ClientSession | undefined;
  const db = () => connection;
  const commands = commandLog(db);
  const rows = [USERS, MARKERS].map(
    (name) => [name, changedRows(db, name)] as const,
  );
  const replay = recordedServiceCalls(
    path.join(
      __dirname,
      '..',
      'test-support',
      'recorded',
      'user-p9-session-helpers',
    ),
    {
      effects: {
        mongo: {
          async begin() {
            for (const [, source] of rows) await source.begin();
            commands.begin();
          },
          async end() {
            // Stop listening before the row reads, so only the step's own
            // commands are logged.
            let sent = commands.end() as unknown[];
            const changes: Record<string, unknown> = {};
            for (const [name, source] of rows)
              changes[name] = await source.end();
            sent = relabelled(sent) as unknown[];
            if (unordered) {
              sent = [
                {
                  concurrent: sent
                    .map((entry) => ({ entry, text: JSON.stringify(entry) }))
                    .sort((a, b) =>
                      a.text < b.text ? -1 : a.text > b.text ? 1 : 0,
                    )
                    .map(({ entry }) => entry),
                },
              ];
            }
            return { commands: sent, rows: relabelled(changes) };
          },
        },
      },
    },
  );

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
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          mongoUri!,
          `recorded_user_p9_session_helpers_${process.pid}`,
        ),
        { autoIndex: false, autoCreate: false, monitorCommands: true },
      )
      .asPromise();
    users = connection.model<User>(User.name, UserSchema);
    await users.createCollection();
    await connection.db!.createCollection(MARKERS);
    // The unique partial index production builds, so the duplicate is real.
    await connection.db!.collection(USERS).createIndex(
      { ...MYCASHBACK_LINK_INDEX.key },
      {
        name: MYCASHBACK_LINK_INDEX.name,
        unique: true,
        partialFilterExpression: {
          ...MYCASHBACK_LINK_INDEX.partialFilterExpression,
        },
      },
    );
    await createFailingView(connection, USERS, BROKEN_WRITES);
    // Refuses only a row marked `p9_refuse_read: 0` ($divide by zero), so a
    // walk can fail on its second read and pass its first.
    await connection.db!.createCollection(REFUSING_READS, {
      viewOn: USERS,
      pipeline: [
        {
          $match: {
            $expr: {
              $gt: [{ $divide: [1, { $ifNull: ['$p9_refuse_read', 1] }] }, 0],
            },
          },
        },
      ],
    });
    brokenWrites = connection.model<User>(
      'UserBrokenWrites',
      UserSchema,
      BROKEN_WRITES,
    );
    refusingReads = connection.model<User>(
      'UserRefusingReads',
      UserSchema,
      REFUSING_READS,
    );
  });

  beforeEach(async () => {
    jest.setSystemTime(NOW);
    relabel = new Map();
    unordered = false;
    callerSession = undefined;
    await connection.db!.collection(USERS).deleteMany({});
    await connection.db!.collection(MARKERS).deleteMany({});
    await connection.db!.collection(USERS).insertMany(seedRows());
  });

  afterEach(async () => {
    if (session?.inTransaction()) await session.abortTransaction();
    await session?.endSession();
    session = undefined;
  });

  afterAll(async () => {
    jest.useRealTimers();
    if (connection?.readyState === 1) {
      await connection.dropDatabase();
      await connection.close();
    }
    expect(replay.unreplayed()).toEqual([]);
  });

  /** A new session, handed to the helper; no transaction yet. */
  async function idleSession(): Promise<ClientSession> {
    session = await connection.startSession();
    callerSession = session;
    return session;
  }

  /**
   * Opens a transaction that first writes `set` on `member` and a marker
   * row, as a caller's lock does before it calls a helper.
   */
  async function transactionThatWrote(
    member: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<ClientSession> {
    const opened = await idleSession();
    opened.startTransaction();
    if (Object.keys(set).length > 0) {
      await connection
        .db!.collection(USERS)
        .updateOne({ _id: member }, { $set: set }, { session: opened });
    }
    await connection
      .db!.collection(MARKERS)
      .insertOne({ _id: MARKER, step: 'p9' }, { session: opened });
    return opened;
  }

  async function refuseReadsOf(...ids: Types.ObjectId[]): Promise<void> {
    await connection
      .db!.collection(USERS)
      .updateMany({ _id: { $in: ids } }, { $set: { p9_refuse_read: 0 } });
  }

  /** Calls in order; the answer or error of each, by label. */
  async function each(
    ids: Types.ObjectId[],
    call: (id: Types.ObjectId) => Promise<unknown>,
  ): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const id of ids) out[labelOf(id)] = await outcome(() => call(id));
    return out;
  }

  // ---- S1: refuseIfMerged (merged-account-lock.ts) ----

  const refuse = (id: Types.ObjectId, with_?: ClientSession) =>
    refuseIfMerged(users, id, with_);

  for (const [name, ids] of [
    ['s1-01-no-row-resolves', [NO_ROW]],
    ['s1-02-not-merged-resolves', [NEVER, NULL_POINTER]],
    ['s1-03-objectid-pointer-refuses', [CLOSED]],
    ['s1-04-hex-string-pointer-refuses', [UPPER]],
    ['s1-05-malformed-pointers-refuse', [TEXT, BLANK, NUMBER, OBJECT]],
  ] as const) {
    it(name, async () => {
      await replay(
        name,
        {
          helper: 'refuseIfMerged',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => refuse(id)),
      );
    });
  }

  it('s1-06-transaction-sees-its-own-pointer-then-aborts', async () => {
    let tx!: ClientSession;
    await replay(
      's1-06-transaction-sees-its-own-pointer-then-aborts',
      {
        helper: 'refuseIfMerged',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() => refuse(NEVER));
        const inTransaction = await outcome(() => refuse(NEVER, tx));
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
      async () => {
        tx = await transactionThatWrote(NEVER, { merged_into_user_id: KEPT });
      },
    );
    expect(
      await connection.db!.collection(USERS).findOne({ _id: NEVER }),
    ).not.toHaveProperty('merged_into_user_id');
  });

  it('s1-07-idle-session-reads-on-the-callers-session', async () => {
    const idle = await idleSession();
    await replay(
      's1-07-idle-session-reads-on-the-callers-session',
      { helper: 'refuseIfMerged', member: 'CLOSED', session: 'idle' },
      () => outcome(() => refuse(CLOSED, idle)),
    );
  });

  it('s1-08-store-failure-rejects-unchanged', async () => {
    await refuseReadsOf(NEVER);
    await replay(
      's1-08-store-failure-rejects-unchanged',
      { helper: 'refuseIfMerged', member: 'NEVER', store: REFUSING_READS },
      () => outcome(() => refuseIfMerged(refusingReads, NEVER)),
    );
  });

  // ---- S2: mergedKeyOwners (merged-account-lock.ts) ----

  const owners = (
    id: Types.ObjectId,
    with_?: ClientSession,
    model: Pick<Model<User>, 'findOne'> = users,
  ) => mergedKeyOwners(model, id, with_);

  for (const [name, ids] of [
    ['s2-01-no-row-is-null', [NO_ROW]],
    ['s2-02-not-merged-is-null', [NEVER, NULL_POINTER]],
    ['s2-03-one-hop', [CLOSED]],
    ['s2-04-two-hops', [C1]],
    ['s2-05-hex-string-hop', [UPPER]],
    [
      's2-06-malformed-start-stops-at-the-member',
      [TEXT, BLANK, NUMBER, OBJECT],
    ],
    ['s2-07-malformed-mid-chain-stops-where-the-walk-stopped', [M1]],
    ['s2-08-cycle-stops-where-the-walk-stopped', [Y1]],
    ['s2-09-nine-hops-stop-at-the-cap', [CHAIN[0]]],
    ['s2-10-pointer-to-a-missing-row-stops-at-the-member', [DANGLING]],
  ] as const) {
    it(name, async () => {
      await replay(
        name,
        {
          helper: 'mergedKeyOwners',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => owners(id)),
      );
    });
  }

  it('s2-11-transaction-sees-its-own-pointer', async () => {
    let tx!: ClientSession;
    await replay(
      's2-11-transaction-sees-its-own-pointer',
      {
        helper: 'mergedKeyOwners',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() => owners(NEVER));
        const inTransaction = await outcome(() => owners(NEVER, tx));
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
      async () => {
        tx = await transactionThatWrote(NEVER, { merged_into_user_id: KEPT });
      },
    );
  });

  it('s2-12-idle-session-reads-on-the-callers-session', async () => {
    const idle = await idleSession();
    await replay(
      's2-12-idle-session-reads-on-the-callers-session',
      { helper: 'mergedKeyOwners', member: 'C1', session: 'idle' },
      () => outcome(() => owners(C1, idle)),
    );
  });

  it('s2-13-store-failure-on-the-second-read-rejects', async () => {
    await refuseReadsOf(KEPT);
    await replay(
      's2-13-store-failure-on-the-second-read-rejects',
      {
        helper: 'mergedKeyOwners',
        member: 'CLOSED',
        store: REFUSING_READS,
        refused: ['KEPT'],
      },
      () => outcome(() => owners(CLOSED, undefined, refusingReads)),
    );
  });

  it('s2-14-store-failure-on-the-first-read-rejects', async () => {
    await refuseReadsOf(CLOSED);
    await replay(
      's2-14-store-failure-on-the-first-read-rejects',
      {
        helper: 'mergedKeyOwners',
        member: 'CLOSED',
        store: REFUSING_READS,
        refused: ['CLOSED'],
      },
      () => outcome(() => owners(CLOSED, undefined, refusingReads)),
    );
  });

  // ---- S3: rawMergeLinkLoader (merged-account.ts) ----

  for (const [name, ids] of [
    ['s3-01-no-row-is-null', [NO_ROW]],
    ['s3-02-not-merged-rows-as-stored', [NEVER, NULL_POINTER]],
    ['s3-03-objectid-pointer-as-stored', [CLOSED]],
    [
      's3-04-hex-and-malformed-pointers-as-stored',
      [UPPER, TEXT, BLANK, NUMBER, OBJECT],
    ],
  ] as const) {
    it(name, async () => {
      await replay(
        name,
        {
          helper: 'rawMergeLinkLoader',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => rawMergeLinkLoader(users)(id)),
      );
    });
  }

  it('s3-05-transaction-sees-its-own-pointer', async () => {
    let tx!: ClientSession;
    await replay(
      's3-05-transaction-sees-its-own-pointer',
      {
        helper: 'rawMergeLinkLoader',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() =>
          rawMergeLinkLoader(users)(NEVER),
        );
        const inTransaction = await outcome(() =>
          rawMergeLinkLoader(users, tx)(NEVER),
        );
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
      async () => {
        tx = await transactionThatWrote(NEVER, { merged_into_user_id: KEPT });
      },
    );
  });

  it('s3-06-idle-session-and-null-session', async () => {
    const idle = await idleSession();
    await replay(
      's3-06-idle-session-and-null-session',
      {
        helper: 'rawMergeLinkLoader',
        member: 'CLOSED',
        calls: ['idle session', 'null session'],
      },
      async () => ({
        idleSession: await outcome(() =>
          rawMergeLinkLoader(users, idle)(CLOSED),
        ),
        nullSession: await outcome(() =>
          rawMergeLinkLoader(users, null)(CLOSED),
        ),
      }),
    );
  });

  it('s3-07-store-failure-rejects', async () => {
    await refuseReadsOf(CLOSED);
    await replay(
      's3-07-store-failure-rejects',
      { helper: 'rawMergeLinkLoader', member: 'CLOSED', store: REFUSING_READS },
      () => outcome(() => rawMergeLinkLoader(refusingReads)(CLOSED)),
    );
  });

  // ---- S4 and S5: writeAdjudicatedLink (mycashback-link-subject.ts) ----

  const link = (
    userId: Types.ObjectId,
    accountId: Types.ObjectId,
    with_?: ClientSession,
    model: Pick<Model<User>, 'updateOne' | 'findOne'> = users,
  ) =>
    writeAdjudicatedLink(model, {
      userId,
      accountId,
      linkedBy: LINKED_BY,
      ...(with_ ? { session: with_ } : {}),
    });

  for (const [name, member, account] of [
    ['s4-01-links-a-member-with-no-link-field', L_NONE, ACCOUNT_B],
    ['s4-02-links-a-member-with-a-null-link', L_NULL, ACCOUNT_B],
    ['s4-03-links-a-member-with-an-empty-link', L_EMPTY, ACCOUNT_B],
    ['s4-04-member-already-linked-gained-a-link', L_HELD, ACCOUNT_B],
    ['s4-05-erased-member-is-refused', L_ERASED, ACCOUNT_B],
    ['s4-06-deleting-member-is-refused', L_DELETING, ACCOUNT_B],
    ['s4-07-no-row-answers-user-gained-link', NO_ROW, ACCOUNT_B],
    [
      's4-08-account-held-by-another-member-is-rejected-by-the-index',
      L_NONE,
      ACCOUNT_A,
    ],
    // The write misses (0 is not null) and the raw re-read sees a falsy 0, so
    // no refusal: a hydrated re-read would cast it to Date(0) and refuse.
    ['s4-17-re-read-answers-the-stored-value-not-a-cast', L_ZERO, ACCOUNT_B],
  ] as const) {
    it(name, async () => {
      await replay(
        name,
        {
          helper: 'writeAdjudicatedLink',
          member: labelOf(member),
          account: labelOf(account),
          linkedBy: LINKED_BY,
          session: 'none',
        },
        () => outcome(() => link(member, account)),
      );
    });
  }

  it('s4-09-same-call-twice-links-once', async () => {
    await replay(
      's4-09-same-call-twice-links-once',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        calls: [NOW.toISOString(), LATER.toISOString()],
      },
      async () => {
        const first = await outcome(() => link(L_NONE, ACCOUNT_B));
        jest.setSystemTime(LATER);
        const second = await outcome(() => link(L_NONE, ACCOUNT_B));
        return { first, second };
      },
    );
  });

  for (const [name, end] of [
    ['s4-10-abort-rolls-the-link-and-marker-back', 'abort'],
    ['s4-11-commit-keeps-the-link-and-marker', 'commit'],
  ] as const) {
    it(name, async () => {
      let tx!: ClientSession;
      await replay(
        name,
        {
          helper: 'writeAdjudicatedLink',
          member: 'L_NONE',
          account: 'ACCOUNT_B',
          transactionWrote: { marker: true },
          calls: ['transaction session', end],
        },
        async () => {
          const answer = await outcome(() => link(L_NONE, ACCOUNT_B, tx));
          if (end === 'abort') await tx.abortTransaction();
          else await tx.commitTransaction();
          return answer;
        },
        async () => {
          tx = await transactionThatWrote(NEVER, {});
        },
      );
    });
  }

  it('s4-12-re-read-in-the-transaction-sees-its-own-erasure', async () => {
    let tx!: ClientSession;
    await replay(
      's4-12-re-read-in-the-transaction-sees-its-own-erasure',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        transactionWrote: { anonymized_at: BEFORE.toISOString() },
        calls: ['transaction session', 'abort'],
      },
      async () => {
        const answer = await outcome(() => link(L_NONE, ACCOUNT_B, tx));
        await tx.abortTransaction();
        return answer;
      },
      async () => {
        tx = await transactionThatWrote(L_NONE, { anonymized_at: BEFORE });
      },
    );
  });

  it('s4-13-idle-session-writes-on-the-callers-session', async () => {
    const idle = await idleSession();
    await replay(
      's4-13-idle-session-writes-on-the-callers-session',
      {
        helper: 'writeAdjudicatedLink',
        members: ['L_NONE', 'L_HELD'],
        account: 'ACCOUNT_B',
        session: 'idle',
      },
      async () => ({
        L_NONE: await outcome(() => link(L_NONE, ACCOUNT_B, idle)),
        L_HELD: await outcome(() => link(L_HELD, ACCOUNT_B, idle)),
      }),
    );
  });

  it('s4-14-two-links-at-once-one-wins', async () => {
    unordered = true;
    await replay(
      's4-14-two-links-at-once-one-wins',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        accounts: ['ACCOUNT_B', 'ACCOUNT_C'],
        at: 'once',
      },
      async () => {
        const accounts = [ACCOUNT_B, ACCOUNT_C];
        const answers = await Promise.all(
          accounts.map((account) => link(L_NONE, account)),
        );
        const winner = answers.indexOf('linked');
        expect(winner).toBeGreaterThanOrEqual(0);
        relabel = new Map([
          [accounts[winner].toHexString(), 'WINNER'],
          [accounts[1 - winner].toHexString(), 'LOSER'],
        ]);
        return [...answers].sort();
      },
    );
  });

  it('s4-15-store-failure-on-the-write-rejects', async () => {
    const failingWrite = {
      updateOne: brokenWrites.updateOne.bind(brokenWrites),
      findOne: users.findOne.bind(users),
    } as unknown as Pick<Model<User>, 'updateOne' | 'findOne'>;
    await replay(
      's4-15-store-failure-on-the-write-rejects',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        store: { updateOne: BROKEN_WRITES, findOne: USERS },
      },
      () => outcome(() => link(L_NONE, ACCOUNT_B, undefined, failingWrite)),
    );
  });

  it('s4-16-store-failure-on-the-re-read-rejects', async () => {
    await refuseReadsOf(L_HELD);
    const failingRead = {
      updateOne: users.updateOne.bind(users),
      findOne: refusingReads.findOne.bind(refusingReads),
    } as unknown as Pick<Model<User>, 'updateOne' | 'findOne'>;
    await replay(
      's4-16-store-failure-on-the-re-read-rejects',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_HELD',
        account: 'ACCOUNT_B',
        store: { updateOne: USERS, findOne: REFUSING_READS },
      },
      () => outcome(() => link(L_HELD, ACCOUNT_B, undefined, failingRead)),
    );
  });
});
