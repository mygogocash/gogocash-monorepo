import {
  ADMIN_PARTNER_REFRESH_APPLY_ENABLED_ENV,
  isAdminPartnerRefreshApplyEnabled,
} from './partner-refresh-enabled';

describe('isAdminPartnerRefreshApplyEnabled (#4955)', () => {
  it('reads ADMIN_PARTNER_REFRESH_APPLY_ENABLED', () => {
    expect(ADMIN_PARTNER_REFRESH_APPLY_ENABLED_ENV).toBe(
      'ADMIN_PARTNER_REFRESH_APPLY_ENABLED',
    );
  });

  it.each([
    [undefined, false],
    ['', false],
    ['0', false],
    ['true', false],
    [' 1 ', false],
    ['1', true],
  ])('%p → %p (fail-closed)', (raw, expected) => {
    expect(isAdminPartnerRefreshApplyEnabled(raw)).toBe(expected);
  });
});
