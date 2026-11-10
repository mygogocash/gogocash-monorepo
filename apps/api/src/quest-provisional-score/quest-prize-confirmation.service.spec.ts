import { Types } from 'mongoose';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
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

function lean<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

function build({
  serves = true,
  ranked = [first, second],
  states = [] as Array<{
    user_id: Types.ObjectId;
    conversion_id: Types.ObjectId;
  }>,
  conversions = [] as Array<{ _id: Types.ObjectId; conversion_status: string }>,
} = {}) {
  const read = {
    shouldServeProjection: jest.fn().mockReturnValue(serves),
  } as unknown as QuestProvisionalScoreReadService;
  const limit = jest.fn((count: number) =>
    lean(ranked.slice(0, count).map((user_id) => ({ user_id }))),
  );
  const projectionModel = {
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({ limit }),
    }),
  };
  const stateModel = { find: jest.fn().mockReturnValue(lean(states)) };
  const conversionModel = {
    find: jest.fn().mockReturnValue(lean(conversions)),
  };
  const service = new QuestPrizeConfirmationService(
    read,
    projectionModel as never,
    stateModel as never,
    conversionModel as never,
  );
  return { service, projectionModel, stateModel, conversionModel, limit };
}

function order(user: Types.ObjectId, status: string) {
  const id = new Types.ObjectId();
  return {
    state: { user_id: user, conversion_id: id },
    conversion: { _id: id, conversion_status: status },
  };
}

describe('QuestPrizeConfirmationService', () => {
  it('given every order behind ranks 1..R is approved or paid > then the prize is confirmed', async () => {
    const a = order(first, 'approved');
    const b = order(second, 'paid');
    const { service } = build({
      states: [a.state, b.state],
      conversions: [a.conversion, b.conversion],
    });
    await expect(service.check(quest, 2)).resolves.toEqual({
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
    await expect(service.check(quest, 1)).resolves.toEqual({
      confirmed: false,
      reason: 'orders_not_confirmed',
      unconfirmedOrders: 1,
    });
  });

  it('given a member ranked above still has a pending order > then a lower prize is held too', async () => {
    const a = order(first, 'pending');
    const b = order(second, 'approved');
    const { service, limit } = build({
      states: [a.state, b.state],
      conversions: [a.conversion, b.conversion],
    });
    await expect(service.check(quest, 2)).resolves.toMatchObject({
      confirmed: false,
      unconfirmedOrders: 1,
    });
    expect(limit).toHaveBeenCalledWith(2);
  });

  it('given an order the partner rejected after the freeze > then the prize is held, not paid', async () => {
    const a = order(first, 'rejected');
    const { service } = build({
      states: [a.state],
      conversions: [a.conversion],
    });
    await expect(service.check(quest, 1)).resolves.toMatchObject({
      confirmed: false,
      reason: 'orders_not_confirmed',
    });
  });

  it('given a scored order whose conversion row is missing > then the prize is held', async () => {
    const a = order(first, 'approved');
    const { service } = build({ states: [a.state], conversions: [] });
    await expect(service.check(quest, 1)).resolves.toMatchObject({
      confirmed: false,
      unconfirmedOrders: 1,
    });
  });

  it('reads the live conversion status, not the frozen score state', async () => {
    const a = order(first, 'approved');
    const { service, stateModel, conversionModel } = build({
      states: [a.state],
      conversions: [a.conversion],
    });
    await service.check(quest, 1);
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
    const { service, projectionModel } = build({ serves: false });
    await expect(service.check(quest, 1)).resolves.toEqual({
      confirmed: false,
      reason: 'projection_not_served',
    });
    expect(projectionModel.find).not.toHaveBeenCalled();
  });
});
