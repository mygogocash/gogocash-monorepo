"use client";

import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getMissingOrderStats } from "@/lib/api/adminModulesApi";
import { getDashboardInsights } from "@/lib/api/adminV2MoneyHomeApi";
import { listHeldConversions } from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { assertDashboardApiConfiguration } from "@/lib/query/dashboardQueries";
import {
  canFetchForCountrySet,
  isHqCountrySet,
  permissionForRoute,
  type AdminCountrySet,
} from "@/lib/rbac";
import type { DashboardInsightRange } from "@/types/api";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import RefusalLine from "../ui/RefusalLine";
import { isRefusal, refusalWords } from "../ui/refusal";
import ConversionsChart from "./ConversionsChart";
import {
  readNeedsYouTodayChoice,
  saveNeedsYouTodayChoice,
  type NeedsYouTodayChoice,
} from "./needsYouTodayChoice";
import NeedsYouToday, { type TaskSourceFailure } from "./NeedsYouToday";
import PlatformNumbers, {
  KpiFrames,
  KpiFramesLoading,
} from "./PlatformNumbers";
import ShareTable from "./ShareTable";
import { readDashboardAnswer } from "./dashboardAnswer";
import {
  bankDetailsFailure,
  buildDailyConversions,
  buildKpiFrames,
  buildShareRows,
  buildTasks,
  countryOptions,
  dashboardMoney,
  pageSubtitle,
  rangeSentence,
  toInsightRange,
  type DashboardRangeLabel,
} from "./dashboardModel";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["redesign-dashboard"] as const;
const STALE_MS = 60_000;

/**
 * `GET /admin/dashboard/insights` through the Phase 4 typed client (#4378),
 * whose money blocks give each currency its own line (#4416); mock mode
 * answers from the Phase 4 mock (key `dashboard-insights`). A production
 * build with no API refuses rather than show sample numbers, and an answer
 * missing what the page reads is an error (`readDashboardAnswer`). Empty
 * `market` is every country the admin may see, one query with the tasks'
 * read.
 */
function insightsQuery(
  range: DashboardInsightRange,
  countrySet: AdminCountrySet,
  market = "",
) {
  return {
    queryKey: [...QUERY_KEY, "insights", range, countrySet, market] as const,
    queryFn: async () => {
      assertDashboardApiConfiguration();
      return readDashboardAnswer(
        await getDashboardInsights(market ? { range, market } : { range }),
      );
    },
    enabled: canFetchForCountrySet(countrySet),
    staleTime: STALE_MS,
    refetchOnMount: "always" as const,
  };
}

/**
 * Task withdrawal counts come from insights, and those blocks ignore `range`:
 * the pending queue and (#4965) the requests waiting on member bank details
 * with their money per currency, so the page downloads no withdrawal to add
 * them up. Pinning it keeps "Needs you today" still while the range toggle
 * reloads the numbers, and it is the same request as the default 30D view.
 */
