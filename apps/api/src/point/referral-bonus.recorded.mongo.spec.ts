import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  PAYOUT_RECORD_INDEXES,
  PAYOUT_RECORDS_COLLECTION,
} from 'src/withdraw/payout-record';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import {
  clawBackReferralBonuses,
  type ReferralBonusClawbackMode,
} from './referral-bonus-clawback';
import {
  buildReferralBonusHook,
  type ReferralBonusHookInput,
} from './referral-bonus-hook';
import {
  settleReferralBonuses,
  type ReferralBonusSettleMode,
} from './referral-bonus-settle';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoReferralProgrammeAdapter } from './referral-programme.mongo.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import {
  REFERRAL_REWARD_DEFAULTS,
  type InviterRewardSettings,
} from './referral-reward-settings';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';

/**
 * #6403 Part 10, PR A: the referral bonus cash writers, recorded on main
 * before they move behind the data-access layer. The four entry points are
 * called directly, each on its real models over a loopback replica set:
 *
 * - the hook that mints an inviter's bonus for a friend's purchase
 *   (`buildReferralBonusHook`, with the writer it calls);
 * - the settle step (`settleReferralBonuses`: promote, void, hold, the slot
 *   repair, dry run and off);
 * - the clawback (`clawBackReferralBonuses`: the give-back pass, the
 *   unfinished take-backs, the take-back pass, dry run, restores-only, off);
 * - the programme settings (`ReferralProgrammeService`: its reads, its saves in
 *   a transaction with their activity row, the version check and the start
 *   lines).
 *
 * Each step records its call, its answer, every driver command it sends (the
 *   full wire body, without the session fields), every row of the collections
 *   it touches afterwards, each call it makes to a stand-in (notices,
 *   analytics, the injected logger) and every Nest log line. Every step starts
 *   from its own fixture: the collections are emptied, the ObjectId counter
 *   starts at zero and the clock is frozen at 15 Nov 2026 12:00 in Bangkok,
 *   after the partner-paid cut-over of 28 Oct 2026.
 *
 * A row the server mints on an upsert carries an `_id` from the server's own
 * clock; the files name it by its natural key instead. The strings below are
 * written out, not imported, so the file runs on main as it does after the
 * move.
 */

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const RECORDINGS = `${__dirname}/../test-support/recorded/referral-bonus`;

const NOW = new Date('2026-11-15T05:00:00.000Z');
/** Before the partner-paid cut-over: a bonus minted then is paid at once. */
const BEFORE_CUT_OVER = new Date('2026-10-20T05:00:00.000Z');
const MINTED = new Date('2026-11-01T03:00:00.000Z');
const LATER_MINTED = new Date('2026-11-02T03:00:00.000Z');
const PARTNER_PAID_AT = new Date('2026-11-05T03:00:00.000Z');
const REVERSED_AT = new Date('2026-11-10T03:00:00.000Z');
const NIGHT_BEFORE = new Date('2026-11-14T05:00:00.000Z');
const FRIEND_BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const FRIEND_APPROVED = new Date('2026-11-12T05:00:00.000Z');
const PROGRAMME_VERSION = new Date('2026-11-01T00:00:00.000Z');
const STALE_VERSION = new Date('2026-10-01T00:00:00.000Z');
/** The second of two settle runs that start together. */
const SECOND_RUN_NOW = new Date('2026-11-15T05:30:00.000Z');

/** The ObjectId generator's process bytes while a step runs. */
const PROCESS_UNIQUE = Uint8Array.of(0x64, 0x10, 0x0a, 0x0b, 0);
const PROCESS_UNIQUE_HEX = '64100a0b00';

const TRANSACTION = '<transaction>';
const WATCHED = [
  'conversions',
  'referralpayouts',
  'walletadjustments',
  'users',
  'feerates',
  'referralprogrammes',
  'admin_activity_events',
  PAYOUT_RECORDS_COLLECTION,
] as const;
const DUAL_WRITE = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const CLEARED_ENV = [
  DUAL_WRITE,
  'MAX_CAP_ENFORCE_FROM',
  'CASHBACK_LOCK_ENABLED',
  'REFERRAL_V2_ENABLED',
] as const;

/** A fixture id: zero time, so it is never one the server or the generator makes. */
const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));

const INVITER = oid(0x101);
const FRIEND = oid(0x102);
const OTHER_FRIEND = oid(0x103);
const LONE = oid(0x104);
const BARRED = oid(0x105);
const UNSTAMPED = oid(0x106);
const OLD_INVITER = oid(0x107);
const MERGED_FRIEND = oid(0x108);
const KEPT_FRIEND = oid(0x109);
const FEE_RATE_ID = oid(0x601);
const PROGRAMME_ID = oid(0x701);

const orderId = (n: number) => oid(0x2000 + n);
const bonusId = (n: number) => oid(0x3000 + n);
const payoutId = (n: number) => oid(0x4000 + n);
const lineId = (n: number) => oid(0x5000 + n);

const ACTOR = { id: 'fixture-admin-6403', label: 'Fixture operator' };

type Row = Record<string, unknown>;

const friendKey = (id: number) => `fixture:purchase:${id}`;
const bonusKey = (id: number) => `referral:bonus:v1:source:${friendKey(id)}`;
const takeBackKey = (n: number, episode = 1) =>
  `referral-bonus-reversal:${bonusId(n).toHexString()}:${episode}:take_back`;
const restoreKey = (n: number, episode = 1) =>
  `referral-bonus-reversal:${bonusId(n).toHexString()}:${episode}:restore`;

function member(id: Types.ObjectId, extra: Row = {}): Row {
  return { _id: id, createdAt: new Date('2026-09-01T00:00:00.000Z'), ...extra };
}

/** INVITER's friend, eligible since sign-up. */
const friend = () =>
  member(FRIEND, {
    referred_by: INVITER.toHexString(),
    referral_bonus_eligible: true,
  });

/** The friend's order a bonus names: conversion `id`, approved and unpaid. */
function friendOrder(id: number, extra: Row = {}): Row {
  return {
    _id: orderId(id),
    conversion_id: id,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `friend-${id}`,
    offer_name: 'Fixture shop',
    user_id: FRIEND,
    aff_sub1: `user_id:${FRIEND.toHexString()}`,
    conversion_status: 'approved',
    partner_status: 'approved',
    currency: 'THB',
    payout: 100,
    datetime_conversion: FRIEND_BOUGHT,
    legacy_point_payout_key: friendKey(id),
    ...extra,
  };
}

const paidOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, {
    partner_status: 'paid',
    partner_paid_at: PARTNER_PAID_AT,
    ...extra,
  });
const rejectedOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, {
    conversion_status: 'rejected',
    partner_status: 'rejected',
    ...extra,
  });
const reversedOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, { partner_reversal_open_at: REVERSED_AT, ...extra });

/** INVITER's bonus `n` for the friend order `id`: pending unless `extra` says. */
function bonus(n: number, id: number, extra: Row = {}): Row {
  return {
    _id: bonusId(n),
    conversion_id: -id,
    source: 'involve',
    offer_name: 'referral_bonus_conversion',
    user_id: INVITER,
    aff_sub1: `user_id:${INVITER.toHexString()}`,
    conversion_status: 'pending',
    payout: 10.5,
    currency: 'THB',
    datetime_conversion: MINTED,
    referral_bonus_payout_key: bonusKey(id),
    referral_bonus_source_conversion_id: id,
    ...extra,
  };
}

const paidBonus = (n: number, id: number, extra: Row = {}) =>
  bonus(n, id, { conversion_status: 'approved', ...extra });

/** A bonus the clawback took back last night, in episode 1. */
const takenBack = (n: number, id: number, extra: Row = {}) =>
  paidBonus(n, id, {
    referral_bonus_reversal_open_at: NIGHT_BEFORE,
    referral_bonus_reversal_count: 1,
    ...extra,
  });

/** The bonus's payout row: one slot in the friend's ten. */
function payoutRow(id: number, extra: Row = {}): Row {
  return {
    _id: payoutId(id),
    referrer_id: INVITER,
    referee_id: FRIEND,
    source_conversion_id: id,
    source_payout_key: friendKey(id),
    source_amount: 100,
    percent: 15,
    bonus_amount: 10.5,
    idempotency_key: bonusKey(id),
    createdAt: MINTED,
    ...extra,
  };
}

