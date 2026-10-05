import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  AD_REWARD_ACTION,
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  describeRewardedAdsPermitIssuance,
  isRewardedAdsPermitIssuancePaused,
} from './rewarded-ads-enabled';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';

const USER_ID = '64b000000000000000000001';
const OTHER_USER = '64b000000000000000000002';
const NOW = new Date('2026-09-02T10:00:00.000Z'); // Bangkok 17:00 on 2026-09-02
const DAY_KEY = '2026-09-02';

function makeQuery(result: unknown) {
  const q: Record<string, jest.Mock> = {};
  q.exec = jest.fn().mockResolvedValue(result);
  q.session = jest.fn(() => q);
  (q as unknown as { then: unknown }).then = (
    resolve: (v: unknown) => unknown,
  ) => Promise.resolve(result).then(resolve);
  return q;
}

function buildService(overrides?: {
  permit?: Partial<{
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    create: jest.Mock;
    countDocuments: jest.Mock;
    updateMany: jest.Mock;
  }>;
  points?: { addPointsToUser: jest.Mock };
  verify?: jest.Mock;
}) {
  const permitModel = {
    findOne: jest.fn().mockReturnValue(makeQuery(null)),
    findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
    create: jest.fn().mockResolvedValue([{ permit_id: 'permit-new' }]),
    countDocuments: jest.fn().mockResolvedValue(0),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    ...overrides?.permit,
  };
  const pointService = overrides?.points ?? {
    addPointsToUser: jest.fn().mockResolvedValue({
      action: AD_REWARD_ACTION,
      type: 'add',
      point: 1,
    }),
  };
  const dailyCheckin = {
    todayBoostQuote: jest.fn().mockResolvedValue(null),
  };
  const service = new RewardedAdsService(
    permitModel as never,
    pointService as never,
    {
      verify: overrides?.verify ?? jest.fn(),
    } as never,
    dailyCheckin as never,
  );
  return { service, permitModel, pointService };
}

