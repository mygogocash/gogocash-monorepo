import {
  programmeKeyOf,
  programmeRulesStatus,
  storedTermsReading,
  type OperatorRules,
  type PartnerTermsReading,
  type ProgrammeKey,
  type ProgrammeRulesState,
  type ProgrammeRulesStatus,
} from './programme-rules.policy';
import {
  isPromotionMethod,
  type PromotionMethod,
} from './programme-rules.terms';

/**
 * #3130 slice D: pure helpers shared by the API (go-live gate, admin panel,
 * admin report) and the read-only audit script, so they read the same
 * records the same way.
 */

/** A `programme_rules` row as stored (lean). */
export type ProgrammeRulesRow = {
  _id?: unknown;
  source?: unknown;
  programme_id?: unknown;
  kind?: unknown;
  sequence?: unknown;
  allowed_methods?: unknown;
  prohibited_methods?: unknown;
  cashback?: unknown;
  recorded_at?: unknown;
  programme_name?: unknown;
  terms_hash?: unknown;
  terms_text?: unknown;
  parse_status?: unknown;
  source_url?: unknown;
  checked_on?: unknown;
  note?: unknown;
  recorded_by_label?: unknown;
  against_terms_hash?: unknown;
  contradicts_partner_terms?: unknown;
};

/** The offer fields the rules read. */
export type ProgrammeRulesOfferRow = {
  _id?: unknown;
  source?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  partner_display_name?: unknown;
  partner_description?: unknown;
  description?: unknown;
  countries?: unknown;
  countries_iso?: unknown;
  cashback_allowed?: unknown;
};

export const PROGRAMME_RULES_OFFER_FIELDS =
  '_id source offer_id offer_name offer_name_display partner_display_name partner_description description countries countries_iso cashback_allowed';

/**
 * The report keeps this many live offers. The read asks for one more so the
 * service can say the list was truncated.
 */
export const PROGRAMME_RULES_REPORT_MAX_OFFERS = 2000;

function methods(value: unknown): PromotionMethod[] {
  return Array.isArray(value) ? value.filter(isPromotionMethod) : [];
}

