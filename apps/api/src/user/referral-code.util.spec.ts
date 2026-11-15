import mongoose, { Types } from 'mongoose';
import { UserSchema } from './schemas/user.schema';
import {
  ensureUserReferralCode,
  resolveReferralCodeToUserId,
} from './referral-code.util';
import { REFERRAL_CODE_FORMAT } from 'src/common/referral-code';

describe('ensureUserReferralCode', () => {
  const userId = new Types.ObjectId();

  it('given a user without a code > then writes one in the configured format and reports it', async () => {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

    const code = await ensureUserReferralCode({ updateOne } as never, userId);

    expect(code).toHaveLength(REFERRAL_CODE_FORMAT.length);
    const [filter, update] = updateOne.mock.calls[0] as [
      Record<string, unknown>,
      { $set: { referral_code: string } },
    ];
    // The filter must only match a user who still has no code, so a
    // concurrent allocation (or an already-coded user) is never overwritten.
    expect(filter._id).toBe(userId);
    expect(JSON.stringify(filter)).toContain('referral_code');
    expect(update.$set.referral_code).toBe(code);
  });

  it('given the user already has a code > then nothing is modified and empty is returned', async () => {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 0 });

    const code = await ensureUserReferralCode({ updateOne } as never, userId);

    expect(code).toBe('');
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('given a duplicate-key collision > then it retries with a fresh candidate', async () => {
    const dup = Object.assign(new Error('E11000'), { code: 11000 });
    const updateOne = jest
      .fn()
      .mockRejectedValueOnce(dup)
      .mockResolvedValueOnce({ modifiedCount: 1 });

    const code = await ensureUserReferralCode({ updateOne } as never, userId);

    expect(code).toHaveLength(REFERRAL_CODE_FORMAT.length);
    expect(updateOne).toHaveBeenCalledTimes(2);
    const first = (
      updateOne.mock.calls[0][1] as { $set: { referral_code: string } }
    ).$set.referral_code;
    const second = (
      updateOne.mock.calls[1][1] as { $set: { referral_code: string } }
    ).$set.referral_code;
    expect(first).not.toBe(second);
  });

  it('given persistent failures > then it gives up quietly — account creation must never break', async () => {
    const updateOne = jest.fn().mockRejectedValue(new Error('mongo down'));

    await expect(
      ensureUserReferralCode({ updateOne } as never, userId),
    ).resolves.toBe('');
  });

  it('given a duplicate on every candidate > then it tries five fresh candidates and gives up quietly', async () => {
    const dup = Object.assign(new Error('E11000'), { code: 11000 });
    const updateOne = jest.fn().mockRejectedValue(dup);

    await expect(
      ensureUserReferralCode({ updateOne } as never, userId),
    ).resolves.toBe('');

    expect(updateOne).toHaveBeenCalledTimes(5);
    const candidates = updateOne.mock.calls.map(
      (call) => (call[1] as { $set: { referral_code: string } }).$set,
    );
    expect(new Set(candidates.map((set) => set.referral_code)).size).toBe(5);
  });

  /**
   * #6564: a session must never reach this function. Inside a transaction a
   * duplicate aborts it, the retry in the same session fails with
   * NoSuchTransaction, and the caller gets '' and a dead transaction with no
   * error. The only caller runs it after the registration's transaction.
   */
  describe('never takes a session (#6564)', () => {
    // Compile time: a third parameter (a session, or anything else) makes
    // this type `false` and fails typecheck.
    const takesTwoParameters: Parameters<
      typeof ensureUserReferralCode
    >['length'] extends 2
      ? true
      : false = true;

    it('given its signature > then it takes the user model and the user id only', () => {
      expect(takesTwoParameters).toBe(true);
      expect(ensureUserReferralCode).toHaveLength(2);
    });

    it('given a caller that still hands it a session > then the write never carries it', async () => {
      const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      await ensureUserReferralCode(
        { updateOne } as never,
        userId,
        // @ts-expect-error ensureUserReferralCode takes no session (#6564)
        { id: 'txn' } as never,
      );

      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne.mock.calls[0]).toHaveLength(2);
    });
  });
});

