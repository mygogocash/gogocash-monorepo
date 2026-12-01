import type { Type } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import {
  pinObjectIds,
  rowChanges,
} from '../../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../../jwt-auth-admin.guard';
import {
  commandLog as wireTextLog,
  storeFailures,
} from '../../member-activity/testing/recorded-effects';
import { AdminRegion } from '../../scope/admin-region.schema';
import { UserAdmin } from '../../user-admin/schemas/user-admin.schema';
import { AdminActivityModule } from '../admin-activity.module';
import { AdminActivityEvent } from '../schemas/admin-activity-event.schema';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';

/**
 * #6402 Part 2: the ids, rows and effects the three recorded specs of the
 * admin audit log share (`admin-activity.recorded.mongo.spec.ts`,
 * `admin-activity-calls.recorded.mongo.spec.ts` and
 * `admin-activity-without-scope.recorded.mongo.spec.ts`), recorded on today's
 * code before Part 3 moves the ten calls of `admin-activity.service.ts` behind
 * the data-access layer. Test-only: no production file imports this.
 *
 * KEPT, per step, besides the answer:
 * - `commands`: every driver command on the audit log, the admin regions and
 *   the admin accounts, in the order sent, each as the shared summary
 *   (`summarizeMongoCommand`) of what the driver put on the wire, with its
 *   transaction; a find's sort is kept as ordered `[key, direction]` pairs,
 *   and every commit and abort is listed. The list and the entity history
 *   start their find and the count of the same filter together
 *   (`Promise.all`), and two commands started together leave in no fixed
 *   order (lesson
 *   `2026-11-17-driver-commands-from-one-promise-all-start-in-no-fixed-order.md`),
 *   so a find sent next to the count of its own filter is listed after that
 *   count, whichever left first. The export counts, then reads: those two
 *   are already in that order. The log waits until every command it listed
 *   has finished and none has started for a moment, so a count still running
 *   when its failed sibling has already ended the request is counted too.
 * - `wire`: each of those commands as one text, the whole command as the
 *   driver put it on the wire (`member-activity/testing/recorded-effects.ts`),
 *   sorted. The replay compares parsed JSON, which ignores key order, so the
 *   summaries alone would not pin the key order of a filter, a projection or
 *   an inserted row, nor the fields the summary drops (`ordered`, a count's
 *   `cursor`). A text compares byte for byte.
 * - `rows`: every row the audit log gained, changed or lost, read through a
 *   second connection that does not monitor commands
 *   (`brand-grouping/testing/recorded-effects.ts`).
 * - `logs`: every Nest log level and `console` (`offer/testing/every-log-effect.ts`).
 * - `failures`: the store failures a step injected (`storeFailures`).
 * Text outside printable ASCII is written as `<U+XXXX>` in the commands and
 * wire texts; an answer keeps the bytes the route sent.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are stamped from 1 Nov
 * 2026. Nothing compares a date with the real clock, and every date a step
 * sends names its zone, so a replay in any zone on any day gives the same
 * bytes.
 *
 * THE EXPIRY INDEX. A read row's `expire_at` is its time plus 365 days. The
 * collection's TTL index deletes a row within a minute of the real date
 * passing that, which would one day delete a seed or a row a step has just
 * written before the step reads it back. So each spec sets that index's
 * `expireAfterSeconds` to the largest the server takes, about 68 years, and
 * seeds read rows with an `expire_at` in 2126. The keys of the index stay as
 * the schema builds them; no read of these routes uses it.
 */
export type Row = Record<string, unknown>;

/** When a seeded row happened: a fortnight before the recorded day. */
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

/** Midday in Bangkok on the recorded day: a step's clock adds its number in minutes. */
export const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

/** A seeded read row's TTL stamp: past any real date a replay runs on. */
export const FAR_EXPIRY = new Date('2126-11-01T05:00:00.000Z');

/** SEEDED_AT plus `minutes` and `ms`: seeds that sort in a known order. */
export const seededAt = (minutes: number, ms = 0): Date =>
  new Date(SEEDED_AT.getTime() + minutes * 60_000 + ms);

/** The largest `expireAfterSeconds` MongoDB takes. */
const LONGEST_EXPIRY_SECONDS = 2_147_483_647;

/**
 * A fixed, synthetic 24-hex id: `640202` marks #6402 Part 2, then a group
 * and a counter. Each group's ids sort by their counter.
 */
