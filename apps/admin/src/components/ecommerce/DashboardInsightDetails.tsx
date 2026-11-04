"use client";

import { conversionStatusWords } from "@/lib/conversionStatusWords";
import type { ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon } from "@/icons";
import { usePermissions } from "@/hooks/usePermissions";
import {
  DASHBOARD_INSIGHTS_EMPTY_MESSAGE,
  dashboardInsightsQueryOptions,
} from "@/lib/query/dashboardQueries";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { DashboardInsightRangeValue } from "@/types/api";
import { insightRangeLabel } from "@/components/ecommerce/DashboardInsightRangeControl";
import { DashboardQuestAnalyticsSection } from "@/components/ecommerce/DashboardQuestAnalyticsSection";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatDateTime } from "@/lib/dateFormat";
import { cutMoney2 } from "@gogocash/contracts";

/** #3106: cut to 2 decimals, never rounded. */
export function formatInsightMoney(value: number, currency = "THB"): string {
  return `${cutMoney2(value).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}`;
}

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-white/90">
        {title}
      </h3>
      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
        {description}
      </p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl bg-gray-50 p-3 dark:bg-white/[0.04]">
      <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">
        {label}
      </dt>
      <dd className="mt-1 text-base font-semibold text-gray-900 tabular-nums dark:text-white">
        {value}
      </dd>
    </div>
  );
}

function EmptyUpgrade({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600 dark:border-gray-800 dark:bg-white/[0.04] dark:text-gray-400">
      {children}
    </p>
  );
}

