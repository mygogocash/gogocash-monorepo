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
 *   - the upsize headline (`upsize_special_commission`) and each upsize
 *     product row, against the same ceilings. An upsize above the ceiling is
 *     flagged. The stored upsize is not changed.
 *   - each active Xtra shop. Its stored `cashbackRate` is the partner
 *     fraction. The member rate is that percent after the fee, cut to 2
 *     decimals. A shop is flagged only when that member rate is above the
 *     member rate of `commissionRateRaw` (the stored fraction drifted above
 *     the partner rate). A shop in sync is within the ceiling. The stored
 *     fraction is not changed.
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
  resolveMemberRateFeePercent,
  type MemberRateOfferRow,
  type MemberRateResult,
  type MemberRateStatus,
  type XtraShopMemberRateRow,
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
  memberCeiling,
  parsePartnerRate,
  type MemberRateFinding,
  type MemberRateOfferRow,
  type MemberRateResult,
  type MemberRateStatus,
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

type AuditOfferRow = MemberRateOfferRow & { _id?: unknown };

type AuditXtraShop = XtraShopMemberRateRow & { offerId?: unknown };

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
      upsize_special_commission: 1,
      upsize_product_types: 1,
    })
    .toArray()) as AuditOfferRow[];
  // Active shops only. A shop whose parent offer is live is checked on that
  // offer. A shop with no live parent is its own row, so it is not invisible.
  const shops = (await db
    .collection('involve_shops')
    .find(
      { active: true, source: 'involve_shopeextra' },
      {
        shopId: 1,
        shopName: 1,
        cashbackRate: 1,
        commissionRateRaw: 1,
        offerId: 1,
      },
    )
    .toArray()) as AuditXtraShop[];
  const offerIds = new Set(offers.map((row) => String(row._id)));
  const shopsByOffer = new Map<string, AuditXtraShop[]>();
  const orphans: AuditXtraShop[] = [];
  for (const shop of shops) {
    const key = shop.offerId == null ? '' : String(shop.offerId);
    if (key && offerIds.has(key)) {
      const list = shopsByOffer.get(key) ?? [];
      list.push(shop);
      shopsByOffer.set(key, list);
    } else {
      orphans.push(shop);
    }
  }
  return {
    feePercent,
    results: [
      ...offers.map((row) =>
        classifyMemberRates(
          {
            ...row,
            xtra_shops: shopsByOffer.get(String(row._id)) ?? [],
          },
          feePercent,
        ),
      ),
      ...orphans.flatMap((shop) => {
        const result = classifyMemberRates(
          {
            source: 'involve_shopeextra',
            offer_id: Number(shop.shopId),
            offer_name: String(shop.shopName ?? ''),
            xtra_shops: [shop],
          },
          feePercent,
        );
        // A shop with no live parent is listed only when it is above the
        // ceiling. An in-sync shop does not change the live-offer count.
        return result.status === 'ok' ? [] : [result];
      }),
    ],
  };
}

const USAGE = `Usage: npm run audit:member-rate-over-partner -- [--json]

Read-only scan for #3129. Lists live offers whose headline %, cashback
product-type rows, upsize rates, fixed-amount rows or Xtra shops are above the
partner's rate after the system fee (Fee Structure, default 30%), cut to 2
decimals, with the admin fix per row. Never writes.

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
