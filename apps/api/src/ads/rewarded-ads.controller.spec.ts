import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';

import { RewardedAdsController } from './rewarded-ads.controller';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { AD_REWARD_PLACEMENT_DAILY_BONUS } from './rewarded-ads-enabled';

describe('RewardedAdsController', () => {
  const issuePermit = jest.fn();
  const getStatus = jest.fn();
  const handleSsv = jest.fn();
  const controller = new RewardedAdsController({
    issuePermit,
    getStatus,
    handleSsv,
  } as unknown as RewardedAdsService);

  afterEach(() => {
    delete process.env.REWARDED_ADS_ENABLED;
    issuePermit.mockReset();
    getStatus.mockReset();
    handleSsv.mockReset();
  });

  it('returns 404 on permit and status when REWARDED_ADS_ENABLED is not the literal 1', async () => {
    await expect(
      controller.issuePermit(
        { user: { sub: 'user-1' } },
        { placementId: AD_REWARD_PLACEMENT_DAILY_BONUS },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.status({ user: { sub: 'user-1' } }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(issuePermit).not.toHaveBeenCalled();
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('does not mint on SSV when the kill switch is off, and still returns 200', async () => {
    const result = await controller.ssvGet({
      originalUrl: '/ads/rewarded/ssv?transaction_id=tx&signature=sig&key_id=1',
    });
    expect(result).toEqual({ ok: true, minted: false, reason: 'disabled' });
    expect(handleSsv).not.toHaveBeenCalled();
  });

  it('maps an invalid SSV signature to 400 without minting', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    handleSsv.mockRejectedValue(
      new RewardedAdsSsvError('invalid_signature', 'invalid signature'),
    );
    await expect(
      controller.ssvPost({
        originalUrl: '/ads/rewarded/ssv?signature=bad&key_id=1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('logs why an SSV callback was refused, by code only', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      handleSsv.mockRejectedValue(
        new RewardedAdsSsvError(
          'foreign_ad_unit',
          'SSV callback ad unit is not one of ours.',
        ),
      );
      await expect(
        controller.ssvGet({
          originalUrl: '/ads/rewarded/ssv?ad_unit=1&signature=s&key_id=1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(warn).toHaveBeenCalledWith(
        'rewarded_ads_ssv_refused code=foreign_ad_unit',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('logs the field a refusal names, so a reward item name can be told apart, and never a value', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      handleSsv.mockRejectedValue(
        new RewardedAdsSsvError(
          'ambiguous_field',
          'SSV callback has a field that splits differently once decoded.',
          'reward_item',
        ),
      );
      await expect(
        controller.ssvGet({
          originalUrl:
            '/ads/rewarded/ssv?reward_item=a%3Db&signature=s&key_id=1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(warn).toHaveBeenCalledWith(
        'rewarded_ads_ssv_refused code=ambiguous_field field=reward_item',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('issues a permit when the fail-closed brake is on', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    issuePermit.mockResolvedValue({
      permitId: 'p1',
      remainingToday: 4,
      expiresAt: '2026-09-02T10:15:00.000Z',
    });
    await expect(
      controller.issuePermit(
        { user: { sub: 'user-1' } },
        { placementId: AD_REWARD_PLACEMENT_DAILY_BONUS },
      ),
    ).resolves.toEqual({
      permitId: 'p1',
      remainingToday: 4,
      expiresAt: '2026-09-02T10:15:00.000Z',
    });
    expect(issuePermit).toHaveBeenCalledWith(
      'user-1',
      AD_REWARD_PLACEMENT_DAILY_BONUS,
      expect.any(Date),
      undefined,
    );
  });

  describe('double reward', () => {
    afterEach(() => {
      delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
    });

    it.each(['double_reward', 'daily_checkin_boost'])(
      'answers a %s permit with 404 while REWARDED_ADS_DOUBLE_ENABLED is not the literal 1',
      async (placementId) => {
        process.env.REWARDED_ADS_ENABLED = '1';
        for (const value of [undefined, '0', 'true']) {
          if (value === undefined)
            delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
          else process.env.REWARDED_ADS_DOUBLE_ENABLED = value;
          await expect(
            controller.issuePermit(
              { user: { sub: 'user-1' } },
              { placementId, grant: { source: 'daily_checkin' } },
            ),
          ).rejects.toBeInstanceOf(NotFoundException);
        }
        expect(issuePermit).not.toHaveBeenCalled();
      },
    );

    it('still issues a daily_bonus permit while the double switch is off', async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      issuePermit.mockResolvedValue({ permitId: 'p1' });
      await controller.issuePermit(
        { user: { sub: 'user-1' } },
        { placementId: AD_REWARD_PLACEMENT_DAILY_BONUS },
      );
      expect(issuePermit).toHaveBeenCalledTimes(1);
    });

    it('hands the grant reference to the service when both switches are on', async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      issuePermit.mockResolvedValue({ permitId: 'p1', rewardPoints: 20 });
      const grant = {
        source: 'quest_task',
        questId: '65c000000000000000000003',
        taskKey: 'task_alpha',
      };
      await expect(
        controller.issuePermit(
          { user: { sub: 'user-1' } },
          { placementId: 'double_reward', grant },
        ),
      ).resolves.toEqual({ permitId: 'p1', rewardPoints: 20 });
      expect(issuePermit).toHaveBeenCalledWith(
        'user-1',
        'double_reward',
        expect.any(Date),
        grant,
      );
    });
  });
});
