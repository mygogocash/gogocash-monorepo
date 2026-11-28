"use client";

import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  AdminV2CreditScoresSummary,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getCreditScoresSummary } from "@/lib/api/adminV2SharedApi";
import { downloadCsv, toCsv, type CsvColumn } from "@/lib/csvExport";

import { EMPTY_VALUE } from "../format";
import { useDebouncedState } from "../member/useDebounced";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import FormField from "../ui/FormField";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import {
  creditPagePatch,
  creditScoreCorrection,
  creditSizePatch,
  parseCreditPageSize,
} from "./creditScoreAddress";
import { getCreditScorePage, getScoringConfig } from "./creditScoreApi";
import {
  CREDIT_QUERY_ROOT,
  DEFAULT_MAX_SCORE,
  canChangeScore,
  canEditScoring,
  creditListQuery,
  creditSummaryQuery,
  emptyWords,
  formatCount,
  scoreRange,
  tierFrames,
  tierWords,
  type CreditFilters,
  type CreditRow,
  type ScoringConfig,
  type TierFrame,
} from "./creditScoreModel";
import MemberScorePanel, { memberTitle } from "./MemberScorePanel";
import ScoringSection from "./ScoringSection";
import { useAddressView } from "../ui/useAddressView";

/** The top score is the stored `max_score`, not a fixed 1,000 (review L6 on #5252). */
function subtitle(maxScore: number): string {
  return `Each member's score from 0 to ${formatCount(maxScore)} and the tier it gives them. Scores update on their own; an admin can change one with a reason.`;
}

/** What the Updated column says while the list sends no score-change time. */
const UPDATED_WAITING = "Waiting on the server";

const LIST_HEADING_ID = "credit-score-members-heading";

/** The two score boxes settle together, so a half-typed range is never read. */
const RANGE_JOIN = "\u0000";

const CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "userId", header: "User ID" },
  { key: "username", header: "Username" },
  { key: "email", header: "Email" },
  { key: "score", header: "Score" },
  { key: "tier", header: "Tier" },
  { key: "updatedAt", header: "Updated" },
];

type Summary = AdminV2SummaryResponse<AdminV2CreditScoresSummary>;

/**
 * Page 25 · Credit score (#4211). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=credit-score.
 *
 * Boards: 1A the four tier frames (each filters the list), how a score is
 * worked out, and the members highest score first; 1B the weights on edit
 * mode; 1C one member opened; 1D no match; 1E loading; 1F could not load.
 * Reads are `viewer`; Save weights is the Super Admin's and Change the score
 * an Admin's and up, as the API's guards say. The scoring set-up is one
 * document that scores every market, so Edit is head office's (founder
 * decision, 2 Nov 2026, #5326): a Super Admin who is a region lead or
 * assigned to countries sees it read only, with a note. The API stays the
 * enforcement (`requireGlobalSettingWrite`).
 */
