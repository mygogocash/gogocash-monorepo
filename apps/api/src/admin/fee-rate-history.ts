/**
 * Fee structure change history (#3962).
 *
 * Every fee save that moves a value records one entry in the admin activity
 * log, committed in the same transaction as the fee write (see
 * `AdminService.updateFeeRate`). This file holds the pure parts: which values
 * moved (`diffFeeRate`), the one-line summary the Platform Activity page
 * shows, and the shape the Fee structure page reads back.
 *
 * Values are stored raw, with the unit they were in on each side (`%` or a
 * currency code), so the page formats them by its own money rules and a
 * currency change between two saves still reads correctly.
 */

export const FEE_RATE_UPDATED_ACTION = 'fee_rate.updated';
export const FEE_RATE_ENTITY_TYPE = 'fee_rate';
export const FEE_RATE_HISTORY_DEFAULT_LIMIT = 10;
export const FEE_RATE_HISTORY_MAX_LIMIT = 50;

/** A country row as it reads when it is added or removed. */
export interface FeeRegionSnapshot {
  currency: string;
  feeWithdraw: number;
  minimumWithdraw: number;
}

export type FeeRateChangeValue = number | string | null | FeeRegionSnapshot;

/**
 * One value an admin moved.
 *
 * `field` is the stored path: a top-level FeeRate field (`system`,
 * `global_withdraw_fee`, ...), `withdraw_regions` for a country row added
 * (`from` null) or removed (`to` null), or `withdraw_regions.<key>` for one
 * value of a country row (`country` names the row).
 */
export interface FeeRateChange {
  field: string;
  country?: string;
  from: FeeRateChangeValue;
  to: FeeRateChangeValue;
  /** `%` or the currency `from` was in. Absent for text values. */
  from_unit?: string;
  /** `%` or the currency `to` is in. Absent for text values. */
  to_unit?: string;
}

export interface FeeRateHistoryEntry {
  id: string;
  occurred_at: string | null;
  actor: { id: string | null; label: string | null; role: string | null };
  changes: FeeRateChange[];
}

type Doc = Record<string, unknown>;

type ScalarSpec = {
  field: string;
  /** The unit of the value on one side of the change. */
  unit?: (doc: Doc) => string | undefined;
  /**
   * The schema default, applied to a stored record that predates the field so
   * the first save after it does not read as a change.
   */
  fallback?: string | number;
  /** Legacy flat columns the server derives from the TH and US rows. */
  mirrorsRegions?: boolean;
};

const percent = () => '%';
const currencyOf =
  (key: string) =>
  (doc: Doc): string | undefined => {
    const value = doc[key];
    return typeof value === 'string' && value.trim()
      ? value.trim().toUpperCase()
      : undefined;
  };
const fixed = (unit: string) => () => unit;

const SCALAR_FIELDS: readonly ScalarSpec[] = [
  { field: 'system', unit: percent },
  { field: 'referral_bonus_percent', unit: percent },
  {
    field: 'global_withdraw_fee',
    unit: currencyOf('global_withdraw_currency'),
  },
  {
    field: 'global_minimum_withdraw',
    unit: currencyOf('global_withdraw_currency'),
  },
  { field: 'global_withdraw_currency' },
  { field: 'global_max_cap_mode', fallback: 'percent' },
  { field: 'global_max_cap_percent', unit: percent, fallback: 0 },
  {
    field: 'global_max_cap_amount',
    unit: currencyOf('global_max_cap_currency'),
    fallback: 0,
  },
  { field: 'global_max_cap_currency', fallback: 'THB' },
  { field: 'store', unit: percent },
  { field: 'minimum_withdraw' },
  { field: 'max_cap' },
  { field: 'fee_withdraw_thb', unit: fixed('THB'), mirrorsRegions: true },
  { field: 'minimum_withdraw_thb', unit: fixed('THB'), mirrorsRegions: true },
  { field: 'fee_withdraw_usd', unit: fixed('USD'), mirrorsRegions: true },
  { field: 'minimum_withdraw_usd', unit: fixed('USD'), mirrorsRegions: true },
  {
    field: 'withdraw_processing_days_min',
    unit: fixed('business days'),
    fallback: 3,
  },
  {
    field: 'withdraw_processing_days_max',
    unit: fixed('business days'),
    fallback: 5,
  },
];

type RegionRow = {
  id: string;
  countryCode: string;
  currency: string;
  feeWithdraw: number | null;
  minimumWithdraw: number | null;
  max_cap_mode: string;
  max_cap_percent: number;
  max_cap_amount: number;
  max_cap_currency: string;
};

