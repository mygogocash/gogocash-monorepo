import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  UserIdentityInsert,
  UserIdentityPort,
} from './user-identity.port';

/**
 * The contract every UserIdentityPort adapter keeps (#6399 Part 6).
 * The MongoDB adapter runs it now. A later Postgres adapter runs the same
 * suite.
 */
export interface UserIdentityContractHarness {
  port(): UserIdentityPort;
  reset(): Promise<void>;
  /** Stored rows, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts one row outside the port. */
  store(row: Record<string, unknown>): Promise<void>;
  brokenPort(): UserIdentityPort;
}

const MEMBER = new Types.ObjectId('639906000000000000000001');
const OTHER = new Types.ObjectId('639906000000000000000002');
const WHEN = new Date('2026-11-16T05:00:00.000Z');

function keysOf(row: object): string[] {
  return Object.keys(row).sort();
}

function insert(fields: Partial<UserIdentityInsert> = {}): UserIdentityInsert {
  return {
    user_id: MEMBER,
    provider: 'minipay',
    external_user_id: '0xabc',
    linked_at: WHEN,
    ...fields,
  };
}

export function describeUserIdentityPortContract(
  name: string,
  harness: () => UserIdentityContractHarness,
): void {
  describe(`UserIdentityPort contract: ${name}`, () => {
    let h: UserIdentityContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('an unknown pair has no active owner', async () => {
      await expect(h.port().findActive('minipay', '0xabc')).resolves.toBeNull();
    });

    it('findActive returns only user_id, and a released row is not the owner', async () => {
      await h.store({
        user_id: OTHER,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: true,
      });
      await h.store({
        user_id: MEMBER,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: false,
      });

      const owner = await h.port().findActive('minipay', '0xabc');

      expect(owner).toEqual({ user_id: MEMBER });
      expect(keysOf(owner!)).toEqual(['user_id']);
      expectPlainRow(owner);
    });

    it('a pair that is only released has no active owner', async () => {
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-line',
        released: true,
      });

      await expect(h.port().findActive('line', 'U-line')).resolves.toBeNull();
    });

    it('insertActive stores the active row and returns only user_id', async () => {
      const saved = await h
        .port()
        .insertActive(
          insert({ verified_by: 'siwe', metadata: { role: 'signer' } }),
        );

      expect(saved).toEqual({ user_id: MEMBER });
      expect(keysOf(saved as object)).toEqual(['user_id']);
      expectPlainRow(saved);
      const stored = await h.stored();
      expect(stored).toEqual([
        expect.objectContaining({
          user_id: MEMBER,
          provider: 'minipay',
          external_user_id: '0xabc',
          released: false,
          verified_by: 'siwe',
          linked_at: WHEN,
          metadata: { role: 'signer' },
        }),
      ]);
    });

    it('a second active pair is duplicate and does not write another row', async () => {
      await expect(h.port().insertActive(insert())).resolves.toEqual({
        user_id: MEMBER,
      });

      await expect(
        h.port().insertActive(insert({ user_id: OTHER })),
      ).resolves.toBe('duplicate');

      const stored = await h.stored();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(expect.objectContaining({ user_id: MEMBER }));
    });

    it('a released row does not block a new active grant of the same pair', async () => {
      await h.store({
        user_id: OTHER,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: true,
      });

      await expect(h.port().insertActive(insert())).resolves.toEqual({
        user_id: MEMBER,
      });
      const stored = await h.stored();
      expect(stored.filter((row) => row.released === false)).toHaveLength(1);
    });

    it('releaseActive flips the active row and leaves a different pair', async () => {
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-line',
        released: false,
      });
      await h.store({
        user_id: MEMBER,
        provider: 'telegram',
        external_user_id: 'tg-1',
        released: false,
      });

      await h.port().releaseActive({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-line',
        released_at: WHEN,
      });

      const stored = await h.stored();
      expect(stored).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider: 'line',
            released: true,
            released_at: WHEN,
          }),
          expect.objectContaining({ provider: 'telegram', released: false }),
        ]),
      );
    });

    it('releasing a missing row changes nothing', async () => {
      await h.port().releaseActive({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'missing',
        released_at: WHEN,
      });
      await expect(h.stored()).resolves.toEqual([]);
    });

    it('listForUser returns active rows, sorted, with only the two fields', async () => {
      await h.store({
        user_id: MEMBER,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: false,
        verified_by: 'siwe',
      });
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-b',
        released: false,
      });
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-a',
        released: true,
      });
      await h.store({
        user_id: OTHER,
        provider: 'facebook',
        external_user_id: 'fb-other',
        released: false,
      });

      const rows = await h.port().listForUser(MEMBER, false);

      expect(rows).toEqual([
        { provider: 'line', external_user_id: 'U-b' },
        { provider: 'minipay', external_user_id: '0xabc' },
      ]);
      expect(keysOf(rows[0])).toEqual(['external_user_id', 'provider']);
      expectPlainRow(rows);
    });

    it('listForUser can include released rows, still sorted', async () => {
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-b',
        released: false,
      });
      await h.store({
        user_id: MEMBER,
        provider: 'line',
        external_user_id: 'U-a',
        released: true,
      });

      await expect(h.port().listForUser(MEMBER, true)).resolves.toEqual([
        { provider: 'line', external_user_id: 'U-a' },
        { provider: 'line', external_user_id: 'U-b' },
      ]);
    });

    it('purgeForUser deletes both stored forms and leaves another member', async () => {
      await h.store({
        user_id: MEMBER,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: false,
      });
      await h.store({
        user_id: MEMBER.toHexString(),
        provider: 'line',
        external_user_id: 'U-line',
        released: true,
      });
      await h.store({
        user_id: OTHER,
        provider: 'facebook',
        external_user_id: 'fb-other',
        released: false,
      });

      await expect(h.port().purgeForUser(MEMBER)).resolves.toBe(2);

      const stored = await h.stored();
      expect(stored).toEqual([
        expect.objectContaining({
          user_id: OTHER,
          provider: 'facebook',
        }),
      ]);
    });

    it('purging a member with no rows returns 0', async () => {
      await expect(h.port().purgeForUser(MEMBER)).resolves.toBe(0);
    });

    it('a down database throws on every method', async () => {
      const broken = h.brokenPort();
      await expect(broken.findActive('minipay', '0xabc')).rejects.toThrow();
      await expect(broken.insertActive(insert())).rejects.toThrow();
      await expect(
        broken.releaseActive({
          user_id: MEMBER,
          provider: 'line',
          external_user_id: 'U-line',
          released_at: WHEN,
        }),
      ).rejects.toThrow();
      await expect(broken.listForUser(MEMBER, false)).rejects.toThrow();
      await expect(broken.purgeForUser(MEMBER)).rejects.toThrow();
    });
  });
}
