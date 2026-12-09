import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { ConversionIngestService } from '../conversion-ingest.service';
import { MongoConversionIngestAdapter } from '../conversion-ingest.mongo.adapter';
import { MongoFlaggedProgrammeHoldAdapter } from '../flagged-programme-hold.mongo.adapter';
import { FlaggedProgrammeHoldService } from '../flagged-programme-hold.service';
import { Deeplink, DeeplinkSchema } from '../schemas/deeplink.schema';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoOfferCashbackAllowedAdapter } from 'src/offer/offer-cashback-allowed.mongo.adapter';

/**
 * The shared harness of the conversion ingest recorded suites (#6466). Part 1
 * (the postback entry points) kept it inside its spec; Part 2 (the partner pull
 * and `upsertConversion`) needs the same one, so it lives here and both specs
 * use it. The move changed nothing Part 1 keeps: its recordings replay
 * unedited. What Part 2 needs beyond Part 1 is opt-in (a service with no
 * lifecycle, a second connection that does not monitor commands, a failure that
 * carries a driver code, a rival writer, stored rows with sorted keys).
 *
 * `useIngestRig` is called inside a `describe`. It opens a database of its own
 * on a real replica set (`npm run test:mongo`), builds the real
 * `ConversionIngestService` with the real conversion lifecycle and the
 * `withdraw/` helpers, stands in for every other service and records every call
 * a stand-in receives, and registers the hooks that keep the clock, the
 * environment and the failures of a spec's steps.
 */

const RECORDED_NOW = new Date('2026-11-17T05:00:00.000Z');

export type Row = Record<string, unknown>;
export type Env = Record<string, string | null>;

/** A fixed id: the hex starts with `0f`, which no generated id does. */
export const oid = (group: string, n: number) =>
  new Types.ObjectId(`0f${group}${String(n).padStart(20, '0')}`);
export const USER = oid('a1', 1);
export const USER2 = oid('a1', 2);
export const OTHER = oid('a1', 3);
export const MERGED = oid('a1', 4); // merged into USER
export const CHAIN = oid('a1', 5); // merged into MERGED
export const LOOP_A = oid('a1', 6); // merged into LOOP_B, which merges back
const LOOP_B = oid('a1', 7);
export const ERASED = oid('a1', 8);
export const DISABLED = oid('a1', 9);
export const SG = oid('a1', 10);
export const NO_ACCOUNT = oid('a1', 11);
export const tag = (id: Types.ObjectId) => `user_id:${id.toHexString()}`;
export const ACTIVATION = oid('b1', 1);
export const MANUAL_ACTIVATION = oid('b1', 2);
export const MISSING_ACTIVATION = oid('b1', 3);
export const TAP = oid('c1', 1);

export const PURCHASE = new Date('2026-11-15T05:00:00.000Z');
export const MINT_AT = new Date('2026-11-01T05:00:00.000Z');
export const HISTORY_FROM = '2026-11-01T00:00:00.000Z';

/** Involve sends zone-less local stamps; build one that reads back as `at`. */
export const stamp = (at: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
};

// ------------------------------------------------------------- world

export type World = {
  offers?: Row[];
  mints?: Row[];
  users?: Row[];
  lines?: Row[];
  activations?: Row[];
  fee?: Row | null;
  versions?: Row[];
  conversions?: Row[];
  /** Leave out the base mints (the member has no issued link). */
  dropMints?: boolean;
};