type RegionSpec = {
  key: keyof RegionRow;
  unit?: (row: RegionRow) => string | undefined;
};

const REGION_FIELDS: readonly RegionSpec[] = [
  { key: 'countryCode' },
  { key: 'currency' },
  { key: 'feeWithdraw', unit: (row) => row.currency || undefined },
  { key: 'minimumWithdraw', unit: (row) => row.currency || undefined },
  { key: 'max_cap_mode' },
  { key: 'max_cap_percent', unit: () => '%' },
  { key: 'max_cap_amount', unit: (row) => row.max_cap_currency || undefined },
  { key: 'max_cap_currency' },
];

function scalar(value: unknown): number | string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value;
  return null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return scalar(a) === scalar(b);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function toRegionRow(raw: unknown): RegionRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Doc;
  const currency = text(row.currency);
  const number = (value: unknown, fallback: number | null) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  // Max cap defaults mirror the schema and `buildFeeRateUpdate`, so a stored
  // row that predates them does not read as changed on its next save.
  return {
    id: typeof row.id === 'string' ? row.id.trim() : '',
    countryCode: text(row.countryCode),
    currency,
    feeWithdraw: number(row.feeWithdraw, null),
    minimumWithdraw: number(row.minimumWithdraw, null),
    max_cap_mode: row.max_cap_mode === 'fixed' ? 'fixed' : 'percent',
    max_cap_percent: number(row.max_cap_percent, 0) ?? 0,
    max_cap_amount: number(row.max_cap_amount, 0) ?? 0,
    max_cap_currency: text(row.max_cap_currency) || currency,
  };
}

function regionRows(value: unknown): RegionRow[] {
  if (!Array.isArray(value)) return [];
  return value.map(toRegionRow).filter((row): row is RegionRow => row !== null);
}

function snapshot(row: RegionRow): FeeRegionSnapshot {
  return {
    currency: row.currency,
    feeWithdraw: row.feeWithdraw ?? 0,
    minimumWithdraw: row.minimumWithdraw ?? 0,
  };
}

function withUnits(
  change: FeeRateChange,
  fromUnit: string | undefined,
  toUnit: string | undefined,
): FeeRateChange {
  return {
    ...change,
    ...(fromUnit ? { from_unit: fromUnit } : {}),
    ...(toUnit ? { to_unit: toUnit } : {}),
  };
}

function diffRegions(beforeRaw: unknown, afterRaw: unknown): FeeRateChange[] {
  const remaining = regionRows(beforeRaw);
  const after = regionRows(afterRaw);
  const changes: FeeRateChange[] = [];
  const marketKey = (row: RegionRow) => `${row.countryCode}|${row.currency}`;

  for (const next of after) {
    // The same row by its id first; a client that re-generated ids is still
    // matched by its market, so an edit never reads as remove-and-add.
    let index = next.id ? remaining.findIndex((row) => row.id === next.id) : -1;
    if (index < 0) {
      index = remaining.findIndex((row) => marketKey(row) === marketKey(next));
    }
    if (index < 0) {
      changes.push({
        field: 'withdraw_regions',
        country: next.countryCode,
        from: null,
        to: snapshot(next),
      });
      continue;
    }
    const [previous] = remaining.splice(index, 1);
    for (const spec of REGION_FIELDS) {
      if (sameValue(previous[spec.key], next[spec.key])) continue;
      changes.push(
        withUnits(
          {
            field: `withdraw_regions.${spec.key}`,
            country: next.countryCode,
            from: scalar(previous[spec.key]),
            to: scalar(next[spec.key]),
          },
          spec.unit?.(previous),
          spec.unit?.(next),
        ),
      );
    }
  }

  for (const gone of remaining) {
    changes.push({
      field: 'withdraw_regions',
      country: gone.countryCode,
      from: snapshot(gone),
      to: null,
    });
  }
  return changes;
}

/**
 * The values a fee save moves: `before` is the stored record (or `{}` when
 * none exists yet), `update` the `$set` that `buildFeeRateUpdate` produced.
 * Only fields the save sends are compared. A save that moves nothing returns
 * an empty list.
 */
