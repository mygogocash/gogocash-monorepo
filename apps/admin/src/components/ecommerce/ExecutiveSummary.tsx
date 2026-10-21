"use client";

import React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  BoxIconLine,
  CheckCircleIcon,
  DollarLineIcon,
  GroupIcon,
  PaperPlaneIcon,
  TimeIcon,
  TrophyIcon,
  UserCircleIcon,
} from "@/icons";

/**
 * One icon per summary tile, declared in one place so the set can be checked.
 *
 * These MUST stay distinct. Three of these tiles are money figures that shared
 * `DollarLineIcon` and were told apart only by their tint — which is no
 * distinction at all for a colourblind reader, and reads as "three dollar
 * signs" to everyone else. The tint still carries meaning; the icon has to
 * carry its own.
 */
export const SUMMARY_TILE_ICONS = {
  gogocashUsers: GroupIcon,
  mycashbackReach: UserCircleIcon,
  conversionApproval: CheckCircleIcon,
  questsLive: TrophyIcon,
  conversions: BoxIconLine,
  gmv: DollarLineIcon,
  cashbackPayout: PaperPlaneIcon,
  pendingWithdrawals: TimeIcon,
} as const;
import { formatDateTime } from "@/lib/dateFormat";
import { usePermissions } from "@/hooks/usePermissions";
import {
  DASHBOARD_INSIGHTS_EMPTY_MESSAGE,
  dashboardInsightsQueryOptions,
} from "@/lib/query/dashboardQueries";
import { canFetchForCountrySet } from "@/lib/rbac";
import type {
  DashboardInsightRangeValue,
  DashboardInsightsResponse,
} from "@/types/api";
import {
  insightRangeLabel,
  insightRangeShortLabel,
} from "@/components/ecommerce/DashboardInsightRangeControl";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { withdrawListHref } from "@/lib/withdrawStatusFilter";
import { cutMoney2 } from "@gogocash/contracts";

/** #3106: cut to 2 decimals, never rounded. */
export function formatPayoutAmount(value: number, currency = "THB"): string {
  const amount = cutMoney2(value).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  return `${amount} ${currency}`;
}

function DeltaText({
  current,
  prior,
  invert,
}: {
  current: number;
  prior: number | null | undefined;
  /** When true, decrease is "good" (e.g. pending count). */
  invert?: boolean;
}) {
  if (prior == null || prior === 0) return null;
  const pct = Math.round(((current - prior) / prior) * 1000) / 10;
  if (pct === 0) return null;
  const good = invert ? pct < 0 : pct > 0;
  return (
    <span
      className={`mt-1 block text-xs font-medium ${
        good
          ? "text-success-600 dark:text-success-400"
          : "text-error-600 dark:text-error-400"
      }`}
    >
      {pct > 0 ? "↑" : "↓"} {Math.abs(pct)}% vs prior period
    </span>
  );
}

type ExecutiveSummaryProps = {
  range?: DashboardInsightRangeValue;
};