const BASE_OFFERS: Row[] = [
  {
    source: 'involve',
    offer_id: 10,
    merchant_id: 77,
    offer_name: 'Synthetic Shop',
    commission_store: 2.5,
    max_cap: 500,
    currency: 'THB',
  },
  {
    source: 'accesstrade',
    offer_id: 5101,
    merchant_id: 5101,
    offer_name: 'Synthetic AccessTrade Shop',
    commission_store: 2,
    currency: 'THB',
  },
  {
    source: 'optimise',
    offer_id: 5201,
    merchant_id: 5200,
    offer_name: 'Synthetic Optimise Shop',
    commission_store: 2,
    currency: 'THB',
  },
  {
    source: 'impact',
    offer_id: 5301,
    merchant_id: 5301,
    offer_name: 'Synthetic Impact Shop',
    commission_store: 2,
    currency: 'THB',
  },
];
let mintSeq = 0;
export const mint = (
  user: Types.ObjectId,
  offer: number,
  merchant: number,
  source = 'involve',
): Row => ({
  _id: oid('d1', (mintSeq += 1)),
  source,
  user_id: user,
  offer_id: offer,
  merchant_id: merchant,
  createdAt: MINT_AT,
});
const member = (id: Types.ObjectId, extra: Row = {}): Row => ({
  _id: id,
  market: 'TH',
  ...extra,
});
const BASE_USERS: Row[] = [
  member(USER),
  member(USER2),
  member(OTHER),
  member(MERGED, { merged_into_user_id: USER }),
  member(CHAIN, { merged_into_user_id: MERGED }),
  member(LOOP_A, { merged_into_user_id: LOOP_B }),
  member(LOOP_B, { merged_into_user_id: LOOP_A }),
  member(ERASED, { anonymized_at: new Date('2026-11-10T05:00:00.000Z') }),
  member(DISABLED, { disabled: true }),
  member(SG, { market: 'SG' }),
];
const BASE_MINTS: Row[] = [
  mint(USER, 10, 77),
  mint(USER, 5101, 5101, 'accesstrade'),
  mint(USER, 5201, 5200, 'optimise'),
  mint(USER, 5301, 5301, 'impact'),
  mint(MERGED, 10, 77),
  mint(CHAIN, 10, 77),
  mint(LOOP_A, 10, 77),
  mint(ERASED, 10, 77),
  mint(DISABLED, 10, 77),
  mint(SG, 10, 77),
  mint(NO_ACCOUNT, 10, 77),
];

/** The base world with extra offers, mints, users or lines added. */
export const plus = (extra: World): World => ({
  ...extra,
  offers: [...BASE_OFFERS, ...(extra.offers ?? [])],
  mints: [...(extra.dropMints ? [] : BASE_MINTS), ...(extra.mints ?? [])],
  users: [...BASE_USERS, ...(extra.users ?? [])],
});

export const REVERSAL: Env = { PARTNER_REVERSAL_LINE_ENABLED: '1' };
export const LOCK: Env = { CASHBACK_LOCK_ENABLED: '1' };
export const GUARD: Env = { CONVERSION_UPDATE_GUARD_ENABLED: '1' };
export const BRAKE: Env = { INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED: 'false' };

// ------------------------------------------------------------------ support

export const ENV_KEYS = [
  'CASHBACK_LOCK_ENABLED',
  'PARTNER_REVERSAL_LINE_ENABLED',
  'PAID_ONLY_WITHDRAW_FROM',
  'INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED',
  'PROGRAMME_NO_CASHBACK_HOLD_ENABLED',
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'BRAND_TERMS_HISTORY_FROM',
  'PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED',
  'CONVERSION_UPDATE_GUARD_ENABLED',
];
const ROW_SETS = new Set([
  'conversions',
  'walletadjustments',
  'transitions',
  'quarantines',
  'outbox',
]);

/**
 * Generated ids met in the current step, in order of first appearance. The
 * map is cleared when a step starts, and the effects of a step are read in a
 * fixed order, so the same id gets the same number on every run.
 */
const generatedIds = new Map<string, number>();
const generatedId = (hex: string) => {
  const key = hex.toLowerCase();
  let n = generatedIds.get(key);
  if (n === undefined) {
    n = generatedIds.size + 1;
    generatedIds.set(key, n);
  }
  return `generated-id-${n}`;
};