export default function CreditScorePage() {
  const { apiRole, canChangeGlobalSetting } = usePermissions();
  const roleCanEdit = canEditScoring(apiRole);
  const canEdit = roleCanEdit && canChangeGlobalSetting;
  const canChange = canChangeScore(apiRole);

  const configQ = useQuery({
    queryKey: [...CREDIT_QUERY_ROOT, "config"],
    queryFn: getScoringConfig,
  });
  const config = configQ.data ?? null;
  const maxScore = config?.maxScore ?? DEFAULT_MAX_SCORE;

  // Names, emails, the score boxes and the tier filter stay in this
  // component. Page, Show and the open member id are in the address (#5707
  // S13; the tier is kept out by the founder's decision of 28 Nov 2026, 1B).
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const [tier, setTier] = useState("");
  const pageSize = parseCreditPageSize(address.params);
  const [searchInput, setSearchInput] = useState("");
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [rangeText, settleRange] = useDebouncedState(
    `${fromInput}${RANGE_JOIN}${toInput}`,
  );
  const [fromText = "", toText = ""] = rangeText.split(RANGE_JOIN);
  const range = scoreRange(fromText, toText, maxScore);
  // The boxes say what is wrong at once; the list waits for the pause.
  const typed = scoreRange(fromInput, toInput, maxScore);
  // A search, a score range or a tier moves the list back to page 1 on this
  // render, before the address write, so page 2 of the new filter is never
  // requested. The page the address held then is read as 1 until the address
  // changes its page, which the write below does. The first render matches,
  // so a deep link's page stays.
  const filterStamp = `${search}\u0001${rangeText}\u0001${tier}`;
  const [appliedStamp, setAppliedStamp] = useState(filterStamp);
  const [resetFrom, setResetFrom] = useState<number | null>(null);
  if (appliedStamp !== filterStamp) {
    setAppliedStamp(filterStamp);
    setResetFrom(address.page);
  } else if (resetFrom !== null && address.page !== resetFrom) {
    setResetFrom(null);
  }
  const page =
    resetFrom !== null && address.page === resetFrom ? 1 : address.page;
  const filters: CreditFilters = {
    search,
    tier,
    minScore: range.min,
    maxScore: range.max,
  };

  const listQuery = creditListQuery(filters, page, pageSize);
  const listQ = useQuery({
    queryKey: [...CREDIT_QUERY_ROOT, "list", listQuery],
    queryFn: () => getCreditScorePage(listQuery),
    placeholderData: keepPreviousData,
  });
  const summaryQuery = creditSummaryQuery(filters);
  // No keepPreviousData here: the last filter's counts are not this filter's,
  // so the frames load while a new filter's counts do (review L1 on #5252).
  const summaryQ = useQuery({
    queryKey: [...CREDIT_QUERY_ROOT, "summary", summaryQuery],
    queryFn: () => getCreditScoresSummary(summaryQuery),
  });

  const frames = tierFrames(
    config,
    summaryQ.isSuccess ? summaryQ.data.summary.counts : null,
  );
  const pressedLabel = frames.find((frame) => frame.key === tier)?.label;

  function clearFilters() {
    setSearchInput("");
    settleSearch("");
    setFromInput("");
    setToInput("");
    settleRange(RANGE_JOIN);
    setTier("");
    replace({ page: null });
  }

  useEffect(() => {
    const patch = creditScoreCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on, so a deep link's page
  // stays. A later search, score range or tier only drops the page. Names,
  // emails, the score boxes and the tier are not written.
  const filtersSeen = useRef<string | null>(null);
  useEffect(() => {
    if (filtersSeen.current === filterStamp) return;
    const first = filtersSeen.current === null;
    filtersSeen.current = filterStamp;
    if (first) return;
    replace({ page: null });
  }, [filterStamp, replace]);

  const answered = listQ.isSuccess && !listQ.isPlaceholderData;
  const openMember =
    address.openId === null
      ? null
      : (listQ.data?.rows.find((row) => row.userId === address.openId) ?? null);
  const missingOpen =
    answered && address.openId !== null && openMember === null
      ? address.openId
      : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  // While a new filter loads, the last answer stays on screen (keepPreviousData)
  // but is never exported or described as the new one (review L1 on #5252).
  const rows = answered ? listQ.data.rows : [];
  const updatedSent = listQ.data?.updatedSent ?? false;
  function exportCsv() {
    downloadCsv(
      "credit-scores.csv",
      toCsv(
        rows.map((row) => ({
          userId: row.userId,
          username: row.username ?? "",
          email: row.email,
          score: row.score,
          tier: tierWords(row.tier),
          updatedAt: updatedSent ? (row.updatedAt ?? "") : UPDATED_WAITING,
        })),
        CSV_COLUMNS,
      ),
    );
  }

  // Pending, a failed read, and a placeholder whose last filter had no rows
  // share one block. The kit's status region is already mounted when a rate
  // limit arrives (#5710), and the last filter's "No match" is not this
  // filter's answer. A failure hides the old rows.
  const listFailed = listQ.isError;
  const listWaiting =
    listQ.isPending ||
    listFailed ||
    (listQ.isPlaceholderData && listQ.data.total === 0);

  let list: ReactNode;
  if (listWaiting) {
    list = (
      <>
        {listFailed ? null : <RowsLoading />}
        <ErrorLine
          error={listFailed ? listQ.error : null}
          op="read"
          about="Could not load the credit scores."
          onRetry={() => void listQ.refetch()}
          onReload={() => void listQ.refetch()}
          listHref="/credit-score"
        />
      </>
    );
  } else if (listQ.data.total === 0) {
    const words = emptyWords(filters, pressedLabel ?? null);
    list = (
      <StateBlock
        variant="empty"
        title={words.title}
        text={words.text}
        onClearFilters={words.filtered ? clearFilters : undefined}
      />
    );
  } else if (listQ.data.rows.length === 0 && listQ.isFetching) {
    list = <RowsLoading />;
  } else {
    list = (
      <DataTable
        title="Members by score"
        columns={memberColumns(maxScore, updatedSent, (row) =>
          openRecord(row.userId),
        )}
        rows={listQ.data.rows}
        rowKey={(row) => row.userId}
        selectedKey={openMember?.userId ?? null}
        minWidth={900}
        stacked={{
          title: (row) => `Score of ${memberTitle(row)}`,
          facts: ["email", "score", "tier"],
          action: "view",
        }}
        pager={{
          page,
          pageSize,
          total: listQ.data.total,
          onPageChange: (next) => replace(creditPagePatch(next)),
          onPageSizeChange: (size) => replace(creditSizePatch(size)),
        }}
        pagerPlacement="inside"
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Credit score"
        icon="chart"
        subtitle={subtitle(maxScore)}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />

      <TierFramesPart
        summaryQ={summaryQ}
        configQ={configQ}
        frames={frames}
        pressed={tier}
        onToggle={(key) => setTier(tier === key ? "" : key)}
      />

      <ScoringSection
        configQ={configQ}
        canEdit={canEdit}
        headOfficeOnly={roleCanEdit && !canChangeGlobalSetting}
      />

      <section
        aria-labelledby={LIST_HEADING_ID}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
            <h2
              id={LIST_HEADING_ID}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Members by score
            </h2>
            <span className="text-ggc-body text-ggc-ink-muted">
              Highest score first.
            </span>
          </div>
          <Button
            variant="secondary"
            size="header"
            icon="download"
            title="Export the members on this page"
            disabled={rows.length === 0}
            onClick={exportCsv}
          >
            Export (CSV)
          </Button>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <FormField
            label="Score from"
            type="number"
            inputMode="numeric"
            min={0}
            max={maxScore}
            step={1}
            className="w-[140px]"
            value={fromInput}
            state={typed.fromError ? "invalid" : "default"}
            help={typed.fromError ?? undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) =>
              setFromInput(event.target.value)
            }
          />
          <FormField
            label="to"
            aria-label="Score to"
            type="number"
            inputMode="numeric"
            min={0}
            max={maxScore}
            step={1}
            className="w-[140px]"
            value={toInput}
            state={typed.toError ? "invalid" : "default"}
            help={typed.toError ?? undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) =>
              setToInput(event.target.value)
            }
          />
          <div className="min-w-[220px] flex-[1_1_260px]">
            <FilterBar
              searchLabel="Search members"
              searchPlaceholder="Name or email"
              searchValue={searchInput}
              onSearchChange={setSearchInput}
            />
          </div>
        </div>
        <div aria-busy={listQ.isFetching} className="flex min-w-0 flex-col">
          {list}
        </div>
      </section>

      <DetailPanelDock>
        <MemberScorePanel
          member={openMember}
          config={config}
          canChange={canChange}
          onClose={() => closeRecord()}
        />
      </DetailPanelDock>
    </div>
  );
}

function RowsLoading() {
  return (
    <StateBlock
      variant="loading"
      shape="rows"
      count={5}
      label="Loading members"
    />
  );
}

/** The four tier frames: one read for the counts, the set-up for the ranges. */
function TierFramesPart({
  summaryQ,
  configQ,
  frames,
  pressed,
  onToggle,
}: {
  summaryQ: UseQueryResult<Summary>;
  configQ: UseQueryResult<ScoringConfig>;
  frames: TierFrame[];
  pressed: string;
  onToggle: (key: string) => void;
}) {
  // One child of the page column. Pending and failed share it so the kit's
  // status region exists before a rate limit, and the frames stay one block.
  if (summaryQ.isPending || configQ.isPending || summaryQ.isError) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {summaryQ.isError ? null : (
          <StateBlock
            variant="loading"
            shape="frames"
            count={4}
            label="Loading the tier counts"
          />
        )}
        <ErrorLine
          error={summaryQ.isError ? summaryQ.error : null}
          op="read"
          about="Could not load the tier counts."
          onRetry={() => void summaryQ.refetch()}
          onReload={() => void summaryQ.refetch()}
          listHref="/credit-score"
        />
      </div>
    );
  }
  return (
    <SummaryFrames
      totals={[]}
      types={frames.map(frameType)}
      pressedKey={pressed || null}
      onToggle={onToggle}
    />
  );
}

