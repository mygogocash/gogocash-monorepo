/**
 * READ-ONLY scan for #3129 item 4: live brands whose member rate is above what
 * the partner pays after the platform fee.
 *
 * THE RULE: a member rate never exceeds partner × (1 − system fee), cut (never
 * rounded up) to 2 decimals. Agoda showed 4.9% while the partner pays 4.2%
 * (member ceiling 2.94%); Express VPN showed 100% because a fixed USD amount
 * was typed as a percent. Nothing in the catalogue sync checks this, so this
 * scan finds every live brand that breaks it before members are promised money
 * we are not paid.
 *
 * WHAT IT CHECKS, per live offer (ACTIVE_OFFER_FILTER):
 *   - `commission_store` (the headline %) against the partner's highest %.
 *   - each cashback product_type row (`commission_info`, already net of the
 *     fee, or the feed key `minimum` when it is absent, as the app reads it)
 *     against the same % ceiling. Tagline rows carry no rate and are skipped.
 *   - each fixed-amount row (`pay_in: "cash"`, shown to members exactly as
 *     saved, with no fee cut) against the partner's highest amount in that
 *     currency, after the fee.
 * The partner's rates are read from every value in `commissions` (a percent,
 * a "0.49% - 2.45%" range (its top), or "USD 9.10").
 *
 * STATUSES:
 *   - ok                            nothing above its ceiling.
 *   - over_ceiling                  at least one value above its ceiling.
 *   - fixed_amount_shown_as_percent the headline % is above the % ceiling and
 *                                   the partner pays fixed amounts: an amount
 *                                   was almost certainly typed as a percent.
 *   - not_checkable                 a value has no partner rate to compare
 *                                   with; a person must look. Never "ok".
 *
 * It prints the admin fix per row and never writes: there is no write path,
 * and write flags are refused.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:member-rate-over-partner
 *   npm run audit:member-rate-over-partner -- --json
 */

import 'dotenv/config';

import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

/** Fee Structure's `system` percent when no fee row is configured. */
export const DEFAULT_SYSTEM_FEE_PERCENT = 30;

export type PartnerRate =
  | { kind: 'percent'; value: number }
  | { kind: 'amount'; currency: string; value: number };

export type MemberRateOfferRow = {
  source?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  commission_store?: unknown;
  commissions?: unknown;
  product_type?: unknown;
};

export type MemberRateStatus =
  'ok' | 'over_ceiling' | 'fixed_amount_shown_as_percent' | 'not_checkable';

export type MemberRateFinding = {
  /** `commission_store` or `product_type:<row name>`. */
  field: string;
  member: string;
  /** Null when there is no partner rate to compare with. */
  ceiling: string | null;
  fix: string;
};

export type MemberRateResult = {
  source: string;
  offer_id: number;
  name: string;
  status: MemberRateStatus;
  percent_ceiling: number | null;
  amount_ceilings: Record<string, number>;
  findings: MemberRateFinding[];
};

export type MemberRateSummary = {
  feePercent: number;
  results: MemberRateResult[];
};

const AMOUNT = /^([A-Z]{3})\s*([\d,]+(?:\.\d+)?)$/;
const PERCENT_OR_RANGE =
  /^(\d+(?:\.\d+)?)\s*%?(?:\s*[-–]\s*(\d+(?:\.\d+)?)\s*%?)?$/;

/** One partner value as a percent (a range reads as its top) or an amount. */
export function parsePartnerRate(value: unknown): PartnerRate | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0
      ? { kind: 'percent', value }
      : null;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim().toUpperCase();
  if (!text) return null;
  const amount = AMOUNT.exec(text);
  if (amount) {
    const parsed = Number(amount[2].replace(/,/g, ''));
    return Number.isFinite(parsed)
      ? { kind: 'amount', currency: amount[1], value: parsed }
      : null;
  }
  const percent = PERCENT_OR_RANGE.exec(text);
  if (percent && (text.includes('%') || !percent[2])) {
    const top = Math.max(Number(percent[1]), Number(percent[2] ?? percent[1]));
    return Number.isFinite(top) ? { kind: 'percent', value: top } : null;
  }
  return null;
}

