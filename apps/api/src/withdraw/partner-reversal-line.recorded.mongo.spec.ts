import path from 'node:path';

import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
  Types,
} from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { applyPartnerReversal, writeLineOnce } from './partner-reversal-line';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6405 Part 34b, PR A: the partner reversal line helper
 * (`partner-reversal-line.ts`), recorded at helper level on main before PR C
 * moves its reads and marker writes behind `PartnerReversalPort` and PR D
 * moves its write-once. Each step calls the helper once
 * (`recordedServiceCalls`) and records the call, the verdict it answered or
 * the error it threw, the row changes of `conversions` and
 * `walletadjustments`, and every driver command against the five
 * collections it reads (`conversions`, `walletadjustments`, `feerates`,
 * `offers`, `users`), plus every commit and abort.
 *
 * WHAT IS ALREADY PINNED ELSEWHERE. The ingest recordings
 * (`test-support/recorded/conversion-ingest-pull`, postback 15b) reach this
 * helper through the ingest and record its commands among the ingest's own.
 * `partner-reversal-line.session.mongo.spec.ts` pins rollback, the operator
 * read in a transaction and the duplicate key that escapes a transaction.
 * The steps here add the arms those runs do not show at helper level: a
 * member merged into another account (the kept owner, the two-owner line
 * read and the merge-link read), a second take-back episode and its marker
 * guard, a marker write whose guard loses to a racing writer, the fee
 * singleton absent and the fee store absent, the same take-back with and
 * without a session (both fee reads, both offer reads, both creates), the
 * offer cap read in its session form beside offers of other sources, a
 * missing line store, and the unsessioned racing duplicate that answers
 * `existed`.
 *
 * THE WIRE TEXT. A command is kept whole as the driver sends it (a BSON
 * round trip), apart from the fields that change on every run (`lsid`,
 * `txnNumber`, `$db`, `$clusterTime`, a read concern's `afterClusterTime`).
 * `autocommit: false` and `startTransaction` stay, so whether a read or a
 * write ran in the caller's transaction is part of the recording. A 64-hex
 * digest (the line's effect hash) is written as its first eight
 * characters, so it is still pinned and is never a high-entropy string. The
 * `_id` Mongoose gives a new line is written `<new id 1>`.
 *
 * THE CLOCK. Date is frozen at 15 Nov 2026 05:00 UTC for every step and the
 * helper is given the same `now`, so the marker time and the line's
 * timestamps are fixed. Rows are seeded with the driver, so a row has only
 * the fields the step gives it.
 *
 * THE SWITCH. `PARTNER_REVERSAL_LINE_ENABLED` is passed in the helper's own
 * `env` on every step (`1`, or absent in step 21), never read from the
 * process.
 *
 * THE RACES. A racing writer runs at the seam inside the real call: after
 * the helper's first read of a model resolves, a write through a second
 * connection (which records no command) changes the stored state, once. The
 * line and conversion row changes are read through that second connection
 * too, so the harness's own reads are never in a step's commands.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/withdraw/partner-reversal-line.recorded.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/partner-reversal-line',
);

/** Untyped on purpose: tsc stays fast and the steps record plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type Deps = Parameters<typeof applyPartnerReversal>[0];
type Context = Parameters<typeof applyPartnerReversal>[2];

const NOW = new Date('2026-11-15T05:00:00.000Z');
/** When an earlier take-back opened its marker. */
const EARLIER = new Date('2026-11-10T05:00:00.000Z');
const BOUGHT = new Date('2026-10-20T00:00:00.000Z');
const STORED = new Date('2026-10-20T00:05:00.000Z');

const ON = { PARTNER_REVERSAL_LINE_ENABLED: '1' };

const COLLECTIONS = {
  conversions: 'conversions',
  lines: 'walletadjustments',
  fees: 'feerates',
  offers: 'offers',
  users: 'users',
} as const;
/** The pseudo collection a commit or an abort is logged under. */
const TRANSACTION = '$transaction';

// --- ids: `6405b4`, a group, then a counter -----------------------------

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6405b4${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
}
/** The member the order is stored under. */
const MEMBER = fixedId(1, 1);
/** The account MEMBER was merged into (steps 06 and 07). */
const KEPT = fixedId(1, 2);
/** Another member: a line under the same key on this account is a decoy. */
const OTHER_MEMBER = fixedId(1, 3);
const ROW = fixedId(2, 1);
/** A row of another network or address with the same order number, stored first. */
const DECOY_ROW = fixedId(2, 2);
const FEE = fixedId(3, 1);
const OFFER = fixedId(4, 1);
const OFFER_OTHER_SOURCE = fixedId(4, 2);
const OFFER_MANUAL_SOURCE = fixedId(4, 3);
const lineId = (n: number) => fixedId(5, n);

const CONVERSION_ID = 3402;
const takeBackKey = (episode: number) =>
  `partner-reversal:${String(ROW)}:${episode}:take_back`;
const restoreKey = (episode: number) =>
  `partner-reversal:${String(ROW)}:${episode}:restore`;

const REJECT: Context = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'rejected',
};
const PULL_APPROVED: Context = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'approved',
};
const ADMIN: Context = { adapter: 'admin', authoritative: false };