/** Tiers are plain words, no metal colours: one neutral swatch for all four. */
function frameType(frame: TierFrame): SummaryType {
  return {
    key: frame.key,
    label: frame.label,
    color: "grey",
    value: frame.count === null ? EMPTY_VALUE : formatCount(frame.count),
    unit: frame.count === 1 ? "member" : "members",
    sub: frame.range ?? undefined,
    title: `Show only ${frame.label} members`,
    pressedTitle: "Show every tier",
  };
}

function memberColumns(
  maxScore: number,
  updatedSent: boolean,
  onView: (row: CreditRow) => void,
): DataTableColumn<CreditRow>[] {
  return [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      // D3 (#3667): the kit's member cell, the username over the user ID;
      // with none, the user ID alone with "Copy user ID".
      cell: (row) => <MemberCell name={row.username} id={row.userId} />,
    },
    {
      key: "email",
      header: "Email",
      width: "minmax(0, 1.2fr)",
      cell: (row) => <TextCell>{row.email || EMPTY_VALUE}</TextCell>,
    },
    {
      key: "score",
      header: "Score",
      width: "120px",
      cell: (row) => (
        <span className="flex flex-col gap-1">
          <span className="tabular-nums">{formatCount(row.score)}</span>
          <span
            aria-hidden="true"
            className="rounded-ggc-pill bg-ggc-subtle block h-1.5 w-16 overflow-hidden"
          >
            <span
              className="bg-ggc-accent block h-full"
              style={{
                width: `${Math.min(100, Math.max(0, (row.score / maxScore) * 100))}%`,
              }}
            />
          </span>
        </span>
      ),
    },
    {
      key: "tier",
      header: "Tier",
      width: "110px",
      cell: (row) => <TextCell>{tierWords(row.tier)}</TextCell>,
    },
    {
      key: "updated",
      header: "Updated",
      width: "120px",
      // The API's list sends no score-change time yet (#5279), so the
      // column is drawn greyed, never a dash per member.
      cell: (row) =>
        updatedSent ? (
          <DateTimeCell value={row.updatedAt} />
        ) : (
          <StateBlock variant="waiting">
            <DateTimeCell value={null} />
          </StateBlock>
        ),
    },
    {
      key: "view",
      header: "View",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`View ${memberTitle(row)}`}
          onClick={() => onView(row)}
        >
          View
        </Button>
      ),
    },
  ];
}
