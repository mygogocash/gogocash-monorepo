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
 * Fix round 2 (NH1) adds the id order: every id-keyed read and write stores
 * a decoy on each side of its target's id, and has a miss whose id sorts
 * between stored ids, so an id match that seeks to the nearest row fails.
 * Every value is synthetic.
 */

import mongoose, { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mergeMemberMarketScope } from 'src/admin/scope/admin-geo-scope';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  accountDeletionRequestFilter,
  accountDeletionRequestUpdate,
} from './account-deletion-schedule';
import { MERGED_LIST_PROJECTION } from './merged-account';
import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { User, UserSchema } from './schemas/user.schema';
import type {
  UserAccountPort,
  UserAccountWriteOptions,
} from './user-account.port';

type Row = Record<string, unknown>;

/*
 * Fix round 2 (NH1): the ids leave a stored row on each side of every target
 * and of every miss. THIRD sorts below MEMBER and OTHER above it, and each
 * id-keyed case stores both before MEMBER. NOBODY, the miss, sorts between
 * MEMBER and OTHER. So an id match that seeks to the nearest row, at or after
 * the id or at or before it, reaches a decoy and fails by an answer. A
 * compare-and-set's expected address can sit on one row only (it is a unique
 * key), so those cases run once with its holder below the id and once above.
 */
const THIRD = new Types.ObjectId('639907a00000000000000010');
const MEMBER = new Types.ObjectId('639907a00000000000000020');
const NOBODY = new Types.ObjectId('639907a00000000000000025');
const OTHER = new Types.ObjectId('639907a00000000000000030');
/** The id order the cases rely on, read back by the first case. */
const ID_ORDER = [THIRD, MEMBER, NOBODY, OTHER];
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
  /** Refuses a schedule write while preserving the seeded rows. */
  refuseScheduleWrites(run: () => Promise<void>): Promise<void>;
  brokenErrorMatch?: Record<string, unknown>;
  refusedWriteErrorMatch?: Record<string, unknown>;
};

