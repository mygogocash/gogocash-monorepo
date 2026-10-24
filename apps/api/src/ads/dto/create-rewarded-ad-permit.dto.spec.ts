import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { CreateRewardedAdPermitDto } from './create-rewarded-ad-permit.dto';

const QUEST = '65c000000000000000000003';

describe('CreateRewardedAdPermitDto (global validation pipe)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: CreateRewardedAdPermitDto,
  };
  const transform = (body: unknown) => pipe.transform(body, metadata);

  it.each([
    [{ placementId: 'daily_bonus' }],
    [{ placementId: 'daily_checkin_boost' }],
    [{ placementId: 'double_reward', grant: { source: 'daily_checkin' } }],
    [
      {
        placementId: 'double_reward',
        grant: { source: 'quest_task', questId: QUEST, taskKey: 'task_alpha' },
      },
    ],
  ])('accepts %j', async (body) => {
    await expect(transform(body)).resolves.toMatchObject(body as object);
  });

  it.each([
    [{ placementId: 'jackpot' }],
    [{ placementId: 'double_reward', grant: { source: 'referral' } }],
    [
      {
        placementId: 'double_reward',
        grant: { source: 'quest_task', taskKey: 'task_alpha' },
      },
    ],
    [
      {
        placementId: 'double_reward',
        grant: { source: 'quest_task', questId: QUEST },
      },
    ],
    [
      {
        placementId: 'double_reward',
        grant: { source: 'quest_task', questId: QUEST, taskKey: 'task:alpha' },
      },
    ],
    [
      {
        placementId: 'double_reward',
        grant: { source: 'daily_checkin', points: 999 },
      },
    ],
    [{ placementId: 'double_reward', grant: 'daily_checkin' }],
    [{ placementId: 'daily_bonus', userId: 'someone-else' }],
  ])('rejects %j', async (body) => {
    await expect(transform(body)).rejects.toBeInstanceOf(BadRequestException);
  });
});
