"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getShopOrdersWatchRuns,
  type ShopOrdersWatchRunDetail,
  type ShopOrdersWatchRunSummary,
  type ShopOrdersWatchShop,
} from "@/lib/api/shopOrdersWatchApi";

import PageHeader from "../PageHeader";
import { formatBangkokTime, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import KeepFocus, { KEEP_FOCUS_TARGET, keepFocusItem } from "../ui/KeepFocus";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import Tabs from "../ui/Tabs";
import { isRefusal } from "../ui/refusal";
import { useAddressView } from "../ui/useAddressView";
import {
  SHOW_KEY,
  readDay,
  readShown,
  watchDayHref,
  watchViewCorrection,
} from "./shopOrdersWatchAddress";
import {
  dropWords,
  modeWords,
  outcomeIsProblem,
  outcomeText,
  periodWords,
  rateWords,
  scoreWords,
  shopKey,
  shopsWord,
  shownShops,
  verdictTone,
  verdictWords,
} from "./shopOrdersWatchModel";

const TITLE = "Shop orders watch";
const SUBTITLE =
  "Each morning at 07:30 Bangkok time the watch compares each shop's orders per Shop Now tap in the last 7 days, ending 2 days ago, with its own rate in the 14 days before, and flags large, unlikely falls. Near misses are listed for tuning.";
const HQ_ONLY = "The shop orders watch is for head-office admins only.";

/** Below 768px a judged shop is a card headed by the shop and its partner. */
const SHOP_STACKED: DataTableStacked<ShopOrdersWatchShop> = {
  title: (shop) => (shop.partner ? `${shop.shop}, ${shop.partner}` : shop.shop),
  tieBreak: (shop) => `offer ${shop.offerId}`,
  titleColumn: "shop",
  status: "verdict",
  facts: ["orders", "rate", "drop", "score"],
  headingLevel: 3,
};

/** Below 768px a run is a card headed by its day; its day button opens it. */
const RUN_STACKED: DataTableStacked<ShopOrdersWatchRunSummary> = {
  title: (run) => `Run of ${formatDateTimeLine(run.day)}`,
  facts: ["mode", "outcome", "judged", "flagged"],
  action: "day",
  headingLevel: 3,
};

function shopColumns(): readonly DataTableColumn<ShopOrdersWatchShop>[] {
  return [
    {
      key: "shop",
      header: "Shop",
      width: "minmax(160px, 1.4fr)",
      cell: (shop) => (
        <TextCell strong sub={shop.partner || "—"}>
          {shop.shop}
        </TextCell>
      ),
    },
    {
      key: "verdict",
      header: "Verdict",
      width: "minmax(110px, 0.7fr)",
      cell: (shop) => (
        <StatusPill
          label={verdictWords(shop.verdict)}
          tone={verdictTone(shop.verdict)}
        />
      ),
    },
    {
      key: "taps",
      header: "Taps",
      width: "minmax(72px, 0.5fr)",
      align: "end",
      cell: (shop) => (
        <TextCell>{shop.recentTaps.toLocaleString("en-US")}</TextCell>
      ),
    },
    {
      key: "orders",
      header: "Orders",
      width: "minmax(72px, 0.5fr)",
      align: "end",
      cell: (shop) => (
        <TextCell>{shop.recentOrders.toLocaleString("en-US")}</TextCell>
      ),
    },
    {
      key: "expected",
      header: "Expected",
      width: "minmax(80px, 0.5fr)",
      align: "end",
      cell: (shop) => (
        <TextCell>{Math.round(shop.expected).toLocaleString("en-US")}</TextCell>
      ),
    },
    {
      key: "rate",
      header: "Orders per tap",
      width: "minmax(130px, 0.8fr)",
      cell: (shop) => <TextCell>{rateWords(shop)}</TextCell>,
    },
    {
      key: "drop",
      header: "Drop",
      width: "minmax(64px, 0.4fr)",
      align: "end",
      cell: (shop) => <TextCell>{dropWords(shop.drop)}</TextCell>,
    },
    {
      key: "score",
      header: "Score",
      width: "minmax(64px, 0.4fr)",
      align: "end",
      cell: (shop) => <TextCell>{scoreWords(shop.z)}</TextCell>,
    },
  ];
}

function runColumns(input: {
  shownDay: string | null;
  onOpen: (day: string) => void;
}): readonly DataTableColumn<ShopOrdersWatchRunSummary>[] {
  return [
    {
      key: "day",
      header: "Day",
      width: "minmax(120px, 0.7fr)",
      cell: (run) => {
        const shown = run.day === input.shownDay;
        return (
          <Button
            variant="text"
            aria-current={shown ? "true" : undefined}
            aria-label={`Open the run of ${formatDateTimeLine(run.day)}`}
            className={shown ? "font-bold" : undefined}
            onClick={() => input.onOpen(run.day)}
          >
            {formatDateTimeLine(run.day)}
          </Button>
        );
      },
    },
    {
      key: "mode",
      header: "Mode",
      width: "minmax(100px, 0.6fr)",
      cell: (run) => <TextCell>{modeWords(run.mode)}</TextCell>,
    },
    {
      key: "outcome",
      header: "Outcome",
      width: "minmax(220px, 2fr)",
      cell: (run) =>
        outcomeIsProblem(run.status) ? (
          <span className="text-ggc-body text-ggc-warning font-medium">
            {outcomeText(run)}
          </span>
        ) : (
          <TextCell>{outcomeText(run)}</TextCell>
        ),
    },
    {
      key: "judged",
      header: "Judged",
      width: "minmax(64px, 0.4fr)",
      align: "end",
      cell: (run) => <TextCell>{String(run.judged)}</TextCell>,
    },
    {
      key: "flagged",
      header: "Flagged",
      width: "minmax(64px, 0.4fr)",
      align: "end",
      cell: (run) => <TextCell>{String(run.flagged)}</TextCell>,
    },
    {
      key: "near",
      header: "Near misses",
      width: "minmax(88px, 0.5fr)",
      align: "end",
      cell: (run) => <TextCell>{String(run.nearMisses)}</TextCell>,
    },
  ];
}

function runTotals(
  run: ShopOrdersWatchRunDetail,
  newest: boolean,
): SummaryTotal[] {
  const time = run.ranAt ? formatBangkokTime(run.ranAt) : "";
  return [
    {
      label: newest ? "Latest run" : "Run shown",
      value: formatDateTimeLine(run.day),
      unit: "",
      foot: time
        ? `${time} Bangkok time · ${modeWords(run.mode)}`
        : modeWords(run.mode),
    },
    {
      label: "Judged",
      value: String(run.judged),
      unit: run.judged === 1 ? "shop" : "shops",
      foot: "Enough taps and orders to judge",
    },
    {
      label: "Flagged",
      value: String(run.flagged),
      unit: run.flagged === 1 ? "shop" : "shops",
      foot: outcomeText(run),
    },
    {
      label: "Near misses",
      value: String(run.nearMisses),
      unit: run.nearMisses === 1 ? "shop" : "shops",
      foot: "Listed for tuning, not emailed",
    },
  ];
}

function JudgedShops({
  run,
  shown,
  onShow,
}: {
  run: ShopOrdersWatchRunDetail;
  shown: "attention" | "all";
  onShow: (next: "attention" | "all") => void;
}) {
  const rows = shownShops(run.shops, shown);
  const attention = shownShops(run.shops, "attention").length;
  const okKept = run.shops.length - attention;
  const day = formatDateTimeLine(run.day);
  return (
    <section aria-labelledby="judged-shops" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2
          id="judged-shops"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          {`Judged shops · run of ${day}`}
        </h2>
        {run.period ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {`Last 7 days: ${periodWords(run.period)}. Flagged first, then near misses.`}
          </p>
        ) : null}
      </div>
      {run.shops.length > 0 ? (
        <Tabs
          as="group"
          label="Show"
          items={[
            {
              key: "attention",
              label: "Flagged and near misses",
              count: attention,
              current: shown === "attention",
              onSelect: () => onShow("attention"),
            },
            {
              key: "all",
              label: "All",
              count: run.shops.length,
              current: shown === "all",
              onSelect: () => onShow("all"),
            },
          ]}
          countUnit={{ one: "shop", many: "shops" }}
        />
      ) : null}
      {run.shops.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No judged shops in this run"
          text={outcomeText(run)}
        />
      ) : rows.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No flagged shops or near misses"
          text={`Every judged shop in this run is OK. Show all ${shopsWord(run.shops.length)} to see them.`}
          onClearFilters={() => onShow("all")}
        />
      ) : (
        <DataTable
          title={`Judged shops, run of ${day}`}
          columns={shopColumns()}
          rows={rows}
          rowKey={shopKey}
          minWidth={880}
          density="list"
          stacked={SHOP_STACKED}
        />
      )}
      {shown === "attention" && okKept > 0 && rows.length > 0 ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {`${okKept} more judged ${okKept === 1 ? "shop is" : "shops are"} OK. Choose All to see them.`}
        </p>
      ) : null}
      {run.shopsLeftOut > 0 ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {`${run.shopsLeftOut} more judged shop${run.shopsLeftOut === 1 ? " is" : "s are"} not shown.`}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Shop orders watch (#3133 F2), redesigned from the leftover-pages review
 * canvas (board 1, approved 3 Dec 2026). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=shop-orders-watch on
 * `/conversion/shop-orders-watch`.
 *
 * Read only. Head office only: the API refuses everyone else, and this page
 * says so without asking. Each morning's saved run: its counts, the shops it
 * judged and the runs kept. The shown run and the list's view live in the
 * address.
 */
export default function ShopOrdersWatchPage() {
  const { isHq } = usePermissions();
  const address = useAddressView();
  const { replace, push } = address;
  const day = readDay(address.params);
  const shown = readShown(address.params);

  const query = useQuery({
    queryKey: ["conversion", "shop-orders-watch", day ?? "latest"] as const,
    queryFn: () => getShopOrdersWatchRuns(day ?? undefined),
    enabled: isHq,
    // A new run lands every morning: read again on every visit.
    refetchOnMount: "always",
    placeholderData: keepPreviousData,
  });

  const report = query.data ?? null;
  // A refusal is the whole page's answer: the API refuses every day alike.
  const refused = query.isError && isRefusal(query.error);
  const refusalFocus = useRefusalFocus(refused);
  const refusalRef = refusalFocus.ref;
  /**
   * The refusal line is where KeepFocus sends focus when a refusal removes the
   * control that held it, such as a cached run's day button (#7479 review).
   */
  const refusalLine = useCallback(
    (line: HTMLParagraphElement | null) => {
      refusalRef.current = line;
      for (const name of Object.keys(KEEP_FOCUS_TARGET)) {
        line?.setAttribute(name, "");
      }
    },
    [refusalRef],
  );
  const retry = () => {
    refusalFocus.retried();
    void query.refetch();
  };
  const newestDay = report?.runs[0]?.day ?? null;

  // A default, malformed or unknown view leaves the address once the runs
  // have answered for this day.
  useEffect(() => {
    // A cached report can name an older newest run, so an explicit day is
    // judged only against runs read since this visit began (#7479 review).
    // A failed read keeps the cached report, so it decides nothing either.
    if (
      !report ||
      query.isPlaceholderData ||
      query.isError ||
      !query.isFetchedAfterMount
    ) {
      return;
    }
    const patch = watchViewCorrection(address.params, newestDay);
    if (patch) replace(patch);
  }, [
    report,
    query.isPlaceholderData,
    query.isFetchedAfterMount,
    query.isError,
    address.params,
    newestDay,
    replace,
  ]);

  if (!isHq) {
    return (
      <PageContainer width="wide">
        <PageHeader
          title={TITLE}
          icon="chart"
          tile="warning"
          subtitle={SUBTITLE}
        />
        <Notice tone="rule">{HQ_ONLY}</Notice>
      </PageContainer>
    );
  }

  let body;
  if (refused) {
    // Only the refusal, even over a cached report: its runs and day buttons
    // would each be refused again (#7479 review).
    body = (
      <div {...keepFocusItem("refusal")}>
        <RefusalLine
          ref={refusalLine}
          error={query.error}
          about="Could not load the shop orders watch."
        />
      </div>
    );
  } else if (!report) {
    // Loading and failed in one place: Try again turns the box back into grey
    // blocks and hands focus to the main panel, never the body (#7479 review).
    body = (
      <StateBlock
        variant="read"
        what="the shop orders watch"
        shape="rows"
        count={5}
        label="Loading the shop orders watch"
        error={query.isError && !query.isFetching ? query.error : null}
        onRetry={retry}
      />
    );
  } else {
    const run = report.run;
    // The runs list kept from the last day while the next loads is never read
    // as "no runs" (#5812 review r3, M1).
    const placeholderEmpty =
      query.isPlaceholderData && report.runs.length === 0;
    const runShown = query.isPlaceholderData ? null : run;
    body = (
      <>
        {query.isError || query.isPlaceholderData ? (
          <StateBlock
            variant="read"
            what="that run"
            shape="rows"
            count={4}
            label="Loading the run"
            error={query.isError && !query.isFetching ? query.error : null}
            onRetry={retry}
          />
        ) : runShown ? (
          <>
            <SummaryFrames
              totals={runTotals(runShown, runShown.day === newestDay)}
            />
            <JudgedShops
              run={runShown}
              shown={shown}
              onShow={(next) =>
                replace({ [SHOW_KEY]: next === "all" ? "all" : null })
              }
            />
          </>
        ) : (
          <StateBlock
            variant="empty"
            title={
              day
                ? `No run on ${formatDateTimeLine(day)}`
                : "No run recorded yet"
            }
            text={
              day
                ? "The watch kept no run for that day. Pick a day below."
                : "The first run appears here after 07:30 Bangkok time on a day the watch is on."
            }
          />
        )}

        <section aria-labelledby="watch-runs" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2
              id="watch-runs"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Runs
            </h2>
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {report.retentionDays > 0
                ? `Runs are kept for ${report.retentionDays} days. Pick a day to open its run.`
                : "Pick a day to open its run."}
            </p>
          </div>
          {placeholderEmpty ? (
            <StateBlock
              variant="loading"
              shape="rows"
              count={3}
              label="Loading the runs"
            />
          ) : report.runs.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No runs kept"
              text="Runs appear here once the watch has run."
            />
          ) : (
            <DataTable
              title="Runs"
              columns={runColumns({
                shownDay: runShown?.day ?? null,
                onOpen: (next) => push(watchDayHref(next, newestDay)),
              })}
              rows={report.runs}
              rowKey={(item) => item.day}
              minWidth={760}
              density="list"
              stacked={RUN_STACKED}
            />
          )}
        </section>
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title={TITLE}
        icon="chart"
        tile="warning"
        subtitle={SUBTITLE}
      />
      {/* A refusal that removes the focused control (a cached run's day
          button) moves focus to the refusal line, never the page body; a
          first-read refusal takes none (#7479 review). */}
      <KeepFocus className="contents">{body}</KeepFocus>
    </PageContainer>
  );
}
