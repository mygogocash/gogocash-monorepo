import { join, parse } from 'node:path';

import { IMPACT_TRUSTED_TRACKING_HOSTS } from 'src/affiliate/tracking-link-authority';
import {
  DEFAULT_SYSTEM_FEE_PERCENT,
  memberCeiling,
  resolveMemberRateFeePercent,
} from 'src/offer/member-rate-rule';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { isValidImpactTrackingLink } from './impact-tracking-link';

/**
 * Portal CSV → Offer seed for Impact Active contracts.
 *
 * Inserts are review candidates (`pending_review` + `disabled: true`), never
 * customer-Live. Tracking link and advertiser URL stay distinct: the Impact
 * hop is `tracking_link`; the merchant site is `preview_url` / merchant_domains.
 *
 * Any My Brands export works: columns are read by header name (case and
 * padding ignored, extra columns ignored) and a missing required column stops
 * the run. A programme's currency comes from the file's currency column when
 * the file has one; USD is only the stated fallback for a blank cell or a file
 * with no such column, and every row that used it is marked
 * (`currencySource: 'fallback'`). A currency cell that is not a three-letter
 * code refuses its row rather than store USD for a programme that said
 * otherwise, because a re-run never corrects a stored currency.
 *
 * Rates (#3112): the partner's percent is kept as the partner's terms
 * (`commissions`, one `{ Commission }` row, as bulk attach stores it), so the
 * member-rate check can compare against it. The member
 * rate (`commission_store`) is the low end of the first percent (or range)
 * the payout text states, x (1 - Fee Structure system fee), cut to 2 decimals
 * by the one server rule (`memberCeiling`). For a single range, the low end
 * never promises more than the partner pays on any sale, and the check
 * compares against the top of the range. Two kinds of payout seed no member
 * rate, because the first percent is not the rate for every event: one that
 * states a later percent below the first (an event pays less), and one that
 * states a non-zero fixed amount before the first percent (that event pays a
 * fixed amount). An admin sets a rate from the Impact terms before go-live. A
 * rate that cuts to 0, and a payout with no percent, seed no member rate
 * either.
 */

const IMPACT_TRACKING_HOST_SUFFIXES = IMPACT_TRUSTED_TRACKING_HOSTS;

/** The currency a row takes when the file gives none. Stated, never silent. */
export const IMPACT_FALLBACK_CURRENCY = 'USD';

/** Whether a seed's currency came from the file or from the fallback. */
export type ImpactCurrencySource = 'file' | 'fallback';

/** The reasons one row can fail the seed's own checks. */
export type ImpactSeedRefusal =
  | 'not_active'
  | 'invalid_program_id'
  | 'missing_name'
  | 'unsafe_tracking_link'
  | 'untrusted_tracking_host'
  | 'invalid_currency';

export type ImpactCsvContract = {
  advertiserUrl: string;
  category: string;
  programId: number;
  programName: string;
  contractStatus: string;
  trackingLink: string;
  allowsDeepLinking: boolean;
  payout: string;
  /** The currency cell as written. Absent when the file has no currency column. */
  currency?: string;
};

export type ImpactOfferSeedDoc = {
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  source: 'impact';
  status: 'pending_review';
  disabled: true;
  sync_mode: 'managed';
  partner_availability: 'available';
  affiliate_network_id: 'impact';
  tracking_link: string;
  preview_url?: string;
  merchant_domains?: string[];
  categories: string;
  allows_deep_linking: boolean;
  currency: string;
  commissions?: { Commission: string }[];
  commission_store?: number;
  partner_display_name: string;
};

export type ImpactIngestCliOptions = {
  apply: boolean;
  confirm: boolean;
  writeSeed: boolean;
  /** The My Brands export to read, as typed. The caller resolves it. */
  file: string;
};

const IMPACT_INGEST_FLAGS: readonly string[] = [
  '--apply',
  '--confirm',
  '--dry-run',
  '--write-seed',
];

/**
 * One export path is required: no default file, so a run can never read a
 * stale export by omission. An option this parser does not know is an error,
 * so a typo cannot quietly drop a flag.
 */
