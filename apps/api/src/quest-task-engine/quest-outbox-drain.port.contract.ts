import mongoose, { Types } from 'mongoose';
import {
  doubleRewardLedgerKey,
  questTaskGrantIdentity,
} from 'src/ads/rewarded-ads-double';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestOutboxDrainPort } from './quest-outbox-drain.port';

/**
 * The behaviour every QuestOutboxDrainPort adapter keeps (#6403 Part 3c-1).
 * It runs on the real MongoDB adapter over a replica set
 * (`quest-outbox-drain.port.contract.mongo.spec.ts`) and over collection
 * stand-ins in CI (`quest-outbox-drain.port.contract.fake.spec.ts`).
 *
 * The drain pays quest points, so the claim cases are money cases: a due
 * row is claimed by one drain only, a held lease is not taken again before
 * it expires, a completion commits or rolls back with the run that made
 * it, and a stale token changes nothing.
 */

type Row = Record<string, unknown>;

const NOW = new Date('2026-07-17T05:00:00.000Z');
const EXPIRES = new Date(NOW.getTime() + 30_000);
const BEFORE = new Date(NOW.getTime() - 1);
const LATER = new Date(NOW.getTime() + 60_000);
const RETRY_AT = new Date(NOW.getTime() + 4_000);
const COMPLETED_AT = new Date(NOW.getTime() + 2_000);
const TOKEN = '00000000-0000-4000-8000-000000000001';
const OTHER_TOKEN = '00000000-0000-4000-8000-000000000002';
const TYPE = 'account_registration';
const MEMBER = new Types.ObjectId('0000000000000000000000a1');
const QUEST = '0000000000000000000000b1';
const TERMINAL = ['completed', 'ignored', 'quarantined'] as const;
const OPEN = ['processing', 'retryable'] as const;

export function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

function minutesAgo(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * 60_000);
}

/**
 * An outbox row as a writer stores it. Its payload holds an empty object,
 * which the award read off the hydrated document and the port keeps.
 */
export function outboxRow(n: number, extra: Row = {}): Row {
  return {
    _id: oid(n),
    source_type: TYPE,
    source_event_id: `account:${n}:created:v1`,
    aggregate_id: `aggregate-${n}`,
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: minutesAgo(90),
    payload: { user_id: `member-${n}`, referral: { context: {} } },
    status: 'pending',
    attempts: 0,
    available_at: minutesAgo(30),
    createdAt: minutesAgo(60 - n),
    ...extra,
  };
}

function ingestionRow(n: number, extra: Row = {}): Row {
  return {
    _id: oid(500 + n),
    source_type: TYPE,
    source_event_id: `account:${n}:created:v1`,
    status: 'processing',
    ...extra,
  };
}

/** The member's plain task award, and its double, as the ledger stores them. */
const IDENTITY = questTaskGrantIdentity(
  QUEST,
  'task_signup',
  MEMBER.toHexString(),
);
const AWARD_KEY = `${IDENTITY}:epoch:0`;
const DOUBLE_KEY = doubleRewardLedgerKey(IDENTITY);

function pointRows(reversed: boolean): Row[] {
  return [
    {
      _id: oid(301),
      user_id: MEMBER,
      point: 100,
      type: 'add',
      action: 'quest_task_v2',
      idempotency_key: AWARD_KEY,
    },
    ...(reversed
      ? [
          {
            _id: oid(302),
            user_id: MEMBER,
            point: 100,
            type: 'remove',
            action: 'quest_task_v2',
            idempotency_key: `${AWARD_KEY}:compensation`,
          },
        ]
      : []),
    {
      _id: oid(303),
      user_id: MEMBER,
      conversion_id: 0,
      point: 50,
      type: 'add',
      action: 'quest_task_ad_double',
      idempotency_key: DOUBLE_KEY,
    },
  ];
}

