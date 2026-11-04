import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import {
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_WEBSITES_MAX,
} from '@gogocash/contracts';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { BrandMatchDto } from './brand-match.dto';

describe('BrandMatchDto (#5486 slice B, global validation pipe)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata: ArgumentMetadata = { type: 'body', metatype: BrandMatchDto };
  const transform = (body: unknown) => pipe.transform(body, metadata);
  async function messages(body: unknown): Promise<string[]> {
    try {
      await transform(body);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as {
        message: string[];
      };
      return response.message;
    }
    throw new Error('expected a 400');
  }

  it('accepts the campaign alone (4B), and with a typed name and websites (4E, 4F)', async () => {
    await expect(
      transform({ partner: 'involve', campaign_id: '7208' }),
    ).resolves.toEqual({ partner: 'involve', campaign_id: '7208' });
    await expect(
      transform({
        partner: 'optimise',
        campaign_id: '1001',
        name: '  Shopee  ',
        websites: ['shopee.co.th', 'https://shopee.sg/'],
      }),
    ).resolves.toEqual({
      partner: 'optimise',
      campaign_id: '1001',
      name: 'Shopee',
      websites: ['shopee.co.th', 'https://shopee.sg/'],
    });
    await expect(
      transform({ partner: 'accesstrade', campaign_id: '9001', websites: [] }),
    ).resolves.toEqual({
      partner: 'accesstrade',
      campaign_id: '9001',
      websites: [],
    });
  });

  it('refuses Impact, an unknown partner and a missing one', async () => {
    for (const partner of ['impact', 'manual', undefined]) {
      expect(await messages({ partner, campaign_id: '1' })).toEqual([
        'partner must be one of the following values: involve, accesstrade, optimise',
      ]);
    }
  });

  it('refuses a campaign id that is not the digits Find returns, in one message', async () => {
    for (const campaign_id of [
      '',
      'abc',
      '12a',
      '-1',
      '1.5',
      '1234567890123456',
      7208,
      undefined,
    ]) {
      expect(await messages({ partner: 'involve', campaign_id })).toEqual([
        ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
      ]);
    }
  });

  it('lists every message in the order the pipe gives them', async () => {
    expect(
      await messages({
        partner: 'impact',
        campaign_id: 7208,
        name: 5,
        websites: 'x',
      }),
    ).toEqual([
      'partner must be one of the following values: involve, accesstrade, optimise',
      ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
      `name must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH} characters`,
      'name must be a string',
      `websites must contain no more than ${ADMIN_V2_BRAND_MATCH_WEBSITES_MAX} elements`,
      'websites must be an array',
    ]);
    expect(
      await messages({
        partner: 'involve',
        campaign_id: '1',
        websites: [7, 'x'],
        extra: true,
      }),
    ).toEqual([
      'property extra should not exist',
      `each value in websites must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH} characters`,
      'each value in websites must be a string',
    ]);
  });

  it('refuses an empty or blank name, and one longer than Create brand takes', async () => {
    for (const name of ['', '   ']) {
      expect(
        await messages({ partner: 'involve', campaign_id: '1', name }),
      ).toEqual(['name should not be empty']);
    }
    expect(
      await messages({
        partner: 'involve',
        campaign_id: '1',
        name: 'x'.repeat(ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH + 1),
      }),
    ).toEqual([
      `name must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH} characters`,
    ]);
    expect(
      await messages({ partner: 'involve', campaign_id: '1', name: 5 }),
    ).toContain('name must be a string');
  });

  it('refuses websites that are not a short list of strings', async () => {
    expect(
      await messages({
        partner: 'involve',
        campaign_id: '1',
        websites: 'shopee.co.th',
      }),
    ).toContain('websites must be an array');
    expect(
      await messages({
        partner: 'involve',
        campaign_id: '1',
        websites: Array.from(
          { length: ADMIN_V2_BRAND_MATCH_WEBSITES_MAX + 1 },
          (_, i) => `shop${i}.com`,
        ),
      }),
    ).toEqual([
      `websites must contain no more than ${ADMIN_V2_BRAND_MATCH_WEBSITES_MAX} elements`,
    ]);
    expect(
      await messages({ partner: 'involve', campaign_id: '1', websites: [7] }),
    ).toContain('each value in websites must be a string');
    expect(
      await messages({
        partner: 'involve',
        campaign_id: '1',
        websites: [
          `${'a'.repeat(ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH)}.com`,
        ],
      }),
    ).toEqual([
      `each value in websites must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH} characters`,
    ]);
  });

  it('refuses websites null in words (absent is the only way to leave them out)', async () => {
    expect(
      await messages({ partner: 'involve', campaign_id: '1', websites: null }),
    ).toEqual([
      `each value in websites must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH} characters`,
      'each value in websites must be a string',
      `websites must contain no more than ${ADMIN_V2_BRAND_MATCH_WEBSITES_MAX} elements`,
      'websites must be an array',
    ]);
  });

  it('refuses any other key', async () => {
    expect(
      await messages({ partner: 'involve', campaign_id: '1', link: 'x' }),
    ).toEqual(['property link should not exist']);
  });
});
