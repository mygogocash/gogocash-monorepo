import path from 'node:path';
import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';
import { MongoReferralDigestsAdapter } from './referral-digests.mongo.adapter';
import { ReferralDebtReportService } from './referral-debt-report.service';

/**
 * #6401 Part 11: what the referral bonus pending digest and the referral debt
 * report answer, recorded on the code before their reads moved behind the
 * data-access layer. The same steps replay on the moved code and must match
 * the files under `src/test-support/recorded/ops-alert/referral-digests/`
 * unchanged. The files sit in a folder of their own, so the ops-alert
 * recorded spec, which fails on any file of its own folder it did not
 * replay, never sees them. They continue that spec's numbering from 48.
 *
 * Each step records the call, what it returned, and three effects:
 * - `dispatches`: every input the digest handed the ops alert ledger. The
 *   ledger stand-in answers `sent` for the first claim of an occurrence and
 *   `skipped_duplicate` after that, as the delivery ledger's unique key does,
 *   unless the step queued another answer.
 * - `logs`: every Nest level on a logger instance (with its context) and on
 *   the static `Logger`, and every `console` method, in call order. A stack's
 *   frames carry this checkout's paths and the line numbers of the files the
 *   move edits, so a stack keeps its first line and a `<frames>` marker.
 * - `commands`: every read or write the driver sent to `conversions`,
 *   `feerates` or `offers`, as the JSON text of the whole command in the key
 *   order the driver sent it, without `$db`, `lsid`, `$clusterTime` and
 *   `txnNumber`. A `getMore` names its collection only through a cursor id,
 *   which changes on every run, so it is not kept; its `find` is.
 *
 * Every step passes its own `now`, except the two that call without one, which
 * freeze the clock. Nothing here reads the time zone of the run: replay it in
 * `TZ=Asia/Bangkok`, `TZ=UTC` and `TZ=America/Los_Angeles`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/ops-alert/referral-digests',
);

type Row = Record<string, unknown>;

const TOUCHED = new Set(['conversions', 'feerates', 'offers']);
const READ_COMMANDS = new Set(['find', 'aggregate', 'count', 'distinct']);
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'createIndexes',
  'create',
  'drop',
]);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 08:00 on Wednesday 18 Nov 2026 in Bangkok, when the digest's cron runs. */
const NOW = new Date('2026-11-18T01:00:00.000Z');
/** The digest's cutoff at `NOW`: 45 days earlier. */
const CUTOFF = new Date(NOW.getTime() - 45 * DAY_MS);
/** The report's window at `NOW`: the 24 hours before it. */
const SINCE = new Date(NOW.getTime() - DAY_MS);
/** 03:00 on 18 Nov in Bangkok, inside the report's window. */
const LAST_NIGHT = new Date('2026-11-17T20:00:00.000Z');
const LONG_AGO = new Date('2026-10-01T05:00:00.000Z');

/** What the report's valuation reads from the environment. */
const VALUATION_ENV = [
  'MAX_CAP_ENFORCE_FROM',
  'CASHBACK_LOCK_ENABLED',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

/** Only Date is faked, as the recorded app harness fakes it. */
const FAKE_ONLY_DATE = [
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
] as const;

const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(`6552a${String(n).padStart(19, '0')}`);

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

// ---- the stored rows ------------------------------------------------------------

/** The legacy payout key of a friend's purchase, and the bonus key minted from it. */
const friendKey = (conversionId: number, network = 'involve'): string =>
  `legacy:purchase:conversion:${network}:default:${conversionId}`;
const bonusKey = (conversionId: number, network = 'involve'): string =>
  `referral:bonus:v1:source:${friendKey(conversionId, network)}`;

/** A pending referral bonus minted at `mintedAt` for friend purchase `9000 + n`. */
const bonus = (
  n: number,
  mintedAt: Date,
  over: Row = {},
  omit: string[] = [],
): Row =>
  row(
    {
      _id: oid(1000 + n),
      conversion_id: -(4_200_000 + n),
      offer_name: REFERRAL_BONUS_OFFER_NAME,
      source: 'involve',
      user_id: oid(5000 + n),
      payout: 30,
      conversion_status: 'pending',
      referral_bonus_payout_key: bonusKey(9000 + n),
      referral_bonus_source_conversion_id: 9000 + n,
      datetime_conversion: mintedAt,
      createdAt: mintedAt,
      updatedAt: mintedAt,
    },
    over,
    omit,
  );

/** The friend's purchase `9000 + n` that bonus `n` names, approved on Involve. */
const friendOrder = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: oid(2000 + n),
      conversion_id: 9000 + n,
      offer_id: 5001,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: oid(6000 + n),
      payout: 200,
      conversion_status: 'approved',
      partner_status: 'approved',
      legacy_point_payout_key: friendKey(9000 + n),
      legacy_point_reconciliation_status: 'completed',
      datetime_conversion: new Date('2026-09-01T05:00:00.000Z'),
    },
    over,
    omit,
  );