describe('resolveReferralCodeToUserId', () => {
  const owner = new Types.ObjectId();

  function findOneReturning(result: unknown) {
    return jest.fn().mockResolvedValue(result);
  }

  it('given a known code > then returns the owning user id', async () => {
    const findOne = findOneReturning({ _id: owner });

    const resolved = await resolveReferralCodeToUserId(
      { findOne } as never,
      'K7M2QX',
    );

    expect(resolved?.equals(owner)).toBe(true);
    expect(findOne.mock.calls[0][0]).toEqual({ referral_code: 'K7M2QX' });
  });

  it('given a lowercase or look-alike typed code > then looks up the canonical form', async () => {
    const findOne = findOneReturning({ _id: owner });

    await resolveReferralCodeToUserId({ findOne } as never, ' ok7m2i ');

    expect(findOne.mock.calls[0][0]).toEqual({ referral_code: '0K7M21' });
  });

  it('given an unknown code > then returns null', async () => {
    const findOne = findOneReturning(null);

    await expect(
      resolveReferralCodeToUserId({ findOne } as never, 'ZZZZZZ'),
    ).resolves.toBeNull();
  });

  it('given empty or junk input > then returns null without querying', async () => {
    const findOne = findOneReturning(null);

    await expect(
      resolveReferralCodeToUserId({ findOne } as never, ''),
    ).resolves.toBeNull();
    await expect(
      resolveReferralCodeToUserId({ findOne } as never, undefined),
    ).resolves.toBeNull();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('given a database failure > then returns null instead of breaking sign-up', async () => {
    const findOne = jest.fn().mockRejectedValue(new Error('mongo down'));

    await expect(
      resolveReferralCodeToUserId({ findOne } as never, 'K7M2QX'),
    ).resolves.toBeNull();
  });

  it('given a session > then the lookup stays inside it', async () => {
    const findOne = findOneReturning({ _id: owner });
    const session = { id: 'txn' };

    await resolveReferralCodeToUserId(
      { findOne } as never,
      'K7M2QX',
      session as never,
    );

    expect(findOne.mock.calls[0][2]).toEqual({ session, lean: true });
  });

  describe('a code still held by a closed (merged) account (#4336 slice C)', () => {
    const HydratingUserModel = mongoose.model(
      'ReferralCodeSpecUser',
      UserSchema,
    );

    /**
     * `users` by referral code (`findOne`) and by id (`findById`, the merge
     * chain), the way the two lookups read it. Review round 1 money L4: a
     * read WITHOUT `lean` returns a full Mongoose document, as production
     * does, and that document drops a pointer it cannot cast.
     */
    function usersWith(rows: Record<string, unknown>[]) {
      const answer = (row: Record<string, unknown> | null, options: unknown) =>
        row && (options as { lean?: unknown } | undefined)?.lean !== true
          ? HydratingUserModel.hydrate(row)
          : row;
      const findOne = jest.fn(
        async (
          filter: Record<string, unknown>,
          _projection?: unknown,
          options?: unknown,
        ) => {
          const [[key, wanted]] = Object.entries(filter);
          return answer(
            rows.find((row) => String(row[key]) === String(wanted)) ?? null,
            options,
          );
        },
      );
      const findById = jest.fn(
        async (id: unknown, _projection?: unknown, options?: unknown) =>
          answer(
            rows.find((row) => String(row._id) === String(id)) ?? null,
            options,
          ),
      );
      return { findOne, findById };
    }

    it('given the owner was merged into another account > then the kept account, read in the same session', async () => {
      const kept = new Types.ObjectId();
      const model = usersWith([
        { _id: owner, referral_code: 'K7M2QX', merged_into_user_id: kept },
        { _id: kept, referral_code: 'AAAAAA' },
      ]);
      const session = { id: 'txn' };

      const resolved = await resolveReferralCodeToUserId(
        model as never,
        'K7M2QX',
        session as never,
      );

      expect(resolved?.toHexString()).toBe(kept.toHexString());
      expect(model.findById.mock.calls[0][2]).toMatchObject({ session });
    });

    it('given A into B, then B into C (pointer stored as a string) > then C', async () => {
      const b = new Types.ObjectId();
      const c = new Types.ObjectId();
      const model = usersWith([
        { _id: owner, referral_code: 'K7M2QX', merged_into_user_id: b },
        { _id: b, merged_into_user_id: c.toHexString() },
        { _id: c },
      ]);

      const resolved = await resolveReferralCodeToUserId(
        model as never,
        'K7M2QX',
      );
      expect(resolved?.toHexString()).toBe(c.toHexString());
    });

    it.each([
      ['a malformed pointer', 'Somchai'],
      ['a blank pointer', ''],
      ['a pointer to no account', new Types.ObjectId()],
    ])(
      'given the owner holds %s > then null (no referral), never the closed account (review round 1 money L4)',
      async (_l, ptr) => {
        const model = usersWith([
          { _id: owner, referral_code: 'K7M2QX', merged_into_user_id: ptr },
        ]);

        await expect(
          resolveReferralCodeToUserId(model as never, 'K7M2QX'),
        ).resolves.toBeNull();
      },
    );

    it('given a merged chain step holds a malformed pointer > then null', async () => {
      const b = new Types.ObjectId();
      const model = usersWith([
        { _id: owner, referral_code: 'K7M2QX', merged_into_user_id: b },
        { _id: b, merged_into_user_id: 42 },
      ]);

      await expect(
        resolveReferralCodeToUserId(model as never, 'K7M2QX'),
      ).resolves.toBeNull();
    });

    it('reads the owner raw: the code lookup asks for lean rows', async () => {
      const model = usersWith([{ _id: owner, referral_code: 'K7M2QX' }]);

      await resolveReferralCodeToUserId(model as never, 'K7M2QX');

      expect(model.findOne.mock.calls[0][2]).toMatchObject({ lean: true });
    });

    it('given an owner that was never merged > then its own id, with one read', async () => {
      const model = usersWith([{ _id: owner, referral_code: 'K7M2QX' }]);

      const resolved = await resolveReferralCodeToUserId(
        model as never,
        'K7M2QX',
      );
      expect(resolved?.equals(owner)).toBe(true);
      expect(model.findOne).toHaveBeenCalledTimes(1);
      expect(model.findById).not.toHaveBeenCalled();
    });
  });
});