export function ExecutiveSummary({
  range = "30d",
}: ExecutiveSummaryProps = {}) {
  const { countrySet = "all" } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const { data, isLoading, isError, error } = useQuery({
    ...dashboardInsightsQueryOptions(range, countrySet),
  });

  if (!canFetch) {
    return (
      <p className="text-sm text-gray-500 dark:text-gray-400">
        {DASHBOARD_INSIGHTS_EMPTY_MESSAGE}
      </p>
    );
  }

  if (isLoading) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3 xl:grid-cols-4">
        {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
          <div
            key={i}
            className="min-w-0 animate-pulse rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
          >
            <div className="h-12 w-12 rounded-xl bg-gray-100 dark:bg-gray-800" />
            <div className="mt-3 h-4 w-24 rounded bg-gray-200 dark:bg-gray-700" />
            <div className="mt-2 h-8 w-20 rounded bg-gray-200 dark:bg-gray-700" />
          </div>
        ))}
      </div>
    );
  }

  if (isError || !data) {
    return (
      <p
        role="alert"
        className="border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-xl border px-4 py-3 text-sm"
      >
        {getApiErrorMessage(
          error,
          "Could not load dashboard insights. Refresh the page or check your connection.",
        )}
      </p>
    );
  }

  const insights: DashboardInsightsResponse = data;
  const k = insights.kpis.current;
  const p = insights.kpis.prior;
  const pending = insights.withdrawByStatus.pending;

  const cards: {
    label: string;
    sublabel?: string;
    value: string;
    icon: React.ReactNode;
    bgIcon: string;
    href?: string;
    delta?: {
      current: number;
      prior: number | null | undefined;
      invert?: boolean;
    };
  }[] = [
    {
      label: "GoGoCash users",
      sublabel: `${insights.kpis.newUsersInPeriod} new in selected period`,
      value: k.gogocashUsers.toLocaleString(),
      icon: (
        <SUMMARY_TILE_ICONS.gogocashUsers className="text-brand-600 dark:text-brand-400 size-6" />
      ),
      bgIcon: "bg-brand-100 dark:bg-brand-900/30",
      href: "/users",
    },
    {
      label: "MyCashback legacy reach",
      sublabel: "Separate legacy audience; not active GoGoCash users",
      value: k.mycashbackUsers.toLocaleString(),
      icon: (
        <SUMMARY_TILE_ICONS.mycashbackReach className="size-6 text-gray-800 dark:text-white/90" />
      ),
      bgIcon: "bg-gray-100 dark:bg-gray-800",
      href: "/users/mycashback",
    },
    {
      label: `Conversion approval (${insightRangeShortLabel(range)})`,
      sublabel: "Approved or paid share of commercial conversions",
      value:
        insights.conversionHealth?.approvedRatePct != null
          ? `${insights.conversionHealth.approvedRatePct}%`
          : "Unavailable",
      icon: (
        <SUMMARY_TILE_ICONS.conversionApproval className="size-6 text-gray-800 dark:text-white/90" />
      ),
      bgIcon: "bg-gray-100 dark:bg-gray-800",
      href: "/conversion",
    },
    {
      // Live/scheduled/ended are derived from campaign schedules and are always
      // known, so this card is never "Unavailable". Deeper quest engagement /
      // attribution analytics remain gated separately (see the quest analytics
      // section, which keys off availability.quests).
      label: "Quests live",
      sublabel: `${insights.quests.scheduled} scheduled · ${insights.quests.ended} ended`,
      value: String(insights.quests.liveNow),
      icon: (
        <SUMMARY_TILE_ICONS.questsLive className="size-6 text-amber-600 dark:text-amber-400" />
      ),
      bgIcon: "bg-amber-50 dark:bg-amber-500/10",
      href: "/quest",
    },
    {
      label: `Conversions (${insightRangeShortLabel(range)})`,
      sublabel: "Commercial conversions across currencies",
      value: k.conversionCount.toLocaleString(),
      icon: (
        <SUMMARY_TILE_ICONS.conversions className="size-6 text-gray-800 dark:text-white/90" />
      ),
      bgIcon: "bg-gray-100 dark:bg-gray-800",
      href: "/conversion",
      delta: { current: k.conversionCount, prior: p?.conversionCount },
    },
    {
      label: `GMV (${insightRangeShortLabel(range)})`,
      value: formatPayoutAmount(k.conversionTotalSaleAmount, insights.currency),
      icon: (
        <SUMMARY_TILE_ICONS.gmv className="size-6 text-gray-800 dark:text-white/90" />
      ),
      bgIcon: "bg-gray-100 dark:bg-gray-800",
      href: "/conversion",
      delta: {
        current: k.conversionTotalSaleAmount,
        prior: p?.conversionTotalSaleAmount,
      },
    },
    {
      label: `Cashback / payout (${insightRangeShortLabel(range)})`,
      value: formatPayoutAmount(k.conversionTotalPayout, insights.currency),
      icon: (
        <SUMMARY_TILE_ICONS.cashbackPayout className="text-success-600 dark:text-success-400 size-6" />
      ),
      bgIcon: "bg-success-50 dark:bg-success-500/10",
      href: "/conversion",
      delta: {
        current: k.conversionTotalPayout,
        prior: p?.conversionTotalPayout,
      },
    },
    {
      label: "Pending withdrawals",
      sublabel: `${pending.count} requests · ${formatPayoutAmount(pending.total, insights.currency)}`,
      value: String(pending.count),
      icon: (
        <SUMMARY_TILE_ICONS.pendingWithdrawals className="text-warning-600 dark:text-warning-400 size-6" />
      ),
      bgIcon: "bg-warning-50 dark:bg-warning-500/10",
      href: withdrawListHref("pending"),
    },
  ];

  return (
    <div className="w-full min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-gray-500 dark:text-gray-400">
          KPI window:{" "}
          <span className="font-medium text-gray-700 dark:text-gray-300">
            {insightRangeLabel(range)}
          </span>
          {insights.lastUpdated ? (
            <span className="ml-2">
              · Updated{" "}
              {formatDateTime(insights.lastUpdated, { seconds: false })}
            </span>
          ) : null}
        </p>
        {insights.dataQuality || insights.payoutRatio != null ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            {insights.dataQuality ? (
              <span
                className={`rounded-full px-2.5 py-1 font-semibold ${
                  insights.dataQuality.level === "high"
                    ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400"
                    : "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-300"
                }`}
              >
                Data confidence: {insights.dataQuality.level}
              </span>
            ) : null}
            {insights.payoutRatio != null ? (
              <span>
                Payout / GMV:{" "}
                <span className="font-semibold text-gray-800 tabular-nums dark:text-gray-200">
                  {(insights.payoutRatio * 100).toFixed(2)}%
                </span>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="text-sm leading-relaxed break-words text-gray-600 dark:text-gray-400">
        {insights.insightSummary}
      </p>
      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 lg:grid-cols-3 xl:grid-cols-4">
        {cards.map((card) => {
          const content = (
            <>
              <div
                className={`flex h-12 w-12 items-center justify-center rounded-xl transition-transform duration-200 ease-out group-hover:scale-105 ${card.bgIcon}`}
              >
                {card.icon}
              </div>
              <div className="mt-3 min-w-0">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {card.label}
                </span>
                <p className="text-title-sm mt-2 font-bold break-words text-gray-800 dark:text-white/90">
                  {card.value}
                </p>
                {card.sublabel ? (
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {card.sublabel}
                  </p>
                ) : null}
                {card.delta ? (
                  <DeltaText
                    current={card.delta.current}
                    prior={card.delta.prior}
                    invert={card.delta.invert}
                  />
                ) : null}
              </div>
            </>
          );
          const className =
            "group min-w-0 rounded-2xl border border-gray-200 bg-white p-4 transition-all duration-200 ease-out hover:border-brand-200 hover:bg-gray-50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 dark:border-gray-800 dark:bg-white/[0.03] dark:hover:border-brand-800 dark:hover:bg-white/[0.06] dark:focus-visible:ring-offset-gray-900";
          const ariaLabel = [card.label, card.value, card.sublabel]
            .filter(Boolean)
            .join(". ");
          if (card.href) {
            return (
              <Link
                key={card.label}
                href={card.href}
                className={className}
                aria-label={ariaLabel}
              >
                {content}
              </Link>
            );
          }
          return (
            <div key={card.label} className={className}>
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
