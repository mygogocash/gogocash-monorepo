import { BadRequestException } from '@nestjs/common';

import {
  ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
  parseAdminCmsMarketQuery,
  parsePublicCountryQuery,
  requireAdminCmsMarket,
} from './strict-cms-market';

describe('parsePublicCountryQuery', () => {
  it.each([undefined, '', '   '])(
    'treats %p as TH (named then untagged)',
    (value) => {
      expect(parsePublicCountryQuery(value)).toEqual({ kind: 'th' });
    },
  );

  it('treats TH as the two-step TH read', () => {
    expect(parsePublicCountryQuery('TH')).toEqual({ kind: 'th' });
    expect(parsePublicCountryQuery(' th ')).toEqual({ kind: 'th' });
  });

  it.each(['VN', 'PH', 'LA', 'vn', 'ID', 'MY', 'MM', 'SG'])(
    'strict-matches seeded CMS market %p',
    (value) => {
      const parsed = parsePublicCountryQuery(value);
      expect(parsed.kind).toBe('market');
      if (parsed.kind === 'market') {
        expect(parsed.code).toBe(value.trim().toUpperCase());
      }
    },
  );

  it.each(['TW', 'vietnam', 'VNM', 'SEA', 'CN', 'JP'])(
    'empties present unparseable %p — never folds to TH',
    (value) => {
      expect(parsePublicCountryQuery(value)).toEqual({ kind: 'empty' });
    },
  );

  it('accepts Create-country codes when registered is injected', () => {
    expect(parsePublicCountryQuery('BR', ['TH', 'BR'])).toEqual({
      kind: 'market',
      code: 'BR',
    });
    expect(parsePublicCountryQuery('BR')).toEqual({ kind: 'empty' });
  });
});

describe('parseAdminCmsMarketQuery / requireAdminCmsMarket', () => {
  it('omitted or empty is TH', () => {
    expect(parseAdminCmsMarketQuery(undefined)).toEqual({ kind: 'th' });
    expect(parseAdminCmsMarketQuery('')).toEqual({ kind: 'th' });
    expect(parseAdminCmsMarketQuery('TH')).toEqual({ kind: 'th' });
  });

  it('named seeded markets are accepted', () => {
    expect(parseAdminCmsMarketQuery('VN')).toEqual({
      kind: 'market',
      code: 'VN',
    });
    expect(parseAdminCmsMarketQuery('ID')).toEqual({
      kind: 'market',
      code: 'ID',
    });
    expect(parseAdminCmsMarketQuery('SG')).toEqual({
      kind: 'market',
      code: 'SG',
    });
    expect(parseAdminCmsMarketQuery('MM')).toEqual({
      kind: 'market',
      code: 'MM',
    });
  });

  it.each(['TW', 'VNM', 'vietnam'])(
    'rejects %p rather than accepting ISO-2 the auth helper would',
    (value) => {
      expect(parseAdminCmsMarketQuery(value)).toEqual({ kind: 'invalid' });
      expect(() => requireAdminCmsMarket(value)).toThrow(BadRequestException);
      expect(() => requireAdminCmsMarket(value)).toThrow(
        ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
      );
    },
  );
});