/** A bonus and its friend's purchase on another network, both keyed to it. */
const onNetwork = (
  n: number,
  mintedAt: Date,
  network: string,
  source: unknown,
): Row[] => [
  bonus(n, mintedAt, {
    referral_bonus_payout_key: bonusKey(9000 + n, network),
  }),
  friendOrder(n, {
    source,
    legacy_point_payout_key: friendKey(9000 + n, network),
  }),
];

/** Minted `days` days before the cutoff at `NOW`, so it waits in the digest. */
const minted = (days: number): Date =>
  new Date(CUTOFF.getTime() - days * DAY_MS);

/** Rows that each meet every condition of the stale read but one. */
const STALE_DECOYS: Row[] = [
  bonus(81, minted(10), { offer_name: 'Shopee TH - CPS' }),
  bonus(82, minted(10), { conversion_status: 'approved' }),
  bonus(83, minted(10), {}, ['referral_bonus_payout_key']),
  bonus(84, minted(10), { referral_bonus_payout_key: 9084 }),
  bonus(85, CUTOFF),
  bonus(86, new Date(NOW.getTime() - DAY_MS)),
  ...[81, 82, 83, 84, 85, 86].map((n) => friendOrder(n)),
];

/** The fee singleton: a 30% fee, a THB 1,000 global Max cap and a 20% inviter share. */
const feeSingleton = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: oid(7001),
      system: 30,
      store: 0,
      minimum_withdraw: 100,
      max_cap: 1000,
      global_max_cap_mode: 'percent',
      referral_bonus_percent: 20,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
    },
    over,
    omit,
  );

/**
 * Partner shops: Shopee on Involve with a THB 50 Max cap, Lazada with none, and a
 * second offer 5001 on AccessTrade with a THB 5 cap, which only an AccessTrade
 * purchase joins.
 */
const OFFERS: Row[] = [
  {
    _id: oid(4001),
    offer_id: 5001,
    source: 'involve',
    offer_name: 'Shopee TH - CPS',
    max_cap: 50,
  },
  {
    _id: oid(4002),
    offer_id: 5002,
    source: 'involve',
    offer_name: 'Lazada TH - CPS',
  },
  {
    _id: oid(4003),
    offer_id: 5001,
    source: 'accesstrade',
    offer_name: 'Shopee TH via AccessTrade',
    max_cap: 5,
  },
];

/** A friend's purchase the payout writer marked as settled and paid last night. */
const marked = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: oid(3000 + n),
      conversion_id: 7700 + n,
      offer_id: 5001,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: oid(6100 + n),
      conversion_status: 'approved',
      payout: 2000,
      datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
      createdAt: new Date('2026-11-10T06:00:00.000Z'),
      updatedAt: LAST_NIGHT,
      legacy_point_reconciliation_status: 'completed',
      legacy_point_payout_key: friendKey(7700 + n),
      referral_bonus_dispatch_status: 'settled',
      referral_bonus_dispatch_outcome: 'paid',
      referral_bonus_dispatch_attempts: 1,
    },
    over,
    omit,
  );

/** A friend's purchase with no referral mark. The report only counts it. */
const unmarked = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: oid(3500 + n),
      conversion_id: 7800 + n,
      offer_id: 5001,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: oid(6200 + n),
      conversion_status: 'approved',
      payout: 2000,
      datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
      createdAt: new Date('2026-11-10T06:00:00.000Z'),
      updatedAt: LAST_NIGHT,
      legacy_point_reconciliation_status: 'completed',
      legacy_point_payout_key: friendKey(7800 + n),
    },
    over,
    omit,
  );

/** Saved brand terms (#3106): paid on a 10% fee and a THB 900 cap of its own. */
const ON_SAVED_TERMS = marked(
  10,
  {
    offer_id: 5002,
    offer_name: 'Lazada TH - CPS',
    terms_fee_percent: 10,
    terms_max_cap: 900,
    referral_bonus_dispatch_status: 'exhausted',
  },
  ['referral_bonus_dispatch_outcome'],
);

/**
 * Locked at Confirmed (#3106): the locked cashback travels with the saved
 * terms, and is what it is paid on while the cashback lock is on.
 */
const LOCKED_AT_CONFIRMED = marked(
  11,
  {
    offer_id: 5002,
    offer_name: 'Lazada TH - CPS',
    terms_fee_percent: 10,
    terms_max_cap: 900,
    locked_cashback: 123.45,
    referral_bonus_dispatch_status: 'exhausted',
  },
  ['referral_bonus_dispatch_outcome'],
);