/**
 * partner × (1 − fee/100), cut to 2 decimals. Integer arithmetic on 1/10000
 * units, so 4.2 → 2.94 (not 2.93 from 2.9399…) and 1.05 → 0.73 (not 0.74).
 */
export function memberCeiling(partner: number, feePercent: number): number {
  const units = Math.round(partner * 10000);
  const hundredths = Math.floor((units * (100 - feePercent)) / 10000 + 1e-9);
  return hundredths / 100;
}

function partnerRates(commissions: unknown): PartnerRate[] {
  if (!Array.isArray(commissions)) return [];
  const rates: PartnerRate[] = [];
  for (const entry of commissions) {
    const values =
      entry && typeof entry === 'object'
        ? Object.values(entry as Record<string, unknown>)
        : [entry];
    for (const value of values) {
      const rate = parsePartnerRate(value);
      if (rate) rates.push(rate);
    }
  }
  return rates;
}

function percentText(value: number): string {
  return `${Number(value.toFixed(2))}%`;
}

function amountText(currency: string, value: number): string {
  return `${currency} ${value.toFixed(2)}`;
}

function memberPercent(value: unknown): number | null {
  const rate = parsePartnerRate(value);
  return rate?.kind === 'percent' ? rate.value : null;
}

/** Classify one offer against its partner rates. Pure. */
export function classifyMemberRates(
  row: MemberRateOfferRow,
  feePercent: number,
): MemberRateResult {
  const rates = partnerRates(row.commissions);
  const percents = rates.filter((r) => r.kind === 'percent');
  const amounts = rates.filter(
    (r): r is Extract<PartnerRate, { kind: 'amount' }> => r.kind === 'amount',
  );
  const percent_ceiling = percents.length
    ? memberCeiling(Math.max(...percents.map((r) => r.value)), feePercent)
    : null;
  const amount_ceilings: Record<string, number> = {};
  for (const rate of amounts) {
    const ceiling = memberCeiling(rate.value, feePercent);
    amount_ceilings[rate.currency] = Math.max(
      amount_ceilings[rate.currency] ?? 0,
      ceiling,
    );
  }

  const findings: MemberRateFinding[] = [];
  let unchecked = false;
  let headlineLooksLikeAmount = false;

  const checkPercent = (field: string, value: number) => {
    if (value <= 0) return;
    if (percent_ceiling === null) {
      unchecked = true;
      findings.push({
        field,
        member: percentText(value),
        ceiling: null,
        fix: 'No partner percent to compare with: check the partner terms by hand.',
      });
      return;
    }
    if (value > percent_ceiling) {
      findings.push({
        field,
        member: percentText(value),
        ceiling: percentText(percent_ceiling),
        fix: `Set ${field} to at most ${percentText(percent_ceiling)}.`,
      });
      if (field === 'commission_store' && amounts.length > 0) {
        headlineLooksLikeAmount = true;
      }
    }
  };

  const store = memberPercent(row.commission_store);
  if (store !== null) checkPercent('commission_store', store);

  const productRows = Array.isArray(row.product_type) ? row.product_type : [];
  for (const raw of productRows) {
    if (!raw || typeof raw !== 'object') continue;
    const product = raw as Record<string, unknown>;
    // A tagline is a heading with no rate; the app never shows it as one.
    if (product.is_tagline === true) continue;
    const name = String(product.name ?? '').trim() || '(unnamed)';
    const field = `product_type:${name}`;
    if (product.pay_in === 'cash') {
      const amount = Number(product.amount);
      const currency = String(product.currency ?? '')
        .trim()
        .toUpperCase();
      if (!Number.isFinite(amount) || amount <= 0 || !currency) continue;
      const ceiling = amount_ceilings[currency];
      if (ceiling === undefined) {
        unchecked = true;
        findings.push({
          field,
          member: amountText(currency, amount),
          ceiling: null,
          fix: `The partner pays no ${currency} amount: check the partner terms by hand.`,
        });
      } else if (amount > ceiling) {
        findings.push({
          field,
          member: amountText(currency, amount),
          ceiling: amountText(currency, ceiling),
          fix: `Enter the member amount: at most ${amountText(currency, ceiling)}.`,
        });
      }
      continue;
    }
    // The app reads `commission_info`, then the feed key `minimum` (#516).
    const percent =
      memberPercent(product.commission_info) ?? memberPercent(product.minimum);
    if (percent !== null) checkPercent(field, percent);
  }

  const over = findings.some((finding) => finding.ceiling !== null);
  const status: MemberRateStatus = headlineLooksLikeAmount
    ? 'fixed_amount_shown_as_percent'
    : over
      ? 'over_ceiling'
      : unchecked
        ? 'not_checkable'
        : 'ok';

  return {
    source:
      row.source === undefined || row.source === null
        ? 'involve'
        : String(row.source),
    offer_id: Number(row.offer_id),
    name: String(row.offer_name_display || row.offer_name || ''),
    status,
    percent_ceiling,
    amount_ceilings,
    findings,
  };
}

