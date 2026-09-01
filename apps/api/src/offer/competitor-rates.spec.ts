import { BadRequestException } from '@nestjs/common';

import {
  competitorRateForPlatform,
  parseCompetitorRatesField,
  publicCompetitorRateLabels,
} from './competitor-rates';

describe('parseCompetitorRatesField', () => {
  it('returns undefined when the field is absent so a partial save cannot wipe rates', () => {
    expect(parseCompetitorRatesField(undefined)).toBeUndefined();
    expect(parseCompetitorRatesField('')).toBeUndefined();
    expect(parseCompetitorRatesField('undefined')).toBeUndefined();
  });

  it('accepts an empty array so ops can clear competitor rates', () => {
    expect(parseCompetitorRatesField('[]')).toEqual([]);
  });

  it('normalizes a Shopback row', () => {
    expect(
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'shopback',
            net_rate_percent: 8.5,
            as_of: '2026-08-31',
            caveat: 'in_app_only',
          },
        ]),
      ),
    ).toEqual([
      {
        platform: 'shopback',
        net_rate_percent: 8.5,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('accepts magpie as enum-only (no Magpie UI this slice)', () => {
    expect(
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'magpie',
            net_rate_percent: 4,
            as_of: '2026-09-01',
            caveat: 'none',
          },
        ]),
      ),
    ).toEqual([
      {
        platform: 'magpie',
        net_rate_percent: 4,
        as_of: '2026-09-01',
        caveat: 'none',
      },
    ]);
  });

  it('rejects an unknown platform with 400', () => {
    expect(() =>
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'rakuten',
            net_rate_percent: 5,
            as_of: '2026-08-31',
            caveat: 'none',
          },
        ]),
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects percent outside 0–100', () => {
    expect(() =>
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'shopback',
            net_rate_percent: 150,
            as_of: '2026-08-31',
            caveat: 'none',
          },
        ]),
      ),
    ).toThrow(/0–100/);
  });

  it('rejects a missing as_of', () => {
    expect(() =>
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'shopback',
            net_rate_percent: 5,
            caveat: 'none',
          },
        ]),
      ),
    ).toThrow(/YYYY-MM-DD/);
  });

  it('rejects a duplicate platform', () => {
    expect(() =>
      parseCompetitorRatesField(
        JSON.stringify([
          {
            platform: 'shopback',
            net_rate_percent: 5,
            as_of: '2026-08-31',
            caveat: 'none',
          },
          {
            platform: 'shopback',
            net_rate_percent: 6,
            as_of: '2026-09-01',
            caveat: 'none',
          },
        ]),
      ),
    ).toThrow(/one row per platform/);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseCompetitorRatesField('not-json')).toThrow(
      BadRequestException,
    );
  });
});

describe('competitorRateForPlatform', () => {
  it('returns the matching row or null', () => {
    const rows = [
      {
        platform: 'shopback' as const,
        net_rate_percent: 8,
        as_of: '2026-08-31',
        caveat: 'in_app_only' as const,
      },
    ];
    expect(competitorRateForPlatform(rows, 'shopback')?.net_rate_percent).toBe(
      8,
    );
    expect(competitorRateForPlatform(rows, 'magpie')).toBeNull();
  });
});

describe('publicCompetitorRateLabels', () => {
  it('projects a Shopback row and drops zero / invalid rows', () => {
    expect(
      publicCompetitorRateLabels([
        {
          platform: 'shopback',
          net_rate_percent: 10,
          as_of: '2026-09-01',
          caveat: 'in_app_only',
        },
        {
          platform: 'magpie',
          net_rate_percent: 0,
          as_of: '2026-09-01',
          caveat: 'none',
        },
        { platform: 'rakuten', net_rate_percent: 4 },
      ]),
    ).toEqual([
      {
        platform: 'shopback',
        net_rate_percent: 10,
        as_of: '2026-09-01',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('returns [] when the stored field is missing', () => {
    expect(publicCompetitorRateLabels(undefined)).toEqual([]);
    expect(publicCompetitorRateLabels(null)).toEqual([]);
  });
});
