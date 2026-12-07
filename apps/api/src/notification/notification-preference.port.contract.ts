import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationPreferencePort } from './notification-preference.port';

/**
 * The contract every `NotificationPreferencePort` adapter keeps (#6400
 * Part 2). The MongoDB adapter runs it now; a later adapter runs the same
 * suite, so the two cannot drift.
 */
export interface NotificationPreferenceContractCapabilities {
  /** PG `0045` types `line_enabled` and `push_enabled` as NOT NULL booleans. */
  supportsMissingChannelColumns?: boolean;
  /** PG `0045` boolean columns reject string/numeric non-booleans at write time. */
  supportsNonBooleanFlags?: boolean;
}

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
  /** Drops every index but the primary key, outside the port. `reset()` builds them again. */
  dropIndexes(): Promise<void>;
  capabilities?: NotificationPreferenceContractCapabilities;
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
      if (h.capabilities?.supportsMissingChannelColumns !== false) {
        expect(row).not.toHaveProperty('push_enabled');
      }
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

    describe('optedInMemberIds', () => {
      const ids = (rows: Types.ObjectId[]) => rows.map(String).sort();

      it.each(['push_enabled', 'email_enabled'] as const)(
        'answers exactly the members of the chunk whose %s is true: not false, not missing, not members outside the chunk, not members with no row',
        async (field) => {
          const on = new Types.ObjectId();
          const off = new Types.ObjectId();
          const missing = new Types.ObjectId();
          const outside = new Types.ObjectId();
          const noRow = new Types.ObjectId();
          await h.storeRaw({ user_id: on, [field]: true });
          await h.storeRaw({ user_id: off, [field]: false });
          await h.storeRaw({ user_id: missing });
          await h.storeRaw({ user_id: outside, [field]: true });
          const answer = await h
            .port()
            .optedInMemberIds([on, off, missing, noRow], field);
          expect(ids(answer)).toEqual(ids([on]));
        },
      );

      it('reads only the field asked for', async () => {
        const pushOnly = new Types.ObjectId();
        const emailOnly = new Types.ObjectId();
        await h.storeRaw({
          user_id: pushOnly,
          push_enabled: true,
          email_enabled: false,
        });
        await h.storeRaw({
          user_id: emailOnly,
          push_enabled: false,
          email_enabled: true,
        });
        const chunk = [pushOnly, emailOnly];
        expect(
          ids(await h.port().optedInMemberIds(chunk, 'push_enabled')),
        ).toEqual(ids([pushOnly]));
        expect(
          ids(await h.port().optedInMemberIds(chunk, 'email_enabled')),
        ).toEqual(ids([emailOnly]));
      });

      it('answers the ids as the store holds them: ObjectId instances', async () => {
        const on = new Types.ObjectId();
        await h.storeRaw({ user_id: on, push_enabled: true });
        const answer = await h.port().optedInMemberIds([on], 'push_enabled');
        expect(answer).toHaveLength(1);
        expect(answer[0]).toBeInstanceOf(Types.ObjectId);
        expect(String(answer[0])).toBe(String(on));
      });

      it('a flag stored as the string "true" or the number 1 is not true: the filter asks for the boolean, and the store compares types', async () => {
        if (h.capabilities?.supportsNonBooleanFlags === false) return;
        const asString = new Types.ObjectId();
        const asNumber = new Types.ObjectId();
        const asBoolean = new Types.ObjectId();
        await h.storeRaw({ user_id: asString, push_enabled: 'true' });
        await h.storeRaw({ user_id: asNumber, push_enabled: 1 });
        await h.storeRaw({ user_id: asBoolean, push_enabled: true });
        const answer = await h
          .port()
          .optedInMemberIds([asString, asNumber, asBoolean], 'push_enabled');
        expect(ids(answer)).toEqual(ids([asBoolean]));
      });

      it('an empty chunk answers nothing, also when rows are opted in', async () => {
        await h.storeRaw({ user_id: new Types.ObjectId(), push_enabled: true });
        await expect(
          h.port().optedInMemberIds([], 'push_enabled'),
        ).resolves.toEqual([]);
      });

      it('answers a member once, and a second row for one member cannot exist: the unique member index refuses it', async () => {
        const member = new Types.ObjectId();
        await h.storeRaw({ user_id: member, push_enabled: true });
        await expect(
          h.storeRaw({ user_id: member, push_enabled: true }),
        ).rejects.toThrow();
        expect(
          ids(await h.port().optedInMemberIds([member], 'push_enabled')),
        ).toEqual(ids([member]));
      });

      it('answers a member once even if two rows for the member existed (the unique index dropped)', async () => {
        const member = new Types.ObjectId();
        await h.dropIndexes();
        await h.storeRaw({ user_id: member, push_enabled: true });
        await h.storeRaw({ user_id: member, push_enabled: true });
        const answer = await h
          .port()
          .optedInMemberIds([member], 'push_enabled');
        expect(ids(answer)).toEqual(ids([member]));
        // The next case's reset() builds the indexes again.
      });

      it('a store failure throws, never an empty answer', async () => {
        await expect(
          h.brokenPort().optedInMemberIds([member], 'push_enabled'),
        ).rejects.toThrow();
      });
    });

    describe('inAppMarketingMemberIds', () => {
      const ids = (rows: Types.ObjectId[]) => rows.map(String).sort();

      it('answers the chunk members whose marketing_in_app_enabled equals the value asked, true and false, and never a member whose field is missing', async () => {
        const yes = new Types.ObjectId();
        const no = new Types.ObjectId();
        const missing = new Types.ObjectId();
        const outsideYes = new Types.ObjectId();
        const outsideNo = new Types.ObjectId();
        const noRow = new Types.ObjectId();
        await h.storeRaw({ user_id: yes, marketing_in_app_enabled: true });
        await h.storeRaw({ user_id: no, marketing_in_app_enabled: false });
        await h.storeRaw({ user_id: missing, push_enabled: true });
        await h.storeRaw({
          user_id: outsideYes,
          marketing_in_app_enabled: true,
        });
        await h.storeRaw({
          user_id: outsideNo,
          marketing_in_app_enabled: false,
        });
        const chunk = [yes, no, missing, noRow];
        expect(
          ids(await h.port().inAppMarketingMemberIds(chunk, true)),
        ).toEqual(ids([yes]));
        expect(
          ids(await h.port().inAppMarketingMemberIds(chunk, false)),
        ).toEqual(ids([no]));
      });

      it('answers the ids as the store holds them: ObjectId instances', async () => {
        const yes = new Types.ObjectId();
        await h.storeRaw({ user_id: yes, marketing_in_app_enabled: true });
        const answer = await h.port().inAppMarketingMemberIds([yes], true);
        expect(answer).toHaveLength(1);
        expect(answer[0]).toBeInstanceOf(Types.ObjectId);
      });

      it('a value stored as the string "true" is not true', async () => {
        if (h.capabilities?.supportsNonBooleanFlags === false) return;
        const asString = new Types.ObjectId();
        await h.storeRaw({
          user_id: asString,
          marketing_in_app_enabled: 'true',
        });
        await expect(
          h.port().inAppMarketingMemberIds([asString], true),
        ).resolves.toEqual([]);
      });

      it('an empty chunk answers nothing', async () => {
        await h.storeRaw({
          user_id: new Types.ObjectId(),
          marketing_in_app_enabled: true,
        });
        await expect(
          h.port().inAppMarketingMemberIds([], true),
        ).resolves.toEqual([]);
      });

      it('a store failure throws, never an empty answer', async () => {
        await expect(
          h.brokenPort().inAppMarketingMemberIds([member], true),
        ).rejects.toThrow();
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