export function parseImpactIngestCliOptions(
  argv: readonly string[],
): ImpactIngestCliOptions {
  const files: string[] = [];
  for (const arg of argv) {
    if (!arg.startsWith('-')) {
      files.push(arg);
    } else if (!IMPACT_INGEST_FLAGS.includes(arg)) {
      throw new Error(
        `Unknown option "${arg}". Options: ${IMPACT_INGEST_FLAGS.join(', ')}.`,
      );
    }
  }
  if (files.length === 0) {
    throw new Error(
      'A My Brands export path is required, for example: npm run ingest:impact-active:dry -w gogocash-api -- /path/to/export.csv',
    );
  }
  if (files.length > 1) {
    throw new Error(
      `Expected one export path, got ${files.length}: ${quotedList(files)}.`,
    );
  }
  const apply = argv.includes('--apply');
  const dryRun = argv.includes('--dry-run');
  return {
    apply: apply && !dryRun,
    confirm: argv.includes('--confirm'),
    writeSeed: argv.includes('--write-seed'),
    file: files[0],
  };
}

/**
 * Where `--write-seed` puts its JSON: next to the export, named after it. It
 * never lands on the committed 6 Sep seed, which a test pins to that CSV.
 */
export function seedPathFor(csvPath: string): string {
  const { dir, name } = parse(csvPath);
  return join(dir, `${name}.seed.json`);
}

function quotedList(items: readonly string[]): string {
  return items.map((item) => `"${item}"`).join(', ');
}

