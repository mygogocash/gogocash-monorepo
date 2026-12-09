import { createHash } from 'node:crypto';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import type {
  RevenueCatWebhookInboxPort,
  RevenueCatWebhookInboxStatus,
} from './revenuecat-webhook-inbox.port';

/**
 * The contract every adapter of `RevenueCatWebhookInboxPort` (#6404 Part 5)
 * keeps. An in-memory store runs it in CI
 * (`revenuecat-webhook-inbox.port.contract.fake.spec.ts`); a real replica
 * set runs it with `npm run test:mongo`
 * (`revenuecat-webhook-inbox.port.contract.mongo.spec.ts`), with the inbox's
 * unique event id index built, so the duplicate fence is the server's own.
 * Data is synthetic.
 *
 * Every clause of every filter has a decoy that differs from a wanted row in
 * that clause alone, stored BEFORE the wanted row, so a dropped clause
 * changes an answer or a row, not only a command: the event id (another
 * event's row that every other clause takes), the lease id (the row held by
 * another lease) and the status (a row under the lease in each other
 * status). Every value of the claim's `$in` and both branches of its `$or`
 * have a row taken only through them, and the lease expiry is tested at
 * `now`, a millisecond on each side and a minute before. No write inserts a row
 * for an event the inbox does not hold. Every method propagates the original
 * store error.
 * The insert and claim also reject values that fail the store's validation.
 */
type Row = Record<string, unknown>;

export interface RevenueCatWebhookInboxContractHarness {
  port(): RevenueCatWebhookInboxPort;
  /** The port over a broken store, with an observer for the original store error. */
  brokenPort(
    observeStoreError: (error: Error) => void,
  ): RevenueCatWebhookInboxPort;
  /** Empties the inbox; its unique event id index stays. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in order. */
  store(...rows: Row[]): Promise<void>;
  /** The rows as stored, in any order, without `_id`, `__v`, `createdAt` and `updatedAt`. */
  rows(): Promise<Row[]>;
  /** Set false on typed SQL schemas where `status` is `NOT NULL` (cannot be omitted). */
  supportsMissingStatus?: boolean;
}

