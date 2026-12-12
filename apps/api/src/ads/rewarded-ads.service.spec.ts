import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  AD_REWARD_ACTION,
  AD_REWARD_PLACEMENT_DAILY_BONUS,
} from './rewarded-ads-enabled';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';

const USER_ID = '64b000000000000000000001';
/**
 * The callback refuses a closed member, as the sweep does (founder, 12 Dec
 * 2026), and hands the locked write its permit's record (#9095 follow-up).
 */
const CALLBACK_REFUSALS = { closed: true, record: expect.anything() };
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
    updateOne: jest.Mock;
  }>;
  points?: {
    addPointsUnderMemberLock: jest.Mock;
    netPointsForAction?: jest.Mock;
  };
  verify?: jest.Mock;
}) {
  const permitModel = {
    findOne: jest.fn().mockReturnValue(makeQuery(null)),
    findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
    create: jest.fn().mockResolvedValue([{ permit_id: 'permit-new' }]),
    countDocuments: jest.fn().mockResolvedValue(0),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    updateOne: jest.fn().mockReturnValue(makeQuery({ matchedCount: 1 })),
    ...overrides?.permit,
  };
  const pointService = overrides?.points ?? {
    addPointsUnderMemberLock: jest.fn().mockResolvedValue('inserted'),
    netPointsForAction: jest.fn().mockResolvedValue(0),
  };
  const service = new RewardedAdsService(
    new MongoRewardedAdPermitAdapter(permitModel as never),
    pointService as never,
    {
      verify: overrides?.verify ?? jest.fn(),
    } as never,
    // The double has its own suites (rewarded-ads-double*.spec.ts); the
    // daily-bonus paths here must never reach it.
    {
      resolve: jest.fn(() => {
        throw new Error('daily bonus must not resolve a double');
      }),
      listOffers: jest.fn(),
    } as never,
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
      placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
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

  describe('a permit insert the one-issued-permit fence refuses (#6395 Part 5)', () => {
    const duplicateKey = () =>
      Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
    /** No live permit before the insert; `raced` after it. */
    const racedTo = (raced: unknown) =>
      jest
        .fn()
        .mockReturnValueOnce(makeQuery(null))
        .mockReturnValueOnce(makeQuery(raced));

    it('answers the permit that won the race when it is the same request', async () => {
      const { service, permitModel } = buildService({
        permit: {
          findOne: racedTo({
            permit_id: 'winner',
            placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
            expires_at: new Date(NOW.getTime() + 60_000),
          }),
          create: jest.fn().mockRejectedValue(duplicateKey()),
        },
      });
      await expect(
        service.issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW),
      ).resolves.toMatchObject({ permitId: 'winner', remainingToday: 4 });
      expect(permitModel.create).toHaveBeenCalledTimes(1);
    });

    it('answers 409 REWARDED_ADS_PERMIT_BUSY when the winner is another request', async () => {
      const { service } = buildService({
        permit: {
          findOne: racedTo({
            permit_id: 'winner',
            placement_id: 'double_reward',
            grant_key: 'daily_checkin:x:2026-09-02',
            expires_at: new Date(NOW.getTime() + 60_000),
          }),
          create: jest.fn().mockRejectedValue(duplicateKey()),
        },
      });
      const refusal = service.issuePermit(
        USER_ID,
        AD_REWARD_PLACEMENT_DAILY_BONUS,
        NOW,
      );
      await expect(refusal).rejects.toBeInstanceOf(ConflictException);
      await expect(refusal).rejects.toMatchObject({
        response: { code: 'REWARDED_ADS_PERMIT_BUSY' },
      });
    });

    it('is an unanswered server error, never a 4xx, when no live permit is left after the race', async () => {
      const { service, permitModel } = buildService({
        permit: {
          findOne: racedTo(null),
          create: jest.fn().mockRejectedValue(duplicateKey()),
        },
      });
      const failure = service.issuePermit(
        USER_ID,
        AD_REWARD_PLACEMENT_DAILY_BONUS,
        NOW,
      );
      await expect(failure).rejects.toThrow(
        'rewarded_ads_permit_refused_without_live_permit',
      );
      await expect(failure).rejects.not.toBeInstanceOf(HttpException);
      expect(permitModel.create).toHaveBeenCalledTimes(1);
      expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('lets any other insert failure through unchanged', async () => {
      const broken = new Error('connection reset');
      const { service } = buildService({
        permit: { create: jest.fn().mockRejectedValue(broken) },
      });
      await expect(
        service.issuePermit(USER_ID, AD_REWARD_PLACEMENT_DAILY_BONUS, NOW),
      ).rejects.toBe(broken);
    });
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

  it('mints ad_reward under the member lock with ssv:{transaction_id}', async () => {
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
    expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:18fa792de1bca816048293fc71035638',
      CALLBACK_REFUSALS,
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
          reward_points: 1,
        }),
      }),
      expect.anything(),
    );
    // C1: once the points are written, the permit is marked settled, with
    // updatedAt (the member's last grant time) left as the consume time.
    expect(permitModel.updateOne).toHaveBeenCalledWith(
      { permit_id: 'permit-1', status: 'consumed', points_settled_at: null },
      { $set: { points_settled_at: NOW } },
      { timestamps: false },
    );
    expect(permitModel.updateOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      pointService.addPointsUnderMemberLock.mock.invocationCallOrder[0],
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
    expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledTimes(1);
    expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:tx-1',
      CALLBACK_REFUSALS,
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
    expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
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
    expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
  });

  it('refuses a Google-signed callback from an ad unit that is not ours, once the allowlist is set', async () => {
    // SSV proves Google signed the callback, not that the ad was OURS: any
    // AdMob publisher's app can send a signed callback carrying our permit.
    const previous = process.env.ADMOB_REWARDED_AD_UNIT_IDS;
    process.env.ADMOB_REWARDED_AD_UNIT_IDS =
      'ca-app-pub-1111/2222, ca-app-pub-1111/3333';
    try {
      const permit = {
        permit_id: 'permit-1',
        user_id: new Types.ObjectId(USER_ID),
        status: 'issued',
        expires_at: new Date(NOW.getTime() + 60_000),
      };
      const verify = jest.fn().mockReturnValue({
        custom_data: 'permit-1',
        transaction_id: 'tx-foreign',
        user_id: USER_ID,
        ad_unit: 'ca-app-pub-9999/0000',
      });
      const { service, pointService } = buildService({
        permit: { findOne: jest.fn().mockReturnValue(makeQuery(permit)) },
        verify,
      });
      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).rejects.toBeInstanceOf(RewardedAdsSsvError);
      expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.ADMOB_REWARDED_AD_UNIT_IDS;
      else process.env.ADMOB_REWARDED_AD_UNIT_IDS = previous;
    }
  });

  describe('the ad-unit allowlist against what AdMob really sends', () => {
    // AdMob's SSV callback names the unit by its bare numeric id
    // (`ad_unit=2747237135` in developers.google.com/admob/ios/ssv), while the
    // console, the app and this allowlist's own docs use the full
    // `ca-app-pub-<publisher>/<unit>` form. These are the public store units
    // from knowledge/rewards/rewarded-ads.md.
    const IOS_UNIT = 'ca-app-pub-5764948750549562/9016380623';
    const ANDROID_UNIT = 'ca-app-pub-5764948750549562/6198877100';

    function mintableCallback(adUnit: string) {
      const permit = {
        permit_id: 'permit-1',
        user_id: new Types.ObjectId(USER_ID),
        placement_id: AD_REWARD_PLACEMENT_DAILY_BONUS,
        status: 'issued',
        day_key: DAY_KEY,
        expires_at: new Date(NOW.getTime() + 60_000),
      };
      return buildService({
        permit: {
          findOne: jest.fn().mockReturnValue(makeQuery(permit)),
          findOneAndUpdate: jest
            .fn()
            .mockReturnValue(makeQuery({ ...permit, status: 'consumed' })),
        },
        verify: jest.fn().mockReturnValue({
          custom_data: 'permit-1',
          transaction_id: 'tx-real-shape',
          user_id: USER_ID,
          ad_unit: adUnit,
        }),
      });
    }

    it('mints a callback whose ad_unit is the bare unit id when the allowlist lists the full ca-app-pub ids', async () => {
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = `${IOS_UNIT}, ${ANDROID_UNIT}`;
      const { service, pointService } = mintableCallback('9016380623');

      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledWith(
        USER_ID,
        1,
        0,
        AD_REWARD_ACTION,
        'ssv:tx-real-shape',
        CALLBACK_REFUSALS,
      );
    });

    it('mints when the allowlist lists the bare unit ids', async () => {
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = '9016380623,6198877100';
      const { service, pointService } = mintableCallback('6198877100');

      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledTimes(1);
    });

    it('still refuses a bare unit id that is not ours, under its own code', async () => {
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = `${IOS_UNIT}, ${ANDROID_UNIT}`;
      const { service, pointService } = mintableCallback('2747237135');

      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).rejects.toMatchObject({
        name: 'RewardedAdsSsvError',
        code: 'foreign_ad_unit',
      });
      expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
    });

    it('refuses a callback with no ad_unit once the allowlist is set', async () => {
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = IOS_UNIT;
      const { service, pointService } = mintableCallback('');

      await expect(
        service.handleSsv({ queryString: 'signed', now: NOW }),
      ).rejects.toBeInstanceOf(RewardedAdsSsvError);
      expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
    });
  });

  it('answers a signed callback with no permit with 200 and no mint (the console Verify URL check)', async () => {
    // Google expects 200 and retries anything else; a callback without a
    // permit can never mint, so a retry cannot help.
    process.env.ADMOB_REWARDED_AD_UNIT_IDS = 'ca-app-pub-1111/2222';
    const findOne = jest.fn();
    const { service, pointService } = buildService({
      permit: { findOne },
      verify: jest
        .fn()
        .mockRejectedValue(
          new RewardedAdsSsvError(
            'no_permit',
            'SSV callback carries no permit.',
          ),
        ),
    });

    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).resolves.toEqual({ ok: true, minted: false, reason: 'no_permit' });
    expect(findOne).not.toHaveBeenCalled();
    expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
  });

  it('still throws any other verification failure', async () => {
    const { service, pointService } = buildService({
      verify: jest
        .fn()
        .mockRejectedValue(
          new RewardedAdsSsvError('invalid_signature', 'invalid signature'),
        ),
    });

    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).rejects.toMatchObject({ code: 'invalid_signature' });
    expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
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
          .mockReturnValueOnce(makeQuery(consumed))
          // The stored refusal read (#9095): none.
          .mockReturnValueOnce(makeQuery(consumed)),
        findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
      },
      verify,
    });
    await expect(
      service.handleSsv({ queryString: 'signed', now: NOW }),
    ).resolves.toEqual({ ok: true, minted: true, replay: true });
    expect(pointService.addPointsUnderMemberLock).toHaveBeenCalledWith(
      USER_ID,
      1,
      0,
      AD_REWARD_ACTION,
      'ssv:tx-1',
      CALLBACK_REFUSALS,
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
    expect(pointService.addPointsUnderMemberLock).not.toHaveBeenCalled();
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
    const { service, permitModel } = buildService({
      permit: {
        findOne: jest.fn().mockReturnValue(makeQuery(permit)),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(makeQuery({ ...permit, status: 'consumed' })),
      },
      points: {
        addPointsUnderMemberLock: jest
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
    // Never marked settled without its points written.
    expect(permitModel.updateOne).not.toHaveBeenCalled();
  });
});

