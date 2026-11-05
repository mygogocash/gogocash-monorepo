"use client";

/**
 * #1869 — the executive dashboard, rebuilt on real aggregates.
 *
 * Every number on this page reads a field of `GET /admin/dashboard/insights`
 * (`DashboardInsightsResponse`). The previous version rendered a hand-written
 * fixture: DAU/WAU/MAU, cohort retention, a revenue waterfall, LTV/CAC/ARPU, an
 * acquisition funnel, channel mix, verticals, uptime, ticket SLAs. None of those
 * have a source anywhere in the company, so they were deleted rather than
 * re-pointed — there was nothing to point them at.
 *
 * Two rules hold everywhere below:
 *   1. No literal metric values. If it is a number a reader could quote, it came
 *      out of the response.
 *   2. A missing optional block or a null field renders an explicit
 *      "Unavailable" plus the reason. Never `0`, never `—`. On a leadership page
 *      a placeholder zero is indistinguishable from a measured zero.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { bangkokDayKey } from "@gogocash/contracts";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { useQuery } from "@tanstack/react-query";
import {
  ExecutiveAlertList,
  ExecutiveBarChart,
  ExecutiveKpiCard,
  ExecutiveLeaderboard,
  ExecutiveLineChart,
} from "@/components/executive";
import {
  DashboardInsightRangeControl,
  insightRangeLabel,
} from "@/components/ecommerce/DashboardInsightRangeControl";
import {
  buildExecutiveKpiCsv,
  buildExecutiveKpiRows,
} from "@/data/executive/kpiDefinitions";
import type { TrendPoint } from "@/data/executive/types";
import { downloadCsv } from "@/lib/csvExport";
import { formatMoney } from "@/lib/currencyFormat";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { usePermissions } from "@/hooks/usePermissions";
import {
  DASHBOARD_INSIGHTS_EMPTY_MESSAGE,
  dashboardInsightsQueryOptions,
} from "@/lib/query/dashboardQueries";
import { canFetchForCountrySet } from "@/lib/rbac";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  DashboardInsightRangeValue,
  DashboardInsightsResponse,
} from "@/types/api";

const SECTIONS = [
  { id: "overview", label: "Executive overview", short: "Overview" },
  { id: "growth", label: "Growth", short: "Growth" },
  { id: "revenue", label: "Revenue", short: "Revenue" },
  { id: "partners", label: "Merchants & partners", short: "Partners" },
  { id: "operations", label: "Operations & health", short: "Operations" },
] as const;

/**
 * The v1 insight blocks are optional in the contract precisely so the API and the
 * admin can deploy independently. An absent block is a deploy state, not a
 * measurement, and says so.
 */
function optionalBlockReason(block: string): string {
  return `The response carries no ${block} block. That block is optional so the API and admin can deploy independently; it returns once the API deploy finishes.`;
}

/** The statistics tab this page charts. Monthly buckets suit a leadership window. */
const GMV_STATISTICS_TAB = "month" as const;
const GMV_SERIES_NAME = "Sale Amount";
/** Long enough to be a leaderboard, short enough to scan. */
const LEADERBOARD_SIZE = 8;

function UnavailablePanel({
  title,
  reason,
}: {
  title: string;
  reason: string;
}) {
  return (
    <div className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900/60">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
        {title}
      </h3>
      <p className="mt-2 text-sm leading-relaxed text-gray-500 dark:text-gray-400">
        {reason}
      </p>
    </div>
  );
}

