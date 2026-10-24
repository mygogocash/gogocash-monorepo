"use client";

import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { apiClient } from "@/lib/api";
import { getMissingOrderStats } from "@/lib/api/adminModulesApi";
import { listHeldConversions } from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { dashboardInsightsQueryOptions } from "@/lib/query/dashboardQueries";
import {
  canFetchForCountrySet,
  isHqCountrySet,
  permissionForRoute,
} from "@/lib/rbac";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConversionsChart from "./ConversionsChart";
import NeedsYouToday, { type TaskSourceFailure } from "./NeedsYouToday";
import PlatformNumbers, {
  KpiFrames,
  KpiFramesLoading,
} from "./PlatformNumbers";
import ShareTable from "./ShareTable";
import {
  buildDailyConversions,
  buildKpiFrames,
  buildShareRows,
  buildTasks,
  countryOptions,
  moneyCoverage,
  moneyCoverageNote,
  pageSubtitle,
  rangeSentence,
  toInsightRange,
  type DashboardRangeLabel,
} from "./dashboardModel";

const QUERY_KEY = ["redesign-dashboard"] as const;
const STALE_MS = 60_000;
/**
 * Task withdrawal counts come from insights, and that block ignores `range`.
 * Pinning it keeps "Needs you today" still while the range toggle reloads the
 * numbers, and it is the same request as the default 30D view.
 */
const TASK_INSIGHT_RANGE = "30d" as const;
/** More waiting requests than this and their THB total is left out, not guessed. */
const AWAITING_PAGE = 100;
const VIEW_ALL_HREF = "/conversion";

/**
 * Overview › Platform dashboard, the redesign (tab 7, approved 19 Oct 2026).
 *
 * The numbers come from the current dashboard's API (`GET
 * /admin/dashboard/insights`), with the Country picker sent as `market`
 * (#3678). "Needs you today" always reads every country the admin sees: the
 * picker and the range toggle narrow "How the platform did" only. Each task
 * source is its own request, read only when the admin may open its page, so
 * one that fails says so on its own line and the rest of the page still works.
 */
