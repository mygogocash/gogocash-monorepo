import {
  isLegacyCronConfigured,
  isLegacyCronEnabled,
  isSchedulerLockEnabled,
  registerSchedulerLockHolder,
} from './legacy-cron-gate';

describe('legacy-cron-gate', () => {
  it('is enabled by default (unset or empty CRON_ENABLED)', () => {
    expect(isLegacyCronEnabled(undefined)).toBe(true);
    expect(isLegacyCronEnabled('')).toBe(true);
  });

  it('is disabled only by the literal string "false"', () => {
    expect(isLegacyCronEnabled('false')).toBe(false);
  });

  it('treats any other value as enabled (exact-match, POSTHOG_ENABLED idiom)', () => {
    expect(isLegacyCronEnabled('true')).toBe(true);
    expect(isLegacyCronEnabled('1')).toBe(true);
    expect(isLegacyCronEnabled('0')).toBe(true);
    expect(isLegacyCronEnabled('FALSE')).toBe(true);
  });
});

describe('legacy-cron-gate with the scheduler lock (#6357 part 2)', () => {
  const CRON_VALUES: Array<string | undefined> = [
    undefined,
    '',
    'false',
    'true',
    '1',
    '0',
    'FALSE',
    ' false ',
  ];
  const NOT_ONE: Array<string | undefined> = [
    undefined,
    '',
    '0',
    'true',
    ' 1',
    '1 ',
    'yes',
  ];
  const savedSwitch = process.env.SCHEDULER_LOCK_ENABLED;

  afterEach(() => {
    if (savedSwitch === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
    else process.env.SCHEDULER_LOCK_ENABLED = savedSwitch;
    registerSchedulerLockHolder(null);
  });

  describe.each(NOT_ONE)(
    'with SCHEDULER_LOCK_ENABLED=%j (anything but the literal 1)',
    (value) => {
      it.each(CRON_VALUES)(
        'answers exactly what it did before, whatever the lock says, for CRON_ENABLED=%j',
        (cron) => {
          if (value === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
          else process.env.SCHEDULER_LOCK_ENABLED = value;
          const before = cron !== 'false';
          registerSchedulerLockHolder(() => false);
          expect(isLegacyCronEnabled(cron)).toBe(before);
          registerSchedulerLockHolder(null);
          expect(isLegacyCronEnabled(cron)).toBe(before);
        },
      );
    },
  );

  describe('with SCHEDULER_LOCK_ENABLED=1', () => {
    beforeEach(() => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
    });

    it('is true only while this process holds the lock', () => {
      let held = false;
      registerSchedulerLockHolder(() => held);
      expect(isLegacyCronEnabled(undefined)).toBe(false);
      held = true;
      expect(isLegacyCronEnabled(undefined)).toBe(true);
      held = false;
      expect(isLegacyCronEnabled(undefined)).toBe(false);
    });

    it('is false when no lock service has registered, so a job cannot run unguarded', () => {
      expect(isLegacyCronEnabled(undefined)).toBe(false);
    });

    it('stays false for CRON_ENABLED=false even while the lock is held', () => {
      registerSchedulerLockHolder(() => true);
      expect(isLegacyCronEnabled('false')).toBe(false);
    });

    it('treats a holder that throws as not holding', () => {
      registerSchedulerLockHolder(() => {
        throw new Error('boom');
      });
      expect(isLegacyCronEnabled(undefined)).toBe(false);
    });

    it('lets only the registrant remove its own holder', () => {
      const removeFirst = registerSchedulerLockHolder(() => true);
      registerSchedulerLockHolder(() => false);
      removeFirst();
      expect(isLegacyCronEnabled(undefined)).toBe(false);
    });

    it('isLegacyCronConfigured ignores the lock', () => {
      expect(isLegacyCronConfigured(undefined)).toBe(true);
      expect(isLegacyCronConfigured('false')).toBe(false);
    });
  });

  it('isSchedulerLockEnabled is true only for the literal 1', () => {
    expect(isSchedulerLockEnabled('1')).toBe(true);
    for (const value of NOT_ONE) {
      expect(isSchedulerLockEnabled(value)).toBe(false);
    }
  });
});
