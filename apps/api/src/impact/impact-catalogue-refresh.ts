/**
 * #3111 slice 3: the refresh-only Impact catalogue sync.
 *
 * Founder decision (28 Oct 2026): a sync refreshes existing Impact programmes
 * only. It never inserts a new programme and never writes the member rate
 * (`commission_store`). New Impact programmes are still added by an admin.
 *
 * What a refresh may change on a stored programme, and nothing else:
 * - `commissions`: the partner's terms, rebuilt from its ACTIVE Impact
 *   contract (`GET /Mediapartners/{AccountSID}/Contracts`, `Terms`);
 * - `partner_last_synced_at`, `partner_last_sync_state: 'succeeded'` and
 *   `partner_last_sync_error: null`: when those terms were last read.
 *
 * It never touches the member rate (`commission_store`, `product_type`), the
 * payout cap (`max_cap`), "Partner allows cashback" (`cashback_allowed`), the
 * live state (`status`, `disabled`, `partner_availability`, the
 * `partner_hidden_*` fields), the admin-owned link and routing fields
 * (`tracking_link`, `preview_url`, `merchant_domains`, `shop_now_url`), names,
 * categories, countries, images, `currency` or `allows_deep_linking`. A
 * programme Impact lists that is not stored is only counted, never inserted.
 *
 * Terms are rebuilt only when they read one way: exactly one ACTIVE contract,
 * no campaign-level terms, and every event a plain percent from 1 to 100 or a
 * plain amount, with no conditional groups, adjustments or bonus tiers. Any
 * other contract leaves the stored terms as they are and is counted, so a run
 * never guesses a rate. A rate under 1 is never written either: Impact does not
 * document whether 5% reads `5` or `0.05`, so it is counted as
 * `rate_under_one`. The labels use the forms the member-rate check reads
 * (`parsePartnerRate` in member-rate-rule.ts): `5%`, `USD 50.00`, cut to 2
 * decimals with the shared `cutMoney2`, never rounded.
 */

import mongoose from 'mongoose';
import { cutMoney2 } from '@gogocash/contracts';

/** Only the literal `1` writes; `dry-run` reads, plans and logs, and writes nothing. */
const IMPACT_CATALOGUE_REFRESH_ENV = 'IMPACT_CATALOGUE_REFRESH_ENABLED';

export type ImpactCatalogueRefreshMode = 'off' | 'dry-run' | 'apply';

