import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationPreferencePort } from './notification-preference.port';

/**
 * The contract every `NotificationPreferencePort` adapter keeps (#6400
 * Part 2). The MongoDB adapter runs it now; a later adapter runs the same
 * suite, so the two cannot drift.
 */
export interface NotificationPreferenceContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): NotificationPreferencePort;
  /** Empties the rows. The storage (collection and unique index) stays. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id`, `__v` and the timestamps. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Writes one row exactly as given, outside the port and with no schema default. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): NotificationPreferencePort;
}

export function describeNotificationPreferencePortContract(
  name: string,
  harness: () => NotificationPreferenceContractHarness,
): void {
  describe(`NotificationPreferencePort contract: ${name}`, () => {
    let h: NotificationPreferenceContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    it('findByUser answers null for a member who never chose', async () => {
      await expect(h.port().findByUser(member)).resolves.toBeNull();
    });

    it('findByUser answers the member row as a plain row, and not another member row', async () => {
      await h.storeRaw({
        user_id: member,
        email_enabled: true,
        line_enabled: false,
        push_enabled: true,
      });
      await h.storeRaw({
        user_id: other,
        email_enabled: false,
        line_enabled: true,
        push_enabled: false,
      });
      const row = await h.port().findByUser(member);
      expectPlainRow(row);
      expect(row).toMatchObject({
        user_id: member,
        email_enabled: true,
        line_enabled: false,
        push_enabled: true,
      });
      expect(row?._id).toBeInstanceOf(Types.ObjectId);
    });

    it('findByUser leaves a field the row never had absent, as a legacy row', async () => {
      await h.storeRaw({ user_id: member, email_enabled: true });
      const row = await h.port().findByUser(member);
      expect(row?.email_enabled).toBe(true);
      expect(row).not.toHaveProperty('push_enabled');
      expect(row).not.toHaveProperty('marketing_in_app_enabled');
    });

    it('the first upsert creates the row: given flags set, the other channels off, marketing absent', async () => {
      const row = await h.port().upsert(member, { push_enabled: true });
      expectPlainRow(row);
      expect(row).toMatchObject({
        user_id: member,
        email_enabled: false,
        line_enabled: false,
        push_enabled: true,
      });
      expect(row).not.toHaveProperty('marketing_in_app_enabled');
      expect(row?.createdAt).toBeInstanceOf(Date);
      expect(await h.stored()).toEqual([
        {
          user_id: member,
          email_enabled: false,
          line_enabled: false,
          push_enabled: true,
        },
      ]);
    });

    it('the second upsert updates the same row and leaves the flags it does not give', async () => {
      const first = await h.port().upsert(member, { push_enabled: true });
      const second = await h.port().upsert(member, {
        email_enabled: true,
        marketing_in_app_enabled: false,
      });
      expectPlainRow(second);
      expect(second?._id).toEqual(first?._id);
      expect(second).toMatchObject({
        email_enabled: true,
        line_enabled: false,
        push_enabled: true,
        marketing_in_app_enabled: false,
      });
      expect(await h.stored()).toEqual([
        {
          user_id: member,
          email_enabled: true,
          line_enabled: false,
          push_enabled: true,
          marketing_in_app_enabled: false,
        },
      ]);
    });

    it('an upsert for one member does not touch another member row', async () => {
      await h.port().upsert(other, { line_enabled: true });
      await h.port().upsert(member, { email_enabled: true });
      expect(await h.port().findByUser(other)).toMatchObject({
        email_enabled: false,
        line_enabled: true,
      });
    });

    it('an upsert that turns a flag off stores false, not absent', async () => {
      await h.port().upsert(member, { email_enabled: true });
      const row = await h.port().upsert(member, { email_enabled: false });
      expect(row?.email_enabled).toBe(false);
      expect((await h.stored())[0]).toMatchObject({ email_enabled: false });
    });

    it('two concurrent first upserts end with one row, and both answer (the old code did not catch or retry a duplicate: the server retries the losing upsert)', async () => {
      const [a, b] = await Promise.all([
        h.port().upsert(member, { email_enabled: true }),
        h.port().upsert(member, { push_enabled: true }),
      ]);
      expect(a?._id).toEqual(b?._id);
      const stored = await h.stored();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        user_id: member,
        email_enabled: true,
        push_enabled: true,
      });
    });

    it('throws from every method when the database fails, never null or an empty row', async () => {
      const port = h.brokenPort();
      await expect(port.findByUser(member)).rejects.toThrow();
      await expect(
        port.upsert(member, { email_enabled: true }),
      ).rejects.toThrow();
    });
  });
}