function hostnameOf(url: string): string | null {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function isImpactTrackingHost(host: string): boolean {
  return IMPACT_TRACKING_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

export function merchantDomainFromAdvertiserUrl(url: string): string | null {
  const host = hostnameOf(url);
  if (!host || isImpactTrackingHost(host)) return null;
  return host;
}

export function parseImpactPayoutRate(payoutText: string): {
  minRate: number;
  maxRate: number;
  rateLabel: string;
  /** #3112: true only when the payout states a percent, the one rate the seed stores. */
  isPercent: boolean;
} {
  if (!payoutText.trim()) {
    return { minRate: 0, maxRate: 0, rateLabel: '0%', isPercent: false };
  }
  const percentMatch = payoutText.match(
    /(\d+(?:\.\d+)?)\s*%\s*(?:-\s*(\d+(?:\.\d+)?)\s*%)?/,
  );
  if (percentMatch) {
    const min = Number.parseFloat(percentMatch[1]);
    const max = percentMatch[2] ? Number.parseFloat(percentMatch[2]) : min;
    return {
      minRate: min,
      maxRate: max,
      rateLabel: min === max ? `${min}%` : `${min}% - ${max}%`,
      isPercent: true,
    };
  }
  return {
    minRate: 0,
    maxRate: 0,
    rateLabel: payoutText.slice(0, 30),
    isPercent: false,
  };
}

/**
 * #3112: true when a percent later in the payout is below the first one. The
 * seed stores the low end of the first percent as the member rate, so a payout
 * whose later event pays less gets no member rate.
 */
function laterPercentBelow(payoutText: string, firstPercent: number): boolean {
  const percents = payoutText.match(/\d+(?:\.\d+)?\s*%/g) ?? [];
  return percents.some((percent) => Number.parseFloat(percent) < firstPercent);
}

/**
 * #3112: true when the payout states a non-zero currency amount before its
 * first percent, for example "Online Sale: EUR30.00,5%-8%". That event pays a
 * fixed amount, so the first percent is not the rate for every event and the
 * seed stores no member rate. A zero amount ("Sign Up: USD0.00") pays nothing
 * and does not count.
 */
function amountBeforeFirstPercent(payoutText: string): boolean {
  const firstPercentAt = payoutText.search(/\d+(?:\.\d+)?\s*%/);
  if (firstPercentAt < 0) return false;
  const amounts =
    payoutText
      .slice(0, firstPercentAt)
      .match(/(?:\b[A-Z]{3}|[$€£¥฿])\s?\d+(?:\.\d+)?/g) ?? [];
  return amounts.some(
    (amount) => Number.parseFloat(amount.replace(/^\D+/, '')) > 0,
  );
}

/**
 * A currency cell is a three-letter code. It is checked before upper-casing,
 * so no locale case mapping can turn junk into a valid-looking code.
 */
const CURRENCY_CELL = /^[A-Za-z]{3}$/;

export function buildImpactOfferSeed(
  input: ImpactCsvContract,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
):
  | {
      ok: true;
      offer: ImpactOfferSeedDoc;
      currencySource: ImpactCurrencySource;
    }
  | { ok: false; reason: ImpactSeedRefusal } {
  if (input.contractStatus !== 'Active') {
    return { ok: false, reason: 'not_active' };
  }
  if (!Number.isFinite(input.programId) || input.programId <= 0) {
    return { ok: false, reason: 'invalid_program_id' };
  }
  const name = input.programName.trim();
  if (!name) return { ok: false, reason: 'missing_name' };

  const tracking = safeTrackingUrlOrNull(input.trackingLink);
  if (!tracking) return { ok: false, reason: 'unsafe_tracking_link' };
  if (!isValidImpactTrackingLink(tracking)) {
    return { ok: false, reason: 'untrusted_tracking_host' };
  }

  const currencyCell = (input.currency ?? '').trim();
  if (currencyCell !== '' && !CURRENCY_CELL.test(currencyCell)) {
    return { ok: false, reason: 'invalid_currency' };
  }
  const currencySource: ImpactCurrencySource =
    currencyCell === '' ? 'fallback' : 'file';

  const advertiser = safeTrackingUrlOrNull(input.advertiserUrl);
  const merchantDomain = advertiser
    ? merchantDomainFromAdvertiserUrl(advertiser)
    : null;
  const rate = parseImpactPayoutRate(input.payout);

  const offer: ImpactOfferSeedDoc = {
    offer_id: input.programId,
    merchant_id: input.programId,
    offer_name: name,
    source: 'impact',
    status: 'pending_review',
    disabled: true,
    sync_mode: 'managed',
    partner_availability: 'available',
    affiliate_network_id: 'impact',
    tracking_link: tracking,
    categories: input.category.trim() || 'General',
    allows_deep_linking: input.allowsDeepLinking,
    currency:
      currencySource === 'file'
        ? currencyCell.toUpperCase()
        : IMPACT_FALLBACK_CURRENCY,
    partner_display_name: name,
  };
  if (advertiser && merchantDomain) {
    offer.preview_url = advertiser;
    offer.merchant_domains = [merchantDomain];
  }
  // #3112: keep the partner's percent so the member-rate check can compare
  // against it. The member rate is the low end of the first percent, so it is
  // seeded only when no later percent is lower and no fixed amount comes first
  // (module comment).
  if (rate.isPercent) {
    offer.commissions = [{ Commission: rate.rateLabel }];
    const member = memberCeiling(rate.minRate, feePercent);
    if (
      member > 0 &&
      !laterPercentBelow(input.payout, rate.minRate) &&
      !amountBeforeFirstPercent(input.payout)
    ) {
      offer.commission_store = member;
    }
  }
  return { ok: true, offer, currencySource };
}

/**
 * #3112: the upsert the ingest script sends for one seed row. Everything a
 * reviewer decides (status, the live switch, "Partner allows cashback",
 * both rates and the link) is written on insert only, so a re-run never
 * replaces a reviewed value; a re-run refreshes only the sync stamp and the
 * managed-source markers (`source`, `sync_mode`, `affiliate_network_id`).
 */
export function impactSeedUpsert(
  offer: ImpactOfferSeedDoc,
  now: Date,
): {
  filter: { source: 'impact'; offer_id: number };
  update: {
    $set: Record<string, unknown>;
    $setOnInsert: Record<string, unknown>;
  };
} {
  return {
    filter: { source: 'impact', offer_id: offer.offer_id },
    update: {
      $set: {
        source: 'impact',
        sync_mode: 'managed',
        partner_last_synced_at: now,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
        affiliate_network_id: 'impact',
      },
      $setOnInsert: {
        offer_id: offer.offer_id,
        merchant_id: offer.merchant_id,
        offer_name: offer.offer_name,
        provider_external_id: String(offer.offer_id),
        status: 'pending_review',
        disabled: true,
        // Seeded on insert only, so a re-run never revives a hidden programme.
        partner_availability: 'available',
        // #3112: "Partner allows cashback" starts unanswered.
        cashback_allowed: null,
        tracking_link: offer.tracking_link,
        ...(offer.preview_url ? { preview_url: offer.preview_url } : {}),
        ...(offer.merchant_domains
          ? { merchant_domains: offer.merchant_domains }
          : {}),
        categories: offer.categories,
        allows_deep_linking: offer.allows_deep_linking,
        currency: offer.currency,
        partner_display_name: offer.partner_display_name,
        ...(offer.commissions ? { commissions: offer.commissions } : {}),
        ...(offer.commission_store != null
          ? { commission_store: offer.commission_store }
          : {}),
      },
    },
  };
}

type CsvRecord = {
  cells: string[];
  /** The record's row as a spreadsheet numbers it: the header is row 1, and blank lines count. */
  row: number;
};

/**
 * RFC-style CSV parser that keeps quoted newlines inside a field. Cells are
 * trimmed, which also drops a leading byte order mark. A record with no text
 * in any cell is dropped, but still takes its row number.
 */
function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let row = 1;
  const endRecord = (): void => {
    cells.push(field.trim());
    if (cells.some((cell) => cell !== '')) records.push({ cells, row });
    cells = [];
    field = '';
    row += 1;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && inQuotes && next === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      cells.push(field.trim());
      field = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && next === '\n') i++;
      endRecord();
    } else {
      field += char;
    }
  }
  if (field || cells.length) endRecord();
  return records;
}

