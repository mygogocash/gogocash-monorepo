/**
 * Unit coverage for the #712 / REQ-TEST-4 fixture recorder
 * (`scripts/record-involve-xtra-fixture.ts`). Pure helpers only — the script's
 * network path is deliberately never exercised, because REQ-TEST-4 forbids a
 * live Involve call in CI.
 */
import {
  assertNoSecretLeak,
  buildRecordedFixture,
  parseRecordFixtureOptions,
  summarizeRows,
} from '../../scripts/record-involve-xtra-fixture';
import { type ShopeeXtraRow } from './involve-xtra.mappers';

const validRow: ShopeeXtraRow = {
  shop_id: 1001,
  shop_name: 'Alpha Mall Store',
  shop_type: 'mall',
  shop_link: 'https://shopee.co.th/alpha',
  country: 'Thailand',
  commission_rate: '0.0150',
  tracking_link: 'https://invl.me/alpha',
};

const malformedRow: ShopeeXtraRow = {
  ...validRow,
  shop_id: 1003,
  commission_rate: '',
};

describe('parseRecordFixtureOptions', () => {
  it('defaults to a single Thailand page at the sync service page size', () => {
    const options = parseRecordFixtureOptions([]);

    expect(options.country).toBe('Thailand');
    expect(options.limit).toBe(200);
    expect(options.maxPages).toBe(1);
    expect(options.stdout).toBe(false);
    expect(options.help).toBe(false);
    expect(options.out).toMatch(/shopeextra-th\.recorded\.json$/);
  });

  it('reads the documented flags', () => {
    const options = parseRecordFixtureOptions([
      '--country',
      'Malaysia',
      '--limit',
      '50',
      '--max-pages',
      '3',
      '--stdout',
    ]);

    expect(options.country).toBe('Malaysia');
    expect(options.limit).toBe(50);
    expect(options.maxPages).toBe(3);
    expect(options.stdout).toBe(true);
  });

  it('clamps out-of-range and non-numeric page sizes instead of sending them upstream', () => {
    expect(parseRecordFixtureOptions(['--limit', '9999']).limit).toBe(200);
    expect(parseRecordFixtureOptions(['--limit', '0']).limit).toBe(1);
    expect(parseRecordFixtureOptions(['--limit', 'abc']).limit).toBe(200);
    expect(parseRecordFixtureOptions(['--max-pages', '500']).maxPages).toBe(
      100,
    );
  });

  it('ignores an empty --country / --out rather than recording a blank filter', () => {
    const options = parseRecordFixtureOptions(['--country', '  ', '--out', '']);

    expect(options.country).toBe('Thailand');
    expect(options.out).toMatch(/shopeextra-th\.recorded\.json$/);
  });
});

describe('summarizeRows', () => {
  it('reports the same mapped/rejected split the sync service would produce', () => {
    const summary = summarizeRows([validRow, malformedRow]);

    expect(summary.fetched).toBe(2);
    expect(summary.mapped).toBe(1);
    expect(summary.rejected).toBe(1);
    expect(summary.mappedShopIds).toEqual([1001]);
  });

  it('handles an empty payload', () => {
    expect(summarizeRows([])).toEqual({
      fetched: 0,
      mapped: 0,
      rejected: 0,
      mappedShopIds: [],
    });
  });
});

describe('assertNoSecretLeak', () => {
  it('throws when the payload echoes a credential', () => {
    expect(() =>
      assertNoSecretLeak('{"token":"super-secret-value"}', [
        'super-secret-value',
      ]),
    ).toThrow(/refusing to write/i);
  });

  it('passes on a clean payload', () => {
    expect(() =>
      assertNoSecretLeak('{"shop_id":1001}', ['super-secret-value']),
    ).not.toThrow();
  });

  it('ignores absent and trivially short values (no false positives)', () => {
    expect(() =>
      assertNoSecretLeak('{"shop_id":1001}', [undefined, '', '1001']),
    ).not.toThrow();
  });
});

describe('buildRecordedFixture', () => {
  it('emits the envelope shape the sync service consumes, flattened to one page', () => {
    const rows = [validRow, malformedRow];
    const fixture = buildRecordedFixture({
      country: 'Thailand',
      limit: 200,
      pages: 2,
      rows,
      summary: summarizeRows(rows),
      recordedAt: '2026-07-25T00:00:00.000Z',
    });

    expect(fixture.data?.data).toEqual(rows);
    expect(fixture.data?.count).toBe(2);
    // Flattened: the committed fixture must terminate paging in one response.
    expect(fixture.data?.nextPage).toBeNull();
    expect(fixture.status).toBe('success');
  });

  it('stamps provenance so a real recording is never mistaken for the synthetic sample', () => {
    const fixture = buildRecordedFixture({
      country: 'Thailand',
      limit: 200,
      pages: 1,
      rows: [validRow],
      summary: summarizeRows([validRow]),
      recordedAt: '2026-07-25T00:00:00.000Z',
    });

    expect(fixture._note).toContain('REAL recorded');
    expect(fixture._note).toContain('2026-07-25T00:00:00.000Z');
    expect(fixture._note).toContain('REQ-DEP-3');
    expect(fixture._note).not.toContain('SYNTHETIC');
  });
});
