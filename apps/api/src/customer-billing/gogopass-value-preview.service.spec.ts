import { UnauthorizedException } from '@nestjs/common';
import { parseGoGoPassValuePreviewResponse } from '@gogocash/contracts';
import { Types } from 'mongoose';
import { GoGoPassValuePreviewService } from './gogopass-value-preview.service';
import type { RevenueCatOptions } from './revenuecat.types';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date('2026-09-27T12:00:00.000Z');
const userId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const otherUserId = new Types.ObjectId('65f0c0ffee1234567890abce');

function query<T>(result: T, error?: Error) {
  const chain = {
    exec: jest.fn(() =>
      error ? Promise.reject(error) : Promise.resolve(result),
    ),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
  chain.lean.mockReturnValue(chain);
  chain.limit.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  chain.sort.mockReturnValue(chain);
  return chain;
}

function makeService(
  overrides: {
    options?: Partial<RevenueCatOptions>;
    user?: Record<string, unknown> | null;
    withdrawals?: Record<string, unknown>[];
    points?: Record<string, unknown>[];
  } = {},
) {
  const user =
    overrides.user === undefined
      ? {
          _id: userId,
          createdAt: new Date('2025-01-01T00:00:00.000Z'),
          market: 'TH',
        }
      : overrides.user;
  const withdrawals = overrides.withdrawals ?? [
    {
      createdAt: new Date(now.getTime() - 10 * DAY_MS),
      currency: 'THB',
      status: 'paid',
      withdraw_fee_base: 20,
      withdraw_fee_discount: 0,
      withdraw_fee_final: 20,
    },
  ];
  const points = overrides.points ?? [
    {
      action: 'quest_task_v2',
      createdAt: new Date(now.getTime() - 5 * DAY_MS),
      idempotency_key: 'quest:q1:task:t1:user:u1:epoch:0',
      point: 150,
      type: 'add',
    },
  ];
  const userModel = {
    findById: jest.fn((_id: Types.ObjectId) => query(user)),
  };
  const withdrawModel = {
    find: jest.fn((_filter: Record<string, unknown>) => query(withdrawals)),
  };
  const pointModel = {
    find: jest.fn((_filter: Record<string, unknown>) => query(points)),
  };
  const options = { enabled: true, ...overrides.options } as RevenueCatOptions;
  const service = new GoGoPassValuePreviewService(
    userModel as never,
    withdrawModel as never,
    pointModel as never,
    options,
  );
  return { pointModel, service, userModel, withdrawModel };
}

describe('GoGoPassValuePreviewService', () => {
  it('returns the member preview in the shared contract shape', async () => {
    const { service } = makeService();

    const response = await service.getValuePreview(userId.toHexString(), now);

    expect(response).toEqual({
      preview: {
        currency: 'THB',
        questAwardCount: 1,
        questBonusPoints: 30,
        windowDays: 90,
        windowEndAt: now.toISOString(),
        windowStartAt: new Date(now.getTime() - 90 * DAY_MS).toISOString(),
        withdrawFeeSavingsSatang: 2000,
        withdrawFeeWaiverCount: 1,
      },
    });
    expect(parseGoGoPassValuePreviewResponse(response)).toEqual(response);
  });

  it('reads only the caller history inside the window, with bounds that can only undercount', async () => {
    const { pointModel, service, withdrawModel } = makeService();

    await service.getValuePreview(userId.toHexString(), now);

    const windowStart = new Date(now.getTime() - 90 * DAY_MS);
    // Every status: unsettled requests still occupy waiver slots.
    expect(withdrawModel.find).toHaveBeenCalledWith({
      createdAt: { $gte: windowStart, $lte: now },
      user_id: userId,
    });
    expect(pointModel.find).toHaveBeenCalledWith({
      action: 'quest_task_v2',
      createdAt: { $gte: windowStart, $lte: now },
      user_id: userId,
    });
    const withdrawQuery = withdrawModel.find.mock.results[0].value;
    const pointQuery = pointModel.find.mock.results[0].value;
    // Oldest withdrawals first: a cut drops only the newest, so slots are
    // still allocated over every earlier request.
    expect(withdrawQuery.sort).toHaveBeenCalledWith({ createdAt: 1, _id: 1 });
    // Newest Quest rows first: a reversal is always newer than its award, so
    // a cut can never keep an award while dropping its reversal.
    expect(pointQuery.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(withdrawQuery.limit).toHaveBeenCalledWith(expect.any(Number));
    expect(pointQuery.limit).toHaveBeenCalledWith(expect.any(Number));
    // Projections never pull payout identifiers (account numbers, names).
    const withdrawProjection = String(withdrawQuery.select.mock.calls[0][0]);
    expect(withdrawProjection).not.toMatch(
      /account_number|account_name|address|bank_name/,
    );
  });

  it('answers no card without reading history while GoGoPass is disabled', async () => {
    const { pointModel, service, userModel, withdrawModel } = makeService({
      options: { enabled: false },
    });

    await expect(
      service.getValuePreview(userId.toHexString(), now),
    ).resolves.toEqual({ preview: null });
    expect(userModel.findById).not.toHaveBeenCalled();
    expect(withdrawModel.find).not.toHaveBeenCalled();
    expect(pointModel.find).not.toHaveBeenCalled();
  });

  it('answers no card outside the Thailand market, where no benefit applies', async () => {
    const { pointModel, service, withdrawModel } = makeService({
      user: {
        _id: userId,
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        market: 'VN',
      },
    });

    await expect(
      service.getValuePreview(userId.toHexString(), now),
    ).resolves.toEqual({ preview: null });
    expect(withdrawModel.find).not.toHaveBeenCalled();
    expect(pointModel.find).not.toHaveBeenCalled();
  });

  it('treats a legacy account without a market as the Thailand home market', async () => {
    const { service } = makeService({
      user: { _id: userId, createdAt: new Date('2025-01-01T00:00:00.000Z') },
    });

    const response = await service.getValuePreview(userId.toHexString(), now);

    expect(response.preview).not.toBeNull();
  });

  it('falls back to the account ObjectId time when createdAt is missing', async () => {
    const recentId = Types.ObjectId.createFromTime(
      Math.floor((now.getTime() - 10 * DAY_MS) / 1000),
    );
    const { service } = makeService({
      user: { _id: recentId, market: 'TH' },
    });

    await expect(
      service.getValuePreview(recentId.toHexString(), now),
    ).resolves.toEqual({ preview: null });
  });

  it.each([
    ['a malformed id', 'not-an-object-id', undefined],
    ['an unknown account', userId.toHexString(), null],
    [
      'a disabled account',
      userId.toHexString(),
      { _id: userId, disabled: true, market: 'TH' },
    ],
    [
      'an account pending deletion',
      userId.toHexString(),
      { _id: userId, deletion_requested_at: now, market: 'TH' },
    ],
    [
      'an anonymized account',
      userId.toHexString(),
      { _id: userId, anonymized_at: now, market: 'TH' },
    ],
  ])('refuses %s', async (_label, id, user) => {
    const { service, withdrawModel } = makeService(
      user === undefined ? {} : { user },
    );

    await expect(service.getValuePreview(id, now)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(withdrawModel.find).not.toHaveBeenCalled();
  });

  it('serves a repeat request from the 24h per-user cache and recomputes after it expires', async () => {
    const { pointModel, service, withdrawModel } = makeService();
    const id = userId.toHexString();

    const first = await service.getValuePreview(id, now);
    const withinDay = await service.getValuePreview(
      id,
      new Date(now.getTime() + DAY_MS - 1),
    );
    expect(withinDay).toEqual(first);
    expect(withdrawModel.find).toHaveBeenCalledTimes(1);
    expect(pointModel.find).toHaveBeenCalledTimes(1);

    await service.getValuePreview(id, new Date(now.getTime() + DAY_MS));
    expect(withdrawModel.find).toHaveBeenCalledTimes(2);
    expect(pointModel.find).toHaveBeenCalledTimes(2);
  });

  it('still re-checks the account on a cache hit, so a disabled account is refused at once', async () => {
    const { service, userModel } = makeService();
    const id = userId.toHexString();
    await service.getValuePreview(id, now);

    userModel.findById.mockReturnValueOnce(
      query({ _id: userId, disabled: true, market: 'TH' }),
    );

    await expect(service.getValuePreview(id, now)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('caches the no-card answer too', async () => {
    const { service, withdrawModel } = makeService({
      points: [],
      withdrawals: [],
    });
    const id = userId.toHexString();

    await expect(service.getValuePreview(id, now)).resolves.toEqual({
      preview: null,
    });
    await service.getValuePreview(id, now);

    expect(withdrawModel.find).toHaveBeenCalledTimes(1);
  });

  it('keeps each member cache separate', async () => {
    const { service, userModel, withdrawModel } = makeService();
    userModel.findById.mockImplementation((id: Types.ObjectId) =>
      query({
        _id: id,
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        market: 'TH',
      }),
    );

    await service.getValuePreview(userId.toHexString(), now);
    await service.getValuePreview(otherUserId.toHexString(), now);

    expect(withdrawModel.find).toHaveBeenCalledTimes(2);
    expect(withdrawModel.find.mock.calls[1][0]).toMatchObject({
      user_id: otherUserId,
    });
  });

  it('shares one computation between concurrent requests from the same member', async () => {
    const { service, withdrawModel } = makeService();
    const id = userId.toHexString();

    const [first, second] = await Promise.all([
      service.getValuePreview(id, now),
      service.getValuePreview(id, now),
    ]);

    expect(second).toEqual(first);
    expect(withdrawModel.find).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed read, so the next request retries', async () => {
    const { service, withdrawModel } = makeService();
    const id = userId.toHexString();
    withdrawModel.find.mockReturnValueOnce(
      query([], new Error('mongo unavailable')),
    );

    await expect(service.getValuePreview(id, now)).rejects.toThrow(
      'mongo unavailable',
    );
    const retried = await service.getValuePreview(id, now);

    expect(retried.preview).not.toBeNull();
    expect(withdrawModel.find).toHaveBeenCalledTimes(2);
  });
});
