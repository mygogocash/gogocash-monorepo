"use client";

import { ADMIN_V2_DASHBOARD_INCLUDE_SHARE } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getDashboardInsights } from "@/lib/api/adminV2MoneyHomeApi";
import { downloadCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { assertDashboardApiConfiguration } from "@/lib/query/dashboardQueries";
import { canFetchForCountrySet, permissionForRoute } from "@/lib/rbac";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import RangeToggle from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import {
  PartnerSales,
  PeriodChart,
  PeriodChartState,
  Risks,
  Scorecards,
  ScorecardsLoading,
  ScorecardsNotLoaded,
  SectionsLoading,
  TopBrands,
} from "./ExecutiveSections";
import { readExecutiveAnswer } from "./executiveAnswer";
import { EXECUTIVE_OVERVIEW_TITLE } from "./executiveTitle";
import {
  EXEC_PERIODS,
  asksForShare,
  bangkokDateTime,
  buildBrands,
  buildCards,
  buildChart,
  buildExportCsv,
  buildPartners,
  brandsSentence,
  buildRisks,
  chartTitle,
  chartsByMonth,
  exportFileName,
  loadingSentence,
  monthsRange,
  periodRange,
  periodSentence,
  scorecardSentence,
  type ChartKey,
  type ExecPeriod,
} from "./executiveModel";

const QUERY_KEY = ["redesign-executive-overview"] as const;
const STALE_MS = 60_000;
const VIEW_ALL_HREF = "/conversion";
const NO_ANSWER = "The server did not answer. Try again in a moment.";
const PURPOSE =
  "How the business did over a period: sales, money paid back, members and risks.";
const CUSTOM_RANGE_NOTE_ID = "exec-custom-range-note";
const CUSTOM_RANGE_NOTE = "Custom range comes with the new period picker.";
/** The UTF-8 byte-order mark, so a spreadsheet reads Thai and Vietnamese. */
const BOM = "\uFEFF";

/**
 * Home › Executive overview, the redesign (page 10, approved 24 Oct 2026,
 * #4274). Leadership picks a period, reads the headline numbers against the
 * period before, sees where sales came from and what to look at, and exports
 * the numbers for a report.
 *
 * It reads `GET /admin/dashboard/insights` through the Phase 4 typed client
 * (#4378), whose money blocks give each currency its own line (#4416): once
 * for the period, and once more for the month chart's last six months
 * (`monthsRange`) while the chart is by month (30D, 90D, All). The period's
 * read asks for GoGoCash's share (`include=share`, #4366) on every period
 * but All (`asksForShare`); the month chart's read never does. Mock
 * mode answers from the Phase 4 mock (key `dashboard-insights`); a
 * production build with no API refuses rather than show sample numbers, and
 * an answer missing what the page reads is an error. No country picker is
 * drawn, so the read covers every country the admin may see. The page reads
 * and exports only: it has no edit or decision control for any role.
 */
export default function ExecutiveOverview() {
  const [period, setPeriod] = useState<ExecPeriod>("30D");
  const [picked, setPicked] = useState<ChartKey>("sales");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // This month and Last month are fixed when the page opens, so one visit
  // keeps asking for the same window.
  const [openedAt] = useState(() => new Date());
  const { countrySet = "all", can } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const range = periodRange(period, openedAt);
  const byMonth = chartsByMonth(period);
  const monthsWindow = monthsRange(openedAt);
  // GoGoCash's share (#4366) is one more read on the server, bounded at 3 s;
  // on All it runs out of that bound, so All does not ask for it.
  const share = asksForShare(period);

  const query = useQuery({
    queryKey: [...QUERY_KEY, range, share, countrySet] as const,
    queryFn: async () => {
      assertDashboardApiConfiguration();
      return readExecutiveAnswer(
        await getDashboardInsights(
          share
            ? { range, include: ADMIN_V2_DASHBOARD_INCLUDE_SHARE }
            : { range },
        ),
      );
    },
    enabled: canFetch,
    staleTime: STALE_MS,
    refetchOnMount: "always" as const,
  });

  // The month chart's own read: the same six months for 30D, 90D and All.
  const months = useQuery({
    queryKey: [...QUERY_KEY, "months", monthsWindow, countrySet] as const,
    queryFn: async () => {
      assertDashboardApiConfiguration();
      return readExecutiveAnswer(
        await getDashboardInsights({ range: monthsWindow }),
      );
    },
    enabled: canFetch && byMonth,
    staleTime: STALE_MS,
    refetchOnMount: "always" as const,
  });

  const mayOpen = (path: string) => {
    const permission = permissionForRoute(path);
    return permission === null || can(permission);
  };

  // A failed read keeps the numbers it had cached (React Query holds on to
  // `data`), but those are not this read's numbers: none are drawn or
  // exported under "Could not load" (board 1D).
  const data = query.isError ? undefined : query.data;
  const monthsData = months.isError ? undefined : months.data;
  const chartAnswer = byMonth ? monthsData : data;
  const loaded = data
    ? {
        cards: buildCards(data, period),
        chart: chartAnswer ? buildChart(chartAnswer, period, picked) : null,
        partners: buildPartners(data),
        brands: buildBrands(data),
        brandsSentence: brandsSentence(data.topOffers.length),
        risks: buildRisks(data.alerts ?? [], mayOpen),
      }
    : null;

  function exportNumbers() {
    if (!data || !loaded) return;
    const name = exportFileName(period, data.period);
    const csv = buildExportCsv({
      range: period,
      period: data.period,
      cards: loaded.cards,
      partners: loaded.partners,
      brands: loaded.brands,
      brandsSentence: loaded.brandsSentence,
    });
    // The UTF-8 byte-order mark, as the other redesign exports write it, so
    // a spreadsheet reads "·" and a Thai or Vietnamese name as written.
    downloadCsv(name, `${BOM}${csv}`);
    setToast({
      title: "Numbers exported",
      text: `${name} is in your downloads.`,
    });
  }

  let sentence: string;
  let body;
  if (!canFetch) {
    sentence = periodSentence(period);
    body = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        You have no countries assigned, so there are no numbers to show.
      </p>
    );
  } else if (query.isError) {
    sentence = periodSentence(period);
    body = (
      <>
        <StateBlock
          variant="error"
          what="the numbers"
          reason={getApiErrorMessage(query.error, NO_ANSWER)}
          onRetry={() => void query.refetch()}
        />
        <ScorecardsNotLoaded />
      </>
    );
  } else if (!data || !loaded) {
    sentence = loadingSentence(period);
    body = <ScorecardsLoading />;
  } else {
    sentence = scorecardSentence(period, data);
    body = (
      <Scorecards cards={loaded.cards} picked={picked} onPick={setPicked} />
    );
  }

  // On Bangkok's clock, like the window's days the sentence names; the
  // header's zone note says so once, so the stamp carries no suffix.
  // An unreadable time is left out, as page 7 does, never "Updated —.".
  const made = bangkokDateTime(data?.lastUpdated);
  const updated = made === EMPTY_VALUE ? "" : ` Updated ${made}.`;

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        timeZoneNote="bangkok"
        title={EXECUTIVE_OVERVIEW_TITLE}
        icon="grid"
        subtitle={`${PURPOSE}${updated}`}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />

      <section
        aria-labelledby="exec-scorecard-title"
        className="flex flex-col gap-2.5"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
            <h2
              id="exec-scorecard-title"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Scorecard
            </h2>
            <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
              {sentence}
            </p>
          </div>
          {/* min-w-0: a flex item keeps its content's width unless told
              otherwise. Around the old scrolling box this row held the
              toggle's 328px, hung over the column at 360px and was cut by
              the frame at 320px (measured). The kit's toggle now wraps
              (#4350) and the row fits from 320px without it too (measured
              6 Nov 2026); it stays so no control holds the row wider than
              the column. */}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <RangeToggle
              options={EXEC_PERIODS}
              value={period}
              onChange={setPeriod}
              label="Period"
            />
            {/* A free range waits for the period picker of #4350: drawn
                greyed, its reason in words below (a disabled button takes
                no focus, and a title shows on no touch screen). */}
            <Button
              variant="secondary"
              size="header"
              icon="calendar"
              disabled
              aria-describedby={CUSTOM_RANGE_NOTE_ID}
            >
              Custom range
            </Button>
            <Button
              variant="secondary"
              size="header"
              icon="download"
              disabled={!loaded}
              onClick={exportNumbers}
            >
              Export numbers (CSV)
            </Button>
          </div>
          <p
            id={CUSTOM_RANGE_NOTE_ID}
            className="text-ggc-caption text-ggc-ink-muted m-0 basis-full text-right"
          >
            {CUSTOM_RANGE_NOTE}
          </p>
        </div>
        {body}
      </section>

      {canFetch && !query.isError && !loaded ? (
        <SectionsLoading chartTitle={chartTitle(period, picked)} />
      ) : null}

      {data && loaded ? (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-stretch gap-4">
            {loaded.chart ? (
              <PeriodChart chart={loaded.chart} />
            ) : (
              <PeriodChartState
                title={chartTitle(period, picked)}
                error={
                  months.isError
                    ? {
                        reason: getApiErrorMessage(months.error, NO_ANSWER),
                        onRetry: () => void months.refetch(),
                      }
                    : undefined
                }
              />
            )}
            <PartnerSales partners={loaded.partners} />
          </div>
          <TopBrands
            brands={loaded.brands}
            sentence={loaded.brandsSentence}
            hasBefore={period !== "All"}
            viewAllHref={mayOpen(VIEW_ALL_HREF) ? VIEW_ALL_HREF : undefined}
          />
          <Risks risks={loaded.risks} lastUpdated={data.lastUpdated} />
        </>
      ) : null}

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
