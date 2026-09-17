import { Types } from 'mongoose';

import {
  advanceReferralMemberSteps,
  referralStepsFromState,
} from './referral-step-advance';

const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801115');

describe('deriving how far an invited friend actually got', () => {
  it('given a friend who did nothing after signing up > then no steps follow', () => {
    expect(referralStepsFromState({})).toEqual([]);
  });

  it('given each thing they did > then the matching step is claimed', () => {
    expect(
      referralStepsFromState({
        activated: true,
        conversionApproved: true,
        phoneVerified: true,
      }),
    ).toEqual([
      'phone_verified',
      'first_activation',
      'first_conversion_approved',
    ]);
  });

  /*
   * An approved purchase cannot have happened without an activation, and the
   * reservation row that recorded the activation carries a TTL — so for an
   * older friend the only surviving evidence of it is the purchase itself.
   * Reading the two independently would report a funnel where people bought
   * things without ever going shopping.
   */
  it('given a purchase but an expired activation row > then activation is still true', () => {
    expect(referralStepsFromState({ conversionApproved: true })).toEqual([
      'first_activation',
      'first_conversion_approved',
    ]);
  });

  it('given only a verified phone > then only that step is claimed', () => {
    expect(referralStepsFromState({ phoneVerified: true })).toEqual([
      'phone_verified',
    ]);
  });

  describe('advanceReferralMemberSteps', () => {
    function deps(state: Record<string, boolean>) {
      return {
        funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
        friendState: jest.fn().mockResolvedValue(state),
        visitModel: {
          distinct: jest.fn().mockResolvedValue([FRIEND]),
          find: jest.fn().mockReturnValue({
            lean: () => ({
              exec: () =>
                Promise.resolve([
                  {
                    consent_granted: false,
                    device: 'iphone',
                    last_seen_at: new Date('2026-09-16T00:00:00.000Z'),
                    steps_reached: ['signup_completed'],
                  },
                ]),
            }),
          }),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        },
      };
    }

    it('given a converted friend who verified a phone > then the row advances', async () => {
      const d = deps({ phoneVerified: true });

      const summary = await advanceReferralMemberSteps(d, { apply: true });

      expect(d.visitModel.updateMany).toHaveBeenCalledWith(
        { converted_user_id: FRIEND },
        expect.objectContaining({
          $addToSet: { steps_reached: 'phone_verified' },
        }),
      );
      expect(summary).toMatchObject({ examined: 1, stepsClaimed: 1 });
    });

    it('given a dry run > then it counts the work and writes nothing', async () => {
      const d = deps({ conversionApproved: true, phoneVerified: true });

      const summary = await advanceReferralMemberSteps(d, { apply: false });

      expect(d.visitModel.updateMany).not.toHaveBeenCalled();
      expect(summary).toMatchObject({ examined: 1, stepsClaimed: 3 });
    });

    it('given a friend who did nothing > then nothing is written', async () => {
      const d = deps({});

      const summary = await advanceReferralMemberSteps(d, { apply: true });

      expect(d.visitModel.updateMany).not.toHaveBeenCalled();
      expect(summary).toMatchObject({ examined: 1, stepsClaimed: 0 });
    });
  });
});
