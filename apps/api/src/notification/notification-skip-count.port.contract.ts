import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  EmailSkipGroup,
  NotificationSkipCountKey,
  NotificationSkipCountPort,
} from './notification-skip-count.port';

/**
 * The contract every `NotificationSkipCountPort` adapter keeps (#6400
 * Part 2, with the window totals of Part 6). The MongoDB adapter runs it now;
 * a later adapter runs the same suite.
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

    it('answers the same with no options', async () => {
      await expect(h.port().uniqueKeyReady()).resolves.toBe(true);
      await expect(h.unindexedPort().uniqueKeyReady()).resolves.toBe(false);
      await expect(h.missingCollectionPort().uniqueKeyReady()).resolves.toBe(
        false,
      );
      await expect(h.brokenPort().uniqueKeyReady()).rejects.toThrow();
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

    describe('skipTotalsByMessage', () => {
      const WINDOW = { fromDay: '2026-10-17', toDay: '2026-11-15' };
      /** Seeds through the writer: a row ends at `times` after that many calls. */
      const bump = async (
        key: NotificationSkipCountKey,
        times: number,
      ): Promise<void> => {
        for (let n = 0; n < times; n += 1)
          await h.port().increment(key, OPTIONS);
      };
      const at = (
        day: string,
        reason = 'opted_out',
        event_key = 'withdrawal.paid',
        channel = 'email',
      ): NotificationSkipCountKey => ({ day, event_key, channel, reason });
      const sorted = (groups: EmailSkipGroup[]) =>
        [...groups].sort((a, b) =>
          JSON.stringify(a._id) < JSON.stringify(b._id) ? -1 : 1,
        );

      it('answers an empty array for an empty collection and for a window that holds no day', async () => {
        await expect(
          h.port().skipTotalsByMessage(WINDOW, OPTIONS),
        ).resolves.toEqual([]);
        await bump(at('2026-11-01'), 1);
        await expect(
          h
            .port()
            .skipTotalsByMessage(
              { fromDay: '2026-12-01', toDay: '2026-12-31' },
              OPTIONS,
            ),
        ).resolves.toEqual([]);
      });

      it('sums the days of each message, channel and reason, with the earliest day each holds, as plain rows', async () => {
        await bump(at('2026-11-01'), 2);
        await bump(at('2026-10-20'), 3);
        await bump(at('2026-11-01', 'duplicate'), 1);
        await bump(
          at('2026-11-02', 'channel_off', 'withdrawal.paid', 'push'),
          4,
        );
        await bump(at('2026-11-03', 'opted_out', 'security.new_sign_in'), 5);

        const groups = await h.port().skipTotalsByMessage(WINDOW, OPTIONS);

        expectPlainRow(groups);
        expectPlainRow(groups.map((group) => group._id));
        expect(sorted(groups)).toEqual(
          sorted([
            {
              _id: {
                event_key: 'withdrawal.paid',
                channel: 'email',
                reason: 'opted_out',
              },
              count: 5,
              first_day: '2026-10-20',
            },
            {
              _id: {
                event_key: 'withdrawal.paid',
                channel: 'email',
                reason: 'duplicate',
              },
              count: 1,
              first_day: '2026-11-01',
            },
            {
              _id: {
                event_key: 'withdrawal.paid',
                channel: 'push',
                reason: 'channel_off',
              },
              count: 4,
              first_day: '2026-11-02',
            },
            {
              _id: {
                event_key: 'security.new_sign_in',
                channel: 'email',
                reason: 'opted_out',
              },
              count: 5,
              first_day: '2026-11-03',
            },
          ]),
        );
      });

      it('includes both end days and none outside them (a Bangkok day string, so the range is a calendar range)', async () => {
        await bump(at('2026-10-16'), 7);
        await bump(at('2026-10-17'), 1);
        await bump(at('2026-11-15'), 2);
        await bump(at('2026-11-16'), 9);

        const groups = await h.port().skipTotalsByMessage(WINDOW, OPTIONS);

        expect(groups).toEqual([
          {
            _id: {
              event_key: 'withdrawal.paid',
              channel: 'email',
              reason: 'opted_out',
            },
            count: 3,
            first_day: '2026-10-17',
          },
        ]);
      });

      it('throws when the database fails, never an empty array', async () => {
        await expect(
          h.brokenPort().skipTotalsByMessage(WINDOW, OPTIONS),
        ).rejects.toThrow();
      });
    });
  });
}
