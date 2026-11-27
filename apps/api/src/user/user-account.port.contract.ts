/**
 * Store-neutral contract for `UserAccountPort` (#6399 Part 7a).
 *
 * Both stores run this: the Mongo adapter on a throwaway replica set, and
 * `FakeUserAccount`, the leg PR CI runs. Fix round 1 (H1, M1, M2, L2, L3)
 * makes it bind the next store on its own:
 * - every read and write stores its decoy BEFORE its target, so a filter
 *   that loses a predicate finds the decoy first;
 * - each predicate of a filter has a row that differs in that predicate
 *   alone, each `$or` branch a row that matches only through it, and each
 *   predicate on a field a row may lack a row without the field;
 * - every write reads its committed row back in full, with the decoy's row
 *   unchanged, and has its miss;
 * - the writes send the service's own update documents (`$unset` of a
 *   present and a missing mark, `$addToSet` with `$each`, `$addToSet` and
 *   `$inc` on missing fields, plain fields beside `$unset`);
 * - every answer is compared in full, `_id` and Date types included: a
 *   hydrated answer is main's row (`Model.hydrate(row).toJSON()`, the
 *   schema's defaults and casts, no `id` virtual), a lean answer the stored
 *   row itself.
 * Every value is synthetic.
 */

import mongoose, { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { User, UserSchema } from './schemas/user.schema';
import type {
  UserAccountPort,
  UserAccountWriteOptions,
} from './user-account.port';

type Row = Record<string, unknown>;

const MEMBER = new Types.ObjectId('639907a00000000000000001');
const OTHER = new Types.ObjectId('639907a00000000000000002');
const THIRD = new Types.ObjectId('639907a00000000000000003');
const NOBODY = new Types.ObjectId('639907a000000000000000ff');
const RETIRED_HINT = RETIRED_PASSWORD_UIDS_INDEX.name;
const LOGIN_FIELDS = [
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
] as const;
const MARKS = {
  email_undeliverable_at: new Date('2026-11-20T01:00:00.000Z'),
  email_undeliverable_reason: 'bounce',
  email_undeliverable_fingerprint: 'fp-synthetic',
};
const MARK_UNSET = {
  email_undeliverable_at: '',
  email_undeliverable_reason: '',
  email_undeliverable_fingerprint: '',
};
const PROVEN_AT = new Date('2026-11-28T02:00:00.000Z');
const AFTER = { returnDocument: 'after' } as const;
const AFTER_VALIDATED = {
  returnDocument: 'after',
  runValidators: true,
} as const;

const offline = new mongoose.Mongoose();
const OfflineUser = offline.model<User>(User.name, UserSchema.clone());

/**
 * What an upsert's insert stores beside the filter and the update: the
 * schema's defaults (Mongoose's `setDefaultsOnInsert`) and `__v: 0`.
 */
function insertDefaults(): Row {
  const doc = new OfflineUser({}).toObject() as unknown as Row;
  delete doc._id;
  return { ...doc, __v: 0 };
}

/** `raw` as main's hydrated read answered it: `Model.hydrate(raw).toJSON()`. */
function hydratedRow(raw: Row): Row {
  return OfflineUser.hydrate(structuredCopy(raw)).toJSON() as unknown as Row;
}

function structuredCopy(row: Row): Row {
  const copy = (value: unknown): unknown => {
    if (value instanceof Types.ObjectId) return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(copy);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
      );
    }
    return value;
  };
  return copy(row) as Row;
}

function rowOf(rows: Row[], id: Types.ObjectId): Row | undefined {
  return rows.find(
    (row) => row._id instanceof Types.ObjectId && row._id.equals(id),
  );
}

export type UserAccountContractHarness = {
  port(): UserAccountPort;
  reset(): Promise<void>;
  /** Every stored row, raw (no defaults), in stored order. */
  stored(): Promise<Row[]>;
  /** Stores `row` as it is, bypassing the port. */
  seed(row: Row): Promise<void>;
  /** A port over the same rows whose every call fails with "users store is down". */
  brokenPort(): UserAccountPort;
};

