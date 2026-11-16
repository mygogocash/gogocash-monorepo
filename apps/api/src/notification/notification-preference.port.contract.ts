import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { NotificationPreferencePort } from './notification-preference.port';

/**
 * The contract every `NotificationPreferencePort` adapter keeps (#6557
 * measurement). The MongoDB adapter runs it now; a Postgres adapter runs the
 * same suite.
 */
export interface NotificationPreferenceContractHarness {
  port(): NotificationPreferencePort;
  reset(): Promise<void>;
  /** How many preference rows are stored. */
  count(): Promise<number>;
  brokenPort(): NotificationPreferencePort;
}

export function describeNotificationPreferencePortContract(
  name: string,
  harness: () => NotificationPreferenceContractHarness,
): void {
  describe(`NotificationPreferencePort contract: ${name}`, () => {
    let h: NotificationPreferenceContractHarness;
    const user = new Types.ObjectId();
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('answers null for a member who never chose', async () => {
      await expect(h.port().findByUser(user)).resolves.toBeNull();
    });

    it('creates the row on the first write, the flags not given off', async () => {
      const row = await h.port().upsert(user, { push_enabled: true });
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          user_id: user,
          push_enabled: true,
          email_enabled: false,
          line_enabled: false,
        }),
      );
      expect(row?.marketing_in_app_enabled).toBeUndefined();
      expect(await h.count()).toBe(1);
    });

    it('changes only the flags given, and finds the row it wrote', async () => {
      const port = h.port();
      await port.upsert(user, { email_enabled: true, push_enabled: true });
      const after = await port.upsert(user, { push_enabled: false });
      expect(after).toEqual(
        expect.objectContaining({ email_enabled: true, push_enabled: false }),
      );
      const found = await port.findByUser(user);
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({ email_enabled: true, push_enabled: false }),
      );
      await port.upsert(user, { marketing_in_app_enabled: true });
      expect((await port.findByUser(user))?.marketing_in_app_enabled).toBe(
        true,
      );
      expect(await h.count()).toBe(1);
    });

    it('keeps one row per member, and none of many concurrent first writes fails', async () => {
      const port = h.port();
      // MongoDB retries an upsert that lost the race on the unique key; a
      // Postgres `ON CONFLICT DO UPDATE` does the same. Today's service has no
      // handler for a duplicate here, so a failure would be a 500.
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) =>
          port.upsert(user, { email_enabled: i % 2 === 0 }),
        ),
      );
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      expect(await h.count()).toBe(1);
    });

    it('does not read another member row', async () => {
      await h.port().upsert(new Types.ObjectId(), { email_enabled: true });
      await expect(h.port().findByUser(user)).resolves.toBeNull();
    });

    it('throws from every method when the database fails, never null', async () => {
      const port = h.brokenPort();
      await expect(port.findByUser(user)).rejects.toThrow();
      await expect(
        port.upsert(user, { email_enabled: true }),
      ).rejects.toThrow();
    });
  });
}
