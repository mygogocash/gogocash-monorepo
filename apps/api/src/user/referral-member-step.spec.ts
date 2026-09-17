import { Types } from 'mongoose';

import {
  REFERRAL_MEMBER_STEPS,
  isReferralMemberStep,
  recordReferralMemberStep,
} from './referral-member-step';

const USER_ID = new Types.ObjectId('6a78a0fa0b79a708a0801115');
const NOW = new Date('2026-09-17T04:00:00.000Z'); // 11:00 in Bangkok

function rowsFor(rows: Record<string, unknown>[]) {
  return {
    funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
    visitModel: {
      find: jest.fn().mockReturnValue({
        lean: () => ({ exec: () => Promise.resolve(rows) }),
      }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
  };
}

function oneRow(over: Record<string, unknown> = {}) {
  return {
    consent_granted: false,
    device: 'iphone',
    last_seen_at: new Date('2026-09-16T00:00:00.000Z'),
    referral_code: 'K7M2QX',
    steps_reached: ['link_opened', 'signup_completed'],
    ...over,
  };
}

describe('referral member steps', () => {
  it('given the vocabulary > then it is the three that happen after signup', () => {
    expect(REFERRAL_MEMBER_STEPS).toEqual([
      'phone_verified',
      'first_activation',
      'first_conversion_approved',
    ]);
  });

  /*
   * The security boundary: these say a member did something that moves money,
   * so a browser must never be able to assert one. Same class as
   * `signup_completed`, which is why that one is not reportable either.
   */
  it('given a visitor step > then it is not a member step', () => {
    expect(isReferralMemberStep('phone_verified')).toBe(true);
    expect(isReferralMemberStep('link_opened')).toBe(false);
    expect(isReferralMemberStep('signup_completed')).toBe(false);
    expect(isReferralMemberStep(null)).toBe(false);
  });

  it('given a converted friend reaching a new step > then the row gains it and the tally counts one', async () => {
    const deps = rowsFor([oneRow()]);

    await recordReferralMemberStep(deps, {
      now: NOW,
      step: 'phone_verified',
      userId: USER_ID,
    });

    expect(deps.visitModel.updateMany).toHaveBeenCalled();
    const [filter, update] = deps.visitModel.updateMany.mock.calls[0];
    expect(filter).toMatchObject({ converted_user_id: USER_ID });
    expect(update.$addToSet).toEqual({ steps_reached: 'phone_verified' });

    expect(deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
    expect(deps.funnelModel.updateOne.mock.calls[0][0]).toEqual({
      consent_granted: false,
      day: '2026-09-17',
      device: 'iphone',
      step: 'phone_verified',
    });
  });

  /*
   * The tally outlives the visit rows, so a double count there is permanent.
   * One member reaching one step is one count, however many times the hook
   * that reports it happens to fire.
   */
  it('given the step was already reached > then the tally is not counted twice', async () => {
    const deps = rowsFor([
      oneRow({ steps_reached: ['signup_completed', 'phone_verified'] }),
    ]);

    await recordReferralMemberStep(deps, {
      now: NOW,
      step: 'phone_verified',
      userId: USER_ID,
    });

    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * Someone who opened three friends' links has three rows and is still one
   * person. Counting each row would triple every number taken after signup.
   */
  it('given a friend who opened several invites > then they still count once', async () => {
    const deps = rowsFor([
      oneRow({ referral_code: 'K7M2QX' }),
      oneRow({ referral_code: 'AAAAAA' }),
    ]);

    await recordReferralMemberStep(deps, {
      now: NOW,
      step: 'first_activation',
      userId: USER_ID,
    });

    expect(deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('given a member who never came from an invite > then nothing is written', async () => {
    const deps = rowsFor([]);

    await recordReferralMemberStep(deps, {
      now: NOW,
      step: 'phone_verified',
      userId: USER_ID,
    });

    expect(deps.visitModel.updateMany).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a step that is not a member step > then it refuses to write', async () => {
    const deps = rowsFor([oneRow()]);

    await recordReferralMemberStep(deps, {
      now: NOW,
      step: 'link_opened' as never,
      userId: USER_ID,
    });

    expect(deps.visitModel.find).not.toHaveBeenCalled();
  });

  /*
   * Same contract as every other write in this system: a lost row costs one
   * line of funnel data, and nothing a member is doing may fail because of it.
   */
  it('given the database throwing > then it never throws', async () => {
    const deps = rowsFor([oneRow()]);
    deps.visitModel.find = jest.fn(() => {
      throw new Error('mongo is down');
    });

    await expect(
      recordReferralMemberStep(deps, {
        now: NOW,
        step: 'phone_verified',
        userId: USER_ID,
      }),
    ).resolves.toBeUndefined();
  });
});
