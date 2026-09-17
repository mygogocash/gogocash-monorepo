import { Types } from 'mongoose';

import { reconcileReferralAttribution } from './referral-reconcile';

const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801115');
const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801999');
const NOW = new Date('2026-09-17T04:00:00.000Z');

function deps(over: Record<string, unknown> = {}) {
  return {
    claimModel: { create: jest.fn().mockResolvedValue({}) },
    resolveCode: jest.fn().mockResolvedValue(INVITER.toHexString()),
    userModel: {
      find: jest.fn().mockReturnValue({
        limit: () => ({
          lean: () => ({
            exec: () => Promise.resolve([{ _id: FRIEND, referred_by: '' }]),
          }),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
    visitModel: {
      find: jest.fn().mockReturnValue({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              {
                converted_at: new Date('2026-09-10T00:00:00.000Z'),
                converted_user_id: FRIEND,
                referral_code: 'K7M2QX',
              },
            ]),
        }),
      }),
    },
    ...over,
  };
}

describe('referral reconciliation', () => {
  /*
   * The whole reason this exists. A friend whose phone forgot the link, while
   * our own funnel remembered it, is credited without anybody filing anything.
   */
  it('given a friend with no inviter and a route row > then the inviter is credited', async () => {
    const d = deps();

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
    expect(summary).toMatchObject({ credited: 1, examined: 1 });
  });

  /*
   * The evidence has to travel with the credit or the owner's "proven vs
   * trusted" split is unreadable the moment it matters.
   */
  it('given a route credit > then the audit row records the evidence', async () => {
    const d = deps();

    await reconcileReferralAttribution(d, { apply: true, now: NOW });

    expect(d.claimModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        decided_by: 'auto',
        evidence: 'route',
        status: 'approved',
      }),
    );
  });

  /*
   * A dry run must be readable before it is trusted with money. Nothing may be
   * written until somebody has seen what it would do.
   */
  it('given a dry run > then it reports the same work and writes nothing', async () => {
    const d = deps();

    const summary = await reconcileReferralAttribution(d, {
      apply: false,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 1, credited: 0, examined: 1 });
  });

  it('given a code that resolves to nobody > then nothing is credited', async () => {
    const d = deps({ resolveCode: jest.fn().mockResolvedValue(null) });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, unknownCode: 1 });
  });

  /*
   * Somebody opening their own invite link is a real thing people do, and
   * crediting it would let anyone earn a share of their own cashback.
   */
  it('given the code resolves to the friend themselves > then it refuses', async () => {
    const d = deps({
      resolveCode: jest.fn().mockResolvedValue(FRIEND.toHexString()),
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, selfReferral: 1 });
  });

  /*
   * The member write carries the condition in its own filter, so a friend who
   * gained an inviter between the read and the write is left alone rather than
   * overwritten — the same invariant the operator queue has always had.
   */
  it('given the friend gained an inviter mid-run > then nothing is overwritten', async () => {
    const d = deps({
      userModel: {
        find: jest.fn().mockReturnValue({
          limit: () => ({
            lean: () => ({
              exec: () => Promise.resolve([{ _id: FRIEND, referred_by: '' }]),
            }),
          }),
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ alreadyReferred: 1, credited: 0 });
  });

  it('given a friend with no route at all > then they are left alone', async () => {
    const d = deps({
      visitModel: {
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: () => Promise.resolve([]) }),
        }),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(summary).toMatchObject({ credited: 0, examined: 1, creditable: 0 });
  });
});
