import {
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  POSTBACK_AWAITS_PULL_NOTICE_REASON,
  bangkokDayKey,
  isConversionSaveFailureAlertEnabled,
  isInvolveNoticeSilenceAlertEnabled,
  isOverdueConfirmationAlertEnabled,
  noticeCode,
  noticeConversionId,
  noticeOfferId,
} from './partner-order-notice';

describe('partner-order-notice settings (#3133)', () => {
  it('ships off: only the literal 1 turns an alert on', () => {
    for (const check of [
      isInvolveNoticeSilenceAlertEnabled,
      isConversionSaveFailureAlertEnabled,
      isOverdueConfirmationAlertEnabled,
    ]) {
      expect(check(undefined)).toBe(false);
      expect(check('')).toBe(false);
      expect(check('0')).toBe(false);
      expect(check('true')).toBe(false);
      expect(check(' 1 ')).toBe(false);
      expect(check('1')).toBe(true);
    }
  });

  it('reads the environment by default and is off when the variable is unset', () => {
    const names = [
      'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED',
      'CONVERSION_SAVE_FAILURE_ALERT_ENABLED',
      'OVERDUE_CONFIRMATION_ALERT_ENABLED',
    ];
    const prior = names.map((name) => process.env[name]);
    try {
      for (const name of names) delete process.env[name];
      expect(isInvolveNoticeSilenceAlertEnabled()).toBe(false);
      expect(isConversionSaveFailureAlertEnabled()).toBe(false);
      expect(isOverdueConfirmationAlertEnabled()).toBe(false);
      for (const name of names) process.env[name] = '1';
      expect(isInvolveNoticeSilenceAlertEnabled()).toBe(true);
      expect(isConversionSaveFailureAlertEnabled()).toBe(true);
      expect(isOverdueConfirmationAlertEnabled()).toBe(true);
    } finally {
      names.forEach((name, i) => {
        if (prior[i] === undefined) delete process.env[name];
        else process.env[name] = prior[i];
      });
    }
  });

  it('keeps the owner 24-hour silence window', () => {
    expect(INVOLVE_NOTICE_SILENCE_AFTER_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('names the Bangkok calendar day', () => {
    // 20:00 UTC on 27 Sep is 03:00 Bangkok on 28 Sep.
    expect(bangkokDayKey(new Date('2026-09-27T20:00:00.000Z'))).toBe(
      '2026-09-28',
    );
  });

  it('#3107 D36 > names the reason the ingest logs for a postback that waits for the daily pull, and it survives the closed-vocabulary filter', () => {
    expect(POSTBACK_AWAITS_PULL_NOTICE_REASON).toBe('postback_awaits_pull');
    expect(noticeCode(POSTBACK_AWAITS_PULL_NOTICE_REASON)).toBe(
      'postback_awaits_pull',
    );
  });
});

describe('partner-order-notice values (#3133)', () => {
  it('keeps closed-vocabulary codes and drops free text', () => {
    expect(noticeCode('unmatched_attribution')).toBe('unmatched_attribution');
    expect(noticeCode(' Pending ')).toBe('pending');
    expect(noticeCode('token=abc&x=1')).toBeUndefined();
    expect(noticeCode('a'.repeat(65))).toBeUndefined();
    expect(noticeCode(42)).toBeUndefined();
  });

  it('keeps an id-shaped conversion id and drops anything else', () => {
    expect(noticeConversionId(9001)).toBe('9001');
    expect(noticeConversionId('AB-12_3')).toBe('AB-12_3');
    expect(noticeConversionId('1 OR 1=1')).toBeUndefined();
    expect(noticeConversionId('x'.repeat(129))).toBeUndefined();
    expect(noticeConversionId({})).toBeUndefined();
  });

  it('keeps a positive whole offer id only', () => {
    expect(noticeOfferId(10)).toBe(10);
    expect(noticeOfferId(0)).toBeUndefined();
    expect(noticeOfferId(Number.NaN)).toBeUndefined();
    expect(noticeOfferId('10')).toBeUndefined();
  });
});
