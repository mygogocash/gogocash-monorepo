import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';

/**
 * The contract every `CampaignInboxCursorPort` adapter keeps (#6400 Part 7).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 */
export interface CampaignInboxCursorContractHarness {
  port(): CampaignInboxCursorPort;
  /** Empties the rows. The storage stays. */
  reset(): Promise<void>;
  /** Writes one cursor exactly as given, outside the port. */
  store(cursor: {
    _id?: Types.ObjectId;
    user_id: Types.ObjectId;
    read_through_at: Date;
    createdAt: Date;
    updatedAt: Date;
  }): Promise<void>;
  /** The `user_id` of every stored row, read outside the port. */
  storedUsers(): Promise<Types.ObjectId[]>;
  /** The stored `read_through_at` of one member, or null, read outside the port. */
  storedReadThrough(user: Types.ObjectId): Promise<Date | null>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CampaignInboxCursorPort;
}

const at = (n: number) => new Date(Date.UTC(2026, 8, n));

export function describeCampaignInboxCursorPortContract(
  name: string,
  harness: () => CampaignInboxCursorContractHarness,
): void {
  describe(`CampaignInboxCursorPort contract: ${name}`, () => {
    let h: CampaignInboxCursorContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    it('finds nothing and deletes nothing for a member with no cursor', async () => {
      await h.store({
        user_id: other,
        read_through_at: at(2),
        createdAt: at(1),
        updatedAt: at(2),
      });
      await expect(h.port().findForMember(member)).resolves.toBeNull();
      await expect(h.port().deleteForMember(member)).resolves.toBe(0);
      expect(await h.storedUsers()).toEqual([other]);
    });

    it('finds only this member cursor, as plain { _id, read_through_at, updatedAt } with no user_id or createdAt', async () => {
      const id = new Types.ObjectId();
      await h.store({
        _id: id,
        user_id: member,
        read_through_at: at(7),
        createdAt: at(1),
        updatedAt: at(8),
      });
      await h.store({
        user_id: other,
        read_through_at: at(3),
        createdAt: at(1),
        updatedAt: at(3),
      });

      const row = await h.port().findForMember(member);

      expectPlainRow(row);
      expect(row).toEqual({
        _id: id,
        read_through_at: at(7),
        updatedAt: at(8),
      });
    });

    it('deletes the member cursor, answers 1, and keeps the other member cursor', async () => {
      await h.store({
        user_id: member,
        read_through_at: at(7),
        createdAt: at(1),
        updatedAt: at(8),
      });
      await h.store({
        user_id: other,
        read_through_at: at(3),
        createdAt: at(1),
        updatedAt: at(3),
      });

      await expect(h.port().deleteForMember(member)).resolves.toBe(1);

      expect(await h.storedUsers()).toEqual([other]);
      await expect(h.port().deleteForMember(member)).resolves.toBe(0);
      await expect(h.port().findForMember(other)).resolves.not.toBeNull();
    });

    it('an erasure given no id (undefined or null, which the type forbids) removes no member cursor', async () => {
      await h.store({
        user_id: member,
        read_through_at: at(7),
        createdAt: at(1),
        updatedAt: at(8),
      });
      await h.store({
        user_id: other,
        read_through_at: at(3),
        createdAt: at(1),
        updatedAt: at(3),
      });

      // An adapter may refuse or may match nothing. It must never read a
      // missing id as "every member".
      for (const missing of [undefined, null]) {
        const outcome = await h
          .port()
          .deleteForMember(missing as never)
          .then(
            (count) => count,
            () => 'refused' as const,
          );
        expect(['refused', 0]).toContain(outcome);
      }

      expect(await h.storedUsers()).toHaveLength(2);
    });

    describe('the feed read position (#6400 Part 9)', () => {
      it('reads { _id, read_through_at } and nothing else, or null for a member with no cursor', async () => {
        const id = new Types.ObjectId();
        await h.store({
          _id: id,
          user_id: member,
          read_through_at: at(7),
          createdAt: at(1),
          updatedAt: at(8),
        });
        await h.store({
          user_id: other,
          read_through_at: at(3),
          createdAt: at(1),
          updatedAt: at(3),
        });

        const row = await h.port().findReadThroughForMember(member);

        expectPlainRow(row);
        expect(row).toEqual({ _id: id, read_through_at: at(7) });
        await expect(
          h.port().findReadThroughForMember(new Types.ObjectId()),
        ).resolves.toBeNull();
      });

      it('creates the cursor on first use, and touches no other member', async () => {
        await h.store({
          user_id: other,
          read_through_at: at(3),
          createdAt: at(1),
          updatedAt: at(3),
        });

        await h.port().advanceReadThrough(member, at(5));

        expect(await h.storedReadThrough(member)).toEqual(at(5));
        expect(await h.storedReadThrough(other)).toEqual(at(3));
        expect(await h.storedUsers()).toHaveLength(2);
        await expect(
          h.port().findReadThroughForMember(member),
        ).resolves.toMatchObject({ read_through_at: at(5) });
      });

      it('moves forward, and never backwards, and an equal instant changes nothing', async () => {
        await h.port().advanceReadThrough(member, at(5));
        await h.port().advanceReadThrough(member, at(9));
        expect(await h.storedReadThrough(member)).toEqual(at(9));

        await h.port().advanceReadThrough(member, at(2));
        expect(await h.storedReadThrough(member)).toEqual(at(9));

        await h.port().advanceReadThrough(member, at(9));
        expect(await h.storedReadThrough(member)).toEqual(at(9));
        expect(await h.storedUsers()).toEqual([member]);
      });

      it('ends at the latest instant when advances arrive at once, for a first use and for an existing cursor, and none fails', async () => {
        for (let round = 0; round < 12; round += 1) {
          const fresh = new Types.ObjectId();
          const instants = [at(3), at(9), at(6), at(1), at(9)];
          const results = await Promise.allSettled(
            instants.map((instant) =>
              h.port().advanceReadThrough(fresh, instant),
            ),
          );
          expect(results.map((result) => result.status)).toEqual(
            instants.map(() => 'fulfilled'),
          );
          expect(await h.storedReadThrough(fresh)).toEqual(at(9));
        }

        await h.port().advanceReadThrough(member, at(2));
        const later = [at(4), at(12), at(8)];
        const results = await Promise.allSettled(
          later.map((instant) => h.port().advanceReadThrough(member, instant)),
        );
        expect(results.map((result) => result.status)).toEqual(
          later.map(() => 'fulfilled'),
        );
        expect(await h.storedReadThrough(member)).toEqual(at(12));
      });
    });

    it('ensureIndexes is safe to call again and at once, and a cursor stays one per member after it (#6400 Part 9)', async () => {
      await Promise.all([h.port().ensureIndexes(), h.port().ensureIndexes()]);
      await h.port().ensureIndexes();

      await Promise.all([
        h.port().advanceReadThrough(member, at(2)),
        h.port().advanceReadThrough(member, at(4)),
      ]);

      expect(await h.storedUsers()).toEqual([member]);
      expect(await h.storedReadThrough(member)).toEqual(at(4));
    });

    it('throws on a database failure, for every read and write', async () => {
      await expect(h.brokenPort().findForMember(member)).rejects.toThrow();
      await expect(
        h.brokenPort().findReadThroughForMember(member),
      ).rejects.toThrow();
      await expect(
        h.brokenPort().advanceReadThrough(member, at(3)),
      ).rejects.toThrow();
      await expect(h.brokenPort().ensureIndexes()).rejects.toThrow();
      await expect(h.brokenPort().deleteForMember(member)).rejects.toThrow();
    });
  });
}
