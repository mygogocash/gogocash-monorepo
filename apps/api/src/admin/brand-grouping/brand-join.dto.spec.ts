import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import {
  ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_PICKS_MAX,
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
} from '@gogocash/contracts';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { BrandJoinDto } from './brand-join.dto';

const BRAND = '65f0c0c0c0c0c0c0c0c0c0c0';
const BODY = {
  partner: 'involve',
  campaign_id: '7208',
  picks: [
    { country: 'TH', brand_id: BRAND },
    { country: 'SG', brand_id: BRAND },
  ],
  request_id: 'join-12345678',
};

describe('BrandJoinDto (#5486 slice C, global validation pipe)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata: ArgumentMetadata = { type: 'body', metatype: BrandJoinDto };
  const transform = (body: unknown) => pipe.transform(body, metadata);
  async function messages(body: unknown): Promise<string[]> {
    try {
      await transform(body);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return (
        (error as BadRequestException).getResponse() as { message: string[] }
      ).message;
    }
    throw new Error('expected a 400');
  }

  it('accepts the campaign, one pick per country and a request id', async () => {
    await expect(transform(BODY)).resolves.toEqual(BODY);
  });

  it('refuses Impact and an unknown partner', async () => {
    for (const partner of ['impact', 'manual', undefined]) {
      expect(await messages({ ...BODY, partner })).toEqual([
        'partner must be one of the following values: involve, accesstrade, optimise',
      ]);
    }
  });

  it('refuses a campaign id that is not the digits Find returns', async () => {
    for (const campaign_id of ['', 'abc', '-1', 7208, undefined]) {
      expect(await messages({ ...BODY, campaign_id })).toEqual([
        ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
      ]);
    }
  });

  it('refuses no picks, too many, and a country picked twice', async () => {
    expect(await messages({ ...BODY, picks: [] })).toEqual([
      'picks must contain at least 1 elements',
    ]);
    expect(
      await messages({
        ...BODY,
        picks: Array.from(
          { length: ADMIN_V2_BRAND_JOIN_PICKS_MAX + 1 },
          (_, i) => ({
            country: String.fromCharCode(65 + (i % 26)) + 'A',
            brand_id: BRAND,
          }),
        ),
      }),
    ).toContain(
      `picks must contain no more than ${ADMIN_V2_BRAND_JOIN_PICKS_MAX} elements`,
    );
    expect(
      await messages({
        ...BODY,
        picks: [
          { country: 'TH', brand_id: BRAND },
          { country: 'TH', brand_id: BRAND },
        ],
      }),
    ).toEqual([ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE]);
    expect(await messages({ ...BODY, picks: 'TH' })).toContain(
      'picks must be an array',
    );
  });

  it('refuses a pick whose country is not an ISO-2 code or whose brand is not an id', async () => {
    for (const country of ['th', 'Thailand', 'THA', 7, undefined]) {
      expect(
        await messages({ ...BODY, picks: [{ country, brand_id: BRAND }] }),
      ).toEqual([`picks.0.${ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE}`]);
    }
    for (const brand_id of ['new', '', 'shopee', 5, undefined]) {
      expect(
        await messages({ ...BODY, picks: [{ country: 'TH', brand_id }] }),
      ).toEqual(['picks.0.brand_id must be a mongodb id']);
    }
  });

  it('refuses any other key, in the body or in a pick', async () => {
    expect(await messages({ ...BODY, brand_name: 'Shopee' })).toEqual([
      'property brand_name should not exist',
    ]);
    expect(
      await messages({
        ...BODY,
        picks: [{ country: 'TH', brand_id: BRAND, logo: 'x' }],
      }),
    ).toEqual(['picks.0.property logo should not exist']);
  });

  it('refuses a request id that is too short, too long or has other characters', async () => {
    for (const request_id of ['short', 'x'.repeat(65), 'join 12345678', 1234]) {
      expect(await messages({ ...BODY, request_id })).toEqual([
        ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
      ]);
    }
  });
});