// --- fixtures ------------------------------------------------------------

/**
 * A Confirmed Involve purchase: approved, 170 THB payout, the saved terms
 * (20% fee, cap 50), so its take-back is 50 THB.
 */
function confirmedRow(over: Doc = {}): Doc {
  return {
    _id: ROW,
    conversion_id: CONVERSION_ID,
    source: 'involve',
    offer_id: 10,
    offer_name: 'Lazada TH - CPS',
    user_id: MEMBER,
    aff_sub1: `user_id:${String(MEMBER)}`,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 170,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: BOUGHT,
    createdAt: STORED,
    ...over,
  };
}

/** `row` with no saved purchase terms, so the cap comes from the joined offer. */
function withoutSavedTerms(row: Doc): Doc {
  const bare = { ...row };
  delete bare.terms_fee_percent;
  delete bare.terms_max_cap;
  return bare;
}

/** The partner's rejection of CONVERSION_ID; it names no member. */
function notice(over: Doc = {}): Doc {
  return {
    conversion_id: CONVERSION_ID,
    source: 'involve',
    conversion_status: 'rejected',
    rejection_reason_type: 'cancelled_or_returned',
    ...over,
  };
}

/** A line as the helper writes one, under `key` on `owner`. */
function lineRow(
  n: number,
  key: string,
  over: Doc & { kind?: 'take_back' | 'restore'; episode?: number } = {},
): Doc {
  const { kind = 'take_back', episode = 1, ...rest } = over;
  return {
    _id: lineId(n),
    user_id: MEMBER,
    type: kind === 'take_back' ? 'debit' : 'credit',
    amount: 50,
    currency: 'THB',
    reason:
      kind === 'take_back'
        ? 'Lazada notice: Order was cancelled or returned'
        : 'Lazada notice: confirmed again',
    partner_reversal: {
      kind,
      conversion_object_id: ROW,
      conversion_id: String(CONVERSION_ID),
      source: 'involve',
      episode,
      partner_status: kind === 'take_back' ? 'rejected' : 'approved',
      ...(kind === 'take_back' ? { reason_type: 'cancelled_or_returned' } : {}),
      brand: 'Lazada',
    },
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: key,
    idempotency_effect_hash: 'seeded-line',
    createdAt: EARLIER,
    updatedAt: EARLIER,
    ...rest,
  };
}

const FEE_ROW: Doc = { _id: FEE, system: 20, max_cap: 100 };

type Seed = Partial<Record<keyof typeof COLLECTIONS, Doc[]>>;

const DEFAULT_SEED = (): Required<Seed> => ({
  conversions: [],
  lines: [],
  fees: [FEE_ROW],
  offers: [],
  users: [{ _id: MEMBER }, { _id: KEPT }, { _id: OTHER_MEMBER }],
});

// --- recorded values -----------------------------------------------------

const DIGEST = /^[a-f0-9]{64}$/;

/** A 64-hex digest as its first eight characters: pinned, never a secret. */
function maskDigest(value: string): string {
  return DIGEST.test(value) ? `<sha256 ${value.slice(0, 8)}>` : value;
}

/**
 * Ids this file stores all start `6405b4`. Any other ObjectId was made during
 * the step (the `_id` Mongoose gives a new line), so it is written as
 * `<new id N>`, numbered in the order the step first sent it. Reset per step.
 */
const newIds = new Map<string, string>();
function idLabel(hex: string): unknown {
  if (hex.startsWith('6405b4')) return { $oid: hex };
  let label = newIds.get(hex);
  if (!label) {
    label = `<new id ${newIds.size + 1}>`;
    newIds.set(hex, label);
  }
  return label;
}

