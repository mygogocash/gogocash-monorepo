import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  CashbackLockLogger,
  QuestReconciliationPort,
} from './quest-reconciliation.port';

/**
 * The behaviour every QuestReconciliationPort adapter keeps (#6403 Part
 * 3c-2). It runs on the real MongoDB adapter over a replica set
 * (`quest-reconciliation.port.contract.mongo.spec.ts`) and over collection
 * stand-ins in CI (`quest-reconciliation.port.contract.fake.spec.ts`).
 *
 * The resolution can make an order Confirmed and locks its cashback, and the
 * cursor lease decides which process repairs award events, so the lease
 * cases are money cases: one process holds the cursor, a held lease is not
 * taken before it expires, and a stale owner moves nothing.
 */

type Row = Record<string, unknown>;

/** The cursor's key, written out so a renamed key is seen. */
const CURSOR_ID = 'quest-task-v2:outbox-reconciliation:v1';

const NOW = new Date('2026-07-17T05:00:00.000Z');
const EXPIRES = new Date(NOW.getTime() + 5 * 60_000);
const AT = new Date(NOW.getTime() + 2_000);
const TOKEN = '00000000-0000-4000-8000-000000000001';
const OTHER_TOKEN = '00000000-0000-4000-8000-000000000002';
const LOCK_SWITCH = 'CASHBACK_LOCK_ENABLED';
const PAID_ONLY = 'PAID_ONLY_WITHDRAW_FROM';

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

function minutesAgo(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * 60_000);
}

/** A pending quarantine row with a verified document and date. */
function quarantineRow(n: number, extra: Row = {}): Row {
  return {
    _id: oid(n),
    ambiguity_key: `involve:acct-a:C${n}`,
    source: 'involve',
    provider_account: 'acct-a',
    provider_conversion_id: `C${n}`,
    reason: 'version_gap',
    observed_high_water_version: 1,
    payload: { conversion_id: n, conversion_status: 'pending' },
    authoritative_payload: {
      conversion_id: n,
      conversion_status: 'approved',
      context: {},
    },
    authoritative_verified_at: minutesAgo(10),
    status: 'pending',
    createdAt: minutesAgo(100 - n),
    ...extra,
  };
}

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function accountRow(n: number, extra: Row = {}): Row {
  return {
    _id: oid(n),
    transition_id: `account:member-${n}:created:v1`,
    user_id: oid(1000 + n),
    version: 1,
    registration_source: 'line',
    referrer_id: oid(2000 + n),
    occurred_at: minutesAgo(30),
    payload_hash: `hash-${n}`,
    ...extra,
  };
}

function conversionRow(n: number, extra: Row = {}): Row {
  return {
    _id: oid(n),
    transition_id: `conversion:involve:acct-a:C${n}:v1`,
    source: 'involve',
    provider_account: 'acct-a',
    provider_conversion_id: `C${n}`,
    transition_version: 1,
    to_status: 'pending',
    event_type: 'conversion_created',
    occurred_at: minutesAgo(30),
    ordering_key: `order-${n}`,
    payload_hash: `hash-${n}`,
    current: { conversion_id: n, conversion_status: 'pending', payout: 12.5 },
    quarantined: false,
    ...extra,
  };
}

/** An Involve order the verified payload `{ conversion_id: 99 }` addresses, Confirmed. */
function confirmedOrder(extra: Row = {}): Row {
  return {
    _id: oid(901),
    conversion_id: 99,
    source: 'involve',
    conversion_status: 'approved',
    payout: 100,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: minutesAgo(60 * 24),
    ...extra,
  };
}

const VERIFIED_PAYLOAD = { conversion_id: 99, conversion_status: 'approved' };

function lockLogger(): CashbackLockLogger & { lines: [string, string][] } {
  const lines: [string, string][] = [];
  return {
    lines,
    log: (message: unknown) => {
      lines.push(['log', String(message)]);
    },
    warn: (message: unknown) => {
      lines.push(['warn', String(message)]);
    },
  } as never;
}

