import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateRewardedAdPermitDto } from './create-rewarded-ad-permit.dto';

/**
 * `POST /ads/rewarded/permit` accepts exactly the known placements: the legacy
 * `daily_bonus` and the Daily Rewards `daily_checkin_boost`. Unknown fields
 * are refused by the global pipe (`forbidNonWhitelisted`).
 */
const errorsFor = (plain: Record<string, unknown>) =>
  validate(plainToInstance(CreateRewardedAdPermitDto, plain));

describe('CreateRewardedAdPermitDto', () => {
  it.each(['daily_bonus', 'daily_checkin_boost'])(
    'accepts the %s placement',
    async (placementId) => {
      await expect(errorsFor({ placementId })).resolves.toHaveLength(0);
    },
  );

  it.each([
    ['an unknown placement', 'daily_checkin'],
    ['a case variant', 'DAILY_CHECKIN_BOOST'],
    ['a number', 1],
    ['a missing value', undefined],
  ])('refuses %s', async (_label, placementId) => {
    const errors = await errorsFor({ placementId });
    expect(errors.map((error) => error.property)).toEqual(['placementId']);
  });
});
