/**
 * Kong→Wut month-close CSV builders (#2466).
 *
 * Brand CSV is aggregates only. Any forbidden PII column in the header list
 * fails closed before a single row is written. click_id / conversion_id are
 * never partner-exported here — only mission-level counts.
 *
 * Callers: SponsorService.buildBrandMonthCloseCsv /
 * buildInternalMonthCloseCsv. Specs: sponsor-month-close.spec.ts.
 */

import { cutMoneyToMinor } from 'src/withdraw/cut-money';

export const SPONSOR_BRAND_CSV_COLUMNS = [
  'month',
  'quest_id',
  'mission_id',
  'sponsor_campaign_id',
  'clicks',
  'tracked_count',
  'confirmed_count',
  'confirmed_gmv_thb',
  'cpa_estimate_thb',
  'notes',
] as const;

const SPONSOR_INTERNAL_CSV_COLUMNS = [
  ...SPONSOR_BRAND_CSV_COLUMNS,
  'billable_count',
  'sandbox_excluded_count',
  'cpa_type',
  'slot_fee_thb',
] as const;

/** Columns that must never appear on partner-facing CSV. */
export const SPONSOR_CSV_FORBIDDEN_COLUMNS = [
  'user_id_internal',
  'user_ref',
  'user_id',
  'phone',
  'email',
  'name',
  'click_id',
  'conversion_id',
  'idempotency_key',
] as const;

export class SponsorCsvPiiError extends Error {
  readonly code = 'SPONSOR_CSV_PII_COLUMNS';

  constructor(readonly columns: readonly string[]) {
    super(
      `Partner CSV refused: forbidden columns ${[...columns].sort().join(',')}`,
    );
    this.name = 'SponsorCsvPiiError';
  }
}

export type MonthCloseEventRow = {
  type: string;
  mission_id: string;
  quest_id: string;
  sponsor_campaign_id: string;
  gmv_satang?: number;
  billable?: boolean;
  sandbox?: boolean;
};

export type MonthCloseCampaignTerms = {
  month: string;
  quest_id: string;
  campaign_id: string;
  cpa_type: 'fixed_thb' | 'percent_gmv';
  cpa_value_satang?: number;
  cpa_percent_bps?: number;
  slot_fee_satang?: number;
};

export type MonthCloseAggregateRow = {
  month: string;
  quest_id: string;
  mission_id: string;
  sponsor_campaign_id: string;
  clicks: number;
  tracked_count: number;
  confirmed_count: number;
  confirmed_gmv_thb: string;
  cpa_estimate_thb: string;
  notes: string;
  billable_count: number;
  sandbox_excluded_count: number;
  cpa_type: string;
  slot_fee_thb: string;
};

export function assertSponsorCsvColumnsSafe(columns: readonly string[]): void {
  const forbidden = columns.filter((column) =>
    (SPONSOR_CSV_FORBIDDEN_COLUMNS as readonly string[]).includes(column),
  );
  if (forbidden.length > 0) {
    throw new SponsorCsvPiiError(forbidden);
  }
}

function satangToThbString(satang: number): string {
  return (satang / 100).toFixed(2);
}

function estimateCpaSatang(
  terms: MonthCloseCampaignTerms,
  confirmedCount: number,
  confirmedGmvSatang: number,
): number {
  if (terms.cpa_type === 'fixed_thb') {
    const unit = terms.cpa_value_satang ?? 0;
    return unit * confirmedCount;
  }
  const bps = terms.cpa_percent_bps ?? 0;
  // #3106: GMV (THB) x bps / 10,000, cut to whole satang, never rounded.
  return cutMoneyToMinor((confirmedGmvSatang * bps) / 1_000_000);
}

