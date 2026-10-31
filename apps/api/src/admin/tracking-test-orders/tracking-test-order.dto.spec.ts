import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateTrackingTestOrderDto,
  UpdateTrackingTestOrderResultDto,
} from './dto/tracking-test-order.dto';

const VALID = {
  tested_at: '2026-10-27T03:30:00.000Z',
  platform: 'ios',
  app_version: '1.0.12 (49)',
  shop_name: 'Lazada TH',
};

async function errorsOf(cls: new () => object, body: Record<string, unknown>) {
  const errors = await validate(plainToInstance(cls, body) as object);
  return errors.map((error) => error.property).sort();
}

describe('tracking test-order DTOs (#3133 B4)', () => {
  it('accepts a minimal record and every optional field', async () => {
    expect(await errorsOf(CreateTrackingTestOrderDto, VALID)).toEqual([]);
    expect(
      await errorsOf(CreateTrackingTestOrderDto, {
        ...VALID,
        device: 'iPhone 15',
        offer_id: 520,
        order_number: '2410ABCD99',
        result: 'tracked',
        conversion_id: '763322654',
        note: 'Showed as pending after 2 hours',
      }),
    ).toEqual([]);
  });

  it('refuses a missing date, an unknown phone type, a bad app version and a blank shop', async () => {
    expect(
      await errorsOf(CreateTrackingTestOrderDto, {
        tested_at: 'yesterday',
        platform: 'windows',
        app_version: ' 1.0.12',
        shop_name: '',
      }),
    ).toEqual(['app_version', 'platform', 'shop_name', 'tested_at']);
  });

  it('refuses an unknown result, a partner record id that is not 1 to 16 digits, an offer id below 1 and a long note', async () => {
    expect(
      await errorsOf(CreateTrackingTestOrderDto, {
        ...VALID,
        result: 'maybe',
        conversion_id: '12345678901234567',
        offer_id: 0,
        note: 'x'.repeat(501),
      }),
    ).toEqual(['conversion_id', 'note', 'offer_id', 'result']);
  });

  it('PIN: a null partner record id is accepted on a result update, since it clears the link', async () => {
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, {
        result: 'tracked',
        conversion_id: null,
      }),
    ).toEqual([]);
  });

  it('needs a known result to update, and checks the optional fields the same way', async () => {
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, { result: 'tracked' }),
    ).toEqual([]);
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, {
        result: 'done',
        conversion_id: 'abc',
      }),
    ).toEqual(['conversion_id', 'result']);
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, {
        result: 'tracked',
        conversion_id: '1234567890123456',
      }),
    ).toEqual([]);
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, {
        result: 'tracked',
        conversion_id: '12345678901234567',
      }),
    ).toEqual(['conversion_id']);
    expect(
      await errorsOf(UpdateTrackingTestOrderResultDto, {
        result: 'tracked',
        conversion_id: '',
      }),
    ).toEqual(['conversion_id']);
  });
});
