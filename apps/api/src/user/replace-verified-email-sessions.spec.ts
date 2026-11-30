import { Types } from 'mongoose';

import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserService } from './user.service';

/**
 * #4430 item 2: replaceVerifiedEmail can end every session of the account in
 * its own compare-and-set. Called on a stand-in `this` that has only the
 * account port it writes through (#6399 Part 7a), the MongoDB adapter over a
 * model double, through a widened signature so this file compiles before and
 * after the sixth parameter exists.
 */
const replaceVerifiedEmail = (
  findOneAndUpdate: jest.Mock,
  ...args: unknown[]
) =>
  (
    UserService.prototype.replaceVerifiedEmail as unknown as (
      this: unknown,
      ...rest: unknown[]
    ) => Promise<unknown>
  ).call(
    {
      userAccountPort: new MongoUserAccountAdapter({
        findOneAndUpdate,
      } as never),
    },
    ...args,
  );

describe('replaceVerifiedEmail ends every session when asked (#4430 item 2)', () => {
  const id = new Types.ObjectId();
  const current = 'old.address@gogocash.co';
  const next = 'new.address@gogocash.co';
  const nothing = { remove: [], retire: [] };

  it('given endSessionsAt > then the same compare-and-set bumps session_version and stamps sessions_revoked_at', async () => {
    const findOneAndUpdate = jest
      .fn()
      .mockResolvedValue({ _id: id, session_version: 4 });
    const endedAt = new Date('2026-11-01T12:00:00.000Z');

    await replaceVerifiedEmail(
      findOneAndUpdate,
      id,
      current,
      next,
      'pw-new',
      nothing,
      endedAt,
    );

    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: id, email: current, email_verified: true },
      {
        $set: {
          email: next,
          email_verified: true,
          id_password: 'pw-new',
          sessions_revoked_at: endedAt,
          // #5724 review round 1, M1: the proven address lifts any
          // undeliverable mark, stamped with the same time.
          email_undeliverable_cleared_at: endedAt,
        },
        $unset: {
          email_undeliverable_at: '',
          email_undeliverable_reason: '',
          email_undeliverable_fingerprint: '',
        },
        $inc: { session_version: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('PIN: given no endSessionsAt > then the write neither bumps nor stamps', async () => {
    const findOneAndUpdate = jest.fn().mockResolvedValue(null);

    await replaceVerifiedEmail(
      findOneAndUpdate,
      id,
      current,
      next,
      undefined,
      nothing,
    );

    const [, update] = findOneAndUpdate.mock.calls[0];
    expect(update).not.toHaveProperty('$inc');
    expect(update.$set).not.toHaveProperty('sessions_revoked_at');
  });

  it('PIN: given the stored email moved on > then null, from the one write', async () => {
    const findOneAndUpdate = jest.fn().mockResolvedValue(null);

    await expect(
      replaceVerifiedEmail(
        findOneAndUpdate,
        id,
        current,
        next,
        undefined,
        nothing,
        new Date(),
      ),
    ).resolves.toBeNull();
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
