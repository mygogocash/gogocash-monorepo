import {
  CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV,
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
  OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV,
  bangkokDayKey,
  isConversionSaveFailureAlertEnabled,
  isInvolveNoticeSilenceAlertEnabled,
  isOverdueConfirmationAlertEnabled,
} from './partner-order-notice';

describe('partner-order-notice settings (#3133)', () => {
  const prior = {
    silence: process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV],
    save: process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV],
    overdue: process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV],
  };

  afterEach(() => {
    restore(INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV, prior.silence);
    restore(CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV, prior.save);
    restore(OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV, prior.overdue);
  });

  it('ships dark: unset or mistyped flags never send', () => {
    delete process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];
    delete process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];
    delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    expect(isInvolveNoticeSilenceAlertEnabled()).toBe(false);
    expect(isConversionSaveFailureAlertEnabled()).toBe(false);
    expect(isOverdueConfirmationAlertEnabled()).toBe(false);

    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = 'yes';
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = 'TRUE ';
    expect(isInvolveNoticeSilenceAlertEnabled()).toBe(false);
    expect(isConversionSaveFailureAlertEnabled()).toBe(false);
    expect(isOverdueConfirmationAlertEnabled()).toBe(true);
  });

  it('only the literal true (any case) enables a flag', () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = 'true';
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = 'True';
    expect(isInvolveNoticeSilenceAlertEnabled()).toBe(true);
    expect(isConversionSaveFailureAlertEnabled()).toBe(true);
  });

  it('keeps the owner 24h silence window', () => {
    expect(INVOLVE_NOTICE_SILENCE_AFTER_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('formats a Bangkok calendar day for occurrence ids', () => {
    // 2026-09-27 20:00 UTC = 2026-09-28 03:00 Bangkok.
    expect(bangkokDayKey(new Date('2026-09-27T20:00:00.000Z'))).toBe(
      '2026-09-28',
    );
  });
});

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