export function aggregateMonthCloseRows(
  terms: MonthCloseCampaignTerms,
  events: readonly MonthCloseEventRow[],
): MonthCloseAggregateRow[] {
  const byMission = new Map<
    string,
    {
      quest_id: string;
      clicks: number;
      tracked_count: number;
      confirmed_count: number;
      confirmed_gmv_satang: number;
      billable_count: number;
      sandbox_excluded_count: number;
    }
  >();

  for (const event of events) {
    if (event.sandbox) {
      const sandboxBucket = byMission.get(event.mission_id) ?? {
        quest_id: event.quest_id || terms.quest_id,
        clicks: 0,
        tracked_count: 0,
        confirmed_count: 0,
        confirmed_gmv_satang: 0,
        billable_count: 0,
        sandbox_excluded_count: 0,
      };
      sandboxBucket.sandbox_excluded_count += 1;
      byMission.set(event.mission_id, sandboxBucket);
      continue;
    }

    const bucket = byMission.get(event.mission_id) ?? {
      quest_id: event.quest_id || terms.quest_id,
      clicks: 0,
      tracked_count: 0,
      confirmed_count: 0,
      confirmed_gmv_satang: 0,
      billable_count: 0,
      sandbox_excluded_count: 0,
    };

    if (event.type === 'click') bucket.clicks += 1;
    if (event.type === 'track') bucket.tracked_count += 1;
    if (event.type === 'confirm') {
      bucket.confirmed_count += 1;
      bucket.confirmed_gmv_satang += event.gmv_satang ?? 0;
      if (event.billable === true) bucket.billable_count += 1;
    }

    byMission.set(event.mission_id, bucket);
  }

  const rows: MonthCloseAggregateRow[] = [];
  for (const [missionId, bucket] of [...byMission.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const cpaSatang = estimateCpaSatang(
      terms,
      bucket.confirmed_count,
      bucket.confirmed_gmv_satang,
    );
    rows.push({
      month: terms.month,
      quest_id: bucket.quest_id,
      mission_id: missionId,
      sponsor_campaign_id: terms.campaign_id,
      clicks: bucket.clicks,
      tracked_count: bucket.tracked_count,
      confirmed_count: bucket.confirmed_count,
      confirmed_gmv_thb: satangToThbString(bucket.confirmed_gmv_satang),
      cpa_estimate_thb: satangToThbString(cpaSatang),
      notes: '',
      billable_count: bucket.billable_count,
      sandbox_excluded_count: bucket.sandbox_excluded_count,
      cpa_type: terms.cpa_type,
      slot_fee_thb: satangToThbString(terms.slot_fee_satang ?? 0),
    });
  }

  return rows;
}

function csvEscape(value: string | number): string {
  const raw = String(value);
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function renderSponsorCsv(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, string | number>>,
): string {
  assertSponsorCsvColumnsSafe(columns);
  const header = columns.join(',');
  const body = rows.map((row) =>
    columns.map((column) => csvEscape(row[column] ?? '')).join(','),
  );
  return [header, ...body].join('\n') + (body.length > 0 ? '\n' : '');
}

export function renderBrandMonthCloseCsv(
  terms: MonthCloseCampaignTerms,
  events: readonly MonthCloseEventRow[],
): string {
  const aggregates = aggregateMonthCloseRows(terms, events);
  return renderSponsorCsv(
    SPONSOR_BRAND_CSV_COLUMNS,
    aggregates.map((row) => ({
      month: row.month,
      quest_id: row.quest_id,
      mission_id: row.mission_id,
      sponsor_campaign_id: row.sponsor_campaign_id,
      clicks: row.clicks,
      tracked_count: row.tracked_count,
      confirmed_count: row.confirmed_count,
      confirmed_gmv_thb: row.confirmed_gmv_thb,
      cpa_estimate_thb: row.cpa_estimate_thb,
      notes: row.notes,
    })),
  );
}

export function renderInternalMonthCloseCsv(
  terms: MonthCloseCampaignTerms,
  events: readonly MonthCloseEventRow[],
): string {
  const aggregates = aggregateMonthCloseRows(terms, events);
  return renderSponsorCsv(SPONSOR_INTERNAL_CSV_COLUMNS, aggregates);
}
