import { Types, type Model } from 'mongoose';

import type { AnalyticsService } from 'src/analytics/analytics.service';
import { PointService } from 'src/point/point.service';
import type { Point } from 'src/point/schemas/point.schema';

/**
 * The rewarded-ad mints label their `points_granted` source through the
 * optional `analyticsSource` argument of `PointService.addPointsToUser`
 * (plan 2026-09-27-v2-engagement, S12). Omitting it keeps the historical
 * `conversion_approval` label, so every existing caller is unchanged.
 */

const USER_ID = '64b000000000000000000001';

function freshInsert(key: string, action: string, point: number) {
  const durable = {
    _id: 'point-1',
    user_id: new Types.ObjectId(USER_ID),
    point,
    conversion_id: 0,
    type: 'add',
    action,
    idempotency_key: key,
  };
  const exec = jest.fn().mockResolvedValue({
    value: durable,
    upsertedId: durable._id,
  });
  return { findOneAndUpdate: jest.fn(() => ({ exec })) };
}

function buildPointService(pointModel: Record<string, unknown>) {
  const capture = jest.fn().mockResolvedValue(undefined);
  const service = new PointService(
    {} as never,
    pointModel as unknown as Model<Point>,
    {} as never,
    {} as never,
    { capture } as unknown as AnalyticsService,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
  );
  return { service, capture };
}

describe('PointService.addPointsToUser analytics source', () => {
  it.each([
    ['ad_reward', 'ad_reward', 1],
    ['daily_checkin_boost', 'daily_checkin', 15],
  ] as const)(
    'labels a fresh %s grant with source %s',
    async (action, source, points) => {
      const { service, capture } = buildPointService(
        freshInsert('ssv:tx-1', action, points),
      );
      await service.addPointsToUser(
        USER_ID,
        points,
        0,
        action,
        'ssv:tx-1',
        source,
      );
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith(
        'points_granted',
        expect.objectContaining({ userId: USER_ID, platform: 'api' }),
        { points, reason: action, source },
      );
    },
  );

  it('keeps conversion_approval when no source is passed', async () => {
    const { service, capture } = buildPointService(
      freshInsert('quest:k', 'quest_task_v2', 75),
    );
    await service.addPointsToUser(USER_ID, 75, 0, 'quest_task_v2', 'quest:k');
    expect(capture).toHaveBeenCalledWith('points_granted', expect.anything(), {
      points: 75,
      reason: 'quest_task_v2',
      source: 'conversion_approval',
    });
  });
});
