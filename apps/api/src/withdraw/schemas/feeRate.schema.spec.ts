import { model, models } from 'mongoose';
import { FeeRate, FeeRateSchema } from './feeRate.schema';

describe('FeeRate withdrawal processing time defaults', () => {
  const FeeRateModel =
    models.FeeRateProcessingDaysDefaults ||
    model<FeeRate>('FeeRateProcessingDaysDefaults', FeeRateSchema.clone());

  it('gives a record that never set them 3 to 5 business days', () => {
    const fee = new FeeRateModel({});

    expect(fee.withdraw_processing_days_min).toBe(3);
    expect(fee.withdraw_processing_days_max).toBe(5);
  });

  it('serves the defaults in the body of a stored record that predates them', () => {
    const stored = FeeRateModel.hydrate({ system: 30 });

    expect(stored.toJSON()).toMatchObject({
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    });
  });
});
