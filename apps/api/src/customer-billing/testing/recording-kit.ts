import {
  HttpException,
  Logger,
  Module,
  ServiceUnavailableException,
  type DynamicModule,
} from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Pieces the #6404 Part 1 recorded specs share (the customer billing routes
 * and the GoGoPass billing service calls). Test-only: no production file
 * imports this.
 *
 * Every helper that breaks the store puts it back in `finally`, so a step
 * leaves the database as it found it and no step depends on the ones before.
 */
export type Row = Record<string, unknown>;

/**
 * A row-change effect whose inserted rows have their top-level keys sorted.
 * A row an upsert creates is laid out by the server in an order of its own
 * that changes from run to run (two recordings of one step differed only in
 * where `source` sat); the replay ignores key order, but a re-record would
 * not be byte-identical. Updated and deleted rows keep their stored order.
 */
export function insertedRowsSorted(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () =>
      ((await source.end()) as Array<{ op: string; row: Row }>).map((change) =>
        change.op === 'inserted'
          ? {
              ...change,
              row: Object.fromEntries(
                Object.entries(change.row).sort(([a], [b]) =>
                  a < b ? -1 : a > b ? 1 : 0,
                ),
              ),
            }
          : change,
      ),
  };
}

/**
 * A fixed, synthetic id: `6404`, a group byte and a counter, so a recording
 * names the same row on every run.
 */
export function idOf(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6404${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}

/**
 * Pins what `new Types.ObjectId()` mints (the clock is frozen by the spec);
 * call it again before a step to restart the counter.
 */
export function pinObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 4, 1]);
  objectId.index = 0;
}

/**
 * A command value as JSON keeps it exactly: dates, ids and patterns in a
 * tagged form, any other BSON value by its type and text.
 */
function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp') {
      return { $regex: bson.pattern ?? '', $flags: bson.options ?? '' };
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

/** Fields the driver sets per session or per call, never by the code. */
const SESSION_FIELDS = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);

type StartedEvent = { commandName: string; command: Row; requestId: number };
type FinishedEvent = { requestId: number };

/**
 * Every driver command naming one of `collections()` during one step, whole
 * and in the order its keys were sent, as one JSON text per command. The
 * command is read as the driver puts it on the wire (a BSON round trip), so
 * the filter, the projection, the sort, the limit, `maxTimeMS` (none of these
 * reads sets one today) and every option are pinned, key order included.
 * Only the session fields are dropped. `countDocuments` is an `aggregate` on
 * the wire. The spec reads and writes its own rows through a second
 * connection, so nothing but the code under record is in this log.
 *
 * Commands are listed in the order they started, unless `sorted()` says the
 * step starts reads together (`Promise.all`): those wait for pooled
 * connections in no fixed order, so the step's list is sorted instead, which
 * still pins every command and how many times it was sent. Before it answers,
 * the log waits (at most 3 s) until every command it saw has finished and
 * none has started for 25 ms, so a read still running beside a failed one is
 * in the list on every run and complete before the next step.
 */
export function wireCommandLog(
  connection: () => Connection,
  collections: () => readonly string[],
  sorted: () => boolean = () => false,
): EffectSource {
  const seen: string[] = [];
  const running = new Set<number>();
  let started: ((event: StartedEvent) => void) | undefined;
  let finished: ((event: FinishedEvent) => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (started) client().off('commandStarted', started);
    if (finished) {
      client().off('commandSucceeded', finished);
      client().off('commandFailed', finished);
    }
    started = undefined;
    finished = undefined;
  };
  return {
    begin() {
      detach();
      seen.length = 0;
      running.clear();
      const names = new Set(collections());
      started = (event) => {
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        running.add(event.requestId);
        const kept: Row = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!SESSION_FIELDS.has(key)) kept[key] = value;
        }
        const { BSON } = mongoose.mongo;
        const wire = BSON.deserialize(
          BSON.serialize(kept, { ignoreUndefined: false }),
        );
        seen.push(JSON.stringify(exact(wire)));
      };
      finished = (event) => {
        running.delete(event.requestId);
      };
      client().on('commandStarted', started);
      client().on('commandSucceeded', finished);
      client().on('commandFailed', finished);
    },
    async end() {
      // Wait until nothing is running and nothing new has started for 25 ms.
      let quietFor = 0;
      let last = seen.length;
      for (let waited = 0; waited < 3_000 && quietFor < 25; waited += 5) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        quietFor =
          running.size === 0 && seen.length === last ? quietFor + 5 : 0;
        last = seen.length;
      }
      detach();
      const commands = seen.splice(0);
      return sorted() ? commands.sort() : commands;
    },
  };
}