/** The columns every export must have, by the header the portal prints. */
const COLUMN_LABELS = {
  advertiserUrl: 'Advertiser URL',
  category: 'Advertiser Category',
  programId: 'Program ID',
  programName: 'Program Name',
  contractStatus: 'Contract Status',
  trackingLink: 'Tracking Link',
  allowsDeepLinking: 'Allows Deep Linking',
  payout: 'Payout',
} as const;
type ColumnField = keyof typeof COLUMN_LABELS;

/**
 * The optional currency column. The 6 Sep export has none, so the portal's own
 * name for it is unconfirmed: a file that names it differently reads as having
 * no currency column, and the summary lists the headers it did have.
 */
const CURRENCY_COLUMN = 'Currency';

function headerKey(cell: string): string {
  return cell.trim().replace(/\s+/g, ' ').toLowerCase();
}

function locateColumns(headers: string[]): {
  index: Record<ColumnField, number>;
  currency: number | null;
} {
  const positions = new Map<string, number[]>();
  headers.forEach((header, at) => {
    const key = headerKey(header);
    positions.set(key, [...(positions.get(key) ?? []), at]);
  });
  const find = (label: string): number[] =>
    positions.get(headerKey(label)) ?? [];
  const required = (
    Object.entries(COLUMN_LABELS) as [ColumnField, string][]
  ).map(([field, label]) => ({ field, label, at: find(label) }));
  const missing = required.filter((column) => column.at.length === 0);
  if (missing.length > 0) {
    throw new Error(
      `Impact export is missing required column(s): ${quotedList(missing.map((column) => column.label))}. Columns found: ${quotedList(headers)}.`,
    );
  }
  const currency = find(CURRENCY_COLUMN);
  const repeated = [...required, { label: CURRENCY_COLUMN, at: currency }].find(
    (column) => column.at.length > 1,
  );
  if (repeated) {
    throw new Error(
      `Impact export has more than one "${repeated.label}" column. Keep one.`,
    );
  }
  return {
    index: Object.fromEntries(
      required.map((column) => [column.field, column.at[0]]),
    ) as Record<ColumnField, number>,
    currency: currency[0] ?? null,
  };
}

/** Why a row is not written. The two intake-level reasons sit beside the seed's own. */
export type ImpactIntakeReason =
  ImpactSeedRefusal | 'duplicate_program_id' | 'malformed_row';

/**
 * `candidate`: would be written. `skipped`: nothing to do by design (the
 * contract is not Active, or an earlier row already holds the Program ID).
 * `refused`: an Active row an operator should look at.
 */
export type ImpactIntakeDecision =
  | {
      kind: 'candidate';
      offer: ImpactOfferSeedDoc;
      currencySource: ImpactCurrencySource;
    }
  | { kind: 'skipped' | 'refused'; reason: ImpactIntakeReason };

