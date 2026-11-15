import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';

import {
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
        await h.port().insert(newPoint(), tx);
        return {
          inside: (await h.port().findByKey(KEY, tx))?.idempotency_key,
          outside: await h.port().findByKey(KEY),
        };
      });
      expect(seen).toEqual({ inside: KEY, outside: null });
      await expect(h.port().findByKey(KEY)).resolves.toEqual(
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

    it('a row with no key (a legacy row) is not matched by an empty, undefined or any other key', async () => {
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
        point: 5,
        type: 'add',
        action: 'signup',
        idempotency_key: null,
      });
      await expect(h.port().findByKey('')).resolves.toBeNull();
      await expect(
        h.port().findByKey(undefined as unknown as string),
      ).resolves.toBeNull();
      await expect(
        h.port().findByKey(null as unknown as string),
      ).resolves.toBeNull();
      await expect(h.port().findByKey(KEY)).resolves.toBeNull();
      await insert(newPoint());
      expect(await h.stored()).toHaveLength(3);
      await expect(h.port().findByKey(KEY)).resolves.toEqual(
        expect.objectContaining({ idempotency_key: KEY, point: 10 }),
      );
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
      expect(saved.user_id as unknown).toBe(asString);
      const [row] = await h.stored();
      expect(row.user_id).toBe(asString);
      expect(typeof row.user_id).toBe('string');
      const found = await h.port().findByKey(KEY);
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