export function diffFeeRate(
  before: Doc | null | undefined,
  update: Doc,
): FeeRateChange[] {
  const stored: Doc = { ...(before ?? {}) };
  for (const spec of SCALAR_FIELDS) {
    if (spec.fallback !== undefined && scalar(stored[spec.field]) === null) {
      stored[spec.field] = spec.fallback;
    }
  }
  const merged: Doc = { ...stored, ...update };
  const sendsRegions = update.withdraw_regions !== undefined;
  const changes: FeeRateChange[] = [];

  for (const spec of SCALAR_FIELDS) {
    if (!(spec.field in update)) continue;
    // The flat THB/USD columns are copies of the TH and US rows; the row
    // change already says it, once.
    if (spec.mirrorsRegions && sendsRegions) continue;
    if (sameValue(stored[spec.field], update[spec.field])) continue;
    changes.push(
      withUnits(
        {
          field: spec.field,
          from: scalar(stored[spec.field]),
          to: scalar(update[spec.field]),
        },
        spec.unit?.(stored),
        spec.unit?.(merged),
      ),
    );
  }

  if (sendsRegions) {
    changes.push(
      ...diffRegions(stored.withdraw_regions, update.withdraw_regions),
    );
  }
  return changes;
}

const FIELD_LABELS: Record<string, string> = {
  system: 'Cashback fee',
  referral_bonus_percent: 'Referral bonus',
  global_withdraw_fee: 'Default withdrawal fee',
  global_minimum_withdraw: 'Default minimum withdrawal',
  global_withdraw_currency: 'Default withdrawal currency',
  global_max_cap_mode: 'Max cap type',
  global_max_cap_percent: 'Max cap',
  global_max_cap_amount: 'Max cap amount',
  global_max_cap_currency: 'Max cap currency',
  store: 'Store fee',
  minimum_withdraw: 'Minimum withdrawal (legacy)',
  max_cap: 'Max cap (legacy)',
  fee_withdraw_thb: 'Withdrawal fee (THB)',
  minimum_withdraw_thb: 'Minimum withdrawal (THB)',
  fee_withdraw_usd: 'Withdrawal fee (USD)',
  minimum_withdraw_usd: 'Minimum withdrawal (USD)',
  withdraw_processing_days_min:
    'Withdrawal processing time, from (business days)',
  withdraw_processing_days_max:
    'Withdrawal processing time, to (business days)',
  'withdraw_regions.countryCode': 'Country',
  'withdraw_regions.currency': 'Currency',
  'withdraw_regions.feeWithdraw': 'Withdrawal fee',
  'withdraw_regions.minimumWithdraw': 'Minimum withdrawal',
  'withdraw_regions.max_cap_mode': 'Max cap type',
  'withdraw_regions.max_cap_percent': 'Max cap',
  'withdraw_regions.max_cap_amount': 'Max cap amount',
  'withdraw_regions.max_cap_currency': 'Max cap currency',
};

function describeValue(value: FeeRateChangeValue, unit?: string): string {
  if (value === null) return 'not set';
  if (typeof value === 'object') {
    return `${value.feeWithdraw} ${value.currency} fee, ${value.minimumWithdraw} ${value.currency} minimum`;
  }
  if (unit === '%') return `${value}%`;
  return unit ? `${value} ${unit}` : String(value);
}

function describeChange(change: FeeRateChange): string {
  if (change.field === 'withdraw_regions') {
    return change.to !== null
      ? `Added ${change.country} (${describeValue(change.to)})`
      : `Removed ${change.country} (${describeValue(change.from)})`;
  }
  const label = FIELD_LABELS[change.field] ?? change.field;
  const where = change.country ? ` · ${change.country}` : '';
  return `${label}${where} ${describeValue(change.from, change.from_unit)} → ${describeValue(change.to, change.to_unit)}`;
}

const SUMMARY_MAX_CHANGES = 6;

/** The one line the Platform Activity page shows for a fee save. */
export function summarizeFeeRateChanges(changes: FeeRateChange[]): string {
  const shown = changes.slice(0, SUMMARY_MAX_CHANGES).map(describeChange);
  const more = changes.length - shown.length;
  return `Fee structure: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** An activity log row, as the Fee structure page reads it. */
export function toFeeRateHistoryEntry(row: Doc): FeeRateHistoryEntry {
  const metadata =
    row.metadata && typeof row.metadata === 'object'
      ? (row.metadata as Doc)
      : {};
  const occurred = row.occurred_at;
  const occurredAt =
    occurred instanceof Date
      ? occurred.toISOString()
      : typeof occurred === 'string'
        ? occurred
        : null;
  return {
    id: String(row._id ?? ''),
    occurred_at: occurredAt,
    actor: {
      id: nonEmpty(row.actor_id),
      label: nonEmpty(row.actor_label),
      role: nonEmpty(metadata.actor_role),
    },
    changes: Array.isArray(metadata.changes)
      ? (metadata.changes as FeeRateChange[])
      : [],
  };
}