/** A clawback line on INVITER's wallet. */
function line(
  n: number,
  key: string,
  kind: 'take_back' | 'restore',
  extra: Row = {},
): Row {
  return {
    _id: lineId(n),
    user_id: INVITER,
    type: kind === 'take_back' ? 'debit' : 'credit',
    amount: 10.5,
    currency: 'THB',
    reason: 'Fixture clawback line',
    partner_reversal: {
      kind,
      subject: 'referral_bonus',
      conversion_id: String(9300 + n),
      episode: 1,
      ...(kind === 'take_back' ? { final: false } : {}),
    },
    admin_id: 'system:referral-bonus-reversal',
    admin_name: 'Referral bonus clawback (automatic)',
    idempotency_key: key,
    createdAt: NIGHT_BEFORE,
    ...extra,
  };
}

type Fixture = Partial<Record<(typeof WATCHED)[number], Row[]>>;

const SETTINGS: InviterRewardSettings = {
  ...REFERRAL_REWARD_DEFAULTS,
  inviter_reward_percent: 20,
  inviter_max_conversions: 3,
  referral_bonus_enabled: true,
  inviter_bonus_started_at: new Date('2026-10-01T00:00:00.000Z'),
};

const FEE_RATE: Row = {
  _id: FEE_RATE_ID,
  system: 20,
  max_cap: 500,
  referral_bonus_percent: 12,
};

/** A purchase of FRIEND's that pays INVITER a bonus. */
function purchase(id: number, extra: Partial<ReferralBonusHookInput> = {}) {
  return {
    refereeUserId: FRIEND.toHexString(),
    sourceRawPayout: 100,
    sourceCurrency: 'THB',
    sourceConversionId: id,
    sourcePayoutKey: friendKey(id),
    sourceApprovedAt: FRIEND_APPROVED,
    sourceDatetimeConversion: FRIEND_BOUGHT,
    ...extra,
  } satisfies ReferralBonusHookInput;
}

/** What a refused call threw: its kind, and the answer a client would get. */
function thrown(error: unknown): Row {
  const failure = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    getStatus?: () => unknown;
    getResponse?: () => unknown;
  };
  if (typeof failure.getStatus === 'function') {
    return {
      name: failure.name,
      status: failure.getStatus(),
      response: failure.getResponse?.(),
    };
  }
  return { name: failure.name, code: failure.code, message: failure.message };
}

async function refusal(call: () => Promise<unknown>): Promise<Row> {
  try {
    await call();
  } catch (error) {
    // A refusal of the command log is the harness's, never the call's.
    if (String((error as Error)?.message).startsWith('mongoCommandLog:')) {
      throw error;
    }
    return { threw: thrown(error) };
  }
  throw new Error('The call was expected to be refused.');
}

/** An ObjectId the fixture or the frozen generator made, not the server. */
function isOurs(hex: string): boolean {
  return hex.startsWith('00000000') || hex.slice(8, 18) === PROCESS_UNIQUE_HEX;
}

/**
 * `value` with each id the server minted written as its label, the session's
 * cluster time as a marker, and each sort as its ordered entries (a recording
 * compares objects without their key order).
 */
function normalize(
  value: unknown,
  labels: ReadonlyMap<string, string>,
): unknown {
  if (typeof value === 'string') {
    return value.replace(/[0-9a-f]{24}/g, (hex) =>
      labels.has(hex) ? `<${labels.get(hex)}>` : hex,
    );
  }
  if (Array.isArray(value))
    return value.map((entry) => normalize(entry, labels));
  if (!value || typeof value !== 'object') return value;
  const row = value as Row;
  if (typeof row.$oid === 'string') {
    const label = labels.get(row.$oid);
    if (label) return { minted: label };
    if (!isOurs(row.$oid)) {
      throw new Error(`An id the server minted has no label: ${row.$oid}`);
    }
    return row;
  }
  return Object.fromEntries(
    Object.entries(row).map(([key, entry]) => {
      if (key === 'afterClusterTime')
        return [key, '<the session cluster time>'];
      if (
        (key === 'sort' || key === '$sort') &&
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry)
      ) {
        return [key, { ordered: normalize(Object.entries(entry), labels) }];
      }
      return [key, normalize(entry, labels)];
    }),
  );
}

/** The collection a driver command names, or the transaction marker. */
function commandCollection(
  commandName: string,
  command: Record<string, unknown>,
): string | undefined {
  const ends =
    commandName === 'commitTransaction' || commandName === 'abortTransaction';
  const collection = ends ? TRANSACTION : command[commandName];
  return typeof collection === 'string' ? collection : undefined;
}

/** A command's body without the session fields, which change on every run. */
function withoutSession(command: Record<string, unknown>) {
  const {
    $db: _database,
    $clusterTime: _clusterTime,
    lsid: _session,
    txnNumber: _transactionNumber,
    recoveryToken: _recoveryToken,
    ...body
  } = command;
  return body;
}

/** One driver command, its full wire body without the session fields. */
function wireCommand(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  const collection = commandCollection(commandName, command);
  if (collection === undefined) return [];
  const { BSON } = mongoose.mongo;
  const wire = BSON.deserialize(
    BSON.serialize(withoutSession(command), { ignoreUndefined: false }),
  );
  return [
    { collection, command: commandName, body: BSON.EJSON.serialize(wire) },
  ];
}

/**
 * The BSON type manifest (#7541 CR1). The recordings are relaxed JSON, where a
 * Double, an Int32 and an Int64 of one value read the same, so a writer that
 * changes the type of any field is invisible to them. Each step also reduces
 * the commands the code sends and the rows it stores to a map of field path to
 * BSON type, read without promotion, and compares it with this file. The
 * default run only compares, and a missing file fails; `RECORD_BSON_TYPES=1`
 * writes the file from the unchanged code and never overwrites it.
 */
const BSON_TYPES = `${__dirname}/referral-bonus.recorded.bson-types.json`;
const RECORD_BSON_TYPES = process.env.RECORD_BSON_TYPES === '1';

/** A field path and its BSON type; two types seen at one path read `A|B`. */
type TypeMap = Record<string, string>;
type CommandTypes = { collection: string; command: string; types: TypeMap };
type StepTypes = {
  commands: CommandTypes[];
  rows: Record<string, TypeMap[]>;
};

function collectTypes(
  value: unknown,
  path: string,
  seen: Map<string, Set<string>>,
): void {
  const add = (type: string) => {
    const types = seen.get(path) ?? new Set<string>();
    types.add(type);
    seen.set(path, types);
  };
  if (value === null || value === undefined) return add('null');
  if (Array.isArray(value)) {
    add('array');
    for (const entry of value) collectTypes(entry, `${path}[]`, seen);
    return;
  }
  if (value instanceof Date) return add('date');
  if (typeof value === 'object') {
    const bsonType = (value as { _bsontype?: string })._bsontype;
    if (bsonType) return add(bsonType);
    add('object');
    for (const [key, entry] of Object.entries(value)) {
      collectTypes(entry, path ? `${path}.${key}` : key, seen);
    }
    return;
  }
  if (typeof value === 'number') {
    throw new Error(`A number was promoted, so its BSON type is lost: ${path}`);
  }
  add(typeof value);
}

/** `value`'s field paths and BSON types, in the order of the paths. */
function typeMap(value: unknown): TypeMap {
  const seen = new Map<string, Set<string>>();
  collectTypes(value, '', seen);
  return Object.fromEntries(
    [...seen]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, types]) => [path || '.', [...types].sort().join('|')]),
  );
}

/** Each entry once, in the order of its JSON text, so a replay compares sets. */
function uniqueByText<T>(entries: readonly T[]): T[] {
  const byText = new Map(
    entries.map((entry) => [JSON.stringify(entry), entry]),
  );
  return [...byText]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, entry]) => entry);
}

/** The BSON types of every command a step sends to a watched collection. */
function commandTypeLog(client: ReturnType<Connection['getClient']>) {
  const { BSON } = mongoose.mongo;
  const names = new Set<string>([...WATCHED, TRANSACTION]);
  const sent: CommandTypes[] = [];
  const listener = (event: {
    commandName: string;
    command: Record<string, unknown>;
  }) => {
    const collection = commandCollection(event.commandName, event.command);
    if (collection === undefined || !names.has(collection)) return;
    const raw = BSON.deserialize(
      BSON.serialize(withoutSession(event.command), { ignoreUndefined: false }),
      { promoteValues: false, promoteLongs: false },
    );
    sent.push({
      collection,
      command: event.commandName,
      types: typeMap(raw),
    });
  };
  client.on('commandStarted', listener);
  return {
    stop(): CommandTypes[] {
      client.off('commandStarted', listener);
      return uniqueByText(sent);
    },
  };
}

