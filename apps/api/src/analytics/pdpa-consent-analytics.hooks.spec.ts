import {
  emitConsentAnalyticsAfterCommit,
  resolveConsentAnalyticsEvents,
} from './pdpa-consent-analytics.hooks';
import type { RecordConsentDto } from 'src/pdpa/dto/record-consent.dto';

describe('resolveConsentAnalyticsEvents', () => {
  it('ACCOUNT_LINK > emits nothing', () => {
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'ACCOUNT_LINK',
      purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
    };

    expect(resolveConsentAnalyticsEvents(dto)).toEqual([]);
  });

  it('IN_APP_ONBOARDING deny path > banner_shown + consent_denied', () => {
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'IN_APP_ONBOARDING',
      purposes: [
        { purposeCode: 'CASHBACK_TRACKING', granted: true },
        { purposeCode: 'ANALYTICS_TRACKING', granted: false },
      ],
    };

    expect(resolveConsentAnalyticsEvents(dto)).toEqual([
      {
        name: 'consent_banner_shown',
        properties: { platform: 'api' },
      },
      {
        name: 'consent_denied',
        properties: {
          purposes_denied: ['product_analytics'],
          method: 'IN_APP_ONBOARDING',
        },
      },
    ]);
  });

  it('IN_APP_ONBOARDING accept path > banner_shown + consent_granted with cross_border_ack', () => {
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'IN_APP_ONBOARDING',
      purposes: [
        { purposeCode: 'essential', granted: true },
        { purposeCode: 'product_analytics', granted: true },
        { purposeCode: 'session_replay', granted: true },
      ],
    };

    expect(resolveConsentAnalyticsEvents(dto)).toEqual([
      {
        name: 'consent_banner_shown',
        properties: { platform: 'api' },
      },
      {
        name: 'consent_granted',
        properties: {
          purposes: ['product_analytics', 'session_replay'],
          method: 'IN_APP_ONBOARDING',
          consent_id: 'install-abc',
          cross_border_ack: true,
        },
      },
    ]);
  });

  it('PRIVACY_CENTER revoke path > consent_revoked for optional denies', () => {
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'PRIVACY_CENTER',
      purposes: [
        { purposeCode: 'essential', granted: true },
        { purposeCode: 'product_analytics', granted: false },
        { purposeCode: 'marketing_analytics', granted: false },
      ],
    };

    expect(resolveConsentAnalyticsEvents(dto)).toEqual([
      {
        name: 'consent_revoked',
        properties: {
          purposes_revoked: ['product_analytics', 'marketing_analytics'],
        },
      },
    ]);
  });

  it('PRIVACY_CENTER grant path > consent_granted without cross_border_ack', () => {
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'PRIVACY_CENTER',
      purposes: [
        { purposeCode: 'product_analytics', granted: true },
        { purposeCode: 'session_replay', granted: false },
      ],
    };

    expect(resolveConsentAnalyticsEvents(dto)).toEqual([
      {
        name: 'consent_granted',
        properties: {
          purposes: ['product_analytics'],
          method: 'PRIVACY_CENTER',
          consent_id: 'install-abc',
          cross_border_ack: false,
        },
      },
      {
        name: 'consent_revoked',
        properties: {
          purposes_revoked: ['session_replay'],
        },
      },
    ]);
  });
});

describe('emitConsentAnalyticsAfterCommit', () => {
  it('emits resolved events with distinctId = userId || consentId', () => {
    const capture = jest.fn();
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'IN_APP_ONBOARDING',
      purposes: [
        { purposeCode: 'CASHBACK_TRACKING', granted: true },
        { purposeCode: 'ANALYTICS_TRACKING', granted: false },
      ],
    };

    emitConsentAnalyticsAfterCommit({ capture }, dto);

    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenNthCalledWith(
      1,
      'consent_banner_shown',
      {
        distinctId: 'install-abc',
        anonymousId: 'install-abc',
        platform: 'api',
      },
      { platform: 'api' },
    );
    expect(capture).toHaveBeenNthCalledWith(
      2,
      'consent_denied',
      {
        distinctId: 'install-abc',
        anonymousId: 'install-abc',
        platform: 'api',
      },
      {
        purposes_denied: ['product_analytics'],
        method: 'IN_APP_ONBOARDING',
      },
    );
  });

  it('prefers userId as distinctId when present', () => {
    const capture = jest.fn();
    const dto: RecordConsentDto = {
      consentId: 'install-abc',
      method: 'IN_APP_ONBOARDING',
      purposes: [{ purposeCode: 'product_analytics', granted: true }],
    };

    emitConsentAnalyticsAfterCommit({ capture }, dto, 'user-1');

    expect(capture).toHaveBeenCalledWith(
      'consent_granted',
      {
        userId: 'user-1',
        distinctId: 'user-1',
        anonymousId: 'install-abc',
        platform: 'api',
      },
      expect.objectContaining({ consent_id: 'install-abc' }),
    );
  });

  it('no-ops when analytics is undefined', () => {
    expect(() =>
      emitConsentAnalyticsAfterCommit(undefined, {
        consentId: 'install-abc',
        method: 'IN_APP_ONBOARDING',
        purposes: [{ purposeCode: 'product_analytics', granted: true }],
      }),
    ).not.toThrow();
  });
});