function dateOrNull(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function sequenceOf(row: ProgrammeRulesRow | null | undefined): number {
  const value = Number(row?.sequence);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** The operator's record, or null for a missing or malformed row. */
function operatorRulesFromRow(
  row: ProgrammeRulesRow | null | undefined,
): OperatorRules | null {
  if (!row) return null;
  const cashback = row.cashback;
  const checkedOn = dateOrNull(row.checked_on);
  const recordedAt = dateOrNull(row.recorded_at);
  if (
    (cashback !== 'allowed' && cashback !== 'prohibited') ||
    !checkedOn ||
    !recordedAt
  ) {
    return null;
  }
  return {
    sequence: sequenceOf(row),
    cashback,
    allowed_methods: methods(row.allowed_methods),
    prohibited_methods: methods(row.prohibited_methods),
    source_url: textOrNull(row.source_url) ?? '',
    checked_on: checkedOn,
    recorded_at: recordedAt,
    recorded_by_label: textOrNull(row.recorded_by_label),
    note: textOrNull(row.note),
    against_terms_hash: textOrNull(row.against_terms_hash),
  };
}

/** A partner-terms record as a reading, or null for a malformed row. */
function termsReadingFromRow(
  row: ProgrammeRulesRow | null | undefined,
): PartnerTermsReading | null {
  const hash = textOrNull(row?.terms_hash);
  if (!row || !hash) return null;
  const cashback =
    row.cashback === 'allowed' || row.cashback === 'prohibited'
      ? row.cashback
      : 'unknown';
  return {
    from: 'sync',
    terms_hash: hash,
    cashback,
    allowed_methods: methods(row.allowed_methods),
    prohibited_methods: methods(row.prohibited_methods),
    parse_status: row.parse_status === 'parsed' ? 'parsed' : 'unparsed',
    seen_at: dateOrNull(row.recorded_at),
    sequence: sequenceOf(row) || null,
  };
}

/**
 * A programme's state: the latest operator record, and the latest
 * partner-terms record or, before the sync has written one, the offer row's
 * stored partner copy.
 */
export function programmeRulesState(
  offer: ProgrammeRulesOfferRow,
  latestOperator: ProgrammeRulesRow | null | undefined,
  latestTerms: ProgrammeRulesRow | null | undefined,
): ProgrammeRulesState {
  return {
    operator: operatorRulesFromRow(latestOperator),
    partnerTerms: termsReadingFromRow(latestTerms) ?? storedTermsReading(offer),
  };
}

/** Latest row per programme id from any number of rows of one kind. */
export function latestBySequence(
  rows: readonly ProgrammeRulesRow[],
): Map<string, ProgrammeRulesRow> {
  const latest = new Map<string, ProgrammeRulesRow>();
  for (const row of rows) {
    const id = typeof row.programme_id === 'string' ? row.programme_id : '';
    if (!id) continue;
    const current = latest.get(id);
    if (!current || sequenceOf(row) > sequenceOf(current)) latest.set(id, row);
  }
  return latest;
}

export function offerDisplayName(offer: ProgrammeRulesOfferRow): string {
  for (const value of [
    offer.offer_name_display,
    offer.offer_name,
    offer.partner_display_name,
  ]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export type ProgrammeRulesReportRow = {
  offer_id: string;
  name: string;
  source: string;
  programme_id: string | null;
  countries: string[];
  /** "Partner allows cashback" (#3112): true, false, or null when unanswered. */
  cashback_allowed: boolean | null;
  checked_on: string | null;
  rules_cashback: ProgrammeRulesStatus['cashback'];
  partner_terms_cashback: ProgrammeRulesStatus['partner_terms_cashback'];
  partner_terms_from: PartnerTermsReading['from'] | null;
  prohibited_methods: PromotionMethod[];
} & Pick<
  ProgrammeRulesStatus,
  | 'has_rules'
  | 'go_live_block'
  | 'terms_changed_since_check'
  | 'recheck_due'
  | 'prohibits_cashback'
>;

function countriesOf(offer: ProgrammeRulesOfferRow): string[] {
  if (Array.isArray(offer.countries_iso) && offer.countries_iso.length > 0) {
    return offer.countries_iso.filter(
      (code): code is string => typeof code === 'string',
    );
  }
  return typeof offer.countries === 'string' && offer.countries.trim()
    ? [offer.countries.trim()]
    : [];
}

export function programmeRulesReportRow(
  offer: ProgrammeRulesOfferRow,
  key: ProgrammeKey | null,
  state: ProgrammeRulesState,
  now: Date,
): ProgrammeRulesReportRow {
  const status = programmeRulesStatus(state, now);
  const prohibited = state.operator
    ? state.operator.prohibited_methods
    : (state.partnerTerms?.prohibited_methods ?? []);
  return {
    offer_id: String(offer._id ?? ''),
    name: offerDisplayName(offer),
    source: key?.source ?? '',
    programme_id: key?.programme_id ?? null,
    countries: countriesOf(offer),
    cashback_allowed:
      typeof offer.cashback_allowed === 'boolean'
        ? offer.cashback_allowed
        : null,
    checked_on: state.operator
      ? state.operator.checked_on.toISOString().slice(0, 10)
      : null,
    rules_cashback: status.cashback,
    partner_terms_cashback: status.partner_terms_cashback,
    partner_terms_from: state.partnerTerms?.from ?? null,
    prohibited_methods: prohibited,
    has_rules: status.has_rules,
    go_live_block: status.go_live_block,
    terms_changed_since_check: status.terms_changed_since_check,
    recheck_due: status.recheck_due,
    prohibits_cashback: status.prohibits_cashback,
  };
}

export type ProgrammeRulesReportCounts = {
  live: number;
  prohibits_cashback: number;
  no_rules: number;
  terms_changed: number;
  recheck_due: number;
};

/** Most urgent first: prohibits cashback, terms changed, no rules, re-check. */
export function sortAndCountReportRows(rows: ProgrammeRulesReportRow[]): {
  rows: ProgrammeRulesReportRow[];
  counts: ProgrammeRulesReportCounts;
} {
  const rank = (row: ProgrammeRulesReportRow) =>
    row.prohibits_cashback
      ? 0
      : row.terms_changed_since_check
        ? 1
        : !row.has_rules
          ? 2
          : row.recheck_due
            ? 3
            : 4;
  const sorted = [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.name.localeCompare(b.name) ||
      a.offer_id.localeCompare(b.offer_id),
  );
  return {
    rows: sorted,
    counts: {
      live: rows.length,
      prohibits_cashback: rows.filter((row) => row.prohibits_cashback).length,
      no_rules: rows.filter((row) => !row.has_rules).length,
      terms_changed: rows.filter((row) => row.terms_changed_since_check).length,
      recheck_due: rows.filter((row) => row.recheck_due).length,
    },
  };
}

/** Keys of many offers, grouped by source for one query per source. */
export function programmeIdsBySource(
  offers: readonly ProgrammeRulesOfferRow[],
): Map<string, string[]> {
  const bySource = new Map<string, Set<string>>();
  for (const offer of offers) {
    const key = programmeKeyOf(offer);
    if (!key) continue;
    const ids = bySource.get(key.source) ?? new Set<string>();
    ids.add(key.programme_id);
    bySource.set(key.source, ids);
  }
  return new Map([...bySource].map(([source, ids]) => [source, [...ids]]));
}
