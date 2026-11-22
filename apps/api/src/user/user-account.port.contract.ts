/**
 * Store-neutral contract for `UserAccountPort` (#6399 Part 7a).
 *
 * Both stores run this: the Mongo adapter on a throwaway replica set, and
 * `FakeUserAccount`. A second member's row is present for every
 * member-scoped read and write. Each predicate in a filter has a row that
 * matches every other condition and differs in that one.
 */

import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { UserAccountPort } from './user-account.port';

export const MEMBER = new Types.ObjectId('639907a00000000000000001');
export const OTHER = new Types.ObjectId('639907a00000000000000002');

export type UserAccountContractHarness = {
  port(): UserAccountPort;
  reset(): Promise<void>;
  stored(): Promise<Record<string, unknown>[]>;
  seed(row: Record<string, unknown>): Promise<void>;
  brokenPort(): UserAccountPort;
};

export function describeUserAccountPortContract(
  name: string,
  harness: UserAccountContractHarness,
): void {
  describe(`UserAccountPort (${name})`, () => {
    beforeEach(() => harness.reset());

    it('finds one member and leaves the other member unread as a match', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'member',
        email: 'member@example.test',
      });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'other',
        email: 'other@example.test',
      });
      const found = await harness.port().findOne({ id_firebase: 'member' });
      expectPlainRow(found);
      expect(found).toMatchObject({
        id_firebase: 'member',
        email: 'member@example.test',
      });
      expect(
        await harness.port().findOne({ id_firebase: 'missing' }),
      ).toBeNull();
    });

    it('findById returns the member and null for a missing id', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'avatar-member',
        avatar_url: 'local-media:a.jpg',
      });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'avatar-other',
        avatar_url: 'local-media:b.jpg',
      });
      const found = await harness.port().findById(MEMBER);
      expect(found).toMatchObject({ avatar_url: 'local-media:a.jpg' });
      expect(await harness.port().findById(new Types.ObjectId())).toBeNull();
    });

    it('counts with the limit and ignores the other member', async () => {
      await harness.seed({ _id: MEMBER, id_firebase: 'a' });
      await harness.seed({ _id: OTHER, id_firebase: 'b' });
      await harness.seed({ _id: new Types.ObjectId(), id_firebase: 'c' });
      expect(await harness.port().count({}, 2)).toBe(2);
      expect(await harness.port().count({ id_firebase: 'a' }, 10)).toBe(1);
    });

    it('exists matches one $or branch and rejects a row that matches none', async () => {
      await harness.seed({
        _id: OTHER,
        id_firebase: 'google-other',
        id_google: 'uid-1',
      });
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'line-member',
        id_line: 'someone-else',
      });
      const held = await harness.port().exists({
        _id: { $ne: MEMBER },
        $or: [
          { id_google: { $eq: 'uid-1', $type: 'string' } },
          { id_line: { $eq: 'uid-1', $type: 'string' } },
        ],
      });
      expect(held).toBe(true);
      const clear = await harness.port().exists({
        _id: { $ne: OTHER },
        $or: [{ id_google: { $eq: 'uid-1', $type: 'string' } }],
      });
      expect(clear).toBe(false);
    });

    it('a hinted exists still answers from the matching row', async () => {
      await harness.seed({
        _id: OTHER,
        id_firebase: 'retired-other',
        retired_password_uids: ['old-uid'],
      });
      const held = await harness
        .port()
        .exists(
          { retired_password_uids: { $eq: 'old-uid', $type: 'string' } },
          'user_retired_password_uids_v1',
        );
      expect(held).toBe(true);
    });

    it('upserts a new firebase id and updates the same id', async () => {
      const created = await harness
        .port()
        .modifyOne(
          { id_firebase: 'fresh' },
          { id_firebase: 'fresh', country: 'TH' },
          { upsert: true, returnDocument: 'after' },
        );
      expect(created).toMatchObject({ id_firebase: 'fresh', country: 'TH' });
      const again = await harness
        .port()
        .modifyOne(
          { id_firebase: 'fresh' },
          { id_firebase: 'fresh', country: 'VN' },
          { upsert: true, returnDocument: 'after' },
        );
      expect(again).toMatchObject({ country: 'VN' });
      expect(await harness.stored()).toHaveLength(1);
    });

    it('a matching upsert is not a duplicate key', async () => {
      await harness.seed({ _id: MEMBER, id_firebase: 'same' });
      await expect(
        harness
          .port()
          .modifyOne(
            { id_firebase: 'same' },
            { id_firebase: 'same', country: 'TH' },
            { upsert: true, returnDocument: 'after' },
          ),
      ).resolves.toMatchObject({ country: 'TH' });
    });

    it('refuses a second email and leaves both rows', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'email-member',
        email: 'mine@example.test',
        email_verified: true,
      });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'email-other',
        email: 'taken@example.test',
        email_verified: true,
      });
      await expect(
        harness
          .port()
          .modifyOne(
            { _id: MEMBER, email: 'mine@example.test', email_verified: true },
            { $set: { email: 'taken@example.test' } },
            { returnDocument: 'after', runValidators: true },
          ),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      const rows = await harness.stored();
      expect(rows.find((row) => same(row._id, MEMBER))?.email).toBe(
        'mine@example.test',
      );
      expect(rows.find((row) => same(row._id, OTHER))?.email).toBe(
        'taken@example.test',
      );
    });

    it('refuses a second verified phone', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'phone-member',
        verified_phone_e164: '+66810000001',
      });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'phone-other',
        verified_phone_e164: '+66810000002',
      });
      await expect(
        harness.port().modifyById(
          MEMBER,
          {
            $set: {
              verified_phone_e164: '+66810000002',
              phone_verified: true,
            },
          },
          { returnDocument: 'after' },
        ),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('refuses a second LINE handle', async () => {
      await harness.seed({ _id: MEMBER, id_firebase: 'line-free' });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'line-taken',
        id_line: 'U-taken',
      });
      await expect(
        harness
          .port()
          .modifyById(
            MEMBER,
            { $set: { id_line: 'U-taken' } },
            { returnDocument: 'after' },
          ),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('a failed compare-and-set changes nothing', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'cas-member',
        email: 'mine@example.test',
        email_verified: true,
      });
      const missed = await harness
        .port()
        .modifyOne(
          { _id: MEMBER, email: 'other@example.test', email_verified: true },
          { $set: { email: 'new@example.test' } },
          { returnDocument: 'after', runValidators: true },
        );
      expect(missed).toBeNull();
      const rows = await harness.stored();
      expect(rows[0]?.email).toBe('mine@example.test');
    });

    it('writes only the member whose id is in the filter', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'country-member',
        country: 'TH',
        session_version: 1,
      });
      await harness.seed({
        _id: OTHER,
        id_firebase: 'country-other',
        country: 'TH',
        session_version: 1,
      });
      await harness
        .port()
        .modifyById(
          MEMBER,
          { $set: { country: 'VN' }, $inc: { session_version: 1 } },
          { returnDocument: 'after' },
        );
      const rows = await harness.stored();
      expect(rows.find((row) => same(row._id, OTHER))).toMatchObject({
        country: 'TH',
        session_version: 1,
      });
    });

    it('increments a missing session version from zero on a lean write', async () => {
      await harness.seed({ _id: MEMBER, id_firebase: 'member' });
      const updated = await harness
        .port()
        .modifyById(
          MEMBER,
          { $inc: { session_version: 1 } },
          { returnDocument: 'after', lean: true },
        );
      expect(updated?.session_version).toBe(1);
    });

    it('adds a retired uid once', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'retire-member',
        email: 'a@example.test',
        email_verified: true,
      });
      await harness.port().modifyOne(
        { _id: MEMBER, email: 'a@example.test', email_verified: true },
        {
          $set: { email: 'b@example.test' },
          $addToSet: { retired_password_uids: 'old-uid' },
        },
        { returnDocument: 'after', runValidators: true },
      );
      const row = (await harness.stored())[0];
      expect(row?.retired_password_uids).toEqual(['old-uid']);
    });

    it('a missing id is null and writes nothing', async () => {
      const missing = await harness
        .port()
        .modifyById(
          new Types.ObjectId(),
          { $set: { country: 'TH' } },
          { returnDocument: 'after' },
        );
      expect(missing).toBeNull();
      expect(await harness.stored()).toEqual([]);
    });

    it('a store failure rejects and writes nothing', async () => {
      await harness.seed({
        _id: MEMBER,
        id_firebase: 'down-member',
        country: 'TH',
      });
      const broken = harness.brokenPort();
      await expect(
        broken.modifyById(
          MEMBER,
          { $set: { country: 'VN' } },
          { returnDocument: 'after' },
        ),
      ).rejects.toThrow('users store is down');
      const rows = await harness.stored();
      expect(rows.find((row) => same(row._id, MEMBER))?.country).toBe('TH');
    });

    it('a non-duplicate store error is rethrown as that error', async () => {
      const broken = harness.brokenPort();
      const error = await broken.findOne({ id_firebase: 'x' }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toMatchObject({
        name: 'MongoServerError',
        message: 'users store is down',
      });
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
    });
  });
}

function same(left: unknown, right: Types.ObjectId): boolean {
  if (left instanceof Types.ObjectId) return left.equals(right);
  return String(left) === right.toHexString();
}
