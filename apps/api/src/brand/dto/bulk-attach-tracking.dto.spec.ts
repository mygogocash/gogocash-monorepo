import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { BulkAttachTrackingDto } from './bulk-attach-tracking.dto';

/**
 * Out-of-range commission cells must not 400 the whole CSV batch at the
 * ValidationPipe — bounds live in classifyBulkImpactRows (per-row invalid).
 */
describe('BulkAttachTrackingDto commission bounds', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: BulkAttachTrackingDto,
    data: '',
  };

  it('accepts out-of-range default_rate / max_rate through the global pipe', async () => {
    const transformed = (await pipe.transform(
      {
        rows: [
          {
            brand_name: 'BadPercent',
            campaign_id: 1,
            tracking_link: 'https://x.sjv.io/c/6999675/1/1',
            commission_type: 'percent',
            default_rate: -5,
            max_rate: 150,
          },
          {
            brand_name: 'OkBrand',
            campaign_id: 2,
            tracking_link: 'https://y.sjv.io/c/6999675/2/2',
            commission_type: 'percent',
            default_rate: 10,
          },
        ],
      },
      metadata,
    )) as BulkAttachTrackingDto;

    expect(transformed.rows).toHaveLength(2);
    expect(transformed.rows[0]).toMatchObject({
      brand_name: 'BadPercent',
      default_rate: -5,
      max_rate: 150,
      commission_type: 'percent',
    });
    expect(transformed.rows[1]).toMatchObject({
      brand_name: 'OkBrand',
      default_rate: 10,
    });
  });

  it('still accepts unknown commission_type strings (service classifies per-row)', async () => {
    const dto = plainToInstance(BulkAttachTrackingDto, {
      rows: [
        {
          brand_name: 'Weird',
          campaign_id: 1,
          tracking_link: 'https://x.sjv.io/c/6999675/1/1',
          commission_type: 'cpa',
          default_rate: 5,
        },
      ],
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });
});