/** A value as the recordings keep it: ids and dates tagged, digests masked. */
function wirePlain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'string') return maskDigest(value);
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map((item) => wirePlain(item));
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return idLabel(bson.toHexString());
    }
    if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    if (bson._bsontype) return { $bson: bson._bsontype };
    const out: Doc = {};
    for (const [field, inner] of Object.entries(value as Doc)) {
      out[field] = wirePlain(inner);
    }
    return out;
  }
  return value;
}

/** The driver fields that change on every run, and so are left out. */
const PER_RUN_FIELDS = new Set(['lsid', 'txnNumber', '$db', '$clusterTime']);

function keep(command: Doc): unknown {
  const kept: Doc = {};
  for (const [field, value] of Object.entries(command)) {
    if (PER_RUN_FIELDS.has(field)) continue;
    if (field === 'readConcern' && value && typeof value === 'object') {
      const concern = { ...(value as Doc) };
      if ('afterClusterTime' in concern) {
        concern.afterClusterTime = '<cluster time>';
      }
      kept.readConcern = concern;
      continue;
    }
    kept[field] = value;
  }
  // The wire form: what the server received, not Mongoose's objects.
  const { BSON } = mongoose.mongo;
  return wirePlain(
    BSON.deserialize(BSON.serialize(kept, { ignoreUndefined: false })),
  );
}

/** One driver command as the recording keeps it; a commit or abort under `$transaction`. */
function wireCommand(commandName: string, command: Doc): unknown[] {
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ collection: TRANSACTION, command: keep(command) }];
  }
  const collection = command[commandName];
  if (typeof collection !== 'string') return [];
  return [{ collection, command: keep(command) }];
}

/** What the call answered, or the error it threw with the database name scrubbed. */
function caught(
  run: () => Promise<unknown>,
  database: () => string,
): Promise<unknown> {
  return run().then(
    (returned) => ({ returned }),
    (error: unknown) => {
      const err = error instanceof Error ? error : new Error('unknown error');
      return {
        threw: err.name,
        code: (err as { code?: unknown }).code ?? null,
        message: err.message.split(database()).join('<database>'),
      };
    },
  );
}