function StatTile({
  label,
  value,
  unavailableReason,
}: {
  label: string;
  value: string | null;
  unavailableReason?: string;
}) {
  return (
    <div className="rounded-lg border border-gray-100 bg-gray-50/80 px-3 py-2 dark:border-gray-800 dark:bg-white/[0.04]">
      <p className="text-[10px] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
        {label}
      </p>
      {value == null ? (
        <>
          <p className="mt-1 text-sm font-semibold text-gray-500 dark:text-gray-400">
            Unavailable
          </p>
          {unavailableReason ? (
            <p className="mt-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              {unavailableReason}
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-1 font-mono text-base font-semibold text-gray-900 tabular-nums dark:text-white">
          {value}
        </p>
      )}
    </div>
  );
}

/**
 * "16/09/2026": the Bangkok day an instant falls on, the day the API cut, on
 * every viewer's clock (#5540). Unreadable input reads as `formatDate` has it.
 */
function bangkokDate(value: string): string {
  return (
    bangkokDayKey(new Date(value), { format: "DD/MM/YYYY" }) ??
    formatDate(value)
  );
}

/**
 * "executive-kpis-16-09-2026-to-15-10-2026.csv": the window's first and last
 * Bangkok days, never ISO instants (#5540). All starts at the server's
 * 01/01/1970, which no one picked, so it is "all-time", as page 10 names it.
 */
function csvFilename(
  range: DashboardInsightRangeValue,
  period: { from: string; to: string },
): string {
  const dashed = (value: string) => bangkokDate(value).replace(/\//g, "-");
  const from = range === "all" ? "all-time" : dashed(period.from);
  return `executive-kpis-${from}-to-${dashed(period.to)}.csv`;
}

function ExecutiveDashboardContent({
  insights,
  range,
}: {
  insights: DashboardInsightsResponse;
  range: DashboardInsightRangeValue;
}) {
  const [activeSectionId, setActiveSectionId] = useState<string>(
    SECTIONS[0].id,
  );

  const scrollToSection = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
    setActiveSectionId(id);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const elements = SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (n): n is HTMLElement => n != null,
    );
    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length === 0) return;
        visible.sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        const id = visible[0].target.id;
        if (SECTIONS.some((s) => s.id === id)) setActiveSectionId(id);
      },
      {
        root: null,
        rootMargin: "-96px 0px -45% 0px",
        threshold: [0.08, 0.2, 0.35, 0.5],
      },
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const currency = insights.currency;
  const kpiRows = useMemo(() => buildExecutiveKpiRows(insights), [insights]);

  const registrationTrend = useMemo<TrendPoint[]>(
    () =>
      (insights.growth?.registrations ?? []).map((point) => ({
        label: formatDate(point.date),
        value: point.users,
      })),
    [insights.growth],
  );

  const gmvBundle = insights.statistics[GMV_STATISTICS_TAB];
  const gmvTrend = useMemo<TrendPoint[] | null>(() => {
    const series = gmvBundle?.series.find((s) => s.name === GMV_SERIES_NAME);
    if (!series) return null;
    return series.data.map((value, index) => ({
      label: gmvBundle.categories[index] ?? String(index + 1),
      value,
    }));
  }, [gmvBundle]);

  const offerLeaderboard = useMemo(
    () =>
      insights.topOffers
        .slice()
        .sort((a, b) => b.gmv - a.gmv)
        .slice(0, LEADERBOARD_SIZE)
        .map((offer, index) => ({
          rank: index + 1,
          name: offer.offerName,
          secondary: `${offer.networkId} · ${offer.providerAccount}`,
          primary: formatMoney(offer.gmv, offer.currency),
        })),
    [insights.topOffers],
  );

  const networkBars = useMemo(
    () =>
      insights.networkBreakdown.map((row) => ({
        network: row.networkName,
        gmv: row.gmv,
      })),
    [insights.networkBreakdown],
  );

  const handleExportKpis = useCallback(() => {
    downloadCsv(
      csvFilename(range, insights.period),
      buildExecutiveKpiCsv(insights),
    );
  }, [insights, range]);

  const health = insights.conversionHealth;
  const queue = insights.withdrawQueue;
  const withdrawMetrics = insights.withdrawMetrics;

  return (
    <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:gap-8">
      <div className="min-w-0 flex-1 space-y-8">
        <nav
          aria-label="Executive dashboard sections"
          className="sticky top-[4.5rem] z-30 -mx-1 scroll-mt-0 border-b border-gray-200/90 bg-white/95 pb-0 backdrop-blur-md dark:border-gray-800 dark:bg-gray-950/95"
        >
          <div className="flex [scrollbar-width:none] gap-1 overflow-x-auto pb-2 [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
            {SECTIONS.map((s) => {
              const isActive = activeSectionId === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={isActive ? true : undefined}
                  onClick={() => scrollToSection(s.id)}
                  className={`shrink-0 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors sm:px-3.5 sm:text-sm ${
                    isActive
                      ? "bg-gray-900 text-white shadow-sm dark:bg-white dark:text-gray-900"
                      : "text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
                  }`}
                >
                  <span className="sm:hidden">{s.short}</span>
                  <span className="hidden sm:inline">{s.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div
          id="overview"
          className="scroll-mt-36 rounded-xl border border-gray-200/90 bg-white/95 p-3 shadow-md dark:border-gray-800 dark:bg-gray-950/95"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Executive overview · KPI strip · {insightRangeLabel(range)}
            </p>
            <button
              type="button"
              onClick={handleExportKpis}
              className="focus-visible:ring-brand-500 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-100 focus-visible:ring-2 focus-visible:outline-none dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              Export KPIs (CSV)
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
            {kpiRows.map((row) => (
              <ExecutiveKpiCard
                key={row.id}
                kpiId={row.id}
                label={row.label}
                value={row.value}
                unavailableReason={row.unavailableReason}
                deltaLabel={row.deltaLabel}
              />
            ))}
          </div>
          <p className="mt-2 text-[10px] text-gray-500 dark:text-gray-400">
            Hover a card for its formula and the exact API field it reads. The
            CSV export carries the same field paths.
          </p>
        </div>

        <section id="growth" className="scroll-mt-36 space-y-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Growth
          </h2>
          {insights.growth ? (
            <>
              <ExecutiveLineChart
                data={registrationTrend}
                title="New GoGoCash registrations (daily)"
                valueLabel="New users"
                formatY={(n) => n.toLocaleString("en-US")}
              />
              <p className="text-xs text-gray-500 dark:text-gray-400">
                New GoGoCash users in window:{" "}
                <span className="font-semibold text-gray-700 dark:text-gray-300">
                  {insights.growth.newGoGoCashUsers.toLocaleString("en-US")}
                </span>{" "}
                · Source: <code>growth.registrations[]</code>
              </p>
            </>
          ) : (
            <UnavailablePanel
              title="Registration trend unavailable"
              reason={optionalBlockReason("growth")}
            />
          )}
        </section>

        <section id="revenue" className="scroll-mt-36 space-y-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Revenue
          </h2>
          {gmvTrend ? (
            <>
              <ExecutiveLineChart
                data={gmvTrend}
                title={`GMV trend (${GMV_STATISTICS_TAB}ly buckets)`}
                valueLabel="Sale amount"
                formatY={(n) => formatMoney(n, currency, { decimals: 0 })}
              />
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {gmvBundle.description} · Source:{" "}
                <code>
                  statistics.{GMV_STATISTICS_TAB}.series[&quot;
                  {GMV_SERIES_NAME}&quot;]
                </code>
              </p>
            </>
          ) : (
            <UnavailablePanel
              title="GMV trend unavailable"
              reason={`The ${GMV_STATISTICS_TAB} statistics bundle carries no "${GMV_SERIES_NAME}" series, so there is no sale-amount history to chart for this window.`}
            />
          )}
        </section>

        <section id="partners" className="scroll-mt-36 space-y-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Merchants &amp; partners
          </h2>
          <div className="grid gap-4 lg:grid-cols-2">
            <ExecutiveLeaderboard
              title="Top offers by GMV"
              rows={offerLeaderboard}
              primaryHeader={`GMV (${currency}) · Source: topOffers[]`}
              emptyMessage="The API returned no offers with conversions in this window."
            />
            {networkBars.length > 0 ? (
              <ExecutiveBarChart
                data={networkBars}
                xKey="network"
                dataKey="gmv"
                title="GMV by affiliate network"
                formatY={(n) => formatMoney(n, currency, { decimals: 0 })}
              />
            ) : (
              <UnavailablePanel
                title="GMV by affiliate network unavailable"
                reason="The API returned an empty networkBreakdown[] for this window — no network recorded a conversion."
              />
            )}
          </div>
          <div
            className={`-mx-3 rounded-xl border border-gray-200/90 bg-white px-3 sm:mx-0 sm:px-0 dark:border-gray-800 dark:bg-gray-900/60 ${ADMIN_TABLE_SCROLL_CLASS}`}
          >
            <table className="w-full min-w-[640px] text-left text-sm">
              <caption className="sr-only">
                Top offers by GMV, from topOffers[]
              </caption>
              <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold text-gray-500 uppercase dark:border-gray-800 dark:bg-gray-800/50 dark:text-gray-400">
                <tr>
                  <th className="px-4 py-3">Offer</th>
                  <th className="px-4 py-3">Network</th>
                  <th className="px-4 py-3">Provider account</th>
                  <th className="px-4 py-3 text-right">Conversions</th>
                  <th className="px-4 py-3 text-right">GMV</th>
                  <th className="px-4 py-3 text-right">Payout</th>
                </tr>
              </thead>
              <tbody>
                {insights.topOffers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-4 text-gray-500 dark:text-gray-400"
                    >
                      The API returned no offers with conversions in this
                      window.
                    </td>
                  </tr>
                ) : (
                  insights.topOffers.map((offer) => (
                    <tr
                      key={`${offer.networkId}:${offer.providerAccount}:${offer.offerId}`}
                      className="border-b border-gray-100 dark:border-gray-800"
                    >
                      <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">
                        {offer.offerName}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 dark:text-gray-300">
                        {offer.networkId}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 dark:text-gray-300">
                        {offer.providerAccount}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {offer.conversions.toLocaleString("en-US")}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatMoney(offer.gmv, offer.currency)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatMoney(offer.payout, offer.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section id="operations" className="scroll-mt-36 space-y-4 pb-8">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Operations &amp; health
          </h2>

          <div className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900/60">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
              Withdrawal queue
            </h3>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              <StatTile
                label="Pending over 48h"
                value={withdrawMetrics.pendingOver48hCount.toLocaleString(
                  "en-US",
                )}
              />
              <StatTile
                label="Approval rate"
                value={
                  withdrawMetrics.approvalRatePct != null
                    ? `${withdrawMetrics.approvalRatePct}%`
                    : null
                }
                unavailableReason="The API returned null: no withdrawal was decided in this window, so the rate has no denominator."
              />
              <StatTile
                label="Rejected share"
                value={
                  withdrawMetrics.rejectedSharePct != null
                    ? `${withdrawMetrics.rejectedSharePct}%`
                    : null
                }
                unavailableReason="The API returned null: no withdrawal was decided in this window, so the share has no denominator."
              />
              <StatTile
                label="Pending requests"
                value={insights.withdrawByStatus.pending.count.toLocaleString(
                  "en-US",
                )}
              />
            </dl>
            {queue ? (
              <>
                <p className="mt-4 text-[10px] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Pending age buckets · withdrawQueue.pendingAgeBuckets
                </p>
                <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <StatTile
                    label="Under 24h"
                    value={queue.pendingAgeBuckets.under24h.toLocaleString(
                      "en-US",
                    )}
                  />
                  <StatTile
                    label="24–48h"
                    value={queue.pendingAgeBuckets.from24To48h.toLocaleString(
                      "en-US",
                    )}
                  />
                  <StatTile
                    label="Over 48h"
                    value={queue.pendingAgeBuckets.over48h.toLocaleString(
                      "en-US",
                    )}
                  />
                </dl>
                <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  <StatTile
                    label="Pending gross"
                    value={formatMoney(queue.pendingGross, currency)}
                  />
                  <StatTile
                    label="Pending net"
                    value={formatMoney(queue.pendingNet, currency)}
                  />
                  <StatTile
                    label="Approved net"
                    value={formatMoney(queue.approvedNet, currency)}
                  />
                  <StatTile
                    label="Fees collected"
                    value={formatMoney(queue.feesCollected, currency)}
                  />
                </dl>
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  Oldest pending:{" "}
                  {queue.oldestPendingAt
                    ? formatDateTime(queue.oldestPendingAt, { seconds: false })
                    : "no pending withdrawals in the queue"}
                </p>
              </>
            ) : (
              <p className="mt-4 text-sm leading-relaxed text-gray-500 dark:text-gray-400">
                {optionalBlockReason("withdrawQueue")}
              </p>
            )}
          </div>

          {health ? (
            <div className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900/60">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                Conversion health
              </h3>
              <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                <StatTile
                  label="Approved rate"
                  value={
                    health.approvedRatePct != null
                      ? `${health.approvedRatePct}%`
                      : null
                  }
                  unavailableReason="The API returned null: no commercial conversions landed in this window."
                />
                <StatTile
                  label="Pending rate"
                  value={
                    health.pendingRatePct != null
                      ? `${health.pendingRatePct}%`
                      : null
                  }
                  unavailableReason="The API returned null: no commercial conversions landed in this window."
                />
                <StatTile
                  label="Rejected rate"
                  value={
                    health.rejectedRatePct != null
                      ? `${health.rejectedRatePct}%`
                      : null
                  }
                  unavailableReason="The API returned null: no commercial conversions landed in this window."
                />
                <StatTile
                  label="Attributed conversions"
                  value={health.attributedConversions.toLocaleString("en-US")}
                />
                <StatTile
                  label="Attribution coverage"
                  value={
                    health.attributionCoveragePct != null
                      ? `${health.attributionCoveragePct}%`
                      : null
                  }
                  unavailableReason="The API returned null: no commercial conversions landed in this window."
                />
              </dl>
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                Latest conversion:{" "}
                {health.latestConversionAt
                  ? formatDateTime(health.latestConversionAt, {
                      seconds: false,
                    })
                  : "none recorded"}
              </p>
            </div>
          ) : (
            <UnavailablePanel
              title="Conversion health unavailable"
              reason={optionalBlockReason("conversionHealth")}
            />
          )}
        </section>
      </div>

      <aside className="w-full shrink-0 xl:w-80">
        <div className="space-y-4 xl:sticky xl:top-24">
          <ExecutiveAlertList alerts={insights.alerts} />
          <div className="rounded-xl border border-dashed border-gray-300 p-3 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
            <p className="font-semibold text-gray-700 dark:text-gray-300">
              Data contract
            </p>
            <p className="mt-2 leading-relaxed">
              Single source:{" "}
              <code className="rounded bg-gray-100 px-1 dark:bg-gray-800">
                GET /admin/dashboard/insights
              </code>
              , typed as{" "}
              <code className="rounded bg-gray-100 px-1 dark:bg-gray-800">
                DashboardInsightsResponse
              </code>
              . Money is {currency}; the endpoint is single-currency by design
              and this page applies no FX conversion. Field paths per KPI live
              in{" "}
              <code className="rounded bg-gray-100 px-1 dark:bg-gray-800">
                data/executive/kpiDefinitions.ts
              </code>
              .
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}

export default function ExecutiveDashboardPageClient() {
  const [range, setRange] = useState<DashboardInsightRangeValue>("30d");
  const { countrySet = "all" } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const { data, isLoading, isError, error } = useQuery({
    ...dashboardInsightsQueryOptions(range, countrySet),
  });

  return (
    <div className="min-w-0 space-y-6">
      <header className="border-b border-gray-200 pb-6 dark:border-gray-800">
        <p className="text-brand-600 dark:text-brand-400 text-[10px] font-semibold tracking-widest uppercase">
          GoGoCash · Leadership
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-gray-950 dark:text-white">
          Executive dashboard
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-400">
          Growth, revenue, partner performance and operational health, measured
          from <code>GET /admin/dashboard/insights</code>. Every figure below is
          a field of that response; anything the API does not supply is shown as
          unavailable rather than filled in.
        </p>
        {data ? (
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Period {bangkokDate(data.period.from)} to{" "}
            {bangkokDate(data.period.to)}
            {data.lastUpdated
              ? ` · Updated ${formatDateTime(data.lastUpdated, { seconds: false })}`
              : ""}
          </p>
        ) : null}
      </header>

      <div className="flex w-full min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
        <div className="w-full min-w-0 sm:w-auto">
          <DashboardInsightRangeControl value={range} onChange={setRange} />
        </div>
      </div>

      {!canFetch ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {DASHBOARD_INSIGHTS_EMPTY_MESSAGE}
        </p>
      ) : isLoading ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]"
            />
          ))}
        </div>
      ) : isError || !data ? (
        <p
          role="alert"
          className="border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-xl border px-4 py-3 text-sm"
        >
          {getApiErrorMessage(
            error,
            "Could not load executive insights. Refresh the page or check your connection.",
          )}
        </p>
      ) : (
        <ExecutiveDashboardContent insights={data} range={range} />
      )}
    </div>
  );
}
