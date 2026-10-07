import {
  CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV,
  isConversionSaveFailureAlertEnabled,
} from './conversion-save-failure-enabled';
import {
  INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
  isInvolveNoticeSilenceAlertEnabled,
} from './involve-notice-silence-enabled';
import {
  OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV,
  isOverdueConfirmationAlertEnabled,
} from './overdue-confirmation-enabled';

describe('#3133 opt-in alert flags', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['1', false],
    ['TRUE', true],
    [' true ', true],
  ] as const)('silence enabled(%j) → %s', (raw, expected) => {
    expect(isInvolveNoticeSilenceAlertEnabled(raw)).toBe(expected);
  });

  it('save-failure and overdue use the same literal-true gate', () => {
    expect(isConversionSaveFailureAlertEnabled('true')).toBe(true);
    expect(isConversionSaveFailureAlertEnabled('yes')).toBe(false);
    expect(isOverdueConfirmationAlertEnabled('True')).toBe(true);
    expect(isOverdueConfirmationAlertEnabled(undefined)).toBe(false);
  });

  it('exports env names for the railway matrix', () => {
    expect(INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV).toBe(
      'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED',
    );
    expect(CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV).toBe(
      'CONVERSION_SAVE_FAILURE_ALERT_ENABLED',
    );
    expect(OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV).toBe(
      'OVERDUE_CONFIRMATION_ALERT_ENABLED',
    );
  });
});