const NEST_LEVELS = [
  'log',
  'error',
  'warn',
  'debug',
  'verbose',
  'fatal',
] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/**
 * One log argument as text: an `Error` as its name and message, `undefined`
 * as a marker, any other value as JSON. The text is cut before its first
 * stack frame (the global exception filter logs `error.stack`, which holds
 * this machine's paths), and the database name, which a server error message
 * can carry, is replaced by `<database>`.
 */
function text(part: unknown, database: string | undefined): string {
  const raw =
    part instanceof Error
      ? `${part.name}: ${part.message}`
      : part === undefined
        ? '<undefined>'
        : typeof part === 'string'
          ? part
          : JSON.stringify(part);
  const frame = raw.indexOf('\n    at ');
  const cut = frame >= 0 ? raw.slice(0, frame) : raw;
  return database ? cut.split(database).join('<database>') : cut;
}

/**
 * Every log call during one step, in call order: the six Nest levels on an
 * instance (`Logger.prototype`) and on the static `Logger`, and `console`.
 * Each line names where it went, then its arguments as text (see `text`).
 */
export function everyLogLine(
  database: () => string | undefined = () => undefined,
): EffectSource {
  let spies: jest.SpyInstance[] = [];
  let lines: string[][] = [];
  const restore = () => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      restore();
      lines = [];
      const name = database();
      const hear =
        (via: string) =>
        (...args: unknown[]): void => {
          lines.push([via, ...args.map((part) => text(part, name))]);
        };
      for (const level of NEST_LEVELS) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation(hear(`Logger.prototype.${level}`)),
          jest.spyOn(Logger, level).mockImplementation(hear(`Logger.${level}`)),
        );
      }
      for (const method of CONSOLE_METHODS) {
        spies.push(
          jest
            .spyOn(console, method)
            .mockImplementation(hear(`console.${method}`)),
        );
      }
    },
    end() {
      restore();
      return lines.splice(0);
    },
  };
}

/** Calls made to a stand-in during one step, with a mark on each that threw. */
export type StandInLog = {
  record: (call: Row) => void;
  source: EffectSource;
};

export function standInLog(): StandInLog {
  const calls: Row[] = [];
  return {
    record: (call) => {
      calls.push(call);
    },
    source: {
      begin: () => {
        calls.length = 0;
      },
      end: () => calls.splice(0),
    },
  };
}

/** What the Quest journal stand-in answers during a step. */
export type QuestJournalState = {
  enabled: boolean;
  journal: 'required' | 'not-required' | 'unverified';
};

@Module({})
class QuestTransactionsStandInModule {}

/**
 * `CustomerBillingModule` imports `QuestTaskEngineModule` for one service:
 * `QuestTaskTransactionService`, whose `enabled` switch and
 * `durableJournalRequired()` decide whether GoGoPass is compatible with
 * Quest. The real module boots notifications, analytics, ops alerts and the
 * outbox consumers, none of which these routes reach. This stand-in replaces
 * it: it answers what `state` holds at the time of the call and logs each
 * call, and 'unverified' throws as the real service does when it cannot read
 * its fence. Its answers stand in for the quest-task-engine's own reads.
 */
export function questTransactionsStandIn(
  log: StandInLog,
  state: QuestJournalState,
): DynamicModule {
  const standIn = {
    get enabled(): boolean {
      log.record({ call: 'enabled', answered: state.enabled });
      return state.enabled;
    },
    async durableJournalRequired(): Promise<boolean> {
      log.record({ call: 'durableJournalRequired', answered: state.journal });
      if (state.journal === 'unverified') {
        throw new ServiceUnavailableException(
          'Quest task-v2 durable journal readiness could not be verified; source mutations are blocked.',
        );
      }
      return state.journal === 'required';
    },
  };
  return {
    module: QuestTransactionsStandInModule,
    providers: [{ provide: QuestTaskTransactionService, useValue: standIn }],
    exports: [QuestTaskTransactionService],
  };
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `target[method]` build their query as
 * usual, but running it (`exec`, or `await`, which calls it) rejects with a
 * store error, after `before` when one is given. Every other call runs. The
 * failure comes back as a rejected promise at the point the code awaits the
 * read, as a store's does, so a `.catch()` chained after it meets it. The
 * failed read sends no command.
 *
 * Use it only where the store cannot be made to fail on its own (a read of a
 * collection the readiness check also lists): it follows today's call shape,
 * so a Part that moves the call re-aims it.
 */
export function rejectAtExec(
  target: object,
  method: string,
  failing: number[],
  before?: () => Promise<void>,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const built = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    if (failing.includes(calls)) {
      built.exec = () =>
        (before ? before() : Promise.resolve()).then(() => {
          throw new Error('mongo down');
        });
    }
    return built;
  });
}

