import { Types } from 'mongoose';

import { describeRowClaimContract } from 'src/data-access/row-claim.contract';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  PushOutboxInsert,
  PushOutboxPort,
  PushOutboxRow,
} from './push-outbox.port';

/**
 * The contract every `PushOutboxPort` adapter keeps (#6557 measurement). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 */
export interface PushOutboxContractHarness {
  port(): PushOutboxPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id`, `__v` and the timestamps. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A row stored outside the port, with these fields over a due, retryable row. */
  store(fields: Partial<PushOutboxRow>): Promise<Types.ObjectId>;
  /** One row by id, read outside the port. */
  read(id: Types.ObjectId): Promise<PushOutboxRow | null>;
  brokenPort(): PushOutboxPort;
}

const T0 = new Date('2026-11-01T10:00:00.000Z');
const LEASE_MS = 60_000;

function insert(
  key: string,
  over: Partial<PushOutboxInsert> = {},
): PushOutboxInsert {
  return {
    user_id: new Types.ObjectId(),
    device_id: new Types.ObjectId(),
    transport: 'expo',
    idempotency_key: key,
    payload: { title: 'Paid', body: 'Your withdrawal was paid.' },
    locale: 'th',
    status: 'retryable',
    attempts: 1,
    available_at: T0,
    ...over,
  };
}

export function describePushOutboxPortContract(
  name: string,
  harness: () => PushOutboxContractHarness,
): void {
  describe(`PushOutboxPort contract: ${name}`, () => {
    let h: PushOutboxContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('queues a row whole, and a second row with the same idempotency key is a duplicate that changes nothing', async () => {
      const port = h.port();
      const first = insert('k1', { error_class: 'timeout' });
      await expect(port.insertRetry(first)).resolves.toBe('inserted');
      await expect(
        port.insertRetry(insert('k1', { locale: 'en', attempts: 9 })),
      ).resolves.toBe('duplicate');
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          idempotency_key: 'k1',
          status: 'retryable',
          locale: 'th',
          attempts: 1,
          error_class: 'timeout',
          payload: first.payload,
        }),
      ]);
    });

    const ids = new Map<string, Types.ObjectId>();
    let seq = 0;
    const store = async (fields: Partial<PushOutboxRow>) => {
      seq += 1;
      const id = await h.store({ idempotency_key: `seed-${seq}`, ...fields });
      ids.set(String(id), id);
      return String(id);
    };
    describeRowClaimContract(
      `${name} push outbox`,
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

    it('claims a stored row whole and plain, with the attempt added', async () => {
      const claimed = await h.store({ attempts: 2 });
      const row = await h.port().claimNext('t', T0, LEASE_MS);
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          _id: claimed,
          status: 'leased',
          lease_token: 't',
          attempts: 3,
          locale: 'th',
        }),
      );
    });

    it('hands a claimed row back for later, claim fields cleared, only for its holder', async () => {
      const id = await h.store({});
      await h.port().claimNext('a', T0, LEASE_MS);
      const later = new Date(T0.getTime() + 30_000);
      await h.port().retryLater(id, 'stale', later, 'ignored');
      expect((await h.read(id))?.status).toBe('leased');
      await h.port().retryLater(id, 'a', later, 'timeout');
      expect(await h.read(id)).toEqual(
        expect.objectContaining({
          status: 'retryable',
          available_at: later,
          error_class: 'timeout',
        }),
      );
      expect((await h.read(id))?.lease_token).toBeUndefined();
      expect((await h.read(id))?.lease_expires_at).toBeUndefined();
    });

    it('settles quarantined with the error class, and keeps the row', async () => {
      const id = await h.store({});
      await h.port().claimNext('a', T0, LEASE_MS);
      await h.port().settle(id, 'a', 'quarantined', T0, 'malformed_payload');
      expect(await h.read(id)).toEqual(
        expect.objectContaining({
          status: 'quarantined',
          completed_at: T0,
          error_class: 'malformed_payload',
        }),
      );
    });

    it('completes every open row of the pruned devices whatever its claim, and no other', async () => {
      const gone = new Types.ObjectId();
      const kept = new Types.ObjectId();
      const retryable = await h.store({ device_id: gone });
      const leased = await h.store({
        device_id: gone,
        status: 'leased',
        lease_token: 'x',
        lease_expires_at: new Date(T0.getTime() + 1_000),
      });
      const done = await h.store({ device_id: gone, status: 'quarantined' });
      const other = await h.store({ device_id: kept });
      await h.port().completeForDevices([gone], T0);
      expect(await h.read(retryable)).toEqual(
        expect.objectContaining({
          status: 'completed',
          error_class: 'device_pruned',
          completed_at: T0,
        }),
      );
      const leasedRow = await h.read(leased);
      expect(leasedRow?.status).toBe('completed');
      expect(leasedRow?.lease_token).toBeUndefined();
      // The holder's later settle finds no claim to match.
      await h.port().settle(leased, 'x', 'quarantined', T0, 'late');
      expect((await h.read(leased))?.status).toBe('completed');
      expect((await h.read(done))?.status).toBe('quarantined');
      expect((await h.read(other))?.status).toBe('retryable');
    });

    it('prunes completed rows finished at or before the cutoff, never quarantined ones', async () => {
      const old = await h.store({ status: 'completed', completed_at: T0 });
      const fresh = await h.store({
        status: 'completed',
        completed_at: new Date(T0.getTime() + 1),
      });
      const parked = await h.store({ status: 'quarantined', completed_at: T0 });
      await h.port().pruneCompleted(T0);
      expect(await h.read(old)).toBeNull();
      expect(await h.read(fresh)).not.toBeNull();
      expect(await h.read(parked)).not.toBeNull();
    });

    it('throws from every method when the database fails, never an empty answer or a duplicate', async () => {
      const port = h.brokenPort();
      const id = new Types.ObjectId();
      await expect(port.insertRetry(insert('k'))).rejects.toThrow();
      await expect(port.claimNext('a', T0, LEASE_MS)).rejects.toThrow();
      await expect(port.retryLater(id, 'a', T0)).rejects.toThrow();
      await expect(port.settle(id, 'a', 'completed', T0)).rejects.toThrow();
      await expect(port.completeForDevices([id], T0)).rejects.toThrow();
      await expect(port.pruneCompleted(T0)).rejects.toThrow();
    });
  });
}