describeLocalMongo(
  '#6405 Part 34b PR A: the partner reversal line helper, recorded at helper level',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    /** A second client: seeds, races and row reads that record no command. */
    let quiet: Connection;
    let database = '';
    let conversions: AnyModel;
    let lines: AnyModel;
    let fees: AnyModel;
    let offers: AnyModel;
    let users: AnyModel;

    const conn = () => connection;
    const quietConn = () => quiet;

    /** Row changes through the quiet connection, digests masked. */
    const rowsOf = (
      collection: string,
      options: { omitInsertedId?: boolean } = {},
    ): EffectSource => {
      const inner = changedRowsIn(quietConn, collection, options);
      return {
        begin: () => inner.begin(),
        end: async () => wirePlain(await inner.end()),
      };
    };

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        conversions: rowsOf(COLLECTIONS.conversions),
        lines: rowsOf(COLLECTIONS.lines, { omitInsertedId: true }),
        commands: mongoCommandLog(
          conn,
          [...Object.values(COLLECTIONS), TRANSACTION],
          wireCommand,
        ),
      },
    });

    beforeAll(async () => {
      database = `recorded_partner_reversal_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      quiet = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (connection.db!.databaseName !== database || !hello.setName) {
        throw new Error('This suite needs a loopback replica set.');
      }
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      lines = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      fees = connection.model(FeeRate.name, FeeRateSchema) as AnyModel;
      offers = connection.model(Offer.name, OfferSchema) as AnyModel;
      users = connection.model(User.name, UserSchema) as AnyModel;
      for (const model of [conversions, lines, fees, offers, users]) {
        await model.createCollection();
      }
      // The unique `{ user_id, idempotency_key }` index a racing duplicate needs.
      await lines.createIndexes();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await quiet?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** Only Date is faked: the driver's timers run as usual. */
    function freezeDate(): void {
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
    }

    /** Empties the five collections and stores this step's rows with the driver. */
    async function seed(rows: Seed): Promise<void> {
      freezeDate();
      newIds.clear();
      const all = { ...DEFAULT_SEED(), ...rows };
      for (const [key, name] of Object.entries(COLLECTIONS)) {
        const collection = quiet.collection(name);
        await collection.deleteMany({});
        const docs = all[key as keyof typeof COLLECTIONS];
        if (docs.length > 0) await collection.insertMany(docs);
      }
    }

    type Stores = {
      conversionModel?: AnyModel;
      feeRateModel?: AnyModel | null;
      walletAdjustmentModel?: AnyModel | null;
      userModel?: AnyModel | null;
    };

    /** The helper's dependencies: the five models, the switch, the clock and the session. */
    function depsWith(
      session: ClientSession | null,
      stores: Stores = {},
      env: NodeJS.Dict<string> = ON,
    ): Deps {
      return {
        conversionModel: stores.conversionModel ?? conversions,
        offerModel: offers,
        feeRateModel: 'feeRateModel' in stores ? stores.feeRateModel : fees,
        walletAdjustmentModel:
          'walletAdjustmentModel' in stores
            ? stores.walletAdjustmentModel
            : lines,
        userModel: 'userModel' in stores ? stores.userModel : users,
        env,
        now: () => NOW,
        ...(session ? { session } : {}),
      } as unknown as Deps;
    }

    /**
     * `model` with a racing writer at one seam: after the first
     * `findOne(...).lean()` resolves, `race` runs once, then the read's
     * answer goes back to the helper.
     */
    function raceAfterFirstRead(
      model: AnyModel,
      race: () => Promise<unknown>,
    ): AnyModel {
      let armed = true;
      return new Proxy(model, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== 'findOne') return value.bind(target);
          return (...args: unknown[]) => {
            const query = value.apply(target, args) as {
              lean: () => PromiseLike<unknown>;
            };
            return {
              lean: async () => {
                const found = await query.lean();
                if (armed) {
                  armed = false;
                  await race();
                }
                return found;
              },
            };
          };
        },
      }) as AnyModel;
    }

    /** Runs `work` in one transaction: committed when it answers, aborted when it throws. */
    async function inTransaction(
      work: (session: ClientSession) => Promise<unknown>,
    ): Promise<unknown> {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        const out = (await caught(
          () => work(session),
          () => database,
        )) as {
          threw?: string;
        };
        if (out.threw === undefined) await session.commitTransaction();
        else await session.abortTransaction();
        return out;
      } finally {
        await session.endSession();
      }
    }

    function apply(
      conversion: Doc,
      context: Context,
      options: {
        session?: boolean;
        stores?: Stores;
        env?: NodeJS.Dict<string>;
      } = {},
    ): Promise<unknown> {
      if (options.session) {
        return inTransaction((session) =>
          applyPartnerReversal(
            depsWith(session, options.stores, options.env),
            conversion,
            context,
          ),
        );
      }
      return caught(
        () =>
          applyPartnerReversal(
            depsWith(null, options.stores, options.env),
            conversion,
            context,
          ),
        () => database,
      );
    }

    const call = (
      conversion: Doc,
      context: Context,
      options: {
        session?: boolean;
        stores?: string;
        switch?: 'on' | 'off';
      } = {},
    ) => ({
      helper: 'applyPartnerReversal',
      session: options.session === true,
      stores: options.stores ?? 'all',
      switch: options.switch ?? 'on',
      conversion,
      context,
    });

    // --- the baselines: take-back and restore, with and without a session ---

    it('01 take back without a session writes the line then the marker', () =>
      replay(
        '01-take-back-without-a-session-writes-the-line-then-the-marker',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('02 take back in a session sends every read and write in the transaction', () =>
      replay(
        '02-take-back-in-a-session-sends-every-read-and-write-in-the-transaction',
        call(notice(), REJECT, { session: true }),
        () => apply(notice(), REJECT, { session: true }),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('03 restore without a session writes the credit then closes the marker', () =>
      replay(
        '03-restore-without-a-session-writes-the-credit-then-closes-the-marker',
        call(notice({ conversion_status: 'approved' }), PULL_APPROVED),
        () => apply(notice({ conversion_status: 'approved' }), PULL_APPROVED),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
            lines: [lineRow(1, takeBackKey(1))],
          }),
      ));

    it('04 restore in a session sends every read and write in the transaction', () =>
      replay(
        '04-restore-in-a-session-sends-every-read-and-write-in-the-transaction',
        call(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
          session: true,
        }),
        () =>
          apply(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
            session: true,
          }),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
            lines: [lineRow(1, takeBackKey(1))],
          }),
      ));

    // --- the gaps ------------------------------------------------------------

    it('05 second episode take back after a restore guards the marker on count 1', () =>
      replay(
        '05-second-episode-take-back-after-a-restore-guards-the-marker-on-count-1',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () =>
          seed({
            conversions: [confirmedRow({ partner_reversal_count: 1 })],
            lines: [
              lineRow(1, takeBackKey(1)),
              lineRow(2, restoreKey(1), { kind: 'restore' }),
              // The episode 2 key on another member: never this member's line.
              lineRow(3, takeBackKey(2), { user_id: OTHER_MEMBER, episode: 2 }),
            ],
          }),
      ));

    it('06 merged member take back lands on the kept account after a two owner read', () =>
      replay(
        '06-merged-member-take-back-lands-on-the-kept-account-after-a-two-owner-read',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () =>
          seed({
            conversions: [confirmedRow()],
            users: [
              { _id: MEMBER, merged_into_user_id: KEPT },
              { _id: KEPT },
              { _id: OTHER_MEMBER },
            ],
            // The same key on another member: a read that dropped the owners finds it.
            lines: [lineRow(1, takeBackKey(1), { user_id: OTHER_MEMBER })],
          }),
      ));

    it('07 merged member line already on the stored account is found across both owners', () =>
      replay(
        '07-merged-member-line-already-on-the-stored-account-is-found-across-both-owners',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () =>
          seed({
            conversions: [confirmedRow()],
            users: [
              { _id: MEMBER, merged_into_user_id: KEPT },
              { _id: KEPT },
              { _id: OTHER_MEMBER },
            ],
            lines: [lineRow(1, takeBackKey(1), { user_id: MEMBER })],
          }),
      ));

    it('08 stale open marker loses its guard to a racing marker and the verdict stands', () =>
      replay(
        '08-stale-open-marker-loses-its-guard-to-a-racing-marker-and-the-verdict-stands',
        call(notice(), REJECT, { stores: 'conversions raced after the read' }),
        () =>
          apply(notice(), REJECT, {
            stores: {
              conversionModel: raceAfterFirstRead(conversions, () =>
                quiet.collection(COLLECTIONS.conversions).updateOne(
                  { _id: ROW },
                  {
                    $set: {
                      partner_reversal_open_at: EARLIER,
                      partner_reversal_count: 1,
                    },
                  },
                ),
              ),
            },
          }),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('09 stale close marker loses its guard to a racing close and the verdict stands', () =>
      replay(
        '09-stale-close-marker-loses-its-guard-to-a-racing-close-and-the-verdict-stands',
        call(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
          stores: 'conversions raced after the read',
        }),
        () =>
          apply(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
            stores: {
              conversionModel: raceAfterFirstRead(conversions, () =>
                quiet
                  .collection(COLLECTIONS.conversions)
                  .updateOne(
                    { _id: ROW },
                    { $unset: { partner_reversal_open_at: '' } },
                  ),
              ),
            },
          }),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
            lines: [lineRow(1, takeBackKey(1))],
          }),
      ));

    it('10 fee singleton absent skips the take back as fee unreadable', () =>
      replay(
        '10-fee-singleton-absent-skips-the-take-back-as-fee-unreadable',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () => seed({ conversions: [confirmedRow()], fees: [] }),
      ));

    it('11 no fee store skips the take back with no fee read', () =>
      replay(
        '11-no-fee-store-skips-the-take-back-with-no-fee-read',
        call(notice(), REJECT, { stores: 'no FeeRate store' }),
        () => apply(notice(), REJECT, { stores: { feeRateModel: null } }),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('12 offer cap read in a session joins the involve offer past other sources', () =>
      replay(
        '12-offer-cap-read-in-a-session-joins-the-involve-offer-past-other-sources',
        call(notice(), REJECT, { session: true }),
        () => apply(notice(), REJECT, { session: true }),
        () =>
          seed({
            // No saved terms: the cap comes from the offer the order joins.
            conversions: [withoutSavedTerms(confirmedRow())],
            offers: [
              {
                _id: OFFER_OTHER_SOURCE,
                offer_id: 10,
                source: 'accesstrade',
                max_cap: 5,
              },
              {
                _id: OFFER_MANUAL_SOURCE,
                offer_id: 10,
                source: 'manual',
                max_cap: 7,
              },
              { _id: OFFER, offer_id: 10, source: 'involve', max_cap: 40 },
            ],
          }),
      ));

    it('13 no line store skips the take back and reads no owner or line', () =>
      replay(
        '13-no-line-store-skips-the-take-back-and-reads-no-owner-or-line',
        call(notice(), REJECT, { stores: 'no WalletAdjustment store' }),
        () =>
          apply(notice(), REJECT, { stores: { walletAdjustmentModel: null } }),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('14 no line store skips the restore and reads no owner or line', () =>
      replay(
        '14-no-line-store-skips-the-restore-and-reads-no-owner-or-line',
        call(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
          stores: 'no WalletAdjustment store',
        }),
        () =>
          apply(notice({ conversion_status: 'approved' }), PULL_APPROVED, {
            stores: { walletAdjustmentModel: null },
          }),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
            lines: [lineRow(1, takeBackKey(1))],
          }),
      ));

    it('15 admin write off approved on an open take back is refused', () =>
      replay(
        '15-admin-write-off-approved-on-an-open-take-back-is-refused',
        call(notice(), ADMIN),
        () => apply(notice(), ADMIN),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
          }),
      ));

    it('16 admin write in a session with no open take back is not judged', () =>
      replay(
        '16-admin-write-in-a-session-with-no-open-take-back-is-not-judged',
        call(notice(), ADMIN, { session: true }),
        () => apply(notice(), ADMIN, { session: true }),
        () => seed({ conversions: [confirmedRow()] }),
      ));

    it('17 another network notice reads the row by its canonical address', () => {
      const address = {
        source: 'accesstrade',
        provider_account: 'th-main',
        provider_conversion_id: 'AT-3402',
      };
      const theirs = notice({ ...address, conversion_id: 'AT-3402' });
      return replay(
        '17-another-network-notice-reads-the-row-by-its-canonical-address',
        call(theirs, REJECT),
        () => apply(theirs, REJECT),
        () =>
          seed({
            conversions: [
              // The same network and number on another account, stored first.
              confirmedRow({
                _id: DECOY_ROW,
                ...address,
                provider_account: 'th-other',
                conversion_id: 'AT-3402',
                user_id: OTHER_MEMBER,
                aff_sub1: `user_id:${String(OTHER_MEMBER)}`,
              }),
              confirmedRow({ ...address, conversion_id: 'AT-3402' }),
            ],
          }),
      );
    });

    it('18 split take back pair in a session gets its marker and answers the take back', () =>
      replay(
        '18-split-take-back-pair-in-a-session-gets-its-marker-and-answers-the-take-back',
        call(notice(), REJECT, { session: true }),
        () => apply(notice(), REJECT, { session: true }),
        () =>
          seed({
            conversions: [confirmedRow()],
            lines: [lineRow(1, takeBackKey(1))],
          }),
      ));

    it('19 split restore pair closes the marker then a rejection opens episode 2', () =>
      replay(
        '19-split-restore-pair-closes-the-marker-then-a-rejection-opens-episode-2',
        call(notice(), REJECT),
        () => apply(notice(), REJECT),
        () =>
          seed({
            conversions: [
              confirmedRow({
                partner_reversal_open_at: EARLIER,
                partner_reversal_count: 1,
              }),
            ],
            lines: [
              lineRow(1, takeBackKey(1)),
              lineRow(2, restoreKey(1), { kind: 'restore' }),
            ],
          }),
      ));

    it('20 racing line without a session answers existed from the duplicate key', () => {
      const doc = lineRow(9, takeBackKey(1));
      delete doc._id;
      delete doc.createdAt;
      delete doc.updatedAt;
      return replay(
        '20-racing-line-without-a-session-answers-existed-from-the-duplicate-key',
        {
          helper: 'writeLineOnce',
          session: false,
          stores: 'walletadjustments raced after the read',
          userId: MEMBER,
          key: takeBackKey(1),
          doc,
        },
        () =>
          caught(
            () =>
              writeLineOnce(
                raceAfterFirstRead(lines, () =>
                  quiet
                    .collection(COLLECTIONS.lines)
                    .insertOne(lineRow(8, takeBackKey(1))),
                ),
                MEMBER,
                takeBackKey(1),
                doc,
              ),
            () => database,
          ),
        () => seed({}),
      );
    });

    it('21 switch off a rejection is read and answered off with nothing written', () =>
      replay(
        '21-switch-off-a-rejection-is-read-and-answered-off-with-nothing-written',
        call(notice(), REJECT, { switch: 'off' }),
        () => apply(notice(), REJECT, { env: {} }),
        () => seed({ conversions: [confirmedRow()] }),
      ));
  },
);