describe('RewardedAdsService.getStatus', () => {
  const previous = { ...process.env };

  beforeEach(() => {
    process.env.REWARDED_ADS_ENABLED = '1';
    delete process.env.REWARDED_ADS_POINTS;
    delete process.env.REWARDED_ADS_DAILY_CAP;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  });

  /** No live permit and no earlier grant; `consumed` permits used today. */
  function permitsUsedToday(consumed: number) {
    const query = makeQuery(null);
    query.sort = jest.fn(() => query);
    return {
      findOne: jest.fn(() => query),
      countDocuments: jest.fn().mockResolvedValue(consumed),
    };
  }

  it("reports what one ad pays and the member's ad points so far", async () => {
    process.env.REWARDED_ADS_POINTS = '10';
    const netPointsForAction = jest.fn().mockResolvedValue(30);
    const { service } = buildService({
      permit: permitsUsedToday(2),
      points: { addPointsUnderMemberLock: jest.fn(), netPointsForAction },
    });

    await expect(service.getStatus(USER_ID, NOW)).resolves.toMatchObject({
      remainingToday: 3,
      dailyCap: 5,
      pointsPerAd: 10,
      earnedPoints: 30,
    });
    expect(netPointsForAction).toHaveBeenCalledTimes(1);
    expect(netPointsForAction).toHaveBeenCalledWith(USER_ID, AD_REWARD_ACTION);
  });

  it('reports one point per ad when REWARDED_ADS_POINTS is unset', async () => {
    const { service } = buildService({ permit: permitsUsedToday(0) });

    await expect(service.getStatus(USER_ID, NOW)).resolves.toMatchObject({
      remainingToday: 5,
      pointsPerAd: 1,
      earnedPoints: 0,
    });
  });

  it('still answers, with earnedPoints null, when the ledger read fails', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { service } = buildService({
      permit: permitsUsedToday(1),
      points: {
        addPointsUnderMemberLock: jest.fn(),
        netPointsForAction: jest
          .fn()
          .mockRejectedValue(new Error('read failed')),
      },
    });

    await expect(service.getStatus(USER_ID, NOW)).resolves.toMatchObject({
      remainingToday: 4,
      pointsPerAd: 1,
      earnedPoints: null,
    });
    expect(warn).toHaveBeenCalledWith(
      'rewarded_ads_earned_points_unavailable name=Error',
    );
  });

  it('names a timed-out ledger read by its class and Mongo code, never an id', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const timeout = Object.assign(new Error(`operation exceeded time limit`), {
      name: 'MongoServerError',
      code: 50,
    });
    const { service } = buildService({
      permit: permitsUsedToday(0),
      points: {
        addPointsUnderMemberLock: jest.fn(),
        netPointsForAction: jest.fn().mockRejectedValue(timeout),
      },
    });

    await expect(service.getStatus(USER_ID, NOW)).resolves.toMatchObject({
      earnedPoints: null,
    });
    expect(warn).toHaveBeenCalledWith(
      'rewarded_ads_earned_points_unavailable name=MongoServerError code=50',
    );
    expect(String(warn.mock.calls[0][0])).not.toContain(USER_ID);
  });
});