describe('RewardedAdsService', () => {
  const previous = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    process.env.REWARDED_ADS_ENABLED = '1';
  });

  beforeEach(() => {
    process.env.REWARDED_ADS_ENABLED = '1';
    delete process.env.REWARDED_ADS_POINTS;
    delete process.env.REWARDED_ADS_DAILY_CAP;
  });

  it('issues a daily_bonus permit and reports remaining slots', async () => {
    const { service, permitModel } = buildService();
    const result = await service.issuePermit(
      USER_ID,
      AD_REWARD_PLACEMENT_DAILY_BONUS,
      NOW,
    );
    expect(result.permitId).toEqual(expect.any(String));
    expect(result.remainingToday).toBe(4);
    expect(new Date(result.expiresAt).getTime()).toBe(
      NOW.getTime() + 15 * 60 * 1000,
    );
    expect(permitModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          user_id: new Types.ObjectId(USER_ID),
          placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
          status: 'issued',
          day_key: DAY_KEY,
        }),
      ],
      expect.anything(),
    );
  });

  it('returns the outstanding unexpired permit instead of minting a second nonce', async () => {
    const existing = {
      permit_id: 'existing-permit',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const { service, permitModel } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(existing)),
      },
    });
    const result = await service.issuePermit(
      USER_ID,
      AD_REWARD_PLACEMENT_DAILY_BONUS,
      NOW,
    );
    expect(result.permitId).toBe('existing-permit');
    expect(permitModel.create).not.toHaveBeenCalled();
  });

  it('expires a stale issued permit so the unique-issued index does not block the next nonce', async () => {
    const { service, permitModel } = buildService({
      permit: {
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    });
    await service.issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW);
    expect(permitModel.updateMany).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(USER_ID),
        status: 'issued',
        expires_at: { $lte: NOW },
      },
      { $set: { status: 'expired' } },
    );
    expect(permitModel.create).toHaveBeenCalled();
  });

  it('refuses a permit when the Bangkok day is already at cap', async () => {
    const { service, permitModel } = buildService({
      permit: {
        countDocuments: jest.fn().mockResolvedValue(5),
      },
    });
    await expect(
      service.issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
    try {
      await service.issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW);
    } catch (error) {
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'REWARDED_ADS_DAILY_CAP',
      });
    }
    expect(permitModel.create).not.toHaveBeenCalled();
  });

  it('mints ad_reward via addPointsToUser with ssv:{transaction_id}', async () => {
    const permit = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(USER_ID),
      placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
      status: 'issued',
      day_key: DAY_KEY,
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: '18fa792de1bca816048293fc71035638',
      user_id: USER_ID,
    });
    const { service, pointService, permitModel } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(permit)),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(makeQuery({ ...permit, status: 'consumed' })),
      },
      verify,
    });

    const result = await service.handleSsv({
      queryString: 'signed',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, minted: true });
    expect(pointService.addPointsToUser).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:18fa792de1bca816048293fc71035638',
      'ad_reward',
    );
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        permit_id: 'permit-1',
        status: 'issued',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'consumed',
          ssv_transaction_id: '18fa792de1bca816048293fc71035638',
        }),
      }),
      expect.anything(),
    );
  });

  it('replays the same transaction_id as 200 with one ledger write attempt', async () => {
    const consumed = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(USER_ID),
      status: 'consumed',
      ssv_transaction_id: 'tx-1',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: 'tx-1',
      user_id: USER_ID,
    });
    const { service, pointService } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(consumed)),
      },
      verify,
    });
    const result = await service.handleSsv({
      queryString: 'signed',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, minted: true, replay: true });
    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
    expect(pointService.addPointsToUser).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:tx-1',
      'ad_reward',
    );
  });

  it('returns 200 without minting when the daily cap is already consumed', async () => {
    const permit = {
      permit_id: 'permit-late',
      user_id: new Types.ObjectId(USER_ID),
      status: 'issued',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-late',
      transaction_id: 'tx-late',
      user_id: USER_ID,
    });
    const { service, pointService, permitModel } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(permit)),
        countDocuments: jest.fn().mockResolvedValue(5),
      },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).resolves.toEqual({ ok: true, minted: false, reason: 'daily_cap' });
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
    expect(permitModel.updateMany).toHaveBeenCalledWith(
      { permit_id: 'permit-late', status: 'issued' },
      { $set: { status: 'expired' } },
    );
  });

  it('refuses a permit/user mismatch without minting', async () => {
    const permit = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(OTHER_USER),
      status: 'issued',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: 'tx-1',
      user_id: USER_ID,
    });
    const { service, pointService } = buildService({
      permit: { findOne: jest.fn().mockReturnValue(makeQuery(permit)) },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).rejects.toBeInstanceOf(RewardedAdsSsvError);
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('replays mint when a concurrent SSV of the same transaction lost the consume CAS', async () => {
    const permit = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(USER_ID),
      status: 'issued',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const consumed = {
      ...permit,
      status: 'consumed' as const,
      ssv_transaction_id: 'tx-1',
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: 'tx-1',
      user_id: USER_ID,
    });
    const { service, pointService } = buildService({
      permit: {
        findOne: jest
          .fn()
          .mockReturnValueOnce(makeQuery(permit))
          .mockReturnValueOnce(makeQuery(consumed)),
        findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
      },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).resolves.toEqual({ ok: true, minted: true, replay: true });
    expect(pointService.addPointsToUser).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:tx-1',
      'ad_reward',
    );
  });

  it('lets the first concurrent consume win and does not mint twice', async () => {
    const permit = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(USER_ID),
      status: 'issued',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: 'tx-other',
      user_id: USER_ID,
    });
    const { service, pointService } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(permit)),
        findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
      },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).resolves.toEqual({ ok: true, minted: false, reason: 'permit_consumed' });
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('surfaces Point idempotency conflicts instead of double-crediting', async () => {
    const permit = {
      permit_id: 'permit-1',
      user_id: new Types.ObjectId(USER_ID),
      status: 'issued',
      expires_at: new Date(NOW.getTime() + 60_000),
    };
    const verify = jest.fn().mockReturnValue({
      custom_data: 'permit-1',
      transaction_id: 'tx-1',
      user_id: USER_ID,
    });
    const { service } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(permit)),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(makeQuery({ ...permit, status: 'consumed' })),
      },
      points: {
        addPointsToUser: jest
          .fn()
          .mockRejectedValue(
            new ConflictException('bound to a different effect'),
          ),
      },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe('permit issuance pause, the cutover issue-vs-redeem gate (#3011)', () => {
    const PAUSE_ENV = 'REWARDED_ADS_PERMIT_ISSUANCE_PAUSED';
    const MAINTENANCE_SENTENCE =
      'GoGoCash is having a short maintenance break. Please try again in a few minutes.';

    function issuedPermit() {
      return {
        permit_id: 'permit-before-pause',
        user_id: new Types.ObjectId(USER_ID),
        placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
        status: 'issued',
        day_key: DAY_KEY,
        expires_at: new Date(NOW.getTime() + 60_000),
      };
    }

    it.each([
      AD_REWARD_PLACEMENT_DAILY_BONUS,
      AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
    ])(
      'refuses a %s permit with the 503 MAINTENANCE contract and touches no permit',
      async (placement) => {
        process.env[PAUSE_ENV] = '1';
        delete process.env.MAINTENANCE_RETRY_AFTER_SECONDS;
        const { service, permitModel } = buildService();

        const error = await service.issuePermit(USER_ID, placement, NOW).then(
          () => null,
          (thrown: unknown) => thrown,
        );

        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(503);
        expect((error as HttpException).getResponse()).toEqual({
          code: 'MAINTENANCE',
          message: MAINTENANCE_SENTENCE,
          retry_after_seconds: 300,
        });
        expect(permitModel.findOne).not.toHaveBeenCalled();
        expect(permitModel.countDocuments).not.toHaveBeenCalled();
        expect(permitModel.updateMany).not.toHaveBeenCalled();
        expect(permitModel.create).not.toHaveBeenCalled();
      },
    );

    it('carries the maintenance window retry_after_seconds', async () => {
      process.env[PAUSE_ENV] = '1';
      process.env.MAINTENANCE_RETRY_AFTER_SECONDS = '900';
      const { service } = buildService();

      const error = await service
        .issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW)
        .then(
          () => null,
          (thrown: unknown) => thrown,
        );

      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'MAINTENANCE',
        retry_after_seconds: 900,
      });
    });

    it('still redeems a permit issued before the pause within its TTL', async () => {
      process.env[PAUSE_ENV] = '1';
      const permit = issuedPermit();
      const { service, pointService } = buildService({
        permit: {
          findOne: jest.fn().mockReturnValue(makeQuery(permit)),
          findOneAndUpdate: jest
            .fn()
            .mockReturnValue(makeQuery({ ...permit, status: 'consumed' })),
        },
        verify: jest.fn().mockReturnValue({
          custom_data: 'permit-before-pause',
          transaction_id: 'tx-paused',
          user_id: USER_ID,
        }),
      });

      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(pointService.addPointsToUser).toHaveBeenCalledWith(
        USER_ID,
        1,
        0,
        AD_REWARD_ACTION,
        'ssv:tx-paused',
        'ad_reward',
      );
    });

    it.each([undefined, '', '0', 'true', ' 1', 'yes'])(
      'keeps issuing exactly as before when the switch is %p',
      async (value) => {
        if (value === undefined) delete process.env[PAUSE_ENV];
        else process.env[PAUSE_ENV] = value;
        const { service, permitModel } = buildService();

        const result = await service.issuePermit(
          USER_ID,
          AD_REWARD_PLACEMENT_DAILY_BONUS,
          NOW,
        );

        expect(result.remainingToday).toBe(4);
        expect(permitModel.create).toHaveBeenCalledTimes(1);
      },
    );

    it('states the switch in one boot line, never echoing a raw value', () => {
      expect(describeRewardedAdsPermitIssuance({})).toBe(
        'rewarded-ads permit-issuance=open config=unset',
      );
      expect(describeRewardedAdsPermitIssuance({ [PAUSE_ENV]: '1' })).toBe(
        'rewarded-ads permit-issuance=paused config=1',
      );
      expect(
        describeRewardedAdsPermitIssuance({ [PAUSE_ENV]: 'raw-typo-value' }),
      ).toBe('rewarded-ads permit-issuance=open config=other');
    });

    it('is set by the committed freeze manifest at T-15 on the API, the only service that serves the permit route', () => {
      const manifest = JSON.parse(
        readFileSync(
          resolve(__dirname, '../../../../docs/migration/freeze-manifest.json'),
          'utf8',
        ),
      ) as {
        t_minus_15_settings?: {
          env: Record<string, string>;
          services: { service: string; apply_env: boolean }[];
        };
      };

      expect(manifest.t_minus_15_settings?.env).toEqual(
        expect.objectContaining({ [PAUSE_ENV]: '1' }),
      );
      // The manifest's value must be one the runtime gate reads as paused.
      expect(
        isRewardedAdsPermitIssuancePaused(manifest.t_minus_15_settings.env),
      ).toBe(true);
      expect(manifest.t_minus_15_settings?.services).toEqual([
        { service: 'gogocash-api', apply_env: true, stopped: false },
      ]);
    });
  });
});