function hexId(group: number, n: number): string {
  return `640202${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
}

/** An audit row's own `_id`. */
const rowId = (n: number): Types.ObjectId => new Types.ObjectId(hexId(0x01, n));
/** An admin's id, as `actor_id` holds it. */
export const actorId = (n: number): string => hexId(0x0a, n);
/** A brand's id, as `entity_id`, `metadata.brand_id` or a subject id holds it. */
export const brandId = (n: number): string => hexId(0x0b, n);
/** Any other record's id, as `entity_id` or a subject id holds it. */
export const entityId = (n: number): string => hexId(0x0e, n);

/** One audit row with a fixed `_id`; the step names every other field. */
export function activityRow(n: number, row: Row): Row {
  return { _id: rowId(n), ...row };
}

/** The process part of every id this process mints during a step. */
const PROCESS_UNIQUE = [0x64, 0x02, 0x00, 0x02, 0x02];

/** Pins the ids Mongoose mints for a new row: frozen time, fixed process part, counter from zero. */
export function pinMintedIds(): void {
  pinObjectIds(PROCESS_UNIQUE);
}

/** Text outside printable ASCII, written as code points; no run-specific database. */
function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

function asciiDeep(value: unknown): unknown {
  if (typeof value === 'string') return asciiOnly(value);
  if (Array.isArray(value)) return Array.from(value as unknown[], asciiDeep);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[asciiOnly(key)] = asciiDeep(inner);
    }
    return out;
  }
  return value;
}

/**
 * The command as the driver puts it on the wire: the monitoring event holds
 * the objects Mongoose built; BSON keeps what is sent, and an `undefined`
 * value becomes `null` as the driver serializes it.
 */
function onTheWire(command: Row): Row {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  ) as Row;
}

function sessionOf(command: Row): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/**
 * One command as `commands` keeps it: the shared summary, with a find's sort
 * as ordered `[key, direction]` pairs (an object compares without its order).
 * A command the summary does not know (a `getMore`) is kept as
 * `{ op, collection }`.
 */
function summarize(commandName: string, command: Row): Row[] {
  const rows = summarizeMongoCommand(commandName, command) as Row[];
  if (rows.length === 0) {
    const named =
      commandName === 'getMore' ? command.collection : command[commandName];
    return typeof named === 'string'
      ? [{ op: commandName, collection: named }]
      : [];
  }
  return rows.map((row) => {
    if (row.op !== 'find') return row;
    const sort = command.sort;
    return {
      ...row,
      sort:
        sort && typeof sort === 'object'
          ? Object.entries(sort as Row).map(([key, dir]) => [key, dir])
          : null,
    };
  });
}

type CommandEvent = { commandName: string; command: Row; requestId: number };

/** The filter a `countDocuments` aggregate counts, as its first `$match`. */
function countedFilter(row: Row): string | undefined {
  const pipeline = row.pipeline;
  if (row.op !== 'aggregate' || !Array.isArray(pipeline)) return undefined;
  const first = pipeline[0] as Row | undefined;
  return first && '$match' in first ? JSON.stringify(first.$match) : undefined;
}

/**
 * A find sent right before the count of its own filter on the same
 * collection, with the same transaction, is put after that count: the code
 * starts the two together, and either may leave first.
 */
function countBeforeItsFind(rows: Row[]): Row[] {
  const out = [...rows];
  for (let i = 0; i + 1 < out.length; i += 1) {
    const [find, count] = [out[i], out[i + 1]];
    if (
      find.op === 'find' &&
      find.collection === count.collection &&
      find.session === count.session &&
      countedFilter(count) === JSON.stringify(find.filter)
    ) {
      out[i] = count;
      out[i + 1] = find;
      i += 1;
    }
  }
  return out;
}

/** Waits until no listed command is running and none has started for a moment. */
async function settledCommands(
  pending: Set<number>,
  started: () => number,
): Promise<void> {
  // setTimeout is real: the specs fake Date only.
  let quiet = 0;
  for (let tick = 0; tick < 200 && quiet < 2; tick += 1) {
    const before = started();
    await new Promise((resolve) => setTimeout(resolve, 15));
    quiet = pending.size === 0 && started() === before ? quiet + 1 : 0;
  }
}

/**
 * The driver commands a step sent to `collections()`, in the order sent, each
 * with its transaction, plus every `commitTransaction` and `abortTransaction`.
 */
export function orderedCommands(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  let seen: Row[] = [];
  const pending = new Set<number>();
  let started = 0;
  let onStarted: ((event: CommandEvent) => void) | undefined;
  let onDone: ((event: { requestId: number }) => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (onStarted) client().off('commandStarted', onStarted);
    if (onDone) {
      client().off('commandSucceeded', onDone);
      client().off('commandFailed', onDone);
    }
    onStarted = undefined;
    onDone = undefined;
  };
  return {
    begin() {
      detach();
      seen = [];
      pending.clear();
      started = 0;
      const names = new Set(collections());
      onStarted = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          started += 1;
          pending.add(event.requestId);
          seen.push({ op: event.commandName });
          return;
        }
        const wire = onTheWire(event.command);
        const rows = summarize(event.commandName, wire).filter(
          (row) =>
            typeof row.collection === 'string' && names.has(row.collection),
        );
        if (rows.length === 0) return;
        started += 1;
        pending.add(event.requestId);
        for (const row of rows) seen.push({ ...row, session: sessionOf(wire) });
      };
      onDone = (event) => {
        pending.delete(event.requestId);
      };
      client().on('commandStarted', onStarted);
      client().on('commandSucceeded', onDone);
      client().on('commandFailed', onDone);
    },
    async end() {
      await settledCommands(pending, () => started);
      detach();
      return asciiDeep(countBeforeItsFind(seen.splice(0)));
    },
  };
}

/** The sorted wire texts of `collections()`, with text outside printable ASCII as code points. */
export function wireTexts(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  const source = wireTextLog(connection, collections);
  return {
    begin: () => source.begin(),
    async end() {
      return ((await source.end()) as string[]).map(asciiOnly);
    },
  };
}

/** Every row of `collection` replaced by `rows`, through a connection that does not monitor commands. */
export async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

/** A second connection to the database `connection` uses, which does not monitor commands. */
export async function sideConnection(
  mongoUri: string,
  connection: Connection,
): Promise<Connection> {
  return mongoose
    .createConnection(
      localMongoDatabaseUri(mongoUri, connection.db.databaseName),
      { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10_000 },
    )
    .asPromise();
}

/** Sets the audit log's TTL index to the longest expiry (see THE EXPIRY INDEX). */
export async function holdReadRowExpiry(
  side: Connection,
  collection: string,
): Promise<void> {
  await side.db.command({
    collMod: collection,
    index: {
      name: 'ttl_admin_activity_read_event',
      expireAfterSeconds: LONGEST_EXPIRY_SECONDS,
    },
  });
}

/**
 * The server refuses every insert into `collection` that `validator` does
 * not match (error 121), whatever sent it, until the answered function runs.
 */
export async function refuseInserts(
  side: Connection,
  collection: string,
  validator: Row,
): Promise<() => Promise<void>> {
  await side.db.command({
    collMod: collection,
    validator,
    validationLevel: 'strict',
    validationAction: 'error',
  });
  return async () => {
    await side.db.command({
      collMod: collection,
      validator: {},
      validationLevel: 'off',
    });
  };
}

/** How a step puts something in place and takes it away after, even on a throw. */
export type Around = (go: () => Promise<void>) => Promise<void>;

/** Variables set for one step and put back after. */
export const withEnv =
  (vars: Record<string, string | undefined>): Around =>
  async (go) => {
    const saved = new Map(
      Object.keys(vars).map((key) => [key, process.env[key]]),
    );
    const put = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    for (const [key, value] of Object.entries(vars)) put(key, value);
    try {
      await go();
    } finally {
      for (const [key, value] of saved) put(key, value);
    }
  };

/**
 * Runs `competitor` once, right before the first query of `model[method]`
 * that the code under record sends: the seam between two reads. The query is
 * built as usual; only its `exec` first awaits the competitor, so a chain
 * (`.select().sort().limit().lean().exec()`) works unchanged. The spy sits on
 * the model object, which the service reaches today and an adapter would.
 */
const beforeQuery =
  (
    connection: () => Connection,
    model: string,
    method: string,
    competitor: () => Promise<void>,
  ): Around =>
  async (go) => {
    const target = connection().model(model) as unknown as Record<
      string,
      (...args: unknown[]) => { exec: () => Promise<unknown> }
    >;
    const original = target[method].bind(target);
    let fired = false;
    const spy = jest
      .spyOn(target, method)
      .mockImplementation((...args: unknown[]) => {
        const query = original(...args);
        if (!fired) {
          fired = true;
          const exec = query.exec.bind(query);
          query.exec = async () => {
            await competitor();
            return exec();
          };
        }
        return query;
      });
    try {
      await go();
    } finally {
      spy.mockRestore();
    }
  };

/** What a step seeds, and how it differs from the spec's own step. */
type StepOptions = {
  /** The audit rows the step starts from; the spec's own world if left out. */
  world?: () => Row[];
  /** Changes to the caller for this step only. */
  as?: Row;
  around?: Around;
};

/**
 * Boots the real `AdminActivityModule` for one spec file (only the admin
 * sign-in guard is replaced, so the real `RolesGuard`, `WebMcpBudgetGuard`,
 * `RateLimitGuard` and `AdminScopeService` run) and returns its step runner.
 * Each step empties the audit log and fills it again, pins the id counter and
 * sets its own clock, so a step never starts from what an earlier one left
 * and a run narrowed to one step replays it. The number is the step's clock:
 * each step's number is above the one before it, and steps a minute apart
 * never share a rate-limit or budget minute.
 */
export function useActivityRoutes(
  name: string,
  mongoUri: string,
  caller: Row,
  seeds: () => Row[],
  options: { providers?: Array<[Type, unknown]> } = {},
) {
  let side: Connection;
  let booted: () => Connection = () => {
    throw new Error('The recorded app has not booted yet.');
  };
  const failures = storeFailures(() => booted());
  const collectionOf = (model: string) =>
    booted().model(model).collection.collectionName;
  const recorded = () => [
    collectionOf(AdminActivityEvent.name),
    collectionOf(AdminRegion.name),
    collectionOf(UserAdmin.name),
  ];
  const auditLog = () => [collectionOf(AdminActivityEvent.name)];
  const { replay, connection, server } = useAdminSlice(name, mongoUri, {
    module: withAdminGuardAccounts(AdminActivityModule),
    guards: [AuthAdminGuard],
    user: caller,
    providers: options.providers,
    env: {
      JWT_ADMIN_SECRET: 'recorded-secret',
      NODE_ENV: 'test',
      // What could change a recording here, unset: the rate limits' local
      // switch, the edge proof the client address is read with, and the
      // write freeze (a step that records the freeze sets it itself).
      E2E_DISABLE_RATE_LIMIT: undefined,
      CF_EDGE_SECRET: undefined,
      CF_EDGE_HEADER: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
    },
    mongo: { monitorCommands: true },
    // The audit rows are read by `rows`, through the second connection.
    newRowsIn: [],
    effects: {
      commands: orderedCommands(() => connection(), recorded),
      wire: wireTexts(() => connection(), recorded),
      rows: rowChanges(() => side, auditLog),
      logs: everyLogEffect(),
      failures: failures.source,
    },
  });
  booted = connection;

  beforeAll(async () => {
    side = await sideConnection(mongoUri, connection());
    await holdReadRowExpiry(side, collectionOf(AdminActivityEvent.name));
  });

  afterAll(async () => {
    await side?.close();
  });

  let lastNumber = Number.NEGATIVE_INFINITY;
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => {
    // The number is the step's clock, and the steps run in the order they are
    // written. The rate limit and the WebMCP budget keep their hits in memory
    // for the whole file and count every hit after the start of a minute, so
    // a step written after a later-numbered one would count that step's hits.
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || number <= lastNumber) {
      throw new Error(
        `Step "${stepName}" needs a number above the step before it: the number is its clock.`,
      );
    }
    lastNumber = number;
    it(stepName, async () => {
      await replaceRows(
        side,
        collectionOf(AdminActivityEvent.name),
        (opts.world ?? seeds)(),
      );
      pinMintedIds();
      setStepClock(stepName, STEP_BASE);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(stepName, req);
        await (opts.around ? opts.around(go) : go());
      });
    });
  };

  /** The nth call of `model[method]` fails when it runs (see `storeFailures`). */
  const failOn =
    (model: { name: string }, method: string, nth = 1): Around =>
    async (go) => {
      const restore = failures.failOn(model, method, nth);
      try {
        await go();
      } finally {
        restore();
      }
    };

  /** Inserts the validator does not match are refused for the step. */
  const refusing =
    (validator: Row): Around =>
    async (go) => {
      const restore = await refuseInserts(
        side,
        collectionOf(AdminActivityEvent.name),
        validator,
      );
      try {
        await go();
      } finally {
        await restore();
      }
    };

  /**
   * `count` requests sent first, in the step's minute, outside its record:
   * what a rate limit or a budget has already counted when the step's own
   * request comes.
   */
  const after =
    (count: number, req: RecordedRequest): Around =>
    async (go) => {
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      for (let i = 0; i < count; i += 1) {
        const call = request(server())[method](req.path);
        for (const [header, value] of Object.entries(req.headers ?? {})) {
          call.set(header, value);
        }
        const res = await call;
        if (res.status >= 400) {
          throw new Error(
            `Request ${i + 1} of ${count} before the step answered ${res.status}.`,
          );
        }
      }
      await go();
    };

  /** A competitor that stores `rows` right before the step's first `model[method]` query runs. */
  const storedBefore = (method: string, rows: () => Row[]): Around =>
    beforeQuery(connection, AdminActivityEvent.name, method, async () => {
      await side
        .collection(collectionOf(AdminActivityEvent.name))
        .insertMany(rows().map((row) => ({ ...row })));
    });

  return { step, failOn, refusing, after, storedBefore };
}
