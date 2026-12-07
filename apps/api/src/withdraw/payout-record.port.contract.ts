import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMinor } from '@gogocash/contracts';
import { type ClientSession, Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  PAYOUT_CONVERSION_PROJECTION,
  PAYOUT_WALLET_PROJECTION,
  type PayoutRecordDraft,
} from './payout-record';
import {
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
  type PayoutDualWriteDb,
} from './payout-record-dual-write';
import { syncPayoutRecords, type PayoutSyncDb } from './payout-record-sync';
import {
  raceInRuns,
  raceRecordInWriterTransactions,
  recordInWriterTransaction,
} from './testing/payout-record-races';
import type { PayoutRecordPort, PayoutRecordScope } from './payout-record.port';

/**
 * The behaviour every PayoutRecordPort adapter keeps (#6405 Part 7): the
 * reads and writes of the payout ledger that the S2b dual-write and the S2a
 * sync make, on the real MongoDB adapter over a replica set
 * (`payout-record.port.contract.mongo.spec.ts`) and on the same adapter over
 * an in-memory stand-in for the native database
 * (`payout-record.port.contract.fake.spec.ts`).
 *
 * Each filter clause has a decoy that differs in that clause alone, each
 * projection is pinned by stored fields it must leave out, each write seeds a
 * different value first and checks the answer and the stored row after, a
 * failed transaction commits none of its writes, each money write has a
 * forced two-transaction race and a replay, and each refused call rejects
 * with the store's error instead of answering nothing.
 */

type Row = Record<string, unknown>;
type Name = 'payout_records' | 'conversions' | 'walletadjustments';

export type PayoutRecordSeed = Partial<Record<Name, Row[]>>;

export type PayoutRecordIndex = {
  name: string;
  key: Record<string, number>;
  unique?: true;
};

export type PayoutRecordContractHarness = {
  port(): PayoutRecordPort;
  /** Every read, index read, write and index build is refused. */
  brokenPort(): PayoutRecordPort;
  transactions(): TransactionPort;
  /** The clean store's native database, the handle both helpers take. */
  db(): PayoutDualWriteDb & PayoutSyncDb;
  /** A new session on the clean store, as a writer's `startSession()`. */
  startSession(): Promise<ClientSession>;
  /** Empties both sources and drops `payout_records` with its indexes. */
  reset(): Promise<void>;
  seed(rows: PayoutRecordSeed): Promise<void>;
  /** The committed rows of one collection, by ascending `_id`. */
  stored(name: Name): Promise<Row[]>;
  /** The built indexes of `payout_records` in build order, `_id_` left out. */
  indexes(): Promise<PayoutRecordIndex[]>;
  buildIndex(
    key: Record<string, number>,
    options: { name: string; unique?: boolean },
  ): Promise<void>;
  recordsCollectionExists(): Promise<boolean>;
  /**
   * Writes one source row in the open transaction of `session`, as the money
   * write a dual-write follows (the port never writes a source row).
   */
  stageSource(
    session: ClientSession,
    name: 'conversions' | 'walletadjustments',
    row: Row,
  ): Promise<void>;
  /** The broken store's refusal. */
  isRefusal(error: unknown): boolean;
  /** IndexOptionsConflict (85) or IndexKeySpecsConflict (86). */
  isIndexConflict(error: unknown): boolean;
};

/** 6405, group 0x7a, then the row's number: the same id on every run. */
function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`64057a${n.toString(16).padStart(18, '0')}`);
}

const MEMBER = oid(0xa1);
const OTHER_MEMBER = oid(0xa2);
const CONVERSION = oid(0xc1);
const OTHER_CONVERSION = oid(0xc2);
const ADJUSTMENT = oid(0xd1);
const RECORD = oid(0xe1);
const DECOY_RECORD = oid(0xe2);
const SECOND_DECOY_RECORD = oid(0xe3);

const ORIGIN_INDEX = 'uniq_payout_record_origin';
const MEMBER_INDEX = 'payout_record_user_type_time';
const ORIGIN_KEY = { origin_collection: 1, origin_id: 1 };
const MEMBER_KEY = { user_id: 1, record_type: 1, occurred_at: 1 };

const OCCURRED = new Date('2026-11-02T05:30:00.000Z');
const EARLIER = new Date('2026-11-20T03:00:00.000Z');
const NOW = new Date('2026-12-07T04:00:00.000Z');
const LATER = new Date('2026-12-07T09:15:00.000Z');

const decimal = (text: string) => Types.Decimal128.fromString(text);
const none: PayoutRecordScope = { tx: null };

function draft(
  originId: Types.ObjectId,
  extra: Partial<PayoutRecordDraft> = {},
): PayoutRecordDraft {
  return {
    record_type: 'referral_bonus',
    kind: 'referral_bonus',
    user_id: MEMBER,
    amount: decimal('97.87'),
    currency: 'THB',
    status: 'pending',
    occurred_at: OCCURRED,
    origin_collection: 'conversions',
    origin_id: originId,
    origin_key: `rb-key-${originId.toHexString().slice(-2)}`,
    source_conversion_id: 7001,
    ...extra,
  };
}

/** A stored record, synced before the case runs. */
function recordRow(
  id: Types.ObjectId,
  originCollection: unknown,
  originId: unknown,
  extra: Row = {},
): Row {
  return {
    _id: id,
    record_type: 'payout_point_cash',
    kind: 'create_reward',
    user_id: MEMBER,
    amount: decimal('50.25'),
    currency: 'THB',
    status: 'pending',
    occurred_at: OCCURRED,
    origin_collection: originCollection,
    origin_id: originId,
    first_synced_at: EARLIER,
    last_synced_at: EARLIER,
    ...extra,
  };
}

function conversionRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    offer_name: 'referral_bonus_conversion',
    quest_synthetic_reward: false,
    referral_bonus_payout_key: `rb-${id.toHexString().slice(-2)}`,
    referral_bonus_source_conversion_id: 7001,
    provider_account: 'referral',
    user_id: MEMBER,
    aff_sub1: MEMBER.toHexString(),
    payout: 97.87,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: OCCURRED,
    createdAt: OCCURRED,
    amount_total: 1234.56,
    admin_note: 'left out by the projection',
    ...extra,
  };
}

function walletRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    type: 'credit',
    reward_kind: 'prize',
    user_id: MEMBER,
    amount: 120.5,
    currency: 'THB',
    createdAt: OCCURRED,
    reason: 'left out by the projection',
    admin_id: 'contract-admin',
    ...extra,
  };
}

/**
 * The conversion and wallet fields the payout mapping reads
 * (`payoutRecordFromConversion`, `payoutRecordFromWalletAdjustment`), listed
 * here and not taken from the production projections, so a projection that
 * loses one fails these cases.
 */
