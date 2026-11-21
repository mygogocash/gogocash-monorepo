import { fixedId, type Row } from './recording-effects';

/**
 * The rows of `admin-money-operations-refresh.recorded.mongo.spec.ts`, the
 * partner re-read routes (#6405 Part 1). Test-only: no production file
 * imports this.
 *
 * Everything is synthetic: a shop is "Synthetic Shop ...", an id is
 * `fixedId(0x30 to 0x3f, n)`, an Involve conversion id is 9xxx. Every amount
 * is an input of `packages/contracts/src/money-vectors.json`, except 1e-7 and
 * -1.5e-7 (in the spec): the preview writes a payout below a millionth
 * without an exponent, and no vector is that small.
 *
 * The step clock is 12:00 on 15/11/2099 in Bangkok (05:00 UTC), so 2099-11 is
 * the current month, 2099-12 a future one, and a month's edges are its first
 * and last instant in UTC, as the cohort reads place them.
 */
export const storedRow = (n: number) => fixedId(0x30, n);
const optimiseRow = (n: number) => fixedId(0x31, n);
const idRow = (n: number) => fixedId(0x32, n);

const at = (iso: string) => new Date(`2099-${iso}:00.000Z`);

function clean(row: Row): Row {
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

/** The month the refresh steps read. */
export const COHORT = '2099-10';
/** Ended in August: its open rows have not moved since 1 September. */
export const FROZEN_COHORT = '2099-08';
/** Ended in July with no open row. */
export const SETTLED_COHORT = '2099-07';
/** Ended in September: an open row moved five days before the clock. */
export const MOVING_COHORT = '2099-09';
/** A month we hold no row of. */
export const EMPTY_COHORT = '2099-06';

function involveRow(n: number, extra: Row = {}): Row {
  return clean({
    _id: storedRow(n),
    conversion_id: 9600 + n,
    source: 'involve',
    offer_id: 401,
    offer_name: 'Synthetic Shop 401',
    payout: 97.87,
    currency: 'THB',
    conversion_status: 'pending',
    datetime_conversion: at('10-15T03:00'),
    updatedAt: at('10-16T03:00'),
    ...extra,
  });
}

/**
 * What we store for the month the Involve cohort read counts
 * (`buildCohortAggregationPipeline`): rows 1 to 9 are counted, and each of
 * rows 10 to 16 differs from a counted row in one clause of its match (the
 * PR's decoy table).
 */
const MONTH: Row[] = [
  involveRow(1, { payout: 24.958 }),
  // A legacy row: no `source` at all.
  involveRow(2, { payout: 0.019, source: undefined }),
  // A legacy row whose `source` is stored as null.
  involveRow(3, { source: null, conversion_status: 'approved' }),
  involveRow(4, { conversion_status: 'paid' }),
  involveRow(5, { conversion_status: 'rejected' }),
  involveRow(6, { conversion_status: 'quarantined' }),
  // A status the read counts in the total only.
  involveRow(7, { conversion_status: 'processing' }),
  // The first and the last instant of the month.
  involveRow(8, { datetime_conversion: new Date('2099-10-01T00:00:00.000Z') }),
  involveRow(9, {
    datetime_conversion: new Date('2099-10-31T23:59:59.999Z'),
    conversion_status: 'approved',
  }),
  // A millisecond before the month, and the first instant of the next one.
  involveRow(10, {
    datetime_conversion: new Date('2099-09-30T23:59:59.999Z'),
  }),
  involveRow(11, {
    datetime_conversion: new Date('2099-11-01T00:00:00.000Z'),
  }),
  // Another network.
  involveRow(12, { source: 'optimise', conversion_id: 9612 }),
  // A minted bonus's id, which is not above 0.
  involveRow(13, { conversion_id: 0 }),
  // No order date: stored as null, and not stored at all.
  involveRow(14, { datetime_conversion: null }),
  involveRow(15, { datetime_conversion: undefined }),
  // Pending in another month we hold (the frozen one).
  involveRow(16, {
    datetime_conversion: at('08-10T03:00'),
    updatedAt: at('09-01T03:00'),
  }),
];

/** Rows of the other months the verdict steps read. */
const OTHER_MONTHS: Row[] = [
  involveRow(20, {
    datetime_conversion: at('08-12T03:00'),
    conversion_status: 'approved',
  }),
  involveRow(21, {
    datetime_conversion: at('07-12T03:00'),
    conversion_status: 'approved',
  }),
  involveRow(22, {
    datetime_conversion: at('07-13T03:00'),
    conversion_status: 'rejected',
  }),
  // Open, and moved five days before the clock.
  involveRow(23, {
    datetime_conversion: at('09-12T03:00'),
    updatedAt: at('11-10T03:00'),
  }),
];

function networkRow(n: number, source: string, extra: Row = {}): Row {
  return clean({
    _id: optimiseRow(n),
    conversion_id: 9700 + n,
    source,
    offer_id: 701,
    offer_name: 'Synthetic Shop 701',
    payout: 2.675,
    currency: 'THB',
    conversion_status: 'pending',
    datetime_conversion: at('10-15T03:00'),
    updatedAt: at('10-16T03:00'),
    ...extra,
  });
}

/**
 * Optimise and Accesstrade rows the other networks' month count reads
 * (`cohortStatsForSource`): its source, both date bounds and the offer.
 */
const NETWORK_MONTH: Row[] = [
  networkRow(1, 'optimise', {
    datetime_conversion: new Date('2099-10-01T00:00:00.000Z'),
  }),
  networkRow(2, 'optimise', {
    datetime_conversion: new Date('2099-10-31T23:59:59.999Z'),
    offer_id: 702,
  }),
  networkRow(3, 'optimise', {
    datetime_conversion: new Date('2099-09-30T23:59:59.999Z'),
  }),
  networkRow(4, 'optimise', {
    datetime_conversion: new Date('2099-11-01T00:00:00.000Z'),
  }),
  networkRow(5, 'optimise'),
  networkRow(6, 'accesstrade', { offer_id: 801 }),
  networkRow(7, 'accesstrade', { conversion_status: 'approved' }),
];

function heldById(n: number, extra: Row): Row {
  return clean({
    _id: idRow(n),
    conversion_id: 9800 + n,
    offer_id: 501,
    offer_name: 'Synthetic Shop 501',
    payout: 24.951,
    currency: 'THB',
    datetime_conversion: at('11-02T03:00'),
    updatedAt: at('11-03T03:00'),
    ...extra,
  });
}

/**
 * The rows the IDs box reads our status from (`involveStatusOf`): one per
 * branch of its `source` match, and rows one clause away from them.
 */
const BY_ID: Row[] = [
  heldById(1, { source: 'involve', conversion_status: 'pending' }),
  // Legacy: no `source`.
  heldById(2, { conversion_status: 'approved' }),
  // Legacy: `source` stored as null.
  heldById(3, { source: null, conversion_status: 'rejected' }),
  // Another network holds this id; we hold no Involve row of it.
  heldById(4, { source: 'optimise', conversion_status: 'approved' }),
  // A held row.
  heldById(6, { source: 'involve', conversion_status: 'quarantined' }),
  // A row with no status stored.
  heldById(7, { source: 'involve', conversion_status: undefined }),
];

/** The Involve conversion id of IDs-box row `n`, as the routes take it. */
export const byId = (n: number) => String(9800 + n);

/** Our stored `_id` of IDs-box row `n`, for a stand-in's write. */
export const byIdRow = (n: number) => idRow(n);

export const CONVERSIONS: Row[] = [
  ...MONTH,
  ...OTHER_MONTHS,
  ...NETWORK_MONTH,
  ...BY_ID,
];

/** A partner row the month preview reads, as Involve sends it. */
export function partnerRow(id: unknown, status: unknown, extra: Row = {}): Row {
  return clean({
    conversion_id: id,
    conversion_status: status,
    offer_id: 401,
    payout: 97.87,
    currency: 'THB',
    ...extra,
  });
}

/** One row of the month preview: the partner row, our stored status, the decision. */
export function previewRead(
  row: Row,
  storedStatus: unknown,
  decision:
    | 'ingest'
    | 'skip_final_outside_lookback'
    | 'skip_backwards'
    | 'skip_never_stored_before_floor' = 'ingest',
): Row {
  return { row, storedStatus, decision };
}
