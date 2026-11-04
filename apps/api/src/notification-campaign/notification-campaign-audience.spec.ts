import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { SaveNotificationCampaignDto } from './dto/notification-campaign.dto';
import {
  buildCampaignAudienceFilter,
  campaignEmailCopy,
  campaignPushPayload,
  emailDeliverableUserMatch,
  normalizeAudienceValues,
  normalizeCampaignChannels,
  resolveCampaignCopy,
  scopedAdminCampaignMarket,
} from './notification-campaign-audience';
import { areNotificationCampaignsEnabled } from './notification-campaign-enabled';

describe('buildCampaignAudienceFilter', () => {
  it('pins the market and excludes disabled and anonymized accounts', () => {
    expect(buildCampaignAudienceFilter('TH', undefined)).toEqual({
      market: 'TH',
      disabled: { $ne: true },
      anonymized_at: null,
    });
  });

  it('omits a dimension the operator left empty rather than matching nothing', () => {
    const filter = buildCampaignAudienceFilter('TH', {
      countries: [],
      membership_tiers: [],
    });
    expect(filter).not.toHaveProperty('country');
    expect(filter).not.toHaveProperty('membership_tier');
  });

  it('narrows on country and tier when given, uppercasing only country codes', () => {
    expect(
      buildCampaignAudienceFilter('TH', {
        countries: ['th', ' th ', 'la'],
        membership_tiers: ['gogopass'],
      }),
    ).toMatchObject({
      country: { $in: ['TH', 'LA'] },
      membership_tier: { $in: ['gogopass'] },
    });
  });

  it('ignores audience.markets — the CMS scope is the only market authority', () => {
    const filter = buildCampaignAudienceFilter('TH', { markets: ['VN'] });
    expect(filter.market).toBe('TH');
  });
});

describe('normalizeAudienceValues', () => {
  it('trims, drops blanks, and de-duplicates', () => {
    expect(normalizeAudienceValues([' th', 'TH', '', '  ', 'la'])).toEqual([
      'TH',
      'LA',
    ]);
  });

  it('returns an empty list for undefined', () => {
    expect(normalizeAudienceValues(undefined)).toEqual([]);
  });
});

describe('resolveCampaignCopy', () => {
  const copy = {
    en: { title: 'EN title', body: 'EN body' },
    th: { title: 'TH title', body: 'TH body' },
  };

  it('uses the requested locale when it is complete', () => {
    expect(resolveCampaignCopy(copy, 'th')).toEqual({
      title: 'TH title',
      body: 'TH body',
    });
  });

  it('falls back WHOLE-MESSAGE to English, never a mixed-language message', () => {
    expect(resolveCampaignCopy(copy, 'vi')).toEqual({
      title: 'EN title',
      body: 'EN body',
    });
  });

  it('treats half-authored copy as absent rather than sending an empty body', () => {
    expect(
      resolveCampaignCopy(
        { en: { title: 'EN', body: 'EN' }, th: { title: 'TH', body: '  ' } },
        'th',
      ),
    ).toEqual({ title: 'EN', body: 'EN' });
  });

  it('returns null when there is no usable English copy at all', () => {
    expect(
      resolveCampaignCopy({ en: { title: '', body: '' } }, 'en'),
    ).toBeNull();
  });
});

describe('campaignPushPayload', () => {
  it('is a function of locale so one member phone and browser can differ', () => {
    const payload = campaignPushPayload({
      campaignId: 'c1',
      copy: {
        en: { title: 'EN', body: 'EN body' },
        th: { title: 'TH', body: 'TH body' },
      },
      path: '/wallet',
    });

    expect(payload).not.toBeNull();
    expect(payload!('th')).toEqual({
      title: 'TH',
      body: 'TH body',
      path: '/wallet',
      data: { campaign_id: 'c1' },
    });
    expect(payload!('en').title).toBe('EN');
  });

  it('omits path when the campaign has none', () => {
    const payload = campaignPushPayload({
      campaignId: 'c1',
      copy: { en: { title: 'EN', body: 'EN body' } },
    });
    expect(payload!('en')).not.toHaveProperty('path');
  });

  it('refuses to build a payload without English copy', () => {
    expect(
      campaignPushPayload({ campaignId: 'c1', copy: undefined }),
    ).toBeNull();
  });
});