export interface QuestOutboxDrainHarness {
  port(): QuestOutboxDrainPort;
  /** The adapter over a store whose every read fails and every write is refused. */
  brokenPort(): QuestOutboxDrainPort;
  /** Whether `error` is what the broken store raises, not an error of the adapter's own. */
  isStoreFailure(error: unknown): boolean;
  reset(): Promise<void>;
  run<T>(work: (tx: TransactionToken) => Promise<T>): Promise<T>;
  /** Stores rows as given, without the schema's stamps, in `tx` when given. */
  insertOutbox(rows: Row[], tx?: TransactionToken): Promise<void>;
  /** Sets the lease token of outbox row `id` in the run of `tx`. */
  setLeaseToken(
    id: Types.ObjectId,
    token: string,
    tx: TransactionToken,
  ): Promise<void>;
  insertIngestions(rows: Row[], tx?: TransactionToken): Promise<void>;
  insertPoints(rows: Row[]): Promise<void>;
  /** Stored rows, sorted by `_id`, without `updatedAt` (the schema stamps it). */
  storedOutbox(): Promise<Row[]>;
  storedIngestions(): Promise<Row[]>;
  /** Stored ingestion rows as `storedIngestions` reads them, `updatedAt` kept. */
  storedIngestionsWithStamps(): Promise<Row[]>;
  storedPoints(): Promise<Row[]>;
  /**
   * The next ingestion insert-if-absent is refused by the store: with its
   * own duplicate-key error (`'duplicate'`) or another refusal (`'other'`).
   */
  refuseNextIngestionUpsert(kind: 'duplicate' | 'other'): void | Promise<void>;
  /** Optional capabilities/hooks for non-Mongo stores (defaulting to Mongo/Fake). */
  capabilities?: {
    /** True when the store treats explicit `available_at: null` differently from absent. */
    supportsExplicitNullAvailableAt?: boolean;
    /** True when `(source_type, source_event_id)` distinguishes BSON types like `7` vs `'7'`. */
    supportsBsonTypedSourceKey?: boolean;
    /** True when `insertIngestionRetryableIfAbsent` uses native timestamps rather than `mongoose.now`. */
    usesNativeUpdatedAt?: boolean;
    /** Custom verifier for the non-duplicate refusal error on `insertIngestionRetryableIfAbsent`. */
    isOtherRefusalError?: (error: unknown) => boolean;
  };
}

function withoutStamps(row: Row): Row {
  const copy = { ...row };
  delete copy.updatedAt;
  return copy;
}

function leasedBy(row: Row, token: string, extra: Row = {}): Row {
  return {
    ...row,
    status: 'leased',
    lease_token: token,
    lease_expires_at: EXPIRES,
    ...extra,
  };
}

function claimed(row: Row, token = TOKEN): Row {
  const next = leasedBy(row, token, {
    attempts: Number(row.attempts) + 1,
  });
  delete next.last_error;
  return next;
}

/** One row for every claim predicate, each meeting the others and failing that one. */
function claimDecoys(includeExplicitNull = true): Row[] {
  return [
    outboxRow(1, { status: 'completed', completed_at: minutesAgo(50) }),
    outboxRow(2, { status: 'quarantined' }),
    outboxRow(3, { available_at: LATER }),
    outboxRow(4, { status: 'retryable', available_at: LATER, attempts: 1 }),
    outboxRow(5, {
      status: 'leased',
      lease_token: 'held-by-another-drain',
      lease_expires_at: LATER,
      attempts: 1,
    }),
    outboxRow(6, {
      status: 'leased',
      lease_token: 'leased-without-an-expiry',
      attempts: 1,
    }),
    ...(includeExplicitNull
      ? [
          outboxRow(7, { available_at: null }),
          outboxRow(8, {
            status: 'retryable',
            available_at: null,
            attempts: 1,
          }),
        ]
      : []),
    outboxRow(9, {
      status: 'completed',
      lease_expires_at: minutesAgo(1),
      completed_at: minutesAgo(2),
    }),
  ];
}