function readTypeManifest(): Record<string, StepTypes> {
  if (!existsSync(BSON_TYPES)) {
    throw new Error(
      `No BSON type manifest at ${BSON_TYPES}. Write it on the unchanged code: RECORD_BSON_TYPES=1 npm run test:mongo -w gogocash-api -- src/point/referral-bonus.recorded.mongo.spec.ts`,
    );
  }
  return JSON.parse(readFileSync(BSON_TYPES, 'utf8'));
}

/** Compares one step's BSON types with the manifest, naming the step. */
function checkStepTypes(name: string, actual: StepTypes): void {
  const expected = readTypeManifest()[name];
  if (!expected) {
    throw new Error(
      `The BSON type manifest ${BSON_TYPES} has no entry for step ${name}.`,
    );
  }
  try {
    expect(JSON.parse(JSON.stringify(actual))).toStrictEqual(expected);
  } catch (error) {
    throw new Error(
      `The BSON types of step ${name} differ from the manifest ${BSON_TYPES}:\n${(error as Error).message}`,
    );
  }
}

/** One map to a line, so each pinned shape is one line of the file. */
function manifestText(value: unknown, indent = ''): string {
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((entry) => `${inner}${manifestText(entry, inner)}`).join(',\n')}\n${indent}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    if (entries.every(([, entry]) => typeof entry === 'string')) {
      return JSON.stringify(value);
    }
    return `{\n${entries
      .map(
        ([key, entry]) =>
          `${inner}${JSON.stringify(key)}: ${manifestText(entry, inner)}`,
      )
      .join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

/**
 * The end of the suite. With `RECORD_BSON_TYPES=1` it writes the manifest
 * (never over an existing one) when every recorded step ran; otherwise it
 * fails a manifest entry no recorded step owns, unless the run is narrowed.
 */
function finishTypes(
  pinned: ReadonlyMap<string, StepTypes>,
  steps: ReadonlySet<string>,
  filter: string | undefined,
): void {
  if (RECORD_BSON_TYPES) {
    const all = readdirSync(RECORDINGS)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.replace(/\.json$/, ''))
      .sort();
    if (filter || [...pinned.keys()].sort().join('\n') !== all.join('\n')) {
      throw new Error(
        'RECORD_BSON_TYPES=1 writes the manifest from a run of every recorded step; this run was narrowed or missed one.',
      );
    }
    const manifest = Object.fromEntries(
      all.map((name) => [name, pinned.get(name)]),
    );
    writeFileSync(BSON_TYPES, `${manifestText(manifest)}\n`, { flag: 'wx' });
    return;
  }
  if (filter) return;
  const orphans = Object.keys(readTypeManifest()).filter(
    (name) => !steps.has(name),
  );
  if (orphans.length > 0) {
    throw new Error(
      `The BSON type manifest has entries no step replayed: ${orphans.join(', ')}. A step was dropped or renamed: change the manifest in the same change.`,
    );
  }
}

/** Calls to the stand-ins a step passes in, in call order. */
function callLog() {
  let calls: unknown[] = [];
  return {
    record(name: string, ...args: unknown[]) {
      calls.push([name, ...args]);
    },
    begin() {
      calls = [];
    },
    end() {
      return calls.splice(0);
    },
  };
}

/** Every Nest `Logger` line; an error keeps its message, never the stack. */
function nestLog(): EffectSource {
  let spies: jest.SpyInstance[] = [];
  let lines: unknown[] = [];
  return {
    begin() {
      for (const spy of spies) spy.mockRestore();
      lines = [];
      spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            lines.push([level, String(args[0])]);
          }),
      );
    },
    end() {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      return lines.splice(0);
    },
  };
}

/**
 * The suite's teardown. Every part is attempted even when an earlier one
 * fails, so a refused `dropDatabase()` or `rival.close()` cannot leave the
 * primary connection open; the failures are then thrown, so a teardown error
 * still fails the suite.
 */
async function tearDown(parts: {
  check: () => void;
  rival?: Pick<Connection, 'close'>;
  connection?: Pick<Connection, 'dropDatabase' | 'close'>;
}): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (cleanup: () => unknown) => {
    try {
      await cleanup();
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt(parts.check);
  await attempt(() => parts.rival?.close());
  await attempt(() => parts.connection?.dropDatabase());
  await attempt(() => parts.connection?.close());
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, 'The teardown failed in several parts.');
  }
}

describeMongo(
  'referral bonus cash writers before the data-access move (#6403 Part 10)',
  () => {
    jest.setTimeout(120_000);
    const database = `referral_bonus_p10_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let rival: Connection;
    let conversionModel: Model<Conversion>;
    let referralPayoutModel: Model<ReferralPayout>;
    let walletAdjustmentModel: Model<WalletAdjustment>;
    let userModel: Model<User>;
    let feeRateModel: Model<FeeRate>;
    let programmeModel: Model<ReferralProgramme>;
    let activityModel: Model<AdminActivityEvent>;
    let programme: ReferralProgrammeService;
    const labels = new Map<string, string>();
    const pinned = new Map<string, StepTypes>();
    const steps = new Set<string>();
    const store = () => connection.db!;
    const calls = callLog();

    async function rows() {
      return Promise.all(
        WATCHED.map(
          async (name) =>
            [
              name,
              await store()
                .collection(name)
                .find({})
                .sort({ _id: 1 })
                .toArray(),
            ] as const,
        ),
      );
    }

    /** Each watched collection's stored rows as BSON types, read unpromoted. */
    async function storedTypes(): Promise<Record<string, TypeMap[]>> {
      const out: Record<string, TypeMap[]> = {};
      for (const name of WATCHED) {
        const stored = await store()
          .collection(name)
          .find({}, { promoteValues: false, promoteLongs: false })
          .sort({ _id: 1 })
          .toArray();
        if (stored.length > 0) out[name] = uniqueByText(stored.map(typeMap));
      }
      return out;
    }

    /** Names each row the server minted by its natural key. */
    function labelMinted(snapshot: Awaited<ReturnType<typeof rows>>) {
      const minted = (document: Row) => {
        const hex = String(document._id);
        return /^[0-9a-f]{24}$/.test(hex) && !isOurs(hex) ? hex : null;
      };
      const byName = new Map(snapshot);
      for (const [name, key] of [
        ['conversions', 'referral_bonus_payout_key'],
        ['referralpayouts', 'idempotency_key'],
        ['referralprogrammes', 'singleton_key'],
        ['walletadjustments', 'idempotency_key'],
      ] as const) {
        for (const document of byName.get(name) ?? []) {
          const hex = minted(document);
          if (hex) labels.set(hex, `${name} ${String(document[key] ?? 'row')}`);
        }
      }
      for (const document of byName.get(PAYOUT_RECORDS_COLLECTION) ?? []) {
        const hex = minted(document);
        if (!hex) continue;
        const origin = String(document.origin_id);
        labels.set(
          hex,
          `${PAYOUT_RECORDS_COLLECTION} of ${String(document.origin_collection)} ${labels.get(origin) ?? origin}`,
        );
      }
    }

    const log = mongoCommandLog(
      () => connection,
      [...WATCHED, TRANSACTION],
      wireCommand,
    );
    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        // Ends command capture, then reads the rows to name the minted ids.
        commands: {
          begin: () => log.begin(),
          async end() {
            const sent = log.end() as unknown[];
            labelMinted(await rows());
            return normalize(sent, labels);
          },
        },
        rows: {
          begin() {},
          async end() {
            const snapshot = await rows();
            labelMinted(snapshot);
            return normalize(
              mongoose.mongo.BSON.EJSON.serialize(Object.fromEntries(snapshot)),
              labels,
            );
          },
        },
        calls: {
          begin: () => calls.begin(),
          end: () => normalize(calls.end(), labels),
        },
        logs: (() => {
          const source = nestLog();
          return {
            begin: () => source.begin(),
            end: async () => normalize(await source.end(), labels),
          };
        })(),
      },
    });

    async function seed(fixture: Fixture) {
      for (const [name, documents] of Object.entries(fixture)) {
        if (documents?.length)
          await store().collection(name).insertMany(documents);
      }
    }

    /** Server-side refusal of matching writes on `collection`. */
    async function refuseWrites(collection: string, validator: Row) {
      await store().command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    const logger = {
      log: (message: string) => calls.record('logger.log', message),
      warn: (message: string) => calls.record('logger.warn', message),
      error: (message: string) => calls.record('logger.error', message),
    };

    function hook(options: { settings?: InviterRewardSettings | null } = {}) {
      const settings =
        options.settings === undefined ? SETTINGS : options.settings;
      return buildReferralBonusHook({
        userModel,
        feeRateModel,
        referralPayoutModel,
        conversionModel,
        ...(settings
          ? {
              rewardSettings: async () => {
                calls.record('rewardSettings');
                return settings;
              },
            }
          : {}),
        notify: async (input) => {
          calls.record('notify', input);
          return { status: 'sent' };
        },
        onAttributed: async (input) => {
          calls.record('onAttributed', input);
        },
      });
    }

    const settle = (
      mode: ReferralBonusSettleMode,
      batchSize?: number,
      now: Date = NOW,
    ) =>
      settleReferralBonuses(
        {
          conversionModel,
          referralPayoutModel,
          logger,
          notify: async (input) => {
            calls.record('notify', input);
            return { status: 'sent' };
          },
          analytics: async (input) => {
            calls.record('analytics', input);
          },
        },
        { mode, now, ...(batchSize ? { batchSize } : {}) },
      );

    const clawback = (
      mode: ReferralBonusClawbackMode,
      options: { batchSize?: number; lines?: unknown } = {},
    ) =>
      clawBackReferralBonuses(
        {
          conversionModel,
          referralPayoutModel,
          walletAdjustmentModel: (options.lines ??
            walletAdjustmentModel) as never,
          logger,
          notify: async (input) => {
            calls.record('notify', input);
          },
        },
        {
          mode,
          now: NOW,
          ...(options.batchSize ? { batchSize: options.batchSize } : {}),
        },
      );

    beforeAll(async () => {
      const address = localMongoDatabaseUri(uri!, database);
      // `ignoreUndefined: false` matches how `wireCommand` serializes a
      // command, so a loopback URI that says `ignoreUndefined=true` cannot
      // drop a field the recordings expect as `null`.
      connection = await mongoose
        .createConnection(address, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          ignoreUndefined: false,
        })
        .asPromise();
      rival = await mongoose
        .createConnection(address, {
          autoIndex: false,
          autoCreate: false,
          ignoreUndefined: false,
        })
        .asPromise();
      conversionModel = connection.model(Conversion.name, ConversionSchema);
      referralPayoutModel = connection.model(
        ReferralPayout.name,
        ReferralPayoutSchema,
      );
      walletAdjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      );
      userModel = connection.model(User.name, UserSchema);
      feeRateModel = connection.model(FeeRate.name, FeeRateSchema);
      programmeModel = connection.model(
        ReferralProgramme.name,
        ReferralProgrammeSchema,
      );
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      for (const name of WATCHED) await store().createCollection(name);
      for (const model of [
        conversionModel,
        referralPayoutModel,
        walletAdjustmentModel,
        programmeModel,
        activityModel,
      ] as unknown as Model<unknown>[]) {
        await model.createIndexes();
      }
      for (const index of PAYOUT_RECORD_INDEXES) {
        await store()
          .collection(PAYOUT_RECORDS_COLLECTION)
          .createIndex(index.key, { name: index.name, unique: index.unique });
      }
      programme = new ReferralProgrammeService(
        new MongoReferralProgrammeAdapter(feeRateModel, programmeModel),
        new MongoTransactionAdapter(programmeModel.db as never),
        new AdminActivityService(
          new (
            await import('../admin/activity/admin-activity.mongo.adapter.ts')
          ).MongoAdminActivityAdapter(activityModel),
        ),
      );
    });

    afterAll(() =>
      tearDown({
        check: () => {
          checkEveryStepReplayed(
            recorded.unreplayed(),
            RECORDINGS,
            jestRunFilter(),
          );
          finishTypes(pinned, steps, jestRunFilter());
        },
        rival,
        connection,
      }),
    );

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      for (const constructor of new Set([
        Types.ObjectId,
        mongoose.mongo.ObjectId,
      ])) {
        const generator = constructor as unknown as {
          index: number;
          PROCESS_UNIQUE: Uint8Array;
        };
        generator.index = 0;
        generator.PROCESS_UNIQUE = PROCESS_UNIQUE;
      }
      for (const name of CLEARED_ENV) delete process.env[name];
      labels.clear();
      for (const name of [
        'conversions',
        'walletadjustments',
        'admin_activity_events',
      ]) {
        await store().command({
          collMod: name,
          validator: {},
          validationLevel: 'off',
        });
      }
      for (const name of WATCHED) await store().collection(name).deleteMany({});
    });

    afterEach(() => {
      // The recorder ends effects after the call returns; a failed assertion
      // inside a step must still remove the step's listeners and spies.
      try {
        log.end();
      } catch {
        // A concurrently call left open has already failed its step.
      }
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    /** One recorded step: `prepare` seeds and sets the switches first. */
    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) {
      it(name, async () => {
        steps.add(name);
        let sent: CommandTypes[] = [];
        await recorded(
          name,
          call,
          async () => {
            // Listens only while the call runs, as the command log does. The
            // rows are read after the step: a read inside it would be one of
            // the commands the recording lists.
            const commands = commandTypeLog(connection.getClient());
            try {
              return await run();
            } finally {
              sent = commands.stop();
            }
          },
          prepare,
        );
        const actual = { commands: sent, rows: await storedTypes() };
        if (RECORD_BSON_TYPES) pinned.set(name, actual);
        else checkStepTypes(name, actual);
      });
    }

    // ---- The hook: a friend's purchase mints the inviter's bonus. ----

    const counted: Row[] = [
      // Counted: an earlier purchase of FRIEND's that paid INVITER.
      payoutRow(8001),
      // Not counted, one per clause: voided, this same purchase, another friend.
      payoutRow(8002, { voided_at: NIGHT_BEFORE }),
      payoutRow(9001, {
        _id: payoutId(8003),
        idempotency_key: 'fixture-decoy-same-purchase',
      }),
      payoutRow(8004, { referee_id: OTHER_FRIEND }),
    ];

    step(
      'hook-01-mints-a-pending-bonus-and-its-payout-row',
      { input: purchase(9001), settings: SETTINGS },
      async () => {
        const result = await hook()(purchase(9001));
        expect(result).toMatchObject({ status: 'paid', fresh: true });
        return result;
      },
      () =>
        seed({
          users: [friend(), member(INVITER)],
          feerates: [FEE_RATE],
          referralpayouts: counted,
        }),
    );

    step(
      'hook-02-a-replay-of-the-same-purchase-is-not-fresh',
      {
        input: purchase(9001),
        settings: SETTINGS,
        before: 'the same purchase, once',
      },
      async () => {
        const result = await hook()(purchase(9001));
        expect(result).toMatchObject({ status: 'paid', fresh: false });
        return result;
      },
      async () => {
        await seed({
          users: [friend(), member(INVITER)],
          feerates: [FEE_RATE],
        });
        await hook()(purchase(9001));
      },
    );

    /** The fixture of hook-03, and of the BSON type pin that reruns it. */
    async function hook03Fixture() {
      jest.setSystemTime(BEFORE_CUT_OVER);
      process.env[DUAL_WRITE] = '1';
      await seed({
        users: [friend(), member(INVITER)],
        feerates: [FEE_RATE],
      });
    }

    step(
      'hook-03-before-the-cut-over-it-reads-the-live-percent-and-pays-at-once',
      {
        input: purchase(9003),
        settings: 'none: the live percent',
        clock: BEFORE_CUT_OVER,
        [DUAL_WRITE]: '1',
      },
      async () => {
        const result = await hook({ settings: null })(purchase(9003));
        expect(result).toMatchObject({ status: 'paid', fresh: true });
        return result;
      },
      hook03Fixture,
    );

    step(
      'hook-04-the-friend-limit-stops-the-bonus-before-any-write',
      { input: purchase(9004), settings: SETTINGS },
      async () => {
        const result = await hook()(purchase(9004));
        expect(result).toEqual({ status: 'friend_limit_reached' });
        return result;
      },
      () =>
        seed({
          users: [friend(), member(INVITER)],
          feerates: [FEE_RATE],
          referralpayouts: [payoutRow(8001), payoutRow(8002), payoutRow(8005)],
        }),
    );

    step(
      'hook-05-no-referrer-ineligible-and-awaiting-stamp-read-no-fee',
      {
        inputs: [LONE, BARRED, UNSTAMPED].map((id) =>
          purchase(9005, { refereeUserId: id.toHexString() }),
        ),
        settings: SETTINGS,
      },
      async () => {
        const answers = [];
        for (const id of [LONE, BARRED, UNSTAMPED]) {
          answers.push(
            await hook()(purchase(9005, { refereeUserId: id.toHexString() })),
          );
        }
        expect(answers).toEqual([
          { status: 'no_referrer' },
          { status: 'ineligible' },
          { status: 'awaiting_stamp' },
        ]);
        return answers;
      },
      () =>
        seed({
          users: [
            member(LONE),
            member(BARRED, {
              referred_by: INVITER.toHexString(),
              referral_bonus_eligible: false,
            }),
            member(UNSTAMPED, { referred_by: INVITER.toHexString() }),
          ],
          feerates: [FEE_RATE],
        }),
    );

    step(
      'hook-06-a-paused-programme-reads-nothing',
      {
        input: purchase(9006),
        settings: { ...SETTINGS, referral_bonus_paused: true },
      },
      async () => {
        const result = await hook({
          settings: { ...SETTINGS, referral_bonus_paused: true },
        })(purchase(9006));
        expect(result).toEqual({ status: 'disabled' });
        return result;
      },
      () => seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] }),
    );

    step(
      'hook-07-a-merged-inviter-and-friend-pay-the-kept-accounts',
      {
        input: purchase(9007, { refereeUserId: MERGED_FRIEND.toHexString() }),
        settings: SETTINGS,
      },
      async () => {
        const result = await hook()(
          purchase(9007, { refereeUserId: MERGED_FRIEND.toHexString() }),
        );
        expect(result).toMatchObject({
          status: 'paid',
          referrerId: INVITER.toHexString(),
        });
        return result;
      },
      () =>
        seed({
          users: [
            member(INVITER),
            member(OLD_INVITER, { merged_into_user_id: INVITER }),
            member(MERGED_FRIEND, {
              referred_by: OLD_INVITER.toHexString(),
              referral_bonus_eligible: true,
              merged_into_user_id: KEPT_FRIEND,
            }),
            member(KEPT_FRIEND),
          ],
          feerates: [FEE_RATE],
        }),
    );

    const capOff = { terms_fee_percent: 20, terms_max_cap: 0 };
    const capSet = { terms_fee_percent: 20, terms_max_cap: 50 };
    step(
      'hook-08-saved-terms-read-the-fee-only-when-their-cap-is-off',
      {
        inputs: [
          purchase(9008, { sourcePurchaseTerms: capOff }),
          purchase(9009, { sourcePurchaseTerms: capSet }),
        ],
        settings: SETTINGS,
      },
      async () => {
        const answers = [
          await hook()(purchase(9008, { sourcePurchaseTerms: capOff })),
          await hook()(purchase(9009, { sourcePurchaseTerms: capSet })),
        ];
        expect(answers).toMatchObject([{ status: 'paid' }, { status: 'paid' }]);
        return answers;
      },
      () => seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] }),
    );

    // ---- The settle step: pending bonuses follow their friend's order. ----

    step(
      'settle-01-apply-promotes-voids-holds-and-repairs-slots',
      { mode: 'apply', now: NOW, [DUAL_WRITE]: '1' },
      async () => {
        const report = await settle('apply');
        expect(report).toMatchObject({ promoted: 1, voided: 3, repaired: 1 });
        return report;
      },
      async () => {
        process.env[DUAL_WRITE] = '1';
        await seed({
          conversions: [
            paidOrder(9101),
            // Another network's order with the same number: read, never paired.
            friendOrder(9101, {
              _id: orderId(9151),
              provider_conversion_id: 'other-network-9101',
              legacy_point_payout_key: friendKey(9102),
            }),
            rejectedOrder(9102),
            rejectedOrder(9103),
            rejectedOrder(9104),
            reversedOrder(9105, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            friendOrder(9106),
            paidOrder(9107, {
              legacy_point_reconciliation_status: 'quarantined',
            }),
            // Two orders answer bonus 9: neither is chosen.
            paidOrder(9109),
            paidOrder(9109, {
              _id: orderId(9159),
              provider_conversion_id: 'twin-9109',
            }),
            bonus(1, 9101),
            // Void with its payout row, without one, and with it voided already.
            bonus(2, 9102),
            bonus(3, 9103),
            bonus(4, 9104),
            // Held: an open reversal, unpaid, quarantined.
            bonus(5, 9105),
            bonus(6, 9106),
            bonus(7, 9107),
            // Unmatched: no order, and two orders.
            bonus(8, 9108),
            bonus(9, 9109),
            // The repair: a void whose slot is still counted, one with no
            // payout row, and one already freed.
            bonus(10, 9110, {
              conversion_status: 'rejected',
              referral_bonus_void_reason: 'source_rejected',
              referral_bonus_slot_freed_at: null,
            }),
            bonus(11, 9111, {
              conversion_status: 'rejected',
              referral_bonus_void_reason: 'source_rejected',
              referral_bonus_slot_freed_at: null,
            }),
            bonus(12, 9112, {
              conversion_status: 'rejected',
              referral_bonus_void_reason: 'source_rejected',
              referral_bonus_slot_freed_at: NIGHT_BEFORE,
            }),
            // Not pending bonuses, one clause each: approved, another offer,
            // no payout key.
            paidBonus(13, 9101, {
              referral_bonus_payout_key: 'fixture-decoy-approved',
            }),
            bonus(14, 9101, {
              offer_name: 'Fixture shop',
              referral_bonus_payout_key: 'fixture-decoy-offer',
            }),
            bonus(15, 9101, { referral_bonus_payout_key: undefined }),
          ],
          referralpayouts: [
            payoutRow(9101),
            payoutRow(9102),
            payoutRow(9104, { voided_at: NIGHT_BEFORE }),
            payoutRow(9105),
            payoutRow(9110, { voided_at: null }),
          ],
        });
      },
    );

    step(
      'settle-02-pages-by-date-then-id',
      { mode: 'apply', now: NOW, batchSize: 2 },
      async () => {
        const report = await settle('apply', 2);
        expect(report).toMatchObject({ scanned: 5, waiting: 5 });
        return report;
      },
      () =>
        seed({
          conversions: [
            ...[9201, 9202, 9203, 9204, 9205].map((id) => friendOrder(id)),
            bonus(5, 9205, { datetime_conversion: LATER_MINTED }),
            bonus(1, 9201),
            // Two at the page's last date: the id breaks the tie.
            bonus(3, 9203),
            bonus(2, 9202),
            bonus(4, 9204, { datetime_conversion: LATER_MINTED }),
          ],
        }),
    );

    const settleFixture = (): Fixture => ({
      conversions: [
        paidOrder(9301),
        rejectedOrder(9302),
        friendOrder(9303),
        bonus(1, 9301),
        bonus(2, 9302),
        bonus(3, 9303),
        bonus(4, 9304, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: null,
        }),
      ],
      referralpayouts: [payoutRow(9301), payoutRow(9302), payoutRow(9304)],
    });

    step(
      'settle-03-dry-run-reports-and-writes-nothing',
      { mode: 'dry-run', now: NOW },
      async () => {
        const report = await settle('dry-run');
        expect(report).toMatchObject({
          wouldPromote: 1,
          wouldVoid: 1,
          waiting: 1,
        });
        return report;
      },
      () => seed(settleFixture()),
    );

    step(
      'settle-04-off-reads-nothing',
      { mode: 'off', now: NOW },
      async () => {
        const report = await settle('off');
        expect(report).toMatchObject({ scanned: 0 });
        return report;
      },
      () => seed(settleFixture()),
    );

    step(
      'settle-05-a-refused-promotion-is-counted-and-the-run-goes-on',
      { mode: 'apply', now: NOW, refused: 'the promotion of bonus 1' },
      async () => {
        const report = await settle('apply');
        expect(report).toMatchObject({ failed: 1, promoted: 1 });
        return report;
      },
      async () => {
        await seed({
          conversions: [
            paidOrder(9301),
            paidOrder(9305),
            bonus(1, 9301),
            bonus(5, 9305),
          ],
          referralpayouts: [payoutRow(9301), payoutRow(9305)],
        });
        await refuseWrites('conversions', {
          $or: [{ _id: { $ne: bonusId(1) } }, { conversion_status: 'pending' }],
        });
      },
    );

    step(
      'settle-06-a-second-run-changes-nothing',
      { mode: 'apply', now: NOW, before: 'one apply run' },
      async () => {
        const report = await settle('apply');
        expect(report).toMatchObject({ promoted: 0, voided: 0, repaired: 0 });
        return report;
      },
      async () => {
        await seed(settleFixture());
        await settle('apply');
      },
    );

    // ---- The clawback: a bonus follows its friend's order back. ----

    step(
      'clawback-01-apply-takes-back-final-and-open-reversals',
      { mode: 'apply', now: NOW },
      async () => {
        const report = await clawback('apply');
        expect(report).toMatchObject({ tookBack: 3, slotsFreed: 1 });
        return report;
      },
      () =>
        seed({
          conversions: [
            rejectedOrder(9401),
            reversedOrder(9402),
            friendOrder(9403),
            friendOrder(9404, { conversion_status: 'pending' }),
            // Two orders share the number; the bonus's own order is approved.
            friendOrder(9405),
            rejectedOrder(9405, {
              _id: orderId(9455),
              provider_conversion_id: 'other-network-9405',
              legacy_point_payout_key: 'fixture:purchase:other-network',
            }),
            rejectedOrder(9406),
            reversedOrder(9407),
            rejectedOrder(9408),
            rejectedOrder(9409),
            rejectedOrder(9410),
            // Final take-back with its slot; open reversal; approved (never read).
            paidBonus(1, 9401),
            paidBonus(2, 9402),
            paidBonus(3, 9403),
            // Waits: its order is pending; its own order is approved.
            paidBonus(4, 9404),
            paidBonus(5, 9405),
            // Skipped: a currency the wallet does not hold.
            paidBonus(6, 9406, { currency: 'EUR' }),
            // A second episode after a give-back.
            paidBonus(7, 9407, { referral_bonus_reversal_count: 1 }),
            // Not read: pending, and taken back for good already.
            bonus(8, 9408),
            paidBonus(9, 9409, {
              referral_bonus_reversal_open_at: NIGHT_BEFORE,
              referral_bonus_reversal_final_at: NIGHT_BEFORE,
              referral_bonus_reversal_count: 1,
            }),
            // Skipped: no member to take it from.
            paidBonus(10, 9410, {
              user_id: undefined,
              aff_sub1: 'user_id:unknown',
            }),
          ],
          referralpayouts: [payoutRow(9401), payoutRow(9402)],
        }),
    );

    step(
      'clawback-02-the-give-back-pass',
      { mode: 'apply', now: NOW },
      async () => {
        const report = await clawback('apply');
        expect(report).toMatchObject({
          restored: 2,
          slotsFreed: 1,
          skipped: 2,
        });
        return report;
      },
      () =>
        seed({
          conversions: [
            friendOrder(9501),
            rejectedOrder(9502),
            rejectedOrder(9503),
            friendOrder(9504),
            reversedOrder(9505),
            friendOrder(9506),
            friendOrder(9507),
            // Given back: approved again, its take-back line on the wallet.
            takenBack(1, 9501),
            // Rejected after all: its slot is freed and the marker made final.
            takenBack(2, 9502),
            // Its slot was freed already: only the marker is made final.
            takenBack(3, 9503),
            // A crash after the give-back line: only the marker closes.
            takenBack(4, 9504),
            // Still reversed: waits.
            takenBack(5, 9505),
            // Skipped: no take-back line, and a marker with no count.
            takenBack(6, 9506),
            takenBack(7, 9507, { referral_bonus_reversal_count: undefined }),
          ],
          referralpayouts: [
            payoutRow(9502),
            payoutRow(9503, { voided_at: NIGHT_BEFORE }),
          ],
          walletadjustments: [
            line(1, takeBackKey(1), 'take_back'),
            line(4, takeBackKey(4), 'take_back'),
            line(14, restoreKey(4), 'restore'),
          ],
        }),
    );

    step(
      'clawback-03-finishes-a-take-back-a-crash-left-unmarked',
      { mode: 'apply', now: NOW },
      async () => {
        const report = await clawback('apply');
        expect(report).toMatchObject({ tookBack: 1, slotsFreed: 1 });
        return report;
      },
      () =>
        seed({
          conversions: [
            rejectedOrder(9601),
            friendOrder(9602),
            friendOrder(9603),
            paidBonus(1, 9601),
            // Its line names episode 2, but it has none before it.
            paidBonus(2, 9602),
            // Its line is a give-back, not a take-back.
            paidBonus(3, 9603),
            // Not paid: the line's bonus is not a take-back candidate.
            bonus(4, 9604),
          ],
          referralpayouts: [payoutRow(9601)],
          walletadjustments: [
            line(1, takeBackKey(1), 'take_back', {
              partner_reversal: {
                kind: 'take_back',
                subject: 'referral_bonus',
                bonus_conversion_object_id: bonusId(1),
                conversion_id: '9601',
                episode: 1,
                final: true,
              },
            }),
            line(2, takeBackKey(2, 2), 'take_back', {
              partner_reversal: {
                kind: 'take_back',
                subject: 'referral_bonus',
                bonus_conversion_object_id: bonusId(2),
                conversion_id: '9602',
                episode: 2,
                final: false,
              },
            }),
            line(3, restoreKey(3), 'restore', {
              partner_reversal: {
                kind: 'restore',
                subject: 'referral_bonus',
                bonus_conversion_object_id: bonusId(3),
                conversion_id: '9603',
                episode: 1,
              },
            }),
            line(4, takeBackKey(4), 'take_back', {
              partner_reversal: {
                kind: 'take_back',
                subject: 'referral_bonus',
                bonus_conversion_object_id: bonusId(4),
                conversion_id: '9604',
                episode: 1,
                final: false,
              },
            }),
          ],
        }),
    );

    /** A give-back, an unfinished take-back and a new take-back. */
    const clawbackFixture = (): Fixture => ({
      conversions: [
        friendOrder(9701),
        rejectedOrder(9702),
        rejectedOrder(9703),
        takenBack(1, 9701),
        paidBonus(2, 9702),
        paidBonus(3, 9703),
      ],
      referralpayouts: [payoutRow(9702), payoutRow(9703)],
      walletadjustments: [
        line(1, takeBackKey(1), 'take_back'),
        line(2, takeBackKey(2), 'take_back', {
          partner_reversal: {
            kind: 'take_back',
            subject: 'referral_bonus',
            bonus_conversion_object_id: bonusId(2),
            conversion_id: '9702',
            episode: 1,
            final: true,
          },
        }),
      ],
    });

    step(
      'clawback-04-dry-run-reports-and-writes-nothing',
      { mode: 'dry-run', now: NOW },
      async () => {
        const report = await clawback('dry-run');
        expect(report).toMatchObject({ wouldRestore: 1, wouldTakeBack: 2 });
        return report;
      },
      () => seed(clawbackFixture()),
    );

    step(
      'clawback-05-restores-only-gives-back-and-finishes-but-starts-no-take-back',
      { mode: 'restores-only', now: NOW },
      async () => {
        const report = await clawback('restores-only');
        expect(report).toMatchObject({ restored: 1, tookBack: 1 });
        return report;
      },
      () => seed(clawbackFixture()),
    );

    step(
      'clawback-06-off-reads-nothing',
      { mode: 'off', now: NOW },
      async () => {
        const report = await clawback('off');
        expect(report).toMatchObject({ scanned: 0 });
        return report;
      },
      () => seed(clawbackFixture()),
    );

    step(
      'clawback-07-pages-every-pass',
      { mode: 'apply', now: NOW, batchSize: 2 },
      async () => {
        const report = await clawback('apply', { batchSize: 2 });
        expect(report).toMatchObject({ tookBack: 3, waiting: 6 });
        return report;
      },
      () =>
        seed({
          conversions: [
            // Give-back pass: three still reversed, so each waits.
            ...[1, 2, 3].map((n) => reversedOrder(9800 + n)),
            ...[1, 2, 3].map((n) => takenBack(n, 9800 + n)),
            // Unfinished lines: three take-backs with no marker.
            ...[4, 5, 6].map((n) => rejectedOrder(9800 + n)),
            ...[4, 5, 6].map((n) => paidBonus(n, 9800 + n)),
            // Take-back pass: three pending orders, so each waits.
            ...[7, 8, 9].map((n) =>
              friendOrder(9800 + n, { conversion_status: 'pending' }),
            ),
            ...[7, 8, 9].map((n) => paidBonus(n, 9800 + n)),
          ],
          walletadjustments: [4, 5, 6].map((n) =>
            line(n, takeBackKey(n), 'take_back', {
              partner_reversal: {
                kind: 'take_back',
                subject: 'referral_bonus',
                bonus_conversion_object_id: bonusId(n),
                conversion_id: String(9800 + n),
                episode: 1,
                final: false,
              },
            }),
          ),
        }),
    );

    step(
      'clawback-08-a-rival-line-between-the-read-and-the-write-is-read-back',
      {
        mode: 'apply',
        now: NOW,
        rival: 'writes bonus 1 take-back line, final',
      },
      async () => {
        let raced = false;
        const lines = {
          find: walletAdjustmentModel.find.bind(walletAdjustmentModel),
          aggregate: walletAdjustmentModel.aggregate.bind(
            walletAdjustmentModel,
          ),
          create: walletAdjustmentModel.create.bind(walletAdjustmentModel),
          findOne: (...args: unknown[]) => {
            const query = (
              walletAdjustmentModel.findOne as (...a: unknown[]) => {
                lean: () => Promise<unknown>;
              }
            )(...args);
            if (raced) return query;
            raced = true;
            return {
              lean: async () => {
                const found = await query.lean();
                await rival.db!.collection('walletadjustments').insertOne(
                  line(21, takeBackKey(1), 'take_back', {
                    partner_reversal: {
                      kind: 'take_back',
                      subject: 'referral_bonus',
                      bonus_conversion_object_id: bonusId(1),
                      conversion_id: '9902',
                      episode: 1,
                      final: true,
                    },
                  }),
                );
                return found;
              },
            };
          },
        };
        const report = await clawback('apply', { lines });
        expect(report).toMatchObject({ tookBack: 1, slotsFreed: 1 });
        return report;
      },
      () =>
        seed({
          conversions: [reversedOrder(9902), paidBonus(1, 9902)],
          referralpayouts: [payoutRow(9902)],
        }),
    );

    step(
      'clawback-09-a-refused-line-is-counted-and-the-run-goes-on',
      { mode: 'apply', now: NOW, refused: 'the take-back line of bonus 1' },
      async () => {
        const report = await clawback('apply');
        expect(report).toMatchObject({ failed: 1, tookBack: 1 });
        return report;
      },
      async () => {
        await seed({
          conversions: [
            rejectedOrder(9901),
            rejectedOrder(9903),
            paidBonus(1, 9901),
            paidBonus(3, 9903),
          ],
          referralpayouts: [payoutRow(9901), payoutRow(9903)],
        });
        await refuseWrites('walletadjustments', {
          idempotency_key: { $ne: takeBackKey(1) },
        });
      },
    );

    // ---- The programme settings: reads, saves and start lines. ----

    const storedProgramme = (extra: Row = {}): Row => ({
      _id: PROGRAMME_ID,
      singleton_key: 'referral-programme',
      cash_tag_en: 'Invite friends',
      cash_tag_th: 'ชวนเพื่อน',
      inviter_reward_percent: 18,
      inviter_max_cap: 40,
      inviter_max_conversions: 5,
      friend_purchase_window_days: 60,
      referral_bonus_enabled: true,
      referral_bonus_paused: false,
      inviter_bonus_started_at: new Date('2026-10-01T00:00:00.000Z'),
      bonus_period_starts_at: new Date('2026-11-20T17:00:00.000Z'),
      bonus_period_ends_at: new Date('2026-11-30T16:59:59.999Z'),
      bonus_period_max_conversions: 8,
      bonus_period_max_cap: 60,
      createdAt: STALE_VERSION,
      updatedAt: PROGRAMME_VERSION,
      ...extra,
    });

    const reads = async () => ({
      app: await log.concurrently(() => programme.getForApp()),
      admin: await log.concurrently(() => programme.getForAdmin(), {
        groups: [1, 3],
      }),
      reward: await log.concurrently(() => programme.rewardSettings()),
    });

    step(
      'programme-01-an-empty-store-reads-the-defaults',
      { calls: ['getForApp', 'getForAdmin', 'rewardSettings'] },
      reads,
    );

    step(
      'programme-02-a-stored-record-and-the-fee-rate',
      { calls: ['getForApp', 'getForAdmin', 'rewardSettings'] },
      reads,
      () =>
        seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
    );

    const version = PROGRAMME_VERSION.toISOString();
    const rulesSave = {
      inviter_reward_percent: 25,
      inviter_max_cap: 100,
      cash_tag_en: 'Invite more friends',
      cash_tag_th: 'ชวนเพื่อนอีก',
      cash_lead_en: '',
      cash_lead_th: '',
      expected_updated_at: version,
    };

    step(
      'programme-03-a-rules-save-commits-with-its-activity-row',
      { input: rulesSave, actor: ACTOR },
      () =>
        log.concurrently(() => programme.save(rulesSave, ACTOR), {
          groups: [1, 1, 1, 1, 1, 1, 2, 1, 3],
        }),
      () =>
        seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
    );

    step(
      'programme-04-a-stale-save-is-refused-and-writes-nothing',
      {
        input: {
          ...rulesSave,
          expected_updated_at: STALE_VERSION.toISOString(),
        },
        actor: ACTOR,
      },
      () =>
        refusal(() =>
          log.concurrently(
            () =>
              programme.save(
                {
                  ...rulesSave,
                  expected_updated_at: STALE_VERSION.toISOString(),
                },
                ACTOR,
              ),
            { groups: [1, 1, 1, 1, 1] },
          ),
        ),
      () =>
        seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
    );

    const pause = {
      referral_bonus_paused: true,
      hold_reason: 'Fixture fraud check',
      expected_updated_at: version,
    };

    step(
      'programme-05-a-pause-with-its-reason',
      { input: pause, actor: ACTOR },
      () =>
        log.concurrently(() => programme.save(pause, ACTOR), {
          groups: [1, 1, 1, 1, 1, 1, 2, 1, 3],
        }),
      () => seed({ referralprogrammes: [storedProgramme()] }),
    );

    step(
      'programme-06-a-stale-pause-is-refused-and-rolled-back',
      {
        input: { ...pause, expected_updated_at: STALE_VERSION.toISOString() },
        actor: ACTOR,
      },
      () =>
        refusal(() =>
          log.concurrently(
            () =>
              programme.save(
                { ...pause, expected_updated_at: STALE_VERSION.toISOString() },
                ACTOR,
              ),
            { groups: [1, 1, 1, 1, 1] },
          ),
        ),
      () => seed({ referralprogrammes: [storedProgramme()] }),
    );

    const turnOn = {
      referral_bonus_enabled: true,
      expected_updated_at: version,
    };

    step(
      'programme-07-turning-the-bonus-on-draws-the-start-line',
      { input: turnOn, actor: ACTOR },
      () =>
        log.concurrently(() => programme.save(turnOn, ACTOR), {
          groups: [1, 1, 1, 1, 1, 1, 2, 1, 1, 2, 1, 3],
        }),
      () =>
        seed({
          referralprogrammes: [
            storedProgramme({
              referral_bonus_enabled: false,
              inviter_bonus_started_at: null,
            }),
          ],
          feerates: [FEE_RATE],
        }),
    );

    step(
      'programme-08-a-drawn-line-is-left-and-the-v2-line-is-drawn',
      {
        calls: ['ensureStartLine', 'ensureReferralV2StartLine'],
        REFERRAL_V2_ENABLED: 'true',
      },
      async () => ({
        startLine: await log.concurrently(() => programme.ensureStartLine(NOW)),
        v2Line: await programme.ensureReferralV2StartLine(NOW),
      }),
      async () => {
        process.env.REFERRAL_V2_ENABLED = 'true';
        await seed({
          referralprogrammes: [storedProgramme({ singleton_key: undefined })],
        });
      },
    );

    step(
      'programme-09-without-the-activity-service-a-plain-write',
      {
        inputs: [rulesSave, { ...rulesSave, expected_updated_at: version }],
        actor: ACTOR,
        adminActivity: 'none',
      },
      async () => {
        const plain = new ReferralProgrammeService(
          new MongoReferralProgrammeAdapter(feeRateModel, programmeModel),
        );
        const saved = await log.concurrently(
          () => plain.save(rulesSave, ACTOR),
          {
            groups: [1, 1, 1, 1, 2, 1, 3],
          },
        );
        const stale = await refusal(() =>
          log.concurrently(() => plain.save(rulesSave, ACTOR), {
            groups: [1, 1, 1, 1],
          }),
        );
        return { saved, stale };
      },
      () =>
        seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
    );

    step(
      'programme-10-a-lost-activity-row-rolls-the-setting-back',
      { input: rulesSave, actor: ACTOR, refused: 'every activity row' },
      () =>
        refusal(() =>
          log.concurrently(() => programme.save(rulesSave, ACTOR), {
            groups: [1, 1, 1, 1, 1, 1],
          }),
        ),
      async () => {
        await seed({
          referralprogrammes: [storedProgramme()],
          feerates: [FEE_RATE],
        });
        await refuseWrites('admin_activity_events', {
          action: 'fixture-never',
        });
      },
    );

    const refused: Array<[unknown, unknown]> = [
      [{ cash_tag_en: 'Hi' }, { id: 'nobody', label: ' ' }],
      [{ cash_tag_en: 'Hi', expected_updated_at: 'yesterday' }, ACTOR],
      [{ referral_bonus_paused: true, cash_tag_en: 'Hi' }, ACTOR],
      [{ hold_reason: 'Fixture reason' }, ACTOR],
      [{ inviter_reward_percent: 0 }, ACTOR],
    ];

    step(
      'programme-11-refused-saves',
      { inputs: refused },
      async () => {
        const answers = [];
        for (const [input, actor] of refused) {
          answers.push(
            await refusal(() =>
              log.concurrently(
                () => programme.save(input as never, actor as never),
                { groups: answers.length === 4 ? [1, 1] : [] },
              ),
            ),
          );
        }
        return answers;
      },
      () => seed({ referralprogrammes: [storedProgramme()] }),
    );

    // ---- Concurrency and idempotency on the real store. ----

    it('two hooks for the same purchase at once write one bonus and one payout row', async () => {
      calls.begin();
      await seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] });
      const results = await Promise.allSettled([
        hook()(purchase(9011)),
        hook()(purchase(9011)),
      ]);
      const paid = results.filter(
        (result) =>
          result.status === 'fulfilled' && result.value.status === 'paid',
      ) as Array<PromiseFulfilledResult<{ fresh?: boolean }>>;
      expect(paid.filter((result) => result.value.fresh)).toHaveLength(1);
      expect(
        await conversionModel.countDocuments({
          referral_bonus_payout_key: bonusKey(9011),
        }),
      ).toBe(1);
      expect(
        await referralPayoutModel.countDocuments({
          idempotency_key: bonusKey(9011),
        }),
      ).toBe(1);
    });

    it('two settle runs at once promote each bonus once', async () => {
      calls.begin();
      await seed({
        conversions: [1, 2, 3].flatMap((n) => [
          paidOrder(9020 + n),
          bonus(n, 9020 + n),
        ]),
        referralpayouts: [1, 2, 3].map((n) => payoutRow(9020 + n)),
      });
      // Each run's first write waits until the other run has reached its own,
      // so both have read the same three pending bonuses before either writes.
      // The runs settle at different times: a write that is not refused by the
      // pending guard would change the stamp and count as a second promotion.
      const write = conversionModel.updateOne.bind(conversionModel);
      let held = 0;
      let release: () => void = () => {};
      const bothHaveRead = new Promise<void>((resolve, reject) => {
        const giveUp = setTimeout(
          () => reject(new Error('The second run never reached its write.')),
          10_000,
        );
        release = () => {
          clearTimeout(giveUp);
          resolve();
        };
      });
      bothHaveRead.catch(() => undefined);
      jest.spyOn(conversionModel, 'updateOne').mockImplementation(((
        ...args: Parameters<typeof write>
      ) => {
        if (held >= 2) return write(...args);
        held += 1;
        if (held === 2) release();
        return bothHaveRead.then(() => write(...args));
      }) as never);
      const reports = await Promise.all([
        settle('apply'),
        settle('apply', undefined, SECOND_RUN_NOW),
      ]);
      expect(held).toBe(2);
      expect(reports[0].promoted + reports[1].promoted).toBe(3);
      expect(reports[0].lost + reports[1].lost).toBe(3);
      expect(
        calls.end().filter((call) => (call as unknown[])[0] === 'notify'),
      ).toHaveLength(3);
      expect(
        await conversionModel.countDocuments({
          offer_name: 'referral_bonus_conversion',
          conversion_status: 'approved',
        }),
      ).toBe(3);
      const stamps = await conversionModel
        .find({ offer_name: 'referral_bonus_conversion' })
        .lean();
      expect(stamps).toHaveLength(3);
      expect(
        stamps.every((row) =>
          [NOW.getTime(), SECOND_RUN_NOW.getTime()].includes(
            new Date(row.referral_bonus_settled_at as Date).getTime(),
          ),
        ),
      ).toBe(true);
    });

    it('two clawback runs at once write one take-back line per bonus', async () => {
      await seed({
        conversions: [1, 2, 3].flatMap((n) => [
          rejectedOrder(9030 + n),
          paidBonus(n, 9030 + n),
        ]),
        referralpayouts: [1, 2, 3].map((n) => payoutRow(9030 + n)),
      });
      const reports = await Promise.all([clawback('apply'), clawback('apply')]);
      expect(reports[0].failed + reports[1].failed).toBe(0);
      expect(reports[0].tookBack + reports[1].tookBack).toBe(3);
      expect(await walletAdjustmentModel.countDocuments({})).toBe(3);
      expect(
        await conversionModel.countDocuments({
          referral_bonus_reversal_count: 1,
        }),
      ).toBe(3);
    });

    it('two saves of the same version at once: one is saved, one is refused', async () => {
      await seed({
        referralprogrammes: [storedProgramme()],
        feerates: [FEE_RATE],
      });
      const results = await Promise.allSettled([
        programme.save({ ...rulesSave, inviter_max_cap: 70 }, ACTOR),
        programme.save({ ...rulesSave, inviter_max_cap: 80 }, ACTOR),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const refusedSave = results.find(
        (result) => result.status === 'rejected',
      ) as PromiseRejectedResult | undefined;
      expect(thrown(refusedSave?.reason)).toMatchObject({ status: 409 });
      expect(await activityModel.countDocuments({})).toBe(1);
    });

    // ---- Teardown and BSON types. ----

    describe('the teardown', () => {
      const refusal = new Error('refused');
      const open = () => ({
        rival: { close: jest.fn(async () => undefined) },
        connection: {
          dropDatabase: jest.fn(async () => true),
          close: jest.fn(async () => undefined),
        },
      });

      it('closes the primary connection when dropping the database is refused', async () => {
        const parts = open();
        parts.connection.dropDatabase.mockRejectedValue(refusal);
        await expect(
          tearDown({ check: () => {}, ...parts } as never),
        ).rejects.toBe(refusal);
        expect(parts.rival.close).toHaveBeenCalledTimes(1);
        expect(parts.connection.close).toHaveBeenCalledTimes(1);
      });

      it('drops the database and closes the primary when the rival will not close', async () => {
        const parts = open();
        parts.rival.close.mockRejectedValue(refusal);
        await expect(
          tearDown({ check: () => {}, ...parts } as never),
        ).rejects.toBe(refusal);
        expect(parts.connection.dropDatabase).toHaveBeenCalledTimes(1);
        expect(parts.connection.close).toHaveBeenCalledTimes(1);
      });

      it('closes both connections when a step was never replayed, and still fails', async () => {
        const parts = open();
        const unreplayed = new Error('unreplayed');
        await expect(
          tearDown({
            check: () => {
              throw unreplayed;
            },
            ...parts,
          } as never),
        ).rejects.toBe(unreplayed);
        expect(parts.rival.close).toHaveBeenCalledTimes(1);
        expect(parts.connection.close).toHaveBeenCalledTimes(1);
      });

      it('reports every failure when several parts fail', async () => {
        const parts = open();
        parts.rival.close.mockRejectedValue(refusal);
        parts.connection.close.mockRejectedValue(refusal);
        await expect(
          tearDown({ check: () => {}, ...parts } as never),
        ).rejects.toMatchObject({ errors: [refusal, refusal] });
      });
    });

    it('hook-03 sends and stores its conversion id as a BSON Double', async () => {
      // The recordings are relaxed JSON, where a Double, an Int32 and an
      // Int64 of one value read the same. This case reads the bytes without
      // promoting them, so a writer that changes the type fails here.
      const { BSON } = mongoose.mongo;
      const sent: Array<Record<string, unknown>> = [];
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (
          event.commandName === 'update' &&
          event.command.update === 'conversions'
        ) {
          sent.push(event.command);
        }
      };
      await hook03Fixture();
      connection.getClient().on('commandStarted', listener);
      try {
        await hook({ settings: null })(purchase(9003));
      } finally {
        connection.getClient().off('commandStarted', listener);
      }
      expect(sent).toHaveLength(1);
      const wire = BSON.deserialize(
        BSON.serialize(sent[0], { ignoreUndefined: false }),
        { promoteValues: false },
      ) as {
        updates: Array<{ u: { $setOnInsert: { conversion_id: unknown } } }>;
      };
      const typeOf = (value: unknown) =>
        (value as { _bsontype?: string })._bsontype;
      expect(typeOf(wire.updates[0].u.$setOnInsert.conversion_id)).toBe(
        'Double',
      );
      const stored = await store()
        .collection('conversions')
        .findOne(
          { referral_bonus_payout_key: bonusKey(9003) },
          { promoteValues: false },
        );
      expect(typeOf(stored?.conversion_id)).toBe('Double');
    });
  },
);