describe('areNotificationCampaignsEnabled', () => {
  it('opens only for the literal "1"', () => {
    expect(
      areNotificationCampaignsEnabled({ NOTIFICATION_CAMPAIGNS_ENABLED: '1' }),
    ).toBe(true);
  });

  it.each(['0', 'true', 'yes', ' 1 ', ''])(
    'stays closed for %p — unset must never mean enabled',
    (value) => {
      expect(
        areNotificationCampaignsEnabled({
          NOTIFICATION_CAMPAIGNS_ENABLED: value,
        }),
      ).toBe(false);
    },
  );

  it('stays closed when the variable is absent entirely', () => {
    expect(areNotificationCampaignsEnabled({})).toBe(false);
  });
});

describe('campaign in-app path validation', () => {
  async function pathErrors(path: string) {
    const dto = plainToInstance(SaveNotificationCampaignDto, {
      name: 'Synthetic',
      copy: { en: { title: 'Title', body: 'Body' } },
      audience: {},
      path,
    });
    return validate(dto);
  }

  it('accepts a same-origin app path with a query', async () => {
    await expect(pathErrors('/wallet?tab=history')).resolves.toEqual([]);
  });

  it.each([
    'https://evil.test/phish',
    '//evil.test/phish',
    '/%2f%2fevil.test/phish',
    '/%5cevil.test',
    '/\\evil.test',
  ])('rejects unsafe admin-authored path %p', async (path) => {
    expect(await pathErrors(path)).not.toHaveLength(0);
  });
});

describe('emailDeliverableUserMatch', () => {
  it('requires a non-empty verified address and does not mention opt-in', () => {
    expect(emailDeliverableUserMatch()).toEqual({
      email: { $type: 'string', $nin: [''] },
      email_verified: true,
    });
    expect(JSON.stringify(emailDeliverableUserMatch())).not.toContain(
      'email_enabled',
    );
  });
});

describe('normalizeCampaignChannels', () => {
  it('defaults omitted or empty channels to push-only so legacy drafts cannot mail', () => {
    expect(normalizeCampaignChannels(undefined)).toEqual(['push']);
    expect(normalizeCampaignChannels([])).toEqual(['push']);
    expect(normalizeCampaignChannels(['sms', 'carrier-pigeon'])).toEqual([
      'push',
    ]);
  });

  it('keeps a stable push-then-email order and drops unknown values', () => {
    expect(
      normalizeCampaignChannels(['email', 'push', 'email', 'fax']),
    ).toEqual(['push', 'email']);
    expect(normalizeCampaignChannels(['email'])).toEqual(['email']);
  });
});

describe('campaignEmailCopy', () => {
  it('uses English as the whole-message floor', () => {
    expect(
      campaignEmailCopy({ en: { title: 'Hi', body: 'There' } }, 'th'),
    ).toEqual({
      subject: 'Hi',
      lines: ['There'],
      text: 'Hi\n\nThere',
    });
  });
});

describe('scopedAdminCampaignMarket', () => {
  const REGISTERED = ['TH', 'VN', 'LA'];
  const country = (...codes: string[]): AdminGeoAccess => ({
    scope: { kind: 'country', countryCodes: codes },
    countrySet: codes,
  });

  it('leaves HQ on TH by default and on any registered market it names', () => {
    expect(scopedAdminCampaignMarket(undefined, REGISTERED, HQ_ACCESS)).toBe(
      'TH',
    );
    expect(scopedAdminCampaignMarket('vn', REGISTERED, HQ_ACCESS)).toBe('VN');
  });

  it('still refuses an unregistered market with 400', () => {
    expect(() =>
      scopedAdminCampaignMarket('ZZ', REGISTERED, HQ_ACCESS),
    ).toThrow(BadRequestException);
  });

  it('treats an explicit TH as a request for TH, not as no market', () => {
    expect(
      scopedAdminCampaignMarket('TH', REGISTERED, country('VN', 'TH')),
    ).toBe('TH');
    expect(() =>
      scopedAdminCampaignMarket('TH', REGISTERED, country('VN')),
    ).toThrow(ForbiddenException);
  });

  it('defaults to TH when assigned, else to the first assigned market', () => {
    expect(
      scopedAdminCampaignMarket(undefined, REGISTERED, country('VN', 'TH')),
    ).toBe('TH');
    expect(
      scopedAdminCampaignMarket(' ', REGISTERED, country('VN', 'LA')),
    ).toBe('VN');
  });

  it('refuses every request from an assignment with no markets', () => {
    const empty: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['missing-region'] },
      countrySet: [],
    };
    expect(() =>
      scopedAdminCampaignMarket(undefined, REGISTERED, empty),
    ).toThrow(ForbiddenException);
    expect(() => scopedAdminCampaignMarket('TH', REGISTERED, empty)).toThrow(
      ForbiddenException,
    );
  });
});