const MINUTE = 60_000;
const NOW = new Date('2026-11-29T05:00:00.000Z');
const at = (delta: number) => new Date(NOW.getTime() + delta);
/** The expiry a claim hands in: ten minutes after `NOW`, as the webhook's. */
const EXPIRES = at(10 * MINUTE);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** A synthetic lease id, a lower-case version 4 UUID. */
const lease = (n: number) =>
  `6404abcd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const STATUSES: readonly RevenueCatWebhookInboxStatus[] = [
  'received',
  'processing',
  'processed',
  'unmatched',
  'failed',
];

/** A row without the keys whose value is undefined (the driver stores them as null). */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** An event's row as the webhook first stores it. */
const received = (eventId: string, fields: Row = {}): Row =>
  defined({
    event_id: eventId,
    event_type: 'INITIAL_PURCHASE',
    body_sha256: sha(`body of ${eventId}`),
    status: 'received',
    ...fields,
  });

/** An event's row held by lease `n` until `expiresAt`. */
const held = (
  eventId: string,
  n: number,
  expiresAt: Date,
  fields: Row = {},
): Row =>
  received(eventId, {
    status: 'processing',
    processing_started_at: at(-MINUTE),
    processing_expires_at: expiresAt,
    processing_lease_id: lease(n),
    ...fields,
  });

/** The row a claim by lease `n` at `NOW` leaves. */
const claimedBy = (eventId: string, n: number, fields: Row = {}): Row =>
  received(eventId, {
    status: 'processing',
    processing_started_at: NOW,
    processing_expires_at: EXPIRES,
    processing_lease_id: lease(n),
    ...fields,
  });

const byEventId = (rows: Row[]): Row[] =>
  [...rows].sort((a, b) =>
    String(a.event_id) < String(b.event_id)
      ? -1
      : String(a.event_id) > String(b.event_id)
        ? 1
        : 0,
  );

const claimOf = (eventId: string, n: number) => ({
  eventId,
  leaseId: lease(n),
  now: NOW,
  expiresAt: EXPIRES,
});

export function describeRevenueCatWebhookInboxPortContract(
  name: string,
  makeHarness: () => RevenueCatWebhookInboxContractHarness,
): void {
  describe(`RevenueCatWebhookInboxPort contract: ${name}`, () => {
    const h = makeHarness();
    beforeEach(() => h.reset());
    const rowsNow = async () => byEventId(await h.rows());

    describe('findEvent', () => {
      it("answers the event's body hash and status as stored, nothing else (decoy: another event's row, stored first)", async () => {
        await h.store(
          received('decoy', { status: 'processed' }),
          held('delivery', 1, EXPIRES, {
            failure_code: 'EarlierFailure',
            processed_at: at(-2 * MINUTE),
          }),
        );
        const row = await h.port().findEvent('delivery');
        expect(row).toStrictEqual({
          body_sha256: sha('body of delivery'),
          status: 'processing',
        });
        expectExactPortRow(row, ['body_sha256', 'status']);
      });

      it.each(STATUSES)('answers the status %s as stored', async (status) => {
        await h.store(received('decoy'), received('delivery', { status }));
        await expect(h.port().findEvent('delivery')).resolves.toStrictEqual({
          body_sha256: sha('body of delivery'),
          status,
        });
      });

      if (h.supportsMissingStatus !== false) {
        it('answers the hydrated received default when raw status is absent', async () => {
          const row = received('delivery', { status: undefined });
          await h.store(row);
          await expect(h.port().findEvent('delivery')).resolves.toStrictEqual({
            body_sha256: row.body_sha256,
            status: 'received',
          });
          expect(await rowsNow()).toStrictEqual([row]);
        });
      }

      it('answers null when no row holds the event id (decoys: the id in another case, and the id with a suffix)', async () => {
        await h.store(received('Delivery'), received('delivery-2'));
        await expect(h.port().findEvent('delivery')).resolves.toBeNull();
      });
    });

    describe('insertReceived', () => {
      const receipt = {
        body_sha256: sha('new body'),
        event_id: 'delivery',
        event_type: 'RENEWAL',
      };

      it("stores the event's row as received with only the given fields, and answers 'inserted' (another event's row stays)", async () => {
        const other = held('decoy', 1, EXPIRES);
        await h.store(other);
        await expect(h.port().insertReceived(receipt)).resolves.toBe(
          'inserted',
        );
        expect(await rowsNow()).toStrictEqual(
          byEventId([other, { ...receipt, status: 'received' }]),
        );
      });

      it.each(STATUSES)(
        "answers 'duplicate' and changes nothing when the event's row is %s, whatever its body",
        async (status) => {
          const existing = held('delivery', 1, EXPIRES, {
            status,
            body_sha256: sha('first body'),
          });
          await h.store(existing);
          await expect(h.port().insertReceived(receipt)).resolves.toBe(
            'duplicate',
          );
          expect(await rowsNow()).toStrictEqual([existing]);
        },
      );

      it("answers 'inserted' to one of two inserts of one event at once and 'duplicate' to the other, keeping one row", async () => {
        const answers = await Promise.all([
          h.port().insertReceived({ ...receipt, body_sha256: sha('first') }),
          h.port().insertReceived({ ...receipt, body_sha256: sha('second') }),
        ]);
        expect([...answers].sort()).toStrictEqual(['duplicate', 'inserted']);
        const won = answers[0] === 'inserted' ? 'first' : 'second';
        expect(await rowsNow()).toStrictEqual([
          { ...receipt, body_sha256: sha(won), status: 'received' },
        ]);
      });

      it("rejects a body hash the store's rules refuse (not 64 hex characters), instead of answering 'duplicate', and stores nothing", async () => {
        await expect(
          h.port().insertReceived({ ...receipt, body_sha256: 'not-a-sha-256' }),
        ).rejects.toBeDefined();
        expect(await rowsNow()).toStrictEqual([]);
      });
    });

    describe('claim', () => {
      it("takes a received row: processing, started now, held by the lease until the expiry (another event's received row, stored first, stays)", async () => {
        const other = received('decoy');
        await h.store(other, received('delivery'));
        await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
          true,
        );
        expect(await rowsNow()).toStrictEqual(
          byEventId([other, claimedBy('delivery', 2)]),
        );
      });

      it('takes a failed row, and removes its failure code and processed time', async () => {
        await h.store(
          received('delivery', {
            status: 'failed',
            failure_code: 'EarlierFailure',
            processed_at: at(-MINUTE),
          }),
        );
        await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
          true,
        );
        expect(await rowsNow()).toStrictEqual([claimedBy('delivery', 2)]);
      });

      it('takes a received row whatever lease it still stores, replacing it', async () => {
        await h.store(held('delivery', 1, EXPIRES, { status: 'received' }));
        await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
          true,
        );
        expect(await rowsNow()).toStrictEqual([claimedBy('delivery', 2)]);
      });

      it.each([
        ['one minute before now', at(-MINUTE)],
        ['one millisecond before now', at(-1)],
        ['exactly at now', NOW],
      ])(
        'replaces a processing lease that expired %s',
        async (_, expiresAt) => {
          await h.store(held('delivery', 1, expiresAt));
          await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
            true,
          );
          expect(await rowsNow()).toStrictEqual([claimedBy('delivery', 2)]);
        },
      );

      if (h.supportsMissingStatus !== false) {
        it('answers false and changes nothing when raw status is absent', async () => {
          const row = received('delivery', { status: undefined });
          await h.store(row);
          await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
            false,
          );
          expect(await rowsNow()).toStrictEqual([row]);
        });
      }

      it.each([
        ['a lease that expires one millisecond after now', at(1)],
        ['no expiry stored', undefined],
      ])(
        'answers false and changes nothing for a processing row with %s',
        async (_, expiresAt) => {
          const row = held('delivery', 1, EXPIRES, {
            processing_expires_at: expiresAt,
          });
          await h.store(row);
          await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
            false,
          );
          expect(await rowsNow()).toStrictEqual([row]);
        },
      );

      it.each(['processed', 'unmatched'])(
        'answers false and changes nothing for a %s row, even under an expired lease',
        async (status) => {
          const row = held('delivery', 1, at(-MINUTE), {
            status,
            processed_at: at(-MINUTE),
          });
          await h.store(row);
          await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
            false,
          );
          expect(await rowsNow()).toStrictEqual([row]);
        },
      );

      it("answers false and stores nothing for an event the inbox does not hold (another event's received row stays)", async () => {
        const other = received('decoy');
        await h.store(other);
        await expect(h.port().claim(claimOf('delivery', 2))).resolves.toBe(
          false,
        );
        expect(await rowsNow()).toStrictEqual([other]);
      });

      it("rejects a lease id the store's rules refuse (not a version 4 UUID), instead of answering false, and changes nothing", async () => {
        const row = received('delivery');
        await h.store(row);
        await expect(
          h.port().claim({ ...claimOf('delivery', 2), leaseId: 'not-a-lease' }),
        ).rejects.toBeDefined();
        expect(await rowsNow()).toStrictEqual([row]);
      });

      it('gives the lease to one of two claims of one row at once, and false to the other', async () => {
        await h.store(received('delivery'));
        const answers = await Promise.all([
          h.port().claim(claimOf('delivery', 1)),
          h.port().claim(claimOf('delivery', 2)),
        ]);
        expect([...answers].sort()).toStrictEqual([false, true]);
        expect(await rowsNow()).toStrictEqual([
          claimedBy('delivery', answers[0] ? 1 : 2),
        ]);
      });
    });

    describe('settle', () => {
      it.each(['processed', 'unmatched'] as const)(
        "ends the lease as %s at the processed time, without a failure code or lease fields (another event's row under the same lease, stored first, stays)",
        async (status) => {
          const other = held('decoy', 1, EXPIRES);
          await h.store(
            other,
            held('delivery', 1, EXPIRES, { failure_code: 'EarlierFailure' }),
          );
          await h.port().settle({
            eventId: 'delivery',
            leaseId: lease(1),
            status,
            processedAt: NOW,
          });
          expect(await rowsNow()).toStrictEqual(
            byEventId([
              other,
              received('delivery', { status, processed_at: NOW }),
            ]),
          );
        },
      );

      it('changes nothing when another lease holds the row', async () => {
        const row = held('delivery', 1, EXPIRES);
        await h.store(row);
        await h.port().settle({
          eventId: 'delivery',
          leaseId: lease(2),
          status: 'processed',
          processedAt: NOW,
        });
        expect(await rowsNow()).toStrictEqual([row]);
      });

      it.each(STATUSES.filter((status) => status !== 'processing'))(
        'changes nothing when the row stores the lease but is %s',
        async (status) => {
          const row = held('delivery', 1, EXPIRES, { status });
          await h.store(row);
          await h.port().settle({
            eventId: 'delivery',
            leaseId: lease(1),
            status: 'processed',
            processedAt: NOW,
          });
          expect(await rowsNow()).toStrictEqual([row]);
        },
      );

      it('stores nothing for an event the inbox does not hold', async () => {
        await h.port().settle({
          eventId: 'delivery',
          leaseId: lease(1),
          status: 'processed',
          processedAt: NOW,
        });
        expect(await rowsNow()).toStrictEqual([]);
      });
    });

    describe('settleFailed', () => {
      it("ends the lease as failed with the code, without lease fields, and keeps the row's other fields (another event's row under the same lease, stored first, stays)", async () => {
        const other = held('decoy', 1, EXPIRES);
        await h.store(
          other,
          held('delivery', 1, EXPIRES, { processed_at: at(-MINUTE) }),
        );
        await h.port().settleFailed({
          eventId: 'delivery',
          leaseId: lease(1),
          failureCode: 'LedgerWriteFailed',
        });
        expect(await rowsNow()).toStrictEqual(
          byEventId([
            other,
            received('delivery', {
              status: 'failed',
              failure_code: 'LedgerWriteFailed',
              processed_at: at(-MINUTE),
            }),
          ]),
        );
      });

      it('changes nothing when another lease holds the row', async () => {
        const row = held('delivery', 1, EXPIRES);
        await h.store(row);
        await h.port().settleFailed({
          eventId: 'delivery',
          leaseId: lease(2),
          failureCode: 'LedgerWriteFailed',
        });
        expect(await rowsNow()).toStrictEqual([row]);
      });

      it.each(STATUSES.filter((status) => status !== 'processing'))(
        'changes nothing when the row stores the lease but is %s',
        async (status) => {
          const row = held('delivery', 1, EXPIRES, { status });
          await h.store(row);
          await h.port().settleFailed({
            eventId: 'delivery',
            leaseId: lease(1),
            failureCode: 'LedgerWriteFailed',
          });
          expect(await rowsNow()).toStrictEqual([row]);
        },
      );

      it('stores nothing for an event the inbox does not hold', async () => {
        await h.port().settleFailed({
          eventId: 'delivery',
          leaseId: lease(1),
          failureCode: 'LedgerWriteFailed',
        });
        expect(await rowsNow()).toStrictEqual([]);
      });
    });

    describe('a store that is down', () => {
      const calls: Array<
        [string, (port: RevenueCatWebhookInboxPort) => Promise<unknown>]
      > = [
        ['findEvent', (p) => p.findEvent('delivery')],
        [
          'insertReceived',
          (p) =>
            p.insertReceived({
              body_sha256: sha('body'),
              event_id: 'delivery',
              event_type: 'RENEWAL',
            }),
        ],
        ['claim', (p) => p.claim(claimOf('delivery', 1))],
        [
          'settle',
          (p) =>
            p.settle({
              eventId: 'delivery',
              leaseId: lease(1),
              status: 'processed',
              processedAt: NOW,
            }),
        ],
        [
          'settleFailed',
          (p) =>
            p.settleFailed({
              eventId: 'delivery',
              leaseId: lease(1),
              failureCode: 'LedgerWriteFailed',
            }),
        ],
      ];

      it('covers every method of the port', () => {
        const methods = Object.getOwnPropertyNames(
          Object.getPrototypeOf(h.port()),
        ).filter((key) => key !== 'constructor');
        expect(calls.map(([method]) => method).sort()).toStrictEqual(
          methods.sort(),
        );
      });

      it.each(calls)(
        '%s propagates the original store error',
        async (_, call) => {
          const observeStoreError = jest.fn<void, [Error]>();
          const operation = call(h.brokenPort(observeStoreError));
          await expect(operation).rejects.toBeDefined();
          expect(observeStoreError).toHaveBeenCalledTimes(1);
          await expect(operation).rejects.toBe(
            observeStoreError.mock.calls[0][0],
          );
        },
      );
    });
  });
}