/** One night of marks: every verdict the report knows, on each kind of shop. */
const NIGHT_OF_MARKS: Row[] = [
  // Paid: not owed.
  marked(1),
  // Gave up at the THB 50-cap shop: owed on the capped cashback.
  marked(2, { referral_bonus_dispatch_status: 'exhausted' }, [
    'referral_bonus_dispatch_outcome',
  ]),
  // Gave up at the shop with no cap, valued at the 10% pinned on the night.
  marked(
    3,
    {
      offer_id: 5002,
      offer_name: 'Lazada TH - CPS',
      referral_bonus_dispatch_status: 'exhausted',
      referral_bonus_dispatch_percent: 10,
    },
    ['referral_bonus_dispatch_outcome'],
  ),
  // A zero written while bonuses were floored: the friend kept cashback.
  marked(4, { referral_bonus_dispatch_outcome: 'zero_bonus', payout: 4 }),
  // A true zero: the friend kept nothing.
  marked(5, { referral_bonus_dispatch_outcome: 'zero_bonus', payout: 0 }),
  // Due five days ago and never touched again: stuck.
  marked(
    6,
    {
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_next_attempt_at: new Date(
        NOW.getTime() - 5 * DAY_MS,
      ),
    },
    ['referral_bonus_dispatch_outcome'],
  ),
  // Failed an hour ago and due again soon: waiting.
  marked(
    7,
    {
      referral_bonus_dispatch_status: 'failed',
      referral_bonus_dispatch_next_attempt_at: new Date(
        NOW.getTime() + HOUR_MS,
      ),
    },
    ['referral_bonus_dispatch_outcome'],
  ),
  // A manual click: valued on its own snapshot cap, so no offer is read for it.
  marked(
    8,
    {
      offer_id: 5009,
      offer_name: 'Manual shop',
      catalog_offer_id: 5009,
      catalog_offer_source: 'manual',
      catalog_max_cap: 20,
      referral_bonus_dispatch_status: 'exhausted',
    },
    ['referral_bonus_dispatch_outcome'],
  ),
  // An AccessTrade purchase of offer 5001: it joins the THB 5 AccessTrade offer.
  marked(
    9,
    {
      source: 'accesstrade',
      legacy_point_payout_key: friendKey(7709, 'accesstrade'),
      referral_bonus_dispatch_status: 'exhausted',
    },
    ['referral_bonus_dispatch_outcome'],
  ),
  ON_SAVED_TERMS,
  LOCKED_AT_CONFIRMED,
  // Purchases with no mark: counted when they finished, never valued.
  unmarked(1),
  unmarked(2, { updatedAt: LONG_AGO }),
];

// ---- the effects ----------------------------------------------------------------

/** The command as the driver sent it, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
  }
  return JSON.stringify(kept, function (this: unknown, key, value: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    // A pattern is `{}` in JSON, so a changed pattern would go unseen.
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    return value;
  });
}

type CommandEvent = { commandName: string; command: Record<string, unknown> };

/** Every read or write the driver sent to the three collections during a step. */
function commandLog(connection: () => Connection): EffectSource {
  const seen: string[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const collection = event.command[event.commandName];
        if (
          (READ_COMMANDS.has(event.commandName) ||
            WRITE_COMMANDS.has(event.commandName)) &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push(commandText(event.command));
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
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

/** A stack's first line, then a marker where its frames were. */
function withoutFrames(text: string): string {
  const at = text.indexOf('\n    at ');
  return at === -1 ? text : `${text.slice(0, at)}\n    at <frames>`;
}

function logPart(part: unknown): string {
  return withoutFrames(
    typeof part === 'string'
      ? part
      : inspect(part, { depth: 10, breakLength: Infinity }),
  );
}

/** Every log line of a step, on every channel, in call order. */
function everyLogLine(): EffectSource {
  const lines: Array<Array<string | null>> = [];
  let spies: jest.SpyInstance[] = [];
  const restore = (): void => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      restore();
      lines.length = 0;
      for (const level of NEST_LEVELS) {
        spies.push(
          jest.spyOn(Logger.prototype, level).mockImplementation(function (
            this: unknown,
            ...args: unknown[]
          ) {
            const context = (this as { context?: unknown }).context;
            lines.push([
              `Logger.prototype.${level}`,
              typeof context === 'string' ? context : null,
              ...args.map(logPart),
            ]);
          } as never),
          jest.spyOn(Logger, level).mockImplementation(((
            ...args: unknown[]
          ) => {
            lines.push([`Logger.${level}`, null, ...args.map(logPart)]);
          }) as never),
        );
      }
      for (const method of CONSOLE_METHODS) {
        spies.push(
          jest.spyOn(console, method).mockImplementation((...args) => {
            lines.push([`console.${method}`, null, ...args.map(logPart)]);
          }),
        );
      }
    },
    end() {
      restore();
      return lines.splice(0);
    },
  };
}

type DispatchInput = { occurrenceId: string } & Row;

/**
 * The ops alert ledger as the digest sees it. The first claim of an
 * occurrence is `sent` and a second is `skipped_duplicate`, as the delivery
 * ledger's unique key answers, unless a step queued another answer first.
 */
function opsAlertLedger() {
  const claimed = new Set<string>();
  const queued: string[] = [];
  const calls: unknown[] = [];
  return {
    reset(answers: string[] = []): void {
      claimed.clear();
      queued.splice(0, queued.length, ...answers);
      calls.length = 0;
    },
    opsAlerts: {
      dispatch: (input: DispatchInput): Promise<{ status: string }> => {
        calls.push(JSON.parse(JSON.stringify(input)));
        const answer = queued.shift();
        if (answer !== undefined) return Promise.resolve({ status: answer });
        if (claimed.has(input.occurrenceId)) {
          return Promise.resolve({ status: 'skipped_duplicate' });
        }
        claimed.add(input.occurrenceId);
        return Promise.resolve({ status: 'sent' });
      },
    },
    source: {
      begin: () => {
        calls.length = 0;
      },
      end: () => calls.splice(0),
    } satisfies EffectSource,
  };
}

// ---- stores that fail ----------------------------------------------------------

/** A query that rejects with `reason` however it is chained or awaited. */
function rejectingQuery(reason: unknown): Record<string, unknown> {
  const fail = () => Promise.reject(reason);
  const query: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') {
          return (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (cause: unknown) => unknown,
          ) => fail().then(onFulfilled, onRejected);
        }
        if (property === 'catch') {
          return (onRejected?: (cause: unknown) => unknown) =>
            fail().catch(onRejected);
        }
        if (property === 'finally') {
          return (onFinally?: () => void) => fail().finally(onFinally);
        }
        if (property === 'exec') return fail;
        return () => query;
      },
    },
  );
  return query;
}