/**
 * A fixed id keeps its hex; a generated one is numbered by its first
 * appearance in the step (`generated-id-1`, `generated-id-2`), in an
 * ObjectId, in a summarized `{ $oid }` and inside a string such as an
 * idempotency key, so two ids that swap places change the recording.
 */
function normalizeIds(value: unknown): unknown {
  if (typeof value === 'string') {
    // Involve's zone-less local stamp kept in `raw`: shown as its instant, so
    // the recording does not depend on the time zone of the run.
    const local = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
      value,
    );
    if (local) {
      const [, y, mo, d, h, mi, sec] = local.map(Number);
      return `local-stamp:${new Date(y, mo - 1, d, h, mi, sec).toISOString()}`;
    }
    // A run of exactly 24 hex digits is an id. A longer run is a hash: each
    // 24-digit part is blanked (the hash differs per run) and the rest kept, so
    // a change to a hash recipe still shows in its tail.
    return value.replace(/[0-9a-f]+/g, (run) =>
      run.length === 24
        ? run.startsWith('0f')
          ? run
          : generatedId(run)
        : run.replace(/[0-9a-f]{24}/g, (hex) =>
            hex.startsWith('0f') ? hex : 'generated-id',
          ),
    );
  }
  if (Array.isArray(value)) return Array.from(value as unknown[], normalizeIds);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (bson._bsontype === 'ObjectId' && bson.toHexString) {
      const hex = bson.toHexString();
      return hex.startsWith('0f') ? `fixed:${hex}` : generatedId(hex);
    }
    if (bson._bsontype) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      // Two hashes are shown as one word. The effect hash of a take-back line
      // hashes the order's generated id, so it differs on every run. The
      // ambiguity key of a quarantine hashes only synthetic values, and two full
      // runs with it unforced kept its value, but the recordings were not
      // byte-identical (the key order of the quarantine's payload moves from run
      // to run), and a 64-digit hash under a key named `key` is flagged by the
      // secret scan at commit. So it stays forced; the word is used only for a
      // 64-digit hex value, so a change to its shape still shows.
      const hashed =
        typeof inner === 'string' &&
        (key === 'idempotency_effect_hash' ||
          (key === 'ambiguity_key' && /^[0-9a-f]{64}$/.test(inner)));
      out[key] = hashed ? 'hash-of-generated-id' : normalizeIds(inner);
    }
    return out;
  }
  return value;
}

/**
 * A copy of a stored value with the keys of every plain object in order. MongoDB
 * 8.3.7 writes the fields an upsert takes from its filter in an order that
 * changes from one server run to the next, so the keys of a stored row are not
 * a fact a recording can keep.
 */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (
    value &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value as { _bsontype?: string })._bsontype
  ) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Row)[key])]),
    );
  }
  return value;
}

async function rowsOf(
  target: Model<unknown>,
  sorted: boolean,
): Promise<unknown[]> {
  const rows = (await target.find().sort({ _id: 1 }).lean().exec()) as Row[];
  return rows.map((row) => normalizeIds(sorted ? sortKeys(row) : row));
}

export async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return {
      ok: true,
      value: normalizeIds(value === undefined ? null : value),
    };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message:
        typeof code === 'number'
          ? '(driver message left out)'
          : error instanceof Error
            ? error.message
            : String(error),
      ...(typeof code === 'number' ? { code } : {}),
      ...(error instanceof HttpException
        ? { status: error.getStatus(), response: error.getResponse() }
        : {}),
    };
  }
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

/** A command with each Mongoose document array copied into a plain array. */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  // The driver keeps a sort as a Map: kept as ordered [key, direction] pairs,
  // so a sort on two keys records which one comes first.
  if (value instanceof Map) {
    return Array.from(value.entries(), ([key, inner]) => [
      key,
      plainCommand(inner),
    ]);
  }
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

/**
 * Driver commands the connection sends that carry no collection data of
 * their own: the handshake, health checks, authentication and session
 * clean-up. Every other command on the step's database is recorded.
 */
