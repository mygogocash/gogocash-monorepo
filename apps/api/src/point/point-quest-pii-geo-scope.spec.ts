import { Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { PointService } from './point.service';
import { QuestLeaderboardService } from './quest-leaderboard.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const TH_USER = '507f1f77bcf86cd799439011';
const VN_USER = '507f1f77bcf86cd799439012';

function makeService(deps: {
  userModel?: { find: jest.Mock };
  conversionModel?: { find?: jest.Mock; aggregate?: jest.Mock };
}) {
  return new PointService(
    (deps.userModel ?? {}) as never,
    {} as never,
    (deps.conversionModel ?? {}) as never,
    { capture: jest.fn() } as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
    {} as never,
  );
}

function makeLeaderboard(deps: {
  userModel?: { find: jest.Mock };
  conversionModel?: { find?: jest.Mock; aggregate?: jest.Mock };
}) {
  return new QuestLeaderboardService(
    (deps.userModel ?? {}) as never,
    {} as never,
    (deps.conversionModel ?? {}) as never,
    {} as never,
    {} as never,
  );
}

describe('PointService quest PII geo scope', () => {
  it('returns no quest-round conversions for an empty country assignment', async () => {
    const find = jest.fn();
    const service = makeService({ conversionModel: { find } });

    await expect(
      service.getQuestEndTRound('2024-04-01', '2024-04-30', EMPTY_ACCESS),
    ).resolves.toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it('scopes quest-round conversions to user.market', async () => {
    const lean = jest.fn().mockResolvedValue([{ _id: 'c1', market: 'TH' }]);
    const find = jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({ lean }),
    });
    const service = makeService({ conversionModel: { find } });

    await expect(
      service.getQuestEndTRound('2024-04-01', '2024-04-30', TH_ACCESS),
    ).resolves.toEqual([{ _id: 'c1', market: 'TH' }]);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        offer_name: 'reward_conversion_quest',
        market: { $in: ['TH', null] },
      }),
    );
  });

  it('returns no quest-list rows for an empty country assignment', async () => {
    const aggregate = jest.fn();
    const service = makeLeaderboard({ conversionModel: { aggregate } });

    await expect(
      service.getQuestRankList(
        '2024-01-01',
        '2024-01-31',
        undefined,
        EMPTY_ACCESS,
      ),
    ).resolves.toEqual([]);
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('scopes quest-list conversions to market before loading emails', async () => {
    const aggregate = jest.fn().mockResolvedValue([]);
    const service = makeLeaderboard({ conversionModel: { aggregate } });

    await expect(
      service.getQuestRankList(
        '2024-01-01',
        '2024-01-31',
        undefined,
        TH_ACCESS,
      ),
    ).resolves.toEqual([]);
    expect(aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          $match: expect.objectContaining({ market: { $in: ['TH', null] } }),
        }),
      ]),
    );
  });

  it('keeps worldwide special-point ranks and hides out-of-scope emails', async () => {
    const lean = jest
      .fn()
      .mockResolvedValue([{ _id: new Types.ObjectId(TH_USER) }]);
    const find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean }),
    });
    const service = makeLeaderboard({ userModel: { find } });
    jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
      {
        user_id: TH_USER,
        username: 'th',
        email: 'th@gogocash.co',
        point: 400,
        point_social_reward: 1,
      },
      {
        user_id: VN_USER,
        username: 'vn',
        email: 'vn@gogocash.co',
        point: 350,
        point_social_reward: 1,
      },
    ]);

    const rows = await service.getSpacialPointNextRound(
      '2024-05-01',
      '2024-05-31',
      TH_ACCESS,
    );

    expect(rows).toEqual([
      expect.objectContaining({
        user_id: TH_USER,
        email: 'th@gogocash.co',
        rank: 1,
      }),
    ]);
    expect(rows.some((row) => String(row.user_id) === VN_USER)).toBe(false);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        market: { $in: ['TH', null] },
      }),
    );
  });

  it('does not fetch users when the special-point assignment is empty', async () => {
    const find = jest.fn();
    const service = makeLeaderboard({ userModel: { find } });
    const leaderboard = jest.spyOn(service, 'getQuestRankListOfPoint');

    await expect(
      service.getSpacialPointNextRound(
        '2024-05-01',
        '2024-05-31',
        EMPTY_ACCESS,
      ),
    ).resolves.toEqual([]);
    expect(leaderboard).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });
});
