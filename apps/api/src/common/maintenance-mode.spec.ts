import {
  describeMaintenanceMode,
  readMaintenanceMode,
} from './maintenance-mode';

describe('maintenance mode switch (#3040)', () => {
  it('is off unless MAINTENANCE_MODE_ENABLED is exactly 1 (fail closed)', () => {
    expect(readMaintenanceMode({}).enabled).toBe(false);
    for (const value of ['', '0', 'true', 'yes', 'on', ' 1 ', '01']) {
      expect(
        readMaintenanceMode({ MAINTENANCE_MODE_ENABLED: value }).enabled,
      ).toBe(false);
    }
    expect(readMaintenanceMode({ MAINTENANCE_MODE_ENABLED: '1' }).enabled).toBe(
      true,
    );
  });

  it('retries after 300 s by default, accepts a positive integer, and caps it at an hour', () => {
    const retry = (value?: string) =>
      readMaintenanceMode({
        MAINTENANCE_MODE_ENABLED: '1',
        ...(value === undefined
          ? {}
          : { MAINTENANCE_RETRY_AFTER_SECONDS: value }),
      }).retryAfterSeconds;
    expect(retry()).toBe(300);
    for (const bad of ['0', '-5', 'abc', '1.5', ''])
      expect(retry(bad)).toBe(300);
    expect(retry('120')).toBe(120);
    expect(retry('99999')).toBe(3600);
  });

  it('describes itself in one boot line, never echoing a raw value', () => {
    expect(describeMaintenanceMode({})).toBe(
      'maintenance mode=off config=unset retry_after_seconds=300',
    );
    expect(
      describeMaintenanceMode({
        MAINTENANCE_MODE_ENABLED: '1',
        MAINTENANCE_RETRY_AFTER_SECONDS: '60',
      }),
    ).toBe('maintenance mode=on config=1 retry_after_seconds=60');
    expect(
      describeMaintenanceMode({ MAINTENANCE_MODE_ENABLED: 'secret-ish' }),
    ).toBe('maintenance mode=off config=other retry_after_seconds=300');
  });
});