const NO_COLLECTION_COMMANDS = new Set([
  'hello',
  'isMaster',
  'ismaster',
  'ping',
  'endSessions',
  'saslStart',
  'saslContinue',
  'buildInfo',
  'buildinfo',
  'connectionStatus',
  'getParameter',
  'listDatabases',
]);

/**
 * A summarized write with the keys of its update and of its inserted document
 * sorted. A write that copies a stored row (the reviewed release and the claim
 * attach write the row they read back) carries that row's field order, which
 * MongoDB lays out differently on each server run, so a recording of it would
 * differ in its bytes from one run to the next. Filters, sorts and pipelines
 * keep the order they were sent in: that order is part of the command.
 */
function withSortedWriteBody(row: unknown): unknown {
  const write = row as Record<string, unknown>;
  return {
    ...write,
    ...('update' in write ? { update: sortKeys(write.update) } : {}),
    ...('document' in write ? { document: sortKeys(write.document) } : {}),
  };
}

/**
 * Driver commands on every collection of the step's database during one
 * step, summarized as the shared log does, plus what it drops:
 * `inTransaction: true` on a command sent with `autocommit: false`, and
 * `commitTransaction` and `abortTransaction` as rows with no collection. A
 * command the shared summary does not know (a `distinct`, a `getMore`) is
 * kept as `{ op, collection }`, so a move that starts to send one shows up.
 * No collection is left out: a command on a collection no step seeds or reads
 * is recorded all the same.
 */
function commandLog(
  connection: () => Connection,
  sortWriteBodies: boolean,
): EffectSource {
  const seen: unknown[] = [];
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        if (NO_COLLECTION_COMMANDS.has(event.commandName)) return;
        const command = plainCommand(event.command) as Record<string, unknown>;
        if (command.$db !== connection().db?.databaseName) return;
        let rows = summarizeMongoCommand(event.commandName, command);
        if (rows.length === 0) {
          const named =
            event.commandName === 'getMore'
              ? command.collection
              : command[event.commandName];
          if (typeof named === 'string') {
            rows = [{ op: event.commandName, collection: named }];
          }
        }
        for (const row of rows) {
          const kept = sortWriteBodies ? withSortedWriteBody(row) : row;
          seen.push(
            command.autocommit === false
              ? { ...(kept as object), inTransaction: true }
              : kept,
          );
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return normalizeIds(seen.splice(0));
    },
  };
}
// ------------------------------------------------------------------ the rig

export type IngestRigOptions = {
  /** The folder the spec's step recordings live in. */
  recordedDir: string;
  /** The database is named `<prefix>_<pid>_<time>` and dropped when the spec ends. */
  databasePrefix: string;
  /** A loopback replica set URI (QA_LOCAL_MONGO_URI). */
  baseMongoUri: string;
  /** The exchange-rate stand-in the spec's `jest.mock('src/utils/helper')` calls. */
  fxToUsd: jest.Mock;
  /** The rate the stand-in answers now; null answers no rate. Read on every call. */
  fxRate: () => number | null;
  /** What the stand-in tap linker answers now. Read on every call. */
  tapSnapshot: () => Row | undefined;
  /** The stand-in call lists, in the order a recording shows them. */
  callKeys: readonly string[];
  /** A second connection to the same database that does not monitor commands. */
  sideConnection?: boolean;
  /**
   * Record the stored rows with their keys sorted, so a re-recording is byte
   * for byte the same file. Off, they keep the order the server stored them in.
   */
  sortRowKeys?: boolean;
  /**
   * What the provisional-score stand-in does now, read on every call (#6466
   * Part 3): `on`, the default and what Parts 1 and 2 record, answers that the
   * queue is on and takes the order; `off` makes it answer that the queue is
   * off, so the service enqueues nothing; `fails` makes the enqueue itself
   * reject, which the service logs and swallows.
   */
  provisionalScore?: () => 'on' | 'off' | 'fails';
  /**
   * Sort the keys of the writes a step sends (the update and the inserted
   * document) and of the arguments the stand-ins receive, so a re-recording is
   * byte for byte the same file when a step copies a stored row into them. Off,
   * they keep the order they were sent in, as Parts 1 and 2 record them.
   */
  sortCopiedRowKeys?: boolean;
};