export interface QuestReconciliationHarness {
  port(): QuestReconciliationPort;
  /** The adapter over a store whose every read fails and every write is refused. */
  brokenPort(): QuestReconciliationPort;
  /** Whether `error` is what the broken store raises, not an error of the adapter's own. */
  isStoreFailure(error: unknown): boolean;
  reset(): Promise<void>;
  /** Stores rows as given, without the schema's stamps. */
  insertQuarantine(rows: Row[]): Promise<void>;
  insertAccountTransitions(rows: Row[]): Promise<void>;
  insertConversionTransitions(rows: Row[]): Promise<void>;
  insertCursors(rows: Row[]): Promise<void>;
  insertOrders(rows: Row[]): Promise<void>;
  insertFeeStructures(rows: Row[]): Promise<void>;
  /** Stored rows, sorted by `_id`, without `updatedAt` (the schema stamps it). */
  storedQuarantine(): Promise<Row[]>;
  storedCursors(): Promise<Row[]>;
  storedOrders(): Promise<Row[]>;
  capabilities?: {
    supportsNonObjectAuthoritativePayload?: boolean;
    supportsStringAuthoritativeVerifiedAt?: boolean;
    supportsUnconstrainedConversionTransitions?: boolean;
  };
}

export function describeQuestReconciliationPortContract(
  name: string,
  harness: () => QuestReconciliationHarness,
): void {
  describe(name, () => {
    let h: QuestReconciliationHarness;
    const env: Record<string, string | undefined> = {};

    beforeAll(() => {
      h = harness();
      env[LOCK_SWITCH] = process.env[LOCK_SWITCH];
      env[PAID_ONLY] = process.env[PAID_ONLY];
    });

    beforeEach(async () => {
      delete process.env[LOCK_SWITCH];
      delete process.env[PAID_ONLY];
      await h.reset();
    });

    afterAll(() => {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    async function expectStoreFailure(work: () => Promise<unknown>) {
      const error = await work().then(
        () => new Error('expected the broken store to reject'),
        (thrown: unknown) => thrown,
      );
      expect(h.isStoreFailure(error)).toBe(true);
    }

    const ids = (rows: Row[]) =>
      rows.map((row) => (row._id as Types.ObjectId).toHexString());

    describe('findVerifiedPendingQuarantine', () => {
      it('answers only pending rows whose verified payload is a document and whose verified time is a date', async () => {
        const supportsNonObjectPayload =
          h.capabilities?.supportsNonObjectAuthoritativePayload !== false;
        const supportsStringVerifiedAt =
          h.capabilities?.supportsStringAuthoritativeVerifiedAt !== false;
        await h.insertQuarantine([
          quarantineRow(1),
          quarantineRow(2, { status: 'resolved' }),
          quarantineRow(3, { status: 'dismissed' }),
          without(quarantineRow(4), 'authoritative_payload'),
          ...(supportsNonObjectPayload
            ? [
                quarantineRow(5, { authoritative_payload: 'approved' }),
                quarantineRow(6, { authoritative_payload: null }),
                quarantineRow(7, { authoritative_payload: [1, 2] }),
              ]
            : [quarantineRow(6, { authoritative_payload: null })]),
          without(quarantineRow(8), 'authoritative_verified_at'),
          ...(supportsStringVerifiedAt
            ? [
                quarantineRow(9, {
                  authoritative_verified_at: '2026-07-17T04:50:00.000Z',
                }),
              ]
            : []),
          quarantineRow(10, { authoritative_verified_at: null }),
          ...(supportsNonObjectPayload
            ? [
                quarantineRow(11, {
                  authoritative_payload: [{ conversion_id: 11 }],
                }),
                // A BSON value that is an object in JavaScript but not an embedded
                // document: `$type: 'object'` does not match it.
                quarantineRow(12, {
                  authoritative_payload: Types.Decimal128.fromString('1.5'),
                }),
              ]
            : []),
        ]);

        const rows = await h.port().findVerifiedPendingQuarantine(25);

        expect(ids(rows)).toEqual(
          ids(
            supportsNonObjectPayload
              ? [quarantineRow(1), quarantineRow(11)]
              : [quarantineRow(1)],
          ),
        );
      });

      it('answers the oldest rows by creation time first, a row with none before every dated row, up to the limit', async () => {
        await h.insertQuarantine([
          quarantineRow(1, { createdAt: minutesAgo(5) }),
          quarantineRow(2, { createdAt: minutesAgo(50) }),
          without(quarantineRow(3), 'createdAt'),
          quarantineRow(4, { createdAt: minutesAgo(20) }),
        ]);

        expect(ids(await h.port().findVerifiedPendingQuarantine(3))).toEqual(
          ids([quarantineRow(3), quarantineRow(2), quarantineRow(4)]),
        );
        expect(ids(await h.port().findVerifiedPendingQuarantine(25))).toEqual(
          ids([
            quarantineRow(3),
            quarantineRow(2),
            quarantineRow(4),
            quarantineRow(1),
          ]),
        );
      });

      it('answers plain rows with every stored field and the verified payload as stored', async () => {
        const stored = quarantineRow(1);
        await h.insertQuarantine([stored]);

        const rows = await h.port().findVerifiedPendingQuarantine(25);

        expectPlainRow(rows);
        expect(rows).toEqual([stored]);
        expect(rows[0].authoritative_payload).toEqual({
          conversion_id: 1,
          conversion_status: 'approved',
          context: {},
        });
      });

      it('answers an empty list when no row is due', async () => {
        await h.insertQuarantine([quarantineRow(1, { status: 'resolved' })]);

        await expect(
          h.port().findVerifiedPendingQuarantine(25),
        ).resolves.toEqual([]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().findVerifiedPendingQuarantine(25),
        );
      });
    });

    describe('dismissPendingQuarantine', () => {
      it('dismisses a pending row at the given time and leaves every other row', async () => {
        await h.insertQuarantine([quarantineRow(1), quarantineRow(2)]);

        await expect(
          h.port().dismissPendingQuarantine(oid(1), AT),
        ).resolves.toBeUndefined();

        expect(await h.storedQuarantine()).toEqual([
          quarantineRow(1, { status: 'dismissed', resolved_at: AT }),
          quarantineRow(2),
        ]);
      });

      it('leaves a row another writer settled first as it is', async () => {
        const settled = quarantineRow(1, {
          status: 'resolved',
          resolved_at: minutesAgo(1),
          resolution_transition_id: 'conversion:other:v2',
        });
        await h.insertQuarantine([settled]);

        await h.port().dismissPendingQuarantine(oid(1), AT);

        expect(await h.storedQuarantine()).toEqual([settled]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().dismissPendingQuarantine(oid(1), AT),
        );
      });
    });

    describe('resolvePendingQuarantine', () => {
      it('resolves a pending row with its transition id and answers true', async () => {
        await h.insertQuarantine([quarantineRow(1), quarantineRow(2)]);

        await expect(
          h
            .port()
            .resolvePendingQuarantine(oid(1), AT, 'conversion:verified:v2'),
        ).resolves.toBe(true);

        expect(await h.storedQuarantine()).toEqual([
          quarantineRow(1, {
            status: 'resolved',
            resolved_at: AT,
            resolution_transition_id: 'conversion:verified:v2',
          }),
          quarantineRow(2),
        ]);
      });

      it('resolves with no transition id field when none is given', async () => {
        await h.insertQuarantine([quarantineRow(1)]);

        await expect(
          h.port().resolvePendingQuarantine(oid(1), AT, undefined),
        ).resolves.toBe(true);

        const [stored] = await h.storedQuarantine();
        expect(stored).toEqual(
          quarantineRow(1, { status: 'resolved', resolved_at: AT }),
        );
        expect(Object.keys(stored)).not.toContain('resolution_transition_id');
      });

      it('answers false and leaves a row another writer settled first as it is', async () => {
        const settled = quarantineRow(1, {
          status: 'dismissed',
          resolved_at: minutesAgo(1),
        });
        await h.insertQuarantine([settled]);

        await expect(
          h.port().resolvePendingQuarantine(oid(1), AT, 'conversion:late:v2'),
        ).resolves.toBe(false);

        expect(await h.storedQuarantine()).toEqual([settled]);
      });

      it('answers false for a row that is not stored', async () => {
        await h.insertQuarantine([quarantineRow(1)]);

        await expect(
          h.port().resolvePendingQuarantine(oid(2), AT, undefined),
        ).resolves.toBe(false);

        expect(await h.storedQuarantine()).toEqual([quarantineRow(1)]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().resolvePendingQuarantine(oid(1), AT, undefined),
        );
      });
    });

    describe('accountTransitionPage', () => {
      it('answers the rows after and before the bounds, lowest id first, up to the size', async () => {
        await h.insertAccountTransitions(
          [4, 1, 6, 2, 5, 3].map((n) => accountRow(n)),
        );

        const range = { after: oid(1), before: oid(6) };
        expect(ids(await h.port().accountTransitionPage(range, 3))).toEqual(
          ids([2, 3, 4].map((n) => accountRow(n))),
        );
        expect(ids(await h.port().accountTransitionPage(range, 10))).toEqual(
          ids([2, 3, 4, 5].map((n) => accountRow(n))),
        );
      });

      it('reads from the lowest id with no bound, and to the end with no upper bound', async () => {
        await h.insertAccountTransitions([3, 1, 2].map((n) => accountRow(n)));

        expect(ids(await h.port().accountTransitionPage({}, 10))).toEqual(
          ids([1, 2, 3].map((n) => accountRow(n))),
        );
        expect(
          ids(await h.port().accountTransitionPage({ after: oid(1) }, 10)),
        ).toEqual(ids([2, 3].map((n) => accountRow(n))));
        expect(
          ids(await h.port().accountTransitionPage({ before: oid(3) }, 10)),
        ).toEqual(ids([1, 2].map((n) => accountRow(n))));
      });

      it('answers plain rows with every stored field', async () => {
        const rows = [
          accountRow(1),
          without(
            accountRow(2, { registration_source: 'firebase_google' }),
            'referrer_id',
          ),
        ];
        await h.insertAccountTransitions(rows);

        const page = await h.port().accountTransitionPage({}, 10);

        expectPlainRow(page);
        expect(page).toEqual(rows);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().accountTransitionPage({}, 10),
        );
      });
    });

    describe('conversionTransitionPage', () => {
      const transitionEventType = () =>
        h.capabilities?.supportsUnconstrainedConversionTransitions === false
          ? 'pending'
          : 'conversion_created';

      it('leaves out rows marked quarantined and keeps rows marked false or unmarked', async () => {
        const allowMissingQuarantined =
          h.capabilities?.supportsUnconstrainedConversionTransitions !== false;
        const rows = [
          conversionRow(1, { event_type: transitionEventType() }),
          conversionRow(2, {
            event_type: transitionEventType(),
            quarantined: true,
          }),
          ...(allowMissingQuarantined
            ? [
                without(
                  conversionRow(3, { event_type: transitionEventType() }),
                  'quarantined',
                ),
              ]
            : []),
        ];
        await h.insertConversionTransitions(rows);

        expect(ids(await h.port().conversionTransitionPage({}, 10))).toEqual(
          ids(
            allowMissingQuarantined
              ? [conversionRow(1), conversionRow(3)]
              : [conversionRow(1)],
          ),
        );
      });

      it('answers the rows after and before the bounds, lowest id first, up to the size', async () => {
        await h.insertConversionTransitions(
          [4, 1, 6, 2, 5, 3].map((n) =>
            conversionRow(n, { event_type: transitionEventType() }),
          ),
        );

        const range = { after: oid(1), before: oid(6) };
        expect(ids(await h.port().conversionTransitionPage(range, 3))).toEqual(
          ids([2, 3, 4].map((n) => conversionRow(n))),
        );
        expect(
          ids(await h.port().conversionTransitionPage({ before: oid(3) }, 10)),
        ).toEqual(ids([1, 2].map((n) => conversionRow(n))));
        expect(
          ids(await h.port().conversionTransitionPage({ after: oid(4) }, 10)),
        ).toEqual(ids([5, 6].map((n) => conversionRow(n))));
      });

      it('answers the whole stored row as a plain row', async () => {
        const row = conversionRow(1, {
          event_type: transitionEventType(),
          from_status: 'pending',
          to_status: 'approved',
          previous: { conversion_status: 'pending' },
          createdAt: minutesAgo(29),
        });
        await h.insertConversionTransitions([row]);

        const page = await h.port().conversionTransitionPage({}, 10);

        expectPlainRow(page);
        expect(page).toEqual([row]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().conversionTransitionPage({}, 10),
        );
      });
    });

    describe('acquireCursorLease', () => {
      const leased = { owner_token: TOKEN, lease_expires_at: EXPIRES };
      const highWater = {
        account_high_water_id: oid(5),
        conversion_high_water_id: oid(7),
      };

      it('creates the cursor leased to the owner when there is none', async () => {
        const cursor = await h.port().acquireCursorLease(TOKEN, NOW, EXPIRES);

        expect(cursor).toEqual({ _id: CURSOR_ID, ...leased });
        expectPlainRow(cursor);
        expect(await h.storedCursors()).toEqual([
          { _id: CURSOR_ID, ...leased },
        ]);
      });

      it.each([
        ['a lease its holder let expire', { lease_expires_at: minutesAgo(1) }],
        ['a lease that expires at this moment', { lease_expires_at: NOW }],
        ['a cursor that holds no lease time', {}],
      ])(
        'takes %s and keeps where each source got to',
        async (_case, lease) => {
          await h.insertCursors([
            {
              _id: CURSOR_ID,
              owner_token: OTHER_TOKEN,
              ...lease,
              ...highWater,
            },
          ]);

          const cursor = await h.port().acquireCursorLease(TOKEN, NOW, EXPIRES);

          expect(cursor).toEqual({ _id: CURSOR_ID, ...leased, ...highWater });
          expect(await h.storedCursors()).toEqual([
            { _id: CURSOR_ID, ...leased, ...highWater },
          ]);
        },
      );

      it.each([
        [
          'a lease held one ms longer',
          { lease_expires_at: new Date(NOW.getTime() + 1) },
        ],
        ['a lease time stored as null', { lease_expires_at: null }],
      ])('answers null and leaves %s as it is', async (_case, lease) => {
        const held = {
          _id: CURSOR_ID,
          owner_token: OTHER_TOKEN,
          ...lease,
          ...highWater,
        };
        await h.insertCursors([held]);

        await expect(
          h.port().acquireCursorLease(TOKEN, NOW, EXPIRES),
        ).resolves.toBeNull();

        expect(await h.storedCursors()).toEqual([held]);
      });

      it('lets one of two processes that lease at once hold the cursor and answers null to the other', async () => {
        const answers = await Promise.all([
          h.port().acquireCursorLease(TOKEN, NOW, EXPIRES),
          h.port().acquireCursorLease(OTHER_TOKEN, NOW, EXPIRES),
        ]);

        const tokens = [TOKEN, OTHER_TOKEN];
        const winnerIndexes = answers.flatMap((answer, index) =>
          answer === null ? [] : [index],
        );
        expect(winnerIndexes).toHaveLength(1);
        const winner = winnerIndexes[0]!;
        // The answer must go to the caller whose token it carries: a null for
        // the winner and a cursor owned by the other token would still hold
        // one stored owner, but neither caller would run the reconciliation.
        expect(answers[winner]!.owner_token).toBe(tokens[winner]);
        expect(await h.storedCursors()).toEqual([
          {
            _id: CURSOR_ID,
            owner_token: tokens[winner],
            lease_expires_at: EXPIRES,
          },
        ]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().acquireCursorLease(TOKEN, NOW, EXPIRES),
        );
      });
    });

    describe('advanceCursor', () => {
      const held = {
        _id: CURSOR_ID,
        owner_token: TOKEN,
        lease_expires_at: EXPIRES,
        account_high_water_id: oid(5),
        conversion_high_water_id: oid(7),
      };

      it.each(['account_high_water_id', 'conversion_high_water_id'] as const)(
        'moves %s for the holder, keeps the other source, and answers true',
        async (field) => {
          await h.insertCursors([held]);

          await expect(
            h.port().advanceCursor(TOKEN, field, oid(42)),
          ).resolves.toBe(true);

          expect(await h.storedCursors()).toEqual([
            { ...held, [field]: oid(42) },
          ]);
        },
      );

      it('answers false and moves nothing for an owner that lost the lease', async () => {
        await h.insertCursors([held]);

        await expect(
          h.port().advanceCursor(OTHER_TOKEN, 'account_high_water_id', oid(42)),
        ).resolves.toBe(false);

        expect(await h.storedCursors()).toEqual([held]);
      });

      it('answers false when there is no cursor', async () => {
        await expect(
          h.port().advanceCursor(TOKEN, 'account_high_water_id', oid(42)),
        ).resolves.toBe(false);

        expect(await h.storedCursors()).toEqual([]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().advanceCursor(TOKEN, 'account_high_water_id', oid(42)),
        );
      });
    });

    describe('releaseCursorLease', () => {
      const held = {
        _id: CURSOR_ID,
        owner_token: TOKEN,
        lease_expires_at: EXPIRES,
        account_high_water_id: oid(5),
        conversion_high_water_id: oid(7),
      };

      it('ends the holder lease at the given time, removes its token and keeps where each source got to', async () => {
        await h.insertCursors([held]);

        await expect(
          h.port().releaseCursorLease(TOKEN, AT),
        ).resolves.toBeUndefined();

        expect(await h.storedCursors()).toEqual([
          without({ ...held, lease_expires_at: AT }, 'owner_token'),
        ]);
      });

      it('leaves a lease another process took as it is', async () => {
        await h.insertCursors([held]);

        await h.port().releaseCursorLease(OTHER_TOKEN, AT);

        expect(await h.storedCursors()).toEqual([held]);
      });

      it('rejects when the store fails', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().releaseCursorLease(TOKEN, AT),
        );
      });
    });

    describe('lockConfirmedCashback', () => {
      it('does nothing while CASHBACK_LOCK_ENABLED is not 1: no read, no write, no line, a broken store included', async () => {
        const order = confirmedOrder();
        await h.insertOrders([order]);
        for (const value of [undefined, '0', 'true', ' 1 ']) {
          if (value === undefined) delete process.env[LOCK_SWITCH];
          else process.env[LOCK_SWITCH] = value;
          const logger = lockLogger();

          await h
            .port()
            .lockConfirmedCashback(
              VERIFIED_PAYLOAD,
              'after_reconciliation',
              logger,
            );
          await h
            .brokenPort()
            .lockConfirmedCashback(
              VERIFIED_PAYLOAD,
              'after_reconciliation',
              logger,
            );

          expect(logger.lines).toEqual([]);
          expect(await h.storedOrders()).toEqual([order]);
        }
      });

      it('locks the Confirmed order the verified payload addresses at its member cashback and says so at log level', async () => {
        process.env[LOCK_SWITCH] = '1';
        const order = confirmedOrder();
        const other = confirmedOrder({ _id: oid(902), conversion_id: 98 });
        await h.insertOrders([order, other]);
        const logger = lockLogger();
        const from = Date.now();

        await expect(
          h
            .port()
            .lockConfirmedCashback(
              VERIFIED_PAYLOAD,
              'after_reconciliation',
              logger,
            ),
        ).resolves.toBeUndefined();

        const [locked, untouched] = await h.storedOrders();
        const at = locked.locked_at as Date;
        expect(at).toBeInstanceOf(Date);
        expect(at.getTime()).toBeGreaterThanOrEqual(from);
        expect(at.getTime()).toBeLessThanOrEqual(Date.now());
        expect(locked).toEqual({
          ...order,
          locked_cashback: 50,
          locked_payout: 100,
          locked_at: at,
        });
        expect(untouched).toEqual(other);
        expect(logger.lines).toEqual([
          [
            'log',
            'cashback_locked conversion_id=99 stage=after_reconciliation',
          ],
        ]);
      });

      it('locks an uncapped order at its payout less the saved fee', async () => {
        process.env[LOCK_SWITCH] = '1';
        const order = without(confirmedOrder(), 'terms_max_cap');
        await h.insertOrders([order]);
        const logger = lockLogger();

        await h
          .port()
          .lockConfirmedCashback(
            VERIFIED_PAYLOAD,
            'after_reconciliation',
            logger,
          );

        const [locked] = await h.storedOrders();
        expect(locked).toEqual({
          ...order,
          locked_cashback: 80,
          locked_payout: 100,
          locked_at: expect.any(Date),
        });
      });

      it('locks an order whose saved cap is Off at the Fee Structure limit', async () => {
        process.env[LOCK_SWITCH] = '1';
        const order = confirmedOrder({ terms_max_cap: 0 });
        await h.insertOrders([order]);
        await h.insertFeeStructures([
          { _id: oid(950), system: 20, max_cap: 30 },
        ]);
        const logger = lockLogger();

        await h
          .port()
          .lockConfirmedCashback(
            VERIFIED_PAYLOAD,
            'after_reconciliation',
            logger,
          );

        const [locked] = await h.storedOrders();
        expect(locked).toEqual({
          ...order,
          locked_cashback: 30,
          locked_payout: 100,
          locked_at: expect.any(Date),
        });
      });

      it('leaves an order already locked as it is, and writes no line', async () => {
        process.env[LOCK_SWITCH] = '1';
        const order = confirmedOrder({
          locked_cashback: 12,
          locked_payout: 15,
          locked_at: minutesAgo(60),
        });
        await h.insertOrders([order]);
        const logger = lockLogger();

        await h
          .port()
          .lockConfirmedCashback(
            VERIFIED_PAYLOAD,
            'after_reconciliation',
            logger,
          );

        expect(await h.storedOrders()).toEqual([order]);
        expect(logger.lines).toEqual([]);
      });

      it('warns and swallows a store failure, so the resolution goes on', async () => {
        process.env[LOCK_SWITCH] = '1';
        const logger = lockLogger();

        await expect(
          h
            .brokenPort()
            .lockConfirmedCashback(
              VERIFIED_PAYLOAD,
              'after_reconciliation',
              logger,
            ),
        ).resolves.toBeUndefined();

        expect(logger.lines).toHaveLength(1);
        expect(logger.lines[0][0]).toBe('warn');
        expect(logger.lines[0][1]).toMatch(
          /^cashback_lock_failed conversion_id=99 stage=after_reconciliation reason=\w+$/,
        );
      });
    });
  });
}