/**
 * Runs `action` (another writer, through the spec's own connection) right
 * before the `nth` call (1 is the first) of `target[method]` sends its
 * command: a real second writer at a named point, so a lost race is recorded
 * with the store's own answer (a duplicate key, a write that matches
 * nothing) rather than a hand-built error. It follows today's call shape, so
 * a Part that moves the call re-aims it.
 */
export function beforeCall(
  target: object,
  method: string,
  nth: number,
  action: () => Promise<void>,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const built = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    if (calls === nth) {
      const exec = built.exec.bind(built);
      built.exec = () => action().then(() => exec());
    }
    return built;
  });
}

/**
 * Resolves once `count` driver commands naming one of `collections` have
 * started on the client of `connection`: the reads a failing read was started beside
 * (`Promise.all`), so their commands are in the step's recording on every
 * run. Make it BEFORE the call, so no event is missed; `stop` removes the
 * listener of commands that never came.
 */
export function commandsStartedOn(
  connection: Connection,
  collections: string | readonly string[],
  count: number,
): { started: Promise<void>; stop: () => void } {
  const client = connection.getClient();
  const names = new Set(
    typeof collections === 'string' ? [collections] : collections,
  );
  let seen = 0;
  let listener:
    ((event: { commandName: string; command: Row }) => void) | undefined;
  const started = new Promise<void>((resolve) => {
    listener = (event) => {
      const target = event.command[event.commandName];
      if (typeof target !== 'string' || !names.has(target)) return;
      seen += 1;
      if (seen < count) return;
      client.off('commandStarted', listener!);
      resolve();
    };
    client.on('commandStarted', listener);
  });
  return { started, stop: () => client.off('commandStarted', listener!) };
}

/** Collections set aside right now, by the two helpers below. */
const aside = new Set<string>();
const keptAside = (collection: string) => `${collection}_kept_aside`;

/**
 * Runs `run` while `collection` is a view whose every read fails on the
 * server (the pipeline divides by zero). Listing its indexes fails too
 * (`CommandNotSupportedOnView`, code 166). The rows and indexes wait under
 * another name and come back after, even when `run` throws.
 */
export async function withFailingReads<T>(
  db: Connection,
  collection: string,
  run: () => Promise<T>,
): Promise<T> {
  const kept = keptAside(collection);
  await db.db!.collection(collection).rename(kept);
  aside.add(collection);
  await db.db!.createCollection(collection, {
    viewOn: kept,
    pipeline: [{ $project: { failed: { $divide: [1, 0] } } }],
  });
  try {
    return await run();
  } finally {
    await db.db!.collection(collection).drop();
    aside.delete(collection);
    await db.db!.collection(kept).rename(collection);
  }
}

/**
 * Runs `run` while `collection` does not exist (listing its indexes answers
 * `NamespaceNotFound`, code 26). The rows and indexes come back after.
 */
export async function withCollectionAway<T>(
  db: Connection,
  collection: string,
  run: () => Promise<T>,
): Promise<T> {
  const kept = keptAside(collection);
  await db.db!.collection(collection).rename(kept);
  aside.add(collection);
  try {
    return await run();
  } finally {
    aside.delete(collection);
    await db.db!.collection(kept).rename(collection);
  }
}

/**
 * The spec's own connection, seen so that a collection set aside by
 * `withFailingReads` or `withCollectionAway` is read where its rows wait.
 * Give it to `changedRowsIn`, so a step that makes a collection fail or go
 * missing still records the rows it holds before and after.
 */
export function asideAware(connection: () => Connection): () => Connection {
  return () =>
    ({
      collection: (name: string) =>
        connection().collection(aside.has(name) ? keptAside(name) : name),
    }) as unknown as Connection;
}

/**
 * Runs `run` while the server refuses every write to `collection` that leaves
 * a row matching `refused` (a validator, code 121, which is not a duplicate
 * key). Every other write and every read runs as usual. The validator is
 * cleared after.
 */
