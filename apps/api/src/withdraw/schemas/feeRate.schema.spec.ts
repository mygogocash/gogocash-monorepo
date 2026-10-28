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
});
