"use client";

import { useEffect, useMemo, useState } from "react";

import {
  useProgrammeRulesReport,
  type ProgrammeRulesReportRow,
} from "@/lib/api/programmeRulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import {
  FRAME_KEY,
  parseProgramRuleFrame,
  programRulesFrameCorrection,
  programRulesHref,
} from "./programRulesAddress";
import {
  emptyCopyFor,
  isProgramRuleFrameKey,
  partnerIdLine,
  partnerTermsLine,
  PROGRAM_RULE_FRAMES,
  programsUnit,
  recordedRulesLine,
  rowMatchesSearch,
} from "./programRulesModel";
import PageContainer from "../ui/PageContainer";

/**
 * Page 37, Program rules (#4225): live programs whose rules say no to
 * cashback, or whose rules are missing or old. Pick a problem frame, read
 * our recorded rule against the partner's terms, then Open program to
 * decide. Read only for every role. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=program-rules.
 *
 * Boards: 1A Program rules; 1B Nothing in this list; 1C Loading; 1D Could
 * not load. Frame counts come from the server's `counts`; the list never
 * switches a program off.
 *
 * The pressed frame lives in the address (#5707 S13). Back steps through
 * frames. Search stays here: it can be a program name or a partner id.
 */
export default function ProgramRulesPage() {
  const report = useProgrammeRulesReport();
  const address = useAddressView();
  const frame = parseProgramRuleFrame(address.params);
  const [search, setSearch] = useState("");
  // A default or unknown `frame` leaves the address. A bad `open` is the
  // kit's to strip; this effect does not write `open`.
  const dropFrame = programRulesFrameCorrection(address.params)?.frame === null;
  const { replace } = address;
  useEffect(() => {
    if (dropFrame) replace({ [FRAME_KEY]: null });
  }, [dropFrame, replace]);

  const data = report.data;
  const live = data?.counts.live ?? 0;
  const activeFrame =
    PROGRAM_RULE_FRAMES.find((entry) => entry.key === frame) ??
    PROGRAM_RULE_FRAMES[0];

  const frameTypes: SummaryType[] = PROGRAM_RULE_FRAMES.map((entry) => {
    const count = data?.counts[entry.countKey] ?? 0;
    return {
      key: entry.key,
      label: entry.label,
      color: entry.color,
      value: data ? count.toLocaleString("en-US") : "—",
      unit: programsUnit(count),
      sub: data ? `of ${live.toLocaleString("en-US")} live` : undefined,
      title: entry.title,
      pressedTitle: entry.pressedTitle,
    };
  });

  const filtered = useMemo(() => {
    if (!data) return [] as ProgrammeRulesReportRow[];
    return data.rows
      .filter(activeFrame.match)
      .filter((row) => rowMatchesSearch(row, search));
  }, [data, activeFrame, search]);

  const columns: DataTableColumn<ProgrammeRulesReportRow>[] = [
    {
      key: "program",
      header: "Program",
      width: "minmax(180px, 1.4fr)",
      cell: (row) => (
        <TextCell strong sub={partnerIdLine(row)}>
          {row.name || row.offer_id}
        </TextCell>
      ),
    },
    {
      key: "countries",
      header: "Countries",
      width: "minmax(88px, 0.7fr)",
      cell: (row) => <TextCell>{row.countries.join(", ") || "—"}</TextCell>,
    },
    {
      key: "recorded",
      header: "Our recorded rule",
      width: "minmax(140px, 1.1fr)",
      cell: (row) => {
        const { answer, detail } = recordedRulesLine(row);
        return (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span
              className={`text-ggc-body text-ggc-ink ${
                answer.bold ? "font-bold" : ""
              }`}
            >
              {answer.label}
            </span>
            {detail ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                {detail}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "partner",
      header: "Partner's terms",
      width: "minmax(140px, 1.1fr)",
      cell: (row) => {
        const { answer, detail } = partnerTermsLine(row);
        return (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span
              className={`text-ggc-body text-ggc-ink ${
                answer.bold ? "font-bold" : ""
              }`}
            >
              {answer.label}
            </span>
            {detail ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                {detail}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "open",
      header: "Open",
      hideHeader: true,
      width: "120px",
      align: "end",
      cell: (row) => (
        <ButtonLink
          href={`/brands/${encodeURIComponent(row.offer_id)}`}
          variant="secondary"
          size="sm"
          aria-label={`Open program ${row.name || row.offer_id}`}
        >
          Open program
        </ButtonLink>
      ),
    },
  ];

  let body;
  if (report.isLoading) {
    body = (
      <>
        <StateBlock
          variant="loading"
          shape="frames"
          count={4}
          label="Loading program rules"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading programs"
        />
      </>
    );
  } else if (report.isError) {
    body = (
      <StateBlock
        variant="error"
        what="program rules"
        reason={getApiErrorMessage(report.error, "the server did not answer.")}
        onRetry={() => void report.refetch()}
      />
    );
  } else if (!data) {
    body = (
      <StateBlock
        variant="empty"
        title="Program rules are not available"
        text="This environment has no programme-rules report yet."
      />
    );
  } else {
    const empty = emptyCopyFor(frame);
    body = (
      <>
        <SummaryFrames
          totals={[
            {
              label: "Live programs",
              value: live.toLocaleString("en-US"),
              unit: programsUnit(live),
              sub: `${data.counts.prohibits_cashback.toLocaleString("en-US")} prohibit · ${data.counts.terms_changed.toLocaleString("en-US")} terms changed · ${data.counts.no_rules.toLocaleString("en-US")} no rules · ${data.counts.recheck_due.toLocaleString("en-US")} check again`,
            },
          ]}
          types={frameTypes}
          pressedKey={frame}
          onToggle={(key) => {
            if (isProgramRuleFrameKey(key)) address.push(programRulesHref(key));
          }}
          typeMinWidth={180}
        />

        {data.truncated ? (
          <Notice tone="rule">
            Only the first 2,000 live programs are listed.
          </Notice>
        ) : null}

        <FilterBar
          searchLabel="Search programs"
          searchPlaceholder="Program name or partner ID"
          searchValue={search}
          onSearchChange={setSearch}
          height={36}
        />

        {filtered.length === 0 ? (
          <StateBlock
            variant="empty"
            title={
              search.trim() ? "No programs match this search" : empty.title
            }
            text={
              search.trim()
                ? "Clear the search, or pick another frame."
                : empty.text
            }
            onClearFilters={
              search.trim()
                ? () => {
                    setSearch("");
                  }
                : undefined
            }
          />
        ) : (
          <DataTable
            title={activeFrame.label}
            columns={columns}
            rows={filtered}
            rowKey={(row) => row.offer_id}
            density="list"
            minWidth={960}
            stacked={{
              title: (row) => row.name || row.offer_id,
              // One program name on two partners: the partner and its ID.
              tieBreak: (row) => partnerIdLine(row),
              facts: ["countries", "recorded", "partner"],
              action: "open",
              // The page's h1 is the only heading above the list.
              headingLevel: 2,
            }}
          />
        )}
      </>
    );
  }

  return (
    <PageContainer width="wide" gap="tight">
      <PageHeader
        title="Program rules"
        icon="doc"
        tile="warning"
        subtitle="Find live programs whose rules say no to cashback, or whose rules are missing or old. Open a program to decide. Nothing on this page switches a program off."
      />
      {body}
    </PageContainer>
  );
}
