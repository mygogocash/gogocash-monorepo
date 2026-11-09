import mongoose from 'mongoose';
import { FxSourceHealthSchema } from './fx-source-health.schema';

describe('FxSourceHealthSchema (#3097)', () => {
  it('keys the one row by the source string, in fx_source_health', () => {
    expect(FxSourceHealthSchema.path('_id').instance).toBe('String');
    expect(FxSourceHealthSchema.get('collection')).toBe('fx_source_health');
    expect(FxSourceHealthSchema.path('failing_since').instance).toBe('Date');
    expect(FxSourceHealthSchema.path('last_failed_at').instance).toBe('Date');
  });

  it("lists a refused fallback currency's pairs as strings, absent on the BOT row (#5907 review L1)", () => {
    expect(FxSourceHealthSchema.path('refused_pairs').instance).toBe('Array');
    const HealthModel = mongoose.model(
      'FxSourceHealthSchemaSpec',
      FxSourceHealthSchema,
    );
    const botRow = new HealthModel({
      _id: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      failing_since: new Date(),
      last_failed_at: new Date(),
    });

    expect(botRow.toObject()).not.toHaveProperty('refused_pairs');
  });
});