export async function withRefusedWrites<T>(
  db: Connection,
  collection: string,
  refused: Row,
  run: () => Promise<T>,
): Promise<T> {
  await db.db!.command({
    collMod: collection,
    validator: { $nor: [refused] },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  try {
    return await run();
  } finally {
    await db.db!.command({
      collMod: collection,
      validator: {},
      validationLevel: 'off',
    });
  }
}

/** One index as the migration builds it. */
export type IndexSpec = {
  collection: string;
  key: Record<string, 1 | -1>;
  options: Row & { name: string };
};

/**
 * The twelve indexes the GoGoPass readiness check requires, written out as
 * the migration builds them today (`gogopass-index.contract.ts`). They are
 * copied, not imported, so a change to the contract changes what the
 * recordings show.
 */
export const READY_INDEXES: readonly IndexSpec[] = [
  {
    collection: 'users',
    key: { revenuecat_app_user_id: 1 },
    options: {
      name: 'uniq_user_revenuecat_app_user_id',
      unique: true,
      partialFilterExpression: {
        revenuecat_app_user_id: { $type: 'string', $gt: '' },
      },
    },
  },
  {
    collection: 'memberships',
    key: { user_id: 1 },
    options: { name: 'uniq_membership_user_id', unique: true },
  },
  {
    collection: 'memberships',
    key: {
      source: 1,
      provider_environment: 1,
      provider_entitlement_id: 1,
      provider_product_id: 1,
      last_verified_at: 1,
      _id: 1,
    },
    options: {
      name: 'gogopass_revenuecat_refresh',
      partialFilterExpression: {
        source: 'revenuecat',
        provider_app_user_id: { $type: 'string' },
      },
    },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { slot: 1 },
    options: { name: 'uniq_gogopass_permit_slot', unique: true },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { user_id: 1 },
    options: {
      name: 'uniq_gogopass_permit_user',
      unique: true,
      partialFilterExpression: { user_id: { $type: 'objectId' } },
    },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { app_user_id: 1 },
    options: {
      name: 'uniq_gogopass_permit_app_user',
      unique: true,
      partialFilterExpression: { app_user_id: { $type: 'string', $gt: '' } },
    },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { status: 1, reserved_until: 1 },
    options: { name: 'gogopass_permit_status_expiry' },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { status: 1, purchase_started_at: 1, _id: 1 },
    options: { name: 'gogopass_purchase_started_reconciliation' },
  },
  {
    collection: 'revenuecat_webhook_inbox',
    key: { event_id: 1 },
    options: { name: 'uniq_revenuecat_webhook_event_id', unique: true },
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { withdraw_id: 1, benefit_key: 1 },
    options: { name: 'uniq_gogopass_withdraw_benefit', unique: true },
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { user_id: 1, benefit_key: 1, period_start: 1, slot: 1 },
    options: { name: 'uniq_gogopass_monthly_benefit_slot', unique: true },
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { user_id: 1, benefit_key: 1, period_start: 1 },
    options: { name: 'gogopass_monthly_benefit_usage' },
  },
];

/** The five collections the readiness check lists, in the order it lists them. */
export const READY_COLLECTIONS = [
  'users',
  'memberships',
  'gogopass_enrollment_permits',
  'revenuecat_webhook_inbox',
  'gogopass_benefit_redemptions',
] as const;

/** Creates each collection that is missing, then every index of `specs`. */
export async function buildIndexes(
  db: Connection,
  specs: readonly IndexSpec[],
): Promise<void> {
  const existing = new Set(
    (await db.db!.listCollections({}, { nameOnly: true }).toArray()).map(
      (entry) => entry.name,
    ),
  );
  for (const spec of specs) {
    if (!existing.has(spec.collection)) {
      await db.db!.createCollection(spec.collection);
      existing.add(spec.collection);
    }
    await db.db!.collection(spec.collection).createIndex(spec.key, {
      ...spec.options,
    });
  }
}

/**
 * Runs `run` with the index `name` of `specs` replaced by `lookalike` (or
 * missing, when `lookalike` is null). The index `specs` names is rebuilt
 * after, even when `run` throws.
 */
export async function withIndexChanged<T>(
  db: Connection,
  specs: readonly IndexSpec[],
  name: string,
  lookalike: { key: Record<string, 1 | -1>; options: Row } | null,
  run: () => Promise<T>,
): Promise<T> {
  const spec = specs.find((candidate) => candidate.options.name === name);
  if (!spec) throw new Error(`no index named ${name}`);
  const collection = db.db!.collection(spec.collection);
  await collection.dropIndex(name);
  const lookalikeName = lookalike
    ? String(lookalike.options.name ?? name)
    : undefined;
  if (lookalike) await collection.createIndex(lookalike.key, lookalike.options);
  try {
    return await run();
  } finally {
    if (lookalikeName) await collection.dropIndex(lookalikeName);
    await collection.createIndex(spec.key, { ...spec.options });
  }
}

/**
 * Runs a service call for a recording: what it returned, or what it threw
 * (an HTTP exception by its class, status and response; any other error by
 * its name, message and store code), so a refusal is a recorded output.
 */
export async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { returned: value === undefined ? { $undefined: true } : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        threw: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    const failure = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
    };
    return {
      threw: String(failure?.name ?? 'Error'),
      message: String(failure?.message ?? ''),
      ...(failure?.code !== undefined ? { code: failure.code } : {}),
    };
  }
}
