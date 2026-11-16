import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NotificationSkipCountKey,
  NotificationSkipCountPort,
} from './notification-skip-count.port';

/**
 * The contract every `NotificationSkipCountPort` adapter keeps (#6400
 * Part 2). The MongoDB adapter runs it now; a later adapter runs the same
 * suite.
 */
export interface NotificationSkipCountContractHarness {
  /** A port over a store that has the unique key. */
  port(): NotificationSkipCountPort;
  /** A port over a store that has the collection and no unique key. */
  unindexedPort(): NotificationSkipCountPort;
  /** A port over a store that has no collection at all. */
  missingCollectionPort(): NotificationSkipCountPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): NotificationSkipCountPort;
}

const OPTIONS = { maxTimeMS: 5_000 };
const KEY: NotificationSkipCountKey = {
  day: '2026-11-01',
  event_key: 'withdrawal.paid',
  channel: 'email',
  reason: 'opted_out',
};

export function describeNotificationSkipCountPortContract(
  name: string,
  harness: () => NotificationSkipCountContractHarness,
): void {
  describe(`NotificationSkipCountPort contract: ${name}`, () => {
    let h: NotificationSkipCountContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('creates the row at 1 and adds 1 on each later call, one row per key, holding the key and the count only', async () => {
      const port = h.port();
      await port.increment(KEY, OPTIONS);
      await port.increment(KEY, OPTIONS);
      await port.increment({ ...KEY, reason: 'duplicate' }, OPTIONS);
      const stored = await h.stored();
      expectPlainRow(stored);
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining([
          { ...KEY, count: 2 },
          { ...KEY, reason: 'duplicate', count: 1 },
        ]),
      );
    });

    it('answers nothing from increment', async () => {
      await expect(h.port().increment(KEY, OPTIONS)).resolves.toBeUndefined();
    });

    it('counts every call when 20 arrive at once on one key: one row at 20, none refused (the server retries a losing upsert)', async () => {
      const port = h.port();
      await Promise.all(
        Array.from({ length: 20 }, () => port.increment(KEY, OPTIONS)),
      );
      expect(await h.stored()).toEqual([{ ...KEY, count: 20 }]);
    });

    it('answers true when the unique key exists', async () => {
      await expect(h.port().uniqueKeyReady(OPTIONS)).resolves.toBe(true);
    });

    it('answers false, and does not throw, when the key is missing or the collection is', async () => {
      await expect(h.unindexedPort().uniqueKeyReady(OPTIONS)).resolves.toBe(
        false,
      );
      await expect(
        h.missingCollectionPort().uniqueKeyReady(OPTIONS),
      ).resolves.toBe(false);
    });

    it('throws from every method when the database fails, never false or an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.increment(KEY, OPTIONS)).rejects.toThrow();
      await expect(port.uniqueKeyReady(OPTIONS)).rejects.toThrow();
    });
  });
}