/** Which service a step runs: the legacy writer, the task-v2 writer, or none. */
export type ServiceKind = 'legacy' | 'v2' | 'bare';

/** One store call that fails, as a one-shot rejection before the driver. */
export type Fail = {
  collection: string;
  /** Mongoose query op (findOne, updateOne, ...) or `create`. */
  op: string;
  when?: (query: { getFilter(): Row; getUpdate(): unknown }) => boolean;
  /** Which matching call fails (1 = the first). */
  nth?: number;
  /** Every matching call fails, not only the `nth`. */
  every?: boolean;
  /** The error carries this driver code (11000 is a duplicate key). */
  code?: number;
};

/**
 * The `exec` a new wrapper must call: the one in place now. When another
 * wrapper of the same step (a rival, a failure) has already spied on it,
 * `jest.spyOn` hands back that same spy and `mockImplementation` replaces its
 * implementation, so a wrapper that called "the exec in place" would call
 * itself. The implementation to chain to is read before it is replaced, which
 * lets one step hold a rival and a failure together (#6466 Part 3).
 */
const execInPlace = (): ((...args: unknown[]) => unknown) => {
  const now = mongoose.Query.prototype.exec as unknown as jest.Mock;
  const chained = jest.isMockFunction(now)
    ? now.getMockImplementation()
    : undefined;
  return (chained ?? now) as never;
};

/** The error a failed store call is rejected with. */
const storeError = (code?: number): Error =>
  code === undefined
    ? new Error('mongo down')
    : Object.assign(new Error('store call failed (injected)'), { code });

/**
 * A rival writer: `act` writes through the second connection just before the
 * `nth` store call that matches `op` on `collection` (see `withRival`).
 */
export type Rival = {
  collection: string;
  /** Mongoose query op (findOneAndUpdate, ...) or `create`. */
  op: string;
  when?: (query: { getFilter(): Row; getUpdate(): unknown }) => boolean;
  /** Which matching call the rival acts before (1 = the first). */
  nth?: number;
  /** Act before every matching call, not only the `nth`. */
  every?: boolean;
  /**
   * After the rival acted, the call itself fails with a duplicate key, as a
   * write that lost the race does. It reaches the branch that reads the
   * winner back, which a real race cannot be made to reach on demand.
   */
  lose?: boolean;
  act: (side: Connection) => Promise<void>;
};

