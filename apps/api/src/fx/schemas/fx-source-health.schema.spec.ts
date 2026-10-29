import { FxSourceHealthSchema } from './fx-source-health.schema';

describe('FxSourceHealthSchema (#3097)', () => {
  it('keys the one row by the source string, in fx_source_health', () => {
    expect(FxSourceHealthSchema.path('_id').instance).toBe('String');
    expect(FxSourceHealthSchema.get('collection')).toBe('fx_source_health');
    expect(FxSourceHealthSchema.path('failing_since').instance).toBe('Date');
    expect(FxSourceHealthSchema.path('last_failed_at').instance).toBe('Date');
  });
});
