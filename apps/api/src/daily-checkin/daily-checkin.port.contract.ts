import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { DailyCheckinPort, NewDailyCheckin } from './daily-checkin.port';

/**
 * The contract every `DailyCheckinPort` adapter keeps (#6602 Part 1). The
 * MongoDB adapter runs it now; a later adapter runs the same suite, so the
 * two cannot drift.
 */
export interface DailyCheckinContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): DailyCheckinPort;
  /** The transaction port of the same database. */
  transactions(): TransactionPort;
  /** Empties the rows. The storage (collection and index) stays. */
  reset(): Promise<void>;
  /** Removes the storage itself, so `ensureStorage` starts from nothing. */
  dropStorage(): Promise<void>;
  /**
   * Every stored row, read outside the port, without store-only fields (for
   * MongoDB, `_id`, `__v` and `createdAt`).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /**
   * Every stored first-claim fence record, read outside the port, without
   * store-only fields: one object per record, holding its `user_id`.
   */
  storedFences(): Promise<Array<Record<string, unknown>>>;
  /** Writes one row exactly as given, outside the port and with no schema cast. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): DailyCheckinPort;
  /** An error the store marks as a transient transaction error (`run` retries it). */
  transientError(): Error;
}

/** A Bangkok day key in November 2026, `n` from 1 to 28. */
const day = (n: number): string => `2026-11-${String(n).padStart(2, '0')}`;

function newRow(
  user: Types.ObjectId,
  dayKey: string,
  overrides: Partial<NewDailyCheckin> = {},
): NewDailyCheckin {
  return {
    user_id: user,
    day_key: dayKey,
    cycle_id: dayKey,
    cycle_day: 1,
    streak_length: 1,
    points: 5,
    schedule_version: 'contract-v1',
    point_idempotency_key: `daily_checkin:${String(user)}:${dayKey}`,
    ...overrides,
  };
}