const LIST_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  address: 1,
  market: 1,
} as const;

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

    describe('Part 7b-2 account erasure', () => {
      const at = new Date('2099-01-15T17:30:00.000Z');
      const before = new Date(at.getTime() - 1);
      const after = new Date(at.getTime() + 1);
      const ids = [THIRD, MEMBER, OTHER];
      const due = {
        deletion_scheduled_for: { $lte: at, $ne: null },
        anonymized_at: null,
      };
      const retry = {
        $or: [
          { 'firebase_uids_pending_delete.0': { $exists: true } },
          { firebase_uid_pending_delete: { $type: 'string' } },
          { 'firebase_phones_pending_lookup.0': { $exists: true } },
        ],
      };
      const retryProjection = {
        firebase_uids_pending_delete: 1,
        firebase_uid_pending_delete: 1,
        firebase_phones_pending_lookup: 1,
        id_firebase: 1,
        id_google: 1,
        id_facebook: 1,
        id_password: 1,
      } as const;
      const links = {
        _id: 1,
        merged_into_user_id: 1,
        merged_account_ids: 1,
        deletion_follows_user_id: 1,
      } as const;
      const deletionState = {
        deletion_scheduled_for: 1,
        anonymized_at: 1,
      } as const;
      const row = (_id: Types.ObjectId, fields: Row = {}): Row => ({
        _id,
        id_firebase: `fixture-${String(_id)}`,
        ...fields,
      });

      it('reads due accounts through the inclusive cut-off in stored order, with legacy fields', async () => {
        const atCutoff = row(OTHER, {
          deletion_scheduled_for: at,
          id_card: 'legacy-id',
          firebase_uids_pending_delete: 'fixture-legacy-queued-login',
          verified_phone_e164: 66000000011,
        });
        const beforeCutoff = row(THIRD, {
          deletion_scheduled_for: before,
          anonymized_at: null,
        });
        await seedAll(
          atCutoff,
          beforeCutoff,
          row(MEMBER, { deletion_scheduled_for: after }),
          row(NOBODY, { deletion_scheduled_for: null }),
          row(new Types.ObjectId(), {
            deletion_scheduled_for: before,
            anonymized_at: before,
          }),
          row(new Types.ObjectId()),
        );
        const found = await harness.port().findMany(due);
        expectPlainRow(found);
        expect(found).toStrictEqual([
          hydratedRow(atCutoff),
          hydratedRow(beforeCutoff),
        ]);
      });

      it('reads only listed, non-anonymized closed accounts', async () => {
        const member = row(MEMBER);
        await seedAll(
          row(THIRD),
          member,
          row(OTHER, { anonymized_at: before }),
        );
        const found = await harness.port().findMany({
          _id: { $in: [MEMBER, OTHER] },
          anonymized_at: null,
        });
        expectPlainRow(found);
        expect(found).toStrictEqual([hydratedRow(member)]);
      });

      it.each([
        { firebase_uids_pending_delete: ['queued-login'] },
        { firebase_uid_pending_delete: 'legacy-login' },
        { firebase_phones_pending_lookup: ['queued-phone'] },
      ])(
        'retries a row matching only %j and keeps the seven-field projection',
        async (pending) => {
          const projected = {
            _id: MEMBER,
            id_firebase: 'primary-login',
            id_google: 'google-login',
            id_facebook: 'facebook-login',
            id_password: 'password-login',
            firebase_uids_pending_delete: [],
            firebase_uid_pending_delete: null,
            firebase_phones_pending_lookup: [],
            ...pending,
          };
          await seedAll(
            row(THIRD, {
              firebase_uids_pending_delete: [],
              firebase_uid_pending_delete: 4,
            }),
            { ...projected, id_card: 'outside-projection' },
            row(OTHER, { firebase_phones_pending_lookup: [] }),
          );
          const found = await harness.port().findMany(retry, retryProjection);
          expectPlainRow(found);
          expect(found).toStrictEqual([projected]);
        },
      );

      it('hydrates the retry projection for a row matched by its legacy login marker', async () => {
        const projected = row(MEMBER, {
          firebase_uid_pending_delete: 'fixture-legacy-login',
          firebase_phones_pending_lookup: 'fixture-queued-phone',
        });
        await harness.seed({ ...projected, id_card: 'outside-projection' });

        const found = await harness.port().findMany(retry, retryProjection);
        const expected = OfflineUser.hydrate(structuredCopy(projected), {
          _id: 1,
          ...retryProjection,
        }).toObject();

        expectPlainRow(found);
        expect(found).toStrictEqual([expected]);
      });

      it('reads every due merge link as stored, including the last malformed pointer', async () => {
        await seedAll(
          row(THIRD),
          row(MEMBER, { merged_account_ids: [THIRD] }),
          row(OTHER, {
            merged_into_user_id: 'fixture-invalid-link',
            deletion_follows_user_id: String(MEMBER),
          }),
        );
        const found = await harness
          .port()
          .findManyLean({ _id: { $in: [MEMBER, OTHER] } }, links);
        expectPlainRow(found);
        expect(found).toStrictEqual([
          { _id: MEMBER, merged_account_ids: [THIRD] },
          {
            _id: OTHER,
            merged_into_user_id: 'fixture-invalid-link',
            deletion_follows_user_id: String(MEMBER),
          },
        ]);
      });

      /*
       * Fix round 2 (M2): two listed rows, and an unlisted row on each side of
       * them whose pointer and deletion state the listed rows do not have. A
       * read that drops the id list answers the unlisted rows, here and in
       * the miss.
       */
      it('reads closed-account list projections of the listed ids only, without hydrating stored dates or pointers', async () => {
        const later = new Types.ObjectId();
        await seedAll(
          row(THIRD, {
            merged_into_user_id: MEMBER,
            deletion_requested_at: before,
            merged_account_ids: [OTHER],
          }),
          row(MEMBER, {
            merged_into_user_id: 'fixture-invalid-link',
            anonymized_at: at.toISOString(),
            deletion_requested_at: before.toISOString(),
            merged_account_ids: [OTHER],
          }),
          row(OTHER, {
            merged_into_user_id: MEMBER,
            deletion_requested_at: null,
          }),
          row(later, {
            merged_into_user_id: OTHER,
            anonymized_at: before,
            merged_account_ids: [MEMBER],
          }),
        );
        const port = harness.port();
        const found = await port.findManyLean(
          { _id: { $in: [MEMBER, OTHER] } },
          MERGED_LIST_PROJECTION,
        );
        expectPlainRow(found);
        expect(found).toStrictEqual([
          {
            _id: MEMBER,
            merged_into_user_id: 'fixture-invalid-link',
            anonymized_at: at.toISOString(),
            deletion_requested_at: before.toISOString(),
            merged_account_ids: [OTHER],
          },
          {
            _id: OTHER,
            merged_into_user_id: MEMBER,
            deletion_requested_at: null,
          },
        ]);
        expect(
          await port.findManyLean(
            { _id: { $in: [NOBODY] } },
            MERGED_LIST_PROJECTION,
          ),
        ).toStrictEqual([]);
      });

      it('reads the kept account state by id without hydrating stored dates', async () => {
        await seedAll(
          row(THIRD),
          row(OTHER),
          row(MEMBER, {
            deletion_scheduled_for: at.toISOString(),
            anonymized_at: before.toISOString(),
          }),
        );
        const found = await harness.port().findByIdLean(MEMBER, deletionState);
        expectPlainRow(found);
        expect(found).toStrictEqual({
          _id: MEMBER,
          deletion_scheduled_for: at.toISOString(),
          anonymized_at: before.toISOString(),
        });
      });

      it.each([true, false])(
        'replaces or clears the pending login list (remaining=%s)',
        async (remaining) => {
          const fields = {
            firebase_uids_pending_delete: ['old'],
            firebase_uid_pending_delete: 'legacy',
          };
          await seedAll(...ids.map((id) => row(id, fields)));
          const update = remaining
            ? {
                $set: { firebase_uids_pending_delete: ['still-waiting'] },
                $unset: { firebase_uid_pending_delete: '' },
              }
            : {
                $unset: {
                  firebase_uids_pending_delete: '',
                  firebase_uid_pending_delete: '',
                },
              };
          const result = await write(async (port) => {
            expect(
              await port.updateOne({ _id: MEMBER }, update),
            ).toBeUndefined();
            return null;
          });
          expectCommitted(
            rowOf(result.rows, MEMBER),
            row(
              MEMBER,
              remaining
                ? { firebase_uids_pending_delete: ['still-waiting'] }
                : {},
            ),
            result,
          );
          expect(rowOf(result.rows, THIRD)).toStrictEqual(row(THIRD, fields));
          expect(rowOf(result.rows, OTHER)).toStrictEqual(row(OTHER, fields));
        },
      );

      it.each(['anonymized_at', 'deletion_requested_at'])(
        'does not stamp a member already marked by %s',
        async (field) => {
          const filter = {
            _id: MEMBER,
            anonymized_at: null,
            deletion_requested_at: null,
          };
          const update = {
            $set: {
              deletion_requested_at: at,
              deletion_scheduled_for: at,
              deletion_follows_user_id: OTHER,
            },
          };
          const blocked = [
            row(THIRD),
            row(MEMBER, { [field]: before }),
            row(OTHER),
          ];
          await seedAll(...blocked);
          await harness.port().updateOne(filter, update);
          expect(await harness.stored()).toStrictEqual(blocked);
          await harness.reset();
          await seedAll(...ids.map((id) => row(id)));
          const result = await write(async (port) => {
            await port.updateOne(filter, update);
            return null;
          });
          expectCommitted(
            rowOf(result.rows, MEMBER),
            row(MEMBER, update.$set),
            result,
          );
          expect(rowOf(result.rows, THIRD)).toStrictEqual(row(THIRD));
          expect(rowOf(result.rows, OTHER)).toStrictEqual(row(OTHER));
        },
      );

      it.each([true, false])(
        'anonymizes and releases the grant with legacy removal controlled by strict=false (%s)',
        async (strictFalse) => {
          const provenance = {
            mycashback_linked_at: before,
            mycashback_linked_by: 'synthetic-operation',
          };
          const legacy = { id_card: 'legacy-id', passport: 'legacy-passport' };
          await seedAll(
            row(THIRD, legacy),
            row(MEMBER, {
              ...provenance,
              ...legacy,
              mycashback_linked_ids: [NOBODY],
              id_password: 'login',
            }),
            row(OTHER, legacy),
          );
          const update = {
            $set: {
              anonymized_at: at,
              mycashback_linked_ids: [],
              mycashback_link_released_at: at,
            },
            $unset: { id_card: '', passport: '', id_password: '' },
          };
          const result = await write(async (port) => {
            if (strictFalse)
              await port.updateOne({ _id: MEMBER }, update, { strict: false });
            else await port.updateOne({ _id: MEMBER }, update);
            return null;
          });
          expectCommitted(
            rowOf(result.rows, MEMBER),
            row(MEMBER, {
              ...provenance,
              ...update.$set,
              ...(strictFalse ? {} : legacy),
            }),
            result,
          );
          expect(rowOf(result.rows, THIRD)).toStrictEqual(row(THIRD, legacy));
          expect(rowOf(result.rows, OTHER)).toStrictEqual(row(OTHER, legacy));
        },
      );

      const takeBack = {
        $set: { deletion_requested_at: null, deletion_scheduled_for: null },
        $unset: { deletion_follows_user_id: '' },
      };

      it('takes back every listed live follower of this kept account only', async () => {
        const stamped = {
          deletion_requested_at: at,
          deletion_scheduled_for: at,
          deletion_follows_user_id: OTHER,
        };
        const untouched = [
          row(THIRD, stamped),
          row(NOBODY, { ...stamped, anonymized_at: before }),
          row(OTHER, { ...stamped, deletion_follows_user_id: THIRD }),
        ];
        const later = new Types.ObjectId();
        await seedAll(...untouched, row(MEMBER, stamped), row(later, stamped));
        const result = await write(async (port) => {
          expect(
            await port.updateMany(
              {
                _id: { $in: [MEMBER, NOBODY, OTHER, later] },
                anonymized_at: null,
                deletion_follows_user_id: OTHER,
              },
              takeBack,
            ),
          ).toBeUndefined();
          return null;
        });
        for (const id of [MEMBER, later])
          expectCommitted(
            rowOf(result.rows, id),
            row(id, takeBack.$set),
            result,
          );
        for (const decoy of untouched)
          expect(rowOf(result.rows, decoy._id as Types.ObjectId)).toStrictEqual(
            decoy,
          );
      });

      /*
       * Fix round 2 (M3): every phase also stores a live member whose
       * verified and mobile values hold another number. A read that loses the
       * number's `$or` finds that member and answers true in the erased and
       * self phases.
       */
      it.each([
        { verified_phone_e164: '+66000000011' },
        { mobile: '+66000000011' },
        { mobile: '0000000011' },
      ])(
        'recognizes a live holder through %j, excluding self, erased accounts and other numbers',
        async (claim) => {
          const filter = {
            _id: { $ne: MEMBER },
            anonymized_at: null,
            $or: [
              { verified_phone_e164: '+66000000011' },
              { mobile: { $in: ['+66000000011', '0000000011'] } },
            ],
          };
          const otherNumber = row(new Types.ObjectId(), {
            verified_phone_e164: '+66000000022',
            mobile: '0000000022',
          });
          const heldWith = async (holder: Row) => {
            await harness.reset();
            await seedAll(otherNumber, holder);
            return harness.port().exists(filter);
          };
          expect(
            await heldWith(row(THIRD, { ...claim, anonymized_at: at })),
          ).toBe(false);
          expect(await heldWith(row(OTHER, claim))).toBe(true);
          expect(await heldWith(row(MEMBER, claim))).toBe(false);
          expect(await heldWith(row(THIRD, claim))).toBe(true);
        },
      );

      it.each(LOGIN_FIELDS)(
        'does not count self or an erased holder for %s',
        async (field) => {
          const filter = {
            _id: { $ne: MEMBER },
            anonymized_at: null,
            $or: LOGIN_FIELDS.map((key) => ({ [key]: 'fixture-shared-login' })),
          };
          await seedAll(row(MEMBER, { [field]: 'fixture-shared-login' }));
          expect(await harness.port().exists(filter)).toBe(false);
          await harness.reset();
          await harness.seed(
            row(THIRD, { [field]: 'fixture-shared-login', anonymized_at: at }),
          );
          expect(await harness.port().exists(filter)).toBe(false);
          await harness.reset();
          await harness.seed(row(OTHER, { [field]: 'fixture-shared-login' }));
          expect(await harness.port().exists(filter)).toBe(true);
        },
      );

      it('excludes self and recognizes the same avatar on a legacy erased holder', async () => {
        const filter = { _id: { $ne: MEMBER }, avatar_url: 'fixture-avatar' };
        await seedAll(
          row(MEMBER, { avatar_url: 'fixture-avatar' }),
          row(OTHER, { avatar_url: 'different-avatar' }),
        );
        expect(await harness.port().exists(filter)).toBe(false);
        await harness.seed(
          row(THIRD, { avatar_url: 'fixture-avatar', anonymized_at: at }),
        );
        expect(await harness.port().exists(filter)).toBe(true);
      });

      const missing = { _id: NOBODY };
      const schedule = { $set: { deletion_scheduled_for: at } };

      it('answers empty reads and leaves rows untouched when there is no match', async () => {
        const original = ids.map((id) => row(id));
        await seedAll(...original);
        const port = harness.port();
        expect(await port.findMany(missing)).toStrictEqual([]);
        expect(await port.findManyLean(missing, links)).toStrictEqual([]);
        expect(await port.findByIdLean(NOBODY, deletionState)).toBeNull();
        expect(await port.exists(missing)).toBe(false);
        expect(await port.updateOne(missing, schedule)).toBeUndefined();
        expect(await port.updateMany(missing, schedule)).toBeUndefined();
        expect(await harness.stored()).toStrictEqual(original);
      });

      const failures: Array<
        [string, (port: UserAccountPort) => Promise<unknown>]
      > = [
        ['findMany', (port) => port.findMany(due, retryProjection)],
        ['findManyLean', (port) => port.findManyLean(missing, links)],
        ['findByIdLean', (port) => port.findByIdLean(NOBODY, deletionState)],
        ['exists', (port) => port.exists(missing)],
        [
          'updateOne',
          (port) => port.updateOne(missing, schedule, { strict: false }),
        ],
        ['updateMany', (port) => port.updateMany(missing, schedule)],
      ];
      it.each(failures)('%s propagates the store error', async (_, run) => {
        await expect(run(harness.brokenPort())).rejects.toMatchObject(
          harness.brokenErrorMatch ?? {
            name: 'MongoServerError',
            message: 'users store is down',
          },
        );
      });

      it.each(['updateOne', 'updateMany'] as const)(
        '%s propagates a refused write and leaves the row intact',
        async (method) => {
          const original = row(MEMBER);
          await harness.seed(original);
          await harness.refuseScheduleWrites(async () => {
            await expect(
              harness.port()[method]({ _id: MEMBER }, schedule),
            ).rejects.toMatchObject(
              harness.refusedWriteErrorMatch ?? {
                name: 'MongoServerError',
                code: 121,
              },
            );
          });
          expect(await harness.stored()).toStrictEqual([original]);
        },
      );
    });

    describe('Part 7b-1 account routes', () => {
      const member = {
        _id: MEMBER,
        id_firebase: 'route-member',
        referral_code: 'REFMEMBER',
        referred_by: 'inviter-fixture',
        referral_bonus_eligible: true,
        createdAt: PROVEN_AT,
      };
      const lower = {
        _id: THIRD,
        id_firebase: 'route-lower',
        referral_code: 'REFLOWER',
        referred_by: 'lower-fixture',
        referral_bonus_eligible: false,
        createdAt: new Date(0),
      };
      const upper = {
        _id: OTHER,
        id_firebase: 'route-upper',
        referral_code: 'REFUPPER',
        referred_by: 'upper-fixture',
        referral_bonus_eligible: 'true',
        createdAt: new Date(1),
      };
      const bare = { _id: MEMBER, id_firebase: 'route-bare' };

      it.each([
        [
          'referred_by createdAt',
          { referred_by: member.referred_by, createdAt: PROVEN_AT },
        ],
        ['referral_bonus_eligible', { referral_bonus_eligible: true }],
        ['referral_code', { referral_code: member.referral_code }],
        ['createdAt', { createdAt: PROVEN_AT }],
        ['_id', {}],
      ])(
        'findByIdSelect reads exactly %s from the requested row',
        async (fields, selected) => {
          await seedAll(lower, upper, member);
          const port = harness.port();
          const row = await port.findByIdSelect(MEMBER.toHexString(), fields);
          expectPlainRow(row);
          expect(row).toStrictEqual({ _id: MEMBER, ...selected });
          expect(await port.findByIdSelect(NOBODY, fields)).toBeNull();
          await expect(
            port.findByIdSelect('bad-id', fields),
          ).rejects.toMatchObject({
            name: 'CastError',
            path: '_id',
          });
        },
      );

      it('findByIdSelect preserves a raw flag and leaves absent selected fields absent', async () => {
        await seedAll(lower, upper, bare);
        const port = harness.port();
        expect(
          await port.findByIdSelect(OTHER, 'referral_bonus_eligible'),
        ).toStrictEqual({ _id: OTHER, referral_bonus_eligible: 'true' });
        expect(
          await port.findByIdSelect(MEMBER, 'referred_by createdAt'),
        ).toStrictEqual({ _id: MEMBER });
        expect(
          await port.findByIdSelect(MEMBER, 'referral_bonus_eligible'),
        ).toStrictEqual({ _id: MEMBER });
        expect(
          await port.findByIdSelect(MEMBER, 'referral_code'),
        ).toStrictEqual({ _id: MEMBER });
      });

      it('findByIdProject returns exactly the referral code and id, or just the id when the code is absent', async () => {
        await seedAll(lower, upper, member);
        const port = harness.port();
        const projection = { referral_code: 1 } as const;
        const row = await port.findByIdProject(
          MEMBER.toHexString(),
          projection,
        );
        expectPlainRow(row);
        expect(row).toStrictEqual({
          _id: MEMBER,
          referral_code: member.referral_code,
        });
        expect(await port.findByIdProject(NOBODY, projection)).toBeNull();
        await expect(
          port.findByIdProject('bad-id', projection),
        ).rejects.toMatchObject({
          name: 'CastError',
          path: '_id',
        });
        await harness.reset();
        await seedAll(lower, upper, bare);
        expect(await port.findByIdProject(MEMBER, projection)).toStrictEqual({
          _id: MEMBER,
        });
      });

      it('findByIdProject preserves a raw numeric referral code', async () => {
        const referral_code = 123;
        await seedAll(lower, upper, { ...member, referral_code });
        const row = await harness.port().findByIdProject(MEMBER, {
          referral_code: 1,
        });
        expectPlainRow(row);
        expect(row).toStrictEqual({ _id: MEMBER, referral_code });
      });

      it.each([
        [
          'first email form',
          { email: { $in: ['Member@example.test', 'member@example.test'] } },
          { email: 'Member@example.test' },
        ],
        [
          'second email form',
          { email: { $in: ['Member@example.test', 'member@example.test'] } },
          { email: 'member@example.test' },
        ],
        [
          'verified phone',
          { verified_phone_e164: '+66810000001' },
          { verified_phone_e164: '+66810000001' },
        ],
        ['id', { _id: MEMBER }, {}],
      ])(
        'findOneSelect reads claim details by %s',
        async (_name, filter, fields) => {
          const port = harness.port();
          const decoy =
            'email' in fields
              ? { ...lower, email: fields.email.toUpperCase() }
              : lower;
          await seedAll(decoy, upper);
          expect(
            await port.findOneSelect(filter, '_id referred_by'),
          ).toBeNull();
          await harness.seed({ ...member, ...fields });
          const row = await port.findOneSelect(filter, '_id referred_by');
          expectPlainRow(row);
          expect(row).toStrictEqual({
            _id: MEMBER,
            referred_by: member.referred_by,
          });
        },
      );

      it('findOneSelect preserves a raw numeric inviter', async () => {
        const referred_by = 456;
        await seedAll(lower, upper, { ...member, referred_by });
        const row = await harness
          .port()
          .findOneSelect({ _id: MEMBER }, '_id referred_by');
        expectPlainRow(row);
        expect(row).toStrictEqual({ _id: MEMBER, referred_by });
      });

      it('findOneSelect reads only the id by referral code and leaves an absent inviter absent', async () => {
        const referral_code = member.referral_code;
        const filter = { referral_code };
        await seedAll(
          { ...lower, referral_code: referral_code.toLowerCase() },
          upper,
        );
        const port = harness.port();
        expect(await port.findOneSelect(filter, '_id')).toBeNull();
        await harness.seed({ ...bare, referral_code });
        expect(await port.findOneSelect(filter, '_id')).toStrictEqual({
          _id: MEMBER,
        });
        expect(
          await port.findOneSelect({ referral_code: 'REFMISSING' }, '_id'),
        ).toBeNull();
        expect(
          await port.findOneSelect({ _id: MEMBER }, '_id referred_by'),
        ).toStrictEqual({ _id: MEMBER });
        await expect(
          port.findOneSelect({ _id: 'bad-id' }, '_id'),
        ).rejects.toMatchObject({
          name: 'CastError',
          path: '_id',
        });
      });

      const search = MEMBER.toHexString();
      const sourceFields = ['username', 'email', 'address', 'mobile'] as const;
      const uppercaseSearch = search.toUpperCase();
      const escapedNeedles = ['a\\.b\\+c', 'A\\.B\\+C'];
      const searchArms = Object.fromEntries(
        [search, uppercaseSearch, ...escapedNeedles].map((needle) => [
          needle,
          sourceFields.map((field) => ({
            [field]: { $regex: needle, $options: 'i' },
          })),
        ]),
      );

      it.each([
        ...sourceFields.flatMap((field) => {
          const prefix =
            field === 'email' || field === 'mobile' ? 'prefix-' : '';
          return [
            [field, search, `${prefix}${uppercaseSearch}-suffix`],
            [field, uppercaseSearch, `${prefix}${search}-suffix`],
          ] as const;
        }),
        ['_id', search, ''],
      ] as const)(
        'findPage and countAll match the %s search arm on its own with needle %s',
        async (field, needle, value) => {
          const target = field === '_id' ? bare : { ...upper, [field]: value };
          await seedAll(
            {
              ...lower,
              [field === '_id' ? 'username' : field]: needle.slice(1),
            },
            target,
          );
          const filter = { $or: [...searchArms[needle], { _id: MEMBER }] };
          const port = harness.port();
          const rows = await port.findPage(filter, LIST_PROJECTION, 0, 10);
          const count = await port.countAll(filter);
          expectPlainRow(rows);
          expect({ rows, count }).toStrictEqual({
            rows: [
              {
                _id: target._id,
                market: 'TH',
                address: '',
                ...(['username', 'email', 'address'].includes(field)
                  ? { [field]: value }
                  : {}),
              },
            ],
            count: 1,
          });
        },
      );

      it.each(escapedNeedles)(
        'findPage and countAll match escaped regex metacharacters literally within a value with needle %s',
        async (needle) => {
          const username = 'a.b+c_exact';
          await seedAll(
            { ...lower, username: 'axbc_exact' },
            { ...upper, username },
          );
          const filter = { $or: searchArms[needle] };
          const port = harness.port();
          const rows = await port.findPage(filter, LIST_PROJECTION, 0, 10);
          const count = await port.countAll(filter);
          expectPlainRow(rows);
          expect({ rows, count }).toStrictEqual({
            rows: [{ _id: OTHER, username, address: '', market: 'TH' }],
            count: 1,
          });
        },
      );

      it('findPage projects hydrated defaults, skips within the matches, and countAll still counts the whole set', async () => {
        const first = { ...upper, username: 'first', market: 'TH' };
        const second = {
          ...bare,
          username: 'second',
          legacy_field: 'stored-only',
        };
        const third = { ...lower, username: 'third', market: null };
        const excluded = { _id: NOBODY, id_firebase: 'route-vn', market: 'VN' };
        const caseVariant = {
          _id: new Types.ObjectId('639907a00000000000000040'),
          id_firebase: 'route-lowercase-market',
          market: 'th',
        };
        await seedAll(caseVariant, first, excluded, second, third);
        const filter = { market: { $in: ['TH', null] } };
        const port = harness.port();
        const rows = await port.findPage(filter, LIST_PROJECTION, 1, 2);
        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          { _id: MEMBER, username: 'second', address: '', market: 'TH' },
          { _id: THIRD, username: 'third', address: '', market: null },
        ]);
        expect(
          await port.findPage(filter, LIST_PROJECTION, 0, 1),
        ).toStrictEqual([
          { _id: OTHER, username: 'first', address: '', market: 'TH' },
        ]);
        expect(
          await port.findPage(filter, LIST_PROJECTION, 3, 1),
        ).toStrictEqual([]);
        expect(await port.countAll(filter)).toBe(3);
        const scoped = mergeMemberMarketScope(filter, ['TH', 'VN']);
        expect(await port.countAll(scoped)).toBe(1);
        expect(
          await port.findPage(scoped, LIST_PROJECTION, 0, 10),
        ).toStrictEqual([
          { _id: OTHER, username: 'first', address: '', market: 'TH' },
        ]);
        const miss = { market: { $in: ['SG'] } };
        expect(await port.findPage(miss, LIST_PROJECTION, 0, 2)).toStrictEqual(
          [],
        );
        expect(await port.countAll(miss)).toBe(0);
      });

      it('findFirst keeps the hydrated schedule and returns one row even when more match', async () => {
        const scheduled = { ...bare, deletion_scheduled_for: PROVEN_AT };
        await seedAll(upper, lower, scheduled);
        const port = harness.port();
        const result = await port.findFirst({ _id: MEMBER });
        expectPlainRow(result);
        expect(result).toStrictEqual([hydratedRow(scheduled)]);
        expect(await port.findFirst({ _id: NOBODY })).toStrictEqual([]);
        expect(await port.findFirst({})).toStrictEqual([hydratedRow(upper)]);
      });

      it('findOne keeps the full MyCashback member row and defaults a missing market', async () => {
        const linked = {
          ...bare,
          mycashback_linked_ids: [NOBODY],
          legacy_field: 'stored-value',
        };
        await seedAll(lower, upper, linked);
        const row = await harness.port().findOne({ _id: MEMBER });
        expectPlainRow(row);
        expect(row).toStrictEqual(hydratedRow(linked));
        expect(row).toMatchObject({
          market: 'TH',
          mycashback_linked_ids: [NOBODY],
          legacy_field: 'stored-value',
        });
        expect(await harness.port().findOne({ _id: NOBODY })).toBeNull();
      });

      const schedule = accountDeletionRequestUpdate(PROVEN_AT);
      const cancel = {
        deletion_requested_at: null,
        deletion_scheduled_for: null,
      };

      const transitions = [
        {
          label: 'request',
          predicate: 'deletion_requested_at',
          filter: accountDeletionRequestFilter,
          update: schedule,
        },
        {
          label: 'cancel',
          predicate: 'anonymized_at',
          filter: (_id: Types.ObjectId) => ({ _id, anonymized_at: null }),
          update: cancel,
        },
      ] as const;

      describe.each(transitions)(
        '$label schedule with modifyOne',
        ({ label, predicate, filter, update }) => {
          const initial = label === 'cancel' ? { ...bare, ...schedule } : bare;

          it.each([
            ['null', { [predicate]: null }],
            ['missing', {}],
          ])(
            'matches a %s predicate field and returns the post-image',
            async (_case, value) => {
              const target = { ...initial, ...value };
              await seedAll(lower, upper, target);
              const result = await write((port) =>
                port.modifyOne(filter(MEMBER), update, AFTER),
              );
              expectPlainRow(result.answer);
              expectCommitted(
                rowOf(result.rows, MEMBER),
                { ...target, ...update },
                result,
              );
              expect(result.answer).toStrictEqual(
                hydratedRow(rowOf(result.rows, MEMBER)!),
              );
              expect(rowOf(result.rows, THIRD)).toStrictEqual(lower);
              expect(rowOf(result.rows, OTHER)).toStrictEqual(upper);
            },
          );

          it('preserves every row when the member has a date or the id is missing', async () => {
            const target = { ...initial, [predicate]: PROVEN_AT };
            await seedAll(lower, upper, target);
            const port = harness.port();
            expect(
              await port.modifyOne(filter(MEMBER), update, AFTER),
            ).toBeNull();
            expect(
              await port.modifyOne(filter(NOBODY), update, AFTER),
            ).toBeNull();
            expect(await harness.stored()).toStrictEqual([
              lower,
              upper,
              target,
            ]);
          });

          it('surfaces a refused write and leaves every row intact', async () => {
            await seedAll(lower, upper, initial);
            await harness.refuseScheduleWrites(async () => {
              await expect(
                harness.port().modifyOne(filter(MEMBER), update, AFTER),
              ).rejects.toMatchObject(
                harness.refusedWriteErrorMatch ?? {
                  name: 'MongoServerError',
                  code: 121,
                },
              );
            });
            expect(await harness.stored()).toStrictEqual([
              lower,
              upper,
              initial,
            ]);
          });
        },
      );

      it('concurrent requests pick one schedule and a repeat keeps that schedule', async () => {
        await seedAll(lower, upper, bare);
        const port = harness.port();
        const later = accountDeletionRequestUpdate(
          new Date(PROVEN_AT.getTime() + 60_000),
        );
        const filter = accountDeletionRequestFilter(MEMBER);
        const results = await Promise.all([
          port.modifyOne(filter, schedule, AFTER),
          port.modifyOne(filter, later, AFTER),
        ]);
        expect(results.filter((row) => row === null)).toHaveLength(1);
        const winner = results[0] ? schedule : later;
        const stored = await harness.stored();
        expect(rowOf(stored, MEMBER)).toStrictEqual({
          ...bare,
          ...winner,
          updatedAt: expect.any(Date),
        });
        expect(rowOf(stored, THIRD)).toStrictEqual(lower);
        expect(rowOf(stored, OTHER)).toStrictEqual(upper);
        expect(await port.modifyOne(filter, later, AFTER)).toBeNull();
        expect(await port.findFirst({ _id: MEMBER })).toStrictEqual([
          hydratedRow(rowOf(stored, MEMBER)!),
        ]);
        expect(await harness.stored()).toStrictEqual(stored);
      });

      const reads: [
        string,
        (port: UserAccountPort) => Promise<unknown>,
        unknown,
      ][] = [
        ['findByIdSelect', (port) => port.findByIdSelect(MEMBER, '_id'), null],
        [
          'findByIdProject',
          (port) => port.findByIdProject(MEMBER, { referral_code: 1 }),
          null,
        ],
        [
          'findOneSelect',
          (port) => port.findOneSelect({ _id: MEMBER }, '_id'),
          null,
        ],
        [
          'findPage',
          (port) => port.findPage({ _id: MEMBER }, LIST_PROJECTION, 0, 1),
          [],
        ],
        ['countAll', (port) => port.countAll({ _id: MEMBER }), 0],
        ['findFirst', (port) => port.findFirst({ _id: MEMBER }), []],
        ['findOne', (port) => port.findOne({ _id: MEMBER }), null],
      ];
      it.each(reads)(
        '%s surfaces the store error separately from a miss',
        async (_method, read, empty) => {
          expect(await read(harness.port())).toStrictEqual(empty);
          await expect(read(harness.brokenPort())).rejects.toMatchObject(
            harness.brokenErrorMatch ?? {
              name: 'MongoServerError',
              message: 'users store is down',
            },
          );
        },
      );
    });

    it('keeps THIRD below MEMBER, NOBODY between MEMBER and OTHER, and OTHER above them (the premise of every id-keyed case)', () => {
      const hex = ID_ORDER.map((id) => id.toHexString());
      expect([...hex].sort()).toStrictEqual(hex);
    });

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

      it('matches an _id given as an ObjectId or as its hex text, with a decoy on each side stored first', async () => {
        const member = { _id: MEMBER, id_firebase: 'fb-member' };
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-other' },
          { _id: THIRD, id_firebase: 'fb-third' },
          member,
        );
        expect(await harness.port().findOne({ _id: MEMBER })).toStrictEqual(
          hydratedRow(member),
        );
        expect(
          await harness.port().findOne({ _id: MEMBER.toHexString() }),
        ).toStrictEqual(hydratedRow(member));
      });

      it('an _id no row holds is null, as an ObjectId or as hex text, though stored ids sort on each side of it', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-other' },
          { _id: THIRD, id_firebase: 'fb-third' },
          { _id: MEMBER, id_firebase: 'fb-member' },
        );
        expect(await harness.port().findOne({ _id: NOBODY })).toBeNull();
        expect(
          await harness.port().findOne({ _id: NOBODY.toHexString() }),
        ).toBeNull();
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
      it('answers the member in full, by ObjectId or hex text, with a decoy on each side stored first, and null for an id between stored ids', async () => {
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
          {
            _id: THIRD,
            id_firebase: 'fb-avatar-third',
            avatar_url: 'local-media:third.jpg',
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
        expect(await harness.port().findById(NOBODY.toHexString())).toBeNull();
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

      // Fix round 2 (NH1): the holder sits below the asking member in one
      // case and above it in the other, with the decoy on the other side, so
      // `$ne` read as `$gt` or as `$lt` misses the holder in one of them.
      const sides = [
        { side: 'a higher', holderId: OTHER, decoyId: THIRD },
        { side: 'a lower', holderId: THIRD, decoyId: OTHER },
      ] as const;

      it.each(
        LOGIN_FIELDS.flatMap((field) =>
          sides.map(
            ({ side, holderId, decoyId }) =>
              [field, side, holderId, decoyId] as const,
          ),
        ),
      )(
        'finds another account through %s alone, at %s id than the asking member, and never the asking member',
        async (field, _side, holderId, decoyId) => {
          const holder: Row = { _id: holderId, id_firebase: 'fb-holder' };
          if (field === 'id_firebase') holder.id_firebase = 'uid-1';
          else holder[field] = 'uid-1';
          await seedAll(
            {
              _id: decoyId,
              id_firebase: 'fb-decoy',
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
              .exists({ _id: { $ne: holderId }, $or: clauses('uid-1') }),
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

      // Fix round 2 (NH1): the holder sits above the asking member in one
      // case and below it in the other.
      it.each([
        ['a higher', OTHER],
        ['a lower', THIRD],
      ] as const)(
        'finds a uid held second in the list of an account at %s id than the asking member, and not the asking member’s',
        async (_side, holderId) => {
          await seedAll(
            {
              _id: holderId,
              id_firebase: 'fb-holder',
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
        },
      );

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
      /** The decoy below MEMBER's id (fix round 2, NH1); OTHER is above it. */
      const third = (): Row => ({
        _id: THIRD,
        id_firebase: 'fb-third',
        email: 'third@example.test',
        country: 'TH',
        session_version: 3,
        id_facebook: 'fb-login-third',
        ...MARKS,
      });
      /** Both decoys, one on each side of MEMBER's id, read back unchanged. */
      const expectDecoysKept = (rows: Row[], otherRow: Row = other()) => {
        expect(rowOf(rows, OTHER)).toStrictEqual(otherRow);
        expect(rowOf(rows, THIRD)).toStrictEqual(third());
      };

      it('claims a verified email: $set, and $unset of the marks it holds; the decoys stored first keep their own', async () => {
        const seeded = member(MARKS);
        await seedAll(other(), third(), seeded);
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
        expectDecoysKept(done.rows);
      });

      it('an $unset of marks the member lacks changes nothing else', async () => {
        await seedAll(other(), third(), member());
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
        expectDecoysKept(done.rows);
      });

      it('claims a verified phone: $set and $addToSet on a phone list the member lacks, then on one it holds', async () => {
        await seedAll(
          other({ firebase_phone_uids: ['phone-other'] }),
          third(),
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
        expectDecoysKept(
          again.rows,
          other({ firebase_phone_uids: ['phone-other'] }),
        );
      });

      it('claims a social login with $set', async () => {
        await seedAll(other(), third(), member());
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
        expectDecoysKept(done.rows);
      });

      it('releases a social login with $unset, leaving no empty value, and a missing one changes nothing else', async () => {
        await seedAll(
          other(),
          third(),
          member({ id_facebook: 'fb-login-member' }),
        );
        const done = await write((port) =>
          port.modifyById(MEMBER, { $unset: { id_facebook: '' } }, AFTER),
        );
        expectCommitted(rowOf(done.rows, MEMBER), member(), done);
        expect(rowOf(done.rows, MEMBER)).not.toHaveProperty('id_facebook');
        expect(done.answer).toStrictEqual(
          hydratedRow(rowOf(done.rows, MEMBER)!),
        );
        expectDecoysKept(done.rows);
        const again = await write((port) =>
          port.modifyById(MEMBER, { $unset: { id_facebook: '' } }, AFTER),
        );
        expectCommitted(rowOf(again.rows, MEMBER), member(), again);
      });

      it('ends sessions on a lean write: $inc from the stored version, and from zero when it is missing', async () => {
        await seedAll(other(), third(), member());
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
        expectDecoysKept(bump.rows);

        await harness.reset();
        const missing = member();
        delete missing.session_version;
        await seedAll(other(), third(), missing);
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
        expectDecoysKept(first.rows);
      });

      it('writes plain fields beside $unset (update with a blank contact) and a plain update alone', async () => {
        await seedAll(other(), third(), member({ username: 'Old Name' }));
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
        expectDecoysKept(plain.rows);
      });

      it('answers the row from before the write when not asked for the one after', async () => {
        const seeded = member();
        await seedAll(other(), third(), seeded);
        const done = await write((port) =>
          port.modifyById(MEMBER, { $set: { country: 'VN' } }, {}),
        );
        expect(done.answer).toStrictEqual(hydratedRow(seeded));
        expectCommitted(
          rowOf(done.rows, MEMBER),
          member({ country: 'VN' }),
          done,
        );
        expectDecoysKept(done.rows);
      });

      it('an id no row holds is null and writes nothing, as an ObjectId or as hex text, though stored ids sort on each side of it', async () => {
        await seedAll(other(), third(), member());
        const before = await harness.stored();
        for (const id of [NOBODY, NOBODY.toHexString()]) {
          const missed = await harness
            .port()
            .modifyById(id, { $set: { country: 'VN' } }, AFTER);
          expect(missed).toBeNull();
          expect(await harness.stored()).toStrictEqual(before);
        }
      });

      it('a bad id fails with the cast Mongoose throws and writes nothing', async () => {
        await seedAll(other(), third(), member());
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
        'refuses a second %s and leaves every row',
        async (_label, field, value) => {
          const holder = other({ [field]: value });
          await seedAll(holder, third(), member());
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
          expect(rowOf(rows, THIRD)).toStrictEqual(third());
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
      /** The decoy below MEMBER's id (fix round 2, NH1); OTHER is above it. */
      const thirdRow = {
        _id: THIRD,
        id_firebase: 'fb-third',
        email: 'third@example.test',
        email_verified: true,
      };
      /*
       * Fix round 2 (NH1): the expected address is a unique key, so one row
       * holds it: below the asked id in one case and above it in the other,
       * with a decoy holding its own verified address on the other side.
       */
      const holderSides = [
        { side: 'a lower', holderId: THIRD, decoyId: OTHER },
        { side: 'a higher', holderId: OTHER, decoyId: THIRD },
      ] as const;
      const sideRows = (holderId: Types.ObjectId, decoyId: Types.ObjectId) => [
        {
          _id: holderId,
          id_firebase: 'fb-holder',
          email: 'old@example.test',
          email_verified: true,
        },
        {
          _id: decoyId,
          id_firebase: 'fb-decoy',
          email: 'decoy@example.test',
          email_verified: true,
        },
        {
          _id: MEMBER,
          id_firebase: 'fb-member',
          email: 'mine@example.test',
          email_verified: true,
        },
      ];

      it('replaces a verified email in one compare-and-set: $set, $unset, $inc on a missing version, $addToSet with $each', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          email: 'other@example.test',
          email_verified: true,
          retired_password_uids: ['pw-other'],
          ...MARKS,
        };
        await seedAll(otherRow, thirdRow, {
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
        expect(rowOf(done.rows, THIRD)).toStrictEqual(thirdRow);
      });

      it.each(holderSides)(
        'misses when a member at $side id holds the expected verified address: the _id holds',
        async ({ holderId, decoyId }) => {
          const rows = sideRows(holderId, decoyId);
          await seedAll(...rows);
          const missed = await harness
            .port()
            .modifyOne(
              casFilter('old@example.test'),
              replaceUpdate,
              AFTER_VALIDATED,
            );
          expect(missed).toBeNull();
          expect(await harness.stored()).toStrictEqual(rows);
        },
      );

      it.each(holderSides)(
        'misses an unknown member while a member at $side id than it holds the expected verified address, and changes nothing',
        async ({ holderId, decoyId }) => {
          const rows = sideRows(holderId, decoyId);
          await seedAll(...rows);
          const missed = await harness.port().modifyOne(
            {
              _id: NOBODY,
              email: 'old@example.test',
              email_verified: true,
            },
            replaceUpdate,
            AFTER_VALIDATED,
          );
          expect(missed).toBeNull();
          expect(await harness.stored()).toStrictEqual(rows);

          const nearestLower = rows.find(({ _id }) => _id.equals(MEMBER))!;
          const nearestMiss = await harness
            .port()
            .modifyOne(
              { _id: NOBODY, email: nearestLower.email, email_verified: true },
              replaceUpdate,
              AFTER_VALIDATED,
            );
          expect(nearestMiss).toBeNull();
          expect(await harness.stored()).toStrictEqual(rows);
        },
      );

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
          await seedAll(decoy, thirdRow, memberRow);
          const missed = await harness
            .port()
            .modifyOne(
              casFilter('old@example.test'),
              replaceUpdate,
              AFTER_VALIDATED,
            );
          expect(missed).toBeNull();
          expect(await harness.stored()).toStrictEqual([
            decoy,
            thirdRow,
            memberRow,
          ]);
        },
      );

      it('refuses an address another member holds and leaves every row', async () => {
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
        await seedAll(otherRow, thirdRow, memberRow);
        await expect(
          harness
            .port()
            .modifyOne(
              casFilter('mine@example.test'),
              { $set: { email: 'taken@example.test' } },
              AFTER_VALIDATED,
            ),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(await harness.stored()).toStrictEqual([
          otherRow,
          thirdRow,
          memberRow,
        ]);
      });

      it('writes the locale (lean) and the country of the member named by _id only', async () => {
        const otherRow = {
          _id: OTHER,
          id_firebase: 'fb-other',
          country: 'TH',
          locale: 'en',
        };
        const lowerRow = {
          _id: THIRD,
          id_firebase: 'fb-third',
          country: 'TH',
          locale: 'en',
        };
        await seedAll(otherRow, lowerRow, {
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
        expect(rowOf(country.rows, THIRD)).toStrictEqual(lowerRow);
      });

      it('an _id-only write to an id no row holds is null and writes nothing, though stored ids sort on each side of it', async () => {
        await seedAll(
          { _id: OTHER, id_firebase: 'fb-other', country: 'TH', locale: 'en' },
          { _id: THIRD, id_firebase: 'fb-third', country: 'TH', locale: 'en' },
          {
            _id: MEMBER,
            id_firebase: 'fb-member',
            country: 'TH',
            locale: 'en',
          },
        );
        const before = await harness.stored();
        expect(
          await harness
            .port()
            .modifyOne(
              { _id: NOBODY },
              { $set: { locale: 'th' } },
              { returnDocument: 'after', lean: true },
            ),
        ).toBeNull();
        expect(
          await harness
            .port()
            .modifyOne({ _id: NOBODY }, { country: 'VN' }, AFTER),
        ).toBeNull();
        expect(await harness.stored()).toStrictEqual(before);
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
        const match = harness.brokenErrorMatch ?? {
          name: 'MongoServerError',
          message: 'users store is down',
        };
        await expect(
          broken.modifyById(MEMBER, { $set: { country: 'VN' } }, AFTER),
        ).rejects.toMatchObject(match);
        await expect(
          broken.modifyOne(
            { _id: MEMBER },
            { $set: { country: 'VN' } },
            AFTER as UserAccountWriteOptions,
          ),
        ).rejects.toMatchObject(match);
        expect(await harness.stored()).toStrictEqual(before);
      });

      it('a non-duplicate store error is rethrown as that error', async () => {
        const broken = harness.brokenPort();
        const match = harness.brokenErrorMatch ?? {
          name: 'MongoServerError',
          message: 'users store is down',
        };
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
          expect(error).toMatchObject(match);
          expect(error).not.toBeInstanceOf(DuplicateKeyError);
        }
      });
    });
  });
}