function byId(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

function stripInserted(row: Row): Row {
  const copy = { ...row };
  delete copy._id;
  delete copy.__v;
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

export function describeQuestOutboxDrainPortContract(
  name: string,
  harness: () => QuestOutboxDrainHarness,
): void {
  describe(name, () => {
    beforeEach(async () => harness().reset());

    describe('claimNext', () => {
      it('claims the oldest due row past a decoy for every predicate, and the next claim the next row', async () => {
        const store = harness();
        const decoys = claimDecoys(
          store.capabilities?.supportsExplicitNullAvailableAt !== false,
        );
        // Creation order, _id order and insertion order disagree: only the
        // sort by createdAt picks the expected row first.
        const second = outboxRow(20, { createdAt: minutesAgo(5) });
        const first = outboxRow(19, {
          status: 'retryable',
          attempts: 2,
          last_error: 'the award was refused',
          createdAt: minutesAgo(10),
        });
        await store.insertOutbox([...decoys, second, first]);

        const row = await store.port().claimNext(TOKEN, NOW, EXPIRES);
        expectPlainRow(row);
        expect(withoutStamps(row as Row)).toStrictEqual(claimed(first));
        await expect(
          store.port().claimNext(OTHER_TOKEN, NOW, EXPIRES),
        ).resolves.toMatchObject({ _id: second._id, lease_token: OTHER_TOKEN });
        await expect(
          store.port().claimNext('a third drain', NOW, EXPIRES),
        ).resolves.toBeNull();

        expect(await store.storedOutbox()).toStrictEqual(
          byId([...decoys, claimed(first), claimed(second, OTHER_TOKEN)]),
        );
      });

      it.each([
        {
          bound: 'a pending row due exactly now',
          row: outboxRow(30, { available_at: NOW }),
        },
        {
          bound: 'a pending row with no due time',
          row: (() => {
            const row = outboxRow(31);
            delete row.available_at;
            return row;
          })(),
        },
        {
          bound: 'a retryable row due exactly now',
          row: outboxRow(32, { status: 'retryable', available_at: NOW }),
        },
        {
          bound: 'a retryable row with no due time',
          row: (() => {
            const row = outboxRow(33, { status: 'retryable', attempts: 4 });
            delete row.available_at;
            return row;
          })(),
        },
        {
          bound: 'a lease that expires exactly now',
          row: outboxRow(34, {
            status: 'leased',
            lease_token: 'an-expired-drain',
            lease_expires_at: NOW,
            attempts: 1,
          }),
        },
        {
          bound: 'a lease that expired before now',
          row: outboxRow(35, {
            status: 'leased',
            lease_token: 'an-expired-drain',
            lease_expires_at: BEFORE,
            attempts: 1,
          }),
        },
      ])('claims $bound', async ({ row }) => {
        const store = harness();
        await store.insertOutbox([row]);
        const answer = await store.port().claimNext(TOKEN, NOW, EXPIRES);
        expect(withoutStamps(answer as Row)).toStrictEqual(claimed(row));
        expect(await store.storedOutbox()).toStrictEqual([claimed(row)]);
      });

      it('claims a row with no creation time before every dated row', async () => {
        const store = harness();
        const dated = outboxRow(40, { createdAt: minutesAgo(500) });
        const undated = outboxRow(41);
        delete undated.createdAt;
        await store.insertOutbox([dated, undated]);
        await expect(
          store.port().claimNext(TOKEN, NOW, EXPIRES),
        ).resolves.toMatchObject({ _id: undated._id });
      });

      it('answers null and changes nothing when no row is due', async () => {
        const store = harness();
        const decoys = claimDecoys(
          store.capabilities?.supportsExplicitNullAvailableAt !== false,
        );
        await store.insertOutbox(decoys);
        await expect(
          store.port().claimNext(TOKEN, NOW, EXPIRES),
        ).resolves.toBeNull();
        expect(await store.storedOutbox()).toStrictEqual(byId(decoys));
      });

      it('two drains at once claim one due row once', async () => {
        const store = harness();
        for (let round = 0; round < 5; round += 1) {
          await store.reset();
          const row = outboxRow(50);
          await store.insertOutbox([row]);
          const answers = await Promise.all([
            store.port().claimNext(TOKEN, NOW, EXPIRES),
            store.port().claimNext(OTHER_TOKEN, NOW, EXPIRES),
          ]);
          const won = answers.filter((answer) => answer !== null);
          expect(won).toHaveLength(1);
          const token = won[0]!.lease_token as string;
          expect(await store.storedOutbox()).toStrictEqual([
            claimed(row, token),
          ]);
        }
      });

      it('four drains at once claim four due rows, each a different one', async () => {
        const store = harness();
        const rows = [60, 61, 62, 63].map((n) => outboxRow(n));
        await store.insertOutbox(rows);
        const tokens = ['drain-a', 'drain-b', 'drain-c', 'drain-d'];
        const answers = await Promise.all(
          tokens.map((token) => store.port().claimNext(token, NOW, EXPIRES)),
        );
        expect(answers.every((answer) => answer !== null)).toBe(true);
        expect(new Set(answers.map((answer) => String(answer!._id))).size).toBe(
          4,
        );
        await expect(
          store.port().claimNext('drain-e', NOW, EXPIRES),
        ).resolves.toBeNull();
        const stored = await store.storedOutbox();
        expect(stored.map((row) => row.lease_token).sort()).toEqual(tokens);
        expect(stored.every((row) => row.attempts === 1)).toBe(true);
      });
    });

    describe('findOwned', () => {
      it('answers the row only while it is leased with the token', async () => {
        const store = harness();
        const owned = leasedBy(outboxRow(70), TOKEN, { attempts: 1 });
        const takenOver = leasedBy(outboxRow(71), OTHER_TOKEN);
        const completedWithToken = outboxRow(72, {
          status: 'completed',
          lease_token: TOKEN,
          completed_at: minutesAgo(1),
        });
        await store.insertOutbox([takenOver, completedWithToken, owned]);
        await store.run(async (tx) => {
          const row = await store.port().findOwned(oid(70), TOKEN, tx);
          expectPlainRow(row);
          expect(row).toStrictEqual(owned);
          for (const [id, token] of [
            [oid(70), OTHER_TOKEN],
            [oid(71), TOKEN],
            [oid(72), TOKEN],
            [oid(73), TOKEN],
          ] as const) {
            await expect(
              store.port().findOwned(id, token, tx),
            ).resolves.toBeNull();
          }
        });
      });

      it('reads in the run, so it sees the run’s own uncommitted write', async () => {
        const store = harness();
        const row = leasedBy(outboxRow(74), TOKEN);
        await store.insertOutbox([row]);
        const abort = new Error('abort after the read');
        await expect(
          store.run(async (tx) => {
            await store.setLeaseToken(oid(74), OTHER_TOKEN, tx);
            await expect(
              store.port().findOwned(oid(74), OTHER_TOKEN, tx),
            ).resolves.toMatchObject({
              _id: oid(74),
              lease_token: OTHER_TOKEN,
            });
            await expect(
              store.port().findOwned(oid(74), TOKEN, tx),
            ).resolves.toBeNull();
            throw abort;
          }),
        ).rejects.toBe(abort);
        expect(await store.storedOutbox()).toStrictEqual([row]);
      });
    });

    describe('complete', () => {
      it('completes only the row leased with the token, once', async () => {
        const store = harness();
        const owned = leasedBy(outboxRow(80), TOKEN, {
          attempts: 1,
          last_error: 'left by a writer',
        });
        const completedWithToken = outboxRow(81, {
          status: 'completed',
          lease_token: TOKEN,
          completed_at: minutesAgo(1),
        });
        await store.insertOutbox([owned, completedWithToken]);
        const before = await store.storedOutbox();

        for (const [id, token] of [
          [oid(80), OTHER_TOKEN],
          [oid(81), TOKEN],
          [oid(82), TOKEN],
        ] as const) {
          await expect(
            store.run((tx) =>
              store.port().complete(id, token, COMPLETED_AT, tx),
            ),
          ).resolves.toBe(false);
          expect(await store.storedOutbox()).toStrictEqual(before);
        }

        await expect(
          store.run((tx) =>
            store.port().complete(oid(80), TOKEN, COMPLETED_AT, tx),
          ),
        ).resolves.toBe(true);
        const done: Row = {
          ...owned,
          status: 'completed',
          completed_at: COMPLETED_AT,
        };
        delete done.lease_token;
        delete done.lease_expires_at;
        delete done.last_error;
        expect(await store.storedOutbox()).toStrictEqual([
          done,
          completedWithToken,
        ]);
        await expect(
          store.run((tx) => store.port().complete(oid(80), TOKEN, LATER, tx)),
        ).resolves.toBe(false);
        expect(await store.storedOutbox()).toStrictEqual([
          done,
          completedWithToken,
        ]);
      });

      it('rolls back with the run, together with the run’s other writes', async () => {
        const store = harness();
        const owned = leasedBy(outboxRow(83), TOKEN, { attempts: 1 });
        await store.insertOutbox([owned]);
        const abort = new Error('the award failed after the completion');
        await expect(
          store.run(async (tx) => {
            await store.insertIngestions([ingestionRow(83)], tx);
            await expect(
              store.port().complete(oid(83), TOKEN, COMPLETED_AT, tx),
            ).resolves.toBe(true);
            throw abort;
          }),
        ).rejects.toBe(abort);
        expect(await store.storedOutbox()).toStrictEqual([owned]);
        expect(await store.storedIngestions()).toStrictEqual([]);

        await store.run(async (tx) => {
          await store.insertIngestions([ingestionRow(83)], tx);
          await store.port().complete(oid(83), TOKEN, COMPLETED_AT, tx);
        });
        expect(await store.storedOutbox()).toMatchObject([
          { _id: oid(83), status: 'completed', completed_at: COMPLETED_AT },
        ]);
        expect(await store.storedIngestions()).toStrictEqual([
          ingestionRow(83),
        ]);
      });

      it('a completion that matches nothing leaves a claim made outside the run', async () => {
        const store = harness();
        // Row 84 is held by another drain, so a completion with TOKEN is stale.
        const held = leasedBy(outboxRow(84), OTHER_TOKEN, { attempts: 1 });
        const due = outboxRow(85);
        await store.insertOutbox([held, due]);
        await store.run(async (tx) => {
          await expect(
            store.port().complete(oid(84), TOKEN, COMPLETED_AT, tx),
          ).resolves.toBe(false);
          // Another drain claims row 85 while this run is still open.
          await expect(
            store.port().claimNext(OTHER_TOKEN, NOW, EXPIRES),
          ).resolves.toMatchObject({ _id: due._id, lease_token: OTHER_TOKEN });
        });
        expect(await store.storedOutbox()).toStrictEqual(
          byId([held, claimed(due, OTHER_TOKEN)]),
        );
        // The claim still holds: nothing is due for a third drain.
        await expect(
          store.port().claimNext(TOKEN, NOW, EXPIRES),
        ).resolves.toBeNull();
      });

      it('a completion that commits leaves a claim made outside the run', async () => {
        const store = harness();
        const owned = leasedBy(outboxRow(86), TOKEN, { attempts: 1 });
        const due = outboxRow(87);
        await store.insertOutbox([owned, due]);
        await store.run(async (tx) => {
          await expect(
            store.port().complete(oid(86), TOKEN, COMPLETED_AT, tx),
          ).resolves.toBe(true);
          await expect(
            store.port().claimNext(OTHER_TOKEN, NOW, EXPIRES),
          ).resolves.toMatchObject({ _id: due._id, lease_token: OTHER_TOKEN });
        });
        const done: Row = {
          ...owned,
          status: 'completed',
          completed_at: COMPLETED_AT,
        };
        delete done.lease_token;
        delete done.lease_expires_at;
        expect(await store.storedOutbox()).toStrictEqual(
          byId([done, claimed(due, OTHER_TOKEN)]),
        );
      });
    });

    describe('release', () => {
      it('gives back only the row leased with the token', async () => {
        const store = harness();
        const owned = leasedBy(outboxRow(90), TOKEN, { attempts: 3 });
        const completedWithToken = outboxRow(91, {
          status: 'completed',
          lease_token: TOKEN,
          lease_expires_at: EXPIRES,
          completed_at: minutesAgo(1),
        });
        await store.insertOutbox([owned, completedWithToken]);
        const before = await store.storedOutbox();
        await store.port().release(oid(90), OTHER_TOKEN, RETRY_AT, 'stale');
        await store.port().release(oid(91), TOKEN, RETRY_AT, 'stale');
        await store.port().release(oid(92), TOKEN, RETRY_AT, 'stale');
        expect(await store.storedOutbox()).toStrictEqual(before);

        await store
          .port()
          .release(oid(90), TOKEN, RETRY_AT, 'the award failed');
        const released: Row = {
          ...owned,
          status: 'retryable',
          available_at: RETRY_AT,
          last_error: 'the award failed',
        };
        delete released.lease_token;
        delete released.lease_expires_at;
        expect(await store.storedOutbox()).toStrictEqual([
          released,
          completedWithToken,
        ]);
      });
    });

    describe('ingestion', () => {
      // The same event id under another source type, and the same source
      // type under another event id.
      const decoys = () => [
        ingestionRow(11, {
          source_type: 'affiliate_conversion',
          source_event_id: 'account:1:created:v1',
        }),
        ingestionRow(12, { source_event_id: 'account:1:created:v1:other' }),
      ];

      it('findIngestion reads the id and status of exactly that key', async () => {
        const store = harness();
        const target = ingestionRow(3, {
          source_event_id: 'account:1:created:v1',
          error_code: 'kept',
        });
        await store.insertIngestions([...decoys(), target]);
        const found = await store
          .port()
          .findIngestion(TYPE, 'account:1:created:v1');
        expectPlainRow(found);
        expect(found).toStrictEqual({ _id: target._id, status: 'processing' });
        await expect(
          store.port().findIngestion(TYPE, 'account:404:created:v1'),
        ).resolves.toBeNull();
      });

      it.each(OPEN)(
        'markIngestionRetryableById marks a %s row retryable and leaves the others',
        async (status) => {
          const store = harness();
          const target = ingestionRow(4, { status });
          const others = decoys();
          await store.insertIngestions([...others, target]);
          await store.port().markIngestionRetryableById(oid(504), 'boom');
          expect(await store.storedIngestions()).toStrictEqual(
            byId([
              ...others,
              { ...target, status: 'retryable', error_code: 'boom' },
            ]),
          );
        },
      );

      it.each(TERMINAL)(
        'markIngestionRetryableById leaves a %s row as it is',
        async (status) => {
          const store = harness();
          const target = ingestionRow(5, { status, error_code: 'kept' });
          await store.insertIngestions([target]);
          await store.port().markIngestionRetryableById(oid(505), 'boom');
          expect(await store.storedIngestions()).toStrictEqual([target]);
        },
      );

      it.each(OPEN)(
        'markIngestionRetryableByKey marks the %s row of that key retryable and leaves the others',
        async (status) => {
          const store = harness();
          const target = ingestionRow(1, { status });
          const others = decoys();
          await store.insertIngestions([...others, target]);
          await store
            .port()
            .markIngestionRetryableByKey(TYPE, 'account:1:created:v1', 'boom');
          expect(await store.storedIngestions()).toStrictEqual(
            byId([
              ...others,
              { ...target, status: 'retryable', error_code: 'boom' },
            ]),
          );
        },
      );

      it.each(TERMINAL)(
        'markIngestionRetryableByKey leaves a %s row as it is',
        async (status) => {
          const store = harness();
          const target = ingestionRow(1, { status, error_code: 'kept' });
          await store.insertIngestions([target]);
          await store
            .port()
            .markIngestionRetryableByKey(TYPE, 'account:1:created:v1', 'boom');
          expect(await store.storedIngestions()).toStrictEqual([target]);
        },
      );

      it('insertIngestionRetryableIfAbsent stores a retryable row for an absent key', async () => {
        const store = harness();
        const others = decoys();
        await store.insertIngestions(others);
        await expect(
          store
            .port()
            .insertIngestionRetryableIfAbsent(
              TYPE,
              'account:1:created:v1',
              'boom',
            ),
        ).resolves.toBe('applied');
        const stored = await store.storedIngestions();
        expect(stored).toHaveLength(3);
        expect(stored.slice(0, 2)).toStrictEqual(byId(others));
        expect(stripInserted(stored[2])).toStrictEqual({
          source_type: TYPE,
          source_event_id: 'account:1:created:v1',
          status: 'retryable',
          error_code: 'boom',
        });
      });

      it('insertIngestionRetryableIfAbsent leaves a row already there as it was', async () => {
        const store = harness();
        const target = ingestionRow(1, { error_code: 'kept' });
        await store.insertIngestions([target]);
        await expect(
          store
            .port()
            .insertIngestionRetryableIfAbsent(
              TYPE,
              'account:1:created:v1',
              'boom',
            ),
        ).resolves.toBe('applied');
        expect(await store.storedIngestions()).toStrictEqual([target]);
      });

      it('insertIngestionRetryableIfAbsent sets updatedAt on a row already there and nothing else', async () => {
        const store = harness();
        const old = minutesAgo(10);
        const target = ingestionRow(1, {
          status: 'processing',
          error_code: 'kept',
          updatedAt: old,
        });
        await store.insertIngestions([target]);
        if (store.capabilities?.usesNativeUpdatedAt) {
          await expect(
            store
              .port()
              .insertIngestionRetryableIfAbsent(
                TYPE,
                'account:1:created:v1',
                'boom',
              ),
          ).resolves.toBe('applied');
          const [stored] = await store.storedIngestionsWithStamps();
          expect(stored.updatedAt).toBeInstanceOf(Date);
          expect((stored.updatedAt as Date).getTime()).toBeGreaterThan(
            old.getTime(),
          );
          expect(withoutStamps(stored)).toStrictEqual(withoutStamps(target));
          return;
        }
        const clock = jest.spyOn(mongoose, 'now').mockReturnValue(COMPLETED_AT);
        try {
          await expect(
            store
              .port()
              .insertIngestionRetryableIfAbsent(
                TYPE,
                'account:1:created:v1',
                'boom',
              ),
          ).resolves.toBe('applied');
        } finally {
          clock.mockRestore();
        }
        expect(await store.storedIngestionsWithStamps()).toStrictEqual([
          { ...target, updatedAt: COMPLETED_AT },
        ]);
      });

      it('insertIngestionRetryableIfAbsent answers duplicate when the store refuses the insert as a duplicate key', async () => {
        const store = harness();
        await store.refuseNextIngestionUpsert('duplicate');
        await expect(
          store
            .port()
            .insertIngestionRetryableIfAbsent(
              TYPE,
              'account:1:created:v1',
              'boom',
            ),
        ).resolves.toBe('duplicate');
        expect(await store.storedIngestions()).toStrictEqual([]);
      });

      it('insertIngestionRetryableIfAbsent rethrows any other refusal', async () => {
        const store = harness();
        await store.refuseNextIngestionUpsert('other');
        const call = store
          .port()
          .insertIngestionRetryableIfAbsent(
            TYPE,
            'account:1:created:v1',
            'boom',
          );
        if (store.capabilities?.isOtherRefusalError) {
          await expect(
            call.then(
              () => 'resolved',
              (err) => store.capabilities!.isOtherRefusalError!(err),
            ),
          ).resolves.toBe(true);
        } else {
          await expect(call).rejects.toMatchObject({ code: 50 });
        }
        expect(await store.storedIngestions()).toStrictEqual([]);
      });
    });

    describe('unique source keys', () => {
      // A unique index compares the two fields as BSON values: the number 7
      // and the string '7' are different values, so both rows may exist.
      it.each([
        {
          store: 'outbox',
          row: (n: number, extra: Row) => outboxRow(n, extra),
          insert: (s: QuestOutboxDrainHarness, rows: Row[]) =>
            s.insertOutbox(rows),
          stored: (s: QuestOutboxDrainHarness) => s.storedOutbox(),
        },
        {
          store: 'ingestion',
          row: (n: number, extra: Row) => ingestionRow(n, extra),
          insert: (s: QuestOutboxDrainHarness, rows: Row[]) =>
            s.insertIngestions(rows),
          stored: (s: QuestOutboxDrainHarness) => s.storedIngestions(),
        },
      ])(
        'the $store keeps rows whose source_type differs only in BSON type, and refuses an identical pair',
        async ({ row, insert, stored }) => {
          const store = harness();
          if (store.capabilities?.supportsBsonTypedSourceKey === false) {
            return;
          }
          const shared = { source_event_id: 'account:7:created:v1' };
          const numeric = row(71, { ...shared, source_type: 7 });
          const text = row(72, { ...shared, source_type: '7' });
          await insert(store, [numeric]);
          await insert(store, [text]);
          expect(await stored(store)).toStrictEqual(byId([numeric, text]));

          const again = row(73, { ...shared, source_type: 7 });
          await expect(insert(store, [again])).rejects.toMatchObject({
            code: 11000,
          });
          expect(await stored(store)).toStrictEqual(byId([numeric, text]));
        },
      );
    });

    describe('reverseAdDoubleIfAwardReversed', () => {
      it('takes nothing back while the current award stands', async () => {
        const store = harness();
        await store.insertPoints(pointRows(false));
        await expect(
          store.port().reverseAdDoubleIfAwardReversed(MEMBER, IDENTITY),
        ).resolves.toStrictEqual({
          reversed: false,
          points: 0,
          created: false,
        });
        expect(await store.storedPoints()).toStrictEqual(pointRows(false));
      });

      it('takes the double back once when the award was reversed', async () => {
        const store = harness();
        await store.insertPoints(pointRows(true));
        await expect(
          store.port().reverseAdDoubleIfAwardReversed(MEMBER, IDENTITY),
        ).resolves.toStrictEqual({ reversed: true, points: 50, created: true });
        await expect(
          store.port().reverseAdDoubleIfAwardReversed(MEMBER, IDENTITY),
        ).resolves.toStrictEqual({
          reversed: true,
          points: 50,
          created: false,
        });
        const stored = await store.storedPoints();
        expect(stored.slice(0, 3)).toStrictEqual(pointRows(true));
        expect(stored).toHaveLength(4);
        expect(stripInserted(stored[3])).toStrictEqual({
          user_id: MEMBER,
          conversion_id: 0,
          point: 50,
          type: 'remove',
          action: 'quest_task_ad_double',
          idempotency_key: `${DOUBLE_KEY}:compensation`,
        });
      });
    });

    describe('a store that fails', () => {
      const id = oid(99);
      // A failing store fails on a row it reads, so every collection holds one.
      beforeEach(async () => {
        const store = harness();
        await store.insertOutbox([leasedBy(outboxRow(99), TOKEN)]);
        await store.insertIngestions([ingestionRow(1)]);
        await store.insertPoints(pointRows(true));
      });
      it.each([
        {
          method: 'claimNext',
          call: (port: QuestOutboxDrainPort) =>
            port.claimNext(TOKEN, NOW, EXPIRES),
        },
        {
          method: 'release',
          call: (port: QuestOutboxDrainPort) =>
            port.release(id, TOKEN, RETRY_AT, 'boom'),
        },
        {
          method: 'findIngestion',
          call: (port: QuestOutboxDrainPort) =>
            port.findIngestion(TYPE, 'account:1:created:v1'),
        },
        {
          method: 'markIngestionRetryableById',
          call: (port: QuestOutboxDrainPort) =>
            port.markIngestionRetryableById(id, 'boom'),
        },
        {
          method: 'insertIngestionRetryableIfAbsent',
          call: (port: QuestOutboxDrainPort) =>
            port.insertIngestionRetryableIfAbsent(
              TYPE,
              'account:1:created:v1',
              'boom',
            ),
        },
        {
          method: 'markIngestionRetryableByKey',
          call: (port: QuestOutboxDrainPort) =>
            port.markIngestionRetryableByKey(
              TYPE,
              'account:1:created:v1',
              'boom',
            ),
        },
        {
          method: 'reverseAdDoubleIfAwardReversed',
          call: (port: QuestOutboxDrainPort) =>
            port.reverseAdDoubleIfAwardReversed(MEMBER, IDENTITY),
        },
      ])(
        '$method throws the store’s failure, never an empty answer',
        async ({ call }) => {
          const store = harness();
          await expect(
            call(store.brokenPort()).then(
              () => 'resolved',
              store.isStoreFailure,
            ),
          ).resolves.toBe(true);
        },
      );

      it.each([
        {
          method: 'findOwned',
          call: (
            port: QuestOutboxDrainPort,
            tx: TransactionToken,
          ): Promise<unknown> => port.findOwned(id, TOKEN, tx),
        },
        {
          method: 'complete',
          call: (port: QuestOutboxDrainPort, tx: TransactionToken) =>
            port.complete(id, TOKEN, COMPLETED_AT, tx),
        },
      ])(
        '$method throws the store’s failure in a run, never an empty answer',
        async ({ call }) => {
          const store = harness();
          await expect(
            store
              .run((tx) => call(store.brokenPort(), tx))
              .then(() => 'resolved', store.isStoreFailure),
          ).resolves.toBe(true);
        },
      );
    });
  });
}