export default function PlatformDashboard() {
  const [range, setRange] = useState<DashboardRangeLabel>("30D");
  const [market, setMarket] = useState("");
  const [tasksOpen, setTasksOpen] = useState(false);
  const { countrySet = "all", can } = usePermissions();

  const mayOpen = (path: string) => {
    const permission = permissionForRoute(path);
    return permission === null || can(permission);
  };
  const mayWithdraw = mayOpen("/withdraw");
  const mayMissing = mayOpen("/missing-orders");
  const mayHeld = mayOpen("/conversion/held");
  const mayConversions = mayOpen(VIEW_ALL_HREF);
  const canFetch = canFetchForCountrySet(countrySet);
  const insightRange = toInsightRange(range);

  // With 30D and no country picked the two are one query and one request.
  const everyCountry = useQuery(
    dashboardInsightsQueryOptions(TASK_INSIGHT_RANGE, countrySet),
  );
  const view = useQuery(
    dashboardInsightsQueryOptions(insightRange, countrySet, market),
  );
  const missingStats = useQuery({
    queryKey: [...QUERY_KEY, "missing-orders-stats"],
    queryFn: () => getMissingOrderStats(),
    enabled: mayMissing,
    staleTime: STALE_MS,
  });
  const held = useQuery({
    queryKey: [...QUERY_KEY, "held-conversions"],
    queryFn: () => listHeldConversions(),
    enabled: mayHeld,
    staleTime: STALE_MS,
  });
  const awaiting = useQuery({
    queryKey: [...QUERY_KEY, "withdraw-awaiting-details"],
    queryFn: () =>
      apiClient.getWithdraws({
        status: "awaiting_payout_details",
        limit: AWAITING_PAGE,
      }),
    enabled: mayWithdraw,
    staleTime: STALE_MS,
  });

  const sources = [
    {
      label: "withdrawals",
      on: mayWithdraw && canFetch,
      query: everyCountry,
    },
    { label: "missing conversion claims", on: mayMissing, query: missingStats },
    { label: "held conversions", on: mayHeld, query: held },
    { label: "bank details requests", on: mayWithdraw, query: awaiting },
  ] as const;
  const checking = sources.some((s) => s.on && s.query.isPending);
  const failures: TaskSourceFailure[] = sources
    .filter((s) => s.on && s.query.isError)
    .map((s) => ({
      label: s.label,
      message: getApiErrorMessage(s.query.error, "It did not answer."),
    }));
  const tasks = buildTasks({
    insights: mayWithdraw ? everyCountry.data : null,
    missingStats: mayMissing ? missingStats.data : null,
    held: mayHeld ? held.data : null,
    awaiting: mayWithdraw ? awaiting.data : null,
  });

  const data = view.data;
  const coverage = data
    ? moneyCoverage({
        market,
        conversions: data.kpis.current.conversionCount,
        sale: data.kpis.current.conversionTotalSaleAmount,
        payout: data.kpis.current.conversionTotalPayout,
        currencyBreakdown: data.currencyBreakdown,
      })
    : null;
  const daily = data
    ? buildDailyConversions({ period: data.period, day: data.statistics?.day })
    : null;

  let numbers;
  if (!canFetch) {
    numbers = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        You have no countries assigned, so there are no numbers to show.
      </p>
    );
  } else if (view.isError) {
    numbers = (
      <div className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-wrap items-center gap-3 border px-6 py-5">
        <p role="alert" className="text-ggc-body text-ggc-danger m-0 flex-auto">
          {getApiErrorMessage(
            view.error,
            "Could not load the platform numbers.",
          )}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void view.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  } else if (!data || !coverage || !daily) {
    numbers = <KpiFramesLoading />;
  } else {
    const total = data.kpis.current.conversionCount;
    numbers = (
      <>
        <KpiFrames frames={buildKpiFrames(data.kpis, range, coverage)} />
        <ConversionsChart points={daily.points} average={daily.average} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(380px,1fr))] items-start gap-4">
          <ShareTable
            title="Top brands"
            first="Brand"
            rows={buildShareRows(
              data.topOffers.map((offer) => ({
                key: `${offer.networkId}:${offer.offerId}`,
                name: offer.offerName,
                conversions: offer.conversions,
                payout: offer.payout,
                logoUrl: offer.logoUrl,
              })),
              total,
              "brand",
              coverage,
            )}
            emptyText="No brand had a conversion in this range."
            viewAllHref={mayConversions ? VIEW_ALL_HREF : undefined}
          />
          <ShareTable
            title="By partner"
            first="Partner"
            rows={buildShareRows(
              data.networkBreakdown.map((network) => ({
                key: network.networkId,
                name: network.networkName,
                conversions: network.conversions,
                payout: network.payout,
              })),
              total,
              "partner",
              coverage,
            )}
            emptyText="No partner had a conversion in this range."
            viewAllHref={mayConversions ? VIEW_ALL_HREF : undefined}
          />
        </div>
      </>
    );
  }

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        title="Platform dashboard"
        icon="chart"
        subtitle={pageSubtitle(range, everyCountry.data?.lastUpdated)}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      <NeedsYouToday
        tasks={tasks}
        checking={checking}
        failures={failures}
        open={tasksOpen}
        onToggle={() => setTasksOpen((was) => !was)}
      />
      <PlatformNumbers
        range={range}
        onRangeChange={setRange}
        market={market}
        onMarketChange={setMarket}
        countries={countryOptions(countrySet, SEEDED_COUNTRIES)}
        allCountriesLabel={
          isHqCountrySet(countrySet) ? "All countries" : "All your countries"
        }
        sentence={data ? rangeSentence(range, data.period) : ""}
        moneyNote={coverage ? moneyCoverageNote(coverage) : null}
      >
        {numbers}
      </PlatformNumbers>
    </div>
  );
}