/** Read on every run. Anything other than the two exact values is off. */
export function impactCatalogueRefreshMode(
  raw: string | undefined = process.env[IMPACT_CATALOGUE_REFRESH_ENV],
): ImpactCatalogueRefreshMode {
  if (raw === '1') return 'apply';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/**
 * The stored programmes a refresh reads and may rewrite: Impact rows not set
 * to manual sync. The read-only count of hand-attached rows
 * (impact-refresh-admin-rows.ts) uses the same filter, so the two cannot drift.
 */
export const IMPACT_REFRESH_STORED_FILTER = {
  source: 'impact',
  sync_mode: mongoose.trusted({ $ne: 'manual' as const }),
} as const;

export type ImpactTermsSkip =
  | 'campaign_terms'
  | 'terms_conditional'
  | 'terms_unreadable'
  | 'rate_under_one';

export type ImpactTermsResult =
  { readonly labels: string[] } | { readonly skip: ImpactTermsSkip };

const RATE = /^(\d+(?:\.\d+)?)\s*%?$/;
const AMOUNT = /^\d+(?:\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasItems(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** The partner's terms as labels, from one ACTIVE contract, or why not. Pure. */
export function impactPartnerTerms(
  contract: Record<string, unknown>,
): ImpactTermsResult {
  if (
    contract.HasCampaignTerms === true ||
    text(contract.HasCampaignTerms).toLowerCase() === 'true'
  ) {
    return { skip: 'campaign_terms' };
  }
  const terms = record(contract.Terms);
  if (!terms || !hasItems(terms.EventPayouts)) {
    return { skip: 'terms_unreadable' };
  }
  const currency = text(terms.Currency).toUpperCase();
  const labels: string[] = [];
  for (const item of terms.EventPayouts as unknown[]) {
    const event = record(item);
    if (!event) return { skip: 'terms_unreadable' };
    const bonus = record(event.PerformanceBonus);
    if (
      hasItems(event.PayoutGroups) ||
      hasItems(event.PayoutAdjustments) ||
      (bonus !== null && hasItems(bonus.Tiers))
    ) {
      return { skip: 'terms_conditional' };
    }
    const rateText = text(event.DefaultPayoutRate);
    const amountText = text(event.DefaultPayout);
    const rateMatch = rateText ? RATE.exec(rateText) : null;
    if (rateText && !rateMatch) return { skip: 'terms_unreadable' };
    if (amountText && !AMOUNT.test(amountText)) {
      return { skip: 'terms_unreadable' };
    }
    if (!rateText && !amountText) return { skip: 'terms_unreadable' };
    const rate = rateMatch ? Number(rateMatch[1]) : 0;
    const amount = amountText ? Number(amountText) : 0;
    if (rate > 100 || (rate > 0 && amount > 0)) {
      return { skip: 'terms_unreadable' };
    }
    // Impact may send a fraction (0.05 for 5%): counted, and never written.
    if (rate > 0 && rate < 1) {
      return { skip: 'rate_under_one' };
    }
    if (rate > 0) {
      labels.push(`${cutMoney2(rate)}%`);
    } else if (amount > 0) {
      if (!CURRENCY.test(currency)) return { skip: 'terms_unreadable' };
      labels.push(`${currency} ${cutMoney2(amount).toFixed(2)}`);
    }
    // An event that states 0 (a free sign-up, say) pays nothing: no label.
  }
  const unique = [...new Set(labels)];
  return unique.length > 0 ? { labels: unique } : { skip: 'terms_unreadable' };
}

export interface StoredImpactProgramme {
  readonly offer_id?: unknown;
  readonly commissions?: unknown;
}

/** The only fields a refresh writes. */
export interface ImpactRefreshSet {
  readonly commissions: { Commission: string }[];
  readonly partner_last_synced_at: Date;
  readonly partner_last_sync_state: 'succeeded';
  readonly partner_last_sync_error: null;
}

export interface ImpactRefreshUpdate {
  readonly offer_id: number;
  /** The stored labels, kept for the run log (the rollback reference). */
  readonly from: string[];
  readonly to: string[];
  readonly changed: boolean;
  readonly $set: ImpactRefreshSet;
}

export interface ImpactRefreshCounts {
  stored: number;
  contracts: number;
  refreshed: number;
  changed: number;
  unchanged: number;
  no_active_contract: number;
  ambiguous_contracts: number;
  campaign_terms: number;
  terms_conditional: number;
  terms_unreadable: number;
  rate_under_one: number;
  payout_groups_field_seen: number;
  not_stored: number;
  contract_unreadable: number;
}

function positiveId(value: unknown): number | null {
  const id = typeof value === 'number' ? value : Number(text(value));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function storedLabels(commissions: unknown): string[] {
  if (!Array.isArray(commissions)) return [];
  const labels: string[] = [];
  for (const entry of commissions) {
    const row = record(entry);
    if (!row) continue;
    for (const value of Object.values(row)) {
      const label = text(value);
      if (label) labels.push(label);
    }
  }
  return labels;
}

/**
 * True when an event of the contract carries a PayoutGroups key, even an empty
 * list. Impact returns that key only when it honours IrVersion 15 or later, so
 * the run's count shows whether the conditional-terms check had the field to
 * read.
 */
function carriesPayoutGroupsField(contract: Record<string, unknown>): boolean {
  const terms = record(contract.Terms);
  if (!terms || !Array.isArray(terms.EventPayouts)) return false;
  return terms.EventPayouts.some((item: unknown) => {
    const event = record(item);
    return event !== null && 'PayoutGroups' in event;
  });
}

/**
 * Pure: the writes a refresh makes, one per stored programme whose single
 * ACTIVE contract reads one way, and a count for everything else. It plans a
 * write only for an `offer_id` the store already holds, so it can never
 * insert.
 */
export function planImpactCatalogueRefresh(input: {
  readonly stored: readonly StoredImpactProgramme[];
  readonly contracts: readonly Record<string, unknown>[];
  readonly now: Date;
}): {
  updates: ImpactRefreshUpdate[];
  counts: ImpactRefreshCounts;
  noActiveContract: number[];
} {
  const counts: ImpactRefreshCounts = {
    stored: input.stored.length,
    contracts: input.contracts.length,
    refreshed: 0,
    changed: 0,
    unchanged: 0,
    no_active_contract: 0,
    ambiguous_contracts: 0,
    campaign_terms: 0,
    terms_conditional: 0,
    terms_unreadable: 0,
    rate_under_one: 0,
    payout_groups_field_seen: 0,
    not_stored: 0,
    contract_unreadable: 0,
  };
  const active = new Map<number, Record<string, unknown>[]>();
  for (const contract of input.contracts) {
    if (carriesPayoutGroupsField(contract)) {
      counts.payout_groups_field_seen += 1;
    }
    if (text(contract.Status).toUpperCase() !== 'ACTIVE') continue;
    const campaignId = positiveId(contract.CampaignId);
    if (campaignId === null) {
      counts.contract_unreadable += 1;
      continue;
    }
    active.set(campaignId, [...(active.get(campaignId) ?? []), contract]);
  }

  const storedIds = new Set<number>();
  const updates: ImpactRefreshUpdate[] = [];
  const noActiveContract: number[] = [];
  for (const row of input.stored) {
    const offerId = positiveId(row.offer_id);
    if (offerId === null) continue;
    storedIds.add(offerId);
    const matches = active.get(offerId) ?? [];
    if (matches.length === 0) {
      counts.no_active_contract += 1;
      noActiveContract.push(offerId);
      continue;
    }
    if (matches.length > 1) {
      counts.ambiguous_contracts += 1;
      continue;
    }
    const terms = impactPartnerTerms(matches[0]);
    if ('skip' in terms) {
      counts[terms.skip] += 1;
      continue;
    }
    const from = storedLabels(row.commissions);
    const changed =
      from.length !== terms.labels.length ||
      from.some((label, i) => label !== terms.labels[i]);
    counts.refreshed += 1;
    if (changed) counts.changed += 1;
    else counts.unchanged += 1;
    updates.push({
      offer_id: offerId,
      from,
      to: terms.labels,
      changed,
      $set: {
        commissions: terms.labels.map((label) => ({ Commission: label })),
        partner_last_synced_at: input.now,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
      },
    });
  }
  for (const campaignId of active.keys()) {
    if (!storedIds.has(campaignId)) counts.not_stored += 1;
  }
  return { updates, counts, noActiveContract };
}
