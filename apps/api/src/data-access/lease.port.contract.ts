import { Lease, LeaseLostError, LeasePort } from './lease.port';
import type { TransactionPort, TransactionToken } from './transaction.port';

/**
 * The behaviour every `LeasePort` adapter keeps (#6557 Q3). The MongoDB
 * adapter runs it now; a Postgres adapter runs the same suite.
 *
 * `port()` is the same adapter for the whole test: the fence remembers the
 * ttl of the handle that adapter minted.
 */
export interface LeaseRow {
  lease_key: string;
  owner_token: string;
  expires_at?: Date;
  fenced_writes?: number;
}

export interface LeaseContractHarness {
  port(): LeasePort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  stored(key: string): Promise<LeaseRow | null>;
  /** Move this lease's expiry to a time the database clock has already passed. */
  expire(key: string): Promise<void>;
  /** A row with an owner and no expiry. The database clock must treat it as free. */
  seedWithoutExpiry(key: string, ownerToken: string): Promise<void>;
  writeMarker(tx: TransactionToken, id: string): Promise<void>;
  markerCommitted(id: string): Promise<boolean>;
  brokenPort(): LeasePort;
  /** The same record shape with the unique lease key absent. */
  unindexedPort(): LeasePort;
}

const HOLD_MS = 60_000;
const SLOW_TTL_MS = 15_000;
const SLOW_RUN_MS = 18_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function hold(
  h: LeaseContractHarness,
  key: string,
  ttlMs = HOLD_MS,
): Promise<Lease> {
  const lease = await h.port().acquire(key, ttlMs);
  expect(lease).not.toBeNull();
  return lease as Lease;
}

