import {
  affiliateNetworkName,
  networkIdFromSource,
} from "@/data/affiliateNetworks";
import {
  applyPlatformFee,
  FEE_STRUCTURE_LOADING,
  feeFallbackText,
  formatPercentAmount,
  type SystemFeePercent,
} from "@/lib/commissionFee";
import type { AffiliateCatalogSourceCoverage } from "@/types/api";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { StatusTone } from "../ui/statusTones";

export type PartnerConnection = {
  label: string;
  tone: StatusTone;
};

export type PartnerNetworkRow = {
  key: string;
  name: string;
  connection: PartnerConnection;
  programsSent: number;
  liveInGoGoCash: number;
  lastSynced: string;
};

/** Display name for a catalogue coverage source (`involve` → Involve Asia). */
export function partnerSourceName(source: string): string {
  const networkId = networkIdFromSource(source);
  if (networkId) return affiliateNetworkName(networkId);
  const trimmed = source.trim();
  if (!trimmed) return EMPTY_VALUE;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function connectionWords(enabled: boolean): PartnerConnection {
  return enabled
    ? { label: "Connected", tone: "positive" }
    : { label: "Keys missing", tone: "warning" };
}

export function lastSyncedLine(lastSyncedAt: string | null): string {
  if (!lastSyncedAt) return "Never";
  const line = formatDateTimeLine(lastSyncedAt);
  return line === EMPTY_VALUE ? "Never" : line;
}

/**
 * Partner networks for board 1A. Awaiting-review counts stay off (#3884 /
 * issue decision): only programs sent (total) and live in GoGoCash (approved).
 */
export function partnerNetworkRows(
  coverage: readonly AffiliateCatalogSourceCoverage[],
): PartnerNetworkRow[] {
  return coverage.map((row) => ({
    key: row.source,
    name: partnerSourceName(row.source),
    connection: connectionWords(row.enabled),
    programsSent: row.total,
    liveInGoGoCash: row.approved,
    lastSynced: lastSyncedLine(row.last_synced_at),
  }));
}

export function formatRatePercent(percent: number | null | undefined): string {
  if (percent == null || !Number.isFinite(percent)) return EMPTY_VALUE;
  return `${formatPercentAmount(percent)}%`;
}

/**
 * Whether Get best rate found a partner percent. It answers 0 when no partner
 * rate is a plain percent (#5125), for rows such as "Up to 12%" too: that is
 * not a partner paying 0%, so the page never prints it as one (#5491 review).
 */
export function hasPartnerPercent(bestRatePercent: number): boolean {
  return Number.isFinite(bestRatePercent) && bestRatePercent > 0;
}

/**
 * What a page says when Get best rate answers 0 (`hasPartnerPercent` false).
 * The redesign Commission page and the classic Commission Management tab say
 * the same words (#5491 review round 2).
 */
export const NO_PARTNER_PERCENT_LINE =
  "No partner rate is a plain percent. Check the partner terms by hand.";

/**
 * The partner's rate as Get best rate answers it: exactly as the partner
 * states it and the member-rate limit reads it, never cut or rounded (#5491).
 * Members get this number with the fee taken off once
 * (`membersGetAfterFee`), so the two lines on the page agree: 1.4286% gives
 * 1%. Cut to 1.42% for show, it would not. No partner percent (0) shows as
 * empty, never "0%".
 */
export function formatPartnerRatePercent(
  percent: number | null | undefined,
): string {
  if (percent == null || !hasPartnerPercent(percent)) return EMPTY_VALUE;
  return `${percent}%`;
}

export function formatCap(
  amount: number | null | undefined,
  currency: string,
): string {
  if (amount == null || !Number.isFinite(amount)) return EMPTY_VALUE;
  return formatMoney(amount, currency || "THB");
}

export function partnerRatesLine(
  rates: readonly string[] | null | undefined,
): string {
  if (!rates || rates.length === 0) return EMPTY_VALUE;
  return rates.join(" · ");
}

export function membersGetAfterFee(
  bestRatePercent: number,
  fee: SystemFeePercent,
): string {
  // #5491 review: with no partner percent there is nothing to take the fee
  // off, and "Members get 0%" would be a rate nobody set.
  if (!hasPartnerPercent(bestRatePercent)) return NO_PARTNER_PERCENT_LINE;
  // #5538: never a rate worked through the 30% fallback as if it were the
  // configured fee. While Fee Structure loads there is no rate to show; after
  // it failed the line names the fallback.
  if (fee.isPending) {
    return `${FEE_STRUCTURE_LOADING} What members get shows once it answers.`;
  }
  const net = applyPlatformFee(bestRatePercent, fee.feePercent);
  const line = `Members get ${formatPercentAmount(net)}% after the fee`;
  return fee.isFallback ? `${line}. ${feeFallbackText(fee.feePercent)}` : line;
}

export function valuesDiffer(left: string, right: string): boolean {
  return left !== right;
}