export function describeUserAccountPortContract(
  name: string,
  harness: UserAccountContractHarness,
): void {
  const seedAll = async (...rows: Row[]) => {
    for (const row of rows) await harness.seed(row);
  };

  /**
   * Runs a write. Returns its answer, the stored rows after it, and the
   * window it ran in, which a committed row's `updatedAt` must fall inside.
   */
  const write = async (run: (port: UserAccountPort) => Promise<Row | null>) => {
    const from = Date.now();
    const answer = await run(harness.port());
    const to = Date.now();
    return { answer, rows: await harness.stored(), from, to };
  };

  /** `row` equals `expected` plus an `updatedAt` stamped inside the window. */
  const expectCommitted = (
    row: Row | undefined,
    expected: Row,
    window: { from: number; to: number },
  ) => {
    const stamp = row?.updatedAt;
    expect(stamp).toBeInstanceOf(Date);
    expect((stamp as Date).getTime()).toBeGreaterThanOrEqual(window.from);
    expect((stamp as Date).getTime()).toBeLessThanOrEqual(window.to);
    expect(row).toStrictEqual({ ...expected, updatedAt: stamp });
  };

  describe(`UserAccountPort (${name})`, () => {
    beforeEach(() => harness.reset());

    describe('findOne', () => {
      it('answers the member in full and not the decoy stored before it', async () => {
        const other = {
          _id: OTHER,
          id_firebase: 'fb-other',
          email: 'other@example.test',
        };
        const member = {
          _id: MEMBER,
          id_firebase: 'fb-member',
          email: 'member@example.test',
          retired_password_uids: ['pw-old-1', 'pw-old-2'],
          email_linked_at: PROVEN_AT,
        };
        await seedAll(other, member);
        const found = await harness
          .port()
          .findOne({ id_firebase: 'fb-member' });
        expect(found).toStrictEqual(hydratedRow(member));
        expect(found?._id).toBeInstanceOf(Types.ObjectId);
        expect(Object.getPrototypeOf(found)).toBe(Object.prototype);
        expect(found).not.toHaveProperty('id');
        expect(
          await harness.port().findOne({ id_firebase: 'fb-missing' }),
        ).toBeNull();
      });

      it('holds each predicate of an AND: a decoy per predicate is stored first', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-a', country: 'VN', locale: 'en' },
          { _id: THIRD, id_firebase: 'fb-b', country: 'TH', locale: 'th' },
          { _id: MEMBER, id_firebase: 'fb-c', country: 'VN', locale: 'th' },
        );
        const found = await harness
          .port()
          .findOne({ country: 'VN', locale: 'th' });
        expect(found?._id).toStrictEqual(MEMBER);
        expect(
          await harness.port().findOne({ country: 'VN', locale: 'vi' }),
        ).toBeNull();
      });

      it('matches an _id given as an ObjectId or as its hex text', async () => {
        const member = { _id: MEMBER, id_firebase: 'fb-member' };
        await seedAll({ _id: OTHER, id_firebase: 'fb-other' }, member);
        expect(await harness.port().findOne({ _id: MEMBER })).toStrictEqual(
          hydratedRow(member),
        );
        expect(
          await harness.port().findOne({ _id: MEMBER.toHexString() }),
        ).toStrictEqual(hydratedRow(member));
      });

      it('null matches a row that lacks the field, as MongoDB reads it', async () => {
        const member = { _id: MEMBER, id_firebase: 'fb-member' };
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-other', mobile: '+66810000002' },
          member,
        );
        expect(await harness.port().findOne({ mobile: null })).toStrictEqual(
          hydratedRow(member),
        );
      });

      it('a row without the asked field is not found by a value', async () => {
        await seedAll({ _id: OTHER, id_firebase: 'fb-other' });
        expect(
          await harness.port().findOne({ mobile: '+66810000001' }),
        ).toBeNull();
      });
    });

    describe('findById', () => {
      it('answers the member in full, by ObjectId or hex text, and null for a missing id', async () => {
        const member = {
          _id: MEMBER,
          id_firebase: 'fb-avatar-member',
          avatar_url: 'local-media:member.jpg',
        };
        await seedAll(
          {
            _id: OTHER,
            id_firebase: 'fb-avatar-other',
            avatar_url: 'local-media:other.jpg',
          },
          member,
        );
        const found = await harness.port().findById(MEMBER);
        expect(found).toStrictEqual(hydratedRow(member));
        expect(found?._id).toBeInstanceOf(Types.ObjectId);
        expect(
          await harness.port().findById(MEMBER.toHexString()),
        ).toStrictEqual(hydratedRow(member));
        expect(await harness.port().findById(NOBODY)).toBeNull();
      });

      it('a bad id fails with the cast Mongoose throws', async () => {
        const error = await harness
          .port()
          .findById('not-an-id')
          .then(
            () => null,
            (caught: unknown) => caught,
          );
        expect(error).toMatchObject({ name: 'CastError' });
        expect((error as Error).message).toMatch(/Cast to ObjectId/);
      });
    });

    describe('count', () => {
      it('counts the rows of each predicate and caps them at the limit', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-a', country: 'TH' },
          { _id: THIRD, id_firebase: 'fb-b', country: 'TH' },
          { _id: MEMBER, id_firebase: 'fb-c', country: 'TH' },
          { _id: NOBODY, id_firebase: 'fb-d', country: 'VN' },
        );
        expect(await harness.port().count({ country: 'TH' }, 2)).toBe(2);
        expect(await harness.port().count({ country: 'TH' }, 3)).toBe(3);
        expect(await harness.port().count({ country: 'TH' }, 10)).toBe(3);
        expect(await harness.port().count({ id_firebase: 'fb-c' }, 10)).toBe(1);
        expect(
          await harness
            .port()
            .count({ id_firebase: 'fb-c', country: 'VN' }, 10),
        ).toBe(0);
        expect(await harness.port().count({ country: 'LA' }, 10)).toBe(0);
      });

      it('null counts the rows that lack the field and a stored null; a value counts neither', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-a', mobile: '+66810000002' },
          { _id: THIRD, id_firebase: 'fb-b', mobile: null },
          { _id: MEMBER, id_firebase: 'fb-c' },
        );
        expect(await harness.port().count({ mobile: null }, 10)).toBe(2);
        expect(await harness.port().count({ mobile: '+66810000002' }, 10)).toBe(
          1,
        );
      });
    });

    describe('exists, the login lookups', () => {
      const clauses = (uid: string) =>
        LOGIN_FIELDS.map((field) => ({
          [field]: { $eq: uid, $type: 'string' },
        }));

      it.each(LOGIN_FIELDS)(
        'finds another account through %s alone, and never the asking member',
        async (field) => {
          const holder: Row = { _id: OTHER, id_firebase: 'fb-holder' };
          if (field === 'id_firebase') holder.id_firebase = 'uid-1';
          else holder[field] = 'uid-1';
          await seedAll(
            {
              _id: THIRD,
              id_firebase: 'fb-third',
              id_google: 'uid-2',
              id_facebook: 'uid-2',
              id_password: 'uid-2',
            },
            holder,
            { _id: MEMBER, id_firebase: 'fb-member' },
          );
          await expect(
            harness
              .port()
              .exists({ _id: { $ne: MEMBER }, $or: clauses('uid-1') }),
          ).resolves.toBe(true);
          await expect(
            harness.port().exists({ $or: clauses('uid-1') }),
          ).resolves.toBe(true);
          await expect(
            harness
              .port()
              .exists({ _id: { $ne: OTHER }, $or: clauses('uid-1') }),
          ).resolves.toBe(false);
        },
      );

      it('answers false when only the asking member holds the login, or when no row holds a login field', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-other' },
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            id_google: 'uid-1',
            id_password: 'uid-1',
          },
        );
        await expect(
          harness
            .port()
            .exists({ _id: { $ne: MEMBER }, $or: clauses('uid-1') }),
        ).resolves.toBe(false);
        await expect(
          harness.port().exists({
            _id: { $ne: MEMBER.toHexString() },
            $or: clauses('uid-1'),
          }),
        ).resolves.toBe(false);
        await expect(
          harness.port().exists({ $or: clauses('uid-9') }),
        ).resolves.toBe(false);
      });
    });

    describe('exists, the retired password logins (hinted)', () => {
      const retired = (uid: string) => ({
        retired_password_uids: { $eq: uid, $type: 'string' },
      });

      it('finds a uid held second in another account’s list, and not the asking member’s', async () => {
        await seedAll(
          {
            _id: OTHER,
            id_firebase: 'fb-other',
            retired_password_uids: ['pw-first', 'pw-asked'],
          },
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            retired_password_uids: ['pw-asked'],
          },
        );
        await expect(
          harness
            .port()
            .exists(
              { _id: { $ne: MEMBER }, ...retired('pw-asked') },
              RETIRED_HINT,
            ),
        ).resolves.toBe(true);
        await expect(
          harness.port().exists(retired('pw-asked'), RETIRED_HINT),
        ).resolves.toBe(true);
      });

      it('answers false for a uid only the asking member retired, a uid nobody holds, and a row without the list', async () => {
        await seedAll(
          {
            _id: OTHER,
            id_firebase: 'fb-other',
            retired_password_uids: ['pw-first', 'pw-second'],
          },
          { _id: THIRD, id_firebase: 'fb-third' },
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            retired_password_uids: ['pw-mine'],
          },
        );
        await expect(
          harness
            .port()
            .exists(
              { _id: { $ne: MEMBER }, ...retired('pw-mine') },
              RETIRED_HINT,
            ),
        ).resolves.toBe(false);
        await expect(
          harness.port().exists(retired('pw-nobody'), RETIRED_HINT),
        ).resolves.toBe(false);
      });

      it('a hint naming an index the store lacks fails the lookup instead of scanning', async () => {
        await seedAll({
          _id: OTHER,
          id_firebase: 'fb-other',
          retired_password_uids: ['pw-asked'],
        });
        await expect(
          harness
            .port()
            .exists(retired('pw-asked'), 'user_retired_password_uids_missing'),
        ).rejects.toThrow();
      });
    });

    describe('modifyById', () => {
      const member = (extra: Row = {}): Row => ({
        _id: MEMBER,
        id_firebase: 'fb-member',
        email: 'member@example.test',
        country: 'TH',
        session_version: 3,
        ...extra,
      });
      const other = (extra: Row = {}): Row => ({
        _id: OTHER,
        id_firebase: 'fb-other',
        email: 'other@example.test',
        country: 'TH',
        session_version: 3,
        id_facebook: 'fb-login-other',
        ...MARKS,
        ...extra,
      });

      it('claims a verified email: $set, and $unset of the marks it holds; the decoy stored first keeps its own', async () => {
        const seeded = member(MARKS);
        await seedAll(other(), seeded);
        const update = {
          $set: {
            email: 'claimed@example.test',
            email_verified: true,
            email_linked_at: PROVEN_AT,
            id_password: 'pw-claimed',
            email_undeliverable_cleared_at: PROVEN_AT,
          },
          $unset: MARK_UNSET,
        };
        const done = await write((port) =>
          port.modifyById(MEMBER, update, AFTER_VALIDATED),
        );
        const expected = member({
          email: 'claimed@example.test',
          email_verified: true,
          email_linked_at: PROVEN_AT,
          id_password: 'pw-claimed',
          email_undeliverable_cleared_at: PROVEN_AT,
        });
        expectCommitted(rowOf(done.rows, MEMBER), expected, done);
        expect(done.answer).toStrictEqual(
          hydratedRow(rowOf(done.rows, MEMBER)!),
        );
        expect(done.answer?._id).toBeInstanceOf(Types.ObjectId);
        expect(rowOf(done.rows, OTHER)).toStrictEqual(other());
      });

      it('an $unset of marks the member lacks changes nothing else', async () => {
        await seedAll(other(), member());
        const done = await write((port) =>
          port.modifyById(
            MEMBER,
            {
              $set: {
                email_verified: true,
                email_undeliverable_cleared_at: PROVEN_AT,
              },
              $unset: MARK_UNSET,
            },
            AFTER_VALIDATED,
          ),
        );
        expectCommitted(
          rowOf(done.rows, MEMBER),
          member({
            email_verified: true,
            email_undeliverable_cleared_at: PROVEN_AT,
          }),
          done,
        );
        expect(rowOf(done.rows, OTHER)).toStrictEqual(other());
      });

      it('claims a verified phone: $set and $addToSet on a phone list the member lacks, then on one it holds', async () => {
        await seedAll(
          other({ firebase_phone_uids: ['phone-other'] }),
          member(),
        );
        const claim = (login: string) =>
          write((port) =>
            port.modifyById(
              MEMBER,
              {
                $set: {
                  mobile: '+66810000001',
                  verified_phone_e164: '+66810000001',
                },
                $addToSet: { firebase_phone_uids: login },
              },
              AFTER_VALIDATED,
            ),
          );
        const first = await claim('phone-1');
        expectCommitted(
          rowOf(first.rows, MEMBER),
          member({
            mobile: '+66810000001',
            verified_phone_e164: '+66810000001',
            firebase_phone_uids: ['phone-1'],
          }),
          first,
        );
        expect(first.answer).toStrictEqual(
          hydratedRow(rowOf(first.rows, MEMBER)!),
        );
        await claim('phone-2');
        const again = await claim('phone-1');
        expectCommitted(
          rowOf(again.rows, MEMBER),
          member({
            mobile: '+66810000001',
            verified_phone_e164: '+66810000001',
            firebase_phone_uids: ['phone-1', 'phone-2'],
          }),
          again,
        );
        expect(rowOf(again.rows, OTHER)).toStrictEqual(
          other({ firebase_phone_uids: ['phone-other'] }),
        );
      });

      it('claims a social login with $set', async () => {
        await seedAll(other(), member());
        const done = await write((port) =>
          port.modifyById(
            MEMBER,
            { $set: { id_google: 'google-member' } },
            AFTER_VALIDATED,
          ),
        );
        expectCommitted(
          rowOf(done.rows, MEMBER),
          member({ id_google: 'google-member' }),
          done,
        );
        expect(done.answer).toStrictEqual(
          hydratedRow(rowOf(done.rows, MEMBER)!),
        );
        expect(rowOf(done.rows, OTHER)).toStrictEqual(other());
      });

      it('releases a social login with $unset, leaving no empty value, and a missing one changes nothing else', async () => {
        await seedAll(other(), member({ id_facebook: 'fb-login-member' }));
        const done = await write((port) =>
          port.modifyById(MEMBER, { $unset: { id_facebook: '' } }, AFTER),
        );
        expectCommitted(rowOf(done.rows, MEMBER), member(), done);
        expect(rowOf(done.rows, MEMBER)).not.toHaveProperty('id_facebook');
        expect(done.answer).toStrictEqual(
          hydratedRow(rowOf(done.rows, MEMBER)!),
        );
        expect(rowOf(done.rows, OTHER)).toStrictEqual(other());
        const again = await write((port) =>
          port.modifyById(MEMBER, { $unset: { id_facebook: '' } }, AFTER),
        );
        expectCommitted(rowOf(again.rows, MEMBER), member(), again);
      });

      it('ends sessions on a lean write: $inc from the stored version, and from zero when it is missing', async () => {
        await seedAll(other(), member());
        const bump = await write((port) =>
          port.modifyById(
            MEMBER,
            {
              $inc: { session_version: 1 },
              $set: { sessions_revoked_at: PROVEN_AT },
            },
            { returnDocument: 'after', lean: true },
          ),
        );
        expectCommitted(
          rowOf(bump.rows, MEMBER),
          member({ session_version: 4, sessions_revoked_at: PROVEN_AT }),
          bump,
        );
        expect(bump.answer).toStrictEqual(rowOf(bump.rows, MEMBER));
        expect(bump.answer?._id).toBeInstanceOf(Types.ObjectId);
        expect(rowOf(bump.rows, OTHER)).toStrictEqual(other());

        await harness.reset();
        const missing = member();
        delete missing.session_version;
        await seedAll(other(), missing);
        const first = await write((port) =>
          port.modifyById(
            MEMBER,
            {
              $inc: { session_version: 1 },
              $set: { sessions_revoked_at: PROVEN_AT },
            },
            { returnDocument: 'after', lean: true },
          ),
        );
        expect(first.answer?.session_version).toBe(1);
        expect(first.answer).toStrictEqual(rowOf(first.rows, MEMBER));
      });

      it('writes plain fields beside $unset (update with a blank contact) and a plain update alone', async () => {
        await seedAll(other(), member({ username: 'Old Name' }));
        const mixed = await write((port) =>
          port.modifyById(
            MEMBER,
            { username: 'New Name', country: 'VN', $unset: { email: '' } },
            AFTER,
          ),
        );
        const expected = member({ username: 'New Name', country: 'VN' });
        delete expected.email;
        expectCommitted(rowOf(mixed.rows, MEMBER), expected, mixed);
        expect(mixed.answer).toStrictEqual(
          hydratedRow(rowOf(mixed.rows, MEMBER)!),
        );
        const plain = await write((port) =>
          port.modifyById(MEMBER, { avatar_url: 'local-media:new.jpg' }, AFTER),
        );
        expectCommitted(
          rowOf(plain.rows, MEMBER),
          { ...expected, avatar_url: 'local-media:new.jpg' },
          plain,
        );
        expect(rowOf(plain.rows, OTHER)).toStrictEqual(other());
      });

      it('answers the row from before the write when not asked for the one after', async () => {
        const seeded = member();
        await seedAll(other(), seeded);
        const done = await write((port) =>
          port.modifyById(MEMBER, { $set: { country: 'VN' } }, {}),
        );
        expect(done.answer).toStrictEqual(hydratedRow(seeded));
        expectCommitted(
          rowOf(done.rows, MEMBER),
          member({ country: 'VN' }),
          done,
        );
      });

      it('a missing id is null and writes nothing', async () => {
        await seedAll(other(), member());
        const before = await harness.stored();
        const missed = await harness
          .port()
          .modifyById(NOBODY, { $set: { country: 'VN' } }, AFTER);
        expect(missed).toBeNull();
        expect(await harness.stored()).toStrictEqual(before);
      });

      it('a bad id fails with the cast Mongoose throws and writes nothing', async () => {
        await seedAll(other(), member());
        const before = await harness.stored();
        await expect(
          harness
            .port()
            .modifyById('not-an-id', { $set: { country: 'VN' } }, AFTER),
        ).rejects.toMatchObject({ name: 'CastError' });
        expect(await harness.stored()).toStrictEqual(before);
      });

      it.each([
        ['verified phone', 'verified_phone_e164', '+66810000002'],
        ['mobile', 'mobile', '+66810000002'],
        ['LINE handle', 'id_line', 'U-taken'],
        ['Google login', 'id_google', 'google-taken'],
      ])(
        'refuses a second %s and leaves both rows',
        async (_label, field, value) => {
          const holder = other({ [field]: value });
          await seedAll(holder, member());
          await expect(
            harness
              .port()
              .modifyById(
                MEMBER,
                { $set: { [field]: value } },
                AFTER_VALIDATED,
              ),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          const rows = await harness.stored();
          expect(rowOf(rows, MEMBER)).toStrictEqual(member());
          expect(rowOf(rows, OTHER)).toStrictEqual(holder);
        },
      );
    });

    describe('modifyOne', () => {
      const casFilter = (email: string) => ({
        _id: MEMBER,
        email,
        email_verified: true,
      });
      const replaceUpdate = {
        $set: {
          email: 'new@example.test',
          email_verified: true,
          id_password: 'pw-new',
          sessions_revoked_at: PROVEN_AT,
          email_undeliverable_cleared_at: PROVEN_AT,
        },
        $unset: MARK_UNSET,
        $inc: { session_version: 1 },
        $addToSet: {
          firebase_uids_pending_delete: { $each: ['pw-old-a'] },
          retired_password_uids: { $each: ['pw-old-a', 'pw-old-b'] },
        },
      };

      it('replaces a verified email in one compare-and-set: $set, $unset, $inc on a missing version, $addToSet with $each', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          email: 'other@example.test',
          email_verified: true,
          retired_password_uids: ['pw-other'],
          ...MARKS,
        };
        await seedAll(otherRow, {
          _id: MEMBER,
          id_firebase: 'fb-member',
          email: 'old@example.test',
          email_verified: true,
          retired_password_uids: ['pw-older', 'pw-old-a'],
          ...MARKS,
        });
        const done = await write((port) =>
          port.modifyOne(
            casFilter('old@example.test'),
            replaceUpdate,
            AFTER_VALIDATED,
          ),
        );
        expectCommitted(
          rowOf(done.rows, MEMBER),
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            email: 'new@example.test',
            email_verified: true,
            id_password: 'pw-new',
            sessions_revoked_at: PROVEN_AT,
            email_undeliverable_cleared_at: PROVEN_AT,
            session_version: 1,
            firebase_uids_pending_delete: ['pw-old-a'],
            retired_password_uids: ['pw-older', 'pw-old-a', 'pw-old-b'],
          },
          done,
        );
        expect(done.answer).toStrictEqual(
          hydratedRow(rowOf(done.rows, MEMBER)!),
        );
        expect(rowOf(done.rows, OTHER)).toStrictEqual(otherRow);
      });

      it('misses when another member holds the expected verified address: the _id holds', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          email: 'old@example.test',
          email_verified: true,
        };
        const memberRow = {
          _id: MEMBER,
          id_firebase: 'fb-member',
          email: 'mine@example.test',
          email_verified: true,
        };
        await seedAll(otherRow, memberRow);
        const missed = await harness
          .port()
          .modifyOne(
            casFilter('old@example.test'),
            replaceUpdate,
            AFTER_VALIDATED,
          );
        expect(missed).toBeNull();
        expect(await harness.stored()).toStrictEqual([otherRow, memberRow]);
      });

      it.each([
        [
          'an unverified address',
          { email: 'old@example.test', email_verified: false },
        ],
        ['an address with no verified flag', { email: 'old@example.test' }],
        [
          'a verified flag and another address',
          { email: 'mine@example.test', email_verified: true },
        ],
        ['a verified flag and no address', { email_verified: true }],
      ])(
        'misses a member holding %s, and changes nothing',
        async (_label, fields) => {
          const decoy = {
            _id: OTHER,
            id_firebase: 'fb-other',
            email: 'other@example.test',
            email_verified: true,
          };
          const memberRow = {
            _id: MEMBER,
            id_firebase: 'fb-member',
            ...fields,
          };
          await seedAll(decoy, memberRow);
          const missed = await harness
            .port()
            .modifyOne(
              casFilter('old@example.test'),
              replaceUpdate,
              AFTER_VALIDATED,
            );
          expect(missed).toBeNull();
          expect(await harness.stored()).toStrictEqual([decoy, memberRow]);
        },
      );

      it('refuses an address another member holds and leaves both rows', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          email: 'taken@example.test',
          email_verified: true,
        };
        const memberRow = {
          _id: MEMBER,
          id_firebase: 'fb-member',
          email: 'mine@example.test',
          email_verified: true,
        };
        await seedAll(otherRow, memberRow);
        await expect(
          harness
            .port()
            .modifyOne(
              casFilter('mine@example.test'),
              { $set: { email: 'taken@example.test' } },
              AFTER_VALIDATED,
            ),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(await harness.stored()).toStrictEqual([otherRow, memberRow]);
      });

      it('writes the locale (lean) and the country of the member named by _id only', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          country: 'TH',
          locale: 'en',
        };
        await seedAll(otherRow, {
          _id: MEMBER,
          id_firebase: 'fb-member',
          country: 'TH',
          locale: 'en',
        });
        const locale = await write((port) =>
          port.modifyOne(
            { _id: MEMBER },
            { $set: { locale: 'th' } },
            { returnDocument: 'after', lean: true },
          ),
        );
        expectCommitted(
          rowOf(locale.rows, MEMBER),
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            country: 'TH',
            locale: 'th',
          },
          locale,
        );
        expect(locale.answer).toStrictEqual(rowOf(locale.rows, MEMBER));
        const country = await write((port) =>
          port.modifyOne({ _id: MEMBER }, { country: 'VN' }, AFTER),
        );
        expectCommitted(
          rowOf(country.rows, MEMBER),
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            country: 'VN',
            locale: 'th',
          },
          country,
        );
        expect(country.answer).toStrictEqual(
          hydratedRow(rowOf(country.rows, MEMBER)!),
        );
        expect(rowOf(country.rows, OTHER)).toStrictEqual(otherRow);
        expect(
          await harness
            .port()
            .modifyOne({ _id: NOBODY }, { country: 'VN' }, AFTER),
        ).toBeNull();
      });

      it('upserts a new firebase id with the schema defaults, then updates the same row', async () => {
        const otherRow = { _id: OTHER, id_firebase: 'fb-other', country: 'TH' };
        await seedAll(otherRow);
        const created = await write((port) =>
          port.modifyOne(
            { id_firebase: 'fb-fresh' },
            { id_firebase: 'fb-fresh', country: 'TH' },
            { upsert: true, returnDocument: 'after' },
          ),
        );
        expect(created.rows).toHaveLength(2);
        expect(rowOf(created.rows, OTHER)).toStrictEqual(otherRow);
        const inserted = created.rows.find(
          (row) => row.id_firebase === 'fb-fresh',
        );
        expect(inserted?._id).toBeInstanceOf(Types.ObjectId);
        expect(inserted?.createdAt).toStrictEqual(inserted?.updatedAt);
        expectCommitted(
          inserted,
          {
            ...insertDefaults(),
            _id: inserted?._id,
            id_firebase: 'fb-fresh',
            country: 'TH',
            createdAt: inserted?.createdAt,
          },
          created,
        );
        expect(created.answer).toStrictEqual(hydratedRow(inserted!));

        const again = await write((port) =>
          port.modifyOne(
            { id_firebase: 'fb-fresh' },
            { id_firebase: 'fb-fresh', country: 'VN' },
            { upsert: true, returnDocument: 'after' },
          ),
        );
        expect(again.rows).toHaveLength(2);
        const updated = rowOf(again.rows, inserted!._id as Types.ObjectId);
        expectCommitted(updated, { ...inserted, country: 'VN' }, again);
        expect(again.answer).toStrictEqual(hydratedRow(updated!));
        expect(rowOf(again.rows, OTHER)).toStrictEqual(otherRow);
      });

      it('a matching upsert is not a duplicate key and inserts nothing', async () => {
        const memberRow = { _id: MEMBER, id_firebase: 'fb-same' };
        await seedAll({ _id: OTHER, id_firebase: 'fb-other' }, memberRow);
        const done = await write((port) =>
          port.modifyOne(
            { id_firebase: 'fb-same' },
            { id_firebase: 'fb-same', country: 'VN' },
            { upsert: true, returnDocument: 'after' },
          ),
        );
        expect(done.rows).toHaveLength(2);
        expectCommitted(
          rowOf(done.rows, MEMBER),
          { ...memberRow, country: 'VN' },
          done,
        );
      });
    });

    describe('failures', () => {
      it('a store failure rejects and writes nothing', async () => {
        await harness.seed({
          _id: MEMBER,
          id_firebase: 'fb-down',
          country: 'TH',
        });
        const before = await harness.stored();
        const broken = harness.brokenPort();
        await expect(
          broken.modifyById(MEMBER, { $set: { country: 'VN' } }, AFTER),
        ).rejects.toThrow('users store is down');
        await expect(
          broken.modifyOne(
            { _id: MEMBER },
            { $set: { country: 'VN' } },
            AFTER as UserAccountWriteOptions,
          ),
        ).rejects.toThrow('users store is down');
        expect(await harness.stored()).toStrictEqual(before);
      });

      it('a non-duplicate store error is rethrown as that error', async () => {
        const broken = harness.brokenPort();
        for (const read of [
          () => broken.findOne({ id_firebase: 'x' }),
          () => broken.findById(MEMBER),
          () => broken.count({}, 2),
          () => broken.exists({ id_firebase: 'x' }),
          () => broken.exists({ id_firebase: 'x' }, RETIRED_HINT),
        ]) {
          const error = await read().then(
            () => null,
            (caught: unknown) => caught,
          );
          expect(error).toMatchObject({
            name: 'MongoServerError',
            message: 'users store is down',
          });
          expect(error).not.toBeInstanceOf(DuplicateKeyError);
        }
      });
    });
  });
}
