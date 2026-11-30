import { Types } from 'mongoose';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { MongoQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';

const questId = new Types.ObjectId();
const scoring = {
  policy: 'tracked_pending_v1' as const,
  state: 'frozen' as const,
  projection_version: 2,
  window_start_at: new Date('2026-06-30T17:00:00.000Z'),
  window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
  arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
  frozen_at: new Date('2026-08-07T17:00:00.000Z'),
};
const quest = { _id: questId, provisional_scoring: scoring };

const first = new Types.ObjectId();
const second = new Types.ObjectId();
const third = new Types.ObjectId();

function lean<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

function build({
  serves = true,
  board = [first, second, third],
  states = [] as Array<{
    user_id: Types.ObjectId;
    conversion_id: Types.ObjectId;
  }>,
  conversions = [] as Array<{ _id: Types.ObjectId; conversion_status: string }>,
} = {}) {
  const read = {
    shouldServeProjection: jest.fn().mockReturnValue(serves),
    leaderboard: jest
      .fn()
      .mockResolvedValue(board.map((user_id) => ({ _id: user_id, user_id }))),
  } as unknown as QuestProvisionalScoreReadService;
  const stateModel = {
    find: jest.fn((filter: { user_id: { $in: Types.ObjectId[] } }) => {
      const users = new Set(filter.user_id.$in.map(String));
      return lean(states.filter((state) => users.has(String(state.user_id))));
    }),
  };
  const conversionModel = {
    find: jest.fn().mockReturnValue(lean(conversions)),
  };
  // The stand-ins are wrapped in the real queue adapter (#6403 Part 5); the
  // check reads no quest, job or lease, so those are empty.
  const service = new QuestPrizeConfirmationService(
    read,
    MongoQuestProvisionalScoreQueueAdapter.fromModels({
      conversion: conversionModel,
      quest: {},
      job: {},
      lease: {},
      state: stateModel,
    }),
  );
  return { service, read, stateModel, conversionModel };
}

function order(user: Types.ObjectId, status: string) {
  const id = new Types.ObjectId();
  return {
    state: { user_id: user, conversion_id: id },
    conversion: { _id: id, conversion_status: status },
  };
}

describe('QuestPrizeConfirmationService', () => {
  it('given every order of the rank holder is approved or paid > then the prize is confirmed', async () => {
    const a = order(second, 'approved');
    const b = order(second, 'paid');
    const { service } = build({
      states: [a.state, b.state],
      conversions: [a.conversion, b.conversion],
    });
    await expect(service.check(quest, 2, String(second))).resolves.toEqual({
      confirmed: true,
    });
  });

  it('given the rank holder still has a pending order > then the prize is held', async () => {
    const a = order(first, 'approved');
    const b = order(first, 'pending');
    const { service } = build({
      states: [a.state, b.state],
      conversions: [a.conversion, b.conversion],
    });
    await expect(service.check(quest, 1, String(first))).resolves.toEqual({
      confirmed: false,
      reason: 'orders_not_confirmed',
      unconfirmedOrders: 1,
    });
  });

  it('given only a member ranked above has a rejected order > then a lower prize is still paid', async () => {
    const a = order(first, 'rejected');
    const b = order(second, 'approved');
    const { service, stateModel } = build({
      states: [a.state, b.state],
      conversions: [a.conversion, b.conversion],
    });
    await expect(service.check(quest, 2, String(second))).resolves.toEqual({
      confirmed: true,
    });
    expect(stateModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: { $in: [second] } }),
      expect.anything(),
    );
  });

  it('given only a member ranked below has a pending order > then the prize is paid', async () => {
    const a = order(first, 'approved');
    const c = order(second, 'pending');
    const { service } = build({
      states: [a.state, c.state],
      conversions: [a.conversion, c.conversion],
    });
    await expect(service.check(quest, 1, String(first))).resolves.toEqual({
      confirmed: true,
    });
  });

  it('ranks members exactly as the served board does, so a member the board drops is not checked', async () => {
    const pending = order(second, 'pending');
    const holder = order(third, 'approved');
    const { service, read } = build({
      board: [first, third],
      states: [pending.state, holder.state],
      conversions: [pending.conversion, holder.conversion],
    });
    await expect(service.check(quest, 2, String(third))).resolves.toEqual({
      confirmed: true,
    });
    expect(read.leaderboard).toHaveBeenCalledWith(quest);
  });

  it('given the board now shows someone else at the rank > then the prize is held as holder changed', async () => {
    const a = order(first, 'approved');
    const { service, stateModel } = build({
      states: [a.state],
      conversions: [a.conversion],
    });
    await expect(service.check(quest, 1, String(second))).resolves.toEqual({
      confirmed: false,
      reason: 'holder_changed',
    });
    expect(stateModel.find).not.toHaveBeenCalled();
  });

  it('given the rank is past the end of the board > then the prize is held as holder changed', async () => {
    const { service } = build({ board: [first] });
    await expect(service.check(quest, 2, String(second))).resolves.toEqual({
      confirmed: false,
      reason: 'holder_changed',
    });
  });

  it('given an order the partner rejected after the freeze > then the prize is held, not paid', async () => {
    const a = order(first, 'rejected');
    const { service } = build({
      states: [a.state],
      conversions: [a.conversion],
    });
    await expect(service.check(quest, 1, String(first))).resolves.toMatchObject(
      {
        confirmed: false,
        reason: 'orders_not_confirmed',
      },
    );
  });

  it('given a scored order whose conversion row is missing > then the prize is held', async () => {
    const a = order(first, 'approved');
    const { service } = build({ states: [a.state], conversions: [] });
    await expect(service.check(quest, 1, String(first))).resolves.toMatchObject(
      {
        confirmed: false,
        unconfirmedOrders: 1,
      },
    );
  });

  it('reads the live conversion status, not the frozen score state', async () => {
    const a = order(first, 'approved');
    const { service, stateModel, conversionModel } = build({
      states: [a.state],
      conversions: [a.conversion],
    });
    await service.check(quest, 1, String(first));
    expect(stateModel.find).toHaveBeenCalledWith(
      {
        quest_id: questId,
        projection_version: 2,
        user_id: { $in: [first] },
        score_active: true,
      },
      { user_id: 1, conversion_id: 1 },
    );
    expect(conversionModel.find).toHaveBeenCalledWith(
      { _id: { $in: [a.conversion._id] } },
      { conversion_status: 1 },
    );
  });

  it('given the quest board is not served from the projection > then the prize is held', async () => {
    const { service, read } = build({ serves: false });
    await expect(service.check(quest, 1, String(first))).resolves.toEqual({
      confirmed: false,
      reason: 'projection_not_served',
    });
    expect(read.leaderboard).not.toHaveBeenCalled();
  });

  it('given the board is served but not yet frozen > then the prize is held', async () => {
    const { service, read } = build();
    const live = {
      ...quest,
      provisional_scoring: { ...scoring, state: 'live' as const },
    };
    await expect(service.check(live, 1, String(first))).resolves.toEqual({
      confirmed: false,
      reason: 'board_not_frozen',
    });
    expect(read.leaderboard).not.toHaveBeenCalled();
  });
});