function RankedList({
  rows,
}: {
  rows: { key: string; label: string; value: string }[];
}) {
  if (rows.length === 0)
    return <EmptyUpgrade>No rows in this window.</EmptyUpgrade>;
  return (
    <ol className="space-y-2">
      {rows.map((row, index) => (
        <li
          key={row.key}
          className="flex items-center justify-between gap-3 text-sm"
        >
          <span className="min-w-0 truncate text-gray-700 dark:text-gray-300">
            <span className="mr-2 text-xs text-gray-400 dark:text-gray-500">
              {index + 1}
            </span>
            {row.label}
          </span>
          <span className="shrink-0 font-semibold text-gray-900 tabular-nums dark:text-white">
            {row.value}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function DashboardInsightDetails({
  range = "30d",
}: {
  range?: DashboardInsightRangeValue;
} = {}) {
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
      <div className="grid gap-6 lg:grid-cols-2">
        {[1, 2, 3, 4].map((key) => (
          <div
            key={key}
            className="h-64 animate-pulse rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]"
          />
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

  const rangeText = insightRangeLabel(range);
  const growth = data.growth;
  const conversionHealth = data.conversionHealth;
  const intent = data.intent;
  const rewards = data.rewards;
  const catalog = data.catalogHealth;
  const queue = data.withdrawQueue;
  const quality = data.dataQuality;
  const statusRows = Object.entries(data.conversionsByStatus).sort(
    (a, b) => b[1] - a[1],
  );

  return (
    <div className="w-full min-w-0 space-y-6">
      <div className="grid min-w-0 gap-6 lg:grid-cols-2">
        <Panel
          title="Growth & reach"
          description={`${rangeText}; MyCashback remains a separate legacy audience.`}
        >
          {growth ? (
            <>
              <dl className="grid grid-cols-2 gap-3">
                <Metric
                  label="New GoGoCash users"
                  value={growth.newGoGoCashUsers.toLocaleString()}
                />
                <Metric
                  label="New legacy reach"
                  value={
                    growth.newMyCashbackReach == null
                      ? "Unavailable"
                      : growth.newMyCashbackReach.toLocaleString()
                  }
                />
              </dl>
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <div>
                  <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                    Sign-in providers
                  </h4>
                  <RankedList
                    rows={growth.providerMix.slice(0, 6).map((row) => ({
                      key: row.provider,
                      label: row.provider,
                      value: row.users.toLocaleString(),
                    }))}
                  />
                </div>
                <div>
                  <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                    Countries
                  </h4>
                  <RankedList
                    rows={growth.countryMix.slice(0, 6).map((row) => ({
                      key: row.country,
                      label: row.country,
                      value: row.users.toLocaleString(),
                    }))}
                  />
                </div>
              </div>
            </>
          ) : (
            <EmptyUpgrade>
              Growth dimensions will appear after the API upgrade completes.
            </EmptyUpgrade>
          )}
        </Panel>

        <Panel
          title="Commercial performance"
          description="Counts span currencies; money includes financially eligible THB only."
        >
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Metric
              label="Approval rate"
              value={
                conversionHealth?.approvedRatePct == null
                  ? "Unavailable"
                  : `${conversionHealth.approvedRatePct}%`
              }
            />
            <Metric
              label="Pending rate"
              value={
                conversionHealth?.pendingRatePct == null
                  ? "Unavailable"
                  : `${conversionHealth.pendingRatePct}%`
              }
            />
            <Metric
              label="Rejected rate"
              value={
                conversionHealth?.rejectedRatePct == null
                  ? "Unavailable"
                  : `${conversionHealth.rejectedRatePct}%`
              }
            />
          </dl>
          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                Conversion status
              </h4>
              <RankedList
                rows={statusRows.map(([status, count]) => ({
                  key: status,
                  label: conversionStatusWords(status),
                  value: count.toLocaleString(),
                }))}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                Currency mix
              </h4>
              {data.currencyBreakdown ? (
                <RankedList
                  rows={data.currencyBreakdown.map((row) => ({
                    key: row.currency,
                    label: row.currency,
                    value: `${row.conversions.toLocaleString()} conv.`,
                  }))}
                />
              ) : (
                <EmptyUpgrade>Currency mix unavailable.</EmptyUpgrade>
              )}
            </div>
          </div>
          <Link
            href="/conversion"
            className="text-brand-500 mt-4 inline-flex items-center gap-1 text-sm font-medium"
          >
            Open conversions <ArrowRightIcon className="size-4" />
          </Link>
        </Panel>

        <Panel
          title="Customer intent & rewards"
          description="Clicks and favorites are directional demand signals, not an attributed conversion funnel."
        >
          {intent && rewards ? (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Metric
                  label="Deeplink clicks"
                  value={intent.clicks.toLocaleString()}
                />
                <Metric
                  label="Unique clickers"
                  value={intent.uniqueClickers.toLocaleString()}
                />
                <Metric
                  label="Points issued"
                  value={rewards.pointsIssued.toLocaleString()}
                />
                <Metric
                  label="Points revoked"
                  value={
                    rewards.pointsRevoked == null
                      ? "Unavailable"
                      : rewards.pointsRevoked.toLocaleString()
                  }
                />
              </dl>
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <div>
                  <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                    Most clicked
                  </h4>
                  <RankedList
                    rows={intent.topClickedOffers.slice(0, 6).map((row) => ({
                      key: `${row.networkId}-${row.offerId}`,
                      label: row.offerName,
                      value: row.clicks.toLocaleString(),
                    }))}
                  />
                </div>
                <div>
                  <h4 className="mb-2 text-sm font-semibold text-gray-800 dark:text-white/90">
                    Most favorited
                  </h4>
                  <RankedList
                    rows={intent.topFavoritedOffers.slice(0, 6).map((row) => ({
                      key: row.offerId,
                      label: row.offerName,
                      value: row.favorites.toLocaleString(),
                    }))}
                  />
                </div>
              </div>
            </>
          ) : (
            <EmptyUpgrade>
              Intent and reward signals will appear after the API upgrade
              completes.
            </EmptyUpgrade>
          )}
        </Panel>

        <Panel
          title="Operational health"
          description="Catalog readiness, withdrawal aging, and data-confidence checks."
        >
          {catalog && queue ? (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Metric
                  label="Live offers"
                  value={catalog.liveOffers.toLocaleString()}
                />
                <Metric
                  label="Missing logos"
                  value={catalog.missingLogo.toLocaleString()}
                />
                <Metric
                  label="Missing banners"
                  value={catalog.missingBanner.toLocaleString()}
                />
                {/* #1835. Rendered only when the API supplies it — an admin
                    deploy that lands first must show no tile rather than a
                    "0", which would read as "backlog closed" when it means
                    "not measured".

                    The tile exists alongside the Action-center alert because
                    the alert DISAPPEARS at zero. Without a number that stays
                    put, an operator can never positively confirm the backlog
                    is closed, only notice an absence and guess why. The
                    denominator is mintableOffers, not liveOffers: those count
                    different populations. */}
                {catalog.missingMerchantDomains !== undefined && (
                  <Metric
                    label="No merchant domains"
                    value={
                      catalog.mintableOffers !== undefined
                        ? `${catalog.missingMerchantDomains.toLocaleString()} / ${catalog.mintableOffers.toLocaleString()}`
                        : catalog.missingMerchantDomains.toLocaleString()
                    }
                  />
                )}
                <Metric
                  label="Pending under 24h"
                  value={queue.pendingAgeBuckets.under24h.toLocaleString()}
                />
                <Metric
                  label="Pending 24–48h"
                  value={queue.pendingAgeBuckets.from24To48h.toLocaleString()}
                />
                <Metric
                  label="Pending over 48h"
                  value={queue.pendingAgeBuckets.over48h.toLocaleString()}
                />
              </dl>
              <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
                Pending gross:{" "}
                <strong>
                  {formatInsightMoney(queue.pendingGross, data.currency)}
                </strong>
                {queue.oldestPendingAt
                  ? ` · oldest ${formatDateTime(queue.oldestPendingAt, { seconds: false })}`
                  : ""}
              </p>
            </>
          ) : (
            <EmptyUpgrade>
              Operational health will appear after the API upgrade completes.
            </EmptyUpgrade>
          )}
          {quality ? (
            <div className="mt-4 rounded-xl border border-gray-200 p-4 dark:border-gray-800">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">
                Data confidence: {quality.level}
              </p>
              {quality.notices.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-gray-400">
                  {quality.notices.map((notice) => (
                    <li key={notice}>{notice}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  No quality caveats triggered for this window.
                </p>
              )}
            </div>
          ) : null}
        </Panel>
      </div>

      <section className="min-w-0" aria-label="Quest analytics">
        <h3 className="mb-4 text-xl font-semibold tracking-tight text-gray-900 sm:text-2xl dark:text-white">
          Quest schedule
        </h3>
        <DashboardQuestAnalyticsSection
          quests={data.quests}
          rangeLabel={rangeText}
          availability={data.availability.quests}
        />
      </section>

      {!data.availability.commissionHealth.available ? (
        <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
          <p className="text-sm font-semibold text-gray-900 dark:text-white/90">
            Commission analytics unavailable
          </p>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {data.availability.commissionHealth.reason}
          </p>
        </div>
      ) : null}
    </div>
  );
}
