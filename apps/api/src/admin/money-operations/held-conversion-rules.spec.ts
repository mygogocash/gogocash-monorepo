import {
  HELD_CONVERSION_RULES,
  heldConversionRuleFor,
} from './held-conversion-rules';

describe('held-conversion-rules (#4955)', () => {
  it('exposes both SEC-9 reasons with auto_enabled false', () => {
    expect(HELD_CONVERSION_RULES).toHaveLength(2);
    expect(HELD_CONVERSION_RULES.map((r) => r.flag_reason).sort()).toEqual([
      'predates_mint',
      'unconfirmed_first_approval',
    ]);
    for (const rule of HELD_CONVERSION_RULES) {
      expect(rule.auto_enabled).toBe(false);
      expect(rule.release_policy).toBe('manual_partner_check');
      expect(rule.summary.length).toBeGreaterThan(20);
    }
  });

  it('looks up a rule by flag_reason and returns null for others', () => {
    expect(heldConversionRuleFor('predates_mint')?.title).toMatch(/before/);
    expect(heldConversionRuleFor('unmatched_attribution')).toBeNull();
    expect(heldConversionRuleFor(null)).toBeNull();
  });
});
