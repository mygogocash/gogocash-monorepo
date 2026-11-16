import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  UserEmailVerifiedRow,
  UserMarketRow,
  UserReadPort,
} from './user-read.port';

/**
 * The contract every `UserReadPort` adapter keeps (#6399 Part 0). The
 * MongoDB adapter runs it now; a later Postgres adapter runs the same
 * suite, so the two cannot drift.
 */
export interface UserReadContractHarness {
  /** A port over the members the suite empties before each test. */
  port(): UserReadPort;
  /** Empties the members. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id` and `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts one row outside the port. `_id` is an ObjectId. */
  store(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): UserReadPort;
}

const PRESENT = '639900000000000000000001';
const OTHER = '639900000000000000000002';
const ABSENT = '639900000000000000000099';
const NOT_AN_ID = 'not-an-object-id';

function member(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    id_firebase: id,
    email: `${id}@example.com`,
    username: `user-${id}`,
    name: 'Secret Name',
    ...fields,
  };
}

function keysOf(row: object): string[] {
  return Object.keys(row).sort();
}

export function describeUserReadPortContract(
  name: string,
  harness: () => UserReadContractHarness,
): void {
  describe(`UserReadPort contract: ${name}`, () => {
    let h: UserReadContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('a member who is not stored does not exist', async () => {
      await expect(h.port().existsById(ABSENT)).resolves.toBe(false);
    });

    it('a stored member exists, and a different id does not', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      await expect(h.port().existsById(PRESENT)).resolves.toBe(true);
      await expect(h.port().existsById(OTHER)).resolves.toBe(true);
      await expect(h.port().existsById(ABSENT)).resolves.toBe(false);
    });

    it('an id that is not an ObjectId throws, it is not a miss', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      const port = h.port();

      await expect(port.existsById(NOT_AN_ID)).rejects.toMatchObject({
        name: 'BSONError',
      });
      await expect(port.findMarketById(NOT_AN_ID)).rejects.toMatchObject({
        name: 'CastError',
      });
      await expect(port.findEmailVerifiedById(NOT_AN_ID)).rejects.toMatchObject(
        { name: 'CastError' },
      );
      await expect(port.existsById(PRESENT)).resolves.toBe(true);
    });

    it('the market read returns only that member market and no other field', async () => {
      await h.store(
        member(PRESENT, { market: 'TH', email_verified: true, mobile: '080' }),
      );
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id', 'market']);
      expect(String((row as UserMarketRow)._id)).toBe(PRESENT);
      expect((row as UserMarketRow).market).toBe('TH');
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('name');
      expect(row).not.toHaveProperty('email_verified');
      expect(row).not.toHaveProperty('mobile');

      const other = await h.port().findMarketById(OTHER);
      expect((other as UserMarketRow).market).toBe('VN');
    });

    it('a stored member with no market field comes back as _id only', async () => {
      await h.store(member(PRESENT, { email_verified: false }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id']);
      expect(row).not.toHaveProperty('market');
      expect(row).not.toHaveProperty('email');
    });

    it('a stored null market stays null', async () => {
      await h.store(member(PRESENT, { market: null }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id', 'market']);
      expect((row as UserMarketRow).market).toBeNull();
    });

    it('a market read of a missing member is null', async () => {
      await h.store(member(PRESENT, { market: 'TH' }));

      await expect(h.port().findMarketById(ABSENT)).resolves.toBeNull();
    });

    it('the email-verified read returns that flag and no other field', async () => {
      await h.store(
        member(PRESENT, { market: 'TH', email_verified: true, mobile: '080' }),
      );
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      const row = await h.port().findEmailVerifiedById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserEmailVerifiedRow)).toEqual([
        '_id',
        'email_verified',
      ]);
      expect(String((row as UserEmailVerifiedRow)._id)).toBe(PRESENT);
      expect((row as UserEmailVerifiedRow).email_verified).toBe(true);
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('market');
      expect(row).not.toHaveProperty('name');
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('mobile');

      const other = await h.port().findEmailVerifiedById(OTHER);
      expect((other as UserEmailVerifiedRow).email_verified).toBe(false);
    });

    it('a member with no email_verified field comes back as _id only', async () => {
      await h.store(member(PRESENT, { market: 'TH' }));

      const row = await h.port().findEmailVerifiedById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserEmailVerifiedRow)).toEqual(['_id']);
      expect(row).not.toHaveProperty('email_verified');
      expect(row).not.toHaveProperty('email');
    });

    it('an email-verified read of a missing member is null', async () => {
      await h.store(member(PRESENT, { email_verified: true }));

      await expect(h.port().findEmailVerifiedById(ABSENT)).resolves.toBeNull();
    });

    it('a read does not write', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      const before = await h.stored();

      await h.port().existsById(PRESENT);
      await h.port().findMarketById(PRESENT);
      await h.port().findEmailVerifiedById(PRESENT);

      expect(await h.stored()).toEqual(before);
    });

    it('a database failure on the existence check throws, it is not false', async () => {
      await expect(h.brokenPort().existsById(PRESENT)).rejects.toThrow();
    });

    it('a database failure on the market read throws, it is not null', async () => {
      await expect(h.brokenPort().findMarketById(PRESENT)).rejects.toThrow();
    });

    it('a database failure on the email-verified read throws, it is not null', async () => {
      await expect(
        h.brokenPort().findEmailVerifiedById(PRESENT),
      ).rejects.toThrow();
    });
  });
}