export type ImpactIntakeRow = {
  /** Spreadsheet row: the header is row 1. */
  row: number;
  /** The Program ID cell as written, so a refused row can be found. */
  programId: string;
  programName: string;
  decision: ImpactIntakeDecision;
};

export type ImpactIntakePlan = {
  /** The header cells as found. */
  headers: string[];
  /** The header the currency was read from, or null when the file has none. */
  currencyColumn: string | null;
  rows: ImpactIntakeRow[];
};

function decisionKindFor(reason: ImpactSeedRefusal): 'skipped' | 'refused' {
  return reason === 'not_active' ? 'skipped' : 'refused';
}

/**
 * Reads an export into one decision per data row, in file order. Throws when
 * the file has no header, lacks a required column, or names a column twice.
 * Of two Active rows for one Program ID the first wins, as the insert-only
 * upsert would make it; a row that is not itself a candidate never claims an ID.
 */
export function planImpactIntake(
  text: string,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): ImpactIntakePlan {
  const [header, ...records] = parseCsv(text);
  if (!header) throw new Error('The export has no header row.');
  const columns = locateColumns(header.cells);
  const claimed = new Set<number>();
  const rows = records.map((record): ImpactIntakeRow => {
    const cell = (field: ColumnField): string =>
      record.cells[columns.index[field]] ?? '';
    const identity = {
      row: record.row,
      programId: cell('programId'),
      programName: cell('programName'),
    };
    if (record.cells.length !== header.cells.length) {
      return {
        ...identity,
        decision: { kind: 'refused', reason: 'malformed_row' },
      };
    }
    const built = buildImpactOfferSeed(
      {
        advertiserUrl: cell('advertiserUrl'),
        category: cell('category'),
        programId: Number.parseInt(identity.programId, 10),
        programName: identity.programName,
        contractStatus: cell('contractStatus'),
        trackingLink: cell('trackingLink'),
        allowsDeepLinking: cell('allowsDeepLinking').toLowerCase() === 'true',
        payout: cell('payout'),
        // `!== null`, not truthiness: a currency column in position 0 is real.
        currency:
          columns.currency !== null
            ? (record.cells[columns.currency] ?? '')
            : undefined,
      },
      feePercent,
    );
    // `=== false`, not `!built.ok`: this project compiles without
    // strictNullChecks, where only a literal comparison narrows the union.
    if (built.ok === false) {
      return {
        ...identity,
        decision: { kind: decisionKindFor(built.reason), reason: built.reason },
      };
    }
    if (claimed.has(built.offer.offer_id)) {
      return {
        ...identity,
        decision: { kind: 'skipped', reason: 'duplicate_program_id' },
      };
    }
    claimed.add(built.offer.offer_id);
    return {
      ...identity,
      decision: {
        kind: 'candidate',
        offer: built.offer,
        currencySource: built.currencySource,
      },
    };
  });
  return {
    headers: header.cells,
    currencyColumn:
      columns.currency !== null ? header.cells[columns.currency] : null,
    rows,
  };
}

export function seedImpactOffersFromCsv(
  text: string,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): {
  offers: ImpactOfferSeedDoc[];
  skipped: { programId: number; reason: string }[];
} {
  const offers: ImpactOfferSeedDoc[] = [];
  const skipped: { programId: number; reason: string }[] = [];
  for (const { programId, decision } of planImpactIntake(text, feePercent)
    .rows) {
    if (decision.kind === 'candidate') {
      offers.push(decision.offer);
      continue;
    }
    const id = Number.parseInt(programId, 10);
    skipped.push({
      programId: Number.isFinite(id) ? id : 0,
      reason: decision.reason,
    });
  }
  return { offers, skipped };
}

/**
 * #3112: the seeds `--apply` writes. The member rate uses Fee Structure's
 * stored system fee, as payouts do; a missing or unusable fee falls back to
 * the 30% default (`resolveMemberRateFeePercent`).
 */
export function impactSeedsAtStoredFee(
  csvText: string,
  feeDoc: { system?: unknown } | null,
): ReturnType<typeof seedImpactOffersFromCsv> & { feePercent: number } {
  const feePercent = resolveMemberRateFeePercent(feeDoc?.system);
  return { ...seedImpactOffersFromCsv(csvText, feePercent), feePercent };
}
