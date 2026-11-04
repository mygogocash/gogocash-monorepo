import {
  aggregateMonthCloseRows,
  assertSponsorCsvColumnsSafe,
  renderBrandMonthCloseCsv,
  renderInternalMonthCloseCsv,
  SponsorCsvPiiError,
  SPONSOR_BRAND_CSV_COLUMNS,
  SPONSOR_CSV_FORBIDDEN_COLUMNS,
} from './sponsor-month-close';

describe('sponsor-month-close CSV (#2466)', () => {
  const terms = {
    month: '2026-09',
    quest_id: 'quest_1',
    campaign_id: 'camp_1',
    cpa_type: 'fixed_thb' as const,
    cpa_value_satang: 5000,
    slot_fee_satang: 100_000,
  };
  const percentTerms = {
    month: '2026-09',
    quest_id: 'quest_1',
    campaign_id: 'camp_1',
    cpa_type: 'percent_gmv' as const,
    cpa_percent_bps: 250,
    slot_fee_satang: 0,
  };
  const confirmEvent = (gmv_satang: number) => ({
    type: 'confirm',
    mission_id: 'm1',
    quest_id: 'quest_1',
    sponsor_campaign_id: 'camp_1',
    gmv_satang,
    billable: true,
  });

  it('aggregates clicks/track/confirm without PII columns', () => {
    const csv = renderBrandMonthCloseCsv(terms, [
      {
        type: 'click',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
      },
      {
        type: 'click',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
      },
      {
        type: 'track',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
      },
      {
        type: 'confirm',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
        gmv_satang: 20_000,
        billable: true,
      },
    ]);

    expect(csv.split('\n')[0]).toBe(SPONSOR_BRAND_CSV_COLUMNS.join(','));
    expect(csv).toContain('2026-09,quest_1,m1,camp_1,2,1,1,200.00,50.00,');
    for (const column of SPONSOR_CSV_FORBIDDEN_COLUMNS) {
      expect(csv.split('\n')[0]?.split(',')).not.toContain(column);
    }
  });

  it('fails closed when a PII column is requested', () => {
    expect(() =>
      assertSponsorCsvColumnsSafe(['month', 'user_id_internal']),
    ).toThrow(SponsorCsvPiiError);
  });

  it('excludes sandbox rows from billable aggregates', () => {
    const rows = aggregateMonthCloseRows(terms, [
      {
        type: 'confirm',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
        gmv_satang: 10_000,
        billable: true,
        sandbox: true,
      },
      {
        type: 'confirm',
        mission_id: 'm1',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
        gmv_satang: 10_000,
        billable: true,
      },
    ]);
    expect(rows[0]?.confirmed_count).toBe(1);
    expect(rows[0]?.sandbox_excluded_count).toBe(1);
    expect(rows[0]?.confirmed_gmv_thb).toBe('100.00');
  });

  it('internal CSV adds ops columns still without PII', () => {
    const csv = renderInternalMonthCloseCsv(terms, [
      {
        type: 'confirm',
        mission_id: 'm2',
        quest_id: 'quest_1',
        sponsor_campaign_id: 'camp_1',
        gmv_satang: 0,
        billable: true,
      },
    ]);
    expect(csv).toContain('billable_count');
    expect(csv).toContain('slot_fee_thb');
    expect(csv).not.toContain('user_id_internal');
  });

  it('cuts the percent-of-GMV CPA estimate to whole satang, never rounds up (#3106)', () => {
    const [row] = aggregateMonthCloseRows(percentTerms, [confirmEvent(12_345)]);
    expect({ gmv: row?.confirmed_gmv_thb, cpa: row?.cpa_estimate_thb }).toEqual(
      { gmv: '123.45', cpa: '3.08' },
    );
  });

  it('settles float noise in the CPA estimate, so a whole satang is never lost (#3106)', () => {
    // 1.15 x 100 is 114.99999999999999 in binary: a bare Math.trunc gives 114.
    const [row] = aggregateMonthCloseRows(
      { ...percentTerms, cpa_percent_bps: 10_000 },
      [confirmEvent(115)],
    );
    expect(row?.cpa_estimate_thb).toBe('1.15');
  });
});