export function describeDailyCheckinPortContract(
  name: string,
  harness: () => DailyCheckinContractHarness,
): void {
  describe(`DailyCheckinPort contract: ${name}`, () => {
    let h: DailyCheckinContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    const insert = (row: NewDailyCheckin) =>
      h.transactions().run((tx) => h.port().insert(row, tx));
    const insertAll = async (user: Types.ObjectId, days: number[]) => {
      for (const n of days) await insert(newRow(user, day(n)));
    };
    const recentDays = async (
      user: Types.ObjectId,
      options: { limit: number; throughDay?: string },
    ) => {
      const rows = await h.port().findRecentForMember(user, options);
      expectPlainRow(rows);
      return rows.map((r) => r.day_key);
    };

    it('finds nothing for a member with no rows', async () => {
      await expect(
        h.port().findRecentForMember(member, { limit: 7 }),
      ).resolves.toEqual([]);
      await expect(h.port().listForMember(member)).resolves.toEqual([]);
    });

    it('insert stores the row as given, and a read gives it back plain, with an _id and a createdAt and no fence', async () => {
      const row = newRow(member, day(3), {
        cycle_id: day(1),
        cycle_day: 3,
        streak_length: 9,
        points: 15,
      });
      await insert(row);
      expect(await h.stored()).toEqual([row]);
      const [found] = await h.port().findRecentForMember(member, { limit: 7 });
      expectPlainRow(found);
      expect(found).toEqual(expect.objectContaining(row));
      expect(found._id).toBeInstanceOf(Types.ObjectId);
      expect(found.createdAt).toBeInstanceOf(Date);
      // A row nobody fenced has no fence key at all, not a null one.
      expect('next_day_key' in found).toBe(false);
      expect(found.user_id).toBeInstanceOf(Types.ObjectId);
    });

    it('findRecentForMember answers the newest day first, at most the limit, and only the member’s rows', async () => {
      await insertAll(member, [5, 2, 9, 1, 7, 3, 8, 4, 6]);
      await insertAll(other, [10, 11]);
      expect(await recentDays(member, { limit: 7 })).toEqual([
        day(9),
        day(8),
        day(7),
        day(6),
        day(5),
        day(4),
        day(3),
      ]);
      expect(await recentDays(member, { limit: 2 })).toEqual([day(9), day(8)]);
      expect(await recentDays(other, { limit: 7 })).toEqual([day(11), day(10)]);
    });

    it('a limit of 0 means no limit, as MongoDB reads it, not no rows', async () => {
      // MongoDB's `.limit(0)` is "no limit"; SQL's `LIMIT 0` is no rows. The
      // service only ever passes 7, but the two adapters must answer alike.
      await insertAll(member, [3, 1, 2]);
      expect(await recentDays(member, { limit: 0 })).toEqual([
        day(3),
        day(2),
        day(1),
      ]);
      expect(
        await recentDays(member, { limit: 0, throughDay: day(2) }),
      ).toEqual([day(2), day(1)]);
    });

    it('throughDay keeps the rows up to and including that day, and drops later ones', async () => {
      await insertAll(member, [1, 2, 3, 4, 5]);
      expect(
        await recentDays(member, { limit: 7, throughDay: day(3) }),
      ).toEqual([day(3), day(2), day(1)]);
      expect(
        await recentDays(member, { limit: 7, throughDay: day(5) }),
      ).toEqual([day(5), day(4), day(3), day(2), day(1)]);
      expect(
        await recentDays(member, { limit: 7, throughDay: day(1) }),
      ).toEqual([day(1)]);
      expect(
        await recentDays(member, { limit: 7, throughDay: '2026-10-31' }),
      ).toEqual([]);
      // The limit still applies after the bound.
      expect(
        await recentDays(member, { limit: 2, throughDay: day(4) }),
      ).toEqual([day(4), day(3)]);
    });

    it('a read with the token sees the transaction’s own insert; a read without it sees nothing before the commit', async () => {
      const seen = await h.transactions().run(async (tx) => {
        await h.port().insert(newRow(member, day(1)), tx);
        const inside = await h
          .port()
          .findRecentForMember(member, { limit: 7 }, tx);
        expectPlainRow(inside);
        return {
          inside: inside.map((r) => r.day_key),
          outside: await h.port().findRecentForMember(member, { limit: 7 }),
        };
      });
      expect(seen).toEqual({ inside: [day(1)], outside: [] });
      expect(await recentDays(member, { limit: 7 })).toEqual([day(1)]);
    });

    it('recordSuccessor writes next_day_key on that row only, and nothing else changes', async () => {
      await insertAll(member, [1, 2]);
      const rows = await h.port().findRecentForMember(member, { limit: 7 });
      const second = rows.find((r) => r.day_key === day(2))!;
      await h
        .transactions()
        .run((tx) => h.port().recordSuccessor(second._id, day(3), tx));
      const after = await h.port().findRecentForMember(member, { limit: 7 });
      expect(after.find((r) => r.day_key === day(2))).toEqual({
        ...second,
        next_day_key: day(3),
      });
      expect(after.find((r) => r.day_key === day(1))).toEqual(
        rows.find((r) => r.day_key === day(1)),
      );
      expect(await h.stored()).toHaveLength(2);
    });

    it('recordSuccessor for a row that does not exist writes nothing and throws nothing', async () => {
      await insertAll(member, [1]);
      const before = await h.stored();
      await h
        .transactions()
        .run((tx) =>
          h.port().recordSuccessor(new Types.ObjectId(), day(2), tx),
        );
      expect(await h.stored()).toEqual(before);
    });

    it('a fence written in a run that then fails is rolled back', async () => {
      await insertAll(member, [1]);
      const [row] = await h.port().findRecentForMember(member, { limit: 7 });
      const boom = new Error('planned failure after the fence');
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().recordSuccessor(row._id, day(2), tx);
          await h.port().insert(newRow(member, day(2)), tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(await h.stored()).toEqual([newRow(member, day(1))]);
    });

    it('two runs that fence the same row both finish, one after the other, and one fence stays', async () => {
      await insertAll(member, [1]);
      const [row] = await h.port().findRecentForMember(member, { limit: 7 });
      let attempts = 0;
      const fenceWith = (next: string) =>
        h.transactions().run(async (tx) => {
          attempts += 1;
          await h.port().recordSuccessor(row._id, next, tx);
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      await Promise.all([fenceWith(day(2)), fenceWith(day(3))]);
      const [after] = await h.port().findRecentForMember(member, { limit: 7 });
      expect([day(2), day(3)]).toContain(after.next_day_key);
      // The loser of the write conflict ran again.
      expect(attempts).toBeGreaterThanOrEqual(2);
    });

    it('a second row for the same member and day throws DuplicateKeyError, and the first row stays alone', async () => {
      await insert(newRow(member, day(1)));
      const second = insert(newRow(member, day(1), { points: 10 }));
      await expect(second).rejects.toBeInstanceOf(DuplicateKeyError);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(expect.objectContaining({ points: 5 }));
    });

    it('the same day for another member, and another day for the same member, are not duplicates', async () => {
      await insert(newRow(member, day(1)));
      await insert(newRow(other, day(1)));
      await insert(newRow(member, day(2)));
      expect(await h.stored()).toHaveLength(3);
    });

    it('a duplicate inside run ends it after one attempt, with nothing committed', async () => {
      await insert(newRow(member, day(1)));
      let attempts = 0;
      await expect(
        h.transactions().run(async (tx) => {
          attempts += 1;
          await h.port().insert(newRow(other, day(1)), tx);
          await h.port().insert(newRow(member, day(1)), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(attempts).toBe(1);
      expect(await h.stored()).toEqual([newRow(member, day(1))]);
    });

    it('a duplicate that fn swallows still ends run with an error and commits nothing', async () => {
      await insert(newRow(member, day(1)));
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().insert(newRow(other, day(1)), tx);
          await h
            .port()
            .insert(newRow(member, day(1)), tx)
            .catch(() => undefined);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(await h.stored()).toEqual([newRow(member, day(1))]);
    });

    it('an error thrown after insert inside one run leaves no row', async () => {
      const boom = new Error('planned failure after the insert');
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().insert(newRow(member, day(1)), tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(await h.stored()).toEqual([]);
    });

    it('a row the schema refuses is not stored, and is not a duplicate', async () => {
      const refused = insert(newRow(member, day(1), { cycle_day: 8 }));
      await expect(refused).rejects.toThrow();
      await expect(refused).rejects.not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.stored()).toEqual([]);
      // The refusal is about the row, not the store: a valid row still lands.
      await insert(newRow(member, day(1)));
      expect(await h.stored()).toEqual([newRow(member, day(1))]);
    });

    it('an error labelled transient, thrown inside run next to insert, runs the whole function again and ends with exactly one row', async () => {
      let attempts = 0;
      await h.transactions().run(async (tx) => {
        attempts += 1;
        await h.port().insert(newRow(member, day(1)), tx);
        if (attempts === 1) throw h.transientError();
      });
      expect(attempts).toBe(2);
      expect(await h.stored()).toEqual([newRow(member, day(1))]);
    });

    it('listForMember answers every row, oldest day first, with no limit, and only the member’s rows', async () => {
      await insertAll(member, [9, 3, 1, 7, 5, 2, 8, 4, 6]);
      await insertAll(other, [1]);
      const rows = await h.port().listForMember(member);
      expectPlainRow(rows);
      expect(rows.map((r) => r.day_key)).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map(day),
      );
      expect(rows[0].createdAt).toBeInstanceOf(Date);
      expect(rows.every((r) => !('next_day_key' in r))).toBe(true);
    });

    it('a row stored by an old writer, with a fence and no other optional field, reads back as stored', async () => {
      await h.storeRaw({
        ...newRow(member, day(1)),
        next_day_key: day(2),
        createdAt: new Date('2026-11-01T05:00:00.000Z'),
      });
      const [found] = await h.port().listForMember(member);
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({
          ...newRow(member, day(1)),
          next_day_key: day(2),
          createdAt: new Date('2026-11-01T05:00:00.000Z'),
        }),
      );
    });

    it('deleteForMember deletes the member’s rows, answers how many, and leaves other members alone', async () => {
      await insertAll(member, [1, 2, 3]);
      await insertAll(other, [1, 2]);
      await expect(h.port().deleteForMember(member)).resolves.toBe(3);
      expect(await h.port().listForMember(member)).toEqual([]);
      expect(await h.port().listForMember(other)).toHaveLength(2);
      await expect(h.port().deleteForMember(member)).resolves.toBe(0);
    });

    it('ensureStorage makes the one-row-per-day key exist from nothing, and is safe to call again', async () => {
      await h.dropStorage();
      await h.port().ensureStorage();
      await h.port().ensureStorage();
      await insert(newRow(member, day(1)));
      await expect(insert(newRow(member, day(1)))).rejects.toBeInstanceOf(
        DuplicateKeyError,
      );
      expect(await h.stored()).toHaveLength(1);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(
        port.findRecentForMember(member, { limit: 7 }),
      ).rejects.toThrow();
      await expect(
        h
          .transactions()
          .run((tx) => port.findRecentForMember(member, { limit: 7 }, tx)),
      ).rejects.toThrow();
      await expect(port.listForMember(member)).rejects.toThrow();
      await expect(port.deleteForMember(member)).rejects.toThrow();
      const failedInsert = h
        .transactions()
        .run((tx) => port.insert(newRow(member, day(1)), tx));
      await expect(failedInsert).rejects.toThrow();
      await expect(failedInsert).rejects.not.toBeInstanceOf(DuplicateKeyError);
      await expect(
        h
          .transactions()
          .run((tx) => port.recordSuccessor(new Types.ObjectId(), day(2), tx)),
      ).rejects.toThrow();
    });

    describe('first-claim fence (#6610)', () => {
      const fence = (user: Types.ObjectId) =>
        h.transactions().run((tx) => h.port().fenceFirstClaim(user, tx));
      const fencedMembers = async () =>
        (await h.storedFences()).map((record) => String(record.user_id));

      it('writes one record for the member in the run, and no check-in row', async () => {
        await fence(member);
        expect(await fencedMembers()).toEqual([String(member)]);
        expect(await h.stored()).toEqual([]);
        expect(await h.port().listForMember(member)).toEqual([]);
      });

      it('a second fence for the same member, in a later run, keeps one record; another member gets its own', async () => {
        await fence(member);
        await fence(member);
        await fence(other);
        expect((await fencedMembers()).sort()).toEqual(
          [String(member), String(other)].sort(),
        );
      });

      it('is rolled back with the run that wrote it, and the member can fence again after', async () => {
        const boom = new Error('planned failure after the fence');
        await expect(
          h.transactions().run(async (tx) => {
            await h.port().fenceFirstClaim(member, tx);
            throw boom;
          }),
        ).rejects.toBe(boom);
        expect(await h.storedFences()).toEqual([]);
        await fence(member);
        expect(await fencedMembers()).toEqual([String(member)]);
      });

      it('is rolled back with a duplicate that ends the run, next to a check-in insert', async () => {
        await insert(newRow(member, day(1)));
        await expect(
          h.transactions().run(async (tx) => {
            await h.port().fenceFirstClaim(other, tx);
            await h.port().insert(newRow(member, day(1)), tx);
          }),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(await h.storedFences()).toEqual([]);
      });

      it('two runs racing to fence one member, both open before either writes, both finish with no error, one after the other, and one record stays', async () => {
        let arrived = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let attempts = 0;
        const racer = () =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            // Every first attempt reads first, so both runs are open (and
            // hold their snapshots) before either writes.
            await h.port().findRecentForMember(member, { limit: 7 }, tx);
            if (attempts <= 2) {
              arrived += 1;
              if (arrived === 2) release();
              await gate;
            }
            await h.port().fenceFirstClaim(member, tx);
          });
        // A run that fails before it arrives (a store that could not open a
        // transaction, say) would leave the other waiting on the gate until
        // the test's time limit and hide the real error: open the gate, and
        // report the error itself.
        const racing = (run: Promise<void>) =>
          run.catch((error: unknown) => {
            release();
            throw error;
          });
        const results = await Promise.allSettled([
          racing(racer()),
          racing(racer()),
        ]);
        expect(
          results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : [])),
        ).toEqual([]);
        expect(results.map((r) => r.status)).toEqual([
          'fulfilled',
          'fulfilled',
        ]);
        // The loser of the conflict ran again.
        expect(attempts).toBeGreaterThanOrEqual(3);
        expect(await fencedMembers()).toEqual([String(member)]);
      });

      // On MongoDB, measured: the late run's upsert meets a conflict with a
      // write newer than its snapshot (WriteConflict, transient), and `run`
      // runs it again, which then finds the committed record. It is not a
      // duplicate key. Another store may serialise it differently.
      it('a run whose snapshot is older than another run’s committed fence still finishes with no error: re-run or in sequence, never DuplicateKeyError', async () => {
        let opened!: () => void;
        const isOpen = new Promise<void>((resolve) => {
          opened = resolve;
        });
        let finishOther!: () => void;
        const otherDone = new Promise<void>((resolve) => {
          finishOther = resolve;
        });
        let attempts = 0;
        const late = h.transactions().run(async (tx) => {
          attempts += 1;
          // The first attempt takes its snapshot now, then waits until the
          // other run has committed its fence, and only then writes.
          await h.port().findRecentForMember(member, { limit: 7 }, tx);
          if (attempts === 1) {
            opened();
            await otherDone;
          }
          await h.port().fenceFirstClaim(member, tx);
        });
        // If the late run fails before it opens, waiting on `isOpen` alone
        // would hang until the test's time limit: race it with the run.
        await Promise.race([isOpen, late]);
        await fence(member);
        finishOther();
        await expect(late).resolves.toBeUndefined();
        expect(await fencedMembers()).toEqual([String(member)]);
      });

      it('ten runs racing to fence one member all finish, and none ends with DuplicateKeyError', async () => {
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, () => fence(member)),
        );
        expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
        expect(await fencedMembers()).toEqual([String(member)]);
      });

      it('ensureStorage from nothing, called twice, leaves a fence that works', async () => {
        await h.dropStorage();
        await h.port().ensureStorage();
        await h.port().ensureStorage();
        await fence(member);
        await fence(member);
        expect(await fencedMembers()).toEqual([String(member)]);
      });

      it('deleteForMember removes the member’s fence record with their rows, and leaves another member’s', async () => {
        await insertAll(member, [1]);
        await fence(member);
        await fence(other);
        await expect(h.port().deleteForMember(member)).resolves.toBe(1);
        expect(await fencedMembers()).toEqual([String(other)]);
      });

      it('throws when the database fails, never a silent success', async () => {
        await expect(
          h
            .transactions()
            .run((tx) => h.brokenPort().fenceFirstClaim(member, tx)),
        ).rejects.toThrow();
      });
    });
  });
}
