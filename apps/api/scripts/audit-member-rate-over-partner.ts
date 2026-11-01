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
 *   - #3129 item 4: upsize rows (`upsize_special_commission` and
 *     `upsize_product_types`) against the same ceilings.
 * And per live Involve Xtra shop (`involve_shops`):
 *   - stored `cashbackRate` (partner fraction) treated as the shown rate:
 *     raw exceeds partner × (1 − fee); the explore API must serve the cut.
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
  classifyMemberRates,
  classifyXtraShopRates,
  resolveMemberRateFeePercent,
  type MemberRateOfferRow,
  type MemberRateResult,
  type MemberRateStatus,
  type MemberRateXtraShopRow,
} from '../src/offer/member-rate-rule';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

// #3112 S4: the rule and the classifier moved to src/offer/member-rate-rule.ts,
// where the admin go-live check and the save flag use them too. Re-exported so
// this script's callers and spec keep their imports.
export {
  DEFAULT_SYSTEM_FEE_PERCENT,
  classifyMemberRates,
  classifyXtraShopRates,
  memberCeiling,
  parsePartnerRate,
  type MemberRateFinding,
  type MemberRateOfferRow,
  type MemberRateResult,
  type MemberRateStatus,
  type MemberRateXtraShopRow,
  type PartnerRate,
} from '../src/offer/member-rate-rule';

export type MemberRateSummary = {
  feePercent: number;
  results: MemberRateResult[];
};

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
  const feePercent = resolveMemberRateFeePercent(fee.system);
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
      // #3129 item 4: upsize rows are member rates too.
      upsize_product_types: 1,
      upsize_special_commission: 1,
    })
    .toArray()) as MemberRateOfferRow[];
  // #3129 item 4 / OPEN-4: live Involve Xtra shops. Stored cashbackRate is the
  // partner boosted fraction; showing it raw is above the after-fee ceiling.
  const xtraShops = (await db
    .collection('involve_shops')
    .find(
      {
        source: 'involve_shopeextra',
        marketplace: 'shopee',
        active: true,
      },
      {
        shopId: 1,
        shopName: 1,
        cashbackRate: 1,
      },
    )
    .toArray()) as MemberRateXtraShopRow[];
  return {
    feePercent,
    results: [
      ...offers.map((row) => classifyMemberRates(row, feePercent)),
      ...xtraShops.map((row) => classifyXtraShopRates(row, feePercent)),
    ],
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