export function useIngestRig(options: IngestRigOptions) {
  const { baseMongoUri, recordedDir, databasePrefix } = options;
  const mockFxToUsd = options.fxToUsd;
  let connection: Connection;
  let sideConnection: Connection | undefined;
  const models: Record<string, Model<unknown>> = {};
  let legacy: ConversionIngestService;
  let v2: ConversionIngestService;
  let bare: ConversionIngestService;
  const OLD_ENV = { ...process.env };
  const failures: string[] = [];

  // What the stand-ins were asked, per step.
  const calls: Record<string, unknown[]> = Object.fromEntries(
    options.callKeys.map((key) => [key, [] as unknown[]]),
  );

  const replayRaw = recordedServiceCalls(recordedDir, {
    effects: {
      logs: loggerLines(),
      collaboratorCalls: {
        begin() {
          for (const list of Object.values(calls)) list.length = 0;
          mockFxToUsd.mockClear();
        },
        end() {
          const copy: unknown = JSON.parse(JSON.stringify(calls));
          return normalizeIds(
            options.sortCopiedRowKeys === true ? sortKeys(copy) : copy,
          );
        },
      },
      commands: commandLog(
        () => connection,
        options.sortCopiedRowKeys === true,
      ),
      rows: {
        begin: () => undefined,
        async end() {
          const out: Record<string, unknown> = {};
          for (const [name, target] of Object.entries(models)) {
            if (!ROW_SETS.has(name)) continue;
            out[name] = await rowsOf(target, options.sortRowKeys === true);
          }
          return out;
        },
      },
    },
  });

  /**
   * One step. The clock is set from the step's own number (its name prefix),
   * then the shared replay runs. A failure is kept, not thrown.
   */
  const replay = async (
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ) => {
    jest.setSystemTime(
      new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
    );
    generatedIds.clear();
    try {
      await replayRaw(name, call, run, prepare);
    } catch (error) {
      failures.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  async function withEnv(vars: Env, run: () => Promise<unknown>) {
    const before = { ...process.env };
    for (const [key, value] of Object.entries(vars)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      process.env = before;
    }
  }

  const pick = (kind: ServiceKind) =>
    kind === 'v2' ? v2 : kind === 'bare' ? bare : legacy;

  /** Runs with the one store call failing; restores the store in `finally`. */
  async function withFailure(
    fail: Fail | undefined,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    if (!fail) return run();
    let seen = 0;
    const hit = () => {
      seen += 1;
      return fail.every === true || seen === (fail.nth ?? 1);
    };
    let spy: jest.SpyInstance;
    if (fail.op === 'create') {
      const original = (
        models[fail.collection].create as (...a: unknown[]) => unknown
      ).bind(models[fail.collection]);
      spy = jest
        .spyOn(models[fail.collection], 'create')
        .mockImplementation(((...args: unknown[]) =>
          hit()
            ? Promise.reject(storeError(fail.code))
            : original(...args)) as never);
    } else {
      const original = execInPlace();
      spy = jest
        .spyOn(mongoose.Query.prototype, 'exec')
        .mockImplementation(function (
          this: {
            op: string;
            model: { collection: { collectionName: string } };
            getFilter(): Row;
            getUpdate(): unknown;
          },
          ...args: unknown[]
        ) {
          const matches =
            this.op === fail.op &&
            this.model.collection.collectionName ===
              models[fail.collection].collection.collectionName &&
            (!fail.when || fail.when(this));
          if (matches && hit()) return Promise.reject(storeError(fail.code));
          return (original as (...a: unknown[]) => unknown).apply(this, args);
        } as never);
    }
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  }

  /**
   * Runs with a rival writer: just before the matching store call, `act`
   * writes through the second connection (which does not monitor commands, so
   * the rival's write is no command of the step), and the call then goes on as
   * it would have. It is how a duplicate key is reached on purpose: the rival's
   * row is stored after the service read and before it wrote. Restores the
   * store in `finally`.
   */
  async function withRival(
    rival: Rival | undefined,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    if (!rival) return run();
    let seen = 0;
    /** Whether the rival acted on this call. */
    const turn = async (): Promise<boolean> => {
      seen += 1;
      if (rival.every || seen === (rival.nth ?? 1)) {
        await rival.act(rig.side());
        return true;
      }
      return false;
    };
    let spy: jest.SpyInstance;
    if (rival.op === 'create') {
      const original = (
        models[rival.collection].create as (...a: unknown[]) => unknown
      ).bind(models[rival.collection]);
      spy = jest
        .spyOn(models[rival.collection], 'create')
        .mockImplementation((async (...args: unknown[]) => {
          if ((await turn()) && rival.lose) throw storeError(11000);
          return original(...args);
        }) as never);
    } else {
      const original = execInPlace();
      spy = jest
        .spyOn(mongoose.Query.prototype, 'exec')
        .mockImplementation(async function (
          this: {
            op: string;
            model: { collection: { collectionName: string } };
            getFilter(): Row;
            getUpdate(): unknown;
          },
          ...args: unknown[]
        ) {
          const matches =
            this.op === rival.op &&
            this.model.collection.collectionName ===
              models[rival.collection].collection.collectionName &&
            (!rival.when || rival.when(this));
          if (matches && (await turn()) && rival.lose) {
            throw storeError(11000);
          }
          return (original as (...a: unknown[]) => unknown).apply(this, args);
        } as never);
    }
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  }

  async function seed(world: World) {
    for (const target of Object.values(models)) {
      await target.collection.deleteMany({});
    }
    await connection
      .collection('conversion_merchant_order_claims')
      .deleteMany({});
    const put = async (name: string, rows: Row[] | undefined) => {
      if (rows && rows.length > 0) {
        await models[name].collection.insertMany(rows as never);
      }
    };
    await put('offers', world.offers ?? BASE_OFFERS);
    await put('deeplinks', world.mints ?? BASE_MINTS);
    await put('users', world.users ?? BASE_USERS);
    await put('walletadjustments', world.lines);
    await put('activations', world.activations);
    await put('brandtermsversions', world.versions);
    await put('conversions', world.conversions);
    if (world.fee !== null) {
      await put('feerates', [world.fee ?? { system: 30, max_cap: 100000 }]);
    }
  }

  const stages =
    (...list: Array<() => Promise<void>>) =>
    async () => {
      for (const one of list) await one();
    };
  /** The pull's approval, or any other stored change, made directly. */
  const setRow = (filter: Row, set: Row) => async () => {
    await models.conversions.collection.updateOne(filter, { $set: set });
  };

  // The approved, confirmed state a pull leaves, for the steps that start
  // from an order the partner already paid.
  const APPROVED = (id: number) =>
    setRow(
      { conversion_id: id },
      {
        conversion_status: 'approved',
        partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
      },
    );
  const PAID = (id: number) =>
    setRow(
      { conversion_id: id },
      {
        conversion_status: 'approved',
        partner_status: 'paid',
        partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
        partner_paid_at: new Date('2026-11-16T06:00:00.000Z'),
      },
    );

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_NOW,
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
    const database = `${databasePrefix}_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    const hello = await connection.db!.admin().command({ hello: 1 });
    if (!hello.setName) {
      throw new Error('This suite needs a replica set (npm run test:mongo).');
    }
    if (options.sideConnection) {
      // Never monitored, so what it sends is not a command of any step: a
      // rival writer that acts between two of the service's own calls.
      sideConnection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
    }
    const make = (key: string, name: string, schema: mongoose.Schema) => {
      models[key] = connection.model(name, schema) as never;
    };
    make('conversions', Conversion.name, ConversionSchema);
    make('offers', Offer.name, OfferSchema);
    make('deeplinks', Deeplink.name, DeeplinkSchema);
    make('users', User.name, UserSchema);
    make(
      'activations',
      GototrackActivationEvent.name,
      GototrackActivationEventSchema,
    );
    make('walletadjustments', WalletAdjustment.name, WalletAdjustmentSchema);
    make('feerates', FeeRate.name, FeeRateSchema);
    make('brandtermsversions', BrandTermsVersion.name, BrandTermsVersionSchema);
    make(
      'transitions',
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    );
    make(
      'quarantines',
      QuestConversionQuarantine.name,
      QuestConversionQuarantineSchema,
    );
    make('outbox', QuestOutbox.name, QuestOutboxSchema);
    for (const target of Object.values(models)) {
      await target.createCollection();
    }
    await connection.createCollection('conversion_merchant_order_claims');
    // The unique keys a duplicate conversion and a duplicate line meet.
    await models.conversions.createIndexes();
    await models.walletadjustments.createIndexes();

    mockFxToUsd.mockImplementation(async (currency: string, amount: number) => {
      calls.fx.push({ currency, amount });
      const rate = options.fxRate();
      return rate === null
        ? { usdAmount: null, exchangeRate: null, fxSource: null }
        : {
            usdAmount: amount * rate,
            exchangeRate: rate,
            fxSource: {
              provider: 'synthetic',
              botDay: null,
              lastGood: false,
            },
          };
    });

    const lifecycle = (durable: boolean) =>
      new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          models.conversions as never,
          models.transitions as never,
          models.quarantines as never,
          models.outbox as never,
          connection,
        ),
        {
          durableJournalRequired: async (...args: unknown[]) => {
            calls.durableJournalRequired.push(args);
            return durable;
          },
          assertReady: async (...args: unknown[]) => {
            calls.assertReady.push(args);
            return undefined;
          },
        } as never,
        {
          // Whether a session was passed, never the session itself.
          freezeMatchingInSession: async (at: unknown, session?: unknown) => {
            calls.revisionFence.push({
              at,
              session: session !== undefined && session !== null,
            });
            return 0;
          },
        } as never,
      );
    const record =
      (key: string, answer?: () => unknown) =>
      (...args: unknown[]) => {
        calls[key].push(args);
        return answer ? answer() : Promise.resolve();
      };
    const build = (kind: ServiceKind) =>
      new ConversionIngestService(
        models.conversions as never,
        models.offers as never,
        new MongoConversionIngestAdapter(
          models.offers as never,
          models.deeplinks as never,
          models.conversions as never,
          models.activations as never,
          models.walletadjustments as never,
          models.users as never,
          models.feerates as never,
          models.brandtermsversions as never,
        ),
        models.users as never,
        (kind === 'bare' ? undefined : lifecycle(kind === 'v2')) as never,
        { capture: record('analytics') } as never,
        { dispatch: record('notifications') } as never,
        models.activations as never,
        {
          enabledForIngestion: record(
            'enabledForIngestion',
            () => (options.provisionalScore?.() ?? 'on') !== 'off',
          ),
          enqueuePersistedConversion: record('provisionalScore', () =>
            (options.provisionalScore?.() ?? 'on') === 'fails'
              ? Promise.reject(new Error('score queue down (injected)'))
              : Promise.resolve(1),
          ),
        } as never,
        { observeConversion: record('sponsorAttribution') } as never,
        {
          linkConversion: record('trackingTaps', () =>
            Promise.resolve(options.tapSnapshot()),
          ),
          recordOrderState: record('trackingTaps'),
        } as never,
        { record: record('partnerNotices') } as never,
        { stampAndQueue: record('rejectionReasons') } as never,
        models.feerates as never,
        models.walletadjustments as never,
        models.brandtermsversions as never,
        new FlaggedProgrammeHoldService(
          new MongoOfferCashbackAllowedAdapter(models.offers as never),
          new MongoAffiliateCatalogueAdapter(
            models.offers as never,
            {} as never,
          ),
          new MongoFlaggedProgrammeHoldAdapter(
            models.brandtermsversions as never,
          ),
        ),
      );
    legacy = build('legacy');
    v2 = build('v2');
    bare = build('bare');
  });

  afterEach(() => {
    const failed = failures.splice(0);
    if (failed.length > 0) {
      throw new Error(
        `${failed.length} recorded step(s) failed:\n\n${failed.join('\n\n')}`,
      );
    }
  });

  afterAll(async () => {
    process.env = { ...OLD_ENV };
    jest.restoreAllMocks();
    await connection?.dropDatabase().catch(() => undefined);
    await sideConnection?.close();
    await connection?.close();
    jest.useRealTimers();
    const orphans = replayRaw.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  const rig = {
    models,
    calls,
    replay,
    withEnv,
    withFailure,
    withRival,
    seed,
    pick,
    stages,
    setRow,
    APPROVED,
    PAID,
    /** The connection that records commands. */
    connection: () => connection,
    /** The second connection; only when `sideConnection` was asked for. */
    side: () => {
      if (!sideConnection) throw new Error('sideConnection was not asked for');
      return sideConnection;
    },
  };
  return rig;
}