export function describeLeasePortContract(
  name: string,
  harness: () => LeaseContractHarness,
): void {
  describe(`LeasePort contract: ${name}`, () => {
    let h: LeaseContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('gives exactly one of the concurrent acquirers the lease', async () => {
      for (let round = 0; round < 5; round += 1) {
        await h.reset();
        const key = `race-${round}`;
        const results = await Promise.all(
          Array.from({ length: 8 }, () => h.port().acquire(key, HOLD_MS)),
        );
        const winners = results.filter((lease) => lease !== null);
        expect(winners).toHaveLength(1);
        expect((await h.stored(key))?.owner_token).toBe(winners[0]?.ownerToken);
      }
    });

    it('does not re-enter: a second acquire while it is held returns null and keeps the token', async () => {
      const first = await hold(h, 'reenter');
      expect(await h.port().acquire('reenter', HOLD_MS)).toBeNull();
      expect((await h.stored('reenter'))?.owner_token).toBe(first.ownerToken);
    });

    it('a takeover happens only once the database clock has passed expiry', async () => {
      const first = await hold(h, 'takeover');
      expect(await h.port().acquire('takeover', HOLD_MS)).toBeNull();
      await h.expire('takeover');
      const second = await hold(h, 'takeover');
      expect(second.ownerToken).not.toBe(first.ownerToken);
      expect((await h.stored('takeover'))?.owner_token).toBe(second.ownerToken);
    });

    it('takes a record that has no expiry', async () => {
      await h.seedWithoutExpiry('bare', 'previous-owner');
      const lease = await hold(h, 'bare');
      expect(lease.ownerToken).not.toBe('previous-owner');
    });

    it('stamps acquire and renew from the database clock when this host clock is behind', async () => {
      const realNow = Date.now.bind(Date);
      const behind = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() - 120_000);
      let lease: Lease | null = null;
      try {
        lease = await h.port().acquire('clock', HOLD_MS);
        expect(lease).not.toBeNull();
        expect(await h.port().renew(lease as Lease, HOLD_MS)).toBe(true);
      } finally {
        behind.mockRestore();
      }
      const left =
        ((await h.stored('clock'))?.expires_at?.getTime() ?? 0) - Date.now();
      expect(left).toBeGreaterThan(HOLD_MS - 5_000);
      expect(left).toBeLessThanOrEqual(HOLD_MS + 5_000);
      expect(await h.port().acquire('clock', HOLD_MS)).toBeNull();
    });

    it('release keeps the record, and the next take mints a new token on the database clock', async () => {
      const first = await hold(h, 'release');
      const realNow = Date.now.bind(Date);
      const ahead = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() + 120_000);
      try {
        expect(await h.port().release(first)).toBe(true);
      } finally {
        ahead.mockRestore();
      }
      const kept = await h.stored('release');
      expect(kept?.lease_key).toBe('release');
      expect(kept?.owner_token).toBe(first.ownerToken);
      const next = await hold(h, 'release');
      expect(next.ownerToken).not.toBe(first.ownerToken);
    });

    it('an old holder cannot renew or assert after a takeover, and its run commits nothing', async () => {
      const first = await hold(h, 'lost');
      await h.expire('lost');
      const taker = await hold(h, 'lost');
      await expect(h.port().assertHeld(taker)).resolves.toBeUndefined();
      expect(await h.port().renew(taker, HOLD_MS)).toBe(true);
      expect(await h.port().renew(first, HOLD_MS)).toBe(false);
      await expect(h.port().assertHeld(first)).rejects.toBeInstanceOf(
        LeaseLostError,
      );
      await expect(
        h.transactions().run(async (tx) => {
          await h.writeMarker(tx, 'lost-fence');
          await h.port().assertInRun(first, tx);
        }),
      ).rejects.toBeInstanceOf(LeaseLostError);
      expect(await h.markerCommitted('lost-fence')).toBe(false);
      expect((await h.stored('lost'))?.owner_token).toBe(taker.ownerToken);
    });

    it('a takeover started during assertInRun waits for the run, then sees the committed fence', async () => {
      const holder = await hold(h, 'fence');
      // The committed expiry is already past, so the other acquire matches the
      // row and has to write it. The fence's write is what makes it wait.
      await h.expire('fence');
      let takeover = Promise.resolve<Lease | null>(null);
      let resolvedDuringRun = false;
      await h.transactions().run(async (tx) => {
        await h.port().assertInRun(holder, tx);
        takeover = h
          .port()
          .acquire('fence', HOLD_MS)
          .then(
            (value) => {
              resolvedDuringRun = true;
              return value;
            },
            (error: unknown) => {
              resolvedDuringRun = true;
              throw error;
            },
          );
        await sleep(1_500);
        expect(resolvedDuringRun).toBe(false);
      });
      expect(await takeover).toBeNull();
      expect((await h.stored('fence'))?.fenced_writes).toBe(1);
      expect((await h.stored('fence'))?.owner_token).toBe(holder.ownerToken);
      await h.expire('fence');
      const taker = await hold(h, 'fence');
      expect(taker.ownerToken).not.toBe(holder.ownerToken);
      expect((await h.stored('fence'))?.fenced_writes).toBe(1);
      expect((await h.stored('fence'))?.owner_token).toBe(taker.ownerToken);
    });

    it('inside a slow run, assertInRun expiry is the database clock at the fence', async () => {
      const holder = await hold(h, 'slow', SLOW_TTL_MS);
      await h.transactions().run(async (tx) => {
        await sleep(SLOW_RUN_MS);
        const realNow = Date.now.bind(Date);
        const behind = jest
          .spyOn(Date, 'now')
          .mockImplementation(() => realNow() - 120_000);
        try {
          await h.port().assertInRun(holder, tx);
        } finally {
          behind.mockRestore();
        }
      });
      const left =
        ((await h.stored('slow'))?.expires_at?.getTime() ?? 0) - Date.now();
      expect(left).toBeGreaterThan(SLOW_TTL_MS - 5_000);
      expect(left).toBeLessThanOrEqual(SLOW_TTL_MS + 5_000);
      expect(await h.port().acquire('slow', SLOW_TTL_MS)).toBeNull();
      expect((await h.stored('slow'))?.fenced_writes).toBe(1);
    });

    it('storageReady is true only when the unique lease key exists', async () => {
      expect(await h.port().storageReady({ maxTimeMS: 1_000 })).toBe(true);
      expect(await h.unindexedPort().storageReady({ maxTimeMS: 1_000 })).toBe(
        false,
      );
    });

    it('a database failure throws from every method instead of an empty answer', async () => {
      const broken = h.brokenPort();
      const handle = new Lease('broken', 'nobody');
      await expect(broken.acquire('broken', HOLD_MS)).rejects.toThrow();
      await expect(broken.renew(handle, HOLD_MS)).rejects.toThrow();
      await expect(broken.release(handle)).rejects.toThrow();
      await expect(broken.assertHeld(handle)).rejects.toThrow();
      await expect(broken.storageReady({ maxTimeMS: 1_000 })).rejects.toThrow();
      await expect(
        h.transactions().run((tx) => broken.assertInRun(handle, tx)),
      ).rejects.toThrow();
    });
  });
}
