import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoQuestReferralEarningsAdapter } from './quest-referral-earnings.mongo.adapter';
import { QuestReferralEarningsService } from './quest-referral-earnings.service';

const QUEST_START = new Date('2026-10-01T00:00:00.000Z');
const QUEST_END = new Date('2026-10-31T16:59:59.999Z');

function harness(
  options: {
    quest?: Record<string, unknown> | null;
    rows?: Array<Record<string, unknown>>;
    users?: Array<Record<string, unknown>>;
    awaitingPhone?: number;
    startLine?: Date | null;
  } = {},
) {
  const questId = new Types.ObjectId();
  const quest =
    options.quest === null
      ? null
      : {
          _id: questId,
          start_date: QUEST_START,
          end_date: QUEST_END,
          reward_caps: { max_referrals_per_user: 10 },
          tasks: [
            {
              task_key: 'ref',
              task_type: 'friend_referral',
              completion_rule: 'first_earning_conversion',
              points: 101,
              enabled: true,
              sort_order: 0,
            },
          ],
          ...(options.quest ?? {}),
        };
  const questModel = {
    findById: jest.fn(() => ({
      populate: () => ({ lean: async () => quest }),
    })),
  };
  const progressFind = jest.fn(() => ({
    limit: () => ({ lean: async () => options.rows ?? [] }),
  }));
  const userModel = {
    find: jest.fn(() => ({ lean: async () => options.users ?? [] })),
    countDocuments: jest.fn(async () => options.awaitingPhone ?? 0),
  };
  const startLine = jest.fn(async () =>
    options.startLine === undefined
      ? new Date('2026-09-30T00:00:00.000Z')
      : options.startLine,
  );
  const service = new QuestReferralEarningsService(
    new MongoQuestReferralEarningsAdapter(
      questModel as never,
      userModel as never,
      { find: progressFind } as never,
    ),
    startLine,
  );
  return { service, questId, progressFind, userModel, startLine };
}

describe('QuestReferralEarningsService (#2586)', () => {
  const previous = process.env.REFERRAL_V2_ENABLED;
  afterEach(() => {
    if (previous === undefined) delete process.env.REFERRAL_V2_ENABLED;
    else process.env.REFERRAL_V2_ENABLED = previous;
  });

  it('states the rules the quest runs, with the halves summing to the task value', async () => {
    delete process.env.REFERRAL_V2_ENABLED;
    const { service, questId } = harness();

    const out = await service.getQuestReferralEarnings(questId.toHexString());

    expect(out.rules).toEqual({
      referral_v2_enabled: false,
      referral_v2_started_at: null,
      completion_rule: 'first_earning_conversion',
      points: 101,
      joined_points: 50,
      purchased_points: 51,
      max_referrals_per_user: 10,
    });
    expect(out.totals.friends_awaiting_phone).toBeNull();
  });

  it('given the switch is off > never reads the start line', async () => {
    delete process.env.REFERRAL_V2_ENABLED;
    const { service, questId, startLine, userModel } = harness();

    await service.getQuestReferralEarnings(questId.toHexString());

    expect(startLine).not.toHaveBeenCalled();
    expect(userModel.countDocuments).not.toHaveBeenCalled();
  });

  it('given the switch is on > reports the line and the friends waiting on a phone', async () => {
    process.env.REFERRAL_V2_ENABLED = 'true';
    const { service, questId, userModel } = harness({ awaitingPhone: 3 });

    const out = await service.getQuestReferralEarnings(questId.toHexString());

    expect(out.rules.referral_v2_enabled).toBe(true);
    expect(out.rules.referral_v2_started_at).toBe('2026-09-30T00:00:00.000Z');
    expect(out.totals.friends_awaiting_phone).toBe(3);
    // Counted from the later of the quest start and the line.
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      referred_by: { $exists: true, $nin: [null, ''] },
      createdAt: { $gte: QUEST_START, $lte: QUEST_END },
      verified_phone_e164: { $exists: false },
    });
  });

  it('lists who earned what, with names and totals', async () => {
    delete process.env.REFERRAL_V2_ENABLED;
    const inviter = new Types.ObjectId();
    const friend = new Types.ObjectId();
    const { service, questId } = harness({
      rows: [
        {
          beneficiary_user_id: inviter,
          referee_user_id: friend,
          progress_scope_key: 'x:stage:joined',
          active_award: true,
          award_epoch: 0,
          active_awarded_points: 50,
        },
      ],
      users: [
        { _id: inviter, username: 'ann' },
        { _id: friend, username: 'bo' },
      ],
    });

    const out = await service.getQuestReferralEarnings(questId.toHexString());

    expect(out.totals).toMatchObject({
      inviters: 1,
      friends_counted: 1,
      points_active: 50,
    });
    expect(out.inviters[0]).toMatchObject({
      inviter_name: 'ann',
      friends: [{ friend_name: 'bo', joined: { state: 'paid', points: 50 } }],
    });
    expect(out.truncated).toBe(false);
  });

  it('given a quest with no referral task > says so', async () => {
    const { service, questId } = harness({ quest: { tasks: [] } });

    const out = await service.getQuestReferralEarnings(questId.toHexString());

    expect(out.has_referral_task).toBe(false);
    expect(out.rules.joined_points).toBe(0);
  });

  it('given no quest > 404', async () => {
    const { service } = harness({ quest: null });

    await expect(
      service.getQuestReferralEarnings(new Types.ObjectId().toHexString()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('given an admin scoped to another country > refuses a referral-only quest', async () => {
    const { service, questId } = harness();

    await expect(
      service.getQuestReferralEarnings(questId.toHexString(), {
        countrySet: new Set(['VN']),
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