/** A model of a store that is down: every query rejects with `reason`. */
function downModel(reason: unknown): unknown {
  return new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'then' ? undefined : () => rejectingQuery(reason),
    },
  );
}

/** The real model, except that its `failAt`-th `find` rejects with `reason`. */
function failingFindAt<T>(
  model: Model<T>,
  failAt: number,
  reason: unknown,
): Model<T> {
  let finds = 0;
  return new Proxy(model, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (property !== 'find') return value.bind(target);
      return (...args: unknown[]) => {
        finds += 1;
        return finds === failAt
          ? rejectingQuery(reason)
          : (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

describeLocalMongo(
  'referral digests, recorded service output (#6401 Part 11)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let conversionModel: Model<Conversion>;
    let feeRateModel: Model<FeeRate>;
    let offerModel: Model<Offer>;
    const savedEnv: Record<string, string | undefined> = {};
    const ledger = opsAlertLedger();

    const replay = recordedServiceCalls(RECORDINGS, {
      effects: {
        dispatches: ledger.source,
        logs: everyLogLine(),
        commands: commandLog(() => connection),
      },
    });

    /** The two services over the store: the one place the move edits. */
    function build(
      stores: { conversion?: unknown; feeRate?: unknown; offer?: unknown } = {},
    ) {
      const digests = new MongoReferralDigestsAdapter(
        (stores.conversion ?? conversionModel) as never,
        (stores.feeRate ?? feeRateModel) as never,
        (stores.offer ?? offerModel) as never,
      );
      return {
        pending: new ReferralBonusPendingDigestService(
          digests,
          ledger.opsAlerts as never,
        ),
        debt: new ReferralDebtReportService(digests),
      };
    }

    /** Empties the three collections, stores the step's rows and resets the ledger. */
    async function store(
      rows: { conversions?: Row[]; feeRates?: Row[]; offers?: Row[] },
      answers: string[] = [],
    ): Promise<void> {
      for (const name of TOUCHED) {
        await connection.collection(name).deleteMany({});
      }
      const insert = async (name: string, list: Row[] | undefined) => {
        if (list && list.length > 0) {
          await connection.collection(name).insertMany(list as never);
        }
      };
      await insert('conversions', rows.conversions);
      await insert('feerates', rows.feeRates);
      await insert('offers', rows.offers);
      ledger.reset(answers);
    }

    beforeAll(async () => {
      // The report's valuation reads three switches from the environment on
      // every call. The recordings run with none set, the Max cap cutoff at
      // its default, and step 79 turns the other two on for its own call.
      for (const key of VALUATION_ENV) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
      const database = `recorded_referral_digests_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          // One connection: reads the report starts together queue for it in
          // the order they reach the driver, so the recorded order is the
          // code's and not the order in which new connections open.
          maxPoolSize: 1,
        })
        .asPromise();
      conversionModel = connection.model<Conversion>(
        Conversion.name,
        ConversionSchema,
      );
      feeRateModel = connection.model<FeeRate>(FeeRate.name, FeeRateSchema);
      offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    });

    afterAll(async () => {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    const digestCall = (now: Date | 'default', clock?: Date) => ({
      service: 'ReferralBonusPendingDigestService',
      method: 'sweepAndAlert',
      now: now === 'default' ? 'default' : now.toISOString(),
      ...(clock ? { clock: clock.toISOString() } : {}),
    });
    const reportCall = (now: Date | 'default', clock?: Date) => ({
      service: 'ReferralDebtReportService',
      method: 'report',
      now: now === 'default' ? 'default' : now.toISOString(),
      ...(clock ? { clock: clock.toISOString() } : {}),
    });

    /** One digest run at `at` over the stored rows. */
    function digestStep(
      name: string,
      rows: () => { conversions?: Row[] },
      options: {
        at?: Date;
        answers?: string[];
        stores?: () => Parameters<typeof build>[0];
      } = {},
    ): Promise<void> {
      const at = options.at ?? NOW;
      let service: ReferralBonusPendingDigestService;
      return replay(
        name,
        digestCall(at),
        () => service.sweepAndAlert(at),
        async () => {
          await store(rows(), options.answers);
          service = build(options.stores?.()).pending;
        },
      );
    }

    /** One report at `at` over the stored rows. */
    function reportStep(
      name: string,
      rows: () => { conversions?: Row[]; feeRates?: Row[]; offers?: Row[] },
      options: { at?: Date; stores?: () => Parameters<typeof build>[0] } = {},
    ): Promise<void> {
      const at = options.at ?? NOW;
      let service: ReferralDebtReportService;
      return replay(
        name,
        reportCall(at),
        () => service.report(at),
        async () => {
          await store(rows());
          service = build(options.stores?.()).debt;
        },
      );
    }

    // ---- the referral bonus pending digest ----------------------------------------

    it('48 sends nothing when every row misses one condition of the stale read', () =>
      digestStep('48-referral-bonus-pending-noop', () => ({
        conversions: STALE_DECOYS,
      })));

    it('49 sends the digest for one stale bonus whose friend bought on Involve', () =>
      digestStep('49-referral-bonus-pending-sent', () => ({
        conversions: [bonus(1, minted(10)), friendOrder(1), ...STALE_DECOYS],
      })));

    it('50 a second run on the same Bangkok day is skipped by the ledger', () => {
      const later = new Date(NOW.getTime() + 3 * HOUR_MS);
      let service: ReferralBonusPendingDigestService;
      return replay(
        '50-referral-bonus-pending-skipped-same-bangkok-day',
        { ...digestCall(later), earlierRun: NOW.toISOString() },
        () => service.sweepAndAlert(later),
        async () => {
          await store({ conversions: [bonus(1, minted(10)), friendOrder(1)] });
          service = build().pending;
          const first = await service.sweepAndAlert(NOW);
          if (first.status !== 'sent') throw new Error('the first run missed');
        },
      );
    });

    it('51 a dispatch that failed is reported failed, with its warning', () =>
      digestStep(
        '51-referral-bonus-pending-dispatch-failed',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        { answers: ['failed'] },
      ));

    it('52 a dispatch with no recipient configured is reported failed, with its warning', () =>
      digestStep(
        '52-referral-bonus-pending-dispatch-not-configured',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        { answers: ['skipped_not_configured'] },
      ));

    it('53 a stale read that throws is reported failed, with its error and stack', () =>
      digestStep(
        '53-referral-bonus-pending-read-failed',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        {
          stores: () => ({
            conversion: downModel(new Error('recorded store failure')),
          }),
        },
      ));

    it('54 a friend-order read that throws is reported failed, after the stale read', () =>
      digestStep(
        '54-referral-bonus-pending-friend-read-failed',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        {
          stores: () => ({
            conversion: failingFindAt(
              conversionModel,
              2,
              new Error('recorded friend-order read failure'),
            ),
          }),
        },
      ));

    it('55 a read that rejects with something other than an Error is logged as text', () =>
      digestStep(
        '55-referral-bonus-pending-read-failed-not-an-error',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        {
          stores: () => ({
            conversion: downModel('recorded store failure, not an Error'),
          }),
        },
      ));

    it('56 lists the bonuses whose friend bought on Involve or with no source, oldest first', () =>
      digestStep('56-referral-bonus-pending-partner-paid-sources', () => ({
        conversions: [
          bonus(1, minted(1)),
          friendOrder(1),
          bonus(2, minted(3)),
          friendOrder(2, { source: null }),
          bonus(3, minted(2)),
          friendOrder(3, {}, ['source']),
        ],
      })));

    it('57 counts the bonuses no re-sync settles apart, and lists only the Involve one', () =>
      digestStep('57-referral-bonus-pending-decision-sources', () => ({
        conversions: [
          ...onNetwork(1, minted(4), 'accesstrade', 'accesstrade'),
          ...onNetwork(2, minted(3), 'optimise', 'optimise'),
          ...onNetwork(3, minted(2), 'involve', ''),
          bonus(4, minted(1)),
          friendOrder(4),
        ],
      })));

    it('58 counts each bonus with no single friend order apart, under one label', () =>
      digestStep('58-referral-bonus-pending-unmatched', () => ({
        conversions: [
          // No friend order at all.
          bonus(1, minted(6)),
          // Two stored rows for the one friend order.
          bonus(2, minted(5)),
          friendOrder(2),
          friendOrder(2, { _id: oid(2902) }),
          // The friend's purchase id stored as text.
          bonus(3, minted(4), { referral_bonus_source_conversion_id: '9003' }),
          friendOrder(3),
          // The same purchase id on another network's payout key.
          bonus(4, minted(3)),
          friendOrder(4, {
            source: 'optimise',
            legacy_point_payout_key: friendKey(9004, 'optimise'),
          }),
          // A payout key that is text but not a bonus key.
          bonus(5, minted(2), { referral_bonus_payout_key: friendKey(9005) }),
          friendOrder(5),
          // And one that pairs.
          bonus(6, minted(1)),
          friendOrder(6),
        ],
      })));

    it('59 lists the oldest twenty re-syncable bonuses, ties by id, and counts the rest', () => {
      // Pairs of bonuses share a mint time; within a pair the higher id is
      // stored first, and the pairs are stored out of order.
      const pairOrder = [6, 2, 13, 4, 9, 1, 12, 5, 8, 3, 11, 7, 10];
      const conversions: Row[] = [];
      for (const pair of pairOrder) {
        for (const n of [2 * pair, 2 * pair - 1]) {
          if (n > 25) continue;
          conversions.push(bonus(n, minted(Math.ceil(n / 2))), friendOrder(n));
        }
      }
      return digestStep(
        '59-referral-bonus-pending-overflow-oldest-twenty',
        () => ({
          conversions,
        }),
      );
    });

    it('60 reads the friend orders of 201 stale bonuses in two chunks, 200 and 1', () => {
      const conversions: Row[] = [];
      for (let n = 1; n <= 201; n += 1) {
        const at = new Date(CUTOFF.getTime() - n * MINUTE_MS);
        if (n === 1) {
          // The newest, read in the second chunk: its friend bought on AccessTrade.
          conversions.push(...onNetwork(1, at, 'accesstrade', 'accesstrade'));
        } else {
          conversions.push(bonus(n, at), friendOrder(n));
        }
      }
      return digestStep('60-referral-bonus-pending-two-chunks', () => ({
        conversions,
      }));
    });

    it('61 leaves out a bonus minted exactly at the cutoff and keeps one a millisecond older', () =>
      digestStep('61-referral-bonus-pending-cutoff-edge', () => ({
        conversions: [
          bonus(1, CUTOFF),
          friendOrder(1),
          bonus(2, new Date(CUTOFF.getTime() - 1)),
          friendOrder(2),
        ],
      })));

    it('62 a run a millisecond before 17:00 UTC claims that Bangkok day', () =>
      digestStep(
        '62-referral-bonus-pending-bangkok-day-before-17-utc',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        { at: new Date('2026-11-18T16:59:59.999Z') },
      ));

    it('63 a run at 17:00 UTC claims the next Bangkok day', () =>
      digestStep(
        '63-referral-bonus-pending-bangkok-day-at-17-utc',
        () => ({ conversions: [bonus(1, minted(10)), friendOrder(1)] }),
        { at: new Date('2026-11-18T17:00:00.000Z') },
      ));

    it('64 a run with no time given, as the cron calls it, reads the clock', () => {
      const clock = new Date('2026-11-20T01:00:00.000Z');
      let service: ReferralBonusPendingDigestService;
      return replay(
        '64-referral-bonus-pending-default-now',
        digestCall('default', clock),
        async () => {
          jest.useFakeTimers({ now: clock, doNotFake: [...FAKE_ONLY_DATE] });
          try {
            return await service.sweepAndAlert();
          } finally {
            jest.useRealTimers();
          }
        },
        async () => {
          await store({
            conversions: [
              bonus(1, minted(10)),
              friendOrder(1),
              // Stale at the clock's time, not yet at NOW's.
              bonus(2, new Date(CUTOFF.getTime() + DAY_MS)),
              friendOrder(2),
            ],
          });
          service = build().pending;
        },
      );
    });

    // ---- the referral debt report -------------------------------------------------

    it('65 with no marked purchase the report owes nothing and says nothing was marked', () =>
      reportStep('65-referral-debt-report-no-marked-rows', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          unmarked(1),
          unmarked(2, { updatedAt: LONG_AGO }),
          unmarked(3, { legacy_point_reconciliation_status: 'ready' }),
        ],
      })));

    it('66 values a night of marks at the stored 20% and reads the offers once', () =>
      reportStep('66-referral-debt-report-stored-percent', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: NIGHT_OF_MARKS,
      })));

    it('67 values the same night at the default percent when the singleton has none', () =>
      reportStep('67-referral-debt-report-default-percent', () => ({
        feeRates: [feeSingleton({}, ['referral_bonus_percent'])],
        offers: OFFERS,
        conversions: NIGHT_OF_MARKS,
      })));

    it('68 values the same night with no fee singleton at all', () =>
      reportStep('68-referral-debt-report-no-fee-singleton', () => ({
        offers: OFFERS,
        conversions: NIGHT_OF_MARKS,
      })));

    it('69 owes nothing on a purchase reversed after its bonus was marked', () =>
      reportStep('69-referral-debt-report-reversed-purchase', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          // Paid before the reversal: no debt either way.
          marked(1, { conversion_status: 'rejected' }),
          marked(
            2,
            {
              conversion_status: 'rejected',
              referral_bonus_dispatch_status: 'exhausted',
            },
            ['referral_bonus_dispatch_outcome'],
          ),
          marked(
            3,
            {
              conversion_status: 'reversed',
              referral_bonus_dispatch_status: 'failed',
              referral_bonus_dispatch_next_attempt_at: new Date(
                NOW.getTime() - 5 * DAY_MS,
              ),
            },
            ['referral_bonus_dispatch_outcome'],
          ),
          // Settled before the reversal: judged on its settlement.
          marked(4, {
            conversion_status: 'rejected',
            referral_bonus_dispatch_outcome: 'zero_bonus',
            payout: 4,
          }),
          // Paid and approved in another spelling are still approved.
          marked(
            5,
            {
              conversion_status: 'paid',
              referral_bonus_dispatch_status: 'exhausted',
            },
            ['referral_bonus_dispatch_outcome'],
          ),
          marked(
            6,
            {
              conversion_status: ' Approved ',
              referral_bonus_dispatch_status: 'exhausted',
            },
            ['referral_bonus_dispatch_outcome'],
          ),
        ],
      })));

    /*
     * The summary shows the two counts only through the heartbeat's verdict,
     * so each of the next three steps leaves exactly one row to decide it.
     * Marks that are not finished keep the count of finished purchases out of
     * the first two.
     */
    const notFinished = { legacy_point_reconciliation_status: 'ready' };
    /** Marks no window counts: written a millisecond early, as text, or never. */
    const MARKS_BEFORE_THE_WINDOW: Row[] = [
      marked(2, { ...notFinished, updatedAt: new Date(SINCE.getTime() - 1) }),
      marked(3, { ...notFinished, updatedAt: '2026-11-17T20:00:00.000Z' }),
      marked(4, notFinished, ['updatedAt']),
    ];

    it('70 a mark written exactly 24 hours back proves the marking ran', () =>
      reportStep('70-referral-debt-report-mark-at-window-start', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          marked(1, { ...notFinished, updatedAt: SINCE }),
          ...MARKS_BEFORE_THE_WINDOW,
        ],
      })));

    it('71 marks written before the window prove nothing, and a purchase finished exactly 24 hours back is counted', () =>
      reportStep('71-referral-debt-report-marks-before-window', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          ...MARKS_BEFORE_THE_WINDOW,
          unmarked(1, { updatedAt: SINCE }),
        ],
      })));

    it('72 counts no purchase that finished before the window, has no write time, or is not finished', () =>
      reportStep('72-referral-debt-report-finished-before-window', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          unmarked(1, { updatedAt: new Date(SINCE.getTime() - 1) }),
          unmarked(2, { updatedAt: '2026-11-17T20:00:00.000Z' }),
          unmarked(3, {}, ['updatedAt']),
          unmarked(4, notFinished),
          unmarked(5, {}, ['legacy_point_reconciliation_status']),
        ],
      })));

    it('73 judges an undated purchase by when it was stored (SEC-9)', () =>
      reportStep('73-referral-debt-report-undated-purchase', () => ({
        feeRates: [feeSingleton()],
        offers: OFFERS,
        conversions: [
          // Stored before the Max cap cutoff: not capped.
          marked(
            1,
            {
              createdAt: new Date('2026-06-01T05:00:00.000Z'),
              referral_bonus_dispatch_status: 'exhausted',
            },
            ['datetime_conversion', 'referral_bonus_dispatch_outcome'],
          ),
          // Stored after it: capped at the shop's THB 50.
          marked(
            2,
            {
              createdAt: new Date('2026-08-01T05:00:00.000Z'),
              referral_bonus_dispatch_status: 'exhausted',
            },
            ['datetime_conversion', 'referral_bonus_dispatch_outcome'],
          ),
          // Neither time readable: capped.
          marked(3, { referral_bonus_dispatch_status: 'exhausted' }, [
            'datetime_conversion',
            'createdAt',
            'referral_bonus_dispatch_outcome',
          ]),
        ],
      })));

    it('74 answers nothing, with a warning, when the store is down', () =>
      reportStep(
        '74-referral-debt-report-store-failure',
        () => ({
          feeRates: [feeSingleton()],
          offers: OFFERS,
          conversions: NIGHT_OF_MARKS,
        }),
        {
          stores: () => {
            const down = new Error('recorded store failure');
            return {
              conversion: downModel(down),
              feeRate: downModel(down),
              offer: downModel(down),
            };
          },
        },
      ));

    it('75 answers nothing, with a warning, when only the offers read fails', () =>
      reportStep(
        '75-referral-debt-report-offers-read-failed',
        () => ({
          feeRates: [feeSingleton()],
          offers: OFFERS,
          conversions: NIGHT_OF_MARKS,
        }),
        {
          stores: () => ({
            offer: downModel(new Error('recorded offers read failure')),
          }),
        },
      ));

    it('76 a read that rejects with something other than an Error is warned as text', () =>
      reportStep(
        '76-referral-debt-report-failed-not-an-error',
        () => ({ feeRates: [feeSingleton()], conversions: NIGHT_OF_MARKS }),
        {
          stores: () => {
            const down = 'recorded store failure, not an Error';
            return {
              conversion: downModel(down),
              feeRate: downModel(down),
              offer: downModel(down),
            };
          },
        },
      ));

    it('77 with no store at all the report answers nothing and reads nothing', () => {
      let service: ReferralDebtReportService;
      return replay(
        '77-referral-debt-report-no-store',
        { ...reportCall(NOW), store: 'none' },
        () => service.report(NOW),
        async () => {
          await store({
            feeRates: [feeSingleton()],
            offers: OFFERS,
            conversions: NIGHT_OF_MARKS,
          });
          service = new ReferralDebtReportService();
        },
      );
    });

    it('78 a report with no time given reads the clock', () => {
      const clock = new Date('2026-11-21T01:00:00.000Z');
      let service: ReferralDebtReportService;
      return replay(
        '78-referral-debt-report-default-now',
        reportCall('default', clock),
        async () => {
          jest.useFakeTimers({ now: clock, doNotFake: [...FAKE_ONLY_DATE] });
          try {
            return await service.report();
          } finally {
            jest.useRealTimers();
          }
        },
        async () => {
          await store({
            feeRates: [feeSingleton()],
            offers: OFFERS,
            conversions: [
              // Finished inside the clock's window, not inside NOW's.
              unmarked(1, { updatedAt: new Date('2026-11-20T20:00:00.000Z') }),
              marked(1, { updatedAt: new Date('2026-11-20T20:00:00.000Z') }),
              // Due four days before the clock: stuck at the clock's time.
              marked(
                2,
                {
                  referral_bonus_dispatch_status: 'pending',
                  referral_bonus_dispatch_next_attempt_at: new Date(
                    '2026-11-17T00:00:00.000Z',
                  ),
                },
                ['referral_bonus_dispatch_outcome'],
              ),
            ],
          });
          service = build().debt;
        },
      );
    });

    it('79 with the cashback lock and the upsize Max cap on, a locked purchase is valued at its lock and an upsize window raises the cap', () => {
      const env = {
        CASHBACK_LOCK_ENABLED: '1',
        UPSIZE_MAX_CAP_ENFORCE_FROM: '2026-08-01T00:00:00+07:00',
      };
      let service: ReferralDebtReportService;
      return replay(
        '79-referral-debt-report-lock-and-upsize-on',
        { ...reportCall(NOW), env },
        async () => {
          Object.assign(process.env, env);
          try {
            return await service.report(NOW);
          } finally {
            for (const key of Object.keys(env)) delete process.env[key];
          }
        },
        async () => {
          await store({
            feeRates: [feeSingleton()],
            offers: [
              ...OFFERS,
              // A THB 50 shop whose upsize window raises its cap to THB 120 in November.
              {
                _id: oid(4004),
                offer_id: 5003,
                source: 'involve',
                offer_name: 'Central TH - CPS',
                max_cap: 50,
                upsize_max_cap: 120,
                upsize_start_date: '2026-11-01',
                upsize_end_date: '2026-11-30',
              },
            ],
            conversions: [
              // Locked at Confirmed: the lock is on, so it is valued at THB 123.45.
              LOCKED_AT_CONFIRMED,
              // Saved terms without a lock: still valued on its terms.
              ON_SAVED_TERMS,
              // The upsize decision saved at ingest: a THB 80 snapshot.
              marked(
                21,
                {
                  upsize_window_matched: true,
                  upsize_max_cap_snapshot: 80,
                  referral_bonus_dispatch_status: 'exhausted',
                },
                ['referral_bonus_dispatch_outcome'],
              ),
              // Saved as outside the window: the shop's THB 50 stays.
              marked(
                22,
                {
                  offer_id: 5003,
                  offer_name: 'Central TH - CPS',
                  upsize_window_matched: false,
                  referral_bonus_dispatch_status: 'exhausted',
                },
                ['referral_bonus_dispatch_outcome'],
              ),
              // No saved decision: the live window applies, THB 120.
              marked(
                23,
                {
                  offer_id: 5003,
                  offer_name: 'Central TH - CPS',
                  referral_bonus_dispatch_status: 'exhausted',
                },
                ['referral_bonus_dispatch_outcome'],
              ),
            ],
          });
          service = build().debt;
        },
      );
    });
  },
);
