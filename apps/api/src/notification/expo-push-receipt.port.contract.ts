import { Types } from 'mongoose';

import { describeRowClaimContract } from 'src/data-access/row-claim.contract';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  ExpoPushReceiptPort,
  ExpoPushReceiptRow,
} from './expo-push-receipt.port';

/**
 * The contract every `ExpoPushReceiptPort` adapter keeps (#6557 measurement).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 */
export interface ExpoPushReceiptContractHarness {
  port(): ExpoPushReceiptPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id`, `__v` and the timestamps. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A row stored outside the port, with these fields over a due, pending row. */
  store(fields: Partial<ExpoPushReceiptRow>): Promise<Types.ObjectId>;
  read(id: Types.ObjectId): Promise<ExpoPushReceiptRow | null>;
  brokenPort(): ExpoPushReceiptPort;
}

const T0 = new Date('2026-11-01T10:00:00.000Z');
const LEASE_MS = 60_000;

export function describeExpoPushReceiptPortContract(
  name: string,
  harness: () => ExpoPushReceiptContractHarness,
): void {
  describe(`ExpoPushReceiptPort contract: ${name}`, () => {
    let h: ExpoPushReceiptContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const ids = new Map<string, Types.ObjectId>();
    let seq = 0;
    const store = async (fields: Partial<ExpoPushReceiptRow>) => {
      seq += 1;
      const id = await h.store({ receipt_id: `seed-${seq}`, ...fields });
      ids.set(String(id), id);
      return String(id);
    };
    describeRowClaimContract(
      `${name} expo receipts`,
      () => ({
        reset: async () => {
          await h.reset();
          ids.clear();
        },
        seedDue: (dueAts) =>
          Promise.all(dueAts.map((d) => store({ available_at: d }))),
        seedHeld: (expiresAt) =>
          store({
            status: 'leased',
            lease_token: 'other',
            lease_expires_at: expiresAt,
            available_at: new Date(0),
          }),
        claim: async (token, now) => {
          const row = await h.port().claimNext(token, now, LEASE_MS);
          if (row) expectPlainRow(row);
          return row ? String(row._id) : null;
        },
        finish: (id, token) =>
          h.port().settle(ids.get(id)!, token, 'completed', T0),
        stateOf: async (id) => {
          const row = (await h.read(ids.get(id)!))!;
          return {
            held: row.status === 'leased',
            token: row.lease_token,
            expiresAt: row.lease_expires_at,
            finished:
              row.status === 'completed' || row.status === 'quarantined',
            attempts: row.attempts,
          };
        },
      }),
      { ordered: true },
    );

    it('records tickets as pending and due later, and a stored receipt id keeps every field', async () => {
      const port = h.port();
      const d1 = new Types.ObjectId();
      const d2 = new Types.ObjectId();
      const due = new Date(T0.getTime() + 900_000);
      await port.recordPending([{ receiptId: 'r1', deviceId: d1 }], due);
      await port.recordPending(
        [
          { receiptId: 'r1', deviceId: d2 },
          { receiptId: 'r2', deviceId: d2 },
        ],
        new Date(due.getTime() + 1),
      );
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining([
          {
            receipt_id: 'r1',
            device_id: d1,
            status: 'pending',
            attempts: 0,
            available_at: due,
          },
          expect.objectContaining({ receipt_id: 'r2', device_id: d2 }),
        ]),
      );
    });

    it('claims pending and retryable rows that are due, and a pending row that is not due waits', async () => {
      const pending = await store({ status: 'pending', available_at: T0 });
      const retry = await store({
        status: 'retryable',
        available_at: new Date(T0.getTime() - 1),
      });
      const later = await store({
        status: 'pending',
        available_at: new Date(T0.getTime() + 1),
      });
      const first = await h.port().claimNext('a', T0, LEASE_MS);
      const second = await h.port().claimNext('a', T0, LEASE_MS);
      expect([String(first?._id), String(second?._id)]).toEqual([
        retry,
        pending,
      ]);
      await expect(h.port().claimNext('a', T0, LEASE_MS)).resolves.toBeNull();
      expect((await h.read(ids.get(later)!))?.status).toBe('pending');
    });

    it('releases a claim: retryable again, the attempt given back, only for its holder', async () => {
      const id = ids.get(await store({}))!;
      await h.port().claimNext('a', T0, LEASE_MS);
      await h.port().release(id, 'stale');
      expect(await h.read(id)).toEqual(
        expect.objectContaining({ status: 'leased', attempts: 1 }),
      );
      await h.port().release(id, 'a');
      const row = await h.read(id);
      expect(row).toEqual(
        expect.objectContaining({ status: 'retryable', attempts: 0 }),
      );
      expect(row?.lease_token).toBeUndefined();
      expect(row?.lease_expires_at).toBeUndefined();
    });

    it('hands a claimed row back for later with its error class, only for its holder', async () => {
      const id = ids.get(await store({}))!;
      await h.port().claimNext('a', T0, LEASE_MS);
      const later = new Date(T0.getTime() + 60_000);
      await h.port().retryLater(id, 'stale', later, 'x');
      expect((await h.read(id))?.status).toBe('leased');
      await h.port().retryLater(id, 'a', later, 'receipt_unavailable');
      expect(await h.read(id)).toEqual(
        expect.objectContaining({
          status: 'retryable',
          available_at: later,
          error_class: 'receipt_unavailable',
        }),
      );
    });

    it('settles quarantined with the error class, and prunes only completed rows past the cutoff', async () => {
      const q = ids.get(await store({}))!;
      await h.port().claimNext('a', T0, LEASE_MS);
      await h.port().settle(q, 'a', 'quarantined', T0, 'receipt_unavailable');
      expect(await h.read(q)).toEqual(
        expect.objectContaining({
          status: 'quarantined',
          completed_at: T0,
          error_class: 'receipt_unavailable',
        }),
      );
      const old = ids.get(
        await store({ status: 'completed', completed_at: T0 }),
      )!;
      const fresh = ids.get(
        await store({
          status: 'completed',
          completed_at: new Date(T0.getTime() + 1),
        }),
      )!;
      await h.port().pruneCompleted(T0);
      expect(await h.read(old)).toBeNull();
      expect(await h.read(fresh)).not.toBeNull();
      expect(await h.read(q)).not.toBeNull();
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      const id = new Types.ObjectId();
      await expect(port.ensureStorage()).rejects.toThrow();
      await expect(
        port.recordPending([{ receiptId: 'r', deviceId: id }], T0),
      ).rejects.toThrow();
      await expect(port.claimNext('a', T0, LEASE_MS)).rejects.toThrow();
      await expect(port.release(id, 'a')).rejects.toThrow();
      await expect(port.retryLater(id, 'a', T0, 'x')).rejects.toThrow();
      await expect(port.settle(id, 'a', 'completed', T0)).rejects.toThrow();
      await expect(port.pruneCompleted(T0)).rejects.toThrow();
    });
  });
}
