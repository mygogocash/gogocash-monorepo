import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  InvalidPointKeyError,
  PointKeyTakenError,
  type NewPoint,
  type PointPort,
} from './point.port';

/**
 * The contract every `PointPort` adapter keeps (#6558 Draft 1). The MongoDB
 * adapter runs it now; a later adapter runs the same suite, so the two cannot
 * drift.
 */
export interface PointContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): PointPort;
  /** The transaction port of the same database. */
  transactions(): TransactionPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Every stored row, read outside the port, without store-only fields (for
   * MongoDB, `_id`, `__v` and the schema's timestamps).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /**
   * Writes one row exactly as given, outside the port and with no schema
   * cast, the way an old writer left it (for MongoDB, the driver's
   * `insertOne`).
   */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PointPort;
  /** An error the store marks as a transient transaction error (`run` retries it). */
  transientError(): Error;
}

const KEY = 'daily_checkin:member-a:2026-11-15';

function newPoint(overrides: Partial<NewPoint> = {}): NewPoint {
  return {
    user_id: new Types.ObjectId(),
    conversion_id: 0,
    point: 10,
    type: 'add',
    action: 'daily_checkin',
    idempotency_key: KEY,
    ...overrides,
  };
}

export function describePointPortContract(
  name: string,
  harness: () => PointContractHarness,
): void {
  describe(`PointPort contract: ${name}`, () => {
    let h: PointContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const insert = (row: NewPoint) =>
      h.transactions().run((tx) => h.port().insert(row, tx));

    it('finds nothing for a key no row holds', async () => {
      await expect(h.port().findByKey(KEY)).resolves.toBeNull();
    });

    it('insert returns the stored row with an _id, and a committed row is found back by its exact key', async () => {
      const row = newPoint();
      const saved = await insert(row);
      expectPlainRow(saved);
      expect(saved._id).toBeDefined();
      expect(saved).toEqual(
        expect.objectContaining({
          user_id: row.user_id,
          conversion_id: 0,
          point: 10,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: KEY,
        }),
      );
      const found = await h.port().findByKey(KEY);
      expect(found).not.toBeNull();
      expectPlainRow(found);
      expect(found).toEqual(expect.objectContaining({ idempotency_key: KEY }));
      expect(String(found?._id)).toBe(String(saved._id));
      expect(await h.stored()).toEqual([
        {
          user_id: row.user_id,
          conversion_id: 0,
          point: 10,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: KEY,
        },
      ]);
      // The exact key only: a prefix or another case is another key.
      await expect(h.port().findByKey('daily_checkin')).resolves.toBeNull();
      await expect(h.port().findByKey(KEY.toUpperCase())).resolves.toBeNull();
    });

    it('a read with the token sees the transaction’s own insert; a read without it sees nothing before the commit', async () => {
      const seen = await h.transactions().run(async (tx) => {
        const inserted = await h.port().insert(newPoint(), tx);
        expectPlainRow(inserted);
        const inside = await h.port().findByKey(KEY, tx);
        expect(inside).not.toBeNull();
        expectPlainRow(inside);
        return {
          inside: inside?.idempotency_key,
          outside: await h.port().findByKey(KEY),
        };
      });
      expect(seen).toEqual({ inside: KEY, outside: null });
      const committed = await h.port().findByKey(KEY);
      expect(committed).not.toBeNull();
      expectPlainRow(committed);
      expect(committed).toEqual(
        expect.objectContaining({ idempotency_key: KEY }),
      );
    });

    it('a second insert with the same key throws PointKeyTakenError, not another error, and the first row stays alone', async () => {
      await insert(newPoint());
      const second = insert(newPoint({ point: 99 }));
      await expect(second).rejects.toBeInstanceOf(PointKeyTakenError);
      await expect(second).rejects.toBeInstanceOf(DuplicateKeyError);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(expect.objectContaining({ point: 10 }));
    });

    it('a duplicate inside run ends it after one attempt, with nothing committed', async () => {
      await insert(newPoint());
      let attempts = 0;
      await expect(
        h.transactions().run(async (tx) => {
          attempts += 1;
          await h.port().insert(newPoint({ idempotency_key: 'other-key' }), tx);
          await h.port().insert(newPoint({ point: 99 }), tx);
        }),
      ).rejects.toBeInstanceOf(PointKeyTakenError);
      expect(attempts).toBe(1);
      await expect(h.port().findByKey('other-key')).resolves.toBeNull();
      expect(await h.stored()).toHaveLength(1);
    });

    it('a duplicate that fn swallows still ends run with an error and commits nothing', async () => {
      await insert(newPoint());
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().insert(newPoint({ idempotency_key: 'other-key' }), tx);
          await h
            .port()
            .insert(newPoint({ point: 99 }), tx)
            .catch(() => undefined);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      await expect(h.port().findByKey('other-key')).resolves.toBeNull();
      expect(await h.stored()).toHaveLength(1);
    });

    it('an error thrown after insert inside one run leaves no row', async () => {
      const boom = new Error('planned failure after the insert');
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().insert(newPoint(), tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
      await expect(h.port().findByKey(KEY)).resolves.toBeNull();
      expect(await h.stored()).toEqual([]);
    });

    it('with a keyed row and legacy rows stored, the real key finds exactly the keyed row and no lookup finds a legacy row', async () => {
      const user = new Types.ObjectId();
      await h.storeRaw({
        user_id: user,
        conversion_id: 0,
        point: 5,
        type: 'add',
        action: 'signup',
      });
      await h.storeRaw({
        user_id: user,
        point: 6,
        type: 'add',
        action: 'signup',
        idempotency_key: null,
      });
      const saved = await insert(newPoint());
      expect(await h.stored()).toHaveLength(3);
      const found = await h.port().findByKey(KEY);
      expect(found).not.toBeNull();
      expectPlainRow(found);
      expect(String(found?._id)).toBe(String(saved._id));
      expect(found).toEqual(
        expect.objectContaining({ idempotency_key: KEY, point: 10 }),
      );
      // Any other non-empty key finds nothing, so no legacy row comes back.
      for (const other of ['signup', 'null', 'undefined', `${KEY}x`]) {
        await expect(h.port().findByKey(other)).resolves.toBeNull();
      }
    });

    it('findByKey refuses a key that is not a non-empty string, before any query, even with a keyless row stored', async () => {
      await h.storeRaw({
        user_id: new Types.ObjectId(),
        point: 5,
        type: 'add',
        action: 'signup',
      });
      await h.storeRaw({
        user_id: new Types.ObjectId(),
        point: 5,
        type: 'add',
        action: 'signup',
        idempotency_key: '',
      });
      for (const bad of ['', undefined, null, 7]) {
        await expect(
          h.port().findByKey(bad as unknown as string),
        ).rejects.toBeInstanceOf(InvalidPointKeyError);
      }
      await expect(h.port().findByKey('')).rejects.not.toBeInstanceOf(
        DuplicateKeyError,
      );
    });

    it('insert refuses a key that is not a non-empty string, sends nothing, and two empty keys never both land', async () => {
      for (const bad of ['', undefined, null, 7]) {
        const attempt = insert(
          newPoint({ idempotency_key: bad as unknown as string }),
        );
        await expect(attempt).rejects.toBeInstanceOf(InvalidPointKeyError);
        await expect(attempt).rejects.not.toBeInstanceOf(PointKeyTakenError);
        await expect(attempt).rejects.not.toBeInstanceOf(DuplicateKeyError);
      }
      expect(await h.stored()).toEqual([]);
    });

    it('an error labelled transient, thrown inside run next to insert, runs the whole function again and ends with exactly one row', async () => {
      let attempts = 0;
      await h.transactions().run(async (tx) => {
        attempts += 1;
        await h.port().insert(newPoint(), tx);
        if (attempts === 1) throw h.transientError();
      });
      expect(attempts).toBe(2);
      expect(await h.stored()).toHaveLength(1);
      await expect(h.port().findByKey(KEY)).resolves.toEqual(
        expect.objectContaining({ idempotency_key: KEY }),
      );
    });

    // KNOWN GAP, not a promise (#6558). `docs/migration/money-rule.md` says
    // points are whole numbers, but neither this port nor the schema checks
    // it. This pins what happens today so the gap is visible. Whether to
    // refuse a fraction is a founder decision, and this test changes with it.
    it('KNOWN GAP: a non-whole point amount is stored as given, not refused', async () => {
      const saved = await insert(newPoint({ point: 1.5 }));
      expectPlainRow(saved);
      expect(saved.point).toBe(1.5);
      expect(await h.stored()).toEqual([
        expect.objectContaining({ point: 1.5 }),
      ]);
    });

    // `Point.user_id` is a Mixed path (`audit/mixed-object-id-paths.ts`):
    // MongoDB never casts a string id, and neither does this port. A string
    // id is stored as a string and comes back as a string, a different value
    // from the ObjectId with the same hex. The port's types say ObjectId; this
    // test pins what a string would do, so no store hides it by casting.
    it('a user_id given as a string is stored as a string, not cast to an ObjectId', async () => {
      const id = new Types.ObjectId();
      const asString = id.toHexString();
      const saved = await insert(
        newPoint({ user_id: asString as unknown as Types.ObjectId }),
      );
      expectPlainRow(saved);
      expect(saved.user_id as unknown).toBe(asString);
      const [row] = await h.stored();
      expect(row.user_id).toBe(asString);
      expect(typeof row.user_id).toBe('string');
      const found = await h.port().findByKey(KEY);
      expect(found).not.toBeNull();
      expectPlainRow(found);
      expect(found?.user_id as unknown).toBe(asString);
      expect(String(found?.user_id)).toBe(String(id));
      expect(found?.user_id as unknown).not.toEqual(id);
    });

    it('a user_id given as an ObjectId is stored as an ObjectId', async () => {
      const id = new Types.ObjectId();
      await insert(newPoint({ user_id: id }));
      const [row] = await h.stored();
      expect(typeof row.user_id).toBe('object');
      expect(row.user_id).toEqual(id);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.findByKey(KEY)).rejects.toThrow();
      await expect(
        h.transactions().run((tx) => port.findByKey(KEY, tx)),
      ).rejects.toThrow();
      const failed = h.transactions().run((tx) => port.insert(newPoint(), tx));
      await expect(failed).rejects.toThrow();
      await expect(failed).rejects.not.toBeInstanceOf(PointKeyTakenError);
    });
  });
}