const STATUS_ORDER: MemberRateStatus[] = [
  'fixed_amount_shown_as_percent',
  'over_ceiling',
  'not_checkable',
  'ok',
];

export function formatMemberRateReport(summary: MemberRateSummary): string {
  const lines = [
    `Member rate above partner × (1 − ${summary.feePercent}% fee), cut to 2 decimals (#3129) - read-only`,
    '',
  ];
  const counts = STATUS_ORDER.map(
    (status) =>
      `${status} ${summary.results.filter((r) => r.status === status).length}`,
  );
  lines.push(
    `  ${summary.results.length} live offers: ${counts.join(', ')}`,
    '',
  );
  const flagged = [...summary.results]
    .filter((result) => result.status !== 'ok')
    .sort(
      (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
    );
  for (const result of flagged) {
    lines.push(
      `  ${result.source}:${result.offer_id} ${result.name || '(unnamed)'} — ${result.status}`,
    );
    for (const finding of result.findings) {
      lines.push(
        finding.ceiling
          ? `    ${finding.field} ${finding.member} > ${finding.ceiling}: ${finding.fix}`
          : `    ${finding.field} ${finding.member}: ${finding.fix}`,
      );
    }
  }
  if (flagged.length === 0) {
    lines.push('  Every live offer is within its partner ceiling.');
  }
  lines.push(
    '',
    '  Fix each row in admin (Cashback / Product Type). This script is read-only and wrote nothing.',
  );
  return lines.join('\n');
}

export async function runMemberRateAudit(
  db: ReadOnlyAuditDb,
): Promise<MemberRateSummary> {
  const [fee = {}] = (await db
    .collection('feerates')
    .find({}, { system: 1 }, { limit: 1 })
    .toArray()) as { system?: unknown }[];
  const system = Number(fee.system);
  const feePercent =
    Number.isFinite(system) && system >= 0 && system < 100
      ? system
      : DEFAULT_SYSTEM_FEE_PERCENT;
  const offers = (await db
    .collection('offers')
    .find(ACTIVE_OFFER_FILTER, {
      source: 1,
      offer_id: 1,
      offer_name: 1,
      offer_name_display: 1,
      commission_store: 1,
      commissions: 1,
      product_type: 1,
    })
    .toArray()) as MemberRateOfferRow[];
  return {
    feePercent,
    results: offers.map((row) => classifyMemberRates(row, feePercent)),
  };
}

const USAGE = `Usage: npm run audit:member-rate-over-partner -- [--json]

Read-only scan for #3129. Lists live offers whose headline %, cashback
product-type rows or fixed-amount rows are above the partner's rate after the
system fee (Fee Structure, default 30%), cut to 2 decimals, with the admin fix
per row. Never writes.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-member-rate-over-partner',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runMemberRateAudit(db);
      return parsed.json
        ? JSON.stringify(
            { audit: 'member-rate-over-partner', issue: 3129, ...summary },
            null,
            2,
          )
        : formatMemberRateReport(summary);
    },
  });
}
