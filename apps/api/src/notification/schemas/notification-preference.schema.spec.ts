import { NotificationPreferenceSchema } from './notification-preference.schema';

/**
 * The promotional in-app consent field.
 *
 * Campaign delivery already reads `marketing_in_app_enabled` (the drain through
 * the native collection, the send preview through an aggregation), so the
 * schema declares exactly that name and type and nothing that would change what
 * those readers see.
 */
describe('NotificationPreferenceSchema.marketing_in_app_enabled', () => {
  const path = NotificationPreferenceSchema.path('marketing_in_app_enabled');

  it('given the schema > then it declares the field campaigns read, as a boolean', () => {
    expect(path).toBeDefined();
    expect(path.instance).toBe('Boolean');
  });

  it('given a new preference row > then no value is invented for it', () => {
    // No stored default on purpose. The preference upsert runs with
    // `setDefaultsOnInsert`, so a default would write `false` into every row a
    // push or email toggle creates, and `PROMO_UPDATES_CONSENT_MODE=opt_out`
    // reads a stored `false` as "this member said no". Absent stays absent; the
    // API still reports it as off because every read is `=== true`.
    expect(path.options.default).toBeUndefined();
    expect(path.options.required).toBeFalsy();
  });

  it('given the channel toggles > then their existing defaults are unchanged', () => {
    for (const field of ['email_enabled', 'line_enabled', 'push_enabled']) {
      expect(NotificationPreferenceSchema.path(field).options.default).toBe(
        false,
      );
    }
  });
});
