import { Types } from 'mongoose';

import { NO_INVITER_YET } from 'src/user/referral-claim-settle';
import { ReferralAttributionRepairService } from './referral-attribution-repair.service';

/**
 * #2608 — the Mongo adapter. The rules are tested in
 * referral-attribution-repair.spec.ts; this pins the two conditional writes
 * that make a race safe, and that every write rides the transaction's session.
 */

const FRIEND = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';

function build(modifiedCount = 1) {
  const userModel = {
    updateOne: jest.fn(async () => ({ modifiedCount })),
    db: { startSession: jest.fn() },
  };
  const service = new ReferralAttributionRepairService(
    userModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  type Store = {
    setInviterIfUnset(f: string, i: string, s?: unknown): Promise<boolean>;
    restoreInviterIfStill(
      f: string,
      e: string,
      p: string | null,
      s?: unknown,
    ): Promise<boolean>;
  };
  const store = (service as unknown as { store(): Store }).store();
  return { store, userModel };
}

describe('ReferralAttributionRepairService store (#2608)', () => {
  const session = { id: 'txn' };

  it('only fills an EMPTY inviter, inside the session', async () => {
    const { store, userModel } = build();

    await expect(
      store.setInviterIfUnset(FRIEND, INVITER, session),
    ).resolves.toBe(true);
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(FRIEND), $or: NO_INVITER_YET },
      { $set: { referred_by: INVITER } },
      { session },
    );
  });

  it('reports a lost race as false rather than success', async () => {
    const { store } = build(0);
    await expect(
      store.setInviterIfUnset(FRIEND, INVITER, session),
    ).resolves.toBe(false);
  });

  it('undo restores only while the repaired inviter is still recorded', async () => {
    const { store, userModel } = build();

    await store.restoreInviterIfStill(FRIEND, INVITER, null, session);
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(FRIEND), referred_by: INVITER },
      { $unset: { referred_by: '' } },
      { session },
    );
  });
});