const CONVERSION_MAPPING_FIELDS = [
  '_id',
  'offer_name',
  'quest_synthetic_reward',
  'quest_payout_key',
  'provider_account',
  'reward_idempotency_key',
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
  'user_id',
  'aff_sub1',
  'payout',
  'currency',
  'conversion_status',
  'datetime_conversion',
  'createdAt',
].sort();
const WALLET_MAPPING_FIELDS = [
  '_id',
  'type',
  'reward_kind',
  'user_id',
  'amount',
  'currency',
  'createdAt',
].sort();

function sameId(value: unknown, id: Types.ObjectId): boolean {
  return value instanceof Types.ObjectId && value.equals(id);
}

function rowWithId(rows: Row[], id: Types.ObjectId): Row | undefined {
  return rows.find((row) => sameId(row._id, id));
}

function recordOf(
  rows: Row[],
  originCollection: string,
  originId: Types.ObjectId,
): Row[] {
  return rows.filter(
    (row) =>
      row.origin_collection === originCollection &&
      sameId(row.origin_id, originId),
  );
}

/** The fields of `row` that `projection` keeps, as stored. */
function projected(row: Row, projection: Readonly<Record<string, 1>>): Row {
  const keep = new Set(['_id', ...Object.keys(projection)]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

function amountText(value: unknown): string {
  expect(value).toBeInstanceOf(Types.Decimal128);
  return (value as Types.Decimal128).toString();
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('the call answered instead of rejecting');
    },
    (error: unknown) => error,
  );
}

type Vector = { input: string; minor: number; listed?: unknown };