const TASK_INSIGHT_RANGE = "30d" as const;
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
  // The admin's own choice for the panel, read once per visit; null means they
  // never chose, and the panel then opens by itself when tasks wait.
  const [tasksChoice, setTasksChoice] = useState<NeedsYouTodayChoice | null>(
    readNeedsYouTodayChoice,
  );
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
  const everyCountry = useQuery(insightsQuery(TASK_INSIGHT_RANGE, countrySet));
  const view = useQuery(insightsQuery(insightRange, countrySet, market));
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
  const sources = [
    {
      label: "withdrawals",
      on: mayWithdraw && canFetch,
      query: everyCountry,
    },
    { label: "missing conversion claims", on: mayMissing, query: missingStats },
    { label: "held conversions", on: mayHeld, query: held },
  ] as const;
  type Source = (typeof sources)[number];
  // A first read folds the list; a read again after a failure does not (#5798
  // review round 1, L1). TanStack draws that re-read two ways: a source with
  // no rows goes back to pending (`isFetched` tells it from a first read),
  // and one that still holds rows from an earlier read stays in error while
  // it fetches, the normal revisit path for withdrawals (review round 2, M1).
  // Either way it is busy, and its failure line waits for the answer, so a
  // retry that fails again draws a new alert a screen reader announces.
  const checking = sources.some(
    (s) => s.on && s.query.isPending && !s.query.isFetched,
  );
  const readAgain = (s: Source) =>
    s.on &&
    ((s.query.isPending && s.query.isFetched) ||
      (s.query.isError && s.query.isFetching));
  // A refusal (a 403) is the server's answer, and trying again cannot change
  // it (checklist rule 11): it shows the server's words, offers no Try again,
  // and is left out of the count, as a source the permission check leaves out
  // is (#5798 review round 1, M1).
  const refused = (s: Source) =>
    s.on && s.query.isError && isRefusal(s.query.error);
  const failures = sources
    .filter((s) => s.on && s.query.isError && !readAgain(s))
    .map((s): TaskSourceFailure =>
      refused(s)
        ? {
            label: s.label,
            kind: "refused",
            message: refusalWords(s.query.error),
          }
        : {
            label: s.label,
            kind: "failed",
            message: getApiErrorMessage(s.query.error, "It did not answer."),
          },
    );
  // A source whose last read failed shows its failure line and none of the
  // rows an earlier read gave, so no old amount sits beside "Could not check".
  const answered = <T,>(on: boolean, query: { data?: T; isError: boolean }) =>
    on && !query.isError ? query.data : null;
  const taskInsights = answered(mayWithdraw, everyCountry);
  // Insights answered, so the withdrawals read did not fail: the bank-details
  // figure is that source's only line, and each line is one source (L3).
  const bankDetails = taskInsights ? bankDetailsFailure(taskInsights) : null;
  // The figure the server could not total just now, asked again: its line
  // waits for the answer too.
  const bankDetailsReadAgain =
    bankDetails?.kind === "failed" && everyCountry.isFetching;
  if (bankDetails && !bankDetailsReadAgain) {
    failures.push({ label: "bank details requests", ...bankDetails });
  }
  const rereading = sources.some(readAgain) || bankDetailsReadAgain;
  const totalSources = sources.filter((s) => s.on && !refused(s)).length;
  // Only what can read differently next time: never a refusal, and never the
  // figure an older server does not send.
  const retryFailed = () => {
    for (const s of sources) {
      if (s.on && s.query.isError && !refused(s)) void s.query.refetch();
    }
    if (bankDetails?.kind === "failed") void everyCountry.refetch();
  };
  const tasks = buildTasks({
    insights: taskInsights,
    missingStats: answered(mayMissing, missingStats),
    held: answered(mayHeld, held),
  });

  const tasksOpenNow = tasksChoice ? tasksChoice === "open" : tasks.length > 0;

  const data = view.data;
  // Each currency in its own money (D22). The answer is typed as #4416 sends
  // it; until that reaches production with the next promote, a server may
  // leave out the period before's lines and each row's lines, and
  // `dashboardMoney` and `buildShareRows` read them as absent.
  const money = data
    ? dashboardMoney({
        range,
        market,
        kpis: data.kpis,
        currencyBreakdown: data.currencyBreakdown,
        priorCurrencyBreakdown: data.priorCurrencyBreakdown,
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
  } else if (view.isError && view.isFetching) {
    // Read again after a failure while the numbers of an earlier read are
    // still cached: TanStack keeps it in error, so draw what a read with
    // nothing cached draws. Try again goes (nothing to press twice, and
    // `KeepFocus` moves focus to the title), the old numbers never come back,
    // and a retry that fails again draws a new alert (#5798 review round 2,
    // M1's sibling).
    numbers = <KpiFramesLoading />;
  } else if (view.isError && isRefusal(view.error)) {
    // Trying again cannot change a refusal (rule 11): the server's words, and
    // no Try again (#5798 review round 1, M1's sibling).
    numbers = <RefusalLine error={view.error} />;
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
  } else if (!data || !daily) {
    numbers = <KpiFramesLoading />;
  } else {
    const total = data.kpis.current.conversionCount;
    numbers = (
      <>
        <KpiFrames frames={buildKpiFrames(data.kpis, range, money)} />
        <ConversionsChart points={daily.points} average={daily.average} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-stretch gap-4">
          <ShareTable
            title="Top brands"
            first="Brand"
            rows={buildShareRows(
              data.topOffers.map((offer) => ({
                key: `${offer.networkId}:${offer.offerId}`,
                name: offer.offerName,
                conversions: offer.conversions,
                payout: offer.payout,
                moneyByCurrency: offer.moneyByCurrency,
                logoUrl: offer.logoUrl,
                tieBreak: `${offer.networkId} offer ${offer.offerId}`,
              })),
              total,
              "brand",
              money,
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
                moneyByCurrency: network.moneyByCurrency,
                tieBreak: network.networkId,
              })),
              total,
              "partner",
              money,
            )}
            emptyText="No partner had a conversion in this range."
            viewAllHref={mayConversions ? VIEW_ALL_HREF : undefined}
          />
        </div>
      </>
    );
  }

  return (
    <PageContainer width="wide" className="font-ggc text-ggc-body text-ggc-ink">
      <PageHeader
        title="Platform dashboard"
        icon="chart"
        subtitle={pageSubtitle(range, everyCountry.data?.lastUpdated)}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      <NeedsYouToday
        tasks={tasks}
        checking={checking}
        rereading={rereading}
        failures={failures}
        totalSources={totalSources}
        onRetry={retryFailed}
        open={tasksOpenNow}
        onToggle={() => {
          const next = tasksOpenNow ? "closed" : "open";
          saveNeedsYouTodayChoice(next);
          setTasksChoice(next);
        }}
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
      >
        {numbers}
      </PlatformNumbers>
    </PageContainer>
  );
}
