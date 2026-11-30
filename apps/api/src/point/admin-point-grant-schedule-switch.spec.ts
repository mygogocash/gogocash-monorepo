import {
  ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE,
  ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE,
  ADMIN_V2_POINT_GRANT_SCHEDULE_SWITCH,
} from '@gogocash/contracts';

import {
  ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV,
  isAdminPointGrantScheduleEnabled,
} from './admin-point-grant-schedule-switch';

describe('ADMIN_POINT_GRANT_SCHEDULE_ENABLED (#4970 S2)', () => {
  it('uses the variable name and refusal words the contract fixes (#6151)', () => {
    expect(ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV).toBe(
      'ADMIN_POINT_GRANT_SCHEDULE_ENABLED',
    );
    expect(ADMIN_V2_POINT_GRANT_SCHEDULE_SWITCH).toBe(
      ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV,
    );
    expect(ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE).toBe(
      'POINT_GRANT_SCHEDULE_DISABLED',
    );
    expect(ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE).toBe(
      'Giving points later or after approval is switched off. Nothing was given.',
    );
  });

  it('is on only for the literal 1', () => {
    expect(
      isAdminPointGrantScheduleEnabled({
        ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1',
      }),
    ).toBe(true);
  });

  it.each<[string, NodeJS.ProcessEnv]>([
    ['unset', {}],
    ['empty', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '' }],
    ['0', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '0' }],
    ['true', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: 'true' }],
    ['TRUE', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: 'TRUE' }],
    ['" 1"', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: ' 1' }],
    ['"1 "', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1 ' }],
    ['"1\\n"', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1\n' }],
    ['yes', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: 'yes' }],
  ])('is off when %s', (_label, env) => {
    expect(isAdminPointGrantScheduleEnabled(env)).toBe(false);
  });

  it('reads the ambient environment only when no env is passed', () => {
    const saved = process.env.ADMIN_POINT_GRANT_SCHEDULE_ENABLED;
    try {
      process.env.ADMIN_POINT_GRANT_SCHEDULE_ENABLED = '1';
      expect(isAdminPointGrantScheduleEnabled()).toBe(true);
      expect(isAdminPointGrantScheduleEnabled({})).toBe(false);
    } finally {
      if (saved === undefined)
        delete process.env.ADMIN_POINT_GRANT_SCHEDULE_ENABLED;
      else process.env.ADMIN_POINT_GRANT_SCHEDULE_ENABLED = saved;
    }
  });
});