/** Every scale-2 vector of the money rule that the rule computes. */
function moneyVectors(): Array<Vector & { group: string }> {
  const file = JSON.parse(
    readFileSync(
      path.resolve(
        __dirname,
        '../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as {
    groups: Array<{ name: string; scale: number; vectors: Vector[] }>;
  };
  return file.groups
    .filter((group) => group.scale === 2)
    .flatMap((group) =>
      group.vectors
        .filter((vector) => !vector.listed)
        .map((vector) => ({ ...vector, group: group.name })),
    );
}

export function describePayoutRecordPortContract(
  label: string,
  makeHarness: () => PayoutRecordContractHarness,
): void {
  describe(`PayoutRecordPort contract (${label})`, () => {
    let harness: PayoutRecordContractHarness;
    let port: PayoutRecordPort;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      port = harness.port();
    });

    describe('hasOriginIndex', () => {
      it('hasOriginIndex answers false while payout_records does not exist', async () => {
        await expect(harness.recordsCollectionExists()).resolves.toBe(false);
        await expect(port.hasOriginIndex()).resolves.toBe(false);
      });

      it('hasOriginIndex answers false when only the member, type and time index is built', async () => {
        await harness.buildIndex(MEMBER_KEY, { name: MEMBER_INDEX });
        await expect(port.hasOriginIndex()).resolves.toBe(false);
      });

      it('hasOriginIndex answers false for a uniq_payout_record_origin index that is not unique', async () => {
        await harness.buildIndex(ORIGIN_KEY, { name: ORIGIN_INDEX });
        await expect(port.hasOriginIndex()).resolves.toBe(false);
      });

      it('hasOriginIndex answers false for a unique uniq_payout_record_origin index with its key fields swapped', async () => {
        await harness.buildIndex(
          { origin_id: 1, origin_collection: 1 },
          { name: ORIGIN_INDEX, unique: true },
        );
        await expect(port.hasOriginIndex()).resolves.toBe(false);
      });

      it('hasOriginIndex answers false for a unique index on the origin key under another name', async () => {
        await harness.buildIndex(ORIGIN_KEY, {
          name: 'origin_under_another_name',
          unique: true,
        });
        await expect(port.hasOriginIndex()).resolves.toBe(false);
      });

      it('hasOriginIndex answers true for the origin index the sync builds', async () => {
        await harness.buildIndex(ORIGIN_KEY, {
          name: ORIGIN_INDEX,
          unique: true,
        });
        await expect(port.hasOriginIndex()).resolves.toBe(true);
      });

      it('hasOriginIndex propagates a refused index read', async () => {
        const error = await rejection(() =>
          harness.brokenPort().hasOriginIndex(),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('findSourceId', () => {
      it('findSourceId answers the stored _id of the conversion with that referral bonus payout key', async () => {
        await harness.seed({
          conversions: [
            conversionRow(OTHER_CONVERSION, {
              referral_bonus_payout_key: 'rb-other',
              quest_payout_key: 'rb-wanted',
            }),
            conversionRow(CONVERSION, {
              referral_bonus_payout_key: 'rb-wanted',
            }),
          ],
        });
        const id = await port.findSourceId(
          'conversions',
          { referral_bonus_payout_key: 'rb-wanted' },
          none,
        );
        expect(sameId(id, CONVERSION)).toBe(true);
      });

      it('findSourceId answers the stored _id of the conversion with that quest payout key', async () => {
        await harness.seed({
          conversions: [
            conversionRow(OTHER_CONVERSION, {
              referral_bonus_payout_key: 'qp-wanted',
            }),
            conversionRow(CONVERSION, { quest_payout_key: 'qp-wanted' }),
          ],
        });
        const id = await port.findSourceId(
          'conversions',
          { quest_payout_key: 'qp-wanted' },
          none,
        );
        expect(sameId(id, CONVERSION)).toBe(true);
      });

      it('findSourceId reads the collection of the origin it is given', async () => {
        await harness.seed({
          conversions: [
            conversionRow(OTHER_CONVERSION, { quest_payout_key: 'qp-shared' }),
          ],
          walletadjustments: [
            walletRow(ADJUSTMENT, { quest_payout_key: 'qp-shared' }),
          ],
        });
        const id = await port.findSourceId(
          'walletadjustments',
          { quest_payout_key: 'qp-shared' },
          none,
        );
        expect(sameId(id, ADJUSTMENT)).toBe(true);
      });

      it('findSourceId answers undefined when no row has the key', async () => {
        await harness.seed({
          conversions: [
            conversionRow(CONVERSION, { referral_bonus_payout_key: 'rb-a' }),
          ],
        });
        await expect(
          port.findSourceId(
            'conversions',
            { referral_bonus_payout_key: 'rb-b' },
            none,
          ),
        ).resolves.toBeUndefined();
      });

      it('findSourceId propagates a refused read', async () => {
        const error = await rejection(() =>
          harness
            .brokenPort()
            .findSourceId(
              'conversions',
              { referral_bonus_payout_key: 'rb-a' },
              none,
            ),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('findRecord', () => {
      it('findRecord answers the record of that origin with every stored field', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION, {
          amount: decimal('97.87'),
          origin_key: 'rb-key-c1',
        });
        await harness.seed({
          payout_records: [
            recordRow(DECOY_RECORD, 'walletadjustments', CONVERSION),
            target,
            recordRow(SECOND_DECOY_RECORD, 'conversions', OTHER_CONVERSION),
          ],
        });
        const found = await port.findRecord(
          { origin_collection: 'conversions', origin_id: CONVERSION },
          none,
        );
        expectPlainRow(found);
        expect(found).toStrictEqual(target);
        expect(amountText(found?.amount)).toBe('97.87');
      });

      it('findRecord answers undefined for an origin id stored as its hex text', async () => {
        await harness.seed({
          payout_records: [
            recordRow(RECORD, 'conversions', CONVERSION.toHexString()),
          ],
        });
        await expect(
          port.findRecord(
            { origin_collection: 'conversions', origin_id: CONVERSION },
            none,
          ),
        ).resolves.toBeUndefined();
      });

      it('findRecord answers undefined when the origin has no record', async () => {
        await harness.seed({
          payout_records: [
            recordRow(DECOY_RECORD, 'walletadjustments', CONVERSION),
          ],
        });
        await expect(
          port.findRecord(
            { origin_collection: 'conversions', origin_id: CONVERSION },
            none,
          ),
        ).resolves.toBeUndefined();
      });

      it('findRecord propagates a refused read', async () => {
        const error = await rejection(() =>
          harness
            .brokenPort()
            .findRecord(
              { origin_collection: 'conversions', origin_id: CONVERSION },
              none,
            ),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('findSourceRow', () => {
      it('findSourceRow answers a conversion with only the conversion mapping fields it holds', async () => {
        const target = conversionRow(CONVERSION, {
          quest_payout_key: 'qp-c1',
          reward_idempotency_key: 'reward-c1',
        });
        await harness.seed({
          conversions: [
            target,
            conversionRow(OTHER_CONVERSION, { payout: 1.5 }),
          ],
        });
        const row = await port.findSourceRow('conversions', CONVERSION, none);
        expectPlainRow(row);
        expect(row).toStrictEqual(
          projected(target, PAYOUT_CONVERSION_PROJECTION),
        );
        expect(row).not.toHaveProperty('amount_total');
        expect(row).not.toHaveProperty('admin_note');
      });

      it('findSourceRow keeps every field the payout mapping reads, by a list of its own', async () => {
        const conversion = conversionRow(CONVERSION, {
          quest_payout_key: 'qp-c1',
          reward_idempotency_key: 'reward-c1',
        });
        const wallet = walletRow(ADJUSTMENT);
        await harness.seed({
          conversions: [conversion],
          walletadjustments: [wallet],
        });

        const fromConversion = await port.findSourceRow(
          'conversions',
          CONVERSION,
          none,
        );
        const fromWallet = await port.findSourceRow(
          'walletadjustments',
          ADJUSTMENT,
          none,
        );

        expect(Object.keys(fromConversion ?? {}).sort()).toStrictEqual(
          CONVERSION_MAPPING_FIELDS,
        );
        expect(fromConversion?.provider_account).toBe('referral');
        expect(Object.keys(fromWallet ?? {}).sort()).toStrictEqual(
          WALLET_MAPPING_FIELDS,
        );
      });

      it('findSourceRow answers a wallet adjustment with only the wallet mapping fields it holds', async () => {
        const target = walletRow(ADJUSTMENT, {
          offer_name: 'referral_bonus_conversion',
        });
        await harness.seed({ walletadjustments: [target] });
        const row = await port.findSourceRow(
          'walletadjustments',
          ADJUSTMENT,
          none,
        );
        expectPlainRow(row);
        expect(row).toStrictEqual(projected(target, PAYOUT_WALLET_PROJECTION));
        expect(row).not.toHaveProperty('offer_name');
        expect(row).not.toHaveProperty('reason');
      });

      it('findSourceRow reads the collection of the origin it is given', async () => {
        await harness.seed({
          conversions: [conversionRow(CONVERSION)],
          walletadjustments: [walletRow(CONVERSION, { amount: 3.25 })],
        });
        const row = await port.findSourceRow(
          'walletadjustments',
          CONVERSION,
          none,
        );
        expect(row).toStrictEqual(
          projected(
            walletRow(CONVERSION, { amount: 3.25 }),
            PAYOUT_WALLET_PROJECTION,
          ),
        );
      });

      it('findSourceRow answers undefined when the origin has no row with that id', async () => {
        await harness.seed({ conversions: [conversionRow(OTHER_CONVERSION)] });
        await expect(
          port.findSourceRow('conversions', CONVERSION, none),
        ).resolves.toBeUndefined();
      });

      it('findSourceRow propagates a refused read', async () => {
        const error = await rejection(() =>
          harness.brokenPort().findSourceRow('conversions', CONVERSION, none),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('insertRecord', () => {
      it('insertRecord stores the draft with both sync stamps and answers true', async () => {
        const decoy = recordRow(DECOY_RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [decoy] });
        const sent = draft(CONVERSION);

        await expect(port.insertRecord(sent, NOW, none)).resolves.toBe(true);

        const rows = await harness.stored('payout_records');
        const [stored] = recordOf(rows, 'conversions', CONVERSION);
        expect(stored._id).toBeInstanceOf(Types.ObjectId);
        const { _id: _ignored, ...fields } = stored;
        expect(fields).toStrictEqual({
          ...sent,
          first_synced_at: NOW,
          last_synced_at: NOW,
        });
        expect(amountText(stored.amount)).toBe('97.87');
        expect(rowWithId(rows, DECOY_RECORD)).toStrictEqual(decoy);
        expect(rows).toHaveLength(2);
      });

      it('insertRecord answers false and leaves a stored record of that origin as stored', async () => {
        const stored = recordRow(RECORD, 'conversions', CONVERSION, {
          status: 'approved',
          amount: decimal('50.25'),
        });
        await harness.seed({ payout_records: [stored] });

        await expect(
          port.insertRecord(draft(CONVERSION), NOW, none),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([stored]);
      });

      it('insertRecord stores a record when only a record of the other collection has that origin id', async () => {
        const other = recordRow(RECORD, 'walletadjustments', CONVERSION);
        await harness.seed({ payout_records: [other] });

        await expect(
          port.insertRecord(draft(CONVERSION), NOW, none),
        ).resolves.toBe(true);

        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(2);
        expect(recordOf(rows, 'conversions', CONVERSION)).toHaveLength(1);
        expect(rowWithId(rows, RECORD)).toStrictEqual(other);
      });

      it('insertRecord stores one record when the same draft is sent twice', async () => {
        await port.buildRecordIndexes();
        const sent = draft(CONVERSION);

        await expect(port.insertRecord(sent, NOW, none)).resolves.toBe(true);
        await expect(port.insertRecord(sent, LATER, none)).resolves.toBe(false);

        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(1);
        expect(rows[0].first_synced_at).toEqual(NOW);
        expect(rows[0].last_synced_at).toEqual(NOW);
      });

      it('insertRecord stores one record when two transactions insert one origin at once', async () => {
        await port.buildRecordIndexes();
        const race = await raceInRuns(
          harness.transactions(),
          (tx) => port.insertRecord(draft(CONVERSION), NOW, { tx }),
          (tx) =>
            port.insertRecord(
              draft(CONVERSION, { amount: decimal('1.01') }),
              LATER,
              { tx },
            ),
        );

        expect(race.firstAnswer).toBe(true);
        expect(race.secondAnswer).toBe(false);
        expect(race.secondAttempts).toBeGreaterThanOrEqual(2);
        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(1);
        expect(amountText(rows[0].amount)).toBe('97.87');
        expect(rows[0].first_synced_at).toEqual(NOW);
      });

      it('insertRecord stores every money vector amount exactly, to the minor unit', async () => {
        const vectors = moneyVectors();
        expect(vectors.length).toBeGreaterThan(20);
        for (const [index, vector] of vectors.entries()) {
          const origin = oid(0x500 + index);
          await port.insertRecord(
            draft(origin, { amount: decimal(vector.input) }),
            NOW,
            none,
          );
          const found = await port.findRecord(
            { origin_collection: 'conversions', origin_id: origin },
            none,
          );
          const text = amountText(found?.amount);
          expect({ group: vector.group, stored: text }).toEqual({
            group: vector.group,
            stored: vector.input,
          });
          // The source stores the amount as a double that prints as the
          // vector's input: the rule's minor units of the stored decimal are
          // the vector's.
          expect({
            input: vector.input,
            minor: cutMoneyToMinor(Number(text)) + 0,
          }).toEqual({ input: vector.input, minor: vector.minor });
        }
        expect(await harness.stored('payout_records')).toHaveLength(
          vectors.length,
        );
      });

      it('insertRecord propagates a refused write', async () => {
        const error = await rejection(() =>
          harness.brokenPort().insertRecord(draft(CONVERSION), NOW, none),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('moveRecordStatus', () => {
      const origin = {
        origin_collection: 'conversions',
        origin_id: CONVERSION,
      };

      it('moveRecordStatus sets the status and last_synced_at of the record holding the from status, and answers true', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        const sameIdOtherCollection = recordRow(
          DECOY_RECORD,
          'walletadjustments',
          CONVERSION,
        );
        const otherId = recordRow(
          SECOND_DECOY_RECORD,
          'conversions',
          OTHER_CONVERSION,
        );
        await harness.seed({
          payout_records: [target, sameIdOtherCollection, otherId],
        });

        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        ).resolves.toBe(true);

        const rows = await harness.stored('payout_records');
        expect(rowWithId(rows, RECORD)).toStrictEqual({
          ...target,
          status: 'approved',
          last_synced_at: NOW,
        });
        expect(rowWithId(rows, DECOY_RECORD)).toStrictEqual(
          sameIdOtherCollection,
        );
        expect(rowWithId(rows, SECOND_DECOY_RECORD)).toStrictEqual(otherId);
      });

      it('moveRecordStatus answers false and writes nothing when the record holds another status', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION, {
          status: 'rejected',
        });
        const decoy = recordRow(DECOY_RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [target, decoy] });

        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          target,
          decoy,
        ]);
      });

      it('moveRecordStatus answers false and writes nothing when only a record of another origin collection holds that id', async () => {
        const sameIdOtherCollection = recordRow(
          DECOY_RECORD,
          'walletadjustments',
          CONVERSION,
        );
        await harness.seed({ payout_records: [sameIdOtherCollection] });

        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          sameIdOtherCollection,
        ]);
      });

      it('moveRecordStatus answers false for an origin with no record', async () => {
        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        ).resolves.toBe(false);
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });

      it('moveRecordStatus moves once when the same move is sent twice', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        await harness.seed({ payout_records: [target] });

        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        ).resolves.toBe(true);
        await expect(
          port.moveRecordStatus(origin, 'pending', 'approved', LATER, none),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          { ...target, status: 'approved', last_synced_at: NOW },
        ]);
      });

      it('moveRecordStatus moves once when two transactions move one record from the same status at once', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        await harness.seed({ payout_records: [target] });

        const race = await raceInRuns(
          harness.transactions(),
          (tx) =>
            port.moveRecordStatus(origin, 'pending', 'approved', NOW, { tx }),
          (tx) =>
            port.moveRecordStatus(origin, 'pending', 'rejected', LATER, { tx }),
        );

        expect(race.firstAnswer).toBe(true);
        expect(race.secondAnswer).toBe(false);
        expect(race.secondAttempts).toBeGreaterThanOrEqual(2);
        expect(await harness.stored('payout_records')).toStrictEqual([
          { ...target, status: 'approved', last_synced_at: NOW },
        ]);
      });

      it('moveRecordStatus propagates a refused write', async () => {
        const error = await rejection(() =>
          harness
            .brokenPort()
            .moveRecordStatus(origin, 'pending', 'approved', NOW, none),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('moveRecordKind', () => {
      const origin = {
        origin_collection: 'conversions',
        origin_id: CONVERSION,
      };

      it('moveRecordKind sets the kind and last_synced_at of the record holding the from kind, and answers true', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        const sameIdOtherCollection = recordRow(
          DECOY_RECORD,
          'walletadjustments',
          CONVERSION,
        );
        const otherId = recordRow(
          SECOND_DECOY_RECORD,
          'conversions',
          OTHER_CONVERSION,
        );
        await harness.seed({
          payout_records: [target, sameIdOtherCollection, otherId],
        });

        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            NOW,
            none,
          ),
        ).resolves.toBe(true);

        const rows = await harness.stored('payout_records');
        expect(rowWithId(rows, RECORD)).toStrictEqual({
          ...target,
          kind: 'quest_rank_prize',
          last_synced_at: NOW,
        });
        expect(rowWithId(rows, DECOY_RECORD)).toStrictEqual(
          sameIdOtherCollection,
        );
        expect(rowWithId(rows, SECOND_DECOY_RECORD)).toStrictEqual(otherId);
      });

      it('moveRecordKind answers false and writes nothing when the record holds another kind', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION, {
          kind: 'legacy_reward',
        });
        const decoy = recordRow(DECOY_RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [target, decoy] });

        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            NOW,
            none,
          ),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          target,
          decoy,
        ]);
      });

      it('moveRecordKind answers false and writes nothing when only a record of another origin collection holds that id', async () => {
        const sameIdOtherCollection = recordRow(
          DECOY_RECORD,
          'walletadjustments',
          CONVERSION,
        );
        await harness.seed({ payout_records: [sameIdOtherCollection] });

        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            NOW,
            none,
          ),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          sameIdOtherCollection,
        ]);
      });

      it('moveRecordKind answers false for an origin with no record', async () => {
        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            NOW,
            none,
          ),
        ).resolves.toBe(false);
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });

      it('moveRecordKind moves once when the same move is sent twice', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        await harness.seed({ payout_records: [target] });

        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            NOW,
            none,
          ),
        ).resolves.toBe(true);
        await expect(
          port.moveRecordKind(
            origin,
            'create_reward',
            'quest_rank_prize',
            LATER,
            none,
          ),
        ).resolves.toBe(false);

        expect(await harness.stored('payout_records')).toStrictEqual([
          { ...target, kind: 'quest_rank_prize', last_synced_at: NOW },
        ]);
      });

      it('moveRecordKind moves once when two transactions move one record from the same kind at once', async () => {
        const target = recordRow(RECORD, 'conversions', CONVERSION);
        await harness.seed({ payout_records: [target] });

        const race = await raceInRuns(
          harness.transactions(),
          (tx) =>
            port.moveRecordKind(
              origin,
              'create_reward',
              'quest_rank_prize',
              NOW,
              { tx },
            ),
          (tx) =>
            port.moveRecordKind(
              origin,
              'create_reward',
              'legacy_reward',
              LATER,
              { tx },
            ),
        );

        expect(race.firstAnswer).toBe(true);
        expect(race.secondAnswer).toBe(false);
        expect(race.secondAttempts).toBeGreaterThanOrEqual(2);
        expect(await harness.stored('payout_records')).toStrictEqual([
          { ...target, kind: 'quest_rank_prize', last_synced_at: NOW },
        ]);
      });

      it('moveRecordKind propagates a refused write', async () => {
        const error = await rejection(() =>
          harness
            .brokenPort()
            .moveRecordKind(
              origin,
              'create_reward',
              'quest_rank_prize',
              NOW,
              none,
            ),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('transaction scope', () => {
      const moved = {
        origin_collection: 'conversions' as const,
        origin_id: OTHER_CONVERSION,
      };

      it('a run that fails after an insert, a status move and a kind move commits none of them', async () => {
        const kept = recordRow(RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [kept] });
        const failure = new Error('the money write after the record failed');
        const seen: unknown[] = [];

        const error = await rejection(() =>
          harness.transactions().run(async (tx) => {
            seen.push(await port.insertRecord(draft(CONVERSION), NOW, { tx }));
            seen.push(
              await port.moveRecordStatus(moved, 'pending', 'approved', NOW, {
                tx,
              }),
            );
            seen.push(
              await port.moveRecordKind(
                moved,
                'create_reward',
                'quest_rank_prize',
                NOW,
                { tx },
              ),
            );
            const inside = await port.findRecord(
              { origin_collection: 'conversions', origin_id: OTHER_CONVERSION },
              { tx },
            );
            seen.push(inside?.status, inside?.kind);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(seen).toEqual([
          true,
          true,
          true,
          'approved',
          'quest_rank_prize',
        ]);
        expect(await harness.stored('payout_records')).toStrictEqual([kept]);
      });

      it('writes made with a token commit with their run', async () => {
        const kept = recordRow(RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [kept] });

        await harness.transactions().run(async (tx) => {
          await port.insertRecord(draft(CONVERSION), NOW, { tx });
          await port.moveRecordStatus(moved, 'pending', 'approved', NOW, {
            tx,
          });
          await port.moveRecordKind(
            moved,
            'create_reward',
            'quest_rank_prize',
            NOW,
            { tx },
          );
        });

        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(2);
        expect(recordOf(rows, 'conversions', CONVERSION)).toHaveLength(1);
        expect(rowWithId(rows, RECORD)).toStrictEqual({
          ...kept,
          status: 'approved',
          kind: 'quest_rank_prize',
          last_synced_at: NOW,
        });
      });

      it('reads with a token see their run’s own insert, reads outside it do not until it commits', async () => {
        const origin = {
          origin_collection: 'conversions' as const,
          origin_id: CONVERSION,
        };
        const seen = await harness.transactions().run(async (tx) => {
          await port.insertRecord(draft(CONVERSION), NOW, { tx });
          return {
            inside: (await port.findRecord(origin, { tx }))?.status,
            outside: await port.findRecord(origin, none),
          };
        });

        expect(seen).toEqual({ inside: 'pending', outside: undefined });
        expect((await port.findRecord(origin, none))?.status).toBe('pending');
      });

      it('a run reads a commit made after it began but before its first read', async () => {
        const target = recordRow(RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [target] });
        let began!: () => void;
        const runBegan = new Promise<void>((resolve) => (began = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));

        const run = harness.transactions().run(async (tx) => {
          began();
          await released;
          return (await port.findRecord(moved, { tx }))?.status;
        });
        await runBegan;
        await port.moveRecordStatus(moved, 'pending', 'approved', NOW, null);
        release();

        await expect(run).resolves.toBe('approved');
      });

      it('a run does not read a commit made after its first read', async () => {
        const target = recordRow(RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [target] });
        let firstRead!: () => void;
        const readOnce = new Promise<void>((resolve) => (firstRead = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));

        const run = harness.transactions().run(async (tx) => {
          const before = (await port.findRecord(moved, { tx }))?.status;
          firstRead();
          await released;
          return [before, (await port.findRecord(moved, { tx }))?.status];
        });
        await readOnce;
        await port.moveRecordStatus(moved, 'pending', 'approved', NOW, null);
        release();

        await expect(run).resolves.toEqual(['pending', 'pending']);
        expect((await port.findRecord(moved, none))?.status).toBe('approved');
      });

      it('a write outside a run that meets the run’s staged origin waits for it, then fails as a duplicate', async () => {
        await port.buildRecordIndexes();
        let outside: Promise<unknown> | undefined;

        await harness.transactions().run(async (tx) => {
          await port.insertRecord(draft(CONVERSION), NOW, { tx });
          outside = harness
            .seed({
              payout_records: [
                recordRow(DECOY_RECORD, 'conversions', CONVERSION),
              ],
            })
            .then(
              () => 'stored',
              (error: unknown) => error,
            );
          await new Promise((resolve) => setTimeout(resolve, 200));
        });

        expect(((await outside) as { code?: unknown }).code).toBe(11000);
        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(1);
        expect(rows[0].first_synced_at).toEqual(NOW);
      });

      it('a token kept after its run is refused before anything is written', async () => {
        let kept: TransactionToken | undefined;
        await harness.transactions().run(async (tx) => {
          kept = tx;
        });

        const error = await rejection(() =>
          port.insertRecord(draft(CONVERSION), NOW, { tx: kept! }),
        );

        expect(error).toBeInstanceOf(TypeError);
        expect((error as Error).message).toBe(
          'not a MongoDB transaction token',
        );
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });

      it('a write on an idle session lands at once', async () => {
        const session = await harness.startSession();
        try {
          await expect(
            port.insertRecord(draft(CONVERSION), NOW, {
              tx: null,
              idleSession: session,
            }),
          ).resolves.toBe(true);
          expect(
            recordOf(
              await harness.stored('payout_records'),
              'conversions',
              CONVERSION,
            ),
          ).toHaveLength(1);
        } finally {
          await session.endSession();
        }
      });

      it('each write sends its idle session: on an ended one it is refused and nothing is written', async () => {
        const target = recordRow(RECORD, 'conversions', OTHER_CONVERSION);
        await harness.seed({ payout_records: [target] });
        const session = await harness.startSession();
        await session.endSession();
        const ended: PayoutRecordScope = { tx: null, idleSession: session };

        const errors = [
          await rejection(() =>
            port.insertRecord(draft(CONVERSION), NOW, ended),
          ),
          await rejection(() =>
            port.moveRecordStatus(moved, 'pending', 'approved', NOW, ended),
          ),
          await rejection(() =>
            port.moveRecordKind(
              moved,
              'create_reward',
              'quest_rank_prize',
              NOW,
              ended,
            ),
          ),
        ];

        expect(errors.map((error) => (error as Error).name)).toEqual([
          'MongoExpiredSessionError',
          'MongoExpiredSessionError',
          'MongoExpiredSessionError',
        ]);
        expect(await harness.stored('payout_records')).toStrictEqual([target]);
      });

      it('a run whose work throws a plain error labelled transient runs once and rejects with it', async () => {
        const failure = Object.assign(new Error('not a driver error'), {
          errorLabels: ['TransientTransactionError'],
        });
        let attempts = 0;

        const error = await rejection(() =>
          harness.transactions().run(async (tx) => {
            attempts += 1;
            await port.insertRecord(draft(CONVERSION), NOW, { tx });
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(attempts).toBe(1);
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });

      it('a race whose second run cannot start rejects with that error once its first run has aborted, committing nothing', async () => {
        const real = harness.transactions();
        const cannotStart = new Error('the second session could not start');
        let runs = 0;
        let firstSettled = false;
        const secondFails = {
          run: <T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> => {
            runs += 1;
            if (runs === 2) return Promise.reject(cannotStart);
            return real.run(fn).finally(() => {
              firstSettled = true;
            });
          },
        } as TransactionPort;

        const error = await rejection(() =>
          raceInRuns(
            secondFails,
            (tx) => port.insertRecord(draft(CONVERSION), NOW, { tx }),
            (tx) => port.insertRecord(draft(CONVERSION), LATER, { tx }),
          ),
        );

        expect(error).toBe(cannotStart);
        expect(firstSettled).toBe(true);
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });
    });

    describe('page reads', () => {
      it('pageRecords answers records by ascending _id, every stored field, up to the limit, after the given _id', async () => {
        const first = recordRow(oid(0xb1), 'conversions', oid(0xf1));
        const second = recordRow(oid(0xb2), 'conversions', oid(0xf2));
        const third = recordRow(oid(0xb3), 'walletadjustments', oid(0xf3));
        await harness.seed({ payout_records: [third, first, second] });

        const page = await port.pageRecords(undefined, 2);
        expectPlainRow(page);
        expect(page).toStrictEqual([first, second]);
        await expect(port.pageRecords(oid(0xb2), 2)).resolves.toStrictEqual([
          third,
        ]);
        await expect(port.pageRecords(oid(0xb3), 2)).resolves.toStrictEqual([]);
      });

      it('pagePayoutConversions answers only payout conversions, with the mapping fields, by ascending _id', async () => {
        const referral = conversionRow(oid(0xc5));
        const questName = conversionRow(oid(0xc3), {
          offer_name: 'reward_conversion_quest',
        });
        const questFlag = conversionRow(oid(0xc4), {
          offer_name: 'Synthetic Shop',
          quest_synthetic_reward: true,
        });
        const shop = conversionRow(oid(0xc6), {
          offer_name: 'Synthetic Shop',
          quest_synthetic_reward: false,
        });
        const nearName = conversionRow(oid(0xc7), {
          offer_name: 'referral_bonus',
        });
        await harness.seed({
          conversions: [shop, referral, nearName, questFlag, questName],
        });

        const page = await port.pagePayoutConversions(undefined, 2);
        expectPlainRow(page);
        expect(page).toStrictEqual(
          [questName, questFlag].map((row) =>
            projected(row, PAYOUT_CONVERSION_PROJECTION),
          ),
        );
        await expect(
          port.pagePayoutConversions(oid(0xc4), 2),
        ).resolves.toStrictEqual([
          projected(referral, PAYOUT_CONVERSION_PROJECTION),
        ]);
      });

      it('pageWalletAdjustments answers every wallet adjustment with the wallet fields, by ascending _id', async () => {
        const credit = walletRow(oid(0xd3));
        const debit = walletRow(oid(0xd2), { type: 'debit', amount: 7.5 });
        const other = walletRow(oid(0xd4), {
          user_id: OTHER_MEMBER,
          reward_kind: 'giveaway',
        });
        await harness.seed({ walletadjustments: [other, credit, debit] });

        const page = await port.pageWalletAdjustments(undefined, 2);
        expectPlainRow(page);
        expect(page).toStrictEqual(
          [debit, credit].map((row) =>
            projected(row, PAYOUT_WALLET_PROJECTION),
          ),
        );
        await expect(
          port.pageWalletAdjustments(oid(0xd3), 2),
        ).resolves.toStrictEqual([projected(other, PAYOUT_WALLET_PROJECTION)]);
      });

      it('each page read answers no rows for a limit of 0', async () => {
        await harness.seed({
          payout_records: [recordRow(RECORD, 'conversions', CONVERSION)],
          conversions: [conversionRow(CONVERSION)],
          walletadjustments: [walletRow(ADJUSTMENT)],
        });

        await expect(port.pageRecords(undefined, 0)).resolves.toStrictEqual([]);
        await expect(
          port.pagePayoutConversions(undefined, 0),
        ).resolves.toStrictEqual([]);
        await expect(
          port.pageWalletAdjustments(undefined, 0),
        ).resolves.toStrictEqual([]);
      });

      it('each page read propagates a refused read', async () => {
        const broken = harness.brokenPort();
        for (const read of [
          () => broken.pageRecords(undefined, 2),
          () => broken.pagePayoutConversions(undefined, 2),
          () => broken.pageWalletAdjustments(undefined, 2),
        ]) {
          expect(harness.isRefusal(await rejection(read))).toBe(true);
        }
      });
    });

    describe('buildRecordIndexes', () => {
      it('buildRecordIndexes builds the unique origin index, then the member, type and time index', async () => {
        await port.buildRecordIndexes();
        await expect(harness.indexes()).resolves.toEqual([
          { name: ORIGIN_INDEX, key: ORIGIN_KEY, unique: true },
          { name: MEMBER_INDEX, key: MEMBER_KEY },
        ]);
      });

      it('buildRecordIndexes succeeds again when both indexes are there', async () => {
        await port.buildRecordIndexes();
        await expect(port.buildRecordIndexes()).resolves.toBeUndefined();
        await expect(harness.indexes()).resolves.toEqual([
          { name: ORIGIN_INDEX, key: ORIGIN_KEY, unique: true },
          { name: MEMBER_INDEX, key: MEMBER_KEY },
        ]);
      });

      it('with the origin index built, the store refuses a second record of one origin', async () => {
        await port.buildRecordIndexes();
        await harness.seed({
          payout_records: [recordRow(RECORD, 'conversions', CONVERSION)],
        });
        const error = await rejection(() =>
          harness.seed({
            payout_records: [
              recordRow(DECOY_RECORD, 'conversions', CONVERSION),
            ],
          }),
        );
        expect((error as { code?: unknown }).code).toBe(11000);
      });

      it('a unique index on the origin key under another name also refuses a second record of one origin', async () => {
        await harness.buildIndex(ORIGIN_KEY, {
          name: 'origin_unique_other_name',
          unique: true,
        });
        await harness.seed({
          payout_records: [recordRow(RECORD, 'conversions', CONVERSION)],
        });
        const error = await rejection(() =>
          harness.seed({
            payout_records: [
              recordRow(DECOY_RECORD, 'conversions', CONVERSION),
            ],
          }),
        );
        expect((error as { code?: unknown }).code).toBe(11000);
      });

      it('a non-unique index under the origin index name refuses nothing', async () => {
        await harness.buildIndex(ORIGIN_KEY, { name: ORIGIN_INDEX });
        const first = recordRow(RECORD, 'conversions', CONVERSION);
        const second = recordRow(DECOY_RECORD, 'conversions', CONVERSION);

        await harness.seed({ payout_records: [first] });
        await harness.seed({ payout_records: [second] });

        expect(await harness.stored('payout_records')).toStrictEqual([
          first,
          second,
        ]);
      });

      it('buildRecordIndexes propagates a refused origin index build and does not build the second index', async () => {
        // The origin index's name, built earlier without `unique`.
        await harness.buildIndex(ORIGIN_KEY, { name: ORIGIN_INDEX });

        const error = await rejection(() => port.buildRecordIndexes());

        expect(harness.isIndexConflict(error)).toBe(true);
        await expect(harness.indexes()).resolves.toEqual([
          { name: ORIGIN_INDEX, key: ORIGIN_KEY },
        ]);
      });

      it('buildRecordIndexes refuses to build the origin index over two records of one origin', async () => {
        await harness.seed({
          payout_records: [
            recordRow(RECORD, 'conversions', CONVERSION),
            recordRow(DECOY_RECORD, 'conversions', CONVERSION),
          ],
        });

        const error = await rejection(() => port.buildRecordIndexes());

        expect((error as { code?: unknown }).code).toBe(11000);
        await expect(harness.indexes()).resolves.toEqual([]);
      });

      it('buildRecordIndexes propagates a refused index build', async () => {
        const error = await rejection(() =>
          harness.brokenPort().buildRecordIndexes(),
        );
        expect(harness.isRefusal(error)).toBe(true);
      });
    });

    describe('the helpers on this port', () => {
      const ENV = { PAYOUT_RECORD_DUAL_WRITE_ENABLED: '1' };
      const wallet = {
        origin: 'walletadjustments' as const,
        match: { _id: ADJUSTMENT },
      };
      const writer = () => ({
        startSession: () => harness.startSession(),
        db: harness.db(),
        ref: wallet,
        originId: ADJUSTMENT,
      });

      it('resolvePayoutRecordDualWrite turns apply on only once the origin index is built', async () => {
        await expect(
          resolvePayoutRecordDualWrite(harness.db(), ENV),
        ).resolves.toBe('off');
        await port.buildRecordIndexes();
        await expect(
          resolvePayoutRecordDualWrite(harness.db(), ENV),
        ).resolves.toBe('apply');
      });

      it('recordPayoutSource in a writer transaction that then fails leaves no record', async () => {
        await harness.seed({ walletadjustments: [walletRow(ADJUSTMENT)] });
        await port.buildRecordIndexes();
        const failure = new Error(
          'the wallet adjustment failed after its record',
        );
        const seen: unknown[] = [];

        const error = await rejection(() =>
          recordInWriterTransaction(writer(), NOW, { seen, thenFail: failure }),
        );

        expect(error).toBe(failure);
        expect(seen).toHaveLength(2);
        expect(seen[0]).toEqual({ outcome: 'insert', written: true });
        expect(seen[1]).toMatchObject({
          kind: 'wallet_prize',
          origin_collection: 'walletadjustments',
          first_synced_at: NOW,
        });
        expect(await harness.stored('payout_records')).toStrictEqual([]);
      });

      it('recordPayoutSource in a writer transaction finds a source the transaction wrote, by its payout key, and the failure leaves neither', async () => {
        const decoy = conversionRow(OTHER_CONVERSION);
        await harness.seed({ conversions: [decoy] });
        await port.buildRecordIndexes();
        const source = conversionRow(CONVERSION, {
          referral_bonus_payout_key: 'rb-staged',
        });
        const failure = new Error('the reward failed after its record');
        const seen: unknown[] = [];

        const error = await rejection(() =>
          recordInWriterTransaction(
            {
              startSession: () => harness.startSession(),
              db: harness.db(),
              ref: {
                origin: 'conversions',
                match: { referral_bonus_payout_key: 'rb-staged' },
              },
              originId: CONVERSION,
              stage: (session) =>
                harness.stageSource(session, 'conversions', source),
            },
            NOW,
            { seen, thenFail: failure },
          ),
        );

        expect(error).toBe(failure);
        expect(seen).toHaveLength(2);
        expect(seen[0]).toEqual({ outcome: 'insert', written: true });
        expect(seen[1]).toMatchObject({
          origin_collection: 'conversions',
          first_synced_at: NOW,
        });
        expect(sameId((seen[1] as Row).origin_id, CONVERSION)).toBe(true);
        expect(await harness.stored('payout_records')).toStrictEqual([]);
        expect(await harness.stored('conversions')).toStrictEqual([decoy]);
      });

      // One move per case: a move sent outside the writer's transaction
      // after the other move staged a write on the record would wait for
      // that transaction on MongoDB, and the case would hang, not fail.
      it.each([
        {
          field: 'status',
          stored: { status: 'pending', kind: 'wallet_prize' },
          inside: { status: 'approved', kind: 'wallet_prize' },
        },
        {
          field: 'kind',
          stored: { status: 'approved', kind: 'create_reward' },
          inside: { status: 'approved', kind: 'wallet_prize' },
        },
      ])(
        'recordPayoutSource in a writer transaction that then fails leaves a record whose $field it moved as it was',
        async ({ stored: fields, inside }) => {
          const stored = recordRow(RECORD, 'walletadjustments', ADJUSTMENT, {
            amount: decimal('120.5'),
            ...fields,
          });
          await harness.seed({
            walletadjustments: [walletRow(ADJUSTMENT)],
            payout_records: [stored],
          });
          await port.buildRecordIndexes();
          const failure = new Error(
            'the wallet adjustment failed after its move',
          );
          const seen: unknown[] = [];

          const error = await rejection(() =>
            recordInWriterTransaction(writer(), NOW, {
              seen,
              thenFail: failure,
            }),
          );

          expect(error).toBe(failure);
          expect(seen[0]).toEqual({ outcome: 'move', written: true });
          expect(seen[1]).toMatchObject({ ...inside, last_synced_at: NOW });
          expect(await harness.stored('payout_records')).toStrictEqual([
            stored,
          ]);
        },
      );

      it('recordPayoutSource records an admin-created synthetic reward with no quest payout key as create_reward', async () => {
        const reward = conversionRow(CONVERSION, {
          offer_name: 'Synthetic Shop',
          quest_synthetic_reward: true,
          provider_account: 'admin-reward',
          conversion_status: 'approved',
        });
        await harness.seed({ conversions: [reward] });
        await port.buildRecordIndexes();

        await expect(
          recordPayoutSource(
            harness.db(),
            { origin: 'conversions', match: { _id: CONVERSION } },
            { mode: 'apply', now: NOW },
          ),
        ).resolves.toEqual({ outcome: 'insert', written: true });

        const [record] = await harness.stored('payout_records');
        expect(record).toMatchObject({
          record_type: 'payout_point_cash',
          kind: 'create_reward',
          origin_collection: 'conversions',
        });
      });

      it('recordPayoutSource in a writer transaction commits its record with the transaction', async () => {
        await harness.seed({ walletadjustments: [walletRow(ADJUSTMENT)] });
        await port.buildRecordIndexes();

        const result = await recordInWriterTransaction(writer(), NOW);

        expect(result).toEqual({ outcome: 'insert', written: true });
        const [stored] = await harness.stored('payout_records');
        expect(stored).toMatchObject({
          kind: 'wallet_prize',
          status: 'approved',
          origin_collection: 'walletadjustments',
          first_synced_at: NOW,
        });
        expect(sameId(stored.origin_id, ADJUSTMENT)).toBe(true);
        expect(amountText(stored.amount)).toBe('120.5');
      });

      it('recordPayoutSource for one source twice records it once', async () => {
        await harness.seed({ walletadjustments: [walletRow(ADJUSTMENT)] });
        await port.buildRecordIndexes();

        await expect(
          recordPayoutSource(harness.db(), wallet, { mode: 'apply', now: NOW }),
        ).resolves.toEqual({ outcome: 'insert', written: true });
        await expect(
          recordPayoutSource(harness.db(), wallet, {
            mode: 'apply',
            now: LATER,
          }),
        ).resolves.toEqual({ outcome: 'unchanged', written: false });

        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(1);
        expect(rows[0].last_synced_at).toEqual(NOW);
      });

      it('two writer transactions recording one source at once leave one record', async () => {
        await harness.seed({ walletadjustments: [walletRow(ADJUSTMENT)] });
        await port.buildRecordIndexes();
        const race = await raceRecordInWriterTransactions(writer(), NOW, LATER);

        expect(race.firstAnswer).toEqual({ outcome: 'insert', written: true });
        expect(race.secondAnswer).toEqual({
          outcome: 'unchanged',
          written: false,
        });
        expect(race.secondAttempts).toBeGreaterThanOrEqual(2);
        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(1);
        expect(rows[0].first_synced_at).toEqual(NOW);
      });

      it('syncPayoutRecords records every payout once, and a second apply writes nothing', async () => {
        await harness.seed({
          conversions: [
            conversionRow(CONVERSION),
            conversionRow(OTHER_CONVERSION, {
              offer_name: 'Synthetic Shop',
              quest_synthetic_reward: false,
            }),
          ],
          walletadjustments: [walletRow(ADJUSTMENT)],
        });

        const dry = await syncPayoutRecords(harness.db(), {
          apply: false,
          now: NOW,
        });
        expect(dry.plan.insert).toBe(2);
        expect(await harness.stored('payout_records')).toStrictEqual([]);

        const applied = await syncPayoutRecords(harness.db(), {
          apply: true,
          now: NOW,
        });
        expect(applied.written).toEqual({
          inserted: 2,
          statusUpdated: 0,
          kindChanged: 0,
        });
        expect(applied.parity).toBe('equal');
        await expect(port.hasOriginIndex()).resolves.toBe(true);

        const again = await syncPayoutRecords(harness.db(), {
          apply: true,
          now: LATER,
        });
        expect(again.written).toEqual({
          inserted: 0,
          statusUpdated: 0,
          kindChanged: 0,
        });
        expect(again.parity).toBe('equal');
        const rows = await harness.stored('payout_records');
        expect(rows).toHaveLength(2);
        expect(rows.map((row) => row.last_synced_at)).toEqual([NOW, NOW]);
      });

      it('syncPayoutRecords moves a record’s status and kind to its source’s', async () => {
        await harness.seed({
          conversions: [
            conversionRow(CONVERSION, {
              offer_name: 'reward_conversion_quest',
              quest_payout_key: 'qp-c1',
              conversion_status: 'approved',
            }),
          ],
          payout_records: [
            recordRow(RECORD, 'conversions', CONVERSION, {
              record_type: 'payout_point_cash',
              kind: 'create_reward',
              amount: decimal('97.87'),
              status: 'pending',
            }),
          ],
        });

        const applied = await syncPayoutRecords(harness.db(), {
          apply: true,
          now: NOW,
        });

        expect(applied.written).toEqual({
          inserted: 0,
          statusUpdated: 1,
          kindChanged: 1,
        });
        expect(applied.parity).toBe('equal');
        expect(await harness.stored('payout_records')).toStrictEqual([
          recordRow(RECORD, 'conversions', CONVERSION, {
            record_type: 'payout_point_cash',
            kind: 'quest_rank_prize',
            amount: decimal('97.87'),
            status: 'approved',
            last_synced_at: NOW,
          }),
        ]);
      });
    });
  });
}
