import {
  BadRequestException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';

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
    );
  });

  it('sends Retry-After with a paused-issuance MAINTENANCE refusal, equal to its retry_after_seconds (#3011)', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    const refusal = new HttpException(
      {
        code: 'MAINTENANCE',
        message: 'maintenance',
        retry_after_seconds: 900,
      },
      503,
    );
    issuePermit.mockRejectedValue(refusal);
    const res = { setHeader: jest.fn() };

    await expect(
      controller.issuePermit(
        { user: { sub: 'user-1' } },
        { placementId: AD_REWARD_PLACEMENT_DAILY_BONUS },
        res,
      ),
    ).rejects.toBe(refusal);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '900');
  });

  it('sends no Retry-After for any other permit refusal', async () => {
    process.env.REWARDED_ADS_ENABLED = '1';
    issuePermit.mockRejectedValue(
      new HttpException({ code: 'REWARDED_ADS_DAILY_CAP' }, 403),
    );
    const res = { setHeader: jest.fn() };

    await expect(
      controller.issuePermit(
        { user: { sub: 'user-1' } },
        { placementId: AD_REWARD_PLACEMENT_DAILY_BONUS },
        res,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(res.setHeader).not.toHaveBeenCalled();
  });
});
